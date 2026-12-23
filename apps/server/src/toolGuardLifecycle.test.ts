// oxlint-disable effecttsgo/node-builtin-import -- carried over from the fork's Effect language-service suppression
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@d4research/shared/HostProcess";
import {
  setToolGuardRuntimeEnabled,
  sharedToolGuardEnvironment,
  toolGuardEnvironment,
} from "@d4research/shared/toolGuardRuntime";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import * as ServerConfig from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import {
  addManagedHook,
  externalToolGuardHookEntries,
  findToolGuardBinary,
  initializeToolGuardRuntime,
  managedToolGuardPaths,
  managedToolGuardCommand,
  manageToolGuard,
  opencodePluginTargetPath,
  removeManagedHook,
  removeExternalToolGuardHooks,
  renderOpencodePlugin,
  REPLACED_OPENCODE_PLUGIN_SUFFIX,
  restoreToolGuardHooks,
  TOOL_GUARD_MANAGED_MARKER,
} from "./toolGuardLifecycle.ts";
import { readToolGuardStatus } from "./toolGuardStatus.ts";

const OPENCODE_PLUGIN_TEMPLATE = NodePath.resolve(
  import.meta.dirname,
  "../../../scripts/t3research-tool-guard-opencode-plugin.js",
);

describe("Tool Guard hook configuration", () => {
  it("adds and removes only the d4research-managed hook", () => {
    const original = {
      hooks: {
        PreToolUse: [{ matcher: "Existing", hooks: [{ command: "/external/hook" }] }],
      },
      untouched: true,
    };
    const installed = addManagedHook(original, "/managed/hook");
    expect(JSON.stringify(installed)).toContain(TOOL_GUARD_MANAGED_MARKER);
    expect((installed.hooks as { PreToolUse: unknown[] }).PreToolUse).toHaveLength(2);

    const removed = removeManagedHook(installed);
    expect(removed).toEqual(original);
  });

  it("runs the hook for every Claude file tool the wrapper fails closed for", () => {
    const installed = addManagedHook({}, "/managed/hook") as {
      hooks: { PreToolUse: Array<{ matcher: string }> };
    };
    expect(installed.hooks.PreToolUse[0]!.matcher.split("|")).toEqual(
      expect.arrayContaining(["Bash", "Edit", "MultiEdit", "Write", "NotebookEdit"]),
    );
  });

  it("builds native managed paths and hook commands for Windows", () => {
    const paths = managedToolGuardPaths("C:\\state", NodePath.win32, "win32");
    expect(paths.legacyBinaryDir).toBe("C:\\state\\tool-guard\\integration\\bin");
    expect(paths.hook).toBe(
      "C:\\state\\tool-guard\\integration\\scripts\\t3research-tool-guard-hook.ps1",
    );
    expect(managedToolGuardCommand(paths.hook, "win32")).toBe(
      'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\\state\\tool-guard\\integration\\scripts\\t3research-tool-guard-hook.ps1"',
    );
  });

  it("removes only external Tool Guard entries across hook events", () => {
    const original = {
      hooks: {
        PreToolUse: [
          { hooks: [{ command: "/tools/tg-guard/hook.sh" }] },
          { hooks: [{ command: "python /hooks/secret-leak-guard.py" }] },
          {
            matcher: "Bash",
            hooks: [{ command: "/opt/bin/tg hook" }, { command: "python /hooks/lint.py" }],
          },
        ],
        PostToolUse: [{ hooks: [{ command: "/tools/tg-guard/hook-postresolve.sh" }] }],
        SessionStart: [{ hooks: [{ command: "python /hooks/session-validator.py" }] }],
      },
      untouched: true,
    };

    const removed = removeExternalToolGuardHooks(original);
    expect(removed).toEqual({
      hooks: {
        PreToolUse: [
          { hooks: [{ command: "python /hooks/secret-leak-guard.py" }] },
          // A hook that shares a matcher group with the guard stays.
          { matcher: "Bash", hooks: [{ command: "python /hooks/lint.py" }] },
        ],
        SessionStart: [{ hooks: [{ command: "python /hooks/session-validator.py" }] }],
      },
      untouched: true,
    });

    // Uninstall puts every group back as it was, and a second restore changes nothing.
    const entries = externalToolGuardHookEntries(original);
    const restored = restoreToolGuardHooks(removed, entries);
    // A restored group may land in another position within its event.
    const sortHooks = (config: unknown): unknown =>
      JSON.parse(
        JSON.stringify(config, (_key, value: unknown) =>
          Array.isArray(value) ? value.map((item) => JSON.stringify(item)).toSorted() : value,
        ),
      );
    expect(sortHooks(restored)).toEqual(sortHooks(original));
    expect(restoreToolGuardHooks(restored, entries)).toEqual(restored);

    // A group the user edited keeps the edit, and its guard hook returns on its own.
    const edited = removeExternalToolGuardHooks(original);
    const lintGroup = {
      matcher: "Bash",
      hooks: [{ command: "python /hooks/lint.py" }, { command: "python /hooks/fmt.py" }],
    };
    (edited.hooks as { PreToolUse: Array<unknown> }).PreToolUse[1] = lintGroup;
    const editedRestore = restoreToolGuardHooks(edited, entries) as {
      hooks: { PreToolUse: Array<unknown> };
    };
    expect(editedRestore.hooks.PreToolUse).toContainEqual(lintGroup);
    expect(editedRestore.hooks.PreToolUse).toContainEqual({
      matcher: "Bash",
      hooks: [{ command: "/opt/bin/tg hook" }],
    });
    expect(restoreToolGuardHooks(editedRestore, entries)).toEqual(editedRestore);

    // Two identical guard groups both come back.
    const twice = {
      hooks: { PreToolUse: [original.hooks.PreToolUse[0], original.hooks.PreToolUse[0]] },
    };
    expect(
      restoreToolGuardHooks(
        removeExternalToolGuardHooks(twice),
        externalToolGuardHookEntries(twice),
      ),
    ).toEqual(twice);
  });
});

it.layer(NodeServices.layer)("Tool Guard Core discovery", (it) => {
  it.effect("prefers an explicit Core binary and otherwise searches PATH", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tool-guard-path-test-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const environment = yield* HostProcess.Environment;
      const binary = NodePath.join(root, "tg");
      const pinned = NodePath.join(root, "tg-pinned");
      yield* Effect.promise(() => NodeFSP.writeFile(binary, "", { mode: 0o755 }));
      yield* Effect.promise(() => NodeFSP.writeFile(pinned, "", { mode: 0o755 }));
      environment.PATH = root;
      expect(yield* findToolGuardBinary()).toBe(binary);
      environment.T3RESEARCH_TOOL_GUARD_BIN = pinned;
      expect(yield* findToolGuardBinary()).toBe(pinned);
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "linux"),
      // A session that d4research guards carries its own Core path, which outranks PATH.
      Effect.provideService(HostProcess.Environment, {
        ...process.env,
        T3RESEARCH_TOOL_GUARD_BIN: undefined,
      }),
    ),
  );
});

