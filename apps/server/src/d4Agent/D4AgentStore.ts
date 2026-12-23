import { OverviewItem } from "./overview.ts";
import { NanoWatch } from "./nanoWatch.ts";
import { ChatAttachment } from "@d4research/contracts/chatAttachment";
import {
  D4AgentActionRecord,
  type D4AgentIdentity,
  D4AgentRoutine,
  D4HostRoutine,
  type D4HostRoutinesState,
  D4AgentTranscriptEntry,
  D4AgentOpenSession,
  D4BrainContext,
  D4AgentTaskMode,
  D4AgentError,
  D4AgentTurnUsage,
  D4AgentSystemCheck,
} from "@d4research/contracts/d4Agent";
import {
  IsoDateTime,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@d4research/contracts/baseSchemas";
import { ModelSelection } from "@d4research/contracts/modelSelection";
import { randomUuidV4 } from "@d4research/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ServerConfig from "../config.ts";
import * as HostProcess from "@d4research/shared/HostProcess";

const isD4AgentError = Schema.is(D4AgentError);

export const StoredSession = Schema.Struct({
  ...D4AgentOpenSession.fields,
  scopeHash: Schema.String,
  seedSummary: Schema.optionalKey(Schema.String),
});
export type StoredSession = typeof StoredSession.Type;
export const StoredAgentThread = Schema.Struct({
  nanoWatch: Schema.optionalKey(NanoWatch),
  stallAlert: Schema.optionalKey(Schema.String),
  threadId: ThreadId,
  projectId: ProjectId,
  context: D4BrainContext,
  actionId: Schema.String,
  // Older tasks have no approved checks. They remain available for manual review.
  mode: Schema.optionalKey(D4AgentTaskMode),
  criteria: Schema.optionalKey(Schema.String),
  verificationCwd: Schema.optionalKey(Schema.String),
  assessment: Schema.optionalKey(
    Schema.Struct({
      runId: RunId,
      claim: Schema.NullOr(Schema.Literals(["completed", "failed", "blocked", "needs-input"])),
      verified: Schema.Boolean,
      settlementRejected: Schema.optionalKey(Schema.Boolean),
      checks: Schema.Array(
        Schema.Struct({
          status: Schema.Literals(["passed", "missing", "failed", "manual"]),
          ordinal: Schema.optionalKey(Schema.Number),
        }),
      ),
    }),
  ),
  reportedAt: Schema.NullOr(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  undoDisabled: Schema.Boolean,
  pipelineId: Schema.optionalKey(Schema.String),
  pipelineHash: Schema.optionalKey(Schema.String),
  scopeHash: Schema.optionalKey(Schema.String),
  // Set while the task has no active run, pending request, or background work.
  settledAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
// The approved scope of a task thread. Kept apart from the bounded monitoring record so a settled
// task that monitoring forgot can still run follow-up turns in the scope it was approved for.
export const StoredTaskScope = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  context: D4BrainContext,
  pipelineId: Schema.optionalKey(Schema.String),
  pipelineHash: Schema.optionalKey(Schema.String),
  scopeHash: Schema.optionalKey(Schema.String),
});
export const StoredState = Schema.Struct({
  routines: Schema.optionalKey(Schema.Array(D4AgentRoutine)),
  overviewItems: Schema.optionalKey(Schema.Array(OverviewItem)),
  // Overview identity -> when the model last judged it and at which severity.
  overviewJudged: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        at: Schema.Number,
        severity: Schema.Literals(["info", "attention", "critical"]),
      }),
    ),
  ),
  overviewJudgements: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        context: D4BrainContext,
        scopeHash: Schema.String,
        messageId: Schema.String,
        items: Schema.Array(OverviewItem),
      }),
    ),
  ),
  // The heartbeat whose model reply is still awaited; its list is posted if the run gives none.
  overviewHeartbeat: Schema.optionalKey(
    Schema.Struct({ threadId: ThreadId, messageId: Schema.String, list: Schema.String }),
  ),
  taskFollowups: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        context: D4BrainContext,
        scopeHash: Schema.String,
        threadId: ThreadId,
        runId: Schema.optionalKey(RunId),
        title: Schema.String,
        result: Schema.String,
      }),
    ),
  ),
  overviewSources: Schema.optionalKey(Schema.Array(Schema.String)),
  overviewHeartbeatAt: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  overviewCtoCheckedAt: Schema.optionalKey(Schema.Number),
  overviewCollectedAt: Schema.optionalKey(Schema.Number),
  // Initial backlog to suppress. Older versions also recorded reminders they posted to chat.
  forgottenReported: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Struct({ runId: Schema.String, at: Schema.Number })),
  ),
  // `inbox:<source>:<key>` -> when that announced inbox item was posted.
  announcedInboxKeys: Schema.optionalKey(Schema.Record(Schema.String, IsoDateTime)),
  // The same id -> the Overview revision that post carried; a later revision goes to the heartbeat.
  announcedInboxRevisions: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  pendingRetirements: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        providerSessionId: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  userMessages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        messageId: Schema.String,
        text: Schema.String,
        // Optional only for migration. Every newly accepted user request stores an explicit
        // nullable snapshot so a later default cannot acquire or replace its worker intent.
        taskModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
      }),
    ),
  ),
  agentThreads: Schema.optionalKey(Schema.Array(StoredAgentThread)),
  reminders: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        context: D4BrainContext,
        text: Schema.String,
        at: IsoDateTime,
      }),
    ),
  ),
  // Usage-limit failures and burning quota windows Nia already handled, each until it may repeat.
  limitAlerts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ key: Schema.String, until: Schema.Number })),
  ),
  // Scheduled tasks Nia created; it may cancel only these.
  scheduledTasks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ taskId: ScheduledTaskId, context: D4BrainContext })),
  ),
  taskScopes: Schema.optionalKey(Schema.Array(StoredTaskScope)),
  sessions: Schema.optionalKey(Schema.Array(StoredSession)),
  chatThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  transcript: Schema.optionalKey(Schema.Array(D4AgentTranscriptEntry)),
  rotation: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        threadId: ThreadId,
        context: D4BrainContext,
        messageId: Schema.String,
        pendingText: Schema.String,
        pendingAttachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
        pendingTaskModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
        pendingFollowUpBehavior: Schema.optionalKey(Schema.Literals(["queue", "steer"])),
        requestedAt: IsoDateTime,
        heartbeat: Schema.optionalKey(Schema.Boolean),
        // Stable identity of the pending message, reused by every delivery retry.
        deliveryId: Schema.optionalKey(Schema.String),
        // Reserved before claiming uploads, or when the summary outcome is decided.
        targetThreadId: Schema.optionalKey(ThreadId),
        seedSummary: Schema.optionalKey(Schema.String),
        notice: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  lastUserText: Schema.optionalKey(Schema.String),
  sessionChangeReason: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["context", "new-session", "resumed", "size"])),
  ),
  retiringProviderSessionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  retiringThreadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  brainContext: D4BrainContext.pipe(Schema.withDecodingDefault(Effect.succeed("Global"))),
  contextChangedAt: Schema.NullOr(IsoDateTime).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  contextScopeHash: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  bindings: Schema.Array(
    Schema.Struct({ sessionId: Schema.String, threadId: ThreadId, context: D4BrainContext }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  identityReady: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  automaticActions: Schema.Array(
    Schema.Struct({ scope: Schema.String, target: Schema.String, at: Schema.Number }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  threadId: Schema.NullOr(ThreadId),
  projectId: Schema.NullOr(ProjectId),
  actions: Schema.Array(D4AgentActionRecord),
  usage: Schema.Array(D4AgentTurnUsage),
  usageCursor: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  systemEpisodes: Schema.Array(
    Schema.Struct({ check: D4AgentSystemCheck, since: Schema.Number, baseline: Schema.Boolean }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  systemClaims: Schema.Array(
    Schema.Struct({ reportKey: Schema.String, clientId: Schema.String, at: Schema.Number }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  heartbeatAt: Schema.Number,
  heartbeatKeys: Schema.Array(Schema.String),
});
export type StoredState = typeof StoredState.Type;

export function agentIdentity(state: StoredState): D4AgentIdentity {
  const threadId =
    state.identityReady && state.threadId !== null ? state.threadId : state.chatThreadIds?.at(-1);
  if (!threadId || state.projectId === null) return null;
  // Only what asks for the user marks Nia unread; task reports and archiving stay in History.
  const latestNoticeAt = state.transcript?.findLast(
    (entry) =>
      entry.role === "system" &&
      entry.context === state.brainContext &&
      /^(?:action-created|inbox):/.test(entry.id),
  )?.createdAt;
  return { threadId, projectId: state.projectId, ...(latestNoticeAt ? { latestNoticeAt } : {}) };
}

const decodeStoredState = Schema.decodeUnknownEffect(StoredState);
// Nia memory proposals were removed. Drop their stored cards first, or one old card would fail
// the whole decode and quarantine every other piece of Nia state.
const dropRemovedActions = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null || !("actions" in value)) return value;
  const { actions } = value;
  if (!Array.isArray(actions)) return value;
  return {
    ...value,
    actions: actions.filter((record: unknown) => {
      const action =
        typeof record === "object" && record !== null && "action" in record
          ? record.action
          : undefined;
      return !(
        typeof action === "object" &&
        action !== null &&
        "type" in action &&
        action.type === "memory-propose"
      );
    }),
  };
};
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeState = (content: string) =>
  decodeJson(content).pipe(Effect.map(dropRemovedActions), Effect.flatMap(decodeStoredState));
const encodeState = Schema.encodeEffect(Schema.fromJsonString(StoredState));
const empty: StoredState = {
  retiringThreadId: null,
  brainContext: "Global",
  contextChangedAt: null,
  contextScopeHash: null,
  bindings: [],
  identityReady: false,
  automaticActions: [],
  threadId: null,
  projectId: null,
  actions: [],
  usage: [],
  usageCursor: "",
  heartbeatAt: 0,
  heartbeatKeys: [],
  systemEpisodes: [],
  systemClaims: [],
};
export function ctoPreview(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  const bytes = new TextEncoder().encode(text);
  return bytes.length <= 4096
    ? text
    : new TextDecoder().decode(bytes.slice(0, 4080), { stream: true }) + "… [truncated]";
}

// Active tasks are bounded at admission. Only the newest settled tasks keep their monitoring
// record. Their approved scope stays in taskScopes, so follow-up turns keep working.
const SETTLED_AGENT_THREAD_LIMIT = 1000;
// A task beyond this many newer ones loses its scope and its turns are refused (fail closed).
const TASK_SCOPE_LIMIT = 20_000;
function scopeOf(entry: typeof StoredAgentThread.Type): typeof StoredTaskScope.Type {
  return {
    threadId: entry.threadId,
    projectId: entry.projectId,
    context: entry.context,
    ...(entry.pipelineId !== undefined ? { pipelineId: entry.pipelineId } : {}),
    ...(entry.pipelineHash !== undefined ? { pipelineHash: entry.pipelineHash } : {}),
    ...(entry.scopeHash !== undefined ? { scopeHash: entry.scopeHash } : {}),
  };
}
// Every monitored task has its scope recorded; a monitoring record wins over an older scope.
function boundTaskScopes(state: StoredState): ReadonlyArray<typeof StoredTaskScope.Type> {
  const monitored = new Map((state.agentThreads ?? []).map((entry) => [entry.threadId, entry]));
  const scopes = (state.taskScopes ?? []).filter((entry) => !monitored.has(entry.threadId));
  return [...scopes, ...[...monitored.values()].map(scopeOf)].slice(-TASK_SCOPE_LIMIT);
}

/** Removes a task's approved scope as well as its monitoring record (failed creation, deletion). */
export function revokeTasks(state: StoredState, threadIds: ReadonlySet<ThreadId>): StoredState {
  return {
    ...state,
    agentThreads: (state.agentThreads ?? []).filter((entry) => !threadIds.has(entry.threadId)),
    taskScopes: (state.taskScopes ?? []).filter((entry) => !threadIds.has(entry.threadId)),
  };
}
function boundAgentThreads(
  entries: ReadonlyArray<typeof StoredAgentThread.Type>,
): ReadonlyArray<typeof StoredAgentThread.Type> {
  let settled = 0;
  return entries
    .toReversed()
    .filter((entry) => entry.settledAt == null || ++settled <= SETTLED_AGENT_THREAD_LIMIT)
    .toReversed();
}

export function boundStoredState(state: StoredState, now: number): StoredState {
  const ctoIds = new Set(
    state.actions
      .filter((a) => a.action.type === "cto-ask" && a.result !== undefined)
      .slice(-10)
      .map((a) => a.id),
  );
  let completed = 0;
  const actions = state.actions
    .filter(
      (action) =>
        action.action.type !== "auto-archive" ||
        now - Date.parse(action.createdAt) < 30 * 86_400_000,
    )
    .toReversed()
    .filter((action) => action.status === "pending" || ++completed <= 200)
    .toReversed();
  return {
    ...state,
    userMessages: (state.userMessages ?? []).slice(-200),
    sessions: (state.sessions ?? [])
      .filter(
        (entry, index, all) =>
          all.findLastIndex((other) => other.context === entry.context) === index,
      )
      .slice(-4),
    chatThreadIds: (state.chatThreadIds ?? []).slice(-256),
    agentThreads: boundAgentThreads(state.agentThreads ?? []),
    taskScopes: boundTaskScopes(state),
    transcript: (state.transcript ?? []).slice(-200),
    bindings: state.bindings
      .filter(
        (binding) =>
          binding.threadId === state.threadId ||
          state.sessions?.some((session) => session.threadId === binding.threadId),
      )
      .slice(-16),
    actions: actions.map((action) => {
      if (action.action.type !== "cto-ask" || action.result === undefined) return action;
      const { result, ...without } = action;
      return ctoIds.has(action.id) ? { ...without, result: ctoPreview(result) } : without;
    }),
  };
}

const decodeHostRoutines = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      routines: Schema.Array(D4HostRoutine).check(
        Schema.isMaxLength(100),
        Schema.makeFilter(
          (entries) => new Set(entries.map((entry) => entry.id)).size === entries.length,
        ),
      ),
    }),
  ),
);
const HOST_ROUTINES_BYTE_LIMIT = 65_536;

