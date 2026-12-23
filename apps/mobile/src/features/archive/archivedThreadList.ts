import { foldSearchText } from "@d4research/shared/path";
import type { ArchivedSnapshotEntry } from "@d4research/client-runtime/state/threads";
import {
  scopeProject,
  scopeThreadShell,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@d4research/client-runtime/state/shell";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import {
  foldSearchQuery,
  projectSearchPathTerm,
  rankSearchItems,
  scoreThreadSearch,
} from "@d4research/shared/paletteSearch";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { scopedProjectKey } from "../../lib/scopedEntities";
import { threadOpens } from "../../state/threadOpens";

export type ArchivedThreadSortOrder = "newest" | "oldest";

export interface ArchivedThreadGroup {
  readonly key: string;
  readonly project: EnvironmentProject;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}

function archiveTimestamp(thread: EnvironmentThreadShell): number {
  const timestamp = Date.parse(thread.archivedAt ?? thread.updatedAt);
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function matchesQuery(value: string | null, query: string): boolean {
  return value !== null && foldSearchText(value).includes(query);
}

export function buildArchivedThreadGroups(input: {
  readonly snapshots: ReadonlyArray<ArchivedSnapshotEntry>;
  readonly environmentLabels: Readonly<Record<string, string>>;
  readonly environmentId: EnvironmentId | null;
  readonly searchQuery: string;
  readonly sortOrder: ArchivedThreadSortOrder;
}): ReadonlyArray<ArchivedThreadGroup> {
  const query = foldSearchText(input.searchQuery.trim());
  const foldedQuery = foldSearchQuery(input.searchQuery);
  const groups: ArchivedThreadGroup[] = [];

  for (const entry of input.snapshots) {
    if (input.environmentId !== null && input.environmentId !== entry.environmentId) {
      continue;
    }

    const environmentLabel = input.environmentLabels[entry.environmentId] ?? null;
    const threadsByProjectId = new Map<string, EnvironmentThreadShell[]>();
    for (const thread of entry.snapshot.threads) {
      if (thread.archivedAt === null) {
        continue;
      }
      const threads = threadsByProjectId.get(thread.projectId) ?? [];
      threads.push(scopeThreadShell(entry.environmentId, thread));
      threadsByProjectId.set(thread.projectId, threads);
    }

    for (const rawProject of entry.snapshot.projects) {
      const project = scopeProject(entry.environmentId, rawProject);
      const projectThreads = threadsByProjectId.get(project.id) ?? [];
      const groupMatches =
        query.length === 0 ||
        matchesQuery(project.title, query) ||
        matchesQuery(projectSearchPathTerm(project.workspaceRoot), query) ||
        matchesQuery(environmentLabel, query);
      // Threads match as in every other thread search; the list keeps its own order.
      const matchingThreads = groupMatches
        ? projectThreads
        : rankSearchItems(projectThreads, (thread, options) =>
            scoreThreadSearch(foldedQuery, threadOpens.subject(thread, null), 0, {
              ...options,
              picks: false,
            }),
          ).map(({ item }) => item);

      if (matchingThreads.length === 0) {
        continue;
      }

      const timestampOrder = input.sortOrder === "newest" ? Order.flip(Order.Number) : Order.Number;
      groups.push({
        key: scopedProjectKey(project.environmentId, project.id),
        project,
        threads: Arr.sort(
          matchingThreads,
          Order.mapInput(
            Order.Struct({ timestamp: timestampOrder, title: Order.String, id: Order.String }),
            (thread: EnvironmentThreadShell) => ({
              timestamp: archiveTimestamp(thread),
              title: thread.title,
              id: thread.id,
            }),
          ),
        ),
      });
    }
  }

  const timestampOrder = input.sortOrder === "newest" ? Order.flip(Order.Number) : Order.Number;
  return Arr.sort(
    groups,
    Order.mapInput(
      Order.Struct({ timestamp: timestampOrder, title: Order.String, key: Order.String }),
      (group: ArchivedThreadGroup) => ({
        timestamp: group.threads[0] ? archiveTimestamp(group.threads[0]) : 0,
        title: group.project.title,
        key: group.key,
      }),
    ),
  );
}

/** An offline environment is an expected state, so it is named rather than loaded and failed. */
export function splitArchiveEnvironments(
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>,
  connectedIds: ReadonlySet<EnvironmentId>,
): {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly offlineLabels: ReadonlyArray<string>;
} {
  return {
    environmentIds: environments
      .map((environment) => environment.environmentId)
      .filter((environmentId) => connectedIds.has(environmentId)),
    offlineLabels: environments
      .filter((environment) => !connectedIds.has(environment.environmentId))
      .map((environment) => environment.label),
  };
}
