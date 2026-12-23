import * as Schema from "effect/Schema";
// oxlint-disable effecttsgo/node-builtin-import -- Hash persisted request identity without retaining additional prompt content.
import * as NodeCrypto from "node:crypto";
import { validateAgentTaskScope } from "../../../d4Agent/D4AgentTaskScope.ts";
import { D4AgentStore } from "../../../d4Agent/D4AgentStore.ts";
import { readGitProof, refreshWatchLimits, watchRouteChain } from "../../../d4Agent/nanoChecks.ts";
import {
  nanoPipeline,
  watchRoutes,
  watchEvidence,
  hasPlanEvidence,
  watchDecision,
  reserveCloud,
  finishCloud,
  watchStatus,
} from "../../../d4Agent/nanoWatch.ts";
import { resolveNotesFolder } from "./notes.ts";
import * as FileSystem from "effect/FileSystem";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { RunId, ThreadId } from "@d4research/contracts/baseSchemas";
import { canStartProviderTurn, type ServerProvider } from "@d4research/contracts/server";
import type { CanonicalRequestType } from "@d4research/contracts/providerRuntime";
import type { ChatAttachment } from "@d4research/contracts/chatAttachment";
import {
  type PipelineTargetPolicy,
  RESEARCH_DELEGATION_BUDGET_PER_TURN,
  type ResearchPromptFile,
  type ServerSettings,
} from "@d4research/contracts/settings";
import { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { RuntimeMode } from "@d4research/contracts/providerPolicy";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { resolveResearchDelegateTimeoutMillis } from "../../researchDelegateTiming.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import { ProviderAdapterRegistryV2 } from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import { runEphemeralProviderV2 } from "../../../provider/EphemeralProviderV2.ts";
import { ProviderRegistry } from "../../../provider/ProviderRegistry.ts";
import { deriveDevProviderCandidates, findDevScenario } from "@d4research/shared/devPipeline";
import {
  deriveResearchProviderCandidatesFromProviders,
  findResearchScenario,
  parsePipelineFallbackDirectives,
  resolveResearchDirective,
} from "@d4research/shared/researchPipeline";
import { ResearchDelegationBudget } from "./budget.ts";
import {
  budgetRunId,
  type DelegationOutcome,
  inheritedBudget,
  readResearchLedger,
  readRunArtifact,
  recordDelegationOutcome,
  resolveResearchRunDirectory,
  type ResearchLedgerEntry,
} from "./runArtifacts.ts";
import { resumeContextFor } from "@d4research/shared/pipelineRunResume";
import {
  ResearchArtifactReadError,
  type ResearchArtifactReadInput,
  ResearchDelegateError,
  type ResearchDelegateInput,
  type ResearchDelegateOutput,
  ResearchToolkit,
} from "./tools.ts";

/** Keeps a failure reason readable in a tool result without dumping a stack. */
const CAUSE_DETAIL_MAX_CHARS = 400;
const encodeRequestIdentity = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function describeCause(cause: Cause.Cause<unknown>): string {
  // `squash` yields the typed failure when there is one and the defect
  // otherwise, so a spawn-level crash reports its real message.
  const squashed: unknown = Cause.squash(cause);
  const message =
    squashed instanceof Error
      ? squashed.message
      : typeof squashed === "string"
        ? squashed
        : Cause.pretty(cause);
  const trimmed = message.trim() || "unknown error";
  return trimmed.length > CAUSE_DETAIL_MAX_CHARS
    ? `${trimmed.slice(0, CAUSE_DETAIL_MAX_CHARS)}…`
    : trimmed;
}

/** Distinguishes a blown deadline from a crashed delegate for the run state. */
export function isTimeoutCause(cause: Cause.Cause<unknown>): boolean {
  const squashed: unknown = Cause.squash(cause);
  return (
    (typeof squashed === "object" &&
      squashed !== null &&
      (squashed as { _tag?: unknown })._tag === "TimeoutError") ||
    (squashed instanceof Error && /timeout|timed out/i.test(squashed.message))
  );
}

// Bound long search and aggregation turns; the environment override avoids a rebuild.
const DELEGATE_TURN_TIMEOUT_MILLIS = resolveResearchDelegateTimeoutMillis(); // 30 min by default
/** Starting a session can lag on a cold cloud endpoint; give it real room. */
const DELEGATE_START_TIMEOUT_MILLIS = 180_000;
// Bound warm-up separately. If it times out, fail delegation before sending the real prompt.
const DELEGATE_WARMUP_TIMEOUT_MILLIS = 360_000;
/** Cap what flows back into the orchestrator context per delegation. */
const DELEGATE_MAX_OUTPUT_CHARS = 24_000;
/** Delegates advise only; write operations must remain provider-gated. */
export const DELEGATE_RUNTIME_MODE: RuntimeMode = "approval-required";

/**
 * Headless delegates cannot surface an approval prompt to the orchestrating
 * user, and provider request events do not expose a path we can validate.
 * Decline every request until the adapter contract carries a normalized path;
 * session-wide approval of an unvalidated read would expose arbitrary files.
 */
export function delegateApprovalDecision(_requestType: CanonicalRequestType): "decline" {
  return "decline";
}

export function buildDelegateThreadId(nowMs: number, entropy: string): ThreadId {
  return ThreadId.make(`research-delegate-${nowMs}-${entropy}`);
}

/** Minimal thread shape the settle loop needs; every adapter's snapshot fits. */
export interface DelegateThreadSnapshot {
  readonly turns: ReadonlyArray<{ readonly items: ReadonlyArray<unknown> }>;
}

// Wait for nonempty text stable across stableReads polls, bounded by maxAttempts.
// Without a provider completion signal, a long pause after a preamble can look settled.
export const settleDelegateThread = <E, R, E2 = never, R2 = never>(input: {
  readonly readThread: Effect.Effect<DelegateThreadSnapshot, E, R>;
  readonly turnsBefore: number;
  readonly maxAttempts: number;
  readonly stableReads: number;
  readonly pollDelay: Effect.Effect<void>;
  // Keep waiting while the provider reports busy, within the outer timeout.
  // An absent or failing signal falls back to text stability.
  readonly isBusy?: Effect.Effect<boolean, E2, R2>;
}): Effect.Effect<DelegateThreadSnapshot, E | E2, R | R2> => {
  const loop: (
    attemptsLeft: number,
    lastLength: number,
    stableCount: number,
  ) => Effect.Effect<DelegateThreadSnapshot, E | E2, R | R2> = Effect.fn("handlers.loop")(
    function* (attemptsLeft: number, lastLength: number, stableCount: number) {
      const thread = yield* input.readThread;
      const busy = input.isBusy === undefined ? false : yield* input.isBusy;
      const hasNewTurn = thread.turns.length > input.turnsBefore;
      const length = extractAssistantText(thread).length;
      const answered = hasNewTurn && length > 0 && !busy;
      const stable = answered && length === lastLength ? stableCount + 1 : 0;
      if ((answered && stable >= input.stableReads) || attemptsLeft <= 0) {
        return thread;
      }
      yield* input.pollDelay;
      return yield* loop(attemptsLeft - 1, length, stable);
    },
  );
  return loop(input.maxAttempts, -1, 0);
};

/**
 * Ollama cloud models (slug suffix ":cloud") execute remotely and cold-start
 * on the first call to a fresh session. Warming them first turns the repeated
 * 240s timeouts into one absorbed load. Local/hosted providers answer from a
 * warm endpoint and are left on the fast path.
 */
export function isColdStartProne(model: string): boolean {
  return model.endsWith(":cloud");
}

// Extract only assistant answers from adapter-specific strings, SDK content blocks,
// and Codex items; exclude echoed user turns and reasoning.
function blockText(block: unknown): string {
  if (typeof block === "string") return block;
  if (block !== null && typeof block === "object") {
    const t = (block as { text?: unknown }).text;
    if (typeof t === "string") return t;
  }
  return "";
}

function itemText(item: unknown): string {
  if (typeof item === "string") return item;
  if (item === null || typeof item !== "object") return "";
  const o = item as { role?: unknown; type?: unknown; text?: unknown; content?: unknown };
  // Codex surfaces the echoed prompt (`userMessage`) and intermediate
  // `reasoning` in the same turn as the answer. Neither is the reply, and both
  // would otherwise be mistaken for it via the fields below.
  if (o.type === "userMessage" || o.type === "reasoning") return "";
  if (o.role === "user") return "";
  if (typeof o.text === "string") return o.text;
  if (typeof o.content === "string") return o.content;
  if (Array.isArray(o.content)) return o.content.map(blockText).join("");
  return "";
}

/** Assistant text of a thread's last turn, empty until that turn produced any. */
export function extractAssistantText(thread: {
  readonly turns: ReadonlyArray<{ readonly items: ReadonlyArray<unknown> }>;
}): string {
  const lastTurn = thread.turns[thread.turns.length - 1];
  if (!lastTurn) return "";
  return lastTurn.items.map(itemText).join("").trim();
}

/**
 * Splits "instanceId:model" on the FIRST colon only — model slugs carry
 * colons of their own (`glm-5.2:cloud`).
 */
export function parseDelegateTarget(
  target: string,
): { readonly instanceId: string; readonly model: string } | null {
  const separator = target.indexOf(":");
  if (separator <= 0 || separator === target.length - 1) return null;
  const instanceId = target.slice(0, separator).trim();
  const model = target.slice(separator + 1).trim();
  if (!instanceId || !model) return null;
  return { instanceId, model };
}

export type DelegateTargetResolution =
  | {
      readonly ok: true;
      readonly requestedTarget: string;
      readonly resolvedTarget: string;
      readonly parsedTarget: { readonly instanceId: string; readonly model: string };
      readonly substituted: boolean;
    }
  | { readonly ok: false; readonly detail: string };

/**
 * Resolve only targets the pipeline explicitly named. "Labeled fallback"
 * means the runtime may select the first ready fallback in the provided list;
 * it never infers that another model is equivalent to the requested one.
 */
export function resolveDelegateTarget(input: {
  readonly target: string;
  readonly fallbackTargets?: ReadonlyArray<string>;
  readonly policy: PipelineTargetPolicy;
  readonly providers: ReadonlyArray<ServerProvider>;
}): DelegateTargetResolution {
  const requested = parseDelegateTarget(input.target);
  if (requested === null) {
    return {
      ok: false,
      detail: `Target "${input.target}" is not "instanceId:model". Use the exact target strings from the pipeline briefing.`,
    };
  }
  const candidates = [
    input.target,
    ...(input.policy === "labeled-fallback" ? (input.fallbackTargets ?? []) : []),
  ];
  for (const [index, target] of candidates.entries()) {
    const parsed = parseDelegateTarget(target);
    if (parsed === null) continue;
    const provider = input.providers.find(
      (entry) => String(entry.instanceId) === parsed.instanceId,
    );
    if (provider === undefined || !canStartProviderTurn(provider)) continue;
    const model = provider.models.find(
      (entry) => entry.slug.toLowerCase() === parsed.model.toLowerCase(),
    )?.slug;
    if (model === undefined) continue;
    const resolvedTarget = `${parsed.instanceId}:${model}`;
    return {
      ok: true,
      requestedTarget: input.target,
      resolvedTarget,
      parsedTarget: { instanceId: parsed.instanceId, model },
      substituted: index > 0,
    };
  }
  const fallbackDetail =
    input.policy === "exact"
      ? "Target policy is Exact; no substitution was attempted."
      : input.fallbackTargets?.length
        ? `None of the explicitly listed fallbacks are ready: ${input.fallbackTargets.join(", ")}.`
        : "No explicit fallback targets were supplied.";
  return {
    ok: false,
    detail: `Requested target "${input.target}" is not ready or does not expose that model. ${fallbackDetail}`,
  };
}

export function resolveAuthoredPipelineFallbackTargets(input: {
  readonly pipelineKind: "research" | "dev";
  readonly scenario: string | undefined;
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ReadonlyArray<string> {
  if (input.scenario === undefined) return [];
  const researchCandidates = deriveResearchProviderCandidatesFromProviders(input.providers);
  const scenario =
    input.pipelineKind === "dev"
      ? findDevScenario(
          input.settings.dev,
          input.scenario,
          deriveDevProviderCandidates(input.providers),
        )
      : findResearchScenario(input.settings.research, input.scenario);
  if (scenario === null) return [];
  return parsePipelineFallbackDirectives(scenario.pipelinePrompt).flatMap((directive) => {
    const resolution = resolveResearchDirective(
      directive,
      researchCandidates,
      scenario.promptFiles,
    );
    return resolution.ok ? [`${resolution.instanceId}:${resolution.model}`] : [];
  });
}

// Scenario prompt files form a disclosure boundary. Unknown scenarios expose no files.
export function listPipelinePromptFiles(
  settings: ServerSettings,
  pipelineKind: "research" | "dev",
  scenarioName: string,
): ReadonlyArray<ResearchPromptFile> {
  const scenarios = pipelineKind === "dev" ? settings.dev.scenarios : settings.research.scenarios;
  const scenario = scenarios.find((candidate) => candidate.name === scenarioName);
  if (scenario) return scenario.promptFiles;
  // Before scenarios exist, the legacy top-level files belong to synthetic default.
  // The first settings write migrates them into a real default scenario.
  if (pipelineKind === "research" && scenarios.length === 0) return settings.research.promptFiles;
  return [];
}

export function findPipelinePromptFile(
  settings: ServerSettings,
  input: {
    readonly pipelineKind: "research" | "dev";
    readonly scenario: string;
    readonly promptFileName: string;
  },
): { readonly content: string; readonly attachedNames: ReadonlyArray<string> } | null {
  const searchable = listPipelinePromptFiles(settings, input.pipelineKind, input.scenario);
  const file = searchable.find((candidate) => candidate.name === input.promptFileName);
  if (!file) return null;
  return {
    content: file.content,
    attachedNames: [...new Set(searchable.map((candidate) => candidate.name))],
  };
}

// Callers authorize capability, fallback, target policy, and prompt-file scope.
// This shared runner charges the budget and reports a settled answer or failure.
export interface BoundedDelegationRequest {
  /** Thread whose workspace the delegate inherits. */
  readonly orchestratorThreadId: ThreadId;
  /** Budget key. One run shares a ceiling across every delegation it makes. */
  readonly runId: string;
  readonly requestedTarget: string;
  readonly resolvedTarget: string;
  readonly substituted: boolean;
  readonly parsedTarget: { readonly instanceId: string; readonly model: string };
  readonly prompt: string;
  /**
   * Images and files the user attached to the turn. Delivered to the delegate
   * exactly as a normal turn delivers them; dropping them silently would let a
   * delegate answer about a screenshot it never saw.
   */
  readonly attachments: ReadonlyArray<ChatAttachment>;
  /**
   * Resolved AFTER the budget charge, deliberately. "Every research_delegate
   * call burns budget" is the loop guard: a model that keeps naming an invalid
   * prompt file must run out of budget rather than retry for free.
   */
  readonly resolvePromptFile: Effect.Effect<
    { readonly name: string; readonly content: string } | null,
    ResearchDelegateError
  >;
  readonly step: string;
  readonly visit: number;
  readonly pollDelay?: Effect.Effect<void>;
  /**
   * The orchestration run making this call. Names the run chain a resumed
   * turn inherits budget from; absent when the turn is unknown.
   */
  readonly orchestratorRunId?: string;
  readonly requireFresh?: boolean;
  /**
   * Pipeline delegations persist every outcome under `research-runs/`.
   * Inline `!provider:model` turns are one-off answers already in the
   * transcript and opt out, so code repositories do not collect them.
   */
  readonly recordArtifacts?: boolean;
}

export const runBoundedDelegation = Effect.fn("runBoundedDelegation")(
  (input: BoundedDelegationRequest) =>
    Effect.gen(function* () {
      const targetLabel = input.substituted
        ? `${input.resolvedTarget} (labeled fallback for ${input.requestedTarget})`
        : input.resolvedTarget;
      const nowMs = yield* Clock.currentTimeMillis;

      // Use the thread workspace so the CLI loads that project's agent scope; unresolved threads use the default cwd.
      const projections = yield* ProjectionStoreV2;
      const projects = yield* ProjectStoreV2;
      const orchestrator = yield* projections
        .getThread(input.orchestratorThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      const project = orchestrator
        ? yield* projects
            .getShell(orchestrator.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
        : Option.none();
      const delegateCwd =
        orchestrator?.worktreePath ??
        (Option.isSome(project) ? project.value.workspaceRoot : undefined);
      // Artifacts sit beside the files pipelines already write under the
      // project root, so a worktree cleanup cannot delete a run's record.
      const artifactRoot = Option.isSome(project) ? project.value.workspaceRoot : delegateCwd;
      const runDirectory =
        input.recordArtifacts === false || artifactRoot === undefined
          ? null
          : yield* resolveResearchRunDirectory(artifactRoot, input.orchestratorThreadId, true).pipe(
              Effect.mapError(
                () =>
                  // oxlint-disable-next-line t3code/require-error-cause -- tool failure is encoded to the agent; the detail says what failed
                  new ResearchDelegateError({
                    detail:
                      "Could not bind research artifact storage. Check server folder permissions.",
                    failureKind: "error",
                  }),
              ),
            );

      const settingsService = yield* ServerSettingsService;
      const notesSettings = yield* settingsService.getSettings.pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- tool failure is encoded to the agent; the detail says what failed
            new ResearchDelegateError({
              detail: "Could not read Notes settings.",
              failureKind: "error",
            }),
        ),
      );
      const notesFolder = resolveNotesFolder(notesSettings.research.notesFolder);
      let partialText = "";
      let checkpointChars = 0;
      let persistenceFailed = false;
      let requestHash: string | undefined;
      const resolvePromptFile = yield* Effect.cached(input.resolvePromptFile);
      const identifyRequest = Effect.gen(function* () {
        const promptFile = yield* resolvePromptFile;
        requestHash = NodeCrypto.createHash("sha256")
          .update(
            encodeRequestIdentity({
              prompt: input.prompt,
              attachments: input.attachments,
              promptFile,
              projectId: Option.isSome(project) ? project.value.id : null,
              delegateCwd,
            }),
          )
          .digest("hex");
      });
      const record = Effect.fn("record")((result: DelegationOutcome["result"]) =>
        Effect.gen(function* () {
          if (runDirectory === null) return;
          const completedAtMs = yield* Clock.currentTimeMillis;
          const entry = yield* recordDelegationOutcome({
            runDirectory,
            ...(Option.isSome(project)
              ? {
                  notes: {
                    folder: notesFolder,
                    projectId: String(project.value.id),
                    threadId: String(input.orchestratorThreadId),
                  },
                }
              : {}),
            outcome: {
              ...(requestHash ? { requestHash } : {}),
              runId: input.runId,
              step: input.step,
              visit: input.visit,
              requestedTarget: input.requestedTarget,
              resolvedTarget: input.resolvedTarget,
              substituted: input.substituted,
              durationMs: Math.max(0, completedAtMs - nowMs),
              completedAtMs,
              result,
            },
          });
          if (entry === null) persistenceFailed = true;
        }),
      );

      // A resumed run continues the interrupted one, so it starts from that
      // run's spend. Best-effort: an unreadable ledger only loses the carry-over.
      const orchestratorRunId = input.orchestratorRunId;
      let completedEvidence: ResearchLedgerEntry | undefined;
      const inherited =
        runDirectory === null || orchestratorRunId === undefined
          ? undefined
          : yield* Effect.gen(function* () {
              const records = yield* projections.getThreadRecords(input.orchestratorThreadId, [
                "runs",
                "messages",
              ]);
              const resume = resumeContextFor({
                runs: records.runs,
                messages: records.messages,
                currentRunId: orchestratorRunId,
              });
              if (resume === null) return undefined;
              const entries = yield* readResearchLedger(runDirectory);
              const chain = new Set(
                resume.chain.map((run) => budgetRunId(input.orchestratorThreadId, run.id)),
              );
              completedEvidence = entries
                .toReversed()
                .find(
                  (entry) =>
                    chain.has(entry.runId) &&
                    entry.outcome === "success" &&
                    entry.step === input.step &&
                    entry.visit === input.visit &&
                    entry.requestedTarget === input.requestedTarget &&
                    entry.resolvedTarget === input.resolvedTarget,
                );
              return inheritedBudget(entries, chain);
            }).pipe(Effect.orElseSucceed(() => undefined));

      if (input.requireFresh) completedEvidence = undefined;
      if (completedEvidence) {
        const identified = yield* identifyRequest.pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        // A failed resolver is cached and goes through the charged failure path below.
        if (!identified || completedEvidence.requestHash !== requestHash)
          completedEvidence = undefined;
      }
      if (completedEvidence && runDirectory !== null) {
        const saved = yield* readRunArtifact({
          runDirectory,
          threadId: input.orchestratorThreadId,
          artifact: completedEvidence.artifact,
          offset: 0,
        }).pipe(
          Effect.mapError(
            () =>
              // oxlint-disable-next-line t3code/require-error-cause -- tool failure is encoded to the agent; the detail says what failed
              new ResearchDelegateError({
                detail:
                  "Saved step evidence is unavailable; restore the step's artifact before continuing.",
                failureKind: "error",
              }),
          ),
        );
        if (!saved.ok)
          return yield* new ResearchDelegateError({ detail: saved.detail, failureKind: "error" });
        const text = saved.text.split("\n---\n").slice(1).join("\n---\n").trimEnd();
        return {
          requestedTarget: input.requestedTarget,
          resolvedTarget: input.resolvedTarget,
          substituted: completedEvidence.substituted,
          target: input.resolvedTarget,
          step: input.step,
          visit: input.visit,
          remainingBudget: Math.max(
            0,
            RESEARCH_DELEGATION_BUDGET_PER_TURN - (inherited?.total ?? 0),
          ),
          durationMs: 0,
          truncated: saved.nextOffset !== null,
          text,
        };
      }

      // The delegate must never be this thread's own session — that is the
      // recursive-delegation door the product contract keeps shut.
      const budget = yield* ResearchDelegationBudget;
      const charge = yield* budget.charge({
        runId: input.runId,
        step: input.step,
        target: input.resolvedTarget,
        ...(inherited === undefined ? {} : { inherited }),
      });
      if (!charge.ok) {
        const detail = charge.reason ?? "Delegation budget exhausted.";
        yield* record({ ok: false, detail, failureKind: "budget" });
        return yield* new ResearchDelegateError({
          detail,
          budgetExhausted: true,
          failureKind: "budget",
        });
      }

      // Provider text arrives per chunk; the delegation span already covers it.
      const onAssistantText = Effect.fnUntraced(function* (text: string) {
        partialText = text;
        // Persist the first output and each further 4 KiB. Failure flushes the tail.
        if (!text || (checkpointChars > 0 && text.length - checkpointChars < 4096)) return;
        checkpointChars = text.length;
        yield* record({
          ok: false,
          detail: "Provider output is incomplete.",
          failureKind: "partial",
          partialText: text,
        });
      });
      const text = yield* identifyRequest.pipe(
        Effect.andThen(
          delegate(
            { ...input, resolvePromptFile },
            {
              nowMs,
              delegateCwd,
              targetLabel,
              onAssistantText,
            },
          ),
        ),
        Effect.onInterrupt(() =>
          record({
            ok: false,
            detail: "Provider step was interrupted. The output may be incomplete.",
            failureKind: "partial",
            partialText,
          }),
        ),
        Effect.tapError((error) =>
          record({
            ok: false,
            detail: "Provider step failed. The output may be incomplete.",
            failureKind: error.failureKind ?? "error",
            partialText,
          }),
        ),
      );
      const truncated = text.length > DELEGATE_MAX_OUTPUT_CHARS;
      yield* record({ ok: true, text, truncated });
      if (persistenceFailed)
        return yield* new ResearchDelegateError({
          detail:
            "Research artifact could not be saved. Check project folder permissions before continuing.",
          failureKind: "error",
        });
      const completedMs = yield* Clock.currentTimeMillis;
      return {
        requestedTarget: input.requestedTarget,
        resolvedTarget: input.resolvedTarget,
        substituted: input.substituted,
        target: input.resolvedTarget,
        step: input.step,
        visit: input.visit,
        remainingBudget: charge.remaining,
        durationMs: Math.max(0, completedMs - nowMs),
        truncated,
        text: truncated ? text.slice(0, DELEGATE_MAX_OUTPUT_CHARS) : text,
      };
    }),
);

/** Runs one already-charged delegation and returns the delegate's full answer. */
const delegate = Effect.fn("delegate")(
  (
    input: BoundedDelegationRequest,
    context: {
      readonly nowMs: number;
      readonly delegateCwd: string | undefined;
      readonly targetLabel: string;
      readonly onAssistantText: (
        text: string,
      ) => Effect.Effect<void, never, FileSystem.FileSystem | Path.Path>;
    },
  ) =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const parsedTarget = input.parsedTarget;
      const { nowMs, delegateCwd, targetLabel } = context;
      const promptFile = yield* input.resolvePromptFile;

      const registry = yield* ProviderAdapterRegistryV2;
      const instanceId = ProviderInstanceId.make(parsedTarget.instanceId);
      const adapter = yield* registry.get(instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new ResearchDelegateError({
              detail: `Provider "${parsedTarget.instanceId}" unavailable: ${cause.message}`,
            }),
        ),
      );

      const turnInput = [
        ...(promptFile !== null
          ? [`--- PROMPT FILE: ${promptFile.name} ---`, promptFile.content, ""]
          : []),
        input.prompt,
      ].join("\n");

      const modelSelection = { instanceId, model: parsedTarget.model };
      const entropy = yield* random.uuidV4();
      const threadId = buildDelegateThreadId(nowMs, entropy);

      const text = yield* runEphemeralProviderV2({
        adapter,
        onAssistantText: context.onAssistantText,
        threadId,
        modelSelection,
        cwd: delegateCwd ?? process.cwd(),
        startTimeoutMillis: DELEGATE_START_TIMEOUT_MILLIS,
        prompts: [
          ...(isColdStartProne(parsedTarget.model)
            ? [
                {
                  text: "Reply with the single word: OK",
                  timeoutMillis: DELEGATE_WARMUP_TIMEOUT_MILLIS,
                },
              ]
            : []),
          {
            text: turnInput,
            attachments: input.attachments,
            timeoutMillis: DELEGATE_TURN_TIMEOUT_MILLIS,
          },
        ],
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause as Cause.Cause<never>)
            : Effect.fail(
                new ResearchDelegateError({
                  detail: `Delegate turn on ${targetLabel} failed: ${describeCause(cause)}`,
                  failureKind: isTimeoutCause(cause) ? "timeout" : "error",
                }),
              ),
        ),
      );

      if (!text) {
        return yield* new ResearchDelegateError({
          detail: `Empty response from ${targetLabel}. Report the step as failed rather than inventing its answer.`,
          failureKind: "empty",
        });
      }
      return text;
    }),
);

