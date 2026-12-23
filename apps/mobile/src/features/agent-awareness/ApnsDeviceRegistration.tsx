import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import * as Application from "expo-application";
import * as Notifications from "expo-notifications";
import { useEffect, useMemo } from "react";
import { AppState, Platform } from "react-native";
import { hasApnsRegistration, setHasApnsRegistration } from "../../persistence/apns-registration";
import { loadOrCreateAgentAwarenessDeviceId } from "../../persistence/imperative";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { createApnsRegistration, resolveApnsEnvironment } from "./apnsRegistration";

const removals = new Map<EnvironmentId, (removing: boolean) => Promise<boolean>>();

export async function unregisterEnvironmentApns(
  environmentId: EnvironmentId,
  removing = true,
): Promise<boolean> {
  if (Platform.OS !== "ios") return true;
  const remove = removals.get(environmentId);
  return remove ? remove(removing) : !(await hasApnsRegistration(environmentId));
}

export function ApnsDeviceRegistration() {
  const { environments } = useEnvironments();
  if (Platform.OS !== "ios") return null;
  return environments.map((environment) => (
    <EnvironmentApnsRegistration
      key={environment.environmentId}
      environmentId={environment.environmentId}
      connected={environment.entry.enabled && environment.connection.phase === "connected"}
    />
  ));
}

function EnvironmentApnsRegistration({
  environmentId,
  connected,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useAtomValue(serverEnvironment.registerApnsDevice.permissionAtom(environmentId));
  const register = useAtomCommand(serverEnvironment.registerApnsDevice, { reportFailure: false });
  const unregister = useAtomCommand(serverEnvironment.unregisterApnsDevice, {
    reportFailure: false,
  });
  const unregisterForRemoval = useAtomCommand(serverEnvironment.unregisterApnsDevice);
  const registration = useMemo(
    () =>
      createApnsRegistration({
        register: async (input) =>
          (
            await register({
              environmentId,
              input: { ...input, environmentId },
            })
          )._tag === "Success",
        hasRegistration: () => hasApnsRegistration(environmentId),
        setHasRegistration: (registered) => setHasApnsRegistration(environmentId, registered),
        unregister: async (deviceId, removing) =>
          (
            await (removing ? unregisterForRemoval : unregister)({
              environmentId,
              input: { deviceId },
            })
          )._tag === "Success",
      }),
    [environmentId, register, unregister, unregisterForRemoval],
  );
  const enabled =
    config?.settings.agentMonitor.enabled === true &&
    config.settings.agentMonitor.notificationsEnabled;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Revoke the server token before the environment connection and credentials are removed.
  useEffect(() => {
    const remove = async (removing: boolean) => {
      const deviceId = `mobile-${await loadOrCreateAgentAwarenessDeviceId()}`;
      return registration.stop(deviceId, removing);
    };
    removals.set(environmentId, remove);
    return () => {
      if (removals.get(environmentId) === remove) removals.delete(environmentId);
    };
  }, [environmentId, registration]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep APNs registration synchronized with native permission, token rotation, and connected environment settings.
  useEffect(() => {
    if (!connected || !config || !allowed) return;
    registration.resume();
    let active = true;
    let revision = 0;
    const synchronize = async (changedToken?: Notifications.DevicePushToken) => {
      revision += 1;
      const requestRevision = revision;
      const current = () => active && requestRevision === revision;
      const deviceId = `mobile-${await loadOrCreateAgentAwarenessDeviceId()}`;
      if (!current()) return;
      if (!enabled) {
        await registration.update(deviceId, null);
        return;
      }
      const permission = await Notifications.getPermissionsAsync();
      if (!current()) return;
      const granted =
        permission.granted ||
        permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
      if (!granted) {
        await registration.update(deviceId, null);
        return;
      }
      const signedEnvironment = await Application.getIosPushNotificationServiceEnvironmentAsync();
      // App Store builds can omit embedded.mobileprovision, which Expo reads for the entitlement.
      const appStoreRelease =
        signedEnvironment === null &&
        (await Application.getIosApplicationReleaseTypeAsync()) ===
          Application.ApplicationReleaseType.APP_STORE;
      const environment = resolveApnsEnvironment(signedEnvironment, appStoreRelease);
      const topic = Application.applicationId;
      if (
        !current() ||
        environment === null ||
        (topic !== "ai.dimaggi.d4research" &&
          topic !== "ai.dimaggi.d4research.dev" &&
          topic !== "ai.dimaggi.d4research.preview")
      )
        return;
      const token = changedToken ?? (await Notifications.getDevicePushTokenAsync());
      if (!current() || token.type !== "ios" || typeof token.data !== "string") return;
      await registration.update(deviceId, {
        deviceId,
        deviceToken: token.data,
        topic,
        environment,
        environmentId,
      });
    };
    const synchronizeSafely = (token?: Notifications.DevicePushToken) => {
      // A missing push entitlement, an offline environment, or a simulator must not interrupt startup.
      void synchronize(token).catch(() => undefined);
    };
    const tokenSubscription = Notifications.addPushTokenListener(synchronizeSafely);
    const appSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") synchronizeSafely();
    });
    synchronizeSafely();
    return () => {
      active = false;
      tokenSubscription.remove();
      appSubscription.remove();
    };
  }, [allowed, config, connected, enabled, environmentId, registration]);
  return null;
}
