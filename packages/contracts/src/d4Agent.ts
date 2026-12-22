import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ScheduledTaskId,
  RunId,
  ThreadId,
  RuntimeRequestId,
} from "./baseSchemas.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { MIN_SCHEDULED_TASK_INTERVAL_MS, ScheduledTaskFixedTimeSchedule } from "./scheduledTask.ts";

export const D4AgentPermissionMode = Schema.Literals(["read-only", "ask", "act"]);
export const D4_BRAIN_CONTEXTS = ["Global", "Personal", "YB", "Dimaggi"] as const;
export const D4BrainContext = Schema.Literals(D4_BRAIN_CONTEXTS);
export type D4BrainContext = typeof D4BrainContext.Type;
// These adapters enforce Nia's MCP-only tool boundary and disable built-in tools. OpenCode fails
// closed outside its verified Linux 1.19.3 runtime.
const D4_AGENT_PROVIDER_DRIVERS: ReadonlyArray<string> = [
  "codex",
  "claudeAgent",
  "pi",
  "opencode",
  "deepseek",
];
// A fresh install has no local model, so Nia starts on the bundled Claude instance.
const DEFAULT_D4_AGENT_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-5-5",
} satisfies ModelSelection;
// New Nia-created work runs on its own task model. A null or missing stored value means this
// default, never Nia's own chat model.
export const DEFAULT_D4_AGENT_TASK_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-5-5",
} satisfies ModelSelection;
export const resolveD4AgentTaskModelSelection = (
  settings: Pick<D4AgentSettings, "taskModelSelection">,
): ModelSelection => settings.taskModelSelection ?? DEFAULT_D4_AGENT_TASK_MODEL_SELECTION;
export const supportsD4AgentDriver = (driver: string): boolean =>
  D4_AGENT_PROVIDER_DRIVERS.includes(driver);
export const D4AgentSwitchContextInput = Schema.Struct({ context: D4BrainContext });
export type D4AgentSwitchContextInput = typeof D4AgentSwitchContextInput.Type;
export const D4BrainIndexStatus = Schema.Struct({
  context: D4BrainContext,
  status: Schema.Literals(["ready", "not-indexed", "not-available", "disabled", "refused"]),
  files: NonNegativeInt,
  lastRebuild: Schema.NullOr(IsoDateTime),
});
export const D4AgentResolveMemoryProposalInput = Schema.Struct({
  proposalId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  approve: Schema.Boolean,
});
export type D4AgentResolveMemoryProposalInput = typeof D4AgentResolveMemoryProposalInput.Type;
export const D4MemoryProposal = Schema.Struct({
  id: Schema.String,
  context: D4BrainContext,
  text: Schema.String,
  status: Schema.Literals(["pending", "approved", "rejected"]),
  createdAt: Schema.NullOr(IsoDateTime),
});
export const D4AgentQuietHours = Schema.Struct({
  startMinute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1439 })),
  endMinute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1439 })),
  utcOffsetMinutes: Schema.Int.check(Schema.isBetween({ minimum: -840, maximum: 840 })),
  // IANA zone; when present it wins over the fixed offset so quiet hours follow DST.
  timeZone: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});
