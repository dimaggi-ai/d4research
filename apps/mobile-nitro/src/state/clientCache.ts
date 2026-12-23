import { Persistence } from "@d4research/client-runtime/platform";
import { createRuntimeCommand } from "@d4research/client-runtime/state/runtime";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../connection/runtime.ts";

/** Drops the cached shell, threads and server config of each environment through the cache store. */
export const clearEnvironmentCaches = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:client-cache:clear",
  concurrency: { mode: "singleFlight", key: () => "clear" },
  execute: (environmentIds: ReadonlyArray<EnvironmentId>) =>
    Persistence.EnvironmentCacheStore.pipe(
      Effect.flatMap((store) =>
        Effect.forEach(environmentIds, (environmentId) => store.clear(environmentId), {
          discard: true,
        }),
      ),
    ),
});
