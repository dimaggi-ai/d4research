import { createStormGateEnvironmentAtoms } from "@d4research/client-runtime/state/storm-gate";
import { connectionAtomRuntime } from "../connection/runtime";

export const stormGate = createStormGateEnvironmentAtoms(connectionAtomRuntime);
