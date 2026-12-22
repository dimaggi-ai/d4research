import * as Schema from "effect/Schema";
// @effect-diagnostics preferSchemaOverJson:off
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@d4research/shared/HostProcess";
import { parse as parseJsonc } from "jsonc-parser";

import { expandHomePath } from "@d4research/provider-core/server/pathExpansion";

import * as ServerConfig from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { withCodexAppServerClient } from "./provider/CodexProvider.ts";
import {
  setToolGuardRuntimeEnabled,
  TOOL_GUARD_MCP_MATCHER,
} from "@d4research/shared/toolGuardRuntime";

export const TOOL_GUARD_MANAGED_MARKER = "d4research-tool-guard-managed";
const codexHookArgs = (platform: NodeJS.Platform) =>
  platform === "linux" ? "--escalate-as-deny --review-inbox" : "--escalate-as-deny";
export const TOOL_GUARD_CORE_URL = "https://github.com/dimaggi-ai/tool-guard-core";

export const ToolGuardLifecycleAction = [
  "install",
  "replace-external",
  "enable",
  "disable",
  "uninstall",
] as const;
export type ToolGuardLifecycleAction = (typeof ToolGuardLifecycleAction)[number];

interface JsonObject {
  [key: string]: unknown;
}

export interface ToolGuardManagedPaths {
  readonly root: string;
  readonly manifest: string;
  // Older installs copied Core here; removing it keeps a stale copy from ever running.
  readonly legacyBinaryDir: string;
  readonly hook: string;
  readonly agyHook: string;
  // POSIX-only -escalation-reviewer program the hook passes to Core when `decide` is present.
  readonly reviewer: string;
  readonly opencodePlugin: string;
  readonly profiles: string;
}

const toolGuardHome = (platform: NodeJS.Platform, environment: NodeJS.ProcessEnv) =>
  platform === "win32"
    ? (environment.USERPROFILE ?? environment.HOME ?? "")
    : (environment.HOME ?? "");

export interface ToolGuardLifecycleResult {
  readonly ok: boolean;
  readonly message: string;
}

export function managedToolGuardPaths(
  stateDir: string,
  path: Pick<Path.Path, "join">,
  platform: NodeJS.Platform,
): ToolGuardManagedPaths {
  const root = path.join(stateDir, "tool-guard", "integration");
  const windows = platform === "win32";
  return {
    root,
    manifest: path.join(root, "manifest.json"),
    legacyBinaryDir: path.join(root, "bin"),
    hook: path.join(root, "scripts", `t3research-tool-guard-hook${windows ? ".ps1" : ""}`),
    agyHook: path.join(root, "scripts", `t3research-tool-guard-agy-hook${windows ? ".ps1" : ""}`),
    reviewer: path.join(root, "scripts", "t3research-tool-guard-reviewer"),
    opencodePlugin: path.join(root, "scripts", "t3research-tool-guard-opencode-plugin.js"),
    profiles: path.join(root, "profiles"),
  };
}

export function managedToolGuardCommand(hookPath: string, platform: NodeJS.Platform, args = "") {
  const suffix = args ? ` ${args}` : "";
  if (platform !== "win32") return `${hookPath}${suffix}`;
  const escaped = hookPath.replaceAll('"', '\\"');
  return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${escaped}"${suffix}`;
}

