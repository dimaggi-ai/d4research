import * as NodeSqliteClient from "@d4research/shared/nodeSqliteClient";
import { CommandId, MessageId, type ProviderSessionId } from "@d4research/contracts/baseSchemas";
import {
  IDLE_COMPACTION_TEXT,
  type OrchestrationV2AppThread,
} from "@d4research/contracts/orchestrationV2";
import type * as ProviderAdapter from "@d4research/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as IdleCompaction from "./IdleCompaction.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** Whether background work ended but its wake turn has not started; only the live session knows. */
export const owesBackgroundWake = Effect.fn("IdleCompactionWorker.owesBackgroundWake")(function* <
  E,
>(
  records: Pick<ProjectionStore.ProjectionRecords<"providerThreads">, "providerThreads"> & {
    readonly thread: Pick<OrchestrationV2AppThread, "activeProviderThreadId">;
  },
  liveSession: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<
    Option.Option<Pick<ProviderAdapter.ProviderAdapterSessionRuntime, "owesBackgroundWake">>,
    E
  >,
) {
  const providerThread = records.providerThreads.find(
    ({ id }) => id === records.thread.activeProviderThreadId,
  );
  if (providerThread?.providerSessionId == null) return false;
  const session = yield* liveSession(providerThread.providerSessionId);
  if (Option.isNone(session) || session.value.owesBackgroundWake === undefined) return false;
  return yield* session.value.owesBackgroundWake(providerThread);
});

export const workerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const policy = yield* IdleCompaction.IdleCompaction;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register(
      "idle-compaction",
      Effect.gen(function* () {
        for (const candidate of yield* policy.due().pipe(NodeSqliteClient.readOnly)) {
          // Receipts deduplicate concurrent sweeps/restarts. The compact turn then
          // becomes the latest run, so it cannot trigger another compact by itself.
          // An owed wake is about to start its own run; a /compact now would get ahead of it.
          const owesWake = yield* projections
            .getThreadRecords(candidate.threadId, ["providerThreads"])
            .pipe(
              Effect.flatMap((records) =>
                owesBackgroundWake(records, (id) => sessions.get(id, { touchActivity: false })),
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("Idle compaction could not check for an owed wake", {
                  threadId: candidate.threadId,
                  cause,
                }).pipe(Effect.as(true)),
              ),
            );
          if (owesWake) continue;
          const identity = `idle-compact:${candidate.threadId}:${candidate.runId}`;
          yield* threads
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(identity),
              messageId: MessageId.make(identity),
              threadId: candidate.threadId,
              idleCompactionOfRunId: candidate.runId,
              idleCompaction: "idleTimeout",
              text: IDLE_COMPACTION_TEXT,
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "system",
              creationSource: "server",
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Idle compaction dispatch failed", {
                  threadId: candidate.threadId,
                  cause,
                }),
              ),
            );
        }
      }),
    );
  }),
);
