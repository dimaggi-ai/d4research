import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as HostProcess from "@d4research/shared/HostProcess";

import * as ServerConfig from "./config.ts";
import { withCodexAppServerClient } from "./provider/CodexProvider.ts";
import { setToolGuardRuntimeEnabled } from "@d4research/shared/toolGuardRuntime";

export const TOOL_GUARD_MANAGED_MARKER = "d4research-tool-guard-managed";
const CODEX_HOOK_ARGS = "--escalate-as-deny";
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

export function addManagedHook(config: unknown, hookPath: string): JsonObject {
  // Replace rather than keep an existing entry, so enabling picks up a changed command.
  const root = removeManagedHook(config);
  const hooks = { ...objectValue(root.hooks) };
  const existing = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  hooks.PreToolUse = [
    ...existing,
    {
      matcher:
        "Bash|Edit|Write|NotebookEdit|run_command|write_to_file|replace_file_content|multi_replace_file_content",
      hooks: [
        {
          type: "command",
          command: hookPath,
          timeout: 30,
          marker: TOOL_GUARD_MANAGED_MARKER,
        },
      ],
    },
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

export function removeExternalToolGuardHooks(config: unknown): JsonObject {
  const root = { ...objectValue(config) };
  const hooks = { ...objectValue(root.hooks) };
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    const remaining = entries.filter((entry) => !isExternalToolGuardEntry(entry));
    if (remaining.length === 0) delete hooks[event];
    else hooks[event] = remaining;
  }
  if (Object.keys(hooks).length === 0) delete root.hooks;
  else root.hooks = hooks;
  return root;
}

const OPENCODE_PLUGIN_TEMPLATE = "t3research-tool-guard-opencode-plugin.js";
const OPENCODE_PLUGIN_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".mts"];
// Replace-external renames rather than deletes a user's plugin, so it can be restored.
export const REPLACED_OPENCODE_PLUGIN_SUFFIX = ".replaced-by-d4research";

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

const parseJsonObject = (content: string): JsonObject => {
  return objectValue(JSON.parse(content));
};

const readJson = Effect.fn("readToolGuardJson")(function* (filePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const content = yield* fileSystem.readFileString(filePath).pipe(Effect.orElseSucceed(() => "{}"));
  return parseJsonObject(content);
});

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

const writeJson = Effect.fn("writeToolGuardJson")(function* (filePath: string, value: JsonObject) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
  yield* fileSystem.writeFileString(filePath, `${yield* encodeJson(value)}\n`);
});

const providerHookPaths = (home: string, path: Pick<Path.Path, "join">) => [
  path.join(home, ".claude", "settings.json"),
  path.join(home, ".codex", "hooks.json"),
  path.join(home, ".gemini", "config", "hooks.json"),
];

export const externalToolGuardHookPaths = (home: string, path: Pick<Path.Path, "join">) => [
  ...providerHookPaths(home, path),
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

const hasExternalToolGuardHook = Effect.fn("hasExternalToolGuardHook")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return false;
  if ((yield* findExternalOpencodeGuardPlugins()).length > 0) return true;
  const contents = yield* Effect.forEach(externalToolGuardHookPaths(home, path), (configPath) =>
    fileSystem.readFileString(configPath).pipe(Effect.orElseSucceed(() => "")),
  );
  return contents.some(
    (content) =>
      /tool[-_ ]?guard|tg-guard|\/tg hook/iu.test(content) &&
      !content.includes(TOOL_GUARD_MANAGED_MARKER),
  );
});

const removeExternalToolGuardHooksFromConfigs = Effect.fn(
  "removeExternalToolGuardHooksFromConfigs",
)(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return null;
  yield* Effect.forEach(
    externalToolGuardHookPaths(home, path),
    (configPath) =>
      Effect.gen(function* () {
        if (!(yield* fileSystem.exists(configPath))) return;
        const current = yield* readJson(configPath);
        const next = removeExternalToolGuardHooks(current);
        const encode = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
        if ((yield* encode(current)) !== (yield* encode(next))) yield* writeJson(configPath, next);
      }),
    { discard: true },
  );
  const plugins = yield* findExternalOpencodeGuardPlugins();
  yield* Effect.forEach(
    plugins,
    (pluginPath) =>
      fileSystem.rename(pluginPath, `${pluginPath}${REPLACED_OPENCODE_PLUGIN_SUFFIX}`),
    { discard: true },
  );
  return plugins.length > 0
    ? `External OpenCode Tool Guard plugins were renamed with the ${REPLACED_OPENCODE_PLUGIN_SUFFIX} suffix: ${plugins.join(", ")}.`
    : null;
});