export const makeResearchDelegateHandler =
  (options?: { readonly pollDelay?: Effect.Effect<void> }) => (input: ResearchDelegateInput) =>
    Effect.gen(function* () {
      const invocationScope = yield* McpInvocationContext.McpInvocationContext;
      const invocation = yield* McpInvocationContext.requireThreadScope(
        invocationScope,
        "delegate_task",
      ).pipe(
        Effect.mapError(
          (cause) =>
            new ResearchDelegateError({ detail: cause.message, failureKind: "authorization" }),
        ),
      );
      if (!invocation.capabilities.has("research")) {
        return yield* new ResearchDelegateError({
          detail: "This provider session is not allowed to delegate research.",
          failureKind: "authorization",
        });
      }
      const settingsService = yield* ServerSettingsService;
      const settings = yield* settingsService.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new ResearchDelegateError({ detail: `Could not read settings: ${String(cause)}` }),
        ),
      );
      const scope = yield* validateAgentTaskScope(
        invocation.thread.threadId,
        settings.d4Agent,
        `${input.pipelineKind ?? "research"}:${input.scenario ?? ""}`,
        settings,
      ).pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- tool failure is encoded to the agent; the detail says what failed
            new ResearchDelegateError({
              detail: "Context operation refused; inspect the selected scope configuration.",
              failureKind: "authorization",
            }),
        ),
      );
      const providerRegistry = yield* ProviderRegistry;
      const providers = yield* providerRegistry.getProviders;
      const authoredFallbackTargets = resolveAuthoredPipelineFallbackTargets({
        pipelineKind: input.pipelineKind ?? "research",
        scenario: input.scenario,
        settings,
        providers,
      });
      const unauthorizedFallback = input.fallbackTargets?.find(
        (target) =>
          !authoredFallbackTargets.some(
            (authorized) => authorized.toLowerCase() === target.toLowerCase(),
          ),
      );
      if (unauthorizedFallback !== undefined) {
        return yield* new ResearchDelegateError({
          detail: `Fallback target "${unauthorizedFallback}" is not labeled FALLBACK in the ${input.pipelineKind ?? "research"} pipeline scenario. No substitution was attempted.`,
          failureKind: "authorization",
        });
      }
      const watched = scope?.pipelineId === nanoPipeline;
      const scenarioPrompt = watched
        ? (settings.dev.scenarios.find((s) => s.name === input.scenario)?.pipelinePrompt ?? "")
        : "";
      const approvedRoute =
        !watched ||
        (!input.fallbackTargets?.length &&
          watchRoutes(scenarioPrompt)?.get(input.step) === input.target);
      let chain: readonly string[] = [input.target];
      let current = providers;
      if (watched && approvedRoute) {
        const policy = settings.pipelineTargetPolicy;
        yield* refreshWatchLimits(
          providerRegistry,
          scenarioPrompt,
          [[input.step, input.target]],
          policy,
        );
        current = yield* providerRegistry.getProviders;
        chain = watchRouteChain(
          scenarioPrompt,
          input.step,
          input.target,
          current,
          policy,
          yield* Clock.currentTimeMillis,
        );
      }
      const selected = chain[0];
      if (!selected || !approvedRoute)
        return yield* new ResearchDelegateError({
          detail:
            "No eligible approved Nano route. Check the role, account readiness and subscription limits.",
          failureKind: "authorization",
        });
      const targetResolution = resolveDelegateTarget({
        target: selected,
        ...(input.fallbackTargets === undefined ? {} : { fallbackTargets: input.fallbackTargets }),
        policy: settings.pipelineTargetPolicy,
        providers: current,
      });
      if (!targetResolution.ok) {
        return yield* new ResearchDelegateError({
          detail: targetResolution.detail,
          failureKind: "start",
        });
      }

      // Deferred so the budget is charged first: an invalid prompt-file
      // argument must still cost the model a delegation.
      const resolvePromptFile = Effect.gen(function* () {
        if (input.promptFileName === undefined) return null;
        const pipelineKind = input.pipelineKind ?? "research";
        // `scenario` is what scopes the lookup, so a missing one cannot fall
        // back to searching every scenario — that would hand this run the
        // prompt files of pipelines it is not part of. Refuse and say why.
        if (input.scenario === undefined) {
          return yield* new ResearchDelegateError({
            detail: `Prompt file "${input.promptFileName}" needs the scenario it is attached to. Pass "scenario" exactly as the briefing states it.`,
          });
        }
        const file = findPipelinePromptFile(settings, {
          pipelineKind,
          scenario: input.scenario,
          promptFileName: input.promptFileName,
        });
        if (file === null) {
          const attached = listPipelinePromptFiles(settings, pipelineKind, input.scenario).map(
            (entry) => entry.name,
          );
          return yield* new ResearchDelegateError({
            detail: `Prompt file "${input.promptFileName}" is not attached to the "${input.scenario}" ${pipelineKind} pipeline. Attached: ${
              [...new Set(attached)].join(", ") || "none"
            }.`,
          });
        }
        return { name: input.promptFileName, content: file.content };
      });

      const reserveWatch = Effect.fn("ResearchDelegate.reserveWatch")(function* () {
        if (scope?.pipelineId !== nanoPipeline) return null;
        const { threadId, turnId } = invocation.thread;
        let waiting = "";
        const error = () =>
          new ResearchDelegateError({
            detail:
              "Nano watcher requires the approved cloud target and next checkpoint in an active run." +
              waiting,
            failureKind: "authorization",
          });
        if (
          !turnId ||
          targetResolution.substituted ||
          input.step === "worker" ||
          targetResolution.resolvedTarget !== selected ||
          input.promptFileName !== undefined
        )
          return yield* error();
        const service = yield* Effect.serviceOption(D4AgentStore);
        if (Option.isNone(service)) return yield* error();
        const store = service.value;
        const pending = yield* (yield* SecureRandom.SecureRandom).uuidV4();
        const prior = (yield* store.get).agentThreads?.find((entry) => entry.threadId === threadId);
        const reservation = reserveCloud(
          prior?.nanoWatch,
          turnId,
          input.step,
          pending,
          input.visit,
        );
        if (prior?.nanoWatch?.runId === turnId)
          waiting = ` The watcher is at step ${prior.nanoWatch.next}, visit ${(prior.nanoWatch.visits?.[prior.nanoWatch.next] ?? 0) + 1}.`;
        if (!reservation || !prior) return yield* error();
        const checkpoint = reservation.state;
        let evidenceOrdinal = checkpoint.evidenceOrdinal;
        let proof = checkpoint.gitProof;
        if (["review", "tests", "validate"].includes(input.step)) {
          if (!hasPlanEvidence(checkpoint, input.prompt))
            return yield* new ResearchDelegateError({
              detail: `Include exactly ${checkpoint.plan?.length ?? 0} rows, one Pn DONE | evidence row per approved item, in order and without repeats.${waiting} Correct the prompt and call it again. No recovery is needed.`,
              failureKind: "authorization",
            });
          const records = yield* (yield* ProjectionStoreV2)
            .getThreadRecords(threadId, ["turnItems", "runs", "nodes"], {
              runIds: [RunId.make(turnId)],
              turnItemRunId: RunId.make(turnId),
              turnItemTypes: ["command_execution", "file_change"],
            })
            .pipe(Effect.mapError(error));
          const root = records.runs.find((run) => String(run.id) === String(turnId))?.rootNodeId;
          if (!root) return yield* error();
          const nodes = new Set<string>([root]);
          for (const node of records.nodes)
            if (String(node.runId) === String(turnId) && node.rootNodeId === root)
              nodes.add(node.id);
          const shell = yield* (yield* ProjectionStoreV2)
            .getThreadShell(threadId)
            .pipe(Effect.mapError(error));
          if (
            !shell ||
            shell.projectId !== scope.projectId ||
            String(shell.activeRunId) !== String(turnId)
          )
            return yield* error();
          const project = yield* (yield* ProjectStoreV2)
            .getShell(shell.projectId)
            .pipe(Effect.mapError(error));
          const cwd =
            shell.worktreePath ??
            (Option.isSome(project) ? project.value.workspaceRoot : undefined);
          const ordinal = watchEvidence(
            records.turnItems,
            turnId,
            threadId,
            checkpoint,
            cwd,
            nodes,
            yield* Clock.currentTimeMillis,
          );
          if (
            ordinal < 0 ||
            // A newer clean run is fine after review: the Git proof below rejects changed files.
            (input.step !== "review" &&
              (evidenceOrdinal === undefined || ordinal < evidenceOrdinal)) ||
            (input.step === "review" && evidenceOrdinal !== undefined && ordinal <= evidenceOrdinal)
          )
            return yield* new ResearchDelegateError({
              detail: `The plan commands must be the last commands run, each with exit 0 and exactly as the plan writes them. Append nothing: "; echo $?" or a pipe hides the exit code. Another command or an edit after them voids the evidence.${waiting} This call did not use a visit. Run the commands again. If you edited a file after review passed, call recover first and repeat review.`,
              failureKind: "authorization",
            });
          const current = cwd ? yield* readGitProof(cwd) : null;
          if (!current || (input.step !== "review" && current !== proof))
            return yield* new ResearchDelegateError({
              detail:
                "Git verification failed or workspace changed since review. Inspect git diff --check HEAD, then recover and retest.",
              failureKind: "authorization",
            });
          proof = current;
          evidenceOrdinal = ordinal;
        }
        const saved = yield* store
          .update((state) => ({
            ...state,
            agentThreads: (state.agentThreads ?? []).map((entry) =>
              entry.threadId === threadId &&
              entry.pipelineHash === scope.pipelineHash &&
              entry.pipelineId === nanoPipeline &&
              !entry.undoDisabled &&
              entry.nanoWatch?.runId === prior.nanoWatch?.runId &&
              entry.nanoWatch?.calls === prior.nanoWatch?.calls &&
              entry.nanoWatch?.pending === prior.nanoWatch?.pending
                ? {
                    ...entry,
                    nanoWatch: {
                      ...checkpoint,
                      ...(proof && { gitProof: proof }),
                      ...(evidenceOrdinal !== undefined && { evidenceOrdinal }),
                    },
                  }
                : entry,
            ),
          }))
          .pipe(Effect.mapError(error));
        if (!saved.agentThreads?.some((entry) => entry.nanoWatch?.pending === pending))
          return yield* error();
        const decision =
          input.step === "validate"
            ? yield* watchDecision(checkpoint).pipe(
                Effect.onInterrupt(() =>
                  store
                    .update((state) => ({
                      ...state,
                      agentThreads: (state.agentThreads ?? []).map((entry) =>
                        entry.nanoWatch?.pending === pending
                          ? { ...entry, nanoWatch: finishCloud(entry.nanoWatch, "", true, 0) }
                          : entry,
                      ),
                    }))
                    .pipe(Effect.ignore),
                ),
              )
            : undefined;
        return {
          closing: reservation.closing,
          instruction: (target: string) =>
            [
              reservation.instruction,
              "Stage " + input.step + " visit " + input.visit + " on " + target,
              proof &&
                "Server Git fingerprint " +
                  proof +
                  ". Compare the supplied evidence against the plan. The fingerprint proves continuity only.",
              ...(checkpoint.plan ?? []),
              decision,
            ]
              .filter(Boolean)
              .join("\n"),
          finish: (text: string, truncated: boolean) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((at) =>
                store
                  .update((state) => ({
                    ...state,
                    agentThreads: (state.agentThreads ?? []).map((entry) =>
                      entry.threadId === threadId && entry.nanoWatch?.pending === pending
                        ? {
                            ...entry,
                            nanoWatch: finishCloud(
                              { ...entry.nanoWatch, ...(decision && { decision }) },
                              text,
                              truncated,
                              at,
                            ),
                          }
                        : entry,
                    ),
                  }))
                  .pipe(
                    Effect.mapError(error),
                    Effect.map((state) => {
                      const after = state.agentThreads?.find(
                        (entry) => entry.threadId === threadId,
                      )?.nanoWatch;
                      return after && after.runId === turnId && !after.pending
                        ? watchStatus(checkpoint, after)
                        : "Stopped. The watcher state is missing. Finish with Outcome: blocked.";
                    }),
                  ),
              ),
            ),
        };
      });
      const watch = yield* reserveWatch();
      const attempt = (resolution: typeof targetResolution) =>
        runBoundedDelegation({
          requireFresh: watch !== null,
          orchestratorThreadId: invocation.thread.threadId,
          // One orchestrator turn is one run. Without a turn id the provider
          // session plus its issue time is the next-best run identity.
          runId: `${String(invocation.thread.threadId)}:${String(
            invocation.thread.turnId ??
              `${invocation.thread.providerSessionId}:${invocation.issuedAt}`,
          )}`,
          requestedTarget: watched ? input.target : resolution.requestedTarget,
          resolvedTarget: resolution.resolvedTarget,
          substituted: watched
            ? resolution.resolvedTarget !== input.target
            : resolution.substituted,
          parsedTarget: resolution.parsedTarget,
          prompt: watch
            ? watch.instruction(resolution.resolvedTarget) +
              "\n\n" +
              input.prompt +
              "\n\n" +
              watch.closing
            : input.prompt,
          // The MCP tool takes a text prompt only; a pipeline step has no
          // attachments of its own.
          attachments: [],
          resolvePromptFile,
          step: input.step,
          visit: input.visit,
          ...(options?.pollDelay === undefined ? {} : { pollDelay: options.pollDelay }),
          ...(invocation.thread.turnId == null
            ? {}
            : { orchestratorRunId: String(invocation.thread.turnId) }),
        });
      // A watched step moves to the next approved account when a call fails outright. A timeout
      // stops the step, because every further account could wait just as long.
      const attemptChain = (
        resolution: typeof targetResolution,
        rest: readonly string[],
      ): ReturnType<typeof attempt> =>
        attempt(resolution).pipe(
          Effect.catchTags({
            ResearchDelegateError: (error) => {
              const [next, ...later] = rest;
              if (
                watch === null ||
                next === undefined ||
                !["start", "error", "empty"].includes(error.failureKind ?? "")
              )
                return Effect.fail(error);
              const following = resolveDelegateTarget({
                target: next,
                policy: settings.pipelineTargetPolicy,
                providers: current,
              });
              return following.ok ? attemptChain(following, later) : Effect.fail(error);
            },
          }),
        );
      return yield* attemptChain(targetResolution, chain.slice(1)).pipe(
        Effect.flatMap((result) =>
          watch
            ? watch
                .finish(result.text, result.truncated)
                .pipe(Effect.map((watcher) => ({ ...result, watcher })))
            : Effect.succeed<ResearchDelegateOutput>(result),
        ),
        Effect.tapError(() => watch?.finish("", true) ?? Effect.void),
        Effect.onInterrupt(() => watch?.finish("", true).pipe(Effect.ignore) ?? Effect.void),
      );
    });

