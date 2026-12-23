import { useAtomValue } from "@effect/atom-react";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { useState, createContext, use, useMemo } from "react";
import { useMessages } from "gt-react-native";
import { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@d4research/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@d4research/contracts/orchestrationV2";
import type {
  EnvironmentThreadOutline,
  ThreadStructure,
} from "@d4research/client-runtime/state/models";
import { presentThreadShell } from "@d4research/client-runtime/state/shell";
import {
  deriveLatestThreadRun,
  deriveThreadStructureRuntime,
} from "@d4research/client-runtime/state/thread-execution";
import * as Atom from "effect/reactivity/Atom";
import { scopedThreadKey } from "../lib/scopedEntities";
import { useProject, useQuietThreadShell } from "./entities";
import { environmentThreadDetails } from "./threads";
import {
  resolvePendingThreadCreation,
  pendingThreadCreationOutcomesAtom,
  pendingThreadCreationShell,
  type PendingThreadCreation,
} from "./pending-thread-creation";
import {
  useRemoteEnvironmentRuntime,
  useSavedRemoteConnection,
} from "./use-remote-environment-registry";
import { useThreadOutboxMessages } from "./use-thread-outbox";
type ThreadSelectionRouteParams = {
  readonly environmentId?: string | string[];
  readonly threadId?: string | string[];
};

/** Shows a thread other than the one the route names; Nia's chat follows her current session. */
export const ThreadSelectionParamsContext = createContext<ThreadSelectionRouteParams | null>(null);

function firstRouteParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.trim().length === 0 ? null : first;
}

const EMPTY_THREAD_OUTLINE_ATOM = Atom.make<EnvironmentThreadOutline | null>(null).pipe(
  Atom.withLabel("mobile-thread-selection-outline:empty"),
);
const EMPTY_DETAIL_SHELL_ATOM = Atom.make<ReturnType<typeof threadDetailToShell>>(null).pipe(
  Atom.withLabel("mobile-thread-selection-detail-shell:empty"),
);

function latestUserMessageAt(
  projection: ThreadStructure,
): OrchestrationV2ThreadShell["latestUserMessageAt"] {
  for (let index = projection.messages.length - 1; index >= 0; index -= 1) {
    const message = projection.messages[index];
    if (message?.role === "user") {
      return message.createdAt;
    }
  }

  return null;
}

function threadDetailToShell(projection: ThreadStructure | null) {
  if (projection === null) return null;
  const thread = projection.thread;
  const latestRun = deriveLatestThreadRun(projection);
  const runtime = deriveThreadStructureRuntime(projection);
  const pendingRequest =
    projection.runtimeRequests.find((request) => request.status === "pending") ?? null;
  const latestRunRecord = projection.runs.at(-1);
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    linkedPullRequest: thread.linkedPullRequest ?? null,
    pullRequests: thread.pullRequests,
    branchPullRequest: thread.branchPullRequest ?? null,
    activeProviderThreadId: thread.activeProviderThreadId,
    lineage: thread.lineage,
    forkedFrom: thread.forkedFrom,
    createdBy: thread.createdBy,
    creationSource: thread.creationSource,
    latestRunId: latestRun?.runId ?? null,
    activeRunId: runtime?.activeRunId ?? null,
    status: runtime?.status ?? "idle",
    pendingRuntimeRequest:
      pendingRequest === null
        ? null
        : { id: pendingRequest.id, kind: pendingRequest.kind, createdAt: pendingRequest.createdAt },
    latestVisibleMessage: null,
    latestUserMessageAt: latestUserMessageAt(projection),
    hasActionableProposedPlan: false,
    itemCount: projection.turnItems.length,
    visibleItemCount: projection.visibleTurnItems.length,
    createdAt: thread.createdAt,
    updatedAt:
      latestRunRecord?.completedAt ??
      latestRunRecord?.startedAt ??
      latestRunRecord?.requestedAt ??
      thread.createdAt,
    archivedAt: thread.archivedAt,
    settledOverride: thread.settledOverride,
    settledAt: thread.settledAt,
    unsettledAt: thread.unsettledAt,
    activeOrderKey: thread.activeOrderKey,
    autoSettleDisabledAt: thread.autoSettleDisabledAt,
    pinnedAt: thread.pinnedAt,
    pinOrderKey: thread.pinOrderKey,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedAt ?? null,
    deletedAt: thread.deletedAt,
  } satisfies Parameters<typeof presentThreadShell>[1];
}