function objectValue(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

const GUARDED_TOOL_MATCHER =
  "Bash|Edit|MultiEdit|Write|NotebookEdit|run_command|write_to_file|replace_file_content|multi_replace_file_content";

export function addManagedHook(
  config: unknown,
  hookPath: string,
  matchers: ReadonlyArray<string> = [GUARDED_TOOL_MATCHER],
): JsonObject {
  // Replace rather than keep an existing entry, so enabling picks up a changed command.
  const root = removeManagedHook(config);
  const hooks = { ...objectValue(root.hooks) };
  const existing = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  hooks.PreToolUse = [
    ...existing,
    ...matchers.map((matcher) => ({
      matcher,
      hooks: [
        {
          type: "command",
          command: hookPath,
          timeout: hookPath.endsWith(" --escalate-as-deny --review-inbox") ? 120 : 30,
          marker: TOOL_GUARD_MANAGED_MARKER,
        },
      ],
    })),
  ];
  root.hooks = hooks;
  return root;
}

export function removeManagedHook(config: unknown): JsonObject {
  const root = { ...objectValue(config) };
  const hooks = { ...objectValue(root.hooks) };
  if (Array.isArray(hooks.PreToolUse)) {
    const remaining = hooks.PreToolUse.filter(
      (entry) => !JSON.stringify(entry).includes(TOOL_GUARD_MANAGED_MARKER),
    );
    if (remaining.length === 0) delete hooks.PreToolUse;
    else hooks.PreToolUse = remaining;
  }
  if (Object.keys(hooks).length === 0) delete root.hooks;
  else root.hooks = hooks;
  return root;
}

const isExternalToolGuardEntry = (entry: unknown) => {
  const serialized = JSON.stringify(entry);
  return (
    /tool[-_ ]?guard|tg-guard|[/\\]tg(?:\.exe)?\s+hook/iu.test(serialized) &&
    !serialized.includes(TOOL_GUARD_MANAGED_MARKER)
  );
};

export interface ReplacedToolGuardHook {
  readonly config: string;
  readonly event: string;
  /** The matcher group as it was. */
  readonly entry: unknown;
  /** What replace-external left of the group, or null when it removed the whole group. */
  readonly remaining: unknown;
}

export interface ReplacedOpencodePlugin {
  readonly original: string;
  readonly backup: string;
}

/** What replace-external moved aside, so uninstall can put it back. */
export interface ReplacedToolGuardIntegrations {
  readonly hooks: ReadonlyArray<ReplacedToolGuardHook>;
  readonly plugins: ReadonlyArray<ReplacedOpencodePlugin>;
}

// A matcher group can hold unrelated hooks beside a guard hook, so only the guard hooks go.
const withoutExternalToolGuardHooks = (entry: unknown): unknown => {
  if (!isExternalToolGuardEntry(entry)) return entry;
  const group = objectValue(entry);
  if (!Array.isArray(group.hooks)) return null;
  const hooks = group.hooks.filter((hook) => !isExternalToolGuardEntry(hook));
  return hooks.length > 0 && !isExternalToolGuardEntry({ ...group, hooks })
    ? { ...group, hooks }
    : null;
};

export function externalToolGuardHookEntries(config: unknown) {
  return Object.entries(objectValue(objectValue(config).hooks)).flatMap(([event, entries]) =>
    Array.isArray(entries)
      ? entries
          .filter(isExternalToolGuardEntry)
          .map((entry) => ({ event, entry, remaining: withoutExternalToolGuardHooks(entry) }))
      : [],
  );
}

// The guard hooks of a group on their own, for a group the user changed after the replace.
const toolGuardHooksOnly = (entry: unknown): unknown => {
  const group = objectValue(entry);
  return Array.isArray(group.hooks)
    ? { ...group, hooks: group.hooks.filter(isExternalToolGuardEntry) }
    : entry;
};

/**
 * Puts groups back as they were, so a repeated restore is harmless. A group the user edited
 * since the replace keeps the edit and gets its guard hooks back as a separate group.
 */
export function restoreToolGuardHooks(
  config: unknown,
  restored: ReadonlyArray<Omit<ReplacedToolGuardHook, "config">>,
): JsonObject {
  const root = { ...objectValue(config) };
  const hooks = { ...objectValue(root.hooks) };
  // Identical groups are restored once each, so a count, not a lookup, decides what is missing.
  const needed = new Map<string, number>();
  for (const { event, entry, remaining } of restored) {
    const current: Array<unknown> = Array.isArray(hooks[event]) ? [...hooks[event]] : [];
    const forms = new Set([JSON.stringify(entry), JSON.stringify(toolGuardHooksOnly(entry))]);
    const key = `${event}\u0000${JSON.stringify(entry)}`;
    const count = (needed.get(key) ?? 0) + 1;
    needed.set(key, count);
    const present = current.filter((candidate) => forms.has(JSON.stringify(candidate))).length;
    if (present < count) {
      const left =
        remaining === null
          ? -1
          : current.findIndex(
              (candidate) => JSON.stringify(candidate) === JSON.stringify(remaining),
            );
      if (left !== -1) current[left] = entry;
      else current.push(remaining === null ? entry : toolGuardHooksOnly(entry));
    }
    hooks[event] = current;
  }
  if (Object.keys(hooks).length > 0) root.hooks = hooks;
  return root;
}

export function removeExternalToolGuardHooks(config: unknown): JsonObject {
  const root = { ...objectValue(config) };
  const hooks = { ...objectValue(root.hooks) };
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    const remaining = entries.map(withoutExternalToolGuardHooks).filter((entry) => entry !== null);
    if (remaining.length === 0) delete hooks[event];
    else hooks[event] = remaining;
  }
  if (Object.keys(hooks).length === 0) delete root.hooks;
  else root.hooks = hooks;
  return root;
}

const OPENCODE_PLUGIN_TEMPLATE = "t3research-tool-guard-opencode-plugin.js";
// OpenCode loads `{plugin,plugins}/*.{ts,js}` from each config directory and nothing else.
const OPENCODE_PLUGIN_EXTENSIONS = [".js", ".ts"];
const OPENCODE_GLOBAL_CONFIG_FILES = ["config.json", "opencode.json", "opencode.jsonc"];
// Replace-external renames rather than deletes a user's plugin, so it can be restored.
export const REPLACED_OPENCODE_PLUGIN_SUFFIX = ".replaced-by-d4research";
const REPLACED_HOOKS_SUFFIX = ".tool-guard-hooks.json";

const opencodeConfigDir = (
  home: string,
  environment: NodeJS.ProcessEnv,
  path: Pick<Path.Path, "join">,
) => path.join(environment.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode");

export const opencodePluginTargetPath = (
  home: string,
  environment: NodeJS.ProcessEnv,
  path: Pick<Path.Path, "join">,
) => path.join(opencodeConfigDir(home, environment, path), "plugin", "t3research-tool-guard.js");

// Every global directory OpenCode loads plugins from, so a user guard plugin in any of them
// is found.
const opencodePluginDirs = (
  home: string,
  environment: NodeJS.ProcessEnv,
  path: Pick<Path.Path, "join">,
) =>
  [opencodeConfigDir(home, environment, path), path.join(home, ".opencode")].flatMap((base) => [
    path.join(base, "plugin"),
    path.join(base, "plugins"),
  ]);

const EXTERNAL_TOOL_GUARD_PATTERN = /tool[-_ ]?guard|tg-guard|[/\\]tg(?:\.exe)?\s+hook/iu;

// The root is inserted as a JSON string so Windows separators stay valid JavaScript, and
// through a function so `$` sequences in the path are not read as replacement patterns.
export function renderOpencodePlugin(template: string, integrationRoot: string) {
  return template.replaceAll("__INTEGRATION_ROOT__", () => JSON.stringify(integrationRoot));
}

// A config file that exists but is empty holds no settings; JSON.parse would reject it.
const parseJsonObject = (content: string): JsonObject =>
  content.trim() === "" ? {} : objectValue(JSON.parse(content));

const readJson = Effect.fn("readToolGuardJson")(function* (filePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const content = yield* fileSystem.readFileString(filePath).pipe(Effect.orElseSucceed(() => "{}"));
  return parseJsonObject(content);
});

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/**
 * A crash or full disk mid-write must not truncate a provider config or the manifest, so the
 * value is written beside the target and renamed over it. The real path is replaced, so a
 * symlinked config stays a symlink, and the old file's mode is kept. A rename would also replace
 * a file the user made read-only, so such a file is refused as a direct write would be.
 */
const writeJson = Effect.fn("writeToolGuardJson")(function* (filePath: string, value: JsonObject) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
  const target = yield* fileSystem.realPath(filePath).pipe(Effect.orElseSucceed(() => filePath));
  const mode = yield* fileSystem.stat(target).pipe(
    Effect.map((info) => info.mode & 0o777),
    Effect.orElseSucceed(() => null),
  );
  if (mode !== null) yield* fileSystem.access(target, { writable: true });
  const staged = `${target}.tool-guard.new`;
  yield* fileSystem.writeFileString(staged, `${yield* encodeJson(value)}\n`);
  if (mode !== null) yield* fileSystem.chmod(staged, mode);
  yield* fileSystem.rename(staged, target);
});

