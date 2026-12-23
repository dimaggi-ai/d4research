// Save stdout before merging, then pass that JSON file to the same command on the candidate.
// Timings flag repeatable changes on the same host. Correctness and counts always gate CI.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as HostProcess from "@d4research/shared/HostProcess";
import * as Option from "effect/Option";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { applyOrchestrationV2ProjectionEvent } from "../packages/client-runtime/src/state/orchestrationV2Projection.ts";
import {
  v2MessageRow,
  v2Now,
  v2Projection,
  v2ShellSnapshot,
  v2ThreadId,
  v2ThreadShell,
} from "../packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import { createEnvironmentThreadDetailAtoms } from "../packages/client-runtime/src/state/threadDetail.ts";
import { createEnvironmentThreadShellAtoms } from "../packages/client-runtime/src/state/threadShell.ts";
import { mergeOlderHistoryIntoProjection } from "../packages/client-runtime/src/state/threadHistoryMerge.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "../packages/client-runtime/src/state/threadState.ts";
import { boundedSnapshotProjection } from "../packages/shared/src/orchestrationV2BoundedSnapshot.ts";

const environmentId = "local";
const ref = { environmentId, threadId: v2ThreadId };
const rows = Array.from({ length: 2500 }, (_, position) => ({
  ...v2MessageRow("row-" + position, position),
  position,
}));
const thread = {
  ...v2Projection,
  visibleTurnItems: rows.slice(100),
  turnItems: rows.slice(100).map((row) => row.item),
};
const page = rows.slice(0, 100);
function history() {
  const result = mergeOlderHistoryIntoProjection(thread, page);
  NodeAssert.equal(result.visibleTurnItems.length, rows.length);
  NodeAssert.equal(result.visibleTurnItems.at(-1).item, rows.at(-1).item);
}

// The wire sends local rows once. One in five messages also references a separate text body.
const compact = {
  turnItemsOmitLocalVisible: true,
  projection: {
    ...v2Projection,
    visibleTurnItems: rows.map((row, index) =>
      index % 5 === 0 ? { ...row, item: { ...row.item, text: "", textOmitted: true } } : row,
    ),
    messages: rows
      .filter((_, index) => index % 5 === 0)
      .map(({ item }) => ({
        id: item.messageId,
        text: item.text,
        role: "user",
        threadId: v2ThreadId,
        createdBy: "user",
        creationSource: "web",
        runId: null,
        nodeId: null,
        attachments: [],
        streaming: false,
        createdAt: v2Now,
        updatedAt: v2Now,
      })),
  },
};
function opening() {
  const result = boundedSnapshotProjection(compact);
  NodeAssert.equal(result.turnItems.length, rows.length);
  NodeAssert.equal(result.turnItems[0], result.visibleTurnItems[0].item);
  NodeAssert.equal(result.turnItems[0].text, rows[0].item.text);
}

const frames = [];
const initialProjection = {
  ...v2Projection,
  visibleTurnItems: rows.slice(0, 500),
  turnItems: rows.slice(0, 500).map((row) => row.item),
};
const tailIndex = initialProjection.turnItems.length - 1;
const { inputIntent: _intent, ...tail } = initialProjection.turnItems[tailIndex];
let projection = initialProjection;
for (let step = 0; step <= 101; step++) {
  const streaming = step !== 101;
  const text = "reply" + " word".repeat(Math.min(step, 100));
  const item = {
    ...tail,
    type: "assistant_message",
    createdBy: "agent",
    creationSource: "provider",
    streaming,
    text,
    status: streaming ? "running" : "completed",
    completedAt: streaming ? null : v2Now,
  };
  const message = {
    id: item.messageId,
    threadId: v2ThreadId,
    runId: null,
    nodeId: null,
    role: "assistant",
    streaming,
    text,
    createdAt: v2Now,
    updatedAt: v2Now,
    attachments: [],
    createdBy: "agent",
    creationSource: "provider",
  };
  if (step === 0) {
    projection = {
      ...initialProjection,
      messages: [message],
      turnItems: initialProjection.turnItems.with(tailIndex, item),
      visibleTurnItems: initialProjection.visibleTurnItems.with(tailIndex, {
        ...initialProjection.visibleTurnItems[tailIndex],
        item,
      }),
    };
  } else {
    const event = { threadId: v2ThreadId, occurredAt: v2Now };
    projection = applyOrchestrationV2ProjectionEvent(projection, {
      ...event,
      id: "message-" + step,
      type: "message.updated",
      payload: message,
    });
    projection = applyOrchestrationV2ProjectionEvent(projection, {
      ...event,
      id: "item-" + step,
      type: "turn-item.updated",
      payload: item,
    });
  }
  NodeAssert.equal(projection.messages[0].text, text);
  NodeAssert.equal(projection.visibleTurnItems[tailIndex].item.text, text);
  frames.push(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(projection),
      sequence: step,
    }),
  );
}

