import { describe, expect, it, vi } from "vite-plus/test";
import {
  createApnsRegistration,
  resolveApnsEnvironment,
  type ApnsDeviceRegistrationInput,
} from "./apnsRegistration";

const input: ApnsDeviceRegistrationInput = {
  deviceId: "mobile-installation",
  deviceToken: "a".repeat(64),
  topic: "ai.dimaggi.d4research",
  environment: "production",
  environmentId: "environment",
};

const setup = (initiallyRegistered = false) => {
  let registered = initiallyRegistered;
  const register = vi.fn(async (_input: ApnsDeviceRegistrationInput) => true);
  const unregister = vi.fn(async (_deviceId: string, _removing: boolean) => true);
  const hasRegistration = vi.fn(async () => registered);
  const setHasRegistration = vi.fn(async (value: boolean) => {
    registered = value;
  });
  return {
    register,
    unregister,
    hasRegistration,
    setHasRegistration,
    registration: createApnsRegistration({
      register,
      unregister,
      hasRegistration,
      setHasRegistration,
    }),
  };
};

describe("APNs device registration", () => {
  it("uses the signed APNs environment and handles App Store profiles omitted by Apple", () => {
    expect(resolveApnsEnvironment("development", false)).toBe("sandbox");
    expect(resolveApnsEnvironment("production", false)).toBe("production");
    expect(resolveApnsEnvironment(null, true)).toBe("production");
    expect(resolveApnsEnvironment(null, false)).toBeNull();
  });

  it("renews a registration after each token fetch and replaces rotated tokens", async () => {
    const { register, registration } = setup();
    await registration.update(input.deviceId, input);
    await registration.update(input.deviceId, input);
    const refreshed = { ...input, deviceToken: "b".repeat(64) };
    await registration.update(input.deviceId, refreshed);
    expect(register.mock.calls).toEqual([[input], [input], [refreshed]]);
  });

  it("unregisters opt-outs including registrations retained from a previous app launch", async () => {
    const { register, unregister, registration } = setup(true);
    await registration.update(input.deviceId, null);
    expect(unregister).toHaveBeenCalledExactlyOnceWith("mobile-installation", false);
    await registration.update(input.deviceId, input);
    await registration.update(input.deviceId, null);
    expect(register).toHaveBeenCalledExactlyOnceWith(input);
    expect(unregister).toHaveBeenCalledTimes(2);
  });

  it("removes an environment after an in-flight registration and rejects later refreshes", async () => {
    const { register, unregister, registration } = setup();
    let finish: (success: boolean) => void = () => {
      throw new Error("Registration not started");
    };
    const started = Promise.withResolvers<void>();
    register.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
          started.resolve();
        }),
    );
    const registering = registration.update(input.deviceId, input);
    await started.promise;
    const removing = registration.stop(input.deviceId);
    finish(true);
    await Promise.all([registering, removing]);
    registration.resume();
    await registration.update(input.deviceId, { ...input, deviceToken: "b".repeat(64) });
    expect(register).toHaveBeenCalledTimes(1);
    expect(unregister).toHaveBeenCalledExactlyOnceWith(input.deviceId, true);
  });

  it("retries failed registration and unregister requests on the next synchronization", async () => {
    const { register, unregister, registration } = setup();
    register.mockResolvedValueOnce(false);
    await registration.update(input.deviceId, input);
    await registration.update(input.deviceId, input);
    expect(register).toHaveBeenCalledTimes(2);
    unregister.mockRejectedValueOnce(new Error("Offline"));
    await expect(registration.update(input.deviceId, null)).rejects.toThrow("Offline");
    await registration.update(input.deviceId, null);
    expect(unregister).toHaveBeenCalledTimes(2);
  });

  it("permits offline removal when this environment has never registered", async () => {
    const { unregister, registration } = setup();
    unregister.mockRejectedValue(new Error("Offline"));
    expect(await registration.stop(input.deviceId)).toBe(true);
    expect(unregister).not.toHaveBeenCalled();
  });

  it("keeps a removed environment stopped after unregister failure", async () => {
    const { register, unregister, hasRegistration, registration } = setup(true);
    unregister.mockResolvedValue(false);
    expect(await registration.stop(input.deviceId)).toBe(false);
    expect(await hasRegistration()).toBe(true);
    await registration.update(input.deviceId, input);
    expect(register).not.toHaveBeenCalled();
    unregister.mockResolvedValue(true);
    expect(await registration.stop(input.deviceId)).toBe(true);
    expect(await hasRegistration()).toBe(false);
  });

  it("unregisters disabled environments and registers again only after they resume", async () => {
    const { register, unregister, registration } = setup(true);
    await registration.stop(input.deviceId, false);
    await registration.update(input.deviceId, input);
    expect(register).not.toHaveBeenCalled();
    expect(unregister).toHaveBeenCalledExactlyOnceWith(input.deviceId, false);
    registration.resume();
    await registration.update(input.deviceId, input);
    expect(register).toHaveBeenCalledExactlyOnceWith(input);
  });

  it("retains the registration marker when an accepted registration might have lost its reply", async () => {
    const { register, unregister, hasRegistration, registration } = setup();
    register.mockImplementationOnce(async () => {
      expect(await hasRegistration()).toBe(true);
      throw new Error("Reply lost");
    });
    await expect(registration.update(input.deviceId, input)).rejects.toThrow("Reply lost");
    unregister.mockRejectedValueOnce(new Error("Offline"));
    await expect(registration.stop(input.deviceId)).rejects.toThrow("Offline");
    expect(await hasRegistration()).toBe(true);
    expect(await registration.stop(input.deviceId)).toBe(true);
    expect(await hasRegistration()).toBe(false);
  });

  it("keeps each environment registration independent", async () => {
    const first = setup();
    const second = setup();
    await first.registration.update(input.deviceId, input);
    await second.registration.update(input.deviceId, { ...input, environmentId: "second" });
    await first.registration.update(input.deviceId, null);
    expect(second.unregister).not.toHaveBeenCalled();
    expect(second.register).toHaveBeenCalledExactlyOnceWith({ ...input, environmentId: "second" });
  });
});
