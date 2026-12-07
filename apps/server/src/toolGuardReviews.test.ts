import { describe, expect, it } from "vite-plus/test";

import { parseToolGuardReviews } from "./toolGuardReviews.ts";

const escalated = (overrides: Record<string, unknown>) =>
  JSON.stringify({
    timestamp: "2026-12-06T10:00:00Z",
    agent_id: "t3research-local",
    tool_name: "Bash",
    decision: "escalated",
    action_taken: "escalated",
    applied_rule_results: [
      { rule_id: "shell-destructive", matched: true, effect: "escalate" },
      { rule_id: "shell-read", matched: true, effect: "allow" },
    ],
    ...overrides,
  });

const review = (overrides: Record<string, unknown>) => ({
  status: "ok",
  model: "drex-max-v1",
  prompt_template_version: "t3r-review-v1",
  prompt_sha256: "abc",
  confidence_threshold: 0.1,
  reported_confidence: 0.03,
  decision: "allow",
  elapsed_ms: 310,
  downgrade_applied: true,
  ...overrides,
});

describe("parseToolGuardReviews", () => {
  it("summarizes cleared, kept and failed reviews, newest first", () => {
    const text = [
      JSON.stringify({ timestamp: "2026-12-06T09:00:00Z", decision: "allowed" }),
      escalated({ timestamp: "2026-12-06T09:30:00Z" }),
      escalated({
        timestamp: "2026-12-06T10:00:00Z",
        action_taken: "allowed",
        deep_eval_result: review({}),
      }),
      escalated({
        timestamp: "2026-12-06T10:05:00Z",
        agent_id: "t3research-local-no-dialog",
        action_taken: "allowed",
        deep_eval_result: review({ reported_confidence: 0.05 }),
      }),
      escalated({
        timestamp: "2026-12-06T10:10:00Z",
        deep_eval_result: review({ reported_confidence: 0.6, decision: "escalate" }),
      }),
      escalated({
        timestamp: "2026-12-06T10:15:00Z",
        deep_eval_result: review({
          status: "timeout",
          reported_confidence: 0,
          decision: "escalate",
          error_class: "timeout",
        }),
      }),
      "not json",
      "",
    ].join("\n");

    const result = parseToolGuardReviews(text, { partial: false });

    expect(result.summary).toEqual({
      escalations: 5,
      reviewed: 4,
      cleared: 2,
      kept: 1,
      failed: 1,
      clearedWithoutDialog: 1,
      firstTimestamp: "2026-12-06T09:00:00Z",
      lastTimestamp: "2026-12-06T10:15:00Z",
    });
    expect(result.reviews.map((row) => row.timestamp)).toEqual([
      "2026-12-06T10:15:00Z",
      "2026-12-06T10:10:00Z",
      "2026-12-06T10:05:00Z",
      "2026-12-06T10:00:00Z",
    ]);
    expect(result.reviews[2]).toMatchObject({
      agentId: "t3research-local-no-dialog",
      noDialog: true,
      rules: ["shell-destructive"],
      score: 0.05,
      maxScore: 0.1,
      model: "drex-max-v1",
      actionTaken: "allowed",
    });
    expect(result.reviews[0]).toMatchObject({ status: "timeout", errorClass: "timeout" });
  });

  it("drops the first line of a partial read and applies the limit", () => {
    const text = [
      '"deep_eval_result":{"status":"ok"}}',
      escalated({ timestamp: "a", deep_eval_result: review({}) }),
      escalated({ timestamp: "b", deep_eval_result: review({}) }),
      escalated({ timestamp: "c", deep_eval_result: review({}) }),
    ].join("\n");

    const result = parseToolGuardReviews(text, { partial: true, limit: 2 });

    expect(result.partial).toBe(true);
    expect(result.summary.reviewed).toBe(3);
    expect(result.reviews.map((row) => row.timestamp)).toEqual(["c", "b"]);
  });
});
