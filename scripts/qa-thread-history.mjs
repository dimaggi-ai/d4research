import * as NodeAssert from "node:assert/strict";
import {
  v2MessageRow,
  v2Projection,
  v2ThreadId,
} from "../packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import { mergeOlderHistoryIntoProjection } from "../packages/client-runtime/src/state/threadHistoryMerge.ts";
import {
  boundedSnapshotProjection,
  omitLocalVisibleTurnItems,
} from "../packages/shared/src/orchestrationV2BoundedSnapshot.ts";
import { dedupeSnapshotBodies } from "../packages/shared/src/orchestrationV2DedupedBodies.ts";

function explore(seed) {
  // Each case owns its random sequence so the reproduction command needs just one seed.
  let state = seed;
  const pick = (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
  const localCount = 1 + pick(200);
  const inheritedCount = pick(localCount + 1);
  // Exercise both identical item IDs and distinct ID pairs with identical colon-joined keys.
  const collide = seed % 2 === 0;
  const parent = collide ? `${v2ThreadId}:item` : "other:thread";
  const rows = Array.from({ length: localCount + inheritedCount }, (_, position) => {
    const inherited = position < inheritedCount;
    const index = inherited ? position : position - inheritedCount;
    const row = v2MessageRow(inherited && collide ? String(index) : `item:${index}`, index + 1);
    if (!inherited) return { ...row, position };
    return {
      ...row,
      position,
      visibility: "inherited",
      sourceThreadId: parent,
      item: { ...row.item, threadId: parent, text: `parent ${index}` },
    };
  });
  const cut = pick(rows.length);
  const visibleTurnItems = rows.slice(cut).map((row, position) => ({
    ...row,
    position,
    item: pick(3) === 0 ? { ...row.item, text: row.item.text + " edited" } : row.item,
  }));
  const turnItems = visibleTurnItems
    .filter((row) => row.visibility === "local")
    .map((row) => row.item);
  const messages = turnItems
    .filter(() => pick(2))
    .map((item) => ({
      id: item.messageId,
      text: item.text,
    }));
  const snapshot = { ...v2Projection, messages, visibleTurnItems, turnItems };
  const compact = omitLocalVisibleTurnItems(dedupeSnapshotBodies(snapshot));
  NodeAssert.ok(compact);
  const restored = boundedSnapshotProjection({
    projection: compact,
    turnItemsOmitLocalVisible: true,
  });
  NodeAssert.deepEqual(restored, snapshot);
  NodeAssert.ok(omitLocalVisibleTurnItems(restored));

  const overlap = pick(visibleTurnItems.length + 1);
  const page = rows.slice(0, cut + overlap).flatMap((row) => (pick(4) ? [row] : [row, row]));
  const merged = mergeOlderHistoryIntoProjection(restored, page);
  NodeAssert.equal(merged.visibleTurnItems.length, rows.length);
  for (const [index, row] of merged.visibleTurnItems.entries()) {
    const expected = index < cut ? rows[index] : visibleTurnItems[index - cut];
    NodeAssert.equal(row.position, index);
    NodeAssert.equal(row.sourceThreadId, expected.sourceThreadId);
    NodeAssert.equal(row.sourceItemId, expected.sourceItemId);
    NodeAssert.equal(row.item.text, expected.item.text);
  }
  NodeAssert.equal(merged.turnItems.length, localCount);
  NodeAssert.equal(new Set(merged.turnItems.map((item) => item.id)).size, localCount);
  NodeAssert.ok(mergeOlderHistoryIntoProjection(merged, page) === merged, "Replay changed history");
}

const first = Number(process.argv[2] ?? 0);
const count = Number(process.argv[3] ?? 1000);
NodeAssert.ok(Number.isInteger(first) && first >= 0 && first < 2 ** 32, "Invalid start seed");
NodeAssert.ok(
  Number.isInteger(count) && count >= 1 && count <= 100000 && first + count <= 2 ** 32,
  "Invalid case count",
);
for (let i = 0; i < count; i++) {
  const seed = first + i;
  try {
    explore(seed);
  } catch (error) {
    console.error(`Reproduce with node scripts/qa-thread-history.mjs ${seed} 1`);
    throw error;
  }
  if ((i + 1) % 1000 === 0 || i + 1 === count)
    console.log(`Passed ${i + 1}/${count} through seed ${seed}`);
}