interface ProviderHookTarget {
  readonly path: string;
  readonly kind: "claude" | "codex" | "antigravity";
}

const providerHookTargets = (
  home: string,
  path: Pick<Path.Path, "join">,
): ReadonlyArray<ProviderHookTarget> => [
  { path: path.join(home, ".claude", "settings.json"), kind: "claude" },
  { path: path.join(home, ".codex", "hooks.json"), kind: "codex" },
  { path: path.join(home, ".gemini", "config", "hooks.json"), kind: "antigravity" },
];

const decodeInstanceHomes = Schema.decodeUnknownOption(
  Schema.Struct({
    homePath: Schema.optional(Schema.String),
    configDir: Schema.optional(Schema.String),
  }),
);

/** Claude and Codex instances with their own config home read hooks from there, not from HOME. */
const instanceHookTargets = Effect.fn("instanceHookTargets")(function* (home: string) {
  const path = yield* Path.Path;
  const settingsService = yield* Effect.serviceOption(ServerSettingsService);
  if (Option.isNone(settingsService)) return [];
  const settings = yield* settingsService.value.getSettings.pipe(Effect.option);
  if (Option.isNone(settings)) return [];
  const resolve = (value: string) => path.resolve(expandHomePath(value, home));
  return Object.values(settings.value.providerInstances).flatMap(
    (instance): ReadonlyArray<ProviderHookTarget> => {
      const config = Option.getOrElse(decodeInstanceHomes(instance.config ?? {}), () => ({
        homePath: undefined,
        configDir: undefined,
      }));
      const fromEnvironment = (name: string) => {
        const value = instance.environment?.findLast((variable) => variable.name === name)?.value;
        return typeof value === "string" ? value.trim() : "";
      };
      if (instance.driver === "claudeAgent") {
        const configDir = config.configDir?.trim() || fromEnvironment("CLAUDE_CONFIG_DIR");
        if (configDir)
          return [{ path: path.join(resolve(configDir), "settings.json"), kind: "claude" }];
        const homePath = config.homePath?.trim();
        return homePath
          ? [{ path: path.join(resolve(homePath), ".claude", "settings.json"), kind: "claude" }]
          : [];
      }
      if (instance.driver === "codex") {
        const codexHome = config.homePath?.trim() || fromEnvironment("CODEX_HOME");
        return codexHome
          ? [{ path: path.join(resolve(codexHome), "hooks.json"), kind: "codex" }]
          : [];
      }
      return [];
    },
  );
});

/** Every config a managed hook is written to. Status checks the same list. */
export const allProviderHookTargets = Effect.fn("allProviderHookTargets")(function* (home: string) {
  const path = yield* Path.Path;
  const targets = [...providerHookTargets(home, path), ...(yield* instanceHookTargets(home))];
  return targets.filter(
    (target, index) => targets.findIndex((other) => other.path === target.path) === index,
  );
});

export const externalToolGuardHookPaths = (home: string, path: Pick<Path.Path, "join">) => [
  ...providerHookTargets(home, path).map((target) => target.path),
  path.join(home, ".gemini", "settings.json"),
];

export const findExternalOpencodeGuardPlugins = Effect.fn("findExternalOpencodeGuardPlugins")(
  function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const environment = yield* HostProcess.Environment;
    const home = toolGuardHome(platform, environment);
    if (!home) return [];
    const found: Array<string> = [];
    for (const pluginDir of opencodePluginDirs(home, environment, path)) {
      const entries = yield* fileSystem
        .readDirectory(pluginDir)
        .pipe(Effect.orElseSucceed((): Array<string> => []));
      for (const entry of entries.toSorted()) {
        if (!OPENCODE_PLUGIN_EXTENSIONS.some((extension) => entry.endsWith(extension))) continue;
        const pluginPath = path.join(pluginDir, entry);
        const content = yield* fileSystem
          .readFileString(pluginPath)
          .pipe(Effect.orElseSucceed(() => ""));
        if (
          EXTERNAL_TOOL_GUARD_PATTERN.test(content) &&
          !content.includes(TOOL_GUARD_MANAGED_MARKER)
        ) {
          found.push(pluginPath);
        }
      }
    }
    return found;
  },
);

/**
 * Global OpenCode configs whose `plugin` list names a Tool Guard plugin. The list may hold
 * comments, so these files are only read: replace-external leaves them for the user to edit.
 */
