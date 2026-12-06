import Migration0073 from "./Migrations/073_AgentMonitorEpisodes.ts";
import Migration0072 from "./Migrations/072_AgentMonitorDelivery.ts";
import Migration0071 from "./Migrations/071_AgentMonitorNotificationClaims.ts";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@d4research/shared/databaseMigrationLog";

import Migration0001 from "./Migrations/001_OrchestrationEvents.ts";
import Migration0002 from "./Migrations/002_OrchestrationCommandReceipts.ts";
import Migration0003 from "./Migrations/003_CheckpointDiffBlobs.ts";
import Migration0004 from "./Migrations/004_ProviderSessionRuntime.ts";
import Migration0005 from "./Migrations/005_Projections.ts";
import Migration0006 from "./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts";
import Migration0007 from "./Migrations/007_ProjectionThreadMessageAttachments.ts";
import Migration0008 from "./Migrations/008_ProjectionThreadActivitySequence.ts";
import Migration0009 from "./Migrations/009_ProviderSessionRuntimeMode.ts";
import Migration0010 from "./Migrations/010_ProjectionThreadsRuntimeMode.ts";
import Migration0011 from "./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts";
import Migration0012 from "./Migrations/012_ProjectionThreadsInteractionMode.ts";
import Migration0013 from "./Migrations/013_ProjectionThreadProposedPlans.ts";
import Migration0014 from "./Migrations/014_ProjectionThreadProposedPlanImplementation.ts";
import Migration0015 from "./Migrations/015_ProjectionTurnsSourceProposedPlan.ts";
import Migration0016 from "./Migrations/016_CanonicalizeModelSelections.ts";
import Migration0017 from "./Migrations/017_ProjectionThreadsArchivedAt.ts";
import Migration0018 from "./Migrations/018_ProjectionThreadsArchivedAtIndex.ts";
import Migration0019 from "./Migrations/019_ProjectionSnapshotLookupIndexes.ts";
import Migration0020 from "./Migrations/020_AuthAccessManagement.ts";
import Migration0021 from "./Migrations/021_AuthSessionClientMetadata.ts";
import Migration0022 from "./Migrations/022_AuthSessionLastConnectedAt.ts";
import Migration0023 from "./Migrations/023_ProjectionThreadShellSummary.ts";
import Migration0024 from "./Migrations/024_BackfillProjectionThreadShellSummary.ts";
import Migration0025 from "./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts";
import Migration0026 from "./Migrations/026_CanonicalizeModelSelectionOptions.ts";
import Migration0027 from "./Migrations/027_ProviderSessionRuntimeInstanceId.ts";
import Migration0028 from "./Migrations/028_ProjectionThreadSessionInstanceId.ts";
import Migration0029 from "./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts";
import Migration0030 from "./Migrations/030_ProjectionThreadShellArchiveIndexes.ts";
import Migration0031 from "./Migrations/031_AuthAuthorizationScopes.ts";
import Migration0032 from "./Migrations/032_AuthPairingProofKeyThumbprint.ts";
import Migration0033 from "./Migrations/033_ProjectionThreadsSettled.ts";
import Migration0034 from "./Migrations/034_ProjectionThreadsSnoozed.ts";
import Migration0035 from "./Migrations/035_ProjectionThreadTitleRegeneration.ts";
import Migration0036 from "./Migrations/036_ProjectionThreadsPinned.ts";
import Migration0039 from "./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts";
import Migration0040 from "./Migrations/040_ProjectionProjectFaviconPath.ts";
import Migration0041 from "./Migrations/041_ProjectionThreadTurnUsage.ts";
import Migration0042 from "./Migrations/042_ProjectionThreadResumeSchedule.ts";
import Migration0043 from "./Migrations/043_ProjectionThreadsPinOrderKey.ts";
import Migration0044 from "./Migrations/044_ProjectionTurnsKeysetIndex.ts";
// Fork slots 37/38 and 41/42 already contain usage/resume migrations; upstream
// keyset/pin-order use 43/44. Preserve collided upstream order from slot 47,
// leaving shipped queued-message slots 45/46 reserved.
import Migration0045 from "./Migrations/041_AuthSessionClientConnection.ts";
import Migration0046 from "./Migrations/042_ProjectionThreadLinkedPullRequest.ts";
import Migration0047 from "./Migrations/045_ProjectionThreadsUnsettledAt.ts";
import Migration0048 from "./Migrations/044_ClearAutomaticProjectModelDefaults.ts";
import Migration0049 from "./Migrations/045_ProjectionProjectsAutoPull.ts";
import Migration0050 from "./Migrations/046_RepairAutomaticSettlementTimestamps.ts";
import Migration0051 from "./Migrations/047_ProjectionProjectIcon.ts";
import Migration0054 from "./Migrations/048_ProjectionThreadBranchPullRequest.ts";
import Migration0055 from "./Migrations/049_ProjectionThreadsActiveOrderKey.ts";
import Migration0056 from "./Migrations/050_ProjectionThreadPullRequests.ts";
import Migration0057 from "./Migrations/051_ProjectionThreadMessageContext.ts";
import Migration0058 from "./Migrations/052_ProjectionThreadTitleState.ts";
import Migration0059 from "./Migrations/053_PullRequestFilesViewed.ts";
import Migration0060 from "./Migrations/060_ProjectionThreadComposerModelSelection.ts";
import Migration0061 from "./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts";
import Migration0062 from "./Migrations/055_OrchestrationV2.ts";
import Migration0064 from "./Migrations/057_ScheduledTaskWebhooks.ts";
import Migration0065 from "./Migrations/058_WebhookRelayDeliveries.ts";
import Migration0063 from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import Migration0066 from "./Migrations/059_McpAppModelContext.ts";
import Migration0067 from "./Migrations/060_ThreadSnapshotWindowIndexes.ts";
import Migration0068 from "./Migrations/061_PullRequestReviewGuides.ts";
import Migration0069 from "./Migrations/062_ThreadFailureLookupIndex.ts";
import Migration0070 from "./Migrations/063_DropUnusedV1Projections.ts";
import Migration0074 from "./Migrations/074_RouteTelemetry.ts";
import Migration0096 from "./Migrations/081_ProjectionMessageSearchText.ts";
import Migration0097 from "./Migrations/082_TurnItemConversationIndex.ts";
import Migration0098 from "./Migrations/083_CommandReadIndexes.ts";
import Migration0099 from "./Migrations/084_LastExecutedRunIndex.ts";
import Migration0100 from "./Migrations/085_TurnItemCounts.ts";
import Migration0101 from "./Migrations/086_QueuedTurnInputIndex.ts";
import Migration0102 from "./Migrations/087_ProjectionProjectsCustomTitle.ts";
import Migration0103 from "./Migrations/088_TurnItemTypeStatusIndex.ts";
import Migration0104 from "./Migrations/089_ShellThreadReadIndexes.ts";
import Migration0105 from "./Migrations/090_AuthConnectDevices.ts";
import Migration0106 from "./Migrations/091_AuthConnectDeniedRequests.ts";
import Migration0107 from "./Migrations/092_QueuedTurnInputIndexJsonValid.ts";
import Migration0108 from "./Migrations/093_ProviderTurnAttemptIndex.ts";
import Migration0109 from "./Migrations/094_TurnItemMessageOrdinalIndex.ts";
import Migration0110 from "./Migrations/095_TurnItemInlineWorkOutput.ts";
import Migration0111 from "./Migrations/096_RepairStaleTitleRegeneration.ts";
import Migration0112 from "./Migrations/097_IssueTrackerBindings.ts";
import Migration0113 from "./Migrations/098_ActiveShellIndexIndexes.ts";
import Migration0114 from "./Migrations/099_BackgroundRecoveryIndexes.ts";
import Migration0115 from "./Migrations/100_TurnStartReadIndexes.ts";
import Migration0116 from "./Migrations/101_DelegatedTaskReadIndexes.ts";
import Migration0117 from "./Migrations/102_ThreadItemCounts.ts";
import Migration0118 from "./Migrations/103_IssueTrackerAdditionalScopes.ts";
import Migration0119 from "./Migrations/104_ProjectionProjectsTrackedFolders.ts";
import Migration0123 from "./Migrations/123_ApnsSessionOwnership.ts";
import Migration0122 from "./Migrations/122_ApnsRegistrations.ts";
import Migration0120 from "./Migrations/105_TaskFolders.ts";
import Migration0121 from "./Migrations/106_DropProjectMemories.ts";
import Migration0124 from "./Migrations/124_RestoreProjectMemories.ts";
// Upstream migrations 106-131, appended after d4's shipped ledger.
import Migration0125 from "./Migrations/106_WorktreePathKeyIndex.ts";
import Migration0126 from "./Migrations/107_DeferredSlashCommandIndex.ts";
import Migration0127 from "./Migrations/108_AgentFeedback.ts";
import Migration0128 from "./Migrations/109_IssueTrackerAccounts.ts";
import Migration0129 from "./Migrations/110_Workflows.ts";
import Migration0130 from "./Migrations/111_SupersededRunAttemptIndex.ts";
import Migration0131 from "./Migrations/112_LayoutCommandApprovals.ts";
import Migration0132 from "./Migrations/113_WorkflowSkippedRuns.ts";
import Migration0133 from "./Migrations/114_WorkflowRunIndexes.ts";
import Migration0134 from "./Migrations/115_WorkflowRunTags.ts";
import Migration0135 from "./Migrations/116_ForkHistoryMembership.ts";
import Migration0136 from "./Migrations/117_WorkflowMailSender.ts";
import Migration0137 from "./Migrations/118_WorkflowPools.ts";
import Migration0138 from "./Migrations/119_WorkflowRunSubject.ts";
import Migration0139 from "./Migrations/120_PeerLinkReachabilityErrors.ts";
import Migration0140 from "./Migrations/121_AgentFeedbackErrorCode.ts";
import Migration0141 from "./Migrations/122_WorkflowOpenedRunReceipts.ts";
import Migration0142 from "./Migrations/123_WorkflowRunTagIndex.ts";
import Migration0143 from "./Migrations/124_PullRequestThreadIndex.ts";
import Migration0144 from "./Migrations/125_WorkflowRunReferenceLookup.ts";
import Migration0145 from "./Migrations/126_ScheduledTaskPendingOutcome.ts";
import Migration0146 from "./Migrations/127_ScheduledRunPromptIndex.ts";
import Migration0147 from "./Migrations/128_RunRestartContinuationIndex.ts";
import Migration0148 from "./Migrations/129_PendingSettleScripts.ts";
import Migration0149 from "./Migrations/130_CleanMessageSearchIndex.ts";
import Migration0150 from "./Migrations/131_WorkflowRunResultPreviews.ts";

