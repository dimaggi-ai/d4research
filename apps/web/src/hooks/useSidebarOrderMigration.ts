import { useEffect, useRef, useState } from "react";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@d4research/client-runtime/environment";
import { effectiveSnoozed } from "@d4research/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import {
  planLegacySidebarOrderMigration,
  useSidebarThreadOrderStore,
} from "../sidebarThreadOrderStore";
import {
  readThreadShell,
  useAllEnvironmentShellsBootstrapped,
  useAllEnvironmentProjectSnapshotsReady,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import type { useThreadActions } from "./useThreadActions";
import { toastManager } from "../components/ui/toast";

function supportsActiveReorder(
  configs: ReturnType<typeof useServerConfigs>,
  environmentId: EnvironmentId,
): boolean {
  return configs.get(environmentId)?.environment.capabilities.threadActiveReorder === true;
}

export function useSidebarOrderMigration(
  reorderActiveThread: ReturnType<typeof useThreadActions>["reorderActiveThread"],
) {
  const configs = useServerConfigs();
  const ready = useAllEnvironmentShellsBootstrapped();
  const liveSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const attempted = useRef(false);
  // The ref blocks a second attempt at once; the state then releases the thread subscription.
  const [finished, setFinished] = useState(false);
  const hasWork = useSidebarThreadOrderStore((store) => {
    if (store.migrating) return false;
    if (store.pendingMigration.length > 0) return true;
    // Entries on servers that cannot store the order wait here until those servers upgrade.
    return store.order.some((id) => {
      const ref = parseScopedThreadKey(id);
      return ref !== null && supportsActiveReorder(configs, ref.environmentId);
    });
  });
  const enabled = ready && liveSnapshotsReady && hasWork && !finished;
  const threads = useQuietThreadShells(false, enabled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Migrate persisted local order to server thread keys only after live snapshots prevent overwriting remote changes.
  useEffect(() => {
    if (!enabled || attempted.current) return;
    const store = useSidebarThreadOrderStore.getState();
    if (store.migrating) return;
    if (store.order.length === 0 && store.pendingMigration.length === 0) return;
    const now = new Date().toISOString();
    const eligible = threads.filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.pinnedAt == null &&
        thread.settledOverride !== "settled" &&
        !effectiveSnoozed(thread, { now }) &&
        supportsActiveReorder(configs, thread.environmentId),
    );
    const plan = planLegacySidebarOrderMigration({
      items: eligible.map((thread) => ({
        id: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        activeOrderKey: thread.activeOrderKey ?? null,
      })),
      order: store.order,
      reservedKeys: new Set(
        threads.flatMap((thread) => (thread.activeOrderKey == null ? [] : [thread.activeOrderKey])),
      ),
    });
    const writes = store.pendingMigration.length > 0 ? store.pendingMigration : plan.writes;
    if (writes.length === 0) {
      if (plan.ids.size > 0) store.finishMigration(plan.ids);
      return;
    }
    // Persist the plan before the first write so an interrupted migration resumes
    // the same keys instead of treating its own partial result as a remote order.
    store.setPendingMigration(writes);
    attempted.current = true;
    store.setMigrating(true);
    void (async () => {
      try {
        for (const write of writes) {
          const ref = parseScopedThreadKey(write.id);
          if (!ref) continue;
          const shell = readThreadShell(ref);
          if (
            !shell ||
            shell.archivedAt !== null ||
            shell.pinnedAt != null ||
            shell.settledOverride === "settled" ||
            effectiveSnoozed(shell, { now: new Date().toISOString() })
          )
            continue;
          if (shell.activeOrderKey === write.orderKey) continue;
          if (shell.activeOrderKey != null) continue; // A later arrangement on another client wins.
          const result = await reorderActiveThread(ref, write.orderKey);
          if (result._tag !== "Success") throw new Error("Could not sync the saved thread order.");
        }
        store.finishMigration(new Set(writes.map((write) => write.id)));
      } catch {
        toastManager.add({
          type: "error",
          title: "Could not sync saved thread order",
          description: "Your saved order is retained. Reopen the sidebar to retry.",
        });
      } finally {
        setFinished(true);
        store.setMigrating(false);
      }
    })();
  }, [configs, enabled, reorderActiveThread, threads]);
}