export const findExternalOpencodeGuardConfigs = Effect.fn("findExternalOpencodeGuardConfigs")(
  function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const environment = yield* HostProcess.Environment;
    const home = toolGuardHome(platform, environment);
    if (!home) return [];
    const found: Array<string> = [];
    const configPaths = [
      opencodeConfigDir(home, environment, path),
      path.join(home, ".opencode"),
    ].flatMap((base) => OPENCODE_GLOBAL_CONFIG_FILES.map((name) => path.join(base, name)));
    for (const configPath of configPaths) {
      const content = yield* fileSystem
        .readFileString(configPath)
        .pipe(Effect.orElseSucceed(() => ""));
      if (!content) continue;
      const plugins: unknown = objectValue(parseJsonc(content)).plugin;
      const entries = Array.isArray(plugins) ? plugins : [];
      if (
        entries.some(
          (entry) => typeof entry === "string" && EXTERNAL_TOOL_GUARD_PATTERN.test(entry),
        )
      ) {
        found.push(configPath);
      }
    }
    return found;
  },
);

const hasExternalToolGuardHook = Effect.fn("hasExternalToolGuardHook")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return false;
  if ((yield* findExternalOpencodeGuardPlugins()).length > 0) return true;
  if ((yield* findExternalOpencodeGuardConfigs()).length > 0) return true;
  const contents = yield* Effect.forEach(externalToolGuardHookPaths(home, path), (configPath) =>
    fileSystem.readFileString(configPath).pipe(Effect.orElseSucceed(() => "")),
  );
  return contents.some(
    (content) =>
      /tool[-_ ]?guard|tg-guard|\/tg hook/iu.test(content) &&
      !content.includes(TOOL_GUARD_MANAGED_MARKER),
  );
});

/**
 * Each change is written to the manifest before it is made, so a crash leaves a record
 * that uninstall can restore from; restoring a change that never happened is a no-op. A
 * failure puts back what was already changed.
 */
const removeExternalToolGuardHooksFromConfigs = Effect.fn(
  "removeExternalToolGuardHooksFromConfigs",
)(function* (
  manifestPath: string,
  manifestFor: (replaced: ReplacedToolGuardIntegrations) => JsonObject,
) {
  const record = (replaced: ReplacedToolGuardIntegrations) =>
    writeJson(manifestPath, manifestFor(replaced));
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  const replaced: { hooks: Array<ReplacedToolGuardHook>; plugins: Array<ReplacedOpencodePlugin> } =
    { hooks: [], plugins: [] };
  if (!home) return { replaced, warning: null };
  yield* Effect.gen(function* () {
    // Plugins first: a rename is the change most likely to fail and the cheapest to undo.
    for (const original of yield* findExternalOpencodeGuardPlugins()) {
      // A backup from an earlier replace is kept, so a second replace takes the next free name.
      let backup = `${original}${REPLACED_OPENCODE_PLUGIN_SUFFIX}`;
      for (let index = 2; yield* fileSystem.exists(backup); index += 1) {
        backup = `${original}${REPLACED_OPENCODE_PLUGIN_SUFFIX}.${index}`;
      }
      replaced.plugins.push({ original, backup });
      yield* record(replaced);
      yield* fileSystem.rename(original, backup);
    }
    for (const configPath of externalToolGuardHookPaths(home, path)) {
      if (!(yield* fileSystem.exists(configPath))) continue;
      const current = yield* readJson(configPath);
      const removed = externalToolGuardHookEntries(current);
      if (removed.length === 0) continue;
      replaced.hooks.push(...removed.map((hook) => ({ config: configPath, ...hook })));
      yield* record(replaced);
      yield* writeJson(configPath, removeExternalToolGuardHooks(current));
    }
  }).pipe(Effect.onError(() => restoreReplacedToolGuardIntegrations(replaced).pipe(Effect.ignore)));
  const configs = yield* findExternalOpencodeGuardConfigs();
  const renamed =
    replaced.plugins.length > 0
      ? `External OpenCode Tool Guard plugins were renamed with the ${REPLACED_OPENCODE_PLUGIN_SUFFIX} suffix and are restored on uninstall: ${replaced.plugins.map((plugin) => plugin.original).join(", ")}.`
      : null;
  const listed =
    configs.length > 0
      ? `Remove the Tool Guard plugin from the plugin list in ${configs.join(", ")}; until then OpenCode tool calls are checked twice.`
      : null;
  return { replaced, warning: renamed && listed ? `${renamed} ${listed}` : (renamed ?? listed) };
});

/**
 * Puts back what replace-external moved aside. A plugin whose original path is taken again
 * keeps its backup and is reported, so nothing the user wrote since is overwritten.
 */
const restoreReplacedToolGuardIntegrations = Effect.fn("restoreReplacedToolGuardIntegrations")(
  function* (replaced: ReplacedToolGuardIntegrations) {
    const fileSystem = yield* FileSystem.FileSystem;
    const configs = new Set(replaced.hooks.map((hook) => hook.config));
    const kept: Array<string> = [];
    // Hooks that are neither back in their config nor saved beside it exist only in the manifest.
    const unrestored: Array<ReplacedToolGuardHook> = [];
    for (const configPath of configs) {
      const hooks = replaced.hooks.filter((hook) => hook.config === configPath);
      yield* Effect.gen(function* () {
        const current = yield* readJson(configPath);
        yield* writeJson(configPath, restoreToolGuardHooks(current, hooks));
      }).pipe(
        // Uninstall deletes the manifest, so the hooks are saved beside the config instead.
        Effect.catchCause(() =>
          Effect.gen(function* () {
            const saved = `${configPath}${REPLACED_HOOKS_SUFFIX}`;
            yield* writeJson(saved, { hooks: hooks.map(({ event, entry }) => ({ event, entry })) });
            kept.push(`${configPath} (its Tool Guard hooks are saved in ${saved})`);
          }).pipe(
            Effect.catchCause(() =>
              Effect.sync(() => {
                kept.push(configPath);
                unrestored.push(...hooks);
              }),
            ),
          ),
        ),
      );
    }
    for (const plugin of replaced.plugins) {
      if (!(yield* fileSystem.exists(plugin.backup))) continue;
      if (yield* fileSystem.exists(plugin.original)) kept.push(plugin.backup);
      else {
        yield* fileSystem
          .rename(plugin.backup, plugin.original)
          .pipe(Effect.catchCause(() => Effect.sync(() => kept.push(plugin.backup))));
      }
    }
    return {
      warning:
        kept.length > 0
          ? `These were not restored because the file is unreadable or the original path is in use: ${kept.join(", ")}.`
          : null,
      unrestored,
    };
  },
);

