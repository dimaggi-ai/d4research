import * as McpProviderSessions from "@d4research/provider-core/server/McpProviderSessions";
import { JunieSettings } from "@d4research/contracts/settings";
import { ProviderDriverKind } from "@d4research/contracts/providerInstance";
import type { ServerProvider } from "@d4research/contracts/server";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import { ServerConfig } from "../../config.ts";
import * as ProviderHost from "@d4research/provider-core/server/ProviderHost";
import { makeGrokTextGeneration } from "@d4research/provider-grok/testing";
import { ProviderDriverError } from "../Errors.ts";
import { makeJunieAcpRuntime } from "../acp/JunieAcpSupport.ts";
import { makeJunieAdapter } from "../Layers/JunieAdapter.ts";
import {
  buildInitialJunieProviderSnapshot,
  checkJunieProviderStatus,
} from "../Layers/JunieProvider.ts";
import { ProviderEventLoggers } from "@d4research/provider-core/server/ProviderEventLoggers";
import { makeManagedServerProvider } from "@d4research/provider-core/server/managedProvider";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@d4research/provider-core/server/driver";
import type { ServerProviderDraft } from "@d4research/provider-core/server/snapshotProbe";
import { mergeProviderInstanceEnvironment } from "@d4research/provider-core/server/instanceEnvironment";
import {
  type ProviderMaintenanceResolverServices,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeStaticProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@d4research/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@d4research/provider-core/server/snapshotSettings";

const decodeSettings = Schema.decodeSync(JunieSettings);
const DRIVER_KIND = ProviderDriverKind.make("junie");
const UPDATE = makeStaticProviderMaintenanceResolver(
  makeManualOnlyProviderMaintenanceCapabilities({ provider: DRIVER_KIND, packageName: null }),
);

export type JunieDriverEnv =
  | ProviderMaintenanceResolverServices
  | BackgroundPolicy.BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | ProviderEventLoggers
  | ServerConfig
  | ProviderHost.ProviderHost
  | McpProviderSessions.McpProviderSessions;

const withIdentity =
  (input: {
    readonly instanceId: ProviderInstance["instanceId"];
    readonly displayName: string | undefined;
    readonly accentColor: string | undefined;
    readonly continuationGroupKey: string;
  }) =>
  (snapshot: ServerProviderDraft): ServerProvider => ({
    ...snapshot,
    instanceId: input.instanceId,
    driver: DRIVER_KIND,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    continuation: { groupKey: input.continuationGroupKey },
  });

export const JunieDriver: ProviderDriver<JunieSettings, JunieDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: { displayName: "Junie", supportsMultipleInstances: true },
  configSchema: JunieSettings,
  defaultConfig: () => decodeSettings({}),
  create: Effect.fn("JunieDriver.create")(
    ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
      Effect.gen(function* () {
        const crypto = yield* SecureRandom.SecureRandom;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const host = yield* ProviderHost.ProviderHost;

        const eventLoggers = yield* ProviderEventLoggers;
        const processEnv = yield* mergeProviderInstanceEnvironment(environment);
        const continuationIdentity = defaultProviderContinuationIdentity({
          driverKind: DRIVER_KIND,
          instanceId,
        });
        const stampIdentity = withIdentity({
          instanceId,
          displayName,
          accentColor,
          continuationGroupKey: continuationIdentity.continuationKey,
        });
        const effectiveConfig = { ...config, enabled } satisfies JunieSettings;
        const maintenanceCapabilities = yield* resolveProviderMaintenanceCapabilitiesEffect(
          UPDATE,
          {
            binaryPath: effectiveConfig.binaryPath,
            env: processEnv,
          },
        );

        const adapter = yield* makeJunieAdapter(effectiveConfig, {
          environment: processEnv,
          ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
          instanceId,
        });
        const textGeneration = yield* makeGrokTextGeneration(effectiveConfig, processEnv, {
          makeRuntime: (input) => makeJunieAcpRuntime({ ...input, junieSettings: effectiveConfig }),
        });
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const checkProvider = checkJunieProviderStatus(effectiveConfig, processEnv).pipe(
          Effect.map(stampIdentity),
          Effect.provideService(SecureRandom.SecureRandom, crypto),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );
        const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
        const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<JunieSettings>>({
          resolveMaintenance: () => Effect.succeed(maintenanceCapabilities),
          getSettings: snapshotSettings.getSettings,
          streamSettings: snapshotSettings.streamSettings,
          haveSettingsChanged: haveProviderSnapshotSettingsChanged,
          initialSnapshot: (settings) =>
            buildInitialJunieProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
          checkProvider,
          enrichSnapshot: ({ snapshot: current, publishSnapshot }) => publishSnapshot(current),
        }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: `Failed to build Junie snapshot: ${cause.message ?? String(cause)}`,
                cause,
              }),
          ),
        );

        return {
          instanceId,
          driverKind: DRIVER_KIND,
          continuationIdentity,
          displayName,
          accentColor,
          enabled,
          snapshot,
          orchestrationAdapter: makeLegacyAdapterV2(adapter, instanceId, host),
          textGeneration,
        } satisfies ProviderInstance;
      }),
  ),
};
import { makeLegacyAdapterV2 } from "../Layers/LegacyAdapterV2.ts";
