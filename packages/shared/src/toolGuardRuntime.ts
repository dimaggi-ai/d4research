import type { RuntimeMode } from "@d4research/contracts/providerPolicy";

let toolGuardRuntimeEnabled = false;
let toolGuardHookPath: string | undefined;
let toolGuardBinaryPath: string | undefined;
let toolGuardOpencodePluginPath: string | undefined;

export function setToolGuardRuntimeEnabled(
  enabled: boolean,
  hookPath?: string,
  binaryPath?: string,
  opencodePluginPath?: string,
): void {
  toolGuardRuntimeEnabled = enabled;
  toolGuardHookPath = enabled ? hookPath : undefined;
  toolGuardBinaryPath = enabled ? binaryPath : undefined;
  toolGuardOpencodePluginPath = enabled ? opencodePluginPath : undefined;
}

/**
 * Guard variables for a provider process that serves threads in different runtime modes,
 * such as an OpenCode server, so it carries no per-thread runtime mode or profile.
 */
export function sharedToolGuardEnvironment(): Readonly<Record<string, string>> {
  // Every key is always set, empty when unused, so a value inherited from the shell that
  // started d4research cannot switch the plugin on or point it at another binary.
  return {
    T3RESEARCH_TOOL_GUARD_MODE: toolGuardRuntimeEnabled ? "enforcement" : "",
    T3RESEARCH_TOOL_GUARD_BIN: toolGuardBinaryPath ?? "",
    // The rendered OpenCode plugin. The server also lists it in its config, because an
    // instance environment with its own HOME or XDG_CONFIG_HOME never scans the directory
    // it was written to.
    T3RESEARCH_TOOL_GUARD_OPENCODE_PLUGIN: toolGuardOpencodePluginPath ?? "",
  };
}

/** A riskier call asks again even when its rule was allowed for the session. */
const TOOL_GUARD_SESSION_MAX_RISK = 0.5;
const TOOL_GUARD_REVIEW_MARKER =
  /\s*\[Tool Guard: ([\w./-]+(?:, [\w./-]+)*); risk (unknown|\d(?:\.\d+)?)\]$/;

/**
 * MCP tools whose name says they send, publish, change or delete something. The policy decides
 * which of them ask; this only keeps the hook's delay off tools that read.
 */
export const TOOL_GUARD_MCP_MATCHER =
  "^mcp__.+__.*(send|reply|forward|post|create|merge|close|review|respond|comment|issue|delete|update|push|publish|transfer|submit|release)";

/**
 * Reads the marker the hook wrapper puts at the end of a review prompt. `sessionRules` is what
 * "Allow session" allows; it is empty when each such call needs its own answer.
 */
export function parseToolGuardReview(
  prompt: string,
): { readonly reason: string; readonly sessionRules: ReadonlyArray<string> } | undefined {
  const marker = TOOL_GUARD_REVIEW_MARKER.exec(prompt);
  if (marker === null) return undefined;
  const [, rules = "", risk = ""] = marker;
  return {
    reason: prompt.slice(0, marker.index),
    // "unknown" becomes NaN, which is never below the limit.
    sessionRules: Number(risk) < TOOL_GUARD_SESSION_MAX_RISK ? rules.split(", ") : [],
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