const decodeReplacedIntegrations = Schema.decodeUnknownOption(
  Schema.Struct({
    hooks: Schema.Array(
      Schema.Struct({
        config: Schema.String,
        event: Schema.String,
        entry: Schema.Unknown,
        remaining: Schema.Unknown,
      }),
    ),
    plugins: Schema.Array(Schema.Struct({ original: Schema.String, backup: Schema.String })),
  }),
);

const withManagedHook = (
  current: JsonObject,
  kind: ProviderHookTarget["kind"],
  hookPath: string,
  agyHookPath: string,
  platform: NodeJS.Platform,
) => {
  if (kind === "antigravity") {
    return addManagedHook(current, managedToolGuardCommand(agyHookPath, platform));
  }
  return addManagedHook(
    current,
    managedToolGuardCommand(hookPath, platform, kind === "codex" ? codexHookArgs(platform) : ""),
    [GUARDED_TOOL_MATCHER, TOOL_GUARD_MCP_MATCHER],
  );
};

const hasManagedHook = (config: JsonObject) =>
  JSON.stringify(config).includes(TOOL_GUARD_MANAGED_MARKER);
const sameJson = (left: JsonObject, right: JsonObject) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * Brings the entries this lifecycle wrote up to date, so a build that guards more tools covers an
 * existing install without turning the guard off and on. A config without an entry stays as it is:
 * the user removed it, and Settings reports it. Returns whether a Codex entry changed.
 */
const refreshManagedHooks = Effect.fn("refreshManagedHooks")(function* (
  managed: ToolGuardManagedPaths,
) {
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return false;
  const changed = yield* Effect.forEach(yield* allProviderHookTargets(home), (target) =>
    Effect.gen(function* () {
      const current = yield* readJson(target.path);
      if (!hasManagedHook(current)) return false;
      const next = withManagedHook(current, target.kind, managed.hook, managed.agyHook, platform);
      if (sameJson(next, current)) return false;
      yield* writeJson(target.path, next);
      return target.kind === "codex";
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(`Tool Guard hook in ${target.path} could not be refreshed`, cause).pipe(
          Effect.as(false),
        ),
      ),
    ),
  );
  return changed.some(Boolean);
});

const setManagedHooksEnabled = Effect.fn("setManagedHooksEnabled")(function* (
  enabled: boolean,
  hookPath: string,
  agyHookPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return;
  yield* Effect.forEach(
    yield* allProviderHookTargets(home),
    ({ path: configPath, kind }) =>
      Effect.gen(function* () {
        if (!enabled && !(yield* fileSystem.exists(configPath))) return;
        const current = yield* readJson(configPath);
        const next = enabled
          ? withManagedHook(current, kind, hookPath, agyHookPath, platform)
          : removeManagedHook(current);
        yield* writeJson(configPath, next);
      }).pipe(
        // Turning off must not fail on a config the user broke. The hook it may still hold
        // allows everything once the runtime is off.
        enabled ? Effect.asVoid : Effect.catchCause(() => Effect.void),
      ),
    { discard: true },
  );
});

// "absent" only when nothing is at the path. A symbolic link, a directory, or a file that
// cannot be read reads as "" so it is treated as the user's and never written or removed.
const readManagedOpencodePlugin = Effect.fn("readManagedOpencodePlugin")(function* (
  target: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const isLink = yield* fileSystem.readLink(target).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (isLink) return "";
  const info = yield* fileSystem.stat(target).pipe(Effect.option);
  if (Option.isNone(info)) return "absent" as const;
  if (info.value.type !== "File") return "";
  return yield* fileSystem.readFileString(target).pipe(Effect.orElseSucceed(() => ""));
});

/**
 * The rendered plugin carries the managed marker, so only files this lifecycle wrote are
 * replaced or removed. Anything else at the target path, including an empty file or a
 * symbolic link, is left alone and reported.
 */
const installManagedOpencodePlugin = Effect.fn("installManagedOpencodePlugin")(function* (
  managed: ToolGuardManagedPaths,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return { plugin: null, warning: null };
  // This build's template first, so an upgrade re-renders the plugin; then the copy an
  // earlier install staged.
  const resources = yield* resolveResources();
  const templatePaths = [
    ...(resources.scripts ? [path.join(resources.scripts, OPENCODE_PLUGIN_TEMPLATE)] : []),
    managed.opencodePlugin,
  ];
  let template = "";
  for (const templatePath of templatePaths) {
    template = yield* fileSystem.readFileString(templatePath).pipe(Effect.orElseSucceed(() => ""));
    if (template) break;
  }
  if (!template) {
    return {
      plugin: null,
      warning:
        "This d4research build has no OpenCode Tool Guard plugin; OpenCode tool calls are not guarded.",
    };
  }
  const target = opencodePluginTargetPath(home, environment, path);
  const existing = yield* readManagedOpencodePlugin(target);
  if (existing !== "absent" && !existing.includes(TOOL_GUARD_MANAGED_MARKER)) {
    return {
      plugin: null,
      warning: `A file d4research did not write is at ${target}, so it was left in place; OpenCode tool calls are not guarded by d4research.`,
    };
  }
  yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
  yield* fileSystem.writeFileString(target, renderOpencodePlugin(template, managed.root));
  const external = [
    ...(yield* findExternalOpencodeGuardPlugins()),
    ...(yield* findExternalOpencodeGuardConfigs()),
  ];
  return {
    plugin: target,
    warning:
      external.length > 0
        ? `Other OpenCode Tool Guard plugins also run, so OpenCode tool calls are checked twice: ${external.join(", ")}.`
        : null,
  };
});

