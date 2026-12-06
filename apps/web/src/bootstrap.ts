import { showBootError } from "./lib/bootError";
import { chunkLoadState, handleChunkLoadErrors } from "./lib/chunkReloadGuard";
import { retireServiceWorker } from "./serviceWorkerRegistration";

handleChunkLoadErrors();
// Best-effort cleanup of the legacy worker; it must never block or fail startup.
void retireServiceWorker().catch(() => {});

// Shared dev chunks need the React refresh preamble first. Catch failures before React mounts.
export const boot = import("./main")
  .then(({ startup }) => startup)
  .catch((error: unknown) => {
    if (!chunkLoadState.reloadScheduled) showBootError(error);
  });
