import * as DateTime from "effect/DateTime";
import { cleanOverviewText } from "./overview.ts";

// Deterministic chief-of-staff briefing over scoped thread shells. No message bodies, no
// monitor report keys, no lastError text: only metadata Nia may report without reading a tail.
export type BriefingThread = {
  readonly threadId: string;
  readonly title: string;
  readonly status: string;
  readonly projectId?: string;
  readonly context?: string;
  readonly updatedAt: number;
  readonly latestRunCompletedAt?: number | null;
  readonly latestRunId?: string | null;
  readonly hasPendingRequest: boolean;
  readonly verificationPending?: boolean;
  readonly pendingRequestKind?: string | null;
  readonly hasActionableProposedPlan: boolean;
  readonly hasBackgroundTasks?: boolean;
  readonly hasPendingGuestMessage?: boolean;
  readonly settledAt?: number | null;
  /** Effective snooze (ThreadSettlementService.isSnoozed), computed by the caller. */
  readonly snoozed?: boolean;
};
export type BriefingReport = {
  readonly threadId: string;
  readonly classification: string;
  readonly attentionRequired: boolean;
  readonly runId?: string | null;
  readonly ageSeconds?: number;
};
export type BriefingPendingAction = {
  readonly id: string;
  readonly type: string;
  readonly createdAt: string;
};
export type BriefingInput = {
  readonly now: number;
  readonly boundContext: string;
  readonly monitorEnabled: boolean;
  readonly threads: ReadonlyArray<BriefingThread>;
  readonly reports: ReadonlyArray<BriefingReport>;
  readonly pendingActions: ReadonlyArray<BriefingPendingAction>;
  readonly overview: {
    readonly critical: number;
    readonly attention: number;
    readonly info: number;
  };
};
const NEEDS_YOU_LIMIT = 15;
const RUNNING_LIMIT = 15;
const FINISHED_LIMIT = 10;
const PENDING_LIMIT = 10;
const DAY_MS = 86_400_000;
const LIVE = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const TERMINAL_BAD = new Set(["failed", "interrupted", "cancelled"]);
const MONITOR_NEEDS_YOU = new Set(["needs_user", "suspected_stuck", "wedged", "failed", "limited"]);
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const entry = (thread: BriefingThread, needsReason?: string, report?: BriefingReport) => ({
  threadId: thread.threadId,
  title: cleanOverviewText(thread.title, 120),
  status: thread.status,
  ...(thread.context === undefined ? {} : { context: thread.context }),
  ...(thread.projectId === undefined ? {} : { projectId: thread.projectId }),
  ...(needsReason === undefined ? {} : { needsReason }),
  ...(report === undefined ? {} : { reportClassification: report.classification }),
  updatedAt: iso(thread.updatedAt),
});
const STALE_REPORT_SECONDS = 120;
export function buildBriefing(input: BriefingInput) {
  const byReport = new Map(input.reports.map((report) => [report.threadId, report]));
  // A fresh report whose runId differs from the parent shell is a subagent rollup; an old one
  // is a stale pre-completion report from the sweep lag. Neither may label another bucket.
  const currentReport = (thread: BriefingThread): BriefingReport | undefined => {
    if (!input.monitorEnabled) return undefined;
    const report = byReport.get(thread.threadId);
    if (report === undefined) return undefined;
    if (
      report.runId != null &&
      thread.latestRunId != null &&
      report.runId !== thread.latestRunId &&
      (report.ageSeconds ?? 0) > STALE_REPORT_SECONDS
    )
      return undefined;
    return report;
  };
  const needsYou: ReturnType<typeof entry>[] = [];
  const running: ReturnType<typeof entry>[] = [];
  const recentlyFinished: ReturnType<typeof entry>[] = [];
  let quietCount = 0;
  let snoozedCount = 0;
  let settledCount = 0;
  const sorted = [...input.threads].sort(
    (a, b) => b.updatedAt - a.updatedAt || a.threadId.localeCompare(b.threadId),
  );
  for (const thread of sorted) {
    const settled = thread.settledAt != null;
    // counts.settled is a facet over all buckets, not a bucket of its own.
    if (settled) settledCount += 1;
    if (thread.snoozed === true) {
      snoozedCount += 1;
      continue;
    }
    const report = currentReport(thread);
    if (thread.hasPendingRequest) {
      needsYou.push(
        entry(thread, `awaiting your answer (${thread.pendingRequestKind ?? "request"})`, report),
      );
      continue;
    }
    if (
      thread.verificationPending &&
      !settled &&
      !LIVE.has(thread.status) &&
      !thread.hasBackgroundTasks
    ) {
      needsYou.push(entry(thread, "verification", report));
      continue;
    }
    if (thread.hasPendingGuestMessage === true && !settled) {
      needsYou.push(entry(thread, "guest message waiting to be sent", report));
      continue;
    }
    if (thread.hasActionableProposedPlan && !settled) {
      needsYou.push(entry(thread, "plan ready for your review", report));
      continue;
    }
    if (TERMINAL_BAD.has(thread.status) && !settled) {
      needsYou.push(entry(thread, `run ${thread.status}`, report));
      continue;
    }
    if (
      report !== undefined &&
      report.attentionRequired &&
      MONITOR_NEEDS_YOU.has(report.classification) &&
      !settled &&
      // Stuck/wedged only describe a live run; on a terminal shell they are sweep lag.
      (!["suspected_stuck", "wedged"].includes(report.classification) || LIVE.has(thread.status))
    ) {
      needsYou.push(entry(thread, `monitor: ${report.classification}`, report));
      continue;
    }
    if (LIVE.has(thread.status) || thread.hasBackgroundTasks === true) {
      running.push(entry(thread, undefined, report));
      continue;
    }
    if (
      thread.status === "completed" &&
      thread.latestRunCompletedAt != null &&
      input.now - thread.latestRunCompletedAt < DAY_MS &&
      thread.latestRunCompletedAt <= input.now
    ) {
      recentlyFinished.push(entry(thread, undefined, report));
      continue;
    }
    quietCount += 1;
  }
  const pending = [...input.pendingActions]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    .slice(0, PENDING_LIMIT)
    .map((action) => ({
      id: action.id,
      type: action.type,
      createdAt: action.createdAt,
    }));
  return {
    generatedAt: iso(input.now),
    boundContext: input.boundContext,
    monitorEnabled: input.monitorEnabled,
    counts: {
      needsYou: needsYou.length,
      running: running.length,
      recentlyFinished: recentlyFinished.length,
      quiet: quietCount,
      snoozed: snoozedCount,
      settled: settledCount,
      pendingActions: input.pendingActions.length,
      totalThreads: input.threads.length,
    },
    needsYou: needsYou.slice(0, NEEDS_YOU_LIMIT),
    running: running.slice(0, RUNNING_LIMIT),
    recentlyFinished: recentlyFinished.slice(0, FINISHED_LIMIT),
    pendingActions: pending,
    overview: input.overview,
    omitted: {
      needsYou: Math.max(0, needsYou.length - NEEDS_YOU_LIMIT),
      running: Math.max(0, running.length - RUNNING_LIMIT),
      recentlyFinished: Math.max(0, recentlyFinished.length - FINISHED_LIMIT),
      pendingActions: Math.max(0, input.pendingActions.length - PENDING_LIMIT),
    },
  };
}
export type D4Briefing = ReturnType<typeof buildBriefing>;