const removeManagedOpencodePlugin = Effect.fn("removeManagedOpencodePlugin")(function* (
  home: string,
  environment: NodeJS.ProcessEnv,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = opencodePluginTargetPath(home, environment, path);
  const existing = yield* readManagedOpencodePlugin(target);
  if (existing !== "absent" && existing.includes(TOOL_GUARD_MANAGED_MARKER)) {
    yield* fileSystem.remove(target);
  }
});

/**
 * Codex skips a user hook until its current hash is recorded as trusted in config.toml.
 * Enabling the guard is the user's consent, so record it through Codex's own API, which
 * owns the hash format. Returns a warning when Codex is set up but the hook stays untrusted.
 */
const trustManagedCodexHook = Effect.fn("trustManagedCodexHook")(function* (hookPath: string) {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return null;
  const codexHomes = (yield* allProviderHookTargets(home))
    .filter((target) => target.kind === "codex")
    .map((target) => path.dirname(target.path));
  const warnings = yield* Effect.forEach(codexHomes, (codexHome) =>
    trustManagedCodexHookIn(hookPath, home, codexHome),
  );
  return warnings.find((warning) => warning !== null) ?? null;
});

const trustManagedCodexHookIn = Effect.fn("trustManagedCodexHookIn")(function* (
  hookPath: string,
  home: string,
  codexHome: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  if (!(yield* fileSystem.exists(path.join(codexHome, "config.toml")))) return null;
  const command = managedToolGuardCommand(hookPath, platform, codexHookArgs(platform));
  return yield* Effect.gen(function* () {
    const { client } = yield* withCodexAppServerClient({
      binaryPath: "codex",
      homePath: codexHome,
      cwd: home,
    });
    const listed = yield* client.request("hooks/list", { cwds: [home] });
    const hooks = listed.data
      .flatMap((entry) => entry.hooks)
      .filter((candidate) => "command" in candidate && candidate.command === command);
    if (hooks.length === 0) {
      return "Codex did not load the Tool Guard hook; Codex commands are not guarded.";
    }
    const untrusted = hooks.filter((hook) => hook.trustStatus !== "trusted");
    if (untrusted.length === 0) return null;
    yield* client.request("config/batchWrite", {
      edits: [
        {
          keyPath: "hooks.state",
          value: Object.fromEntries(
            untrusted.map((hook) => [hook.key, { trusted_hash: hook.currentHash }]),
          ),
          mergeStrategy: "upsert",
        },
      ],
      reloadUserConfig: true,
    });
    return null;
  }).pipe(
    Effect.scoped,
    Effect.timeout("20 seconds"),
    Effect.catchCause(() =>
      Effect.succeed(
        "Codex could not trust the Tool Guard hook; Codex commands are not guarded. Trust it with /hooks in Codex.",
      ),
    ),
  );
});

const withWarning = (message: string, warning: string | null) =>
  warning ? `${message} ${warning}` : message;

const validateProviderHookConfigs = Effect.fn("validateProviderHookConfigs")(function* () {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return;
  yield* Effect.forEach(externalToolGuardHookPaths(home, path), readJson, { discard: true });
});

/** The wrapper denies every call when Core cannot run, so only a runnable file counts. */
export const isRunnableToolGuardCore = Effect.fn("isRunnableToolGuardCore")(function* (
  candidate: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const info = yield* fileSystem.stat(candidate).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") return false;
  return platform === "win32" || (info.value.mode & 0o111) !== 0;
});

/** The `tg` a wrapper runs when no Core path is pinned. */
export const toolGuardCorePathCandidates = Effect.fn("toolGuardCorePathCandidates")(function* () {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const binaryName = platform === "win32" ? "tg.exe" : "tg";
  return (environment.PATH ?? "")
    .split(platform === "win32" ? ";" : ":")
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter(Boolean)
    .map((entry) => path.join(entry, binaryName));
});

export const findToolGuardBinary = Effect.fn("findToolGuardBinary")(function* () {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  const binaryName = platform === "win32" ? "tg.exe" : "tg";
  const candidates = [
    environment.T3RESEARCH_TOOL_GUARD_BIN,
    ...(yield* toolGuardCorePathCandidates()),
    home ? path.join(home, "workspace", "github", "tool-guard-core", "bin", binaryName) : undefined,
    home ? path.join(home, "tools", "tg-guard", binaryName) : undefined,
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (yield* isRunnableToolGuardCore(candidate)) return candidate;
  }
  return null;
});

