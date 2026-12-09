import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@d4research/shared/HostProcess";
import { sharedToolGuardEnvironment } from "@d4research/shared/toolGuardRuntime";

import * as ServerConfig from "./config.ts";
import {
  allProviderHookTargets,
  findToolGuardBinary,
  externalToolGuardHookPaths,
  findExternalOpencodeGuardConfigs,
  findExternalOpencodeGuardPlugins,
  isRunnableToolGuardCore,
  managedToolGuardPaths,
  readToolGuardManifest,
  TOOL_GUARD_CORE_URL,
  TOOL_GUARD_MANAGED_MARKER,
  toolGuardCorePathCandidates,
} from "./toolGuardLifecycle.ts";

export type ToolGuardIntegration =
  | "managed"
  | "disabled"
  | "external"
  | "available"
  | "unavailable";

export interface ToolGuardStatus {
  readonly available: boolean;
  readonly integration: ToolGuardIntegration;
  readonly installed: boolean;
  readonly enabled: boolean;
  /** Enabled in the manifest, but some tool calls are not checked or all are denied. */
  readonly needsAttention: boolean;
  readonly canInstall: boolean;
  readonly canManage: boolean;
  readonly canReplaceExternal: boolean;
  readonly managementSupported: boolean;
  readonly binaryPath: string | null;
  readonly policyProfilesAvailable: boolean;
  readonly externalHookConfigPaths: ReadonlyArray<string>;
  readonly message: string;
}

export function classifyToolGuardIntegration(input: {
  readonly binaryAvailable: boolean;
  readonly managedHookDetected: boolean;
  readonly externalHookDetected: boolean;
  readonly installed?: boolean;
  readonly enabled?: boolean;
}): ToolGuardIntegration {
  if (input.installed) return input.enabled ? "managed" : "disabled";
  // A managed hook left behind by an uninstall does nothing, and install replaces it.
  if (input.externalHookDetected) return "external";
  if (input.binaryAvailable) return "available";
  return "unavailable";
}

export const readToolGuardStatus = Effect.fn("readToolGuardStatus")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const managed = managedToolGuardPaths(config.stateDir, path, platform);
  const manifest = yield* readToolGuardManifest(managed.manifest);
  const binaryPath = yield* findToolGuardBinary();
  const home =
    platform === "win32"
      ? (environment.USERPROFILE ?? environment.HOME ?? "")
      : (environment.HOME ?? "");
  const hookConfigPaths = home ? externalToolGuardHookPaths(home, path) : [];
  const hookConfigs = yield* Effect.forEach(hookConfigPaths, (configPath) =>
    fileSystem.readFileString(configPath).pipe(Effect.orElseSucceed(() => "")),
  );
  const managedHookDetected = hookConfigs.some((content) =>
    content.includes(TOOL_GUARD_MANAGED_MARKER),
  );
  const externalOpencodePlugins = [
    ...(yield* findExternalOpencodeGuardPlugins()),
    ...(yield* findExternalOpencodeGuardConfigs()),
  ];
  const externalHookDetected =
    externalOpencodePlugins.length > 0 ||
    hookConfigs.some(
      (content) =>
        /tool[-_ ]?guard|tg-guard|\/tg hook/iu.test(content) &&
        !content.includes(TOOL_GUARD_MANAGED_MARKER),
    );
  const externalHookConfigPaths = [
    ...hookConfigPaths.filter((_, index) => {
      const content = hookConfigs[index] ?? "";
      return (
        /tool[-_ ]?guard|tg-guard|[/\\]tg(?:\.exe)?\s+hook/iu.test(content) &&
        !content.includes(TOOL_GUARD_MANAGED_MARKER)
      );
    }),
    ...externalOpencodePlugins,
  ];
  const installed = manifest !== null;
  const enabled = manifest?.enabled === true;
  const policyProfilesAvailable = yield* fileSystem.exists(managed.profiles);
  const managementSupported = true;
  const integration = classifyToolGuardIntegration({
    binaryAvailable: binaryPath !== null,
    managedHookDetected,
    externalHookDetected,
    installed,
    enabled,
  });
  // Providers run the Core path pinned at start or enable, or `tg` on PATH when none was found.
  const runtime = sharedToolGuardEnvironment();
  const pinnedCore = runtime.T3RESEARCH_TOOL_GUARD_BIN ?? "";
  const pinnedCoreRuns =
    pinnedCore !== ""
      ? yield* isRunnableToolGuardCore(pinnedCore)
      : yield* Effect.forEach(yield* toolGuardCorePathCandidates(), isRunnableToolGuardCore).pipe(
          Effect.map((runnable) => runnable.some(Boolean)),
        );
  // Enable writes the hook to every target, so one without it runs unguarded.
  const hookTargets = home ? yield* allProviderHookTargets(home) : [];
  const hookTargetContents = yield* Effect.forEach(hookTargets, (target) =>
    fileSystem.readFileString(target.path).pipe(Effect.orElseSucceed(() => "")),
  );
  const unhookedConfigPaths = hookTargets
    .filter((_, index) => !(hookTargetContents[index] ?? "").includes(TOOL_GUARD_MANAGED_MARKER))
    .map((target) => target.path);
  const problem =
    integration !== "managed"
      ? null
      : runtime.T3RESEARCH_TOOL_GUARD_MODE === ""
        ? "d4research Tool Guard is enabled but could not start, so tool calls are not checked. Check the server log, then disable and enable Tool Guard."
        : !pinnedCoreRuns
          ? `d4research Tool Guard is enabled, but Tool Guard Core was not found, so guarded tool calls are denied. Install it from ${TOOL_GUARD_CORE_URL}/releases, then disable and enable Tool Guard.`
          : unhookedConfigPaths.length > 0
            ? `d4research Tool Guard is enabled, but its hook is missing from ${unhookedConfigPaths.join(", ")}, so tool calls there are not checked. Disable and enable Tool Guard to repair it.`
            : null;
  const message =
    integration === "managed"
      ? (problem ?? "d4research Tool Guard is installed and enabled.")
      : integration === "disabled"
        ? "d4research Tool Guard is installed but disabled; native provider permissions are active."
        : integration === "external"
          ? `External Tool Guard hooks are active in ${externalHookConfigPaths.join(", ")}. Replace them to manage Tool Guard from d4research.`
          : integration === "available"
            ? "Tool Guard Core is available. Install the d4research integration to use it."
            : `Tool Guard Core is not available. Download it from ${TOOL_GUARD_CORE_URL}/releases.`;

  return {
    available: binaryPath !== null,
    integration,
    installed,
    enabled,
    needsAttention: problem !== null,
    canInstall: managementSupported && integration === "available",
    canManage: managementSupported && installed,
    canReplaceExternal: managementSupported && integration === "external" && binaryPath !== null,
    managementSupported,
    binaryPath,
    policyProfilesAvailable,
    externalHookConfigPaths,
    message,
  } satisfies ToolGuardStatus;
});