const researchArtifactReadHandler = Effect.fn("researchArtifactReadHandler")(
  (input: ResearchArtifactReadInput) =>
    Effect.gen(function* () {
      const invocationScope = yield* McpInvocationContext.McpInvocationContext;
      const invocation = yield* McpInvocationContext.requireThreadScope(
        invocationScope,
        "research_artifact_read",
      ).pipe(Effect.mapError((cause) => new ResearchArtifactReadError({ detail: cause.message })));
      const threadId = invocation.thread.threadId;
      const projections = yield* ProjectionStoreV2;
      const projects = yield* ProjectStoreV2;
      const thread = yield* projections.getThread(threadId).pipe(Effect.orElseSucceed(() => null));
      const project = thread
        ? yield* projects.getShell(thread.projectId).pipe(Effect.orElseSucceed(() => Option.none()))
        : Option.none();
      const root = Option.isSome(project) ? project.value.workspaceRoot : thread?.worktreePath;
      if (root === undefined || root === null) {
        return yield* new ResearchArtifactReadError({
          detail: "This thread has no workspace, so it has no saved step artifacts.",
        });
      }
      const result = yield* readRunArtifact({
        runDirectory: yield* resolveResearchRunDirectory(root, threadId).pipe(
          Effect.mapError(
            () =>
              // oxlint-disable-next-line t3code/require-error-cause -- tool failure is encoded to the agent; the detail says what failed
              new ResearchArtifactReadError({
                detail: "Could not locate this thread's saved artifacts.",
              }),
          ),
        ),
        artifact: input.artifact,
        threadId,
        offset: input.offset ?? 0,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ResearchArtifactReadError({ detail: `Could not read artifact: ${cause.message}` }),
        ),
      );
      if (!result.ok) return yield* new ResearchArtifactReadError({ detail: result.detail });
      const { ok: _ok, ...output } = result;
      return output;
    }),
);

const handlers = {
  research_delegate: makeResearchDelegateHandler(),
  research_artifact_read: researchArtifactReadHandler,
} satisfies Parameters<typeof ResearchToolkit.toLayer>[0];

export const ResearchToolkitHandlersLive = ResearchToolkit.toLayer(handlers);
