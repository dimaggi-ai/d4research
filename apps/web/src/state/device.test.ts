import { EnvironmentId } from "@d4research/contracts";
import { describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { deviceEnvironment, readLoadedDeviceState } from "./device";

describe("device state demand gating", () => {
  it("reads null without mounting device.subscribeState when unloaded", () => {
    const environmentId = EnvironmentId.make("env-device-unloaded-test");
    const atom = deviceEnvironment.state({ environmentId, input: {} });

    expect(appAtomRegistry.getNodes().has(atom)).toBe(false);
    expect(readLoadedDeviceState(environmentId)).toBeNull();
    expect(appAtomRegistry.getNodes().has(atom)).toBe(false);
  });
});
