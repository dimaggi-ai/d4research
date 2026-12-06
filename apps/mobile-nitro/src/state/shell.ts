import { createShellEnvironmentAtoms } from "@d4research/client-runtime/state/shell";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const shellEnvironment = createShellEnvironmentAtoms(connectionAtomRuntime);
