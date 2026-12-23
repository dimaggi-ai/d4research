import type { EnvironmentId, RunId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { ScopedThreadRef } from "@d4research/contracts/environment";
import {
  pendingWorktreeSetupStage,
  WORKTREE_SETUP_STAGE_ORDER,
  type WorktreeSetupSnapshot,
} from "@d4research/contracts/worktreeSetup";
import { useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadStructureValue } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import type { Thread } from "../../types";
import { selectRetryableWorkspacePreparationRunIds } from "./threadSelections";
import {
  holdWorktreeSetupSnapshot,
  resolveVisibleWorktreeSetup,
  resolveWorktreeSetupProgress,
  type HeldWorktreeSetup,
} from "../ChatView.logic";
import { worktreeSetupAgentStarted } from "@d4research/client-runtime/worktree-setup";
import type { ThreadStructure } from "@d4research/client-runtime/state/models";

/** Runs with a workspace preparation retry in flight, across ChatView instances. */
const retryingWorkspacePreparationRunIds = new Set<RunId>();

/**
 * Progress of the worktree a send is preparing for this route: the live setup
 * snapshot, whether it holds the composer, and the actions on its card.
 */
export function useWorktreeSetup(input: {
  readonly routeThreadRef: ScopedThreadRef;
  // The draft id for a draft route, else the route's thread key. A bootstrap
  // rotates the thread id, so setup started from a draft stays keyed by it.
  readonly ownerKey: string;
  readonly activeThread:
    | { readonly id: ThreadId; readonly worktreePath: string | null }
    | undefined;
  readonly threadRef: ScopedThreadRef | null;
  readonly threadDetailRef: ScopedThreadRef | null;
  readonly runs: ThreadStructure["runs"];
  readonly activityRun: Thread["latestRun"] | null;
  readonly localPreparing: boolean;
  // A send that the server queues behind the setup run is not held here.
  readonly sendQueuesBehindSetup: boolean;
  readonly userMessages: ReadonlyArray<{ readonly id: string; readonly createdAt: string }>;
}) {
  const {
    routeThreadRef,
    ownerKey,
    activeThread,
    threadRef,
    threadDetailRef,
    runs,
    activityRun,
    localPreparing,
    sendQueuesBehindSetup,
    userMessages,
  } = input;
  const cancelWorktreeSetup = useAtomCommand(vcsEnvironment.cancelWorktreeSetup, {
    reportFailure: false,
  });
  const retryWorkspacePreparation = useAtomCommand(threadEnvironment.retryWorkspacePreparation);
  const storeEnsureTerminal = useTerminalUiStateStore((state) => state.ensureTerminal);
  // The thread a send is setting up, recorded by begin() before the server knows it.
  const [startedSetup, setStartedSetup] = useState<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly ownerKey: string;
    readonly projectCheck: WorktreeSetupSnapshot | null;
  } | null>(null);
  // Retain the dropped snapshot until settled activity reaches the projection.
  const [held, setHeld] = useState<HeldWorktreeSetup | null>(null);
  const heldSnapshot = held?.snapshot ?? null;
  const started = startedSetup !== null && startedSetup.ownerKey === ownerKey;
  // Keep the sending environment during local draft setup; revisiting a
  // canonical thread subscribes by its durable identity.
  const target = started ? startedSetup : routeThreadRef;
  const runPreparing = activityRun?.status === "preparing";
  const retryableRunIdsKey = useThreadStructureValue(
    threadDetailRef,
    selectRetryableWorkspacePreparationRunIds,
  );
  // Stop settles the run before checkout cleanup publishes the final setup snapshot.
  const snapshotQuery = useEnvironmentQuery(
    started ||
      (heldSnapshot?.threadId === target.threadId && heldSnapshot.phase === "running") ||
      (activeThread?.id === routeThreadRef.threadId &&
        (localPreparing ||
          runPreparing ||
          activeThread.worktreePath !== null ||
          retryableRunIdsKey !== ""))
      ? vcsEnvironment.worktreeSetup({
          environmentId: target.environmentId,
          input: { threadId: target.threadId },
        })
      : null,
  );
  const latestSnapshot = snapshotQuery.isSuccess ? snapshotQuery.data : undefined;
  const [heldFor, setHeldFor] = useState<{
    readonly routeThreadRef: ScopedThreadRef;
    readonly latestSnapshot: WorktreeSetupSnapshot | null | undefined;
  }>({ routeThreadRef, latestSnapshot: undefined });
  if (heldFor.routeThreadRef !== routeThreadRef || heldFor.latestSnapshot !== latestSnapshot) {
    const routeChanged = heldFor.routeThreadRef !== routeThreadRef;
    setHeldFor({ routeThreadRef, latestSnapshot });
    // A cached subscription can answer for the new thread on the switch render itself.
    if (routeChanged || latestSnapshot !== undefined) {
      setHeld((current) =>
        holdWorktreeSetupSnapshot(routeChanged ? null : current, latestSnapshot ?? null),
      );
    }
  }
  const { snapshot: liveSnapshot, isPreparingWorktree } = resolveWorktreeSetupProgress({
    threadId: target.threadId,
    localPreparing,
    runStatus: activityRun?.status,
    latest: latestSnapshot,
    held: heldSnapshot,
  });
  const projectCheck = started && liveSnapshot === null ? startedSetup.projectCheck : null;
  const worktreeSetup =
    projectCheck ??
    resolveVisibleWorktreeSetup({
      live: liveSnapshot,
      recorded: null,
      runs,
      userMessages,
    });
  // After agent handoff, sends queue behind setup without awaiting its scripts.
  const blocksSend =
    !sendQueuesBehindSetup &&
    (worktreeSetup !== null
      ? worktreeSetup.phase === "running" && !worktreeSetupAgentStarted(worktreeSetup)
      : isPreparingWorktree);

  const [retryableRunIds, setRetryableRunIds] = useState({
    key: retryableRunIdsKey,
    ids: new Set(retryableRunIdsKey === "" ? [] : (retryableRunIdsKey.split("\n") as RunId[])),
  });
  if (retryableRunIds.key !== retryableRunIdsKey) {
    setRetryableRunIds({
      key: retryableRunIdsKey,
      ids: new Set(retryableRunIdsKey === "" ? [] : (retryableRunIdsKey.split("\n") as RunId[])),
    });
  }

  /** Records the thread a send is about to set up; null when the send needs none. */
  const begin = useStableCallback(
    (
      thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
      checkingProject = false,
    ) => {
      const startedAt = checkingProject ? new Date().toISOString() : null;
      const projectCheck: WorktreeSetupSnapshot | null =
        thread && startedAt
          ? {
              threadId: thread.threadId,
              phase: "running",
              startedAt,
              endedAt: null,
              branch: null,
              baseRef: null,
              worktreePath: null,
              setupScript: null,
              stages: [
                {
                  ...pendingWorktreeSetupStage("check-project"),
                  status: "running",
                  startedAt,
                },
                ...WORKTREE_SETUP_STAGE_ORDER.map(pendingWorktreeSetupStage),
              ],
              error: null,
              sequence: 0,
            }
          : null;
      const setup = thread === null ? null : { ...thread, ownerKey, projectCheck };
      setStartedSetup(setup);
      if (!setup?.projectCheck) return;
      return () => {
        setStartedSetup((current) =>
          current === setup ? { ...setup, projectCheck: null } : current,
        );
      };
    },
  );
  /** Cancels a running setup. Resolves true once the server cancelled it. */
  const cancel = useStableCallback(async () => {
    if (!worktreeSetup || projectCheck || worktreeSetup.phase !== "running") return false;
    const result = await cancelWorktreeSetup({
      environmentId: target.environmentId,
      input: { threadId: worktreeSetup.threadId },
    });
    return result._tag === "Success" && result.value.cancelled;
  });
  const retryPreparation = useStableCallback((runId: RunId) => {
    // One retry per failed run: a second click lands after the run is preparing again.
    if (!threadRef || retryingWorkspacePreparationRunIds.has(runId)) return;
    retryingWorkspacePreparationRunIds.add(runId);
    void retryWorkspacePreparation({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId },
    }).finally(() => retryingWorkspacePreparationRunIds.delete(runId));
  });
  // The setup terminal belongs to the thread that was set up. A failed
  // bootstrap deletes that thread and closes its terminals, so only offer the
  // terminal while the setup thread is still the active one.
  const setupThreadRef =
    worktreeSetup && threadRef && worktreeSetup.threadId === threadRef.threadId ? threadRef : null;
  const openSetupTerminal = setupThreadRef
    ? (terminalId: string) => {
        storeEnsureTerminal(setupThreadRef, terminalId, { open: true, active: true });
      }
    : null;

  return {
    worktreeSetup,
    isPreparingWorktree,
    blocksSend,
    retryableRunIds: retryableRunIds.ids,
    begin,
    cancel,
    retryPreparation,
    openSetupTerminal,
  };
}
