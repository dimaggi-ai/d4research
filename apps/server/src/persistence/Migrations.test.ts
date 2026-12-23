import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@d4research/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@d4research/contracts/server";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@d4research/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import { BUILD_MIGRATION_HEAD, migrationManifest, runMigrations } from "./Migrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 62);
const newerMigrationId = BUILD_MIGRATION_HEAD + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("migrates a fresh database through the whole manifest", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 61 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (62, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(runMigrations({ toMigrationInclusive: 61 }))),
      );
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "Migration slot 62 is recorded as FutureMainMigration, but this build expects OrchestrationV2",
      );
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 61, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 61 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps.map((step) => step && { current: step.current, total: step.total }),
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.isTrue(steps.some((step) => step?.long));
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 61 });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 61])("rejects a reused d4 migration slot at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 61 });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      const before = yield* history;
      const exit = yield* Effect.exit(runMigrations());
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), `Migration slot ${id} is recorded as SiteLocalMigration`);
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rejects conflicting migration names even beyond the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 62 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (63, 'SiteLocalMigration')
      `;
      const before = yield* history;

      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(runMigrations({ toMigrationInclusive: 62 }))),
      );
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 63 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "Migration slot 63 is recorded as SiteLocalMigration, but this build expects RemoveRedundantProjectionIndexes",
      );
      assert.notInclude(String(exit), "64_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades the preserved d4 ledger through the appended upstream migrations", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 65 });
      assert.deepStrictEqual(yield* runMigrations(), [
        [66, "McpAppModelContext"],
        [67, "ThreadSnapshotWindowIndexes"],
        [68, "PullRequestReviewGuides"],
        [69, "ThreadFailureLookupIndex"],
        [70, "DropUnusedV1Projections"],
        [71, "AgentMonitorNotificationClaims"],
        [72, "AgentMonitorDelivery"],
        [73, "AgentMonitorEpisodes"],
        [74, "RouteTelemetry"],
        [75, "ScheduledTaskRunCorrelation"],
        [76, "ProjectionProjectWorkspaceRoots"],
        [77, "ProjectMemories"],
        [78, "UsageLimitHistory"],
        [79, "CanonicalizeThreadPullRequestLinks"],
        [80, "CodexUsageNativeTurnIndex"],
        [81, "RepairClientSettlementTimestamps"],
        [82, "WebhookDedupe"],
        [83, "ShellStopRequestIndex"],
        [84, "ThreadMessageSearch"],
        [85, "PeerLinks"],
        [86, "PeerLinkFence"],
        [87, "WaitingLinkRequestIndex"],
        [88, "ActiveTurnItemIndexes"],
        [89, "ExcludeAttachmentPlaceholdersFromSearch"],
        [90, "SubagentDeliveryState"],
        [91, "ProjectionProjectsPinArchive"],
        [92, "RepairBooleanSettledOverride"],
        [93, "DropOrchestrationEventCorrelationIndex"],
        [94, "DelegatedRecoveryIndexes"],
        [95, "ScheduledTaskThreadMode"],
        [96, "ProjectionMessageSearchText"],
        [97, "TurnItemConversationIndex"],
        [98, "CommandReadIndexes"],
        [99, "LastExecutedRunIndex"],
        [100, "TurnItemCounts"],
        [101, "QueuedTurnInputIndex"],
        [102, "ProjectionProjectsCustomTitle"],
        [103, "TurnItemTypeStatusIndex"],
        [104, "ShellThreadReadIndexes"],
        [105, "AuthConnectDevices"],
        [106, "AuthConnectDeniedRequests"],
        [107, "QueuedTurnInputIndexJsonValid"],
        [108, "ProviderTurnAttemptIndex"],
        [109, "TurnItemMessageOrdinalIndex"],
        [110, "TurnItemInlineWorkOutput"],
        [111, "RepairStaleTitleRegeneration"],
        [112, "IssueTrackerBindings"],
        [113, "ActiveShellIndexIndexes"],
        [114, "BackgroundRecoveryIndexes"],
        [115, "TurnStartReadIndexes"],
        [116, "DelegatedTaskReadIndexes"],
        [117, "ThreadItemCounts"],
        [118, "IssueTrackerAdditionalScopes"],
        [119, "ProjectionProjectsTrackedFolders"],
        [120, "TaskFolders"],
        [121, "DropProjectMemories"],
        [122, "ApnsRegistrations"],
        [123, "ApnsSessionOwnership"],
        [124, "RestoreProjectMemories"],
        [125, "WorktreePathKeyIndex"],
        [126, "DeferredSlashCommandIndex"],
        [127, "AgentFeedback"],
        [128, "IssueTrackerAccounts"],
        [129, "Workflows"],
        [130, "SupersededRunAttemptIndex"],
        [131, "LayoutCommandApprovals"],
        [132, "WorkflowSkippedRuns"],
        [133, "WorkflowRunIndexes"],
        [134, "WorkflowRunTags"],
        [135, "ForkHistoryMembership"],
        [136, "WorkflowMailSender"],
        [137, "WorkflowPools"],
        [138, "WorkflowRunSubject"],
        [139, "PeerLinkReachabilityErrors"],
        [140, "AgentFeedbackErrorCode"],
        [141, "WorkflowOpenedRunReceipts"],
        [142, "WorkflowRunTagIndex"],
        [143, "PullRequestThreadIndex"],
        [144, "WorkflowRunReferenceLookup"],
        [145, "ScheduledTaskPendingOutcome"],
        [146, "ScheduledRunPromptIndex"],
        [147, "RunRestartContinuationIndex"],
        [148, "PendingSettleScripts"],
        [149, "CleanMessageSearchIndex"],
        [150, "WorkflowRunResultPreviews"],
        [151, "DropCommandReceiptSequenceIndex"],
        [152, "StripStoredToolOutputImageBytes"],
        [153, "RefreshLinkLabelSearchText"],
        [154, "ScheduledTaskGateScript"],
        [155, "DropUnusedNodeAndTurnItemIndexes"],
        [156, "EffectClaimIndex"],
        [157, "ActiveShellIndexDelegatedFrom"],
        [158, "TurnItemFoldPlanningIndexes"],
        [159, "LimitRecoveryWakeIndex"],
        [160, "PendingHandoffIndex"],
        [161, "ThreadWorktreeLookupIndex"],
        [162, "IssueThreadIndex"],
        [163, "ScheduledTaskSendMode"],
        [164, "SubagentResultTransferIndex"],
        [165, "EffectOutboxPruneIndex"],
        [166, "WorkflowStepThreadIndex"],
        [167, "HomeWidgets"],
        [168, "HomeWidgetInlineWorkOutput"],
        [169, "PullRequestThreadIndexLegacyLinks"],
        [170, "ActiveThreadGroupIndex"],
        [171, "WebhookTaskDueIndex"],
        [172, "GuestShareLookupIndex"],
        [173, "RunUpdatedEventIndex"],
        [174, "WorkflowRunsByWorkflowIndex"],
        [175, "WorkflowExpiryIndexes"],
        [176, "WorkflowRunningStepIndex"],
        [177, "FreshContextRunIndex"],
        [178, "WorkflowRunsParentWaitIndex"],
        [179, "LiveRunForkIndex"],
        [180, "ProjectSettledThreadsIndex"],
        [181, "TimelineHistoryReadIndexes"],
        [182, "LegacyCommandReceiptsIndex"],
        [183, "ThreadMessageCjkSearch"],
        [184, "ProviderThreadNativeIdIndex"],
        [185, "ProviderTurnUsageIndex"],
        [186, "PendingMergeBackTransferIndex"],
        [187, "RemoteDelegatedTaskIndex"],
        [188, "TurnPlanningIndexes"],
        [189, "LiveWindowReadIndexes"],
        [190, "TaskFolderBaseBranch"],
        [191, "DeletedThreadWorktreeIndex"],
        [192, "PullRequestWatchCandidateIndex"],
        [193, "RemoteResultIndex"],
        [194, "DeletedThreadIndex"],
        [195, "RunProviderInstanceIndex"],
        [196, "WorkflowStepThreadIndexes"],
        [197, "ProviderAutoUpdateReleases"],
        [198, "ScheduledTaskCreatedFrom"],
        [199, "ContextHandoffWindowIndex"],
        [200, "ScopedMessageSearchThreadTriggers"],
        [201, "RefreshEscapeSearchText"],
      ]);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 96 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 99),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 87 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 85 AND 87`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 85),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rejects unknown migrations but permits a lower partial target", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      const failure = yield* Effect.flip(runMigrations());
      assert.equal(failure._tag, "MigrationError");
      assert.include(failure.message, `${newerMigrationId}_NewerV2Migration`);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks one webhook task's claimed deliveries in delivery order", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT delivery_id, task_json, request_json, state FROM scheduled_task_webhook_pending
        WHERE task_id = 'task' AND state IN ('dispatching', 'running', 'completed', 'failed')
        ORDER BY due_at, rowid LIMIT 1
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some(
          (detail) =>
            detail.includes("idx_webhook_pending_task_due") && detail.includes("task_id=?"),
        ),
        details.join("\n"),
      );
      assert.isFalse(
        details.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks the provider thread that owns a native id, past malformed payloads", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 163 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads
          (provider_thread_id, thread_id, provider, status, updated_at, payload_json, driver, provider_instance_id)
        VALUES
          ('owned', 'thread-a', 'codex', 'idle', '2026-01-01', '{"nativeThreadRef":{"nativeId":"n1"}}', 'codex', 'codex'),
          ('broken', 'thread-b', 'codex', 'idle', '2026-01-01', 'not json', 'codex', 'codex')
      `;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT 1 FROM orchestration_v2_projection_provider_threads
        WHERE driver = 'codex'
          AND provider_instance_id = 'codex'
          AND thread_id IS NOT 'thread-c'
          AND (
            CASE
              WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
            END
          ) = 'n1'
        LIMIT 1
      `;
      const details = rows.map((row) => row.detail).join("\n");
      assert.include(details, "orchestration_v2_projection_provider_threads_native_id_idx");
      assert.include(details, "<expr>=?");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 151 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
