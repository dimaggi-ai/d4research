// oxlint-disable effecttsgo/node-builtin-import -- carried over from the fork's Effect language-service suppression
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@d4research/shared/HostProcess";
import {
  sharedToolGuardEnvironment,
  toolGuardEnvironment,
} from "@d4research/shared/toolGuardRuntime";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "./config.ts";
import {
  addManagedHook,
  findToolGuardBinary,
  managedToolGuardPaths,
  managedToolGuardCommand,
  manageToolGuard,
  opencodePluginTargetPath,
  removeManagedHook,
  removeExternalToolGuardHooks,
  renderOpencodePlugin,
  REPLACED_OPENCODE_PLUGIN_SUFFIX,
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
        ],
        PostToolUse: [{ hooks: [{ command: "/tools/tg-guard/hook-postresolve.sh" }] }],
        SessionStart: [{ hooks: [{ command: "python /hooks/session-validator.py" }] }],
      },
      untouched: true,
    };

    expect(removeExternalToolGuardHooks(original)).toEqual({
      hooks: {
        PreToolUse: [{ hooks: [{ command: "python /hooks/secret-leak-guard.py" }] }],
        SessionStart: [{ hooks: [{ command: "python /hooks/session-validator.py" }] }],
      },
      untouched: true,
    });
  });
});

it.layer(NodeServices.layer)("Tool Guard Core discovery", (it) => {
  it.effect("finds Core on PATH", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tool-guard-path-test-")),
      );
      const environment = yield* HostProcess.Environment;
      const binary = NodePath.join(root, "tg");
      yield* Effect.promise(() => NodeFSP.writeFile(binary, "", { mode: 0o755 }));
      const previousPath = environment.PATH;
      environment.PATH = `${root}${NodePath.delimiter}${previousPath ?? ""}`;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousPath === undefined) delete environment.PATH;
          else environment.PATH = previousPath;
        }),
      );

      expect(yield* findToolGuardBinary()).toBe(binary);
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "linux"),
      // The explicit override outranks PATH, so a host that sets it would mask the lookup.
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
      expect((yield* manageToolGuard("enable")).ok).toBe(true);
      expect(yield* Effect.promise(() => NodeFSP.readFile(pluginTarget, "utf8"))).toContain(
        TOOL_GUARD_MANAGED_MARKER,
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
        const userPlugin = NodePath.join(pluginDir, "toolguard.mjs");
        // OpenCode also loads plugins/ and ~/.opencode.
        const otherPlugin = NodePath.join(home, ".opencode", "plugins", "guard.js");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(pluginDir, { recursive: true });
          await NodeFSP.writeFile(userPlugin, "// Tool Guard bridge\n");
          await NodeFSP.mkdir(NodePath.dirname(otherPlugin), { recursive: true });
          await NodeFSP.writeFile(otherPlugin, 'run("/opt/bin/tg hook")\n');
        });

        const install = yield* manageToolGuard("install");
        expect(install.ok).toBe(false);
        expect(install.message.toLowerCase()).toContain("external");
        const status = yield* readToolGuardStatus();
        expect(status.integration).toBe("external");
        expect(status.externalHookConfigPaths).toEqual([userPlugin, otherPlugin]);

        const replaced = yield* manageToolGuard("replace-external");
        expect(replaced.ok).toBe(true);
        expect(replaced.message).toContain(userPlugin);
        expect(replaced.message).toContain(otherPlugin);
        expect((yield* Effect.promise(() => NodeFSP.readdir(pluginDir))).toSorted()).toEqual([
          "t3research-tool-guard.js",
          `toolguard.mjs${REPLACED_OPENCODE_PLUGIN_SUFFIX}`,
        ]);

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
      }).pipe(
        Effect.scoped,
        Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg-ext-oc" })),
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
    const argv = await allowed.argv();
    expect(argv).toContain("-fail-closed");
    expect(argv).toContain(NodePath.join(allowed.integrationRoot, "profiles", "local-coding"));
    for (const protectedPath of [
      allowed.integrationRoot,
      allowed.pluginFile,
      // The OpenCode config directory, every project's OpenCode plugins and config, and the
      // absolute tg binary.
      NodePath.dirname(NodePath.dirname(allowed.pluginFile)),
      ...[".opencode", "opencode.json", "opencode.jsonc"].map((relative) =>
        NodePath.join(NodePath.parse(allowed.pluginFile).root, "**", relative),
      ),
      allowed.stub,
    ]) {
      expect(argv[argv.indexOf(protectedPath) - 1]).toBe("-protect-path");
    }

    for (const [reply, message] of [
      [verdict("deny"), /bash blocked\. policy says so/],
      [verdict("ask"), /requires human review and was not run/],
      [verdict("defer"), /bash blocked/],
      ["{}", /Tool Guard returned no decision/],
      [verdict(""), /Tool Guard returned no decision/],
      ["not json", /unreadable decision/],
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
    const argv = await plugin.argv();
    expect(argv).not.toContain("-fail-closed");
    expect(argv).toContain(
      NodePath.join(plugin.integrationRoot, "profiles", "local-coding-shadow"),
    );
  });
});
