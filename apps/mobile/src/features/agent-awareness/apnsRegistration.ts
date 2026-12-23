import type { ApnsRegistration } from "@d4research/contracts/apns";

export type ApnsDeviceRegistrationInput = ApnsRegistration;

export function resolveApnsEnvironment(
  signedEnvironment: "development" | "production" | null,
  appStoreRelease: boolean,
): "sandbox" | "production" | null {
  if (signedEnvironment === "development") return "sandbox";
  if (signedEnvironment === "production" || appStoreRelease) return "production";
  return null;
}

/** Serialize replacement and opt-out so a late token request cannot restore a removed device. */
export function createApnsRegistration(options: {
  readonly register: (input: ApnsDeviceRegistrationInput) => Promise<boolean>;
  readonly unregister: (deviceId: string, removing: boolean) => Promise<boolean>;
  readonly hasRegistration: () => Promise<boolean>;
  readonly setHasRegistration: (registered: boolean) => Promise<void>;
}) {
  let pending = Promise.resolve();
  let stopped = false;
  let removed = false;

  const update = (
    deviceId: string,
    input: ApnsDeviceRegistrationInput | null,
    removing = false,
  ) => {
    const operation = pending.then(async () => {
      const next = stopped ? null : input;
      if (next === null && !(await options.hasRegistration())) {
        return true;
      }
      if (next !== null) {
        // Persist before the RPC: a lost reply can hide a registration accepted by the server.
        await options.setHasRegistration(true);
      }
      const success =
        next === null ? await options.unregister(deviceId, removing) : await options.register(next);
      if (success && next === null) await options.setHasRegistration(false);
      return success;
    });
    pending = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  };

  return {
    update,
    resume: () => {
      if (!removed) stopped = false;
    },
    stop: (deviceId: string, removing = true) => {
      stopped = true;
      removed = removed || removing;
      return update(deviceId, null, removing);
    },
  };
}