// Stages Core, profiles, and scripts in a temporary home, with the real OpenCode plugin template.
const stageLifecycle = Effect.fn("stageLifecycle")(function* (prefix: string) {
  const environment = yield* HostProcess.Environment;
  const root = yield* Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix)));
  const home = NodePath.join(root, "home");
  const resources = NodePath.join(root, "resources");
  const binary = NodePath.join(root, "tg");
  yield* Effect.promise(() =>
    Promise.all([
      NodeFSP.mkdir(NodePath.join(resources, "profiles", "local-coding"), {
        recursive: true,
      }),
      NodeFSP.mkdir(NodePath.join(resources, "profiles", "local-coding-shadow"), {
        recursive: true,
      }),
      NodeFSP.mkdir(NodePath.join(resources, "scripts"), { recursive: true }),
      NodeFSP.mkdir(home, { recursive: true }),
    ]),
  );
  yield* Effect.promise(() =>
    Promise.all([
      NodeFSP.writeFile(binary, "#!/bin/sh\n", { mode: 0o755 }),
      NodeFSP.writeFile(
        NodePath.join(resources, "profiles", "local-coding", "policy.yaml"),
        "mode: enforcement\n",
      ),
      NodeFSP.writeFile(
        NodePath.join(resources, "profiles", "local-coding-shadow", "policy.yaml"),
        "mode: shadow\n",
      ),
      NodeFSP.writeFile(
        NodePath.join(resources, "scripts", "t3research-tool-guard-hook"),
        "#!/bin/sh\n",
      ),
      NodeFSP.writeFile(
        NodePath.join(resources, "scripts", "t3research-tool-guard-agy-hook"),
        "#!/bin/sh\n",
      ),
      NodeFSP.writeFile(
        NodePath.join(resources, "scripts", "t3research-tool-guard-reviewer"),
        "#!/bin/sh\n",
      ),
      NodeFSP.copyFile(
        OPENCODE_PLUGIN_TEMPLATE,
        NodePath.join(resources, "scripts", "t3research-tool-guard-opencode-plugin.js"),
      ),
    ]),
  );
  // The provided environment is a copy, so these writes stay inside the test.
  delete environment.XDG_CONFIG_HOME;
  environment.HOME = home;
  environment.T3RESEARCH_TOOL_GUARD_BIN = binary;
  environment.D4RESEARCH_TOOL_GUARD_RESOURCES = resources;
  return { home, binary, environment };
});

