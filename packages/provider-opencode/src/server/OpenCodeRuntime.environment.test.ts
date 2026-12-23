import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeServerLedger from "./OpenCodeServerLedger.ts";
import { setToolGuardRuntimeEnabled } from "@d4research/shared/toolGuardRuntime";

describe("resolveOpenCodeServerPassword", () => {
  it("does not send an inherited local password to an external server", () => {
    expect(
      OpenCodeRuntime.resolveOpenCodeServerPassword(
        { external: true, environment: { OPENCODE_SERVER_PASSWORD: "local-secret" } },
        { OPENCODE_SERVER_PASSWORD: "inherited-secret" },
      ),
    ).toBeUndefined();
  });
});

describe("startOpenCodeServerProcess", () => {
  it.effect("gives a started server a generated password and only d4research's guard switch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-opencode-password-" });
      const binaryPath = path.join(tempDir, "opencode");
      const receivedPath = path.join(tempDir, "received");
      const guardPath = path.join(tempDir, "guard");
      const configPath = path.join(tempDir, "config");
      const purePath = path.join(tempDir, "pure");
      yield* fs.writeFileString(
        binaryPath,
        [
          "#!/bin/sh",
          // OpenCode 1.19 exits at startup unless a set OPENCODE_PURE is one of these booleans.
          'case "${OPENCODE_PURE-unset}" in unset|true|yes|on|1|y|false|no|off|0|n) ;; *) exit 1 ;; esac',
          `printf %s "$OPENCODE_SERVER_PASSWORD" > "${receivedPath}"`,
          `printf '%s %s' "$T3RESEARCH_TOOL_GUARD_MODE" "$T3RESEARCH_TOOL_GUARD_BIN" > "${guardPath}"`,
          `printf %s "$OPENCODE_CONFIG_CONTENT" > "${configPath}"`,
          `printf %s "\${OPENCODE_PURE-unset}" > "${purePath}"`,
          'echo "opencode server listening on http://127.0.0.1:4096"',
          "",
        ].join("\n"),
      );
      yield* fs.chmod(binaryPath, 0o755);
      setToolGuardRuntimeEnabled(true, "/guard/hook", "/guard/tg", "/guard/plugin.js");

      const start = (environment: NodeJS.ProcessEnv) =>
        OpenCodeRuntime.OpenCodeRuntime.pipe(
          Effect.flatMap((runtime) =>
            runtime.startOpenCodeServerProcess({
              binaryPath,
              directory: tempDir,
              port: 4096,
              environment: { PATH: process.env.PATH, ...environment },
              verify: () => Effect.succeed("1.0.0"),
            }),
          ),
          Effect.provide(
            OpenCodeRuntime.layer.pipe(
              Layer.provide(
                Layer.succeed(
                  OpenCodeServerLedger.OpenCodeServerLedger,
                  OpenCodeServerLedger.OpenCodeServerLedger.of({
                    track: () => Effect.succeed(Effect.void),
                  }),
                ),
              ),
            ),
          ),
        );

      const server = yield* start({ OPENCODE_SERVER_PASSWORD: "" });
      expect(server.serverPassword).toMatch(/^[\w-]{43}$/);
      expect(yield* fs.readFileString(receivedPath)).toBe(server.serverPassword);
      expect(yield* fs.readFileString(guardPath)).toBe("enforcement /guard/tg");
      // An instance HOME or XDG_CONFIG_HOME moves OpenCode's plugin directory, so the server
      // config lists the managed plugin, after any plugin the user configured.
      yield* start({
        // OpenCode reads this value as JSONC.
        OPENCODE_CONFIG_CONTENT: '{ // user\n "plugin": ["user-plugin"], "model": "m", }',
        XDG_CONFIG_HOME: path.join(tempDir, "elsewhere"),
        OPENCODE_PURE: "1",
      });
      // Pure mode would skip the managed plugin.
      expect(yield* fs.readFileString(purePath)).toBe("false");
      expect(JSON.parse(yield* fs.readFileString(configPath))).toEqual({
        plugin: ["user-plugin", "file:///guard/plugin.js"],
        model: "m",
      });

      // A switch inherited from the shell that started d4research must not turn the plugin on.
      setToolGuardRuntimeEnabled(false);
      yield* start({ T3RESEARCH_TOOL_GUARD_MODE: "enforcement", T3RESEARCH_TOOL_GUARD_BIN: "/x" });
      expect(yield* fs.readFileString(guardPath)).toBe(" ");
      expect(yield* fs.readFileString(configPath)).not.toContain("plugin.js");
    }).pipe(
      Effect.ensuring(Effect.sync(() => setToolGuardRuntimeEnabled(false))),
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  );
});