import Migration0075 from "./Migrations/075_ScheduledTaskRunCorrelation.ts";
// Migrations from the upstream and pilshchikov fork histories that d4research
// had not shipped. Their ids follow d4's released ledger; see
// reconcileForkMigrationHistory.ts for databases written by the fork.
import Migration0076 from "./Migrations/041_ProjectionProjectWorkspaceRoots.ts";
import Migration0077 from "./Migrations/052_ProjectMemories.ts";
import Migration0078 from "./Migrations/054_UsageLimitHistory.ts";
import Migration0079 from "./Migrations/064_CanonicalizeThreadPullRequestLinks.ts";
import Migration0080 from "./Migrations/065_CodexUsageNativeTurnIndex.ts";
import Migration0081 from "./Migrations/066_RepairClientSettlementTimestamps.ts";
import Migration0082 from "./Migrations/067_WebhookDedupe.ts";
import Migration0083 from "./Migrations/068_ShellStopRequestIndex.ts";
import Migration0084 from "./Migrations/069_ThreadMessageSearch.ts";
import Migration0085 from "./Migrations/070_PeerLinks.ts";
import Migration0086 from "./Migrations/071_PeerLinkFence.ts";
import Migration0087 from "./Migrations/072_WaitingLinkRequestIndex.ts";
import Migration0088 from "./Migrations/073_ActiveTurnItemIndexes.ts";
import { reconcileForkMigrationHistory } from "./reconcileForkMigrationHistory.ts";