const setManagedHooksEnabled = Effect.fn("setManagedHooksEnabled")(function* (
  enabled: boolean,
  hookPath: string,
  agyHookPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return;
  yield* Effect.forEach(
    providerHookPaths(home, path),
    (configPath) =>
      Effect.gen(function* () {
        if (!enabled && !(yield* fileSystem.exists(configPath))) return;
        const current = yield* readJson(configPath);
        const providerHookCommand = configPath.includes(`${path.sep}.gemini${path.sep}`)
          ? managedToolGuardCommand(agyHookPath, platform)
          : configPath.includes(`${path.sep}.codex${path.sep}`)
            ? managedToolGuardCommand(hookPath, platform, CODEX_HOOK_ARGS)
            : managedToolGuardCommand(hookPath, platform);
        const next = enabled
          ? addManagedHook(current, providerHookCommand)
          : removeManagedHook(current);
        yield* writeJson(configPath, next);
      }),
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
 * OpenCode has no hook config to edit; its guard is a plugin file. The rendered
 * plugin carries the managed marker, so only files this lifecycle wrote are ever
 * replaced or removed. Anything else at the target path, including an empty file
 * or a symbolic link, is left alone and reported. Returns a warning or null.
 */
const installManagedOpencodePlugin = Effect.fn("installManagedOpencodePlugin")(function* (
  managed: ToolGuardManagedPaths,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home) return null;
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
    return "This d4research build has no OpenCode Tool Guard plugin; OpenCode tool calls are not guarded.";
  }
  const target = opencodePluginTargetPath(home, environment, path);
  const existing = yield* readManagedOpencodePlugin(target);
  if (existing !== "absent" && !existing.includes(TOOL_GUARD_MANAGED_MARKER)) {
    return `A file d4research did not write is at ${target}, so it was left in place; OpenCode tool calls are not guarded by d4research.`;
  }
  yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
  yield* fileSystem.writeFileString(target, renderOpencodePlugin(template, managed.root));
  const external = yield* findExternalOpencodeGuardPlugins();
  return external.length > 0
    ? `Other OpenCode Tool Guard plugins also run, so OpenCode tool calls are checked twice: ${external.join(", ")}.`
    : null;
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
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  if (!home || !(yield* fileSystem.exists(path.join(home, ".codex", "config.toml")))) return null;
  const command = managedToolGuardCommand(hookPath, platform, CODEX_HOOK_ARGS);
  return yield* Effect.gen(function* () {
    const { client } = yield* withCodexAppServerClient({
      binaryPath: "codex",
      homePath: path.join(home, ".codex"),
      cwd: home,
    });
    const listed = yield* client.request("hooks/list", { cwds: [home] });
    const hook = listed.data
      .flatMap((entry) => entry.hooks)
      .find((candidate) => "command" in candidate && candidate.command === command);
    if (!hook) return "Codex did not load the Tool Guard hook; Codex commands are not guarded.";
    if (hook.trustStatus === "trusted") return null;
    yield* client.request("config/batchWrite", {
      edits: [
        {
          keyPath: "hooks.state",
          value: { [hook.key]: { trusted_hash: hook.currentHash } },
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

export const findToolGuardBinary = Effect.fn("findToolGuardBinary")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = toolGuardHome(platform, environment);
  const binaryName = platform === "win32" ? "tg.exe" : "tg";
  const pathSeparator = platform === "win32" ? ";" : ":";
  const pathCandidates = (environment.PATH ?? "")
    .split(pathSeparator)
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter(Boolean)
    .map((entry) => path.join(entry, binaryName));
  const candidates = [
    environment.T3RESEARCH_TOOL_GUARD_BIN,
    ...pathCandidates,
    home ? path.join(home, "workspace", "github", "tool-guard-core", "bin", binaryName) : undefined,
    home ? path.join(home, "tools", "tg-guard", binaryName) : undefined,
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (yield* fileSystem.exists(candidate)) return candidate;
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
  const hookName = `t3research-tool-guard-hook${platform === "win32" ? ".ps1" : ""}`;
  for (const candidate of scriptsCandidates) {
    if (
      (yield* fileSystem.exists(path.join(candidate, hookName))) &&
      (yield* fileSystem.exists(path.join(candidate, OPENCODE_PLUGIN_TEMPLATE)))
    ) {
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
  return {
    enabled: value.enabled === true,
    installedAt: typeof value.installedAt === "string" ? value.installedAt : null,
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
  const opencodeWarning = yield* installManagedOpencodePlugin(managed).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed(
        `The OpenCode Tool Guard plugin could not be written, so OpenCode tool calls are not guarded: ${String(cause)}`,
      ),
    ),
  );
  const binary = yield* findToolGuardBinary();
  setToolGuardRuntimeEnabled(true, managed.hook, binary ?? undefined);
  return opencodeWarning;
});

export const initializeToolGuardRuntime = Effect.fn("initializeToolGuardRuntime")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const managed = managedToolGuardPaths(config.stateDir, path, platform);
  yield* fileSystem.remove(managed.legacyBinaryDir, { recursive: true, force: true });
  const manifest = yield* readToolGuardManifest(managed.manifest);
  if (manifest?.enabled === true) {
    // Re-renders the plugin, so an upgraded server's plugin replaces the one an older build wrote.
    const warning = yield* enableToolGuardRuntime(managed);
    if (warning) yield* Effect.logWarning(warning);
  } else setToolGuardRuntimeEnabled(false);
});

export const manageToolGuard = Effect.fn("manageToolGuard")(
  function* (action: ToolGuardLifecycleAction) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const platform = yield* HostProcess.Platform;
    const managed = managedToolGuardPaths(config.stateDir, path, platform);
    const manifest = yield* readToolGuardManifest(managed.manifest);
    yield* validateProviderHookConfigs();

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
      yield* fileSystem.makeDirectory(path.dirname(managed.hook), { recursive: true });
      yield* fileSystem.copy(resources.profiles, managed.profiles, { overwrite: true });
      yield* fileSystem.copyFile(
        path.join(
          resources.scripts,
          `t3research-tool-guard-hook${platform === "win32" ? ".ps1" : ""}`,
        ),
        managed.hook,
      );
      yield* fileSystem.copyFile(
        path.join(
          resources.scripts,
          `t3research-tool-guard-agy-hook${platform === "win32" ? ".ps1" : ""}`,
        ),
        managed.agyHook,
      );
      yield* fileSystem.copyFile(
        path.join(resources.scripts, OPENCODE_PLUGIN_TEMPLATE),
        managed.opencodePlugin,
      );
      if (platform !== "win32") {
        yield* fileSystem.copyFile(
          path.join(resources.scripts, "t3research-tool-guard-reviewer"),
          managed.reviewer,
        );
        yield* fileSystem.chmod(managed.hook, 0o755);
        yield* fileSystem.chmod(managed.agyHook, 0o755);
        yield* fileSystem.chmod(managed.reviewer, 0o755);
      }
      const replacedWarning =
        action === "replace-external" ? yield* removeExternalToolGuardHooksFromConfigs() : null;
      const installedAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso));
      yield* writeJson(managed.manifest, {
        version: 1,
        enabled: true,
        installedAt,
      });
      yield* setManagedHooksEnabled(true, managed.hook, managed.agyHook);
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
      yield* writeJson(managed.manifest, { ...manifest, version: 1, enabled: true });
      yield* setManagedHooksEnabled(true, managed.hook, managed.agyHook);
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
      yield* writeJson(managed.manifest, { ...manifest, version: 1, enabled: false });
      setToolGuardRuntimeEnabled(false);
      return {
        ok: true,
        message: "d4research Tool Guard is disabled; native provider permissions are active.",
      };
    }

    yield* fileSystem.remove(managed.root, { recursive: true, force: true });
    setToolGuardRuntimeEnabled(false);
    return { ok: true, message: "d4research Tool Guard was uninstalled." };
  },
  Effect.catchCause((cause) =>
    Effect.succeed({
      ok: false,
      message: `Tool Guard lifecycle action failed: ${String(cause)}`,
    }),
  ),
);