export class D4AgentStore extends Context.Service<
  D4AgentStore,
  {
    readonly workspace: string;
    /** The user's home directory; workspace remains the private Nia state root. */
    readonly homeDirectory?: string;
    readonly readHostRoutines?: () => Effect.Effect<D4HostRoutinesState>;
    readonly get: Effect.Effect<StoredState>;
    readonly identityChanges?: Stream.Stream<D4AgentIdentity>;
    readonly update: (
      change: (state: StoredState) => StoredState,
    ) => Effect.Effect<StoredState, D4AgentError>;
  }
>()("d4research/d4Agent/D4AgentStore") {}

export const layer = Layer.effect(
  D4AgentStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(config.stateDir, "d4-agent");
    const statePath = path.join(directory, "state.json");
    const lock = yield* Semaphore.make(1);
    const initial = yield* fs.readFileString(statePath).pipe(
      Effect.flatMap((content) =>
        decodeState(content).pipe(
          Effect.catch(() =>
            Effect.gen(function* () {
              const quarantinePath = `${statePath}.corrupt-${yield* Clock.currentTimeMillis}-${yield* randomUuidV4}`;
              yield* fs.rename(statePath, quarantinePath);
              yield* Effect.logWarning("d4 Agent state was invalid; quarantined and reset", {
                quarantinePath,
              });
              return empty;
            }),
          ),
        ),
      ),
      Effect.catch((cause) =>
        cause._tag === "PlatformError" && cause.reason._tag === "NotFound"
          ? Effect.succeed(empty)
          : Effect.fail(new D4AgentError({ reason: "storage", cause })),
      ),
    );
    const loadedAt = yield* Clock.currentTimeMillis;
    const state = yield* Ref.make<StoredState>(
      boundStoredState(
        {
          ...initial,
          actions: initial.actions.map((action) =>
            action.action.type === "cto-ask" && action.result === "Asked, answer will be posted."
              ? {
                  ...action,
                  status: "failed",
                  result: "CTO question interrupted by server restart; no automatic retry.",
                }
              : action.status === "approved"
                ? // It may have run before the server stopped. Report that honestly
                  // instead of offering it again or claiming it ran.
                  {
                    ...action,
                    status: "interrupted",
                    failure:
                      "The server stopped while this action was running, so it may or may not have taken effect. Check its target before asking Nia to draft it again.",
                  }
                : action,
          ),
        },
        loadedAt,
      ),
    );
    const identity = yield* SubscriptionRef.make(agentIdentity(yield* Ref.get(state)));
    let persisted = yield* encodeState(initial);
    return D4AgentStore.of({
      workspace: path.join(directory, "workspace"),
      homeDirectory: yield* HostProcess.HomeDirectory,
      get: Ref.get(state),
      identityChanges: SubscriptionRef.changes(identity),
      readHostRoutines: Effect.fn("D4AgentStore.readHostRoutines")(() =>
        Effect.scoped(
          Effect.gen(function* () {
            const filePath = path.join(directory, "host-routines.json");
            const before = yield* fs.stat(filePath);
            if (before.type !== "File" || before.size > BigInt(HOST_ROUTINES_BYTE_LIMIT))
              return { status: "unavailable" as const, routines: [] };
            const file = yield* fs.open(filePath, { flag: "r", noFollow: true });
            const info = yield* file.stat;
            if (info.type !== "File" || info.size > BigInt(HOST_ROUTINES_BYTE_LIMIT))
              return { status: "unavailable" as const, routines: [] };
            // Read at most one byte beyond the limit even if the file grows after stat.
            const bytes = new Uint8Array(HOST_ROUTINES_BYTE_LIMIT + 1);
            let length = 0;
            while (length < bytes.length) {
              const count = Number(yield* file.read(bytes.subarray(length)));
              if (count === 0) break;
              length += count;
            }
            if (length > HOST_ROUTINES_BYTE_LIMIT)
              return { status: "unavailable" as const, routines: [] };
            const content = yield* Effect.try({
              try: () =>
                new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
              catch: (cause) => new D4AgentError({ reason: "context", cause }),
            });
            const decoded = yield* decodeHostRoutines(content);
            return { status: "available" as const, routines: decoded.routines };
          }),
        ).pipe(
          Effect.catch((cause) =>
            Effect.succeed({
              status:
                "_tag" in cause &&
                cause._tag === "PlatformError" &&
                cause.reason._tag === "NotFound"
                  ? ("not-configured" as const)
                  : ("unavailable" as const),
              routines: [],
            }),
          ),
        ),
      ),
      update: Effect.fn("D4AgentStore.update")((change) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            const now = yield* Clock.currentTimeMillis;
            const next = yield* Effect.try({
              try: () => boundStoredState(change(current), now),
              catch: (cause) =>
                isD4AgentError(cause) ? cause : new D4AgentError({ reason: "storage", cause }),
            });
            const encoded = yield* encodeState(next);
            if (encoded === persisted) return current;
            yield* fs.makeDirectory(directory, { recursive: true });
            yield* fs.writeFileString(`${statePath}.tmp`, encoded, {
              mode: 0o600,
            });
            // Publish the identity and in-memory state with the committed rename. Never
            // queue transcripts or wake clients for unrelated writes.
            const before = agentIdentity(current);
            const after = agentIdentity(next);
            yield* Effect.uninterruptible(
              Effect.gen(function* () {
                yield* fs.rename(`${statePath}.tmp`, statePath);
                yield* Ref.set(state, next);
                persisted = encoded;
                if (
                  before?.threadId !== after?.threadId ||
                  before?.projectId !== after?.projectId ||
                  before?.latestNoticeAt !== after?.latestNoticeAt
                ) {
                  yield* SubscriptionRef.set(identity, after);
                }
              }),
            );
            return next;
          }).pipe(
            Effect.mapError((cause) =>
              isD4AgentError(cause) ? cause : new D4AgentError({ reason: "storage", cause }),
            ),
          ),
        ),
      ),
    });
  }),
);
