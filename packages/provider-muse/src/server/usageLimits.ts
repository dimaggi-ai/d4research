import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@d4research/contracts";
import { resolveSpawnCommand } from "@d4research/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";

import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@d4research/provider-core/server/usageLimits";
import type { ProviderUsageLimitsReport } from "@d4research/provider-core/server/snapshot";
import { spawnAndCollect } from "@d4research/provider-core/server/snapshotProbe";
import { LATEST_DATE_MS, MuseSubscriptionUsage } from "./protocol.ts";

const decodeSubscriptionUsage = Schema.decodeUnknownOption(MuseSubscriptionUsage);
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** `muse usage --json` is an undocumented CLI shape; find the MSP usage object wherever it sits. */
function findSubscriptionUsage(value: unknown, depth = 0): MuseSubscriptionUsage | undefined {
  if (depth > 3 || typeof value !== "object" || value === null) return undefined;
  const direct = decodeSubscriptionUsage(value);
  if (direct._tag === "Some") return direct.value;
  for (const child of Object.values(value)) {
    const found = findSubscriptionUsage(child, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * `observed` is the latest `usage/changed` from a live session. The CLI often has no
 * data when its own mint carried none, while turns still report the account's windows.
 */
export function museUsageJsonToLimits(
  stdout: string,
  checkedAt: string,
  observed?: MuseSubscriptionUsage,
): ServerProviderUsageLimits {
  const parsed = decodeJson(stdout.trim());
  const reported = parsed._tag === "Some" ? findSubscriptionUsage(parsed.value) : undefined;
  const usage =
    reported && (!observed || reported.observedAtMs >= observed.observedAtMs) ? reported : observed;
  if (parsed._tag === "None" && !usage) {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message: "Muse Code returned unreadable usage output.",
    });
  }
  if (!usage) {
    const record =
      parsed._tag === "Some" && typeof parsed.value === "object" && parsed.value !== null
        ? (parsed.value as { readonly hint?: unknown; readonly reason?: unknown })
        : {};
    // "server_sent_no_usage" is normal before the first turn in a new window.
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: record.reason === "no_allowance" ? "unsupported" : "probeFailed",
      message:
        typeof record.hint === "string" && record.hint.trim()
          ? `Muse Code: ${record.hint.trim()}`
          : "Muse Code reported no usage data.",
    });
  }
  return makeUsageLimits({ checkedAt, windows: museSubscriptionUsageWindows(usage) });
}

export function museSubscriptionUsageWindows(
  usage: MuseSubscriptionUsage,
): ServerProviderUsageWindow[] {
  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
  return [
    {
      id: "window",
      kind: "session",
      label: usage.window.windowDurationMins === 300 ? "5-hour" : "Session",
      usedPercent: Math.min(100, usage.window.usedPercent),
      resetsAt: iso(usage.window.resetsAtMs),
      windowDurationMins: Math.round(usage.window.windowDurationMins),
    },
    {
      id: "weekly",
      kind: "weekly",
      label: "Weekly",
      usedPercent: Math.min(100, usage.weekly.usedPercent),
      resetsAt: iso(usage.weekly.resetsAtMs),
      windowDurationMins: 7 * 24 * 60,
    },
  ];
}

export const readMuseUsageLimits = Effect.fn("readMuseUsageLimits")(function* (
  binaryPath: string,
  environment: NodeJS.ProcessEnv,
  observed?: MuseSubscriptionUsage,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.gen(function* () {
    const command = yield* resolveSpawnCommand(binaryPath, ["usage", "--json"], {
      env: environment,
    });
    const result = yield* spawnAndCollect(
      binaryPath,
      ChildProcess.make(command.command, command.args, {
        env: environment,
        shell: command.shell,
      }),
    );
    return museUsageJsonToLimits(result.stdout, checkedAt, observed);
  }).pipe(
    Effect.timeout("20 seconds"),
    Effect.orElseSucceed(() =>
      observed
        ? museUsageJsonToLimits("", checkedAt, observed)
        : makeUnavailableUsageLimits({
            checkedAt,
            reason: "probeFailed",
            message: "Could not run `muse usage`. Refresh provider status to retry.",
          }),
    ),
  );
});

const isoMillis = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** Muse's account-wide report as Limits windows, with its tier as the plan. */
export function museUsageToLimits(usage: MuseSubscriptionUsage): ProviderUsageLimitsReport {
  const tier = usage.tier.trim();
  return {
    checkedAt: isoMillis(usage.observedAtMs),
    windows: [
      {
        id: "session",
        kind: "session",
        label: "Session",
        usedPercent: clampPercent(usage.window.usedPercent),
        resetsAt: isoMillis(usage.window.resetsAtMs),
        windowDurationMins: usage.window.windowDurationMins,
      },
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent: clampPercent(usage.weekly.usedPercent),
        resetsAt: isoMillis(usage.weekly.resetsAtMs),
        windowDurationMins: 7 * 24 * 60,
      },
    ],
    ...(tier ? { authLabel: tier } : {}),
  };
}

/**
 * Muse reports usage only while model traffic arrives, so a window whose reset has passed is
 * unknown rather than empty. With no window left, the reading is as of now.
 */
export function withoutExpiredMuseWindows(
  report: ProviderUsageLimitsReport,
  nowMs: number,
): ProviderUsageLimitsReport {
  const windows = report.windows.filter(
    (window) => window.resetsAt === undefined || Date.parse(window.resetsAt) > nowMs,
  );
  if (windows.length === report.windows.length) return report;
  return {
    ...report,
    windows,
    ...(windows.length === 0 ? { checkedAt: isoMillis(nowMs) } : {}),
  };
}

/** Credential proxies may omit error.quota from 429 refusals; inspect text too. */
export function isMuseUsageLimitFailure(message: string | undefined): boolean {
  return message !== undefined && /\b429\b/.test(message) && /quota|usage limit/i.test(message);
}

const NAMED_RESET =
  /\bresets at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i;

/** Resume only after all exhausted windows reset; use the latest future reset from quota, refusal, or usage. */
export function museUsageLimitResetAt(
  usage: MuseSubscriptionUsage | undefined,
  nowMs: number,
  refusal?: {
    readonly quota?: { readonly resetsAtMs: number } | undefined;
    readonly message?: string | undefined;
  },
): string | null {
  const named = refusal?.message?.match(NAMED_RESET)?.[1];
  const resets = [
    ...[usage?.window, usage?.weekly].map((window) =>
      window && window.usedPercent >= 100 ? window.resetsAtMs : undefined,
    ),
    refusal?.quota?.resetsAtMs,
    named === undefined ? undefined : Date.parse(named),
  ].filter(
    (ms): ms is number =>
      ms !== undefined && Number.isFinite(ms) && ms > nowMs && ms <= LATEST_DATE_MS,
  );
  return resets.length > 0 ? isoMillis(Math.max(...resets)) : null;
}