function useResolvedThreadSelection(params: ThreadSelectionRouteParams | undefined) {
  const resolve = useMessages();
  const routeParams = params ?? {};
  const routeThreadRef = useMemo<ScopedThreadRef | null>(() => {
    const environmentId = firstRouteParam(routeParams.environmentId);
    const threadId = firstRouteParam(routeParams.threadId);
    if (!environmentId || !threadId) {
      return null;
    }

    return {
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    };
  }, [routeParams.environmentId, routeParams.threadId]);
  const [lastRouteThreadRef, setLastRouteThreadRef] = useState(routeThreadRef);
  if (routeThreadRef !== null && routeThreadRef !== lastRouteThreadRef) {
    setLastRouteThreadRef(routeThreadRef);
  }
  const selectedThreadRef = routeThreadRef ?? lastRouteThreadRef;
  const selectedThreadShell = useQuietThreadShell(selectedThreadRef);
  const selectedThreadKey =
    selectedThreadRef === null
      ? null
      : scopedThreadKey(selectedThreadRef.environmentId, selectedThreadRef.threadId);
  const queuedMessagesByThreadKey = useThreadOutboxMessages();
  const creationOutcome = useAtomValue(pendingThreadCreationOutcomesAtom);
  const pendingCreation = useMemo<PendingThreadCreation | null>(() => {
    if (selectedThreadKey === null) {
      return null;
    }
    const queued = queuedMessagesByThreadKey[selectedThreadKey]?.find(
      (message) => message.creation !== undefined,
    );
    const outcome = creationOutcome[selectedThreadKey] ?? null;
    const message = queued ?? outcome?.message ?? null;
    return message === null ? null : { message, outcome };
  }, [creationOutcome, queuedMessagesByThreadKey, selectedThreadKey]);
  // Until the creation is delivered the server has no thread to subscribe
  // to. Every detail reader must use this ref, not the route id: an earlier
  // read gets a definitive not-found, which the thread state keeps as deleted.
  const selectedThreadDetailRef =
    selectedThreadShell !== null ||
    pendingCreation === null ||
    pendingCreation.outcome?.kind === "delivered"
      ? selectedThreadRef
      : null;
  const [previousCreation, setPreviousCreation] = useState<PendingThreadCreation | null>(null);
  const needsDetail =
    selectedThreadShell === null || pendingCreation !== null || previousCreation !== null;
  const selectedThreadDetail =
    useAtomValue(
      needsDetail && selectedThreadDetailRef !== null
        ? environmentThreadDetails.threadOutlineAtom(selectedThreadDetailRef)
        : EMPTY_THREAD_OUTLINE_ATOM,
    )?.projection ?? null;
  // Run status and row counts come from the rows; held while equal so tool updates skip this screen.
  const selectedThreadDetailShell = useAtomValue(
    needsDetail && selectedThreadDetailRef !== null
      ? environmentThreadDetails.structureValueAtom(selectedThreadDetailRef, threadDetailToShell)
      : EMPTY_DETAIL_SHELL_ATOM,
  );
  const selectedThread = useMemo(
    () =>
      selectedThreadShell ??
      (selectedThreadRef !== null && selectedThreadDetailShell !== null
        ? presentThreadShell(selectedThreadRef.environmentId, selectedThreadDetailShell)
        : pendingCreation !== null
          ? pendingThreadCreationShell(pendingCreation.message, resolve)
          : null),
    [pendingCreation, resolve, selectedThreadDetailShell, selectedThreadRef, selectedThreadShell],
  );
  const selectedThreadCreation = resolvePendingThreadCreation({
    threadKey: selectedThreadKey,
    pending: pendingCreation,
    previous: previousCreation,
    detail: selectedThreadDetail,
  });
  if (previousCreation !== selectedThreadCreation) {
    setPreviousCreation(selectedThreadCreation);
  }
  const selectedProjectRef = useMemo<ScopedProjectRef | null>(
    () =>
      selectedThread === null
        ? null
        : {
            environmentId: selectedThread.environmentId,
            projectId: selectedThread.projectId,
          },
    [selectedThread],
  );
  const selectedThreadProject = useProject(selectedProjectRef);
  const selectedEnvironmentId = selectedThread?.environmentId ?? null;
  const selectedEnvironmentConnection = useSavedRemoteConnection(selectedEnvironmentId);
  const selectedEnvironmentRuntime = useRemoteEnvironmentRuntime(selectedEnvironmentId);

  return useMemo(
    () => ({
      selectedThreadRef,
      selectedThread,
      // Whether the shell rows hold the thread; `selectedThread` can also come from its detail.
      selectedThreadListed: selectedThreadShell !== null,
      selectedThreadCreation,
      selectedThreadDetailRef,
      selectedThreadProject,
      selectedEnvironmentConnection,
      selectedEnvironmentRuntime,
    }),
    [
      selectedEnvironmentConnection,
      selectedEnvironmentRuntime,
      selectedThread,
      selectedThreadCreation,
      selectedThreadDetailRef,
      selectedThreadProject,
      selectedThreadRef,
      selectedThreadShell,
    ],
  );
}

type ThreadSelectionState = ReturnType<typeof useResolvedThreadSelection>;

export function useThreadSelection(): ThreadSelectionState {
  const route = useRoute<RouteProp<Record<string, ThreadSelectionRouteParams | undefined>>>();
  const shown = use(ThreadSelectionParamsContext);
  return useResolvedThreadSelection(shown ?? route.params);
}