// A user-added MCP server for Nia's own session. Codex and Claude both key servers by name, and
// "t3-code" is the built-in d4research server, so names are slugs and that one is reserved.
export const D4AgentMcpServerName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,47}$/),
  Schema.makeFilter((name: string) => name !== "t3-code" || "t3-code is the built-in server"),
);
// Env values and headers often carry tokens, so each value is a settings secret: clients see an
// empty value with valueRedacted, and the server keeps the real one in its secret store.
export const D4AgentMcpSecretPair = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  value: Schema.String.check(Schema.isMaxLength(4096)),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
});
export type D4AgentMcpSecretPair = typeof D4AgentMcpSecretPair.Type;
const D4AgentMcpSecretPairs = Schema.Array(D4AgentMcpSecretPair).check(
  Schema.isMaxLength(64),
  Schema.makeFilter(
    (pairs: ReadonlyArray<D4AgentMcpSecretPair>) =>
      new Set(pairs.map((pair) => pair.name)).size === pairs.length || "Names must be unique",
  ),
);
/** The plain name-to-value map a provider receives, after the server has filled in secrets. */
export const d4AgentMcpPairRecord = (
  pairs: ReadonlyArray<D4AgentMcpSecretPair>,
): Record<string, string> => Object.fromEntries(pairs.map((pair) => [pair.name, pair.value]));
export const D4AgentMcpServer = Schema.Struct({
  name: D4AgentMcpServerName,
  enabled: Schema.Boolean,
  transport: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("stdio"),
      command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      args: Schema.Array(Schema.String.check(Schema.isMaxLength(4096))),
      env: D4AgentMcpSecretPairs,
    }),
    Schema.Struct({
      type: Schema.Literal("http"),
      url: Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/), Schema.isMaxLength(2048)),
      headers: D4AgentMcpSecretPairs,
    }),
  ]),
});
export type D4AgentMcpServer = typeof D4AgentMcpServer.Type;
/** Servers Nia's session loads: enabled ones, and only at Act, since Nia cannot ask before each call. */
export const activeD4AgentMcpServers = (
  settings: Pick<D4AgentSettings, "mcpServers" | "permissionMode">,
): ReadonlyArray<D4AgentMcpServer> =>
  settings.permissionMode === "act" ? settings.mcpServers.filter((server) => server.enabled) : [];
export const D4AgentSettings = Schema.Struct({
  sessionIdleMinutes: Schema.NullOr(Schema.Literals([30, 120, 480])).pipe(
    Schema.withDecodingDefault(Effect.succeed(120)),
  ),
  sessionBudgetPercent: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 90 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(60)),
  ),
  // A configured window applies only when the provider reports none.
  contextWindowTokens: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 8192, maximum: 2_000_000 })),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // Opt-in. Null keeps completed task threads until the user archives them; 0 archives a
  // completed task as soon as it is reported, 24 a day later.
  agentThreadArchiveHours: Schema.NullOr(Schema.Literals([0, 24])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // What Nia does when a usage limit stops a thread: nothing, draft a card that continues it on
  // another model, or continue it without asking.
  limitFailover: Schema.Literals(["off", "suggest", "auto"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("suggest")),
  ),
  // Base ref for a fresh worktree per Nia task, for projects whose root checkout lacks the code.
  projectWorktreeBaseRefs: Schema.Record(
    ProjectId,
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  pipelineProjects: Schema.Record(Schema.String, ProjectId).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  brainVaultPath: Schema.String.check(Schema.isMaxLength(4096)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  memoryEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  embeddingsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  embeddingBaseUrl: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048))).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  embeddingModel: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  projectContexts: Schema.Record(ProjectId, D4BrainContext).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  overviewSources: Schema.Record(Schema.String, D4BrainContext).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  ctoEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  ctoBaseUrl: Schema.String.check(Schema.isMaxLength(2048)).pipe(
    Schema.withDecodingDefault(Effect.succeed("http://127.0.0.1:9093")),
  ),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  modelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_D4_AGENT_MODEL_SELECTION)),
  ),
  // The exact provider instance and model used for new Nia-created work. Read it through
  // resolveD4AgentTaskModelSelection: legacy null means the task default, never Nia's model.
  taskModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_D4_AGENT_TASK_MODEL_SELECTION)),
  ),
  permissionMode: D4AgentPermissionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("read-only")),
  ),
  heartbeatMinutes: Schema.NullOr(Schema.Literals([15, 30, 60])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  quietHours: Schema.NullOr(D4AgentQuietHours).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  systemProbeEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  diskWarningPercent: Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 99 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(90)),
  ),
  // A local tg-proxy that judges each Nia action; null keeps the built-in approval rules.
  toolGuardUrl: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048))).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  mcpServers: Schema.Array(D4AgentMcpServer)
    .check(
      Schema.isMaxLength(32),
      Schema.makeFilter(
        (servers: ReadonlyArray<D4AgentMcpServer>) =>
          new Set(servers.map((server) => server.name)).size === servers.length ||
          "MCP server names must be unique",
      ),
    )
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type D4AgentSettings = typeof D4AgentSettings.Type;
export const DEFAULT_D4_AGENT_SETTINGS: D4AgentSettings = {
  sessionIdleMinutes: 120,
  sessionBudgetPercent: 60,
  contextWindowTokens: null,
  agentThreadArchiveHours: null,
  limitFailover: "suggest",
  projectWorktreeBaseRefs: {},
  pipelineProjects: {},
  brainVaultPath: "",
  memoryEnabled: false,
  embeddingsEnabled: false,
  embeddingBaseUrl: null,
  embeddingModel: null,
  projectContexts: {},
  overviewSources: {},
  ctoEnabled: false,
  ctoBaseUrl: "http://127.0.0.1:9093",
  enabled: false,
  modelSelection: DEFAULT_D4_AGENT_MODEL_SELECTION,
  taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
  permissionMode: "read-only",
  heartbeatMinutes: null,
  quietHours: null,
  systemProbeEnabled: false,
  diskWarningPercent: 90,
  toolGuardUrl: null,
  mcpServers: [],
};

