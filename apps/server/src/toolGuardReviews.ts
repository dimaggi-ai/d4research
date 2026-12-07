import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as HostProcess from "@d4research/shared/HostProcess";

import * as ServerConfig from "./config.ts";
import { managedToolGuardPaths } from "./toolGuardLifecycle.ts";

/**
 * Escalations that Tool Guard Core's -escalation-reviewer judged, read from the
 * hash-chained audit log. Core writes the review into the record of the call
 * (deep_eval_result), so this view shows exactly what the chain holds. The log
 * stores no command text; a row names the rule, the agent and the score.
 */

/** Bytes read from the end of the audit log. The live log grows by about 0.7 MB a day. */
const TOOL_GUARD_REVIEW_TAIL_BYTES = 4 * 1024 * 1024;
const TOOL_GUARD_REVIEW_LIMIT = 200;

export interface ToolGuardReview {
  readonly timestamp: string;
  readonly agentId: string;
  readonly toolName: string;
  readonly rules: ReadonlyArray<string>;
  /** What the harness was told: allowed, escalated (asked) or denied. */
  readonly actionTaken: string;
  readonly status: string;
  readonly reviewDecision: string;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly model: string;
  readonly promptVersion: string;
  readonly promptSha256: string;
  readonly elapsedMs: number;
  readonly errorClass: string;
  /** True when an allow reached a harness that cannot show an approval dialog. */
  readonly noDialog: boolean;
}

export interface ToolGuardReviewSummary {
  readonly escalations: number;
  readonly reviewed: number;
  readonly cleared: number;
  readonly kept: number;
  readonly failed: number;
  readonly clearedWithoutDialog: number;
  readonly firstTimestamp: string | null;
  readonly lastTimestamp: string | null;
}

export interface ToolGuardReviewLog {
  readonly available: boolean;
  readonly logPath: string;
  readonly partial: boolean;
  readonly summary: ToolGuardReviewSummary;
  readonly reviews: ReadonlyArray<ToolGuardReview>;
}

/** Agent ids the managed wrapper gives harnesses that cannot show a dialog. */
const NO_DIALOG_AGENT_SUFFIX = "-no-dialog";

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function escalatingRules(record: JsonRecord): ReadonlyArray<string> {
  const applied = Array.isArray(record.applied_rule_results) ? record.applied_rule_results : [];
  const source =
    applied.length > 0 ? applied : Array.isArray(record.rule_results) ? record.rule_results : [];
  return source
    .filter(isRecord)
    .filter((rule) => rule.matched === true && rule.effect === "escalate")
    .map((rule) => str(rule.rule_id))
    .filter((id) => id.length > 0);
}

/**
 * Parses audit JSONL. `partial` drops the first line, which a tail read can
 * start in the middle of.
 */
export function parseToolGuardReviews(
  text: string,
  options: { readonly partial: boolean; readonly limit?: number },
): Omit<ToolGuardReviewLog, "available" | "logPath"> {
  const lines = text.split("\n");
  if (options.partial) lines.shift();
  const reviews: Array<ToolGuardReview> = [];
  let escalations = 0;
  let firstTimestamp: string | null = null;
  let lastTimestamp: string | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record)) continue;
    const timestamp = str(record.timestamp);
    if (timestamp) {
      firstTimestamp ??= timestamp;
      lastTimestamp = timestamp;
    }
    if (record.decision !== "escalated") continue;
    escalations += 1;
    const review = record.deep_eval_result;
    if (!isRecord(review)) continue;
    const agentId = str(record.agent_id);
    const actionTaken = str(record.action_taken);
    reviews.push({
      timestamp,
      agentId,
      toolName: str(record.tool_name),
      rules: escalatingRules(record),
      actionTaken,
      status: str(review.status),
      reviewDecision: str(review.decision) || "escalate",
      score: num(review.reported_confidence),
      maxScore: num(review.confidence_threshold),
      model: str(review.model),
      promptVersion: str(review.prompt_template_version),
      promptSha256: str(review.prompt_sha256),
      elapsedMs: num(review.elapsed_ms) ?? 0,
      errorClass: str(review.error_class),
      noDialog: agentId.endsWith(NO_DIALOG_AGENT_SUFFIX),
    });
  }
  const cleared = reviews.filter((review) => review.reviewDecision === "allow");
  const summary: ToolGuardReviewSummary = {
    escalations,
    reviewed: reviews.length,
    cleared: cleared.length,
    kept: reviews.filter((review) => review.reviewDecision !== "allow" && review.status === "ok")
      .length,
    failed: reviews.filter((review) => review.status !== "ok").length,
    clearedWithoutDialog: cleared.filter((review) => review.noDialog).length,
    firstTimestamp,
    lastTimestamp,
  };
  const limit = options.limit ?? TOOL_GUARD_REVIEW_LIMIT;
  return { partial: options.partial, summary, reviews: reviews.slice(-limit).reverse() };
}

const EMPTY_SUMMARY: ToolGuardReviewSummary = {
  escalations: 0,
  reviewed: 0,
  cleared: 0,
  kept: 0,
  failed: 0,
  clearedWithoutDialog: 0,
  firstTimestamp: null,
  lastTimestamp: null,
};

export const readToolGuardReviews = Effect.fn("readToolGuardReviews")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const managed = managedToolGuardPaths(config.stateDir, path, platform);
  const logPath = path.join(managed.root, "audit", "decisions.jsonl");
  const empty: ToolGuardReviewLog = {
    available: false,
    logPath,
    partial: false,
    summary: EMPTY_SUMMARY,
    reviews: [],
  };
  if (!(yield* fileSystem.exists(logPath).pipe(Effect.orElseSucceed(() => false)))) return empty;
  return yield* Effect.gen(function* () {
    const file = yield* fileSystem.open(logPath, { flag: "r" });
    const info = yield* file.stat;
    const limit = BigInt(TOOL_GUARD_REVIEW_TAIL_BYTES);
    const offset = info.size > limit ? info.size - limit : 0n;
    const size = Number(info.size - offset);
    const bytes = Option.getOrElse(
      yield* file.readAlloc(size, { position: offset }),
      () => new Uint8Array(),
    );
    const text = new TextDecoder("utf-8").decode(bytes);
    return { available: true, logPath, ...parseToolGuardReviews(text, { partial: offset > 0n }) };
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => empty),
  );
});
