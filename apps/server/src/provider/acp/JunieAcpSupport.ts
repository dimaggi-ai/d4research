import type { JunieSettings } from "@d4research/contracts/settings";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";
import * as AcpSessionRuntime from "@d4research/provider-acp/server/AcpSessionRuntime";

type JunieAcpSettings = Pick<JunieSettings, "binaryPath" | "defaultModel">;

export interface JunieAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  "authMethodId" | "spawn"
> {
  readonly junieSettings: JunieAcpSettings | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
}

export function buildJunieAcpSpawnInput(
  settings: JunieAcpSettings | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSessionRuntime.AcpSpawnInput {
  return {
    command: settings?.binaryPath || "junie",
    args: [
      "--acp=true",
      "--skip-update-check",
      ...(settings?.defaultModel ? ["--model", settings.defaultModel] : []),
    ],
    cwd,
    ...(environment ? { env: environment } : {}),
  };
}

export const makeJunieAcpRuntime = Effect.fn("JunieAcpSupport.makeJunieAcpRuntime")(function* (
  input: JunieAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  SecureRandom.SecureRandom | Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
> {
  const acpContext = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...input,
      safeRequestIds: true,
      spawn: buildJunieAcpSpawnInput(input.junieSettings, input.cwd, input.environment),
      // Junie advertises the active JetBrains/BYOK authentication method;
      // omitting the id lets the shared runtime select the first advertised one.
    }),
  );
  return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
    Effect.provide(acpContext),
  );
});