it.layer(NodeServices.layer)("Tool Guard lifecycle", (it) => {
  it.effect("installs, disables, enables, and uninstalls environment-local resources", () =>
    Effect.gen(function* () {
      const { home, binary, environment } = yield* stageLifecycle("d2-tool-guard-test-");

      yield* Effect.promise(() =>
        NodeFSP.mkdir(NodePath.join(home, ".claude"), { recursive: true }).then(() =>
          NodeFSP.writeFile(NodePath.join(home, ".claude/settings.json"), "not-json"),
        ),
      );
      expect((yield* manageToolGuard("install")).ok).toBe(false);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home, ".claude/settings.json"), "utf8"),
        ),
      ).toBe("not-json");
      yield* Effect.promise(() =>
        NodeFSP.writeFile(NodePath.join(home, ".claude/settings.json"), '{"existing":true}\n'),
      );

      expect((yield* manageToolGuard("install")).ok).toBe(true);
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const managed = managedToolGuardPaths(config.stateDir, path, platform);
      expect(yield* Effect.promise(() => NodeFSP.readFile(managed.manifest, "utf8"))).toContain(
        '"enabled": true',
      );
      // Core runs from its system location, never from a private copy, so a tg update applies.
      expect(toolGuardEnvironment({}, "auto").T3RESEARCH_TOOL_GUARD_BIN).toBe(binary);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.access(managed.legacyBinaryDir).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home, ".claude/settings.json"), "utf8"),
        ),
      ).toContain(TOOL_GUARD_MANAGED_MARKER);
      // Codex runs a hook "ask" as allow, so its entry asks the wrapper to block instead.
      const codexHooks = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(home, ".codex/hooks.json"), "utf8"),
      );
      expect(codexHooks).toContain(`${managed.hook} --escalate-as-deny`);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home, ".claude/settings.json"), "utf8"),
        ),
      ).not.toContain("--escalate-as-deny");
      // OpenCode has no hook config to edit; its guard is a plugin file rendered
      // with the managed integration root.
      const pluginTarget = opencodePluginTargetPath(home, environment, path);
      const pluginContent = yield* Effect.promise(() => NodeFSP.readFile(pluginTarget, "utf8"));
      expect(pluginContent).toContain(TOOL_GUARD_MANAGED_MARKER);
      expect(pluginContent).toContain(`const ROOT = ${JSON.stringify(managed.root)};`);

      expect((yield* manageToolGuard("disable")).ok).toBe(true);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home, ".claude/settings.json"), "utf8"),
        ),
      ).not.toContain(TOOL_GUARD_MANAGED_MARKER);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.access(pluginTarget).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false);
      // Enabling without a runnable Core would leave every guarded call denied.
      const notExecutable = NodePath.join(home, "tg-not-executable");
      yield* Effect.promise(() => NodeFSP.writeFile(notExecutable, "", { mode: 0o644 }));
      environment.T3RESEARCH_TOOL_GUARD_BIN = notExecutable;
      const previousPath = environment.PATH;
      environment.PATH = "";
      expect((yield* manageToolGuard("enable")).message).toContain("Core was not found");
      environment.T3RESEARCH_TOOL_GUARD_BIN = binary;
      environment.PATH = previousPath;
      // Enable copies this build's wrapper over the one an older build installed, and keeps
      // the policy edits saved in the managed profile.
      const installedHook = yield* Effect.promise(() => NodeFSP.readFile(managed.hook, "utf8"));
      const editedPolicy = NodePath.join(managed.profiles, "local-coding", "policy.yaml");
      yield* Effect.promise(() =>
        Promise.all([
          NodeFSP.writeFile(managed.hook, "stale"),
          NodeFSP.writeFile(editedPolicy, "mode: enforcement\n# edited\n"),
        ]),
      );
      expect((yield* manageToolGuard("enable")).ok).toBe(true);
      expect(yield* Effect.promise(() => NodeFSP.readFile(managed.hook, "utf8"))).toBe(
        installedHook,
      );
      expect(yield* Effect.promise(() => NodeFSP.readFile(editedPolicy, "utf8"))).toContain(
        "# edited",
      );
      // A wrapper refresh that fails at startup must not leave an enabled guard switched off.
      const bundledHook = NodePath.join(
        environment.D4RESEARCH_TOOL_GUARD_RESOURCES!,
        "scripts",
        "t3research-tool-guard-hook",
      );
      yield* Effect.promise(() => NodeFSP.chmod(bundledHook, 0o000));
      // An entry an older build wrote is brought up to date; a config without one stays as it is.
      const claudeSettings = NodePath.join(home, ".claude/settings.json");
      const codexConfig = NodePath.join(home, ".codex/hooks.json");
      const guarded = yield* Effect.promise(() => NodeFSP.readFile(claudeSettings, "utf8"));
      expect(JSON.parse(guarded).hooks.PreToolUse).toHaveLength(2);
      yield* Effect.promise(() =>
        Promise.all([
          NodeFSP.writeFile(claudeSettings, JSON.stringify(addManagedHook({}, managed.hook))),
          NodeFSP.writeFile(codexConfig, "{}"),
        ]),
      );
      setToolGuardRuntimeEnabled(false);
      expect((yield* readToolGuardStatus()).message).toContain("could not start");
      yield* initializeToolGuardRuntime();
      expect(
        JSON.parse(yield* Effect.promise(() => NodeFSP.readFile(claudeSettings, "utf8"))).hooks,
      ).toEqual(JSON.parse(guarded).hooks);
      expect(yield* Effect.promise(() => NodeFSP.readFile(codexConfig, "utf8"))).toBe("{}");
      yield* Effect.promise(() => NodeFSP.chmod(bundledHook, 0o644));
      expect(sharedToolGuardEnvironment().T3RESEARCH_TOOL_GUARD_MODE).toBe("enforcement");
      expect(yield* Effect.promise(() => NodeFSP.readFile(pluginTarget, "utf8"))).toContain(
        TOOL_GUARD_MANAGED_MARKER,
      );
      // A broken provider config must not block turning the guard off.
      yield* Effect.promise(() =>
        NodeFSP.writeFile(NodePath.join(home, ".codex/hooks.json"), "not-json"),
      );
      expect((yield* manageToolGuard("uninstall")).ok).toBe(true);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.access(pluginTarget).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false);
      expect(
        yield* Effect.promise(() =>
          NodeFSP.access(managed.root).then(
            () => true,
            () => false,
          ),
        ),
      ).toBe(false);
    }).pipe(
      Effect.scoped,
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg" })),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { ...process.env }),
    ),
  );

  it.effect("guards provider instances that run from their own config homes", () =>
    Effect.gen(function* () {
      const { home } = yield* stageLifecycle("d2-tool-guard-instances-");
      const read = (relative: string) =>
        Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(home, relative), "utf8").catch(() => ""),
        );
      expect((yield* manageToolGuard("install")).ok).toBe(true);
      expect(yield* read("claude-work/settings.json")).toContain(TOOL_GUARD_MANAGED_MARKER);
      expect(yield* read("alt-home/.claude/settings.json")).toContain(TOOL_GUARD_MANAGED_MARKER);
      expect(yield* read("codex-work/hooks.json")).toContain("--escalate-as-deny");
      expect(yield* readToolGuardStatus()).toMatchObject({
        needsAttention: false,
        message: "d4research Tool Guard is installed and enabled.",
      });
      // Every config must hold the hook: one that lost it runs unguarded while the others report.
      const write = (relative: string, content: string) =>
        Effect.promise(() => NodeFSP.writeFile(NodePath.join(home, relative), content));
      for (const relative of [".codex/hooks.json", "codex-work/hooks.json"]) {
        const installed = yield* read(relative);
        yield* write(relative, "{}");
        const status = yield* readToolGuardStatus();
        expect(status.needsAttention).toBe(true);
        expect(status.message).toContain(NodePath.join(home, relative));
        yield* write(relative, installed);
      }
      setToolGuardRuntimeEnabled(false);
      expect((yield* readToolGuardStatus()).needsAttention).toBe(true);
      expect((yield* manageToolGuard("disable")).ok).toBe(true);
      expect((yield* readToolGuardStatus()).needsAttention).toBe(false);
      expect(yield* read("claude-work/settings.json")).not.toContain(TOOL_GUARD_MANAGED_MARKER);
      expect(yield* read("codex-work/hooks.json")).not.toContain(TOOL_GUARD_MANAGED_MARKER);
      expect((yield* manageToolGuard("uninstall")).ok).toBe(true);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({
            providerInstances: {
              [ProviderInstanceId.make("claudeWork")]: {
                driver: ProviderDriverKind.make("claudeAgent"),
                config: { configDir: "~/claude-work" },
              },
              [ProviderInstanceId.make("claudeHome")]: {
                driver: ProviderDriverKind.make("claudeAgent"),
                config: { homePath: "~/alt-home" },
              },
              [ProviderInstanceId.make("codexWork")]: {
                driver: ProviderDriverKind.make("codex"),
                environment: [{ name: "CODEX_HOME", value: "~/codex-work", sensitive: false }],
              },
            },
          }),
          ServerConfig.layerTest(process.cwd(), { prefix: "tg-instances" }),
        ),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { ...process.env }),
    ),
  );

  it.effect("installs over provider config files that exist but are empty", () =>
    Effect.gen(function* () {
      const { home } = yield* stageLifecycle("d2-tool-guard-empty-");
      const claudeSettings = NodePath.join(home, ".claude", "settings.json");
      const codexHooks = NodePath.join(home, ".codex", "hooks.json");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.dirname(claudeSettings), { recursive: true });
        await NodeFSP.writeFile(claudeSettings, "");
        await NodeFSP.mkdir(NodePath.dirname(codexHooks), { recursive: true });
        await NodeFSP.writeFile(codexHooks, " \n");
      });
      const installed = yield* manageToolGuard("install");
      expect(installed).toMatchObject({ ok: true });
      for (const config of [claudeSettings, codexHooks]) {
        expect(yield* Effect.promise(() => NodeFSP.readFile(config, "utf8"))).toContain(
          TOOL_GUARD_MANAGED_MARKER,
        );
      }
      expect((yield* manageToolGuard("uninstall")).ok).toBe(true);
    }).pipe(
      Effect.scoped,
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg-empty" })),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { ...process.env }),
    ),
  );

  it.effect("writes the OpenCode plugin before switching the guard on", () =>
    Effect.gen(function* () {
      const { home, environment } = yield* stageLifecycle("d2-tool-guard-order-");
      const path = yield* Path.Path;
      const target = opencodePluginTargetPath(home, environment, path);
      expect((yield* manageToolGuard("install")).ok).toBe(true);
      expect((yield* manageToolGuard("disable")).ok).toBe(true);
      // OpenCode reads plugins only at server start, so a server started once the switch is
      // on must already find the plugin.
      const modesAtPluginWrite: Array<string | undefined> = [];
      const enabled = yield* manageToolGuard("enable").pipe(
        Effect.provideServiceEffect(
          FileSystem.FileSystem,
          Effect.map(FileSystem.FileSystem, (fileSystem) => ({
            ...fileSystem,
            writeFileString: (...args: Parameters<typeof fileSystem.writeFileString>) => {
              if (args[0] === target) {
                modesAtPluginWrite.push(sharedToolGuardEnvironment().T3RESEARCH_TOOL_GUARD_MODE);
              }
              return fileSystem.writeFileString(...args);
            },
          })),
        ),
      );
      expect(enabled.ok).toBe(true);
      expect(modesAtPluginWrite).toEqual([""]);
      expect(sharedToolGuardEnvironment().T3RESEARCH_TOOL_GUARD_MODE).toBe("enforcement");
      expect((yield* manageToolGuard("uninstall")).ok).toBe(true);
    }).pipe(
      Effect.scoped,
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg-order" })),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { ...process.env }),
    ),
  );

  it.effect("renders the integration root as a JavaScript string, `$` sequences included", () =>
    Effect.sync(() => {
      for (const root of ["C:\\state\\tool-guard\\integration", "/tmp/a$$b$'c$&d/integration"]) {
        expect(renderOpencodePlugin("const ROOT = __INTEGRATION_ROOT__;\n", root)).toBe(
          `const ROOT = ${JSON.stringify(root)};\n`,
        );
      }
    }),
  );

  it.effect(
    "renames a user's OpenCode guard plugin on replace and never overwrites an unmanaged file",
    () =>
      Effect.gen(function* () {
        const { home, environment } = yield* stageLifecycle("d2-tool-guard-ext-oc-");
        const path = yield* Path.Path;
        const pluginDir = NodePath.join(home, ".config", "opencode", "plugin");
        const userPlugin = NodePath.join(pluginDir, "toolguard.js");
        // OpenCode also loads plugins/ and ~/.opencode.
        const otherPlugin = NodePath.join(home, ".opencode", "plugins", "guard.ts");
        // OpenCode loads only .js and .ts files, so this one never runs.
        const unloaded = NodePath.join(pluginDir, "guard.mjs");
        // A backup an earlier replace left behind.
        const olderBackup = `${userPlugin}${REPLACED_OPENCODE_PLUGIN_SUFFIX}`;
        // The plugin list in a global config may carry comments, so it is reported, not edited.
        const opencodeConfig = NodePath.join(home, ".config", "opencode", "opencode.jsonc");
        const homeOpencodeConfig = NodePath.join(home, ".opencode", "opencode.json");
        const claudeSettings = NodePath.join(home, ".claude", "settings.json");
        const claudeHooks = {
          hooks: {
            PreToolUse: [{ matcher: "Bash", hooks: [{ command: "/opt/bin/tg hook" }] }],
          },
        };
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(pluginDir, { recursive: true });
          await NodeFSP.writeFile(userPlugin, "// Tool Guard bridge\n");
          await NodeFSP.writeFile(unloaded, "// Tool Guard bridge\n");
          await NodeFSP.writeFile(olderBackup, "older\n");
          await NodeFSP.mkdir(NodePath.dirname(otherPlugin), { recursive: true });
          await NodeFSP.writeFile(otherPlugin, 'run("/opt/bin/tg hook")\n');
          await NodeFSP.writeFile(
            opencodeConfig,
            '{\n  // guard\n  "plugin": ["opencode-tool-guard"],\n}\n',
          );
          await NodeFSP.writeFile(homeOpencodeConfig, '{"plugin": ["/opt/bin/tg-guard.js"]}');
          await NodeFSP.mkdir(NodePath.dirname(claudeSettings), { recursive: true });
          await NodeFSP.writeFile(claudeSettings, JSON.stringify(claudeHooks));
        });

        const install = yield* manageToolGuard("install");
        expect(install.ok).toBe(false);
        expect(install.message.toLowerCase()).toContain("external");
        const status = yield* readToolGuardStatus();
        expect(status.integration).toBe("external");
        expect(status.externalHookConfigPaths).toEqual([
          claudeSettings,
          userPlugin,
          otherPlugin,
          opencodeConfig,
          homeOpencodeConfig,
        ]);

        const replaced = yield* manageToolGuard("replace-external");
        expect(replaced.ok).toBe(true);
        expect(replaced.message).toContain(userPlugin);
        expect(replaced.message).toContain(otherPlugin);
        expect(replaced.message).toContain(opencodeConfig);
        expect((yield* Effect.promise(() => NodeFSP.readdir(pluginDir))).toSorted()).toEqual([
          "guard.mjs",
          "t3research-tool-guard.js",
          `toolguard.js${REPLACED_OPENCODE_PLUGIN_SUFFIX}`,
          `toolguard.js${REPLACED_OPENCODE_PLUGIN_SUFFIX}.2`,
        ]);
        expect(yield* Effect.promise(() => NodeFSP.readFile(olderBackup, "utf8"))).toBe("older\n");
        expect(yield* Effect.promise(() => NodeFSP.readFile(claudeSettings, "utf8"))).not.toContain(
          "/opt/bin/tg hook",
        );

        // An empty file still belongs to the user.
        const target = opencodePluginTargetPath(home, environment, path);
        expect((yield* manageToolGuard("disable")).ok).toBe(true);
        yield* Effect.promise(() => NodeFSP.writeFile(target, ""));
        const enabled = yield* manageToolGuard("enable");
        expect(enabled.message).toContain(`d4research did not write is at ${target}`);
        expect(yield* Effect.promise(() => NodeFSP.readFile(target, "utf8"))).toBe("");

        // So are a directory and a link, even a link to a managed copy.
        const managedCopy = NodePath.join(home, "managed-copy.js");
        yield* Effect.promise(async () => {
          await NodeFSP.rm(target);
          await NodeFSP.mkdir(target);
        });
        expect((yield* manageToolGuard("enable")).message).toContain(
          `d4research did not write is at ${target}`,
        );
        yield* Effect.promise(async () => {
          await NodeFSP.rmdir(target);
          await NodeFSP.writeFile(managedCopy, `// ${TOOL_GUARD_MANAGED_MARKER}\n`);
          await NodeFSP.symlink(managedCopy, target);
        });
        expect((yield* manageToolGuard("disable")).ok).toBe(true);
        expect(yield* Effect.promise(() => NodeFSP.readlink(target))).toBe(managedCopy);

        // Uninstall puts back what replace-external moved aside.
        expect((yield* manageToolGuard("uninstall")).ok).toBe(true);
        expect(yield* Effect.promise(() => NodeFSP.readFile(userPlugin, "utf8"))).toBe(
          "// Tool Guard bridge\n",
        );
        expect(yield* Effect.promise(() => NodeFSP.readFile(otherPlugin, "utf8"))).toBe(
          'run("/opt/bin/tg hook")\n',
        );
        expect(yield* Effect.promise(() => NodeFSP.readFile(olderBackup, "utf8"))).toBe("older\n");
        expect(
          JSON.parse(yield* Effect.promise(() => NodeFSP.readFile(claudeSettings, "utf8"))),
        ).toEqual(claudeHooks);
      }).pipe(
        Effect.scoped,
        Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg-ext-oc" })),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, { ...process.env }),
      ),
  );

  it.effect("undoes a failed replace and saves hooks an uninstall cannot put back", () =>
    Effect.gen(function* () {
      const { home } = yield* stageLifecycle("d2-tool-guard-rollback-");
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const managed = managedToolGuardPaths(config.stateDir, path, "linux");
      const plugin = NodePath.join(home, ".config", "opencode", "plugin", "toolguard.js");
      const claudeSettings = NodePath.join(home, ".claude", "settings.json");
      const codexHooks = NodePath.join(home, ".codex", "hooks.json");
      const claude = JSON.stringify({
        hooks: { PreToolUse: [{ hooks: [{ command: "/opt/bin/tg hook" }] }] },
      });
      const codex = JSON.stringify({
        hooks: { PreToolUse: [{ hooks: [{ command: "/x/tool-guard.sh" }] }] },
      });
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.dirname(plugin), { recursive: true });
        await NodeFSP.writeFile(plugin, "// Tool Guard bridge\n");
        await NodeFSP.mkdir(NodePath.dirname(claudeSettings), { recursive: true });
        await NodeFSP.writeFile(claudeSettings, claude);
        await NodeFSP.mkdir(NodePath.dirname(codexHooks), { recursive: true });
        // Read-only, so the replace fails after it has already changed the Claude settings.
        await NodeFSP.writeFile(codexHooks, codex, { mode: 0o444 });
      });
      const exists = (file: string) =>
        Effect.promise(() =>
          NodeFSP.access(file).then(
            () => true,
            () => false,
          ),
        );

      expect((yield* manageToolGuard("replace-external")).ok).toBe(false);
      expect(yield* Effect.promise(() => NodeFSP.readFile(claudeSettings, "utf8"))).toContain(
        "/opt/bin/tg hook",
      );
      expect(yield* Effect.promise(() => NodeFSP.readFile(plugin, "utf8"))).toBe(
        "// Tool Guard bridge\n",
      );
      expect(yield* exists(managed.manifest)).toBe(false);

      yield* Effect.promise(() => NodeFSP.chmod(codexHooks, 0o644));
      expect((yield* manageToolGuard("replace-external")).ok).toBe(true);
      // The manifest is the only record of the removed hooks, so an unreadable config gets
      // them in a file beside it.
      yield* Effect.promise(() => NodeFSP.writeFile(claudeSettings, "not-json"));
      const uninstall = yield* manageToolGuard("uninstall");
      expect(uninstall.ok).toBe(true);
      const saved = `${claudeSettings}.tool-guard-hooks.json`;
      expect(uninstall.message).toContain(saved);
      expect(JSON.parse(yield* Effect.promise(() => NodeFSP.readFile(saved, "utf8")))).toEqual({
        hooks: [{ event: "PreToolUse", entry: { hooks: [{ command: "/opt/bin/tg hook" }] } }],
      });
      expect(JSON.parse(yield* Effect.promise(() => NodeFSP.readFile(codexHooks, "utf8")))).toEqual(
        JSON.parse(codex),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg-rollback" })),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { ...process.env }),
    ),
  );

  it.effect("never loses the record of the hooks a replace removed", () =>
    Effect.gen(function* () {
      const { home } = yield* stageLifecycle("d2-tool-guard-record-");
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const managed = managedToolGuardPaths(config.stateDir, path, "linux");
      const dotfile = NodePath.join(home, "dotfiles", "claude.json");
      const claudeSettings = NodePath.join(home, ".claude", "settings.json");
      const geminiDir = NodePath.join(home, ".gemini");
      const geminiSettings = NodePath.join(geminiDir, "settings.json");
      const claude = { hooks: { PreToolUse: [{ hooks: [{ command: "/opt/bin/tg hook" }] }] } };
      const gemini = { hooks: { BeforeTool: [{ hooks: [{ command: "/opt/bin/tg hook" }] }] } };
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.dirname(dotfile), { recursive: true });
        await NodeFSP.writeFile(dotfile, JSON.stringify(claude), { mode: 0o600 });
        await NodeFSP.mkdir(NodePath.dirname(claudeSettings), { recursive: true });
        await NodeFSP.symlink(dotfile, claudeSettings);
        await NodeFSP.mkdir(geminiDir, { recursive: true });
        await NodeFSP.writeFile(geminiSettings, JSON.stringify(gemini));
      });
      const readText = (file: string) => Effect.promise(() => NodeFSP.readFile(file, "utf8"));
      const manifest = readText(managed.manifest).pipe(
        Effect.map((text) => JSON.parse(text) as { replaced: unknown }),
      );

      // Both requests find no install; the second must not overwrite the first one's record.
      const results = yield* Effect.all(
        [manageToolGuard("replace-external"), manageToolGuard("replace-external")],
        { concurrency: "unbounded" },
      );
      expect(results.map((result) => result.ok)).toEqual([true, true]);
      expect((yield* manifest).replaced).toMatchObject({
        hooks: [{ config: claudeSettings }, { config: geminiSettings }],
      });
      // A config is replaced through its link target, which keeps its mode.
      const link = yield* Effect.promise(() => NodeFSP.lstat(claudeSettings));
      expect(link.isSymbolicLink()).toBe(true);
      expect(yield* readText(dotfile)).not.toContain("/opt/bin/tg hook");
      expect((yield* Effect.promise(() => NodeFSP.stat(dotfile))).mode & 0o777).toBe(0o600);

      // A hook that can be neither written back nor saved beside its config keeps the install.
      yield* Effect.promise(() => NodeFSP.chmod(geminiDir, 0o555));
      const blocked = yield* manageToolGuard("uninstall");
      yield* Effect.promise(() => NodeFSP.chmod(geminiDir, 0o755));
      expect(blocked.ok).toBe(false);
      expect(blocked.message).toContain(geminiSettings);
      expect(JSON.parse(yield* readText(dotfile))).toEqual(claude);
      expect((yield* manifest).replaced).toEqual({
        hooks: [expect.objectContaining({ config: geminiSettings })],
        plugins: [],
      });
      expect((yield* manageToolGuard("uninstall")).ok).toBe(true);
      expect(JSON.parse(yield* readText(geminiSettings))).toEqual(gemini);

      // A record this build cannot read survives enable and disable, and uninstall saves it.
      expect((yield* manageToolGuard("replace-external")).ok).toBe(true);
      const current = JSON.parse(yield* readText(managed.manifest));
      yield* Effect.promise(() =>
        NodeFSP.writeFile(managed.manifest, JSON.stringify({ ...current, replaced: "future" })),
      );
      expect((yield* manageToolGuard("disable")).ok).toBe(true);
      expect((yield* manageToolGuard("enable")).ok).toBe(true);
      expect((yield* manifest).replaced).toBe("future");
      const uninstalled = yield* manageToolGuard("uninstall");
      const saved = NodePath.join(NodePath.dirname(managed.root), "replaced-integrations.json");
      expect(uninstalled.message).toContain(saved);
      expect(JSON.parse(yield* readText(saved))).toEqual({ replaced: "future" });
    }).pipe(
      Effect.scoped,
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg-record" })),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { ...process.env }),
    ),
  );
});

