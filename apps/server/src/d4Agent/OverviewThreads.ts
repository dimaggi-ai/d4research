import { IsoDateTime, ThreadId } from "@d4research/contracts/baseSchemas";
import * as NodeSqliteClient from "@d4research/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

// Terminal runs the Overview reports: completed work, and runs cut short that still need a resume.
const CompletedRun = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.String,
  ordinal: Schema.Number,
  status: Schema.Literals(["completed", "cancelled", "interrupted"]),
  completedAt: IsoDateTime,
});
export type TerminalRun = typeof CompletedRun.Type;
const decodeCompletedRuns = Schema.decodeUnknownEffect(Schema.Array(CompletedRun));
// The latest run of a thread when it ended, whatever its duration, and nothing followed it.
const IdleRun = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.String,
  status: Schema.Literals(["completed", "cancelled", "interrupted", "failed"]),
  completedAt: IsoDateTime,
});
export type IdleRun = typeof IdleRun.Type;
const decodeIdleRuns = Schema.decodeUnknownEffect(Schema.Array(IdleRun));

const REPORTED_MS = 7 * 86_400_000;

export class OverviewThreadsError extends Schema.TaggedError<OverviewThreadsError>()(
  "OverviewThreadsError",
  { cause: Schema.Defect() },
) {}

export class OverviewThreads extends Context.Service<
  OverviewThreads,
  {
    readonly readCompleted: () => Effect.Effect<
      ReadonlyArray<typeof CompletedRun.Type>,
      OverviewThreadsError
    >;
    /** Active threads' latest runs that ended between seven days and `idleMs` ago, scheduled-task runs excluded. */
    readonly readIdle: (
      idleMs: number,
    ) => Effect.Effect<ReadonlyArray<IdleRun>, OverviewThreadsError>;
  }
>()("d4research/d4Agent/OverviewThreads") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A run raises its thread's `updated_at` when it ends, so the covering index on active threads
  // finds the week's threads without reading every run ever made.
  const latestRunsSince = (since: number) => sql`
    FROM orchestration_v2_projection_threads AS thread
    CROSS JOIN orchestration_v2_projection_runs AS run
      ON run.thread_id = thread.thread_id
      AND run.ordinal = (SELECT MAX(latest.ordinal) FROM orchestration_v2_projection_runs AS latest
        WHERE latest.thread_id = thread.thread_id)
    WHERE thread.deleted_at IS NULL
      AND thread.archived_at IS NULL
      AND thread.updated_at >= ${DateTime.formatIso(DateTime.makeUnsafe(since))}
      AND unixepoch(run.completed_at, 'subsec') >= ${since / 1000}
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_messages AS message
        WHERE message.run_id = run.run_id
          AND json_extract(message.payload_json, '$.scheduledTaskId') IS NOT NULL)
  `;
  const readCompleted = Effect.fn("OverviewThreads.readCompleted")(
    function* () {
      const now = yield* Clock.currentTimeMillis;
      const rows = yield* sql`
        SELECT run.thread_id AS threadId, run.run_id AS runId, run.ordinal, run.status,
          run.completed_at AS completedAt
        ${latestRunsSince(now - REPORTED_MS)}
          AND run.status IN ('completed', 'cancelled', 'interrupted')
          AND unixepoch(run.completed_at, 'subsec') <= ${now / 1000}
          AND json_extract(run.payload_json, '$.startedAt') IS NOT NULL
          AND (run.status <> 'completed' OR ROUND((julianday(run.completed_at)
            - julianday(json_extract(run.payload_json, '$.startedAt'))) * 86400000) >= 300000)
        ORDER BY unixepoch(run.completed_at, 'subsec') DESC, run.run_id ASC
      `.pipe(NodeSqliteClient.readOnly);
      return yield* decodeCompletedRuns(rows);
    },
    Effect.mapError((cause) => new OverviewThreadsError({ cause })),
  );
  const readIdle = Effect.fn("OverviewThreads.readIdle")(
    function* (idleMs: number) {
      const now = yield* Clock.currentTimeMillis;
      const rows = yield* sql`
        SELECT run.thread_id AS threadId, run.run_id AS runId, run.status,
          run.completed_at AS completedAt
        ${latestRunsSince(now - REPORTED_MS)}
          AND run.status IN ('completed', 'cancelled', 'interrupted', 'failed')
          AND unixepoch(run.completed_at, 'subsec') <= ${(now - idleMs) / 1000}
        ORDER BY unixepoch(run.completed_at, 'subsec') DESC, run.run_id ASC
      `.pipe(NodeSqliteClient.readOnly);
      return yield* decodeIdleRuns(rows);
    },
    Effect.mapError((cause) => new OverviewThreadsError({ cause })),
  );
  return OverviewThreads.of({ readCompleted, readIdle });
});

export const layer = Layer.effect(OverviewThreads, make);
