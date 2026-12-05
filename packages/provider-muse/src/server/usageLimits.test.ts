import { describe, expect, it } from "@effect/vitest";

import type { MuseSubscriptionUsage } from "./protocol.ts";
import {
  isMuseUsageLimitFailure,
  museUsageJsonToLimits,
  museUsageLimitResetAt,
} from "./usageLimits.ts";

const usage = {
  observedAtMs: 1791447762610,
  tier: "tier-1",
  window: { usedPercent: 0, windowDurationMins: 300, resetsAtMs: 1791465557000 },
  weekly: { usedPercent: 5, resetsAtMs: 1791763200000 },
} satisfies MuseSubscriptionUsage;
const nowMs = usage.observedAtMs;
const realRefusal =
  "API error 429: All credentials for model muse-wonder-1.0-contributor are cooling down (last error: rate_limit_exceeded: Subscription quota exhausted. Your usage window resets at 2026-10-13T10:45:52Z.) (after 10 provider attempts)";

describe("Muse usage limit failures", () => {
  it("recognizes Meta's quota refusal and no other failure", () => {
    expect(
      isMuseUsageLimitFailure(
        "API error 429: Subscription quota exhausted. Your usage window resets soon. (rate_limit_error)",
      ),
    ).toBe(true);
    expect(isMuseUsageLimitFailure(realRefusal)).toBe(true);
    expect(isMuseUsageLimitFailure("API error 429: Rate limit exceeded. (rate_limit_error)")).toBe(
      false,
    );
    expect(isMuseUsageLimitFailure("Subscription quota exhausted.")).toBe(false);
    expect(isMuseUsageLimitFailure(undefined)).toBe(false);
  });

  it("resumes once every exhausted window has reset", () => {
    const sessionOut = { ...usage, window: { ...usage.window, usedPercent: 103 } };
    expect(museUsageLimitResetAt(sessionOut, nowMs)).toBe("2026-10-08T13:19:17.000Z");
    const bothOut = { ...sessionOut, weekly: { ...usage.weekly, usedPercent: 100 } };
    expect(museUsageLimitResetAt(bothOut, nowMs)).toBe("2026-10-12T00:00:00.000Z");
  });

  it("takes the reset a refusal names or types when no report has one", () => {
    expect(museUsageLimitResetAt(undefined, nowMs, { message: realRefusal })).toBe(
      "2026-10-13T10:45:52.000Z",
    );
    const quota = { resetsAtMs: usage.window.resetsAtMs };
    expect(museUsageLimitResetAt(usage, nowMs, { quota })).toBe("2026-10-08T13:19:17.000Z");
    const weeklyOut = { ...usage, weekly: { ...usage.weekly, usedPercent: 100 } };
    expect(museUsageLimitResetAt(weeklyOut, nowMs, { quota })).toBe("2026-10-12T00:00:00.000Z");
  });

  it("has no reset time unless a report shows a used-up window that resets later", () => {
    expect(museUsageLimitResetAt(undefined, nowMs)).toBeNull();
    expect(museUsageLimitResetAt(usage, nowMs)).toBeNull();
    const sessionOut = { ...usage, window: { ...usage.window, usedPercent: 100 } };
    expect(museUsageLimitResetAt(sessionOut, usage.window.resetsAtMs)).toBeNull();
    const afterNamedReset = Date.parse("2026-10-14T00:00:00Z");
    expect(museUsageLimitResetAt(undefined, afterNamedReset, { message: realRefusal })).toBeNull();
  });
});

describe("muse usage --json", () => {
  const checkedAt = "2026-11-30T19:00:00.000Z";

  it("maps the allowance windows and clamps over-quota percentages", () => {
    const stdout = JSON.stringify({
      schemaVersion: 1,
      allowance: { ...usage, weekly: { usedPercent: 130, resetsAtMs: 1791763200000 } },
    });
    expect(museUsageJsonToLimits(stdout, checkedAt).windows).toEqual([
      expect.objectContaining({ id: "window", kind: "session", usedPercent: 0 }),
      expect.objectContaining({ id: "weekly", kind: "weekly", usedPercent: 100 }),
    ]);
  });

  it("reports the CLI hint when the server sent no usage", () => {
    const limits = museUsageJsonToLimits(
      '{"allowance":null,"hint":"the server sent no usage data for this subscription","reason":"server_sent_no_usage","schemaVersion":1}',
      checkedAt,
    );
    expect(limits.windows).toEqual([]);
    expect(limits.unavailable).toEqual({
      reason: "probeFailed",
      message: "Muse Code: the server sent no usage data for this subscription",
    });
    expect(museUsageJsonToLimits("not json", checkedAt).unavailable?.reason).toBe("probeFailed");
  });

  it("falls back to the latest live session report when the CLI has none", () => {
    const limits = museUsageJsonToLimits(
      '{"allowance":null,"reason":"server_sent_no_usage","schemaVersion":1}',
      checkedAt,
      usage,
    );
    expect(limits.unavailable).toBeUndefined();
    expect(limits.windows.map((window) => window.usedPercent)).toEqual([0, 5]);
  });
});