// Runs the rendered managed plugin as OpenCode would, against a stand-in tg that records its
// arguments and prints a fixed reply.
describe("managed OpenCode plugin", () => {
  // binary "" is what d4research sends when it found no Core.
  const loadPlugin = async (
    mode: string | undefined,
    reply: string,
    binary: "stub" | "" = "stub",
  ) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-oc-plugin-"));
    const argvLog = NodePath.join(root, "argv.json");
    const stub = NodePath.join(root, "tg.mjs");
    await NodeFSP.writeFile(
      stub,
      `#!/usr/bin/env node\nimport fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdin.resume();\nprocess.stdin.on("end", () => process.stdout.write(${JSON.stringify(reply)}));\n`,
      { mode: 0o755 },
    );
    const pluginFile = NodePath.join(root, "plugin", "t3research-tool-guard.js");
    await NodeFSP.mkdir(NodePath.dirname(pluginFile), { recursive: true });
    const integrationRoot = NodePath.join(root, "integration$$");
    // The managed install the plugin runs its wrapper from.
    for (const profile of ["local-coding", "local-coding-shadow"]) {
      await NodeFSP.mkdir(NodePath.join(integrationRoot, "profiles", profile), { recursive: true });
    }
    await NodeFSP.mkdir(NodePath.join(integrationRoot, "scripts"));
    await NodeFSP.copyFile(
      NodePath.join(NodePath.dirname(OPENCODE_PLUGIN_TEMPLATE), "t3research-tool-guard-hook"),
      NodePath.join(integrationRoot, "scripts", "t3research-tool-guard-hook"),
    );
    await NodeFSP.writeFile(
      pluginFile,
      renderOpencodePlugin(
        await NodeFSP.readFile(OPENCODE_PLUGIN_TEMPLATE, "utf8"),
        integrationRoot,
      ),
    );
    const saved = {
      mode: process.env.T3RESEARCH_TOOL_GUARD_MODE,
      bin: process.env.T3RESEARCH_TOOL_GUARD_BIN,
      tgBin: process.env.TG_BIN,
    };
    if (mode === undefined) delete process.env.T3RESEARCH_TOOL_GUARD_MODE;
    else process.env.T3RESEARCH_TOOL_GUARD_MODE = mode;
    process.env.T3RESEARCH_TOOL_GUARD_BIN = binary === "stub" ? stub : "";
    process.env.TG_BIN = stub;
    try {
      // The plugin reads its mode when OpenCode imports it.
      const module = await import(/* @vite-ignore */ NodeURL.pathToFileURL(pluginFile).href);
      const hooks = await module.default({ directory: root });
      const before = hooks["tool.execute.before"] as
        | ((input: { tool: string }, output: { args: unknown }) => Promise<void>)
        | undefined;
      const run = before && (() => before({ tool: "bash" }, { args: { command: "ls" } }));
      const argv = async () => JSON.parse(await NodeFSP.readFile(argvLog, "utf8")) as string[];
      return { exports: Object.keys(module), run, argv, pluginFile, integrationRoot, stub };
    } finally {
      if (saved.mode === undefined) delete process.env.T3RESEARCH_TOOL_GUARD_MODE;
      else process.env.T3RESEARCH_TOOL_GUARD_MODE = saved.mode;
      if (saved.bin === undefined) delete process.env.T3RESEARCH_TOOL_GUARD_BIN;
      else process.env.T3RESEARCH_TOOL_GUARD_BIN = saved.bin;
      if (saved.tgBin === undefined) delete process.env.TG_BIN;
      else process.env.TG_BIN = saved.tgBin;
    }
  };
  const verdict = (decision: string, reason = "policy says so") =>
    JSON.stringify({
      hookSpecificOutput: { permissionDecision: decision, permissionDecisionReason: reason },
    });

  it("exports only the plugin and stays inactive outside an enabled environment", async () => {
    const plugin = await loadPlugin(undefined, verdict("deny"));
    // OpenCode calls every exported function as a plugin.
    expect(plugin.exports).toEqual(["default"]);
    expect(plugin.run).toBeUndefined();
  });

  it("runs a call only on an explicit allow", async () => {
    const allowed = await loadPlugin("enforcement", verdict("allow"));
    await expect(allowed.run!()).resolves.toBeUndefined();
    const argv = (await allowed.argv()).map((word) => NodePath.normalize(word));
    expect(argv[argv.indexOf("-escalate-as") + 1]).toBe("deny");
    expect(argv).toContain(
      NodePath.join(allowed.integrationRoot, "scripts", "../profiles", "local-coding"),
    );
    for (const protectedPath of [
      allowed.integrationRoot,
      // The OpenCode config directory with the plugin in it, every project's OpenCode plugins and config, and the
      // absolute tg binary.
      NodePath.dirname(NodePath.dirname(allowed.pluginFile)),
      NodePath.join(
        process.env.XDG_CONFIG_HOME || NodePath.join(NodeOS.homedir(), ".config"),
        "opencode",
      ),
      NodePath.join(NodeOS.homedir(), ".pi/agent/extensions"),
      ...[".opencode", "opencode.json", ".claude/settings.local.json", ".codex/config.toml"].map(
        (relative) => NodePath.join(NodePath.parse(allowed.pluginFile).root, "**", relative),
      ),
      allowed.stub,
    ]) {
      expect(argv[argv.indexOf(protectedPath) - 1]).toBe("-protect-path");
    }

    for (const [reply, message] of [
      [verdict("deny"), /bash blocked\. policy says so/],
      [verdict("ask"), /requires human review and was not run/],
      [verdict("defer"), /bash blocked/],
      ["{}", /Tool Guard Core failed/],
      [verdict(""), /Tool Guard Core failed/],
      ["not json", /Tool Guard Core failed/],
    ] as const) {
      const plugin = await loadPlugin("enforcement", reply);
      await expect(plugin.run!()).rejects.toThrow(message);
    }
  });

  it("never runs an inherited TG_BIN when d4research found no Core", async () => {
    const plugin = await loadPlugin("enforcement", verdict("allow"), "");
    // Only tg on PATH remains; this test's policy directory is empty, so it fails closed.
    await expect(plugin.run!()).rejects.toThrow(/Tool Guard/);
    await expect(plugin.argv()).rejects.toThrow();
  });

  it("records without blocking in shadow mode", async () => {
    const plugin = await loadPlugin("shadow", verdict("deny"));
    await expect(plugin.run!()).resolves.toBeUndefined();
    const argv = (await plugin.argv()).map((word) => NodePath.normalize(word));
    expect(argv[argv.indexOf("-mode") + 1]).toBe("shadow");
    expect(argv).toContain(
      NodePath.join(plugin.integrationRoot, "profiles", "local-coding-shadow"),
    );
  });
});