const resolveResources = Effect.fn("resolveToolGuardResources")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const bundled = path.join(import.meta.dirname, "tool-guard");
  const repositoryRoot = path.resolve(import.meta.dirname, "../../..");
  const profilesCandidates = [
    environment.D4RESEARCH_TOOL_GUARD_RESOURCES
      ? path.join(environment.D4RESEARCH_TOOL_GUARD_RESOURCES, "profiles")
      : undefined,
    path.join(bundled, "profiles"),
    path.join(repositoryRoot, "ops", "tool-guard", "profiles"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  const scriptsCandidates = [
    environment.D4RESEARCH_TOOL_GUARD_RESOURCES
      ? path.join(environment.D4RESEARCH_TOOL_GUARD_RESOURCES, "scripts")
      : undefined,
    path.join(bundled, "scripts"),
    path.join(repositoryRoot, "scripts"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  let profiles: string | undefined;
  for (const candidate of profilesCandidates) {
    if (yield* fileSystem.exists(candidate)) {
      profiles = candidate;
      break;
    }
  }
  let scripts: string | undefined;
  const suffix = platform === "win32" ? ".ps1" : "";
  const required = [
    `t3research-tool-guard-hook${suffix}`,
    `t3research-tool-guard-agy-hook${suffix}`,
    OPENCODE_PLUGIN_TEMPLATE,
  ];
  for (const candidate of scriptsCandidates) {
    const present = yield* Effect.forEach(required, (name) =>
      fileSystem.exists(path.join(candidate, name)),
    );
    if (present.every(Boolean)) {
      scripts = candidate;
      break;
    }
  }
  return { profiles, scripts };
});

export const readToolGuardManifest = Effect.fn("readToolGuardManifest")(function* (
  manifestPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  if (!(yield* fileSystem.exists(manifestPath))) return null;
  const value = yield* readJson(manifestPath);
  const replaced = Option.getOrUndefined(decodeReplacedIntegrations(value.replaced));
  return {
    // Rewrites start from the stored value, so a record this build cannot decode is kept.
    raw: value,
    enabled: value.enabled === true,
    installedAt: typeof value.installedAt === "string" ? value.installedAt : null,
    replaced,
    replacedUnreadable: value.replaced !== undefined && replaced === undefined,
  };
});

/**
 * Writes the OpenCode plugin, then switches the runtime on. OpenCode reads plugins only when a
 * server starts and d4research restarts a server only when the switch changes, so a server that
 * started between the two steps in the other order would run without the plugin until it idled.
 * Returns the OpenCode warning or null.
 */
const enableToolGuardRuntime = Effect.fn("enableToolGuardRuntime")(function* (
  managed: ToolGuardManagedPaths,
) {
  const opencode = yield* installManagedOpencodePlugin(managed).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed({
        plugin: null,
        warning: `The OpenCode Tool Guard plugin could not be written, so OpenCode tool calls are not guarded: ${String(cause)}`,
      }),
    ),
  );
  const binary = yield* findToolGuardBinary();
  setToolGuardRuntimeEnabled(true, managed.hook, binary ?? undefined, opencode.plugin ?? undefined);
  return opencode.warning;
});

/**
 * Copies this build's wrappers into the managed install, and on install its profiles too.
 * Startup and enable refresh only the wrappers, so a wrapper fix reaches an existing install
 * while policy edits saved in the managed profiles survive. A changed script is written beside
 * its target and renamed over it, because bash reads a running script from disk as it goes.
 */
const installToolGuardResources = Effect.fn("installToolGuardResources")(function* (
  managed: ToolGuardManagedPaths,
  copyProfiles: boolean,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const resources = yield* resolveResources();
  if (!resources.profiles || !resources.scripts) return false;
  const suffix = platform === "win32" ? ".ps1" : "";
  yield* fileSystem.makeDirectory(path.dirname(managed.hook), { recursive: true });
  if (copyProfiles) {
    yield* fileSystem.copy(resources.profiles, managed.profiles, { overwrite: true });
  }
  const scripts = [
    [`t3research-tool-guard-hook${suffix}`, managed.hook],
    [`t3research-tool-guard-agy-hook${suffix}`, managed.agyHook],
    [OPENCODE_PLUGIN_TEMPLATE, managed.opencodePlugin],
    ...(platform === "win32"
      ? []
      : ([["t3research-tool-guard-reviewer", managed.reviewer]] as const)),
  ] as const;
  for (const [name, target] of scripts) {
    const content = yield* fileSystem.readFileString(path.join(resources.scripts, name));
    const current = yield* fileSystem.readFileString(target).pipe(Effect.orElseSucceed(() => null));
    if (current === content) continue;
    const staged = `${target}.new`;
    yield* fileSystem.writeFileString(staged, content);
    if (platform !== "win32") yield* fileSystem.chmod(staged, 0o755);
    yield* fileSystem.rename(staged, target);
  }
  return true;
});

export const initializeToolGuardRuntime = Effect.fn("initializeToolGuardRuntime")(
  function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const platform = yield* HostProcess.Platform;
    const managed = managedToolGuardPaths(config.stateDir, path, platform);
    yield* fileSystem.remove(managed.legacyBinaryDir, { recursive: true, force: true });
    const manifest = yield* readToolGuardManifest(managed.manifest);
    // A failed refresh keeps the installed wrappers; it must not leave an enabled guard off.
    if (manifest) {
      yield* installToolGuardResources(managed, false).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Tool Guard wrappers could not be refreshed", cause),
        ),
      );
    }
    if (manifest?.enabled === true) {
      // Re-renders the plugin, so an upgraded server's plugin replaces the one an older build wrote.
      const warning = yield* enableToolGuardRuntime(managed);
      if (warning) yield* Effect.logWarning(warning);
      if (yield* refreshManagedHooks(managed)) {
        const codexWarning = yield* trustManagedCodexHook(managed.hook);
        if (codexWarning) yield* Effect.logWarning(codexWarning);
      }
    } else setToolGuardRuntimeEnabled(false);
  },
  // A broken Tool Guard install must not stop the server; Settings reports its state.
  Effect.catchCause((cause) => Effect.logError("Tool Guard could not be initialized", cause)),
);

const toolGuardLifecycleLock = Semaphore.makeUnsafe(1);

