import { orderPinnedEnvironmentsFirst } from "@d4research/client-runtime/state/presentation";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useMemo, useState } from "react";
import { useEnvironments } from "../../state/environments";
import { useArchivedThreadListActions } from "../home/useThreadListActions";
import {
  ArchivedThreadsScreen,
  type ArchivedThreadsHeaderEnvironment,
} from "./ArchivedThreadsScreen";
import {
  buildArchivedThreadGroups,
  type ArchivedThreadSortOrder,
  splitArchiveEnvironments,
} from "./archivedThreadList";
import {
  refreshArchivedThreadsForEnvironment,
  useArchivedThreadSnapshots,
} from "./useArchivedThreadSnapshots";

export function ArchivedThreadsRouteScreen() {
  const { environments: allEnvironments } = useEnvironments();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [sortOrder, setSortOrder] = useState<ArchivedThreadSortOrder>("newest");
  const enabledEnvironments = useMemo<ReadonlyArray<ArchivedThreadsHeaderEnvironment>>(
    () =>
      orderPinnedEnvironmentsFirst(
        Arr.sort(
          allEnvironments
            .filter((environment) => environment.entry.enabled)
            .map((environment) => ({
              environmentId: environment.environmentId,
              label: environment.label,
              isPinned: environment.pinned,
            })),
          Order.mapInput(Order.String, (environment: ArchivedThreadsHeaderEnvironment) =>
            environment.label.toLocaleLowerCase(),
          ),
        ),
        (environment) => environment.isPinned,
      ),
    [allEnvironments],
  );
  const connectedIds = useMemo(
    () =>
      new Set(
        allEnvironments
          .filter((environment) => environment.connection.phase === "connected")
          .map((environment) => environment.environmentId),
      ),
    [allEnvironments],
  );
  const { environmentIds, offlineLabels } = useMemo(
    () => splitArchiveEnvironments(enabledEnvironments, connectedIds),
    [connectedIds, enabledEnvironments],
  );
  const environments = useMemo(
    () => enabledEnvironments.filter((environment) => connectedIds.has(environment.environmentId)),
    [connectedIds, enabledEnvironments],
  );
  const activeSelectedEnvironmentId = environments.some(
    (environment) => environment.environmentId === selectedEnvironmentId,
  )
    ? selectedEnvironmentId
    : null;
  const environmentLabels = useMemo(
    () =>
      Object.fromEntries(
        environments.map((environment) => [environment.environmentId, environment.label]),
      ),
    [environments],
  );
  const { error, isLoading, refresh, snapshots } = useArchivedThreadSnapshots(environmentIds);
  const groups = useMemo(
    () =>
      buildArchivedThreadGroups({
        snapshots,
        environmentLabels,
        environmentId: activeSelectedEnvironmentId,
        searchQuery,
        sortOrder,
      }),
    [activeSelectedEnvironmentId, environmentLabels, searchQuery, snapshots, sortOrder],
  );
  const refreshChangedEnvironment = useCallback(
    (thread: { readonly environmentId: EnvironmentId }) => {
      refreshArchivedThreadsForEnvironment(thread.environmentId);
    },
    [],
  );
  const { unarchiveThread, confirmDeleteThread } =
    useArchivedThreadListActions(refreshChangedEnvironment);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  return (
    <ArchivedThreadsScreen
      offlineLabels={offlineLabels}
      environments={environments}
      error={error}
      groups={groups}
      isLoading={isLoading}
      onDeleteThread={confirmDeleteThread}
      onEnvironmentChange={setSelectedEnvironmentId}
      onRefresh={refresh}
      onSearchQueryChange={setSearchQuery}
      onSortOrderChange={setSortOrder}
      onUnarchiveThread={unarchiveThread}
      searchQuery={searchQuery}
      selectedEnvironmentId={activeSelectedEnvironmentId}
      sortOrder={sortOrder}
    />
  );
}
