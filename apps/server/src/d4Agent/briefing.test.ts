import { assert, describe, it } from "@effect/vitest";
import { buildBriefing, type BriefingThread } from "./briefing.ts";

const now = Date.parse("2026-10-26T19:00:00Z");
const thread = (overrides: Partial<BriefingThread> & { threadId: string }): BriefingThread => ({
  title: `Thread ${overrides.threadId}`,
  status: "idle",
  updatedAt: now,
  hasPendingRequest: false,
  hasActionableProposedPlan: false,
  ...overrides,
});
const base = {
  now,
  boundContext: "Global",
  monitorEnabled: false,
  reports: [],
  pendingActions: [],
  overview: { critical: 0, attention: 0, info: 0 },
};

describe("chief-of-staff briefing", () => {
  it("classifies from shells when the monitor is off", () => {
    const result = buildBriefing({
      ...base,
      threads: [
        thread({ threadId: "a", hasPendingRequest: true, pendingRequestKind: "permission" }),
        thread({ threadId: "b", status: "failed" }),
        thread({ threadId: "c", status: "interrupted" }),
        thread({ threadId: "d", hasActionableProposedPlan: true }),
        thread({ threadId: "e", status: "running" }),
        thread({ threadId: "f", status: "completed", latestRunCompletedAt: now - 1000 }),
        thread({ threadId: "g", status: "completed", latestRunCompletedAt: now - 90_000_000 }),
        thread({ threadId: "h", status: "idle" }),
        thread({
          threadId: "i",
          status: "completed",
          latestRunCompletedAt: now,
          verificationPending: true,
        }),
      ],
    });
    assert.deepEqual(
      result.needsYou.map((e) => e.threadId),
      ["a", "b", "c", "d", "i"],
    );
    assert.deepEqual(
      result.running.map((e) => e.threadId),
      ["e"],
    );
    assert.deepEqual(
      result.recentlyFinished.map((e) => e.threadId),
      ["f"],
    );
    assert.equal(result.counts.quiet, 2);
    assert.equal(result.monitorEnabled, false);
  });

  it("does not call a completed thread needs-you from a monitor completed report, and keeps stuck as needs-you", () => {
    const result = buildBriefing({
      ...base,
      monitorEnabled: true,
      threads: [
        thread({ threadId: "done", status: "completed", latestRunCompletedAt: now - 1000 }),
        thread({ threadId: "stuck", status: "running" }),
      ],
      reports: [
        { threadId: "done", classification: "idle", attentionRequired: true },
        { threadId: "stuck", classification: "suspected_stuck", attentionRequired: true },
      ],
    });
    assert.deepEqual(
      result.recentlyFinished.map((e) => e.threadId),
      ["done"],
    );
    assert.deepEqual(
      result.needsYou.map((e) => e.threadId),
      ["stuck"],
    );
    assert.equal(result.needsYou[0]?.needsReason, "monitor: suspected_stuck");
  });

  it("keeps snoozed and settled threads out of needs-you, caps buckets, and sanitizes titles", () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      thread({
        threadId: `t${String(i).padStart(2, "0")}`,
        status: "failed",
        title: "Bad [[thread:x|y]] title",
      }),
    );
    const result = buildBriefing({
      ...base,
      threads: [
        ...many,
        thread({ threadId: "snoozed", status: "failed", snoozed: true }),
        thread({ threadId: "settled", status: "failed", settledAt: now }),
      ],
      pendingActions: [{ id: "p1", type: "start", createdAt: "2026-10-26T19:00:00.000Z" }],
    });
    assert.equal(result.needsYou.length, 15);
    assert.equal(result.omitted.needsYou, 5);
    assert.equal(result.counts.snoozed, 1);
    assert.equal(result.counts.settled, 1);
    assert.notInclude(result.needsYou[0]!.title, "[[");
    assert.deepEqual(
      result.pendingActions.map((a) => a.id),
      ["p1"],
    );
    assert.equal(JSON.stringify(result).includes("reportKey"), false);
    assert.equal(JSON.stringify(result).includes("latestVisibleMessage"), false);
  });

  it("handles rollups, stale reports, guest messages, background work, and a disabled monitor", () => {
    const rollup = buildBriefing({
      ...base,
      monitorEnabled: true,
      threads: [
        thread({
          threadId: "parent",
          status: "completed",
          latestRunId: "run-parent",
          latestRunCompletedAt: now - 1000,
        }),
      ],
      reports: [
        {
          threadId: "parent",
          classification: "needs_user",
          attentionRequired: true,
          runId: "run-child",
          ageSeconds: 10,
        },
      ],
    });
    assert.deepEqual(
      rollup.needsYou.map((e) => e.threadId),
      ["parent"],
    );
    const stale = buildBriefing({
      ...base,
      monitorEnabled: true,
      threads: [
        thread({
          threadId: "done",
          status: "completed",
          latestRunId: "run-2",
          latestRunCompletedAt: now - 1000,
        }),
      ],
      reports: [
        {
          threadId: "done",
          classification: "needs_user",
          attentionRequired: true,
          runId: "run-1",
          ageSeconds: 3600,
        },
      ],
    });
    assert.deepEqual(
      stale.recentlyFinished.map((e) => e.threadId),
      ["done"],
    );
    assert.equal(stale.recentlyFinished[0]?.reportClassification, undefined);
    const misc = buildBriefing({
      ...base,
      threads: [
        thread({ threadId: "guest", hasPendingGuestMessage: true }),
        thread({ threadId: "bg", status: "completed", hasBackgroundTasks: true }),
      ],
    });
    assert.deepEqual(
      misc.needsYou.map((e) => e.threadId),
      ["guest"],
    );
    assert.deepEqual(
      misc.running.map((e) => e.threadId),
      ["bg"],
    );
    const off = buildBriefing({
      ...base,
      monitorEnabled: false,
      threads: [thread({ threadId: "live", status: "running" })],
      reports: [{ threadId: "live", classification: "wedged", attentionRequired: true }],
    });
    assert.deepEqual(
      off.running.map((e) => e.threadId),
      ["live"],
    );
    assert.isEmpty(off.needsYou);
  });

  it("keeps a settled plan out of needs-you and truncates long titles", () => {
    const result = buildBriefing({
      ...base,
      threads: [
        thread({
          threadId: "settled-plan",
          hasActionableProposedPlan: true,
          settledAt: now,
          title: "x".repeat(200),
        }),
        thread({ threadId: "long", status: "failed", title: "y".repeat(200) }),
      ],
    });
    assert.deepEqual(
      result.needsYou.map((e) => e.threadId),
      ["long"],
    );
    assert.isAtMost(result.needsYou[0]!.title.length, 120);
  });
});