export const D4RoutineDraft = Schema.Struct({
  pipelineId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  ),
  projectId: ProjectId,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
  modelSelection: ModelSelection,
  schedule: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("interval"),
      everyMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_SCHEDULED_TASK_INTERVAL_MS)),
    }),
    ScheduledTaskFixedTimeSchedule,
  ]),
});
export const D4RoutineReadiness = Schema.Struct({
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  checks: Schema.Array(
    Schema.Struct({
      label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
      passed: Schema.Boolean,
      evidence: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  limitations: Schema.Array(Schema.String.check(Schema.isMaxLength(1000))).check(
    Schema.isMaxLength(20),
  ),
});
export const D4AgentRoutine = Schema.Struct({
  id: Schema.String,
  context: D4BrainContext,
  projectId: ProjectId,
  threadId: ThreadId,
  taskId: Schema.NullOr(ScheduledTaskId),
  status: Schema.Literals(["preparing", "ready", "activated", "failed"]),
  failure: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  draft: D4RoutineDraft,
  readiness: Schema.NullOr(D4RoutineReadiness),
  createdAt: IsoDateTime,
});
export type D4AgentRoutine = typeof D4AgentRoutine.Type;

export const D4AgentTaskMode = Schema.Literals(["single", "loop"]);
export type D4AgentTaskMode = typeof D4AgentTaskMode.Type;
// What an approved task launch will run, fixed when the card is drafted and rechecked before it
// runs, so the approval covers the exact folder, runtime, model and prompt.
export const D4AgentLaunchPreview = Schema.Struct({
  projectId: ProjectId,
  workspaceRoot: Schema.String.check(Schema.isMaxLength(4096)),
  workspace: Schema.Literals(["root", "worktree"]),
  runtimeMode: Schema.String.check(Schema.isMaxLength(64)),
  modelSelection: ModelSelection,
  mode: D4AgentTaskMode,
  prompt: Schema.String.check(Schema.isMaxLength(48000)),
});
export type D4AgentLaunchPreview = typeof D4AgentLaunchPreview.Type;
export const D4AgentAction = Schema.Union([
  Schema.Struct({ type: Schema.Literal("prepare-routine"), ...D4RoutineDraft.fields }),
  Schema.Struct({
    type: Schema.Literal("activate-routine"),
    routineId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    readiness: D4RoutineReadiness,
  }),
  Schema.Struct({
    type: Schema.Literal("set-schedule-enabled"),
    taskId: ScheduledTaskId,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("auto-archive"), threadId: ThreadId }),
  // Continues a run that a usage limit stopped on another model. Only the server drafts it.
  Schema.Struct({
    type: Schema.Literal("continue-on"),
    threadId: ThreadId,
    runId: RunId,
    modelSelection: ModelSelection,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  }),
  Schema.Struct({
    type: Schema.Literal("pipeline"),
    projectId: ProjectId,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
    modelSelection: ModelSelection,
    pipelineId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
  Schema.Struct({
    type: Schema.Literal("research"),
    projectId: ProjectId,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
    modelSelection: ModelSelection,
    pipelineId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
  Schema.Struct({
    type: Schema.Literal("memory-propose"),
    context: D4BrainContext,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
  }),
  Schema.Struct({
    type: Schema.Literal("cto-ask"),
    context: D4BrainContext,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
  }),
  Schema.Struct({
    type: Schema.Literal("send"),
    originalText: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16000))),
    threadId: ThreadId,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
  }),
  Schema.Struct({ type: Schema.Literal("interrupt"), threadId: ThreadId }),
  // Continues a pipeline run that a restart, a stop or a failure cut short.
  Schema.Struct({ type: Schema.Literal("resume"), threadId: ThreadId }),
  // The user asked to archive this thread; auto-archive is only for threads Nia started.
  Schema.Struct({ type: Schema.Literal("archive"), threadId: ThreadId }),
  // Thread lifecycle changes on any thread in scope, including ones Nia did not start.
  Schema.Struct({ type: Schema.Literal("settle"), threadId: ThreadId }),
  Schema.Struct({ type: Schema.Literal("unsettle"), threadId: ThreadId }),
  Schema.Struct({ type: Schema.Literal("snooze"), threadId: ThreadId, until: IsoDateTime }),
  Schema.Struct({ type: Schema.Literal("unsnooze"), threadId: ThreadId }),
  Schema.Struct({
    type: Schema.Literal("answer"),
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    answers: Schema.Record(
      Schema.String.check(Schema.isMaxLength(256)),
      Schema.Array(Schema.String.check(Schema.isMaxLength(4000))).check(Schema.isMaxLength(16)),
    ).check(
      Schema.makeFilter(
        (answers) => Object.keys(answers).length <= 16 && JSON.stringify(answers).length <= 64000,
      ),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("start"),
    projectId: ProjectId,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
    modelSelection: ModelSelection,
    // single runs once, verifies and reports, then settles when it reports completion. loop
    // keeps working until completionCriteria hold, it is blocked, needs input or is interrupted.
    // maxIterations is an optional budget the user chose; loops have no default cap.
    mode: Schema.optionalKey(D4AgentTaskMode),
    completionCriteria: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
    ),
    maxIterations: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    // The task thread never sees Nia's chat, so the brief carries its own limits and stop check.
    constraints: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
    ),
    doneWhen: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
    ),
  }),
  // One shell command on the host's desktop session; Tool Guard sees it as text.
  Schema.Struct({
    type: Schema.Literal("pc"),
    command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  }),
  // A one-time note posted into Nia's chat at the given time.
  Schema.Struct({
    type: Schema.Literal("remind"),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
    at: IsoDateTime,
  }),
  Schema.Struct({
    type: Schema.Literal("cancel-reminder"),
    reminderId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  }),
  // A recurring agent run in a project, stored as an ordinary scheduled task.
  Schema.Struct({
    type: Schema.Literal("schedule"),
    projectId: ProjectId,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
    modelSelection: ModelSelection,
    schedule: Schema.Union([
      Schema.Struct({
        type: Schema.Literal("interval"),
        everyMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_SCHEDULED_TASK_INTERVAL_MS)),
      }),
      ScheduledTaskFixedTimeSchedule,
    ]),
  }),
  Schema.Struct({ type: Schema.Literal("unschedule"), taskId: ScheduledTaskId }),
  // The agent names a thread or project; the server fills targetContext, title and originalText.
  Schema.Struct({
    type: Schema.Literal("switch-context"),
    threadId: Schema.optionalKey(ThreadId),
    projectId: Schema.optionalKey(ProjectId),
    targetContext: Schema.optionalKey(D4BrainContext),
    title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    originalText: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16000))),
  }),
]);
export type D4AgentAction = typeof D4AgentAction.Type;
export const D4AgentGuardVerdict = Schema.Struct({
  decision: Schema.Literals(["allowed", "flagged", "escalated", "denied", "unavailable"]),
  rule: Schema.NullOr(Schema.String.check(Schema.isMaxLength(256))),
  reason: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
});
export type D4AgentGuardVerdict = typeof D4AgentGuardVerdict.Type;
// Nia's one-line reason for an action and what it will change, shown on the approval card.
export const D4AgentActionNote = Schema.Struct({
  why: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
  effect: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
});
export type D4AgentActionNote = typeof D4AgentActionNote.Type;
// Jev's typed judgments about a drafted start card. Code turns them into refusals or notes;
// the probabilities are kept so a threshold change needs no new inference.
export const D4AgentTaskPlan = Schema.Struct({
  model: Schema.String.check(Schema.isMaxLength(128)),
  selfContained: Schema.Number,
  doneWhenVerifiable: Schema.Number,
  suggestedMode: D4AgentTaskMode,
  suggestedModeProbability: Schema.Number,
  // 0 small, 1 medium, 2 large, 3 several independent tasks.
  scopeSize: Schema.Number,
  notes: Schema.Array(Schema.String.check(Schema.isMaxLength(300))).check(Schema.isMaxLength(8)),
});
export type D4AgentTaskPlan = typeof D4AgentTaskPlan.Type;
export const D4AgentScopeReviewer = Schema.Literals(["fable", "astra"]);
export type D4AgentScopeReviewer = typeof D4AgentScopeReviewer.Type;
// The optional design-reduction pass a user can run on a pending start card.
export const D4AgentScopeReview = Schema.Struct({
  reviewer: D4AgentScopeReviewer,
  modelSelection: ModelSelection,
  questions: Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(
    Schema.isMaxLength(8),
  ),
  cuts: Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(Schema.isMaxLength(8)),
  reducedBrief: Schema.String.check(Schema.isMaxLength(16000)),
  reviewedAt: IsoDateTime,
});
export type D4AgentScopeReview = typeof D4AgentScopeReview.Type;
export const D4AgentReviewActionScopeInput = Schema.Struct({
  actionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  reviewer: D4AgentScopeReviewer,
});
export type D4AgentReviewActionScopeInput = typeof D4AgentReviewActionScopeInput.Type;
export const D4AgentActionRecord = Schema.Struct({
  context: D4BrainContext.pipe(Schema.withDecodingDefault(Effect.succeed("Global"))),
  sessionId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  result: Schema.optionalKey(Schema.Unknown),
  id: Schema.String,
  action: D4AgentAction,
  note: Schema.optionalKey(D4AgentActionNote),
  guard: Schema.optionalKey(D4AgentGuardVerdict),
  // Why an approved action failed, in words the user can act on.
  failure: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  // Set when Nia replaced this pending card with a newer one for the same target.
  supersededBy: Schema.optionalKey(Schema.String),
  launch: Schema.optionalKey(D4AgentLaunchPreview),
  plan: Schema.optionalKey(D4AgentTaskPlan),
  scopeReview: Schema.optionalKey(D4AgentScopeReview),
  // expired: the card can no longer run as drafted (its context changed or it waited too long);
  // the user did not deny it. interrupted: the server stopped while it ran, so whether it took
  // effect is unknown and it is not retried automatically.
  status: Schema.Literals([
    "pending",
    "approved",
    "denied",
    "executed",
    "failed",
    "expired",
    "interrupted",
  ]),
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type D4AgentActionRecord = typeof D4AgentActionRecord.Type;
export const D4AgentActionSummary = Schema.Struct({
  id: Schema.String,
  type: Schema.Literals([
    "send",
    "interrupt",
    "resume",
    "continue-on",
    "archive",
    "settle",
    "unsettle",
    "snooze",
    "unsnooze",
    "answer",
    "start",
    "memory-propose",
    "cto-ask",
    "pipeline",
    "research",
    "auto-archive",
    "switch-context",
    "pc",
    "remind",
    "cancel-reminder",
    "schedule",
    "unschedule",
    "prepare-routine",
    "activate-routine",
    "set-schedule-enabled",
  ]),
  targetId: Schema.String,
  threadId: Schema.optionalKey(ThreadId),
  preview: Schema.String.check(Schema.isMaxLength(256)),
  note: Schema.optionalKey(D4AgentActionNote),
  status: D4AgentActionRecord.fields.status,
  failure: D4AgentActionRecord.fields.failure,
  guard: Schema.optionalKey(D4AgentGuardVerdict),
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type D4AgentActionSummary = typeof D4AgentActionSummary.Type;
export const D4AgentGetActionInput = Schema.Struct({
  actionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
});
export type D4AgentGetActionInput = typeof D4AgentGetActionInput.Type;
export const D4AgentSystemCheck = Schema.Struct({
  notificationEligible: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  id: Schema.Literals([
    "user-units",
    "system-units",
    "os-updates",
    "doctor",
    "root-disk",
    "data-disk",
    "server",
  ]),
  title: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["ok", "info", "attention", "unavailable", "disabled"]),
  reportKey: Schema.String,
  value: Schema.NullOr(Schema.Number),
  // The failed entries behind a count, so a flapping count is not reported as news.
  members: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type D4AgentSystemCheck = typeof D4AgentSystemCheck.Type;
export const D4AgentSystemHealthState = Schema.Struct({
  threadId: Schema.NullOr(ThreadId),
  systemHealth: Schema.Array(D4AgentSystemCheck),
});
export type D4AgentSystemHealthState = typeof D4AgentSystemHealthState.Type;
export const D4AgentTurnUsage = Schema.Struct({
  runId: Schema.String,
  recordedAt: IsoDateTime,
  attributes: Schema.Struct({
    "gen_ai.provider.name": Schema.String,
    "gen_ai.request.model": Schema.String,
    "gen_ai.operation.name": Schema.Literal("chat"),
    "gen_ai.conversation.id": Schema.String,
    "gen_ai.usage.input_tokens": Schema.optionalKey(NonNegativeInt),
    "gen_ai.usage.output_tokens": Schema.optionalKey(NonNegativeInt),
    "gen_ai.usage.cache_read.input_tokens": Schema.optionalKey(NonNegativeInt),
    "gen_ai.usage.cache_creation.input_tokens": Schema.optionalKey(NonNegativeInt),
    "d4.agent.duration_ms": NonNegativeInt,
  }),
});
export type D4AgentTurnUsage = typeof D4AgentTurnUsage.Type;
// An external link on a visible Nia line: http(s) only, so a producer cannot plant javascript:.
export const D4AgentLinkUrl = Schema.String.check(
  Schema.isMaxLength(2000),
  Schema.makeFilter((value: string) =>
    /^https?:\/\/\S+$/i.test(value) && URL.canParse(value)
      ? true
      : "expected an http(s) URL without whitespace",
  ),
);
export const D4AgentLink = Schema.Struct({
  label: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  projectId: Schema.NullOr(ProjectId),
  // External links carry null thread and project ids, so clients that predate url still decode.
  // Writers validate with D4AgentLinkUrl; a check here pushes the ws.ts RPC types past TS2589.
  url: Schema.optionalKey(Schema.String),
});
export type D4AgentLink = typeof D4AgentLink.Type;
/** Prompt message id prefix of Nia's hidden Overview heartbeat turns. */
export const D4_OVERVIEW_HEARTBEAT_MESSAGE_PREFIX = "d4-agent:overview-heartbeat:";
/** Nia's whole reply when a heartbeat holds nothing for the user. The chat drops that reply. */
const D4_OVERVIEW_SILENT_REPLY = "NOTHING_TO_REPORT";
/**
 * The marker must be the whole reply; markdown or punctuation around it is ignored. A reply that
 * only mentions the marker is a real message and is shown.
 */
export const isD4OverviewSilentReply = (text: string) =>
  text.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "").toUpperCase() === D4_OVERVIEW_SILENT_REPLY;
export const D4AgentTranscriptEntry = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant", "system"]),
  text: Schema.String,
  context: D4BrainContext,
  createdAt: IsoDateTime,
  links: Schema.Array(D4AgentLink),
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
});
export type D4AgentTranscriptEntry = typeof D4AgentTranscriptEntry.Type;
export const D4AgentOpenSession = Schema.Struct({
  context: D4BrainContext,
  threadId: ThreadId,
  providerSessionId: Schema.NullOr(Schema.String),
  lastActivityAt: IsoDateTime,
  inputTokens: NonNegativeInt,
  contextWindow: Schema.NullOr(NonNegativeInt),
});
export const D4AgentReminder = Schema.Struct({
  id: Schema.String,
  context: D4BrainContext,
  text: Schema.String,
  at: IsoDateTime,
});
export type D4AgentReminder = typeof D4AgentReminder.Type;
const HostRoutineTimestamp = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.makeFilter(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
      Number.isFinite(Date.parse(value)),
  ),
);
export const D4HostRoutine = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  context: D4BrainContext,
  source: Schema.Literals(["systemd", "cron"]),
  schedule: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  timeZone: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  enabled: Schema.NullOr(Schema.Boolean),
  nextRunAt: Schema.NullOr(HostRoutineTimestamp),
  lastRunAt: Schema.NullOr(HostRoutineTimestamp),
  lastRunStatus: Schema.String.check(Schema.isMaxLength(200)),
  observedAt: HostRoutineTimestamp,
  capability: Schema.Literal("read-only"),
});
export type D4HostRoutine = typeof D4HostRoutine.Type;
export const D4HostRoutinesState = Schema.Struct({
  status: Schema.Literals(["available", "not-configured", "unavailable"]),
  routines: Schema.Array(D4HostRoutine).check(Schema.isMaxLength(100)),
});
export type D4HostRoutinesState = typeof D4HostRoutinesState.Type;

