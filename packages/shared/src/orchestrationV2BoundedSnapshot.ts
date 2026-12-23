import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
} from "@d4research/contracts/orchestrationV2";

import { restoreSnapshotBodies } from "./orchestrationV2DedupedBodies.ts";

function isLocalTimelineRow(
  projection: Pick<OrchestrationV2ThreadProjection, "thread">,
  row: OrchestrationV2ProjectedTurnItem,
): boolean {
  return row.visibility === "local" || row.sourceThreadId === projection.thread.id;
}

export function omitLocalVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection | null {
  let omitted = 0;
  for (const row of projection.visibleTurnItems) {
    if (!isLocalTimelineRow(projection, row)) continue;
    // Require object identity so row restoration reproduces the exact entry.
    if (projection.turnItems[omitted] !== row.item) return null;
    omitted += 1;
  }
  if (omitted === 0) return null;
  return { ...projection, turnItems: projection.turnItems.slice(omitted) };
}

/** Restore marked snapshots before reducers or caches see them. */
export function restoreLocalVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  const turnItems: OrchestrationV2ProjectedTurnItem["item"][] = [];
  for (const row of projection.visibleTurnItems) {
    if (isLocalTimelineRow(projection, row)) turnItems.push(row.item);
  }
  if (turnItems.length === 0) return projection;
  for (const item of projection.turnItems) turnItems.push(item);
  return { ...projection, turnItems };
}

/** Undoes both opt-in compactions; bodies carry their own markers, so they need no flag. */
export function boundedSnapshotProjection(snapshot: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly turnItemsOmitLocalVisible?: true | undefined;
}): OrchestrationV2ThreadProjection {
  // Restore bodies before duplicating the local references so the second list needs no scan.
  const restored = restoreSnapshotBodies(snapshot.projection);
  return snapshot.turnItemsOmitLocalVisible === true
    ? restoreLocalVisibleTurnItems(restored)
    : restored;
}