export const manageToolGuard = Effect.fn("manageToolGuard")(
  function* (action: ToolGuardLifecycleAction) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const platform = yield* HostProcess.Platform;
    const managed = managedToolGuardPaths(config.stateDir, path, platform);
    const manifest = yield* readToolGuardManifest(managed.manifest);
    // Only adding hooks needs every config readable; disable and uninstall skip a broken one.
    if (action !== "disable" && action !== "uninstall") yield* validateProviderHookConfigs();

    if (action === "install" || action === "replace-external") {
      if (manifest) return { ok: true, message: "d4research Tool Guard is already installed." };
      const externalHookDetected = yield* hasExternalToolGuardHook();
      if (action === "install" && externalHookDetected) {
        return {
          ok: false,
          message:
            "An external Tool Guard hook is already configured. Remove it before installing the d4research-managed integration.",
        };
      }
      if (!(yield* findToolGuardBinary())) {
        return {
          ok: false,
          message: `Tool Guard Core was not found. Install it from ${TOOL_GUARD_CORE_URL}/releases or set T3RESEARCH_TOOL_GUARD_BIN, then retry.`,
        };
      }
      const resources = yield* resolveResources();
      if (!resources.profiles || !resources.scripts) {
        return {
          ok: false,
          message: "This d4research build does not contain Tool Guard resources.",
        };
      }
      if (action === "replace-external" && !externalHookDetected) {
        return { ok: false, message: "No external Tool Guard hook was found to replace." };
      }
      yield* installToolGuardResources(managed, true);
      const installedAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso));
      const manifestFor = (enabled: boolean, replaced?: ReplacedToolGuardIntegrations) => ({
        version: 1,
        enabled,
        installedAt,
        ...(replaced ? { replaced } : {}),
      });
      // Until the managed hooks are in place the install is recorded as disabled.
      const replacement =
        action === "replace-external"
          ? yield* removeExternalToolGuardHooksFromConfigs(managed.manifest, (replaced) =>
              manifestFor(false, replaced),
            ).pipe(
              Effect.onError(() =>
                fileSystem.remove(managed.manifest, { force: true }).pipe(Effect.ignore),
              ),
            )
          : null;
      const replacedWarning = replacement?.warning ?? null;
      // A failure here leaves the install recorded as disabled, with its replace record intact.
      yield* setManagedHooksEnabled(true, managed.hook, managed.agyHook);
      yield* writeJson(managed.manifest, manifestFor(true, replacement?.replaced));
      const opencodeWarning = yield* enableToolGuardRuntime(managed);
      const codexWarning = yield* trustManagedCodexHook(managed.hook);
      return {
        ok: true,
        message: withWarning(
          withWarning(
            withWarning("d4research Tool Guard was installed and enabled.", replacedWarning),
            codexWarning,
          ),
          opencodeWarning,
        ),
      };
    }

    if (!manifest) return { ok: false, message: "d4research Tool Guard is not installed." };

    if (action === "enable") {
      if (!(yield* findToolGuardBinary())) {
        return {
          ok: false,
          message: `Tool Guard Core was not found. Install it from ${TOOL_GUARD_CORE_URL}/releases or set T3RESEARCH_TOOL_GUARD_BIN, then retry.`,
        };
      }
      yield* installToolGuardResources(managed, false);
      yield* setManagedHooksEnabled(true, managed.hook, managed.agyHook);
      yield* writeJson(managed.manifest, { ...manifest.raw, version: 1, enabled: true });
      const opencodeWarning = yield* enableToolGuardRuntime(managed);
      const codexWarning = yield* trustManagedCodexHook(managed.hook);
      return {
        ok: true,
        message: withWarning(
          withWarning("d4research Tool Guard is enabled.", codexWarning),
          opencodeWarning,
        ),
      };
    }

    yield* setManagedHooksEnabled(false, managed.hook, managed.agyHook);
    const environment = yield* HostProcess.Environment;
    const home = toolGuardHome(platform, environment);
    if (home) yield* removeManagedOpencodePlugin(home, environment);
    if (action === "disable") {
      yield* writeJson(managed.manifest, { ...manifest.raw, version: 1, enabled: false });
      setToolGuardRuntimeEnabled(false);
      return {
        ok: true,
        message: "d4research Tool Guard is disabled; native provider permissions are active.",
      };
    }

    const restored = manifest.replaced
      ? yield* restoreReplacedToolGuardIntegrations(manifest.replaced)
      : null;
    const restoreWarning = restored?.warning ?? null;
    // The manifest may hold the only copy of a user's hooks; it is deleted only once they are safe.
    if (restored && restored.unrestored.length > 0) {
      yield* writeJson(managed.manifest, {
        ...manifest.raw,
        version: 1,
        enabled: false,
        replaced: { hooks: restored.unrestored, plugins: [] },
      });
      setToolGuardRuntimeEnabled(false);
      return {
        ok: false,
        message: `Tool Guard is disabled but not uninstalled: the hooks it replaced could not be written back or saved. Make ${[...new Set(restored.unrestored.map((hook) => hook.config))].join(", ")} writable, then uninstall again.`,
      };
    }
    let unreadableWarning: string | null = null;
    if (manifest.replacedUnreadable) {
      const saved = path.join(path.dirname(managed.root), "replaced-integrations.json");
      yield* writeJson(saved, { replaced: manifest.raw.replaced ?? null });
      unreadableWarning = `The record of the Tool Guard hooks replaced at install could not be read, so nothing was restored; it is saved in ${saved}.`;
    }
    yield* fileSystem.remove(managed.root, { recursive: true, force: true });
    setToolGuardRuntimeEnabled(false);
    return {
      ok: true,
      message: withWarning(
        manifest.replaced && manifest.replaced.hooks.length + manifest.replaced.plugins.length > 0
          ? "d4research Tool Guard was uninstalled and the Tool Guard hooks it replaced were restored."
          : "d4research Tool Guard was uninstalled.",
        restoreWarning ?? unreadableWarning,
      ),
    };
  },
  // Two requests at once could both see no manifest, and the second would overwrite the
  // replace record of the first.
  (effect) => toolGuardLifecycleLock.withPermits(1)(effect),
  Effect.catchCause((cause) =>
    Effect.succeed({
      ok: false,
      message: `Tool Guard lifecycle action failed: ${String(cause)}`,
    }),
  ),
);