import Migration0089 from "./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts";

import Migration0090 from "./Migrations/075_SubagentDeliveryState.ts";

import Migration0091 from "./Migrations/076_ProjectionProjectsPinArchive.ts";

import Migration0092 from "./Migrations/077_RepairBooleanSettledOverride.ts";
import Migration0093 from "./Migrations/078_DropOrchestrationEventCorrelationIndex.ts";
import Migration0094 from "./Migrations/079_DelegatedRecoveryIndexes.ts";
import Migration0095 from "./Migrations/080_ScheduledTaskThreadMode.ts";

export const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProjectionThreadsArchivedAt", Migration0017],
  [18, "ProjectionThreadsArchivedAtIndex", Migration0018],
  [19, "ProjectionSnapshotLookupIndexes", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceId", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "ProjectionThreadsSettled", Migration0033],
  [34, "ProjectionThreadsSnoozed", Migration0034],
  [35, "ProjectionThreadTitleRegeneration", Migration0035],
  [36, "ProjectionThreadsPinned", Migration0036],
  [39, "ProjectionProjectsDefaultThreadEnvMode", Migration0039],
  [40, "ProjectionProjectFaviconPath", Migration0040],
  [41, "ProjectionThreadTurnUsage", Migration0041],
  [42, "ProjectionThreadResumeSchedule", Migration0042],
  [43, "ProjectionThreadsPinOrderKey", Migration0043],
  [44, "ProjectionTurnsKeysetIndex", Migration0044],
  [47, "AuthSessionClientConnection", Migration0045],
  [48, "ProjectionThreadLinkedPullRequest", Migration0046],
  [49, "ProjectionThreadsUnsettledAt", Migration0047],
  [50, "ClearAutomaticProjectModelDefaults", Migration0048],
  [51, "ProjectionProjectsAutoPull", Migration0049],
  [52, "RepairAutomaticSettlementTimestamps", Migration0050],
  [53, "ProjectionProjectIcon", Migration0051],
  [54, "ProjectionThreadBranchPullRequest", Migration0054],
  [55, "ProjectionThreadsActiveOrderKey", Migration0055],
  [56, "ProjectionThreadPullRequests", Migration0056],
  [57, "ProjectionThreadMessageContext", Migration0057],
  [58, "ProjectionThreadTitleState", Migration0058],
  [59, "PullRequestFilesViewed", Migration0059],
  [60, "ProjectionThreadComposerModelSelection", Migration0060],
  [61, "ProjectionThreadsAutoSettleDisabledAt", Migration0061],
  [62, "OrchestrationV2", Migration0062],
  [63, "RemoveRedundantProjectionIndexes", Migration0063],
  [64, "ScheduledTaskWebhooks", Migration0064],
  [65, "WebhookRelayDeliveries", Migration0065],
  [66, "McpAppModelContext", Migration0066],
  [67, "ThreadSnapshotWindowIndexes", Migration0067],
  [68, "PullRequestReviewGuides", Migration0068],
  [69, "ThreadFailureLookupIndex", Migration0069],
  [70, "DropUnusedV1Projections", Migration0070],
  [71, "AgentMonitorNotificationClaims", Migration0071],
  [72, "AgentMonitorDelivery", Migration0072],
  [73, "AgentMonitorEpisodes", Migration0073],
  [74, "RouteTelemetry", Migration0074],
  [75, "ScheduledTaskRunCorrelation", Migration0075],
  [76, "ProjectionProjectWorkspaceRoots", Migration0076],
  [77, "ProjectMemories", Migration0077],
  [78, "UsageLimitHistory", Migration0078],
  [79, "CanonicalizeThreadPullRequestLinks", Migration0079],
  [80, "CodexUsageNativeTurnIndex", Migration0080],
  [81, "RepairClientSettlementTimestamps", Migration0081],
  [82, "WebhookDedupe", Migration0082],
  [83, "ShellStopRequestIndex", Migration0083],
  [84, "ThreadMessageSearch", Migration0084],
  [85, "PeerLinks", Migration0085],
  [86, "PeerLinkFence", Migration0086],
  [87, "WaitingLinkRequestIndex", Migration0087],
  [88, "ActiveTurnItemIndexes", Migration0088],
  [89, "ExcludeAttachmentPlaceholdersFromSearch", Migration0089],
  [90, "SubagentDeliveryState", Migration0090],
  [91, "ProjectionProjectsPinArchive", Migration0091],
  [92, "RepairBooleanSettledOverride", Migration0092],
  [93, "DropOrchestrationEventCorrelationIndex", Migration0093],
  [94, "DelegatedRecoveryIndexes", Migration0094],
  [95, "ScheduledTaskThreadMode", Migration0095],
  [96, "ProjectionMessageSearchText", Migration0096],
  [97, "TurnItemConversationIndex", Migration0097],
  [98, "CommandReadIndexes", Migration0098],
  [99, "LastExecutedRunIndex", Migration0099],
  [100, "TurnItemCounts", Migration0100],
  [101, "QueuedTurnInputIndex", Migration0101],
  [102, "ProjectionProjectsCustomTitle", Migration0102],
  [103, "TurnItemTypeStatusIndex", Migration0103],
  [104, "ShellThreadReadIndexes", Migration0104],
  [105, "AuthConnectDevices", Migration0105],
  [106, "AuthConnectDeniedRequests", Migration0106],
  [107, "QueuedTurnInputIndexJsonValid", Migration0107],
  [108, "ProviderTurnAttemptIndex", Migration0108],
  [109, "TurnItemMessageOrdinalIndex", Migration0109],
  [110, "TurnItemInlineWorkOutput", Migration0110],
  [111, "RepairStaleTitleRegeneration", Migration0111],
  [112, "IssueTrackerBindings", Migration0112],
  [113, "ActiveShellIndexIndexes", Migration0113],
  [114, "BackgroundRecoveryIndexes", Migration0114],
  [115, "TurnStartReadIndexes", Migration0115],
  [116, "DelegatedTaskReadIndexes", Migration0116],
  [117, "ThreadItemCounts", Migration0117],
  [118, "IssueTrackerAdditionalScopes", Migration0118],
  [119, "ProjectionProjectsTrackedFolders", Migration0119],
  [120, "TaskFolders", Migration0120],
  [121, "DropProjectMemories", Migration0121],
  [122, "ApnsRegistrations", Migration0122],
  [123, "ApnsSessionOwnership", Migration0123],
  [124, "RestoreProjectMemories", Migration0124],
  [125, "WorktreePathKeyIndex", Migration0125],
  [126, "DeferredSlashCommandIndex", Migration0126],
  [127, "AgentFeedback", Migration0127],
  [128, "IssueTrackerAccounts", Migration0128],
  [129, "Workflows", Migration0129],
  [130, "SupersededRunAttemptIndex", Migration0130],
  [131, "LayoutCommandApprovals", Migration0131],
  [132, "WorkflowSkippedRuns", Migration0132],
  [133, "WorkflowRunIndexes", Migration0133],
  [134, "WorkflowRunTags", Migration0134],
  [135, "ForkHistoryMembership", Migration0135],
  [136, "WorkflowMailSender", Migration0136],
  [137, "WorkflowPools", Migration0137],
  [138, "WorkflowRunSubject", Migration0138],
  [139, "PeerLinkReachabilityErrors", Migration0139],
  [140, "AgentFeedbackErrorCode", Migration0140],
  [141, "WorkflowOpenedRunReceipts", Migration0141],
  [142, "WorkflowRunTagIndex", Migration0142],
  [143, "PullRequestThreadIndex", Migration0143],
  [144, "WorkflowRunReferenceLookup", Migration0144],
  [145, "ScheduledTaskPendingOutcome", Migration0145],
  [146, "ScheduledRunPromptIndex", Migration0146],
  [147, "RunRestartContinuationIndex", Migration0147],
  [148, "PendingSettleScripts", Migration0148],
  [149, "CleanMessageSearchIndex", Migration0149],
  [150, "WorkflowRunResultPreviews", Migration0150],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const historicalMigrationSlots = [
  [37, "ProjectionThreadTurnUsage"],
  [38, "ProjectionThreadResumeSchedule"],
  [45, "ProjectionQueuedMessages"],
  [46, "ProjectionQueuedMessagesScheduledAt"],
] as const;

const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

// V2's schema migrations start at 62 after the legacy schema migrations.
const FIRST_V2_MIGRATION_ID = 62;

export function skippedV2Migrations(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  throughId?: number,
): string[] {
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.id));
  const recordedNames = new Map(recorded.map((row) => [row.id, row.name]));
  return migrationManifest.flatMap(([id, name]) => {
    if (
      id < FIRST_V2_MIGRATION_ID ||
      id > latestRecordedId ||
      (throughId !== undefined && id > throughId)
    )
      return [];
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
}

// Migrators skip ids up to the highest recorded; reject collisions that would skip V2 schema.
const assertV2MigrationsCanRun = Effect.fn("assertV2MigrationsCanRun")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const skipped = skippedV2Migrations(
    recorded.map((row) => ({ id: row.migration_id, name: row.name })),
    throughId,
  );
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.migration_id));
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id (${latestRecordedId}), regardless of name. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
  });
});

