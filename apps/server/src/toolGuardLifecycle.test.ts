// oxlint-disable effecttsgo/node-builtin-import -- carried over from the fork's Effect language-service suppression
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@d4research/shared/HostProcess";
import { toolGuardEnvironment } from "@d4research/shared/toolGuardRuntime";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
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
  TOOL_GUARD_MANAGED_MARKER,
} from "./toolGuardLifecycle.ts";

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

it.layer(NodeServices.layer)("Tool Guard lifecycle", (it) => {
  it.effect("installs, disables, enables, and uninstalls environment-local resources", () =>
    Effect.gen(function* () {
      const environment = yield* HostProcess.Environment;
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tool-guard-test-")),
      );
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
          NodeFSP.writeFile(
            NodePath.join(resources, "scripts", "t3research-tool-guard-opencode-plugin.js"),
            `${TOOL_GUARD_MANAGED_MARKER}\nconst POLICIES_ROOT = __POLICIES_ROOT__;\nconst AUDIT = __AUDIT_LOG__;\n// requires human review\n`,
          ),
        ]),
      );

      const previousHome = environment.HOME;
      const previousBinary = environment.T3RESEARCH_TOOL_GUARD_BIN;
      const previousResources = environment.D4RESEARCH_TOOL_GUARD_RESOURCES;
      environment.HOME = home;
      environment.T3RESEARCH_TOOL_GUARD_BIN = binary;
      environment.D4RESEARCH_TOOL_GUARD_RESOURCES = resources;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousHome === undefined) delete environment.HOME;
          else environment.HOME = previousHome;
          if (previousBinary === undefined) delete environment.T3RESEARCH_TOOL_GUARD_BIN;
          else environment.T3RESEARCH_TOOL_GUARD_BIN = previousBinary;
          if (previousResources === undefined) delete environment.D4RESEARCH_TOOL_GUARD_RESOURCES;
          else environment.D4RESEARCH_TOOL_GUARD_RESOURCES = previousResources;
        }),
      );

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
      // with the managed policy and audit paths.
      const pluginTarget = opencodePluginTargetPath(home, path);
      const pluginContent = yield* Effect.promise(() => NodeFSP.readFile(pluginTarget, "utf8"));
      expect(pluginContent).toContain(TOOL_GUARD_MANAGED_MARKER);
      expect(pluginContent).toContain(managed.profiles);
      expect(pluginContent).not.toContain("__POLICIES_ROOT__");
      expect(pluginContent).toContain("requires human review");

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

  it.effect("renders plugin placeholders as valid JS string literals", () =>
    Effect.sync(() => {
      const rendered = renderOpencodePlugin(
        "const P = __POLICIES_ROOT__;\nconst A = __AUDIT_LOG__;\n",
        "C:\\state\\tool-guard\\integration\\profiles",
        "C:\\state\\tool-guard\\integration\\audit\\decisions.jsonl",
      );
      expect(rendered).toContain(
        'const P = "C:\\\\state\\\\tool-guard\\\\integration\\\\profiles";',
      );
      expect(rendered).not.toContain("__POLICIES_ROOT__");
      expect(rendered).not.toContain("__AUDIT_LOG__");
    }),
  );

  it.effect("a user's OpenCode guard plugin counts as external", () =>
    Effect.gen(function* () {
      const environment = yield* HostProcess.Environment;
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d2-tool-guard-ext-oc-")),
      );
      const home = NodePath.join(root, "home");
      const pluginDir = NodePath.join(home, ".config", "opencode", "plugin");
      yield* Effect.promise(() =>
        NodeFSP.mkdir(pluginDir, { recursive: true }).then(() =>
          NodeFSP.writeFile(NodePath.join(pluginDir, "toolguard.js"), "// Tool Guard bridge\n"),
        ),
      );
      const previousHome = environment.HOME;
      environment.HOME = home;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (previousHome === undefined) delete environment.HOME;
          else environment.HOME = previousHome;
        }),
      );

      const result = yield* manageToolGuard("install");
      expect(result.ok).toBe(false);
      expect(result.message.toLowerCase()).toContain("external");
    }).pipe(
      Effect.scoped,
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tg-ext-oc" })),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { ...process.env }),
    ),
  );
});
