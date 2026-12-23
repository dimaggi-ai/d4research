import { describe, expect, it } from "@effect/vitest";
import type { ModelCapabilities } from "@d4research/contracts/model";
import * as HostProcess from "@d4research/shared/HostProcess";
import { createModelCapabilities } from "@d4research/shared/model";
import * as Effect from "effect/Effect";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  isCommandMissingCause,
  resolveProviderProbeTimeoutMs,
  parseGenericCliVersion,
  providerModelsFromSettings,
  spawnAndCollect,
  buildServerProvider,
} from "./snapshotProbe.ts";

describe("provider readiness", () => {
  it("exposes each readiness dimension and an actionable remediation", () => {
    const checkedAt = "2026-08-11T20:00:00.000Z";
    const ready = buildServerProvider({
      presentation: { displayName: "Test provider" },
      enabled: true,
      checkedAt,
      models: [{ slug: "model", name: "Model", isCustom: false, capabilities: null }],
      probe: {
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
      },
    });
    expect(ready.readiness).toEqual({
      installation: "ready",
      authentication: "ready",
      reachability: "ready",
      modelCatalog: "ready",
      canStart: true,
      checkedAt,
    });

    const empty = buildServerProvider({
      presentation: { displayName: "Test provider" },
      enabled: true,
      checkedAt,
      models: [],
      probe: {
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
      },
    });
    expect(empty.readiness).toMatchObject({
      installation: "ready",
      authentication: "ready",
      reachability: "ready",
      modelCatalog: "missing",
      canStart: false,
    });
    expect(empty.readiness?.remediation).toContain("No usable models");
  });
});

const OPENCODE_CUSTOM_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "variant",
      label: "Reasoning",
      type: "select",
      options: [{ id: "medium", label: "Medium", isDefault: true }],
      currentValue: "medium",
    },
    {
      id: "agent",
      label: "Agent",
      type: "select",
      options: [{ id: "build", label: "Build", isDefault: true }],
      currentValue: "build",
    },
  ],
});

describe("providerModelsFromSettings", () => {
  it("uses readable names for unqualified model slugs", () => {
    const capabilities = createModelCapabilities({ optionDescriptors: [] });
    const models = providerModelsFromSettings(
      [],
      ["glm-4.7:cloud", "qwen3-coder:480b-cloud", "gpt-oss:20b"],
      capabilities,
    );

    expect(models.map(({ name }) => name)).toEqual([
      "GLM 4.7 (cloud)",
      "Qwen3 Coder (480b-cloud)",
      "GPT OSS (20b)",
    ]);
  });

  it("keeps an entry's own name and capabilities over the driver default", () => {
    const capabilities = createModelCapabilities({
      optionDescriptors: [{ id: "fastMode", label: "Fast Mode", type: "boolean" }],
    });
    const models = providerModelsFromSettings(
      [],
      ["bare", { slug: "named", name: "Named", capabilities }],
      OPENCODE_CUSTOM_MODEL_CAPABILITIES,
    );

    expect(models).toEqual([
      {
        slug: "bare",
        name: "Bare",
        isCustom: true,
        capabilities: OPENCODE_CUSTOM_MODEL_CAPABILITIES,
      },
      { slug: "named", name: "Named", isCustom: true, capabilities },
    ]);
  });
});

describe("parseGenericCliVersion", () => {
  it("parses a v-prefixed version", () => {
    expect(parseGenericCliVersion("opencode v2.0.3")).toBe("2.0.3");
    expect(parseGenericCliVersion("v22.19.0")).toBe("22.19.0");
  });
});

describe("ProviderCommandNotFoundError", () => {
  it.effect("retains safe failed-command diagnostics without process output", () => {
    const stderr = "'codex' is not recognized: secret-token-value";
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(9009)),
          exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(9009) }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.encodeText(Stream.make(stderr)),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      ),
    );
    return Effect.gen(function* () {
      const error = yield* spawnAndCollect(
        "C:\\tools\\codex.cmd",
        ChildProcess.make("codex", ["--version"]),
      ).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.flip,
      );

      if (error._tag !== "ProviderCommandNotFoundError") {
        throw new Error(`Unexpected error: ${error._tag}`);
      }

      expect(error.binaryPath).toBe("C:\\tools\\codex.cmd");
      expect(error.exitCode).toBe(9009);
      expect(error.stdoutLength).toBe(0);
      expect(error.stderrLength).toBe(stderr.length);
      expect(error.message).toBe(
        "Provider command C:\\tools\\codex.cmd was not found (exit code 9009).",
      );
      expect(isCommandMissingCause(error)).toBe(true);
      expect(error).not.toHaveProperty("stdout");
      expect(error).not.toHaveProperty("stderr");
      expect(error.message).not.toContain("secret-token-value");
    });
  });
});

describe("resolveProviderProbeTimeoutMs", () => {
  it.each(["codex"])("uses only %s's readiness override", (provider) => {
    const key = `T3CODE_${provider.toUpperCase()}_PROBE_TIMEOUT_MS`;
    expect(resolveProviderProbeTimeoutMs(provider, 25000, { [key]: "60000" })).toBe(60000);
    expect(resolveProviderProbeTimeoutMs(provider, 25000, { [key]: "1000" })).toBe(25000);
    expect(
      resolveProviderProbeTimeoutMs(provider, 25000, { T3CODE_OTHER_PROBE_TIMEOUT_MS: "60000" }),
    ).toBe(25000);
  });
});
