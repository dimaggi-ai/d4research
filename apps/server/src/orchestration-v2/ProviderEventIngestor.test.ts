import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  type OrchestrationV2PlanArtifact,
} from "@d4research/contracts";
import * as IdAllocator from "@d4research/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      },
    ],
  });
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("carries plan-step durations through consecutive and restarted ingestion", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-07T00:00:00.000Z"));
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const providerSessionId = ProviderSessionId.make("provider-session:ingest-plan");
      const planId = PlanId.make("plan:provider-event-duration");
      const nodeId = NodeId.make("node:provider-event-duration");
      type TodoListPlan = Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }>;
      const plan = (steps: TodoListPlan["steps"]): TodoListPlan => ({
        id: planId,
        threadId,
        runId: null,
        nodeId,
        kind: "todo_list",
        status: "active",
        steps,
      });
      const ingest = (
        service: ProviderEventIngestor.ProviderEventIngestorV2["Service"],
        steps: TodoListPlan["steps"],
      ) =>
        service.ingestNormalized({
          providerSessionId,
          providerInstanceId: instanceId,
          threadId,
          event: {
            type: "plan.updated",
            driver: ProviderDriverKind.make("acp"),
            plan: plan(steps),
          },
        });

      yield* createThread;
      yield* ingest(ingestor, [
        { id: "duplicate-a", text: "Verify", status: "running" },
        { id: "duplicate-b", text: "Verify", status: "pending" },
        { id: "fallback", text: "Report", status: "pending" },
      ]);
      yield* TestClock.adjust("3 seconds");
      yield* ingest(ingestor, [
        { id: "duplicate-a", text: "Verify", status: "completed" },
        { id: "duplicate-b", text: "Verify", status: "pending" },
        { id: "fallback", text: "Report", status: "pending" },
      ]);

      const restartedIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2.pipe(
        Effect.provide(
          Layer.fresh(ProviderEventIngestor.layer).pipe(
            Layer.provide(
              Layer.succeed(ProjectionStore.ProjectionStoreV2, {
                ...projectionStore,
                getThreadProjection: () => Effect.die("Plan timing must not load thread history"),
              }),
            ),
          ),
        ),
      );
      yield* TestClock.adjust("4 seconds");
      yield* ingest(restartedIngestor, [
        { id: "duplicate-a", text: "Verify", status: "completed" },
        { id: "duplicate-b", text: "Verify", status: "completed" },
        { id: "fallback", text: "Report", status: "pending" },
      ]);
      yield* TestClock.adjust("5 seconds");
      yield* ingest(restartedIngestor, [
        { id: "duplicate-a", text: "Verify", status: "completed" },
        { id: "duplicate-b", text: "Verify", status: "completed" },
        { id: "fallback", text: "Report", status: "completed" },
      ]);

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const persisted = projection.plans.find(
        (candidate): candidate is TodoListPlan =>
          candidate.kind === "todo_list" && candidate.id === planId,
      );
      assert.deepEqual(
        persisted?.steps.map(({ id, text, status, durationMs }) => ({
          id,
          text,
          status,
          durationMs,
        })),
        [
          { id: "duplicate-a", text: "Verify", status: "completed", durationMs: 3_000 },
          { id: "duplicate-b", text: "Verify", status: "completed", durationMs: 4_000 },
          { id: "fallback", text: "Report", status: "completed", durationMs: 5_000 },
        ],
      );

      yield* ingest(restartedIngestor, [
        { id: "duplicate-a", text: "Inserted task", status: "running" },
        { id: "duplicate-b", text: "Verify", status: "completed" },
        { id: "fallback", text: "Different completed task", status: "completed" },
      ]);
      yield* TestClock.adjust("2 seconds");
      yield* ingest(restartedIngestor, [
        { id: "duplicate-a", text: "Inserted task", status: "completed" },
        { id: "duplicate-b", text: "Verify", status: "completed" },
        { id: "fallback", text: "Different completed task", status: "completed" },
      ]);
      const updated = yield* projectionStore.getThreadProjection(threadId);
      const changedPlan = updated.plans.find(
        (candidate): candidate is TodoListPlan =>
          candidate.kind === "todo_list" && candidate.id === planId,
      );
      assert.deepEqual(
        changedPlan?.steps.map((step) => step.durationMs),
        [2_000, 4_000, undefined],
      );
    }).pipe(Effect.provide(layer)),
  );
});