const latestMigrationId = Math.max(...migrationEntries.map(([id]) => id));

// Mirrors the Migrator, which runs only ids above the highest recorded, plus the V2-preview reconciliation.
export const hasPendingMigrations = Effect.fn("hasPendingMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return true;
  const rows = yield* sql<{ readonly latestId: number | null; readonly previewRows: number }>`
    SELECT
      MAX(migration_id) AS latestId,
      SUM(name = 'OrchestrationV2' AND migration_id IN (53, 54)) AS previewRows
    FROM effect_sql_migrations
  `;
  const row = rows[0];
  return (row?.latestId ?? 0) < latestMigrationId || (row?.previewRows ?? 0) > 0;
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  const hasPending = yield* hasPendingMigrations();
  if (hasPending) yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  // Create the migration ledger without applying application migrations so an
  // incompatible historical slot is rejected before any schema can change.
  const sql = yield* SqlClient.SqlClient;
  const ledgerExists = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (ledgerExists.length === 0) yield* run({ loader: makeMigrationLoader(0) });
  const reconciled = yield* reconcileForkMigrationHistory(migrationEntries);
  const applied = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations
  `;
  const appliedById = new Map(applied.map((row) => [Number(row.migration_id), row.name]));
  for (const [id, expectedName] of [...historicalMigrationSlots, ...migrationManifest]) {
    const appliedName = appliedById.get(id);
    if (appliedName !== undefined && appliedName !== expectedName) {
      return yield* Effect.die(
        new Error(
          `Migration slot ${id} is recorded as ${appliedName}, but this build expects ${expectedName}`,
        ),
      );
    }
  }
  if (toMigrationInclusive === undefined || toMigrationInclusive >= FIRST_V2_MIGRATION_ID) {
    yield* assertV2MigrationsCanRun(toMigrationInclusive);
  }
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  const [latest] =
    ledger.length === 0
      ? []
      : yield* sql<{
          readonly id: number | null;
        }>`SELECT MAX(migration_id) AS id FROM effect_sql_migrations`;
  const latestRecordedId = latest?.id ?? 0;
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [...reconciled];
  yield* Effect.gen(function* () {
    for (const [index, [id, name]] of pending.entries()) {
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, { current: index + 1, total: pending.length });
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(
          `${DATABASE_MIGRATION_PROGRESS_MESSAGE} (${index + 1} of ${pending.length})`,
        ).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const manifestNames = new Map<number, string>([
    ...historicalMigrationSlots,
    ...migrationEntries.map(([id, name]) => [id, name] as const),
  ]);
  const divergent = recorded.flatMap((row) => {
    const expected = manifestNames.get(row.migration_id);
    if (expected === undefined) {
      return [`${row.migration_id}:${row.name} (unknown to this build)`];
    }
    return expected === row.name
      ? []
      : [`${row.migration_id}:${row.name} (this build: ${expected})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return executedMigrations;
});
