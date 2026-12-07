import type { RuntimeMode } from "@d4research/contracts";

let toolGuardRuntimeEnabled = false;
let toolGuardHookPath: string | undefined;
let toolGuardBinaryPath: string | undefined;

export function setToolGuardRuntimeEnabled(
  enabled: boolean,
  hookPath?: string,
  binaryPath?: string,
): void {
  toolGuardRuntimeEnabled = enabled;
  toolGuardHookPath = enabled ? hookPath : undefined;
  toolGuardBinaryPath = enabled ? binaryPath : undefined;
}

/**
 * Guard variables for a provider process that serves threads in different runtime modes,
 * such as an OpenCode server, so it carries no per-thread runtime mode or profile.
 */
export function sharedToolGuardEnvironment(): Readonly<Record<string, string>> {
  if (!toolGuardRuntimeEnabled) return {};
  return {
    T3RESEARCH_TOOL_GUARD_MODE: "enforcement",
    ...(toolGuardBinaryPath === undefined
      ? {}
      : { T3RESEARCH_TOOL_GUARD_BIN: toolGuardBinaryPath }),
  };
}

export function toolGuardEnvironment(
  environment: NodeJS.ProcessEnv,
  runtimeMode: RuntimeMode,
): NodeJS.ProcessEnv {
  if (!toolGuardRuntimeEnabled) return environment;
  return {
    ...environment,
    T3RESEARCH_RUNTIME_MODE: runtimeMode,
    // Full access lifts the provider's own prompts, not the guard: its deny and review
    // rules are then the only check left on destructive and public actions.
    T3RESEARCH_TOOL_GUARD_MODE: "enforcement",
    T3RESEARCH_TOOL_GUARD_PROFILE: runtimeMode,
    // Providers without a native hook config (Pi) call the wrapper themselves.
    ...(toolGuardHookPath === undefined ? {} : { T3RESEARCH_TOOL_GUARD_HOOK: toolGuardHookPath }),
    // The wrapper runs the system Core in place, so updating `tg` takes effect on the next call.
    ...(toolGuardBinaryPath === undefined
      ? {}
      : { T3RESEARCH_TOOL_GUARD_BIN: toolGuardBinaryPath }),
  };
}