// Runs the bash hook wrapper against a stand-in tg that records its arguments and input.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Tool Guard hook wrapper", () => {
  const SCRIPTS = NodePath.resolve(import.meta.dirname, "../../../scripts");
  const LS = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } });
  const AGY_WRITE = JSON.stringify({
    toolCall: { name: "write_to_file", args: { TargetFile: "/x", CodeContent: "{}" } },
  });
  const allow = JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
  });

  const runWrapper = async (options: {
    readonly script?: string;
    readonly args?: ReadonlyArray<string>;
    readonly input?: string;
    readonly mode?: string;
    readonly binary?: "stub" | "missing";
    readonly reply?: string;
    readonly exitCode?: number;
    /** Core never answers. */
    readonly stall?: boolean;
    /** The only programs on PATH, to run the wrapper where some are not installed. */
    readonly tools?: ReadonlyArray<string>;
    readonly env?: NodeJS.ProcessEnv;
  }) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tg-wrapper-"));
    const argvLog = NodePath.join(root, "argv");
    const stdinLog = NodePath.join(root, "stdin");
    const stub = NodePath.join(root, "tg");
    await NodeFSP.writeFile(
      stub,
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvLog}'\ncat > '${stdinLog}'\n${options.stall ? "exec sleep 20\n" : ""}printf '%s' '${options.reply ?? allow}'\nexit ${options.exitCode ?? 0}\n`,
      { mode: 0o755 },
    );
    let path = process.env.PATH;
    let script = NodePath.join(SCRIPTS, options.script ?? "t3research-tool-guard-hook");
    if (options.tools) {
      path = NodePath.join(root, "bin");
      await NodeFSP.mkdir(path);
      for (const tool of options.tools) {
        const found = (process.env.PATH ?? "")
          .split(NodePath.delimiter)
          .map((directory) => NodePath.join(directory, tool))
          .find((candidate) => NodeFS.existsSync(candidate));
        if (found) await NodeFSP.symlink(found, NodePath.join(path, tool));
      }
      // The wrapper searches the system directories only, so a copy searches this one instead.
      const source = await NodeFSP.readFile(script, "utf8");
      const limited = source.replace(/^PATH=.*$/m, `PATH="${path}"`);
      expect(limited).not.toBe(source);
      script = NodePath.join(root, "scripts", NodePath.basename(script));
      await NodeFSP.mkdir(NodePath.dirname(script));
      await NodeFSP.writeFile(script, limited, { mode: 0o755 });
    }
    const environment: NodeJS.ProcessEnv = {
      PATH: path,
      HOME: NodePath.join(root, "home"),
      T3RESEARCH_TOOL_GUARD_BIN:
        options.binary === "missing" ? NodePath.join(root, "missing-tg") : stub,
      T3RESEARCH_TOOL_GUARD_DATA_DIR: NodePath.join(root, "audit"),
      ...options.env,
    };
    if (options.mode !== undefined) environment.T3RESEARCH_TOOL_GUARD_MODE = options.mode;
    const result = NodeChildProcess.spawnSync(script, [...(options.args ?? [])], {
      input: options.input ?? LS,
      env: environment,
      encoding: "utf8",
      timeout: 10_000,
    });
    const read = (file: string) => NodeFSP.readFile(file, "utf8").catch(() => null);
    return {
      status: result.status,
      stdout: result.stdout.trim(),
      argv: (await read(argvLog))?.split("\n") ?? null,
      stdin: await read(stdinLog),
      home: environment.HOME!,
    };
  };
  const decisionOf = (stdout: string): unknown => JSON.parse(stdout);

  it("stays out of the way outside an enabled session", async () => {
    const claude = await runWrapper({});
    expect([claude.status, claude.stdout, claude.argv]).toEqual([0, "", null]);
    // Antigravity reads an empty reply as a failure, so it gets an explicit allow.
    const agy = await runWrapper({ script: "t3research-tool-guard-agy-hook", input: AGY_WRITE });
    expect(decisionOf(agy.stdout)).toMatchObject({ decision: "allow" });
    expect(agy.argv).toBeNull();
  });

  it("denies when Core is missing or fails, since silence is an allow", async () => {
    for (const run of [{ binary: "missing" as const }, { exitCode: 1, reply: "" }, { reply: "" }]) {
      const result = await runWrapper({ mode: "enforcement", ...run });
      expect(result.status).toBe(0);
      expect(decisionOf(result.stdout)).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });
    }
    const codex = await runWrapper({
      mode: "enforcement",
      args: ["--escalate-as-deny"],
      binary: "missing",
    });
    expect(decisionOf(codex.stdout)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    const agy = await runWrapper({
      mode: "enforcement",
      script: "t3research-tool-guard-agy-hook",
      input: AGY_WRITE,
      exitCode: 1,
      reply: "",
    });
    expect(decisionOf(agy.stdout)).toMatchObject({ decision: "deny" });
  });

  it("denies a Core reply that carries no decision, since Claude reads it as an allow", async () => {
    for (const reply of ["{}", '{"continue":true}', "panic: runtime error"]) {
      const result = await runWrapper({ mode: "enforcement", reply });
      expect(result.stdout).toContain('"permissionDecision":"deny"');
    }
    const agy = await runWrapper({
      mode: "enforcement",
      script: "t3research-tool-guard-agy-hook",
      input: AGY_WRITE,
      reply: '{"hookSpecificOutput":{"permissionDecision":"ask"}}',
    });
    expect(decisionOf(agy.stdout)).toMatchObject({ decision: "deny" });
    // A real verdict still reaches the provider unchanged.
    const ask = JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
    });
    expect((await runWrapper({ mode: "enforcement", reply: ask })).stdout).toBe(ask);
  });

  // Providers run the call when their own hook timeout stops the wrapper.
  it.each([
    ["timeout", undefined],
    // macOS has no timeout(1).
    ["perl", ["bash", "dirname", "mkdir", "cat", "sleep", "perl"]],
  ] as const)(
    "denies a stalled Core before the provider gives up on the hook (%s)",
    async (_limiter, tools) => {
      const result = await runWrapper({
        mode: "enforcement",
        stall: true,
        env: { T3RESEARCH_TOOL_GUARD_TIMEOUT: "1" },
        ...(tools ? { tools } : {}),
      });
      expect(result.stdin).toBe(LS);
      expect(result.stdout).toContain('"permissionDecision":"deny"');
    },
  );

  it("never runs a program planted in the caller's PATH", async () => {
    const planted = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tg-planted-"));
    const ran = NodePath.join(planted, "ran");
    for (const tool of ["bash", "dirname", "mkdir", "timeout", "cat", "jq", "readlink"])
      await NodeFSP.writeFile(
        NodePath.join(planted, tool),
        `#!/bin/sh\necho ${tool} >> '${ran}'\n`,
        { mode: 0o755 },
      );
    const result = await runWrapper({
      mode: "enforcement",
      env: { PATH: `${planted}${NodePath.delimiter}${process.env.PATH ?? ""}` },
    });
    expect(result.stdin).toBe(LS);
    expect(NodeFS.existsSync(ran)).toBe(false);
  });

  it("asks a Core that supports groups to fail closed for tools the list does not name", async () => {
    const groups = "-fail-closed-groups";
    expect((await runWrapper({ mode: "enforcement" })).argv).not.toContain(groups);
    // The stub answers `hook -h` with the same reply.
    const { argv } = await runWrapper({ mode: "enforcement", reply: `${groups} list` });
    expect(argv?.[argv.indexOf(groups) + 1]).toBe("shell,filesystem_writes,network_egress");
  });

  it("passes Antigravity's own payload to Core, so file tools are checked", async () => {
    const reply = JSON.stringify({ decision: "deny", reason: "protected" });
    const agy = await runWrapper({
      mode: "enforcement",
      script: "t3research-tool-guard-agy-hook",
      input: AGY_WRITE,
      reply,
    });
    expect(agy.stdout).toBe(reply);
    expect(agy.stdin).toBe(AGY_WRITE);
    expect(agy.argv?.join(" ")).toContain("-dialect antigravity");
    expect(agy.argv?.join(" ")).toContain("-escalate-as deny");
    // The list replaces Core's default fail-closed set, so it must name Agy's own tools.
    const failClosed = agy.argv?.[agy.argv.indexOf("-fail-closed-tools") + 1]?.split(",");
    expect(failClosed).toEqual(
      expect.arrayContaining([
        "bash",
        "multiedit",
        "apply_patch",
        "run_command",
        "write_to_file",
        "replace_file_content",
      ]),
    );
    // A blocked review rule tells the agent to ask the user.
    const escalated = await runWrapper({
      mode: "enforcement",
      script: "t3research-tool-guard-agy-hook",
      input: AGY_WRITE,
      reply: JSON.stringify({
        decision: "deny",
        reason: "Escalation returned as a denial (-escalate-as deny): needs review",
      }),
    });
    expect(decisionOf(escalated.stdout)).toEqual({
      decision: "deny",
      reason: "Tool Guard review required; ask the user to run it. needs review",
    });
  });

  it("answers Claude with silence on allow, so its own approval prompts still run", async () => {
    const claude = await runWrapper({ mode: "enforcement" });
    expect([claude.status, claude.stdout]).toEqual([0, ""]);
    expect(claude.argv?.join(" ")).toContain("-dialect claude");
  });

  it("tells the app which rules matched and how risky the call is", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tg-review-"));
    const core = NodePath.join(root, "core");
    // Stands in for Core: an escalated call goes to the reviewer named by the flag.
    await NodeFSP.writeFile(
      core,
      `#!/bin/bash
[ "$2" = -h ] && { echo " -escalation-reviewer-max-score -protect-review"; printf '%0200000d' 0; exit 0; }
printf '%s\\n' "$@" > '${root}/argv'
while [ "$1" != -escalation-reviewer ]; do shift; done
"$2" > '${root}/review'
printf '%s' '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"Stopped."}}'
`,
      { mode: 0o755 },
    );
    // Only the question about a final step gets a high answer, and in a long command only its end.
    await NodeFSP.writeFile(
      NodePath.join(root, "decide"),
      `#!/usr/bin/python3
import json, sys
request = json.load(sys.stdin)
high = lambda text: "take a final step" in text or "danger" in request["state"]["state"]
state = request["state"]["state"]
if "model-down" in state: sys.exit(1)
low = 0.5 if "unsure" in state else 0.2041
answers = {name: {"noul": 0.9 if high(q["instructions"]) else low} for name, q in request["questions"].items()}
print(json.dumps({"model": "stub", "answers": answers}))
`,
      { mode: 0o755 },
    );
    const review = async (request: object) => {
      const result = await runWrapper({
        mode: "enforcement",
        input: JSON.stringify(request),
        env: {
          T3RESEARCH_TOOL_GUARD_BIN: core,
          // Everything below the usual temporary home would count as a temporary file.
          HOME: "/home/tester",
          PATH: `${root}${NodePath.delimiter}${process.env.PATH ?? ""}`,
        },
      });
      const scored = await NodeFSP.readFile(NodePath.join(root, "review"), "utf8");
      return [
        JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason,
        scored === "" ? null : JSON.parse(scored).score,
      ];
    };
    const remove = "review-recursive-or-forced-delete";
    const publish = "review-git-history-or-publish";
    const paths = "core/protect-paths";
    const command = "rm -rf src && git push";
    expect(await review({ escalated_by: [remove], parameters: { command } })).toEqual([
      `Stopped. [Tool Guard: ${remove}; risk 0.205]`,
      0.2041,
    ]);
    expect((await NodeFSP.readFile(NodePath.join(root, "argv"), "utf8")).split("\n")).toContain(
      "-protect-review",
    );
    // A final step asks once, and its risk lets a session approval cover the next one.
    expect(await review({ escalated_by: [remove, publish], parameters: { command } })).toEqual([
      `Stopped. [Tool Guard: ${remove}, ${publish}; risk 0.205]`,
      0.9,
    ]);
    const file = { file_path: "/x.sh", content: "grep name" };
    expect(await review({ escalated_by: ["name"], reason: "Name.", parameters: file })).toEqual([
      "Stopped. [Tool Guard: name; risk 0.205]",
      0.2041,
    ]);
    // A long file and a long command are read to their end.
    const longFile = { file_path: "/x.md", content: `${"a".repeat(9000)} danger` };
    expect(await review({ escalated_by: ["name"], reason: "Name.", parameters: longFile })).toEqual(
      ["Stopped. [Tool Guard: name; risk 0.9]", 0.9],
    );
    const long = { command: `rm -rf src ${"a".repeat(9000)} danger` };
    expect(await review({ escalated_by: [remove], parameters: long })).toEqual([
      `Stopped. [Tool Guard: ${remove}; risk 0.9]`,
      0.9,
    ]);
    // Harmless text scores 0 without the model, which answers 0.2041 here. Decoded text that runs and
    // a recursive delete right below home score 1.
    const scores = [
      [paths, 'wc -l "$OUT"/*.ts', 0],
      [paths, 'cat "$HOME/.cl""aude/$F"', 0.2041],
      [paths, "cd ~ && mv * /tmp/x", 0.2041],
      [paths, 'eval "$(base64 -d < $F)"', 1],
      [remove, "rm -rf node_modules /tmp/run-1", 0],
      [
        paths,
        `python3 -c "os.chdir(Path.home()); [os.remove(f) for f in glob.glob('.*')]"`,
        0.2041,
      ],
      [remove, "rm -rf node_modules ~/work/notes", 0.2041],
      [remove, "rm -rf node_modules ~/notes", 1],
      [remove, "D=..; rm -rf dist/$D/src", 0.2041],
      [publish, 'git commit -m "explain git push --force"', 0],
      [publish, 'git commit -m "x" && git push --force', 0.9],
      [publish, "git push -q origin HEAD:fix/a 2>&1 | tail -1", 0],
      [publish, "git push origin fix/a; git push origin HEAD:main", 0.9],
      // An unsure model stops only what the text also shows to be dangerous.
      [remove, "rm -rf ~/tools/unsure", 0.3],
      [remove, "rm -rf ~/Documents/unsure", 0.5],
      // Without an answer from the model the text decides alone.
      [remove, "rm -rf ~/tools/model-down", 0],
      [remove, "rm -rf ~/Documents/model-down", 1],
      [publish, "git push origin HEAD:main # model-down", 1],
      [remove, `rm -rf ~/tools/x; echo ${"a".repeat(60_000)}`, 0],
      [paths, "truncate -s 0 ~/Documents/*", 0.2041],
    ] as const;
    for (const [rule, text, score] of scores) {
      const [, scored] = await review({ escalated_by: [rule], parameters: { command: text } });
      expect([text, scored]).toEqual([text, score]);
    }
    const page = { url: "https://example.com" };
    expect(await review({ escalated_by: [remove], parameters: page })).toEqual([
      `Stopped. [Tool Guard: ${remove}; risk unknown]`,
      null,
    ]);
  });

  it("answers Codex with silence on allow and protects the configs that can switch it off", async () => {
    const codex = await runWrapper({
      mode: "enforcement",
      args: ["--escalate-as-deny"],
      // An instance with its own config home reads its hooks from there.
      env: {
        CLAUDE_CONFIG_DIR: "/instances/claude-work",
        CODEX_HOME: "/instances/codex-work/",
        PI_CODING_AGENT_DIR: "/instances/pi",
      },
    });
    expect([codex.status, codex.stdout]).toEqual([0, ""]);
    const argv = codex.argv ?? [];
    expect(argv.join(" ")).toContain("-escalate-as deny");
    for (const protectedPath of [
      NodePath.join(codex.home, ".codex/config.toml"),
      NodePath.join(codex.home, ".claude/settings.local.json"),
      NodePath.join(codex.home, ".pi/agent/extensions"),
      "/instances/claude-work/settings.json",
      "/instances/claude-work/settings.local.json",
      "/instances/claude-work/hooks",
      "/instances/codex-work/hooks.json",
      "/instances/codex-work/config.toml",
      "/instances/pi/extensions",
      "/**/.claude/settings.local.json",
      "/**/.codex/config.toml",
      "/**/.pi/extensions",
    ]) {
      expect(argv[argv.indexOf(protectedPath) - 1]).toBe("-protect-path");
    }
  });

  it("passes -audit-rotate-bytes when Core advertises support for audit rotation", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tg-rotate-"));
    const argvLog = NodePath.join(root, "argv");
    const stub = NodePath.join(root, "tg");
    await NodeFSP.writeFile(
      stub,
      `#!/bin/sh
if [ "$1" = "hook" ] && [ "$2" = "-h" ]; then
  printf '%s\\n' "  -audit-rotate-bytes N"
  exit 0
fi
printf '%s\\n' "$@" > '${argvLog}'
cat >/dev/null
printf '%s' '${allow}'
`,
      { mode: 0o755 },
    );
    const result = NodeChildProcess.spawnSync(
      NodePath.join(SCRIPTS, "t3research-tool-guard-hook"),
      [],
      {
        input: LS,
        env: {
          ...process.env,
          HOME: NodePath.join(root, "home"),
          T3RESEARCH_TOOL_GUARD_MODE: "enforcement",
          T3RESEARCH_TOOL_GUARD_BIN: stub,
          T3RESEARCH_TOOL_GUARD_DATA_DIR: NodePath.join(root, "audit"),
          T3RESEARCH_TOOL_GUARD_MODEL: "0",
        },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    expect(result.status).toBe(0);
    const argv = (await NodeFSP.readFile(argvLog, "utf8")).split("\n");
    const idx = argv.indexOf("-audit-rotate-bytes");
    expect(idx).toBeGreaterThan(-1);
    expect(argv[idx + 1]).toBe("10485760");
  });
});