function streaming() {
  const registry = AtomRegistry.make();
  const state = Atom.make(frames[0]);
  const details = createEnvironmentThreadDetailAtoms(() => state);
  const timeline = details.timelineVisibleTurnItemsAtom(ref);
  const structure = details.quietThreadAtom(ref);
  const text = details.assistantMessageTextAtom(ref, tail.id);
  for (const atom of [timeline, structure, text]) registry.mount(atom);
  const initial = registry.get(timeline);
  const quiet = registry.get(structure);
  for (const frame of frames.slice(1)) {
    registry.set(state, frame);
    NodeAssert.equal(registry.get(text), frame.value.data.value.messages[0].text);
    if (frame !== frames.at(-1)) {
      NodeAssert.ok(registry.get(timeline) === initial, "A text change invalidated the timeline");
      NodeAssert.ok(
        registry.get(structure) === quiet,
        "A text change invalidated thread structure",
      );
    }
  }
  const final = registry.get(timeline).at(-1).item;
  NodeAssert.equal(final.streaming, false);
  NodeAssert.equal(final.text, registry.get(text));
  NodeAssert.ok(registry.get(structure) !== quiet);
  registry.dispose();
}

const threads = Array.from({ length: 1000 }, (_, i) => ({ ...v2ThreadShell, id: "thread-" + i }));
const snapshots = Array.from({ length: 21 }, (_, i) => ({
  ...v2ShellSnapshot,
  snapshotSequence: i,
  threads: threads.with(threads.length - 1, {
    ...threads.at(-1),
    status: "running",
    latestRunId: "run",
    activeRunId: "run",
    itemCount: i + 1,
    visibleItemCount: i + 1,
  }),
}));
function sidebar() {
  const registry = AtomRegistry.make();
  const snapshot = Atom.make(snapshots[0]);
  const { quietThreadShellsAtom: list } = createEnvironmentThreadShellAtoms({
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map([[environmentId, { enabled: true }]]),
    }),
    connectionPhaseAtom: Atom.family(() => Atom.make("connected")),
    snapshotAtom: () => snapshot,
    shellStateAtom: Atom.family(() => Atom.make({ status: "live", removedAt: new Map() })),
    threadFamilyAtom: Atom.family(() => Atom.make(AsyncResult.initial())),
    hiddenThreadTagsAtom: Atom.family(() => Atom.make(null)),
    threadGroupsEnabledAtom: Atom.family(() => Atom.make(true)),
  });
  registry.mount(list);
  const initial = registry.get(list);
  NodeAssert.equal(initial.length, threads.length);
  for (const next of snapshots.slice(1)) {
    registry.set(snapshot, next);
    NodeAssert.ok(registry.get(list) === initial, "A streaming tick invalidated the sidebar");
  }
  registry.dispose();
}

const host = {
  version: 1,
  node: process.version,
  cpu: NodeOS.cpus()[0]?.model,
  arch: HostProcess.Architecture.defaultValue(),
  platform: HostProcess.Platform.defaultValue(),
};
const baseline = process.argv[2] ? JSON.parse(NodeFS.readFileSync(process.argv[2], "utf8")) : null;
if (process.argv[2]) {
  NodeAssert.deepEqual(baseline?.host, host, "Collect a fresh baseline on the same host");
}
const mediansMs = {};
for (const [name, run] of Object.entries({ streaming, history, sidebar, opening })) {
  for (let i = 0; i < 5; i++) run();
  const batches = Array.from(
    { length: 3 },
    () =>
      Array.from({ length: 11 }, () => {
        const start = performance.now();
        run();
        return performance.now() - start;
      }).sort((a, b) => a - b)[5],
  );
  mediansMs[name] = batches;
  if (baseline) {
    const before = baseline.mediansMs[name];
    NodeAssert.ok(
      Array.isArray(before) &&
        before.length === 3 &&
        before.every((n) => Number.isFinite(n) && n > 0),
      "Missing or invalid baseline for " + name,
    );
    const reference = before.toSorted((a, b) => a - b)[1];
    if (batches.every((n) => n > reference * 1.1))
      console.error("Investigate " + name + ": all three medians exceeded baseline by over 10%");
  }
}
console.log(JSON.stringify({ host, mediansMs }, null, 2));