export const D4AgentState = Schema.Struct({
  waitingThreads: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        title: Schema.String,
        completedAt: IsoDateTime,
      }),
    ),
  ),
  hostRoutines: Schema.optionalKey(D4HostRoutinesState),
  routines: Schema.optionalKey(Schema.Array(D4AgentRoutine)),
  transcript: Schema.optionalKey(Schema.Array(D4AgentTranscriptEntry)),
  chatThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  openSessions: Schema.optionalKey(Schema.Array(D4AgentOpenSession)),
  sessionChangeReason: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["context", "new-session", "resumed", "size"])),
  ),
  memoryProposals: Schema.optionalKey(Schema.Array(D4MemoryProposal)),
  /** All pending proposals in the bound context; `memoryProposals` holds only the first page. */
  memoryProposalCount: Schema.optionalKey(NonNegativeInt),
  otherContextProposalCounts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ context: D4BrainContext, count: NonNegativeInt })),
  ),
  ctoAskInFlight: Schema.optionalKey(Schema.Boolean),
  brainContext: D4BrainContext.pipe(Schema.withDecodingDefault(Effect.succeed("Global"))),
  contextChangedAt: Schema.NullOr(IsoDateTime).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  brainIndexes: Schema.Array(D4BrainIndexStatus).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  threadId: Schema.NullOr(ThreadId),
  projectId: Schema.NullOr(ProjectId),
  modelAvailable: Schema.Boolean,
  unavailableReason: Schema.NullOr(
    Schema.Literals([
      "disabled",
      "model-not-selected",
      "provider-unavailable",
      "model-unavailable",
      "model-mismatch",
      "option-unavailable",
      "sandbox-unavailable",
    ]),
  ),
  actionLog: Schema.Array(D4AgentActionSummary),
  reminders: Schema.optionalKey(Schema.Array(D4AgentReminder)),
  systemHealth: Schema.Array(D4AgentSystemCheck),
  usage: Schema.Array(D4AgentTurnUsage),
});
export type D4AgentState = typeof D4AgentState.Type;
export const D4AgentEnsureThreadResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
});
export const D4AgentIdentity = Schema.NullOr(
  Schema.Struct({
    ...D4AgentEnsureThreadResult.fields,
    latestNoticeAt: Schema.optionalKey(Schema.String),
  }),
);
export type D4AgentIdentity = typeof D4AgentIdentity.Type;
export const D4AgentSendInput = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(16000)),
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  // Request-local worker intent. The server snapshots it with the user message so a later
  // settings change cannot rewrite the worker on a pending proposal.
  taskModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  followUpBehavior: Schema.optionalKey(Schema.Literals(["queue", "steer"])),
  // The context and session the user wrote the message for. The server rejects the send as
  // "stale" when either one changed in the meantime. Both are required; they decode as optional
  // only so a client that omits them gets "client-outdated" instead of a schema error.
  expectedContext: Schema.optionalKey(D4BrainContext),
  expectedThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
}).check(
  Schema.makeFilter(
    (input) => input.text.trim().length > 0 || (input.attachments?.length ?? 0) > 0,
  ),
);
export const D4AgentResolveActionInput = Schema.Struct({
  actionId: Schema.String,
  decision: Schema.Literals(["approve", "deny"]),
  editedText: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16000)),
  ),
  sendOriginal: Schema.optionalKey(Schema.Boolean),
});
export class D4AgentError extends Schema.TaggedError<D4AgentError>()("D4AgentError", {
  reason: Schema.Literals([
    "disabled",
    "model-not-selected",
    "provider-unavailable",
    "model-unavailable",
    "model-mismatch",
    "option-unavailable",
    "sandbox-unavailable",
    "read-only",
    "action-unavailable",
    "request-not-answerable",
    "storage",
    "thread",
    "busy",
    "stale",
    "client-outdated",
    "context",
    "memory-unavailable",
    "cto-unreachable",
    "cto-response",
    "guard-denied",
  ]),
  cause: Schema.optional(Schema.Defect()),
  // One sentence the model can repeat: what was refused and what to do instead.
  detail: Schema.optional(Schema.String),
}) {
  override get message(): string {
    const suffix = this.detail === undefined ? "" : ` ${this.detail}`;
    if (this.reason === "context")
      return `Context operation refused; inspect the selected scope configuration.${suffix}`;
    if (this.reason === "model-mismatch")
      return "This thread's model differs from the Nia model in Settings. Select the configured Nia model in the composer, or change the Nia model in Settings.";
    if (this.reason === "cto-unreachable") return "CTO server unreachable";
    if (this.reason === "stale")
      return "Nia's context or session changed after you wrote this message. Check it, then send again.";
    if (this.reason === "client-outdated") return "Update this app to send messages to Nia.";
    if (this.reason === "guard-denied")
      return "Tool Guard blocked this action and the user can see it. Do not retry it in other words.";
    return `Nia: ${this.reason}.${suffix}`;
  }
}

export type D4AgentSendInput = typeof D4AgentSendInput.Type;
export type D4AgentResolveActionInput = typeof D4AgentResolveActionInput.Type;

export const D4AgentClaimSystemAttentionInput = Schema.Struct({
  reportKey: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  clientId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
});
export type D4AgentClaimSystemAttentionInput = typeof D4AgentClaimSystemAttentionInput.Type;
