import { showBootError } from "./lib/bootError";
import { chunkLoadState, installChunkLoadRecovery } from "./lib/chunkReloadGuard";
import { retireServiceWorker } from "./serviceWorkerRegistration";

// Registered before main loads, so main-chunk and route-chunk failures share one decision.
const chunkRecovery = installChunkLoadRecovery();
// Best-effort cleanup of the legacy worker; it must never block or fail startup.
void retireServiceWorker().catch(() => {});

// Shared dev chunks need the React refresh preamble first. Catch failures before React mounts.
export const boot = import("./main")
  .then(({ startup }) => startup)
  .then(() => chunkRecovery.completeStartup())
  .catch((error: unknown) => {
    if (!chunkLoadState.reloadScheduled) showBootError(error);
  });
