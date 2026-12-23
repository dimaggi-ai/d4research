import { canStartProviderTurn, type ServerProvider } from "@d4research/contracts/server";
import { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ModelSelection } from "@d4research/contracts/modelSelection";
import type { RuntimeMode } from "@d4research/contracts/providerPolicy";
import type { ServerProviderUsageWindow } from "@d4research/contracts/providerUsageLimits";
import { exhaustedUsageWindow, paceOf, windowLimitsModel } from "@d4research/shared/usageLimits";

/** Runs on the user's own machines and has no quota. The app's Fallback model setting overrides it. */
export const LOCAL_FALLBACK_MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("piStrata"),
  model: "glimmer-local/muse-glimmer-1.5",
};
export const LIMIT_FAILOVER_MAX_AGE_MS = 2 * 3_600_000;
export const LIMIT_FAILOVER_REPEAT_MS = 24 * 3_600_000;
/** With auto-resume on, a thread whose limit resets this soon waits instead of switching. */
export const LIMIT_FAILOVER_WAIT_MS = 3_600_000;

/** A reset time in the server's time zone, such as "Dec 28, 6:24 PM PST". */
const resetTime = (iso: string): string =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(Date.parse(iso));
const LIMITS_FRESH_MS = 15 * 60_000;
const DAY_MINUTES = 24 * 60;

// Comparable strength across vendors. A model outside this list is never picked by itself.
const TIERS: ReadonlyArray<readonly [number, RegExp]> = [
  [3, /(?:^|[-/.])(?:fable|opus|astra|sol|argon|neon|hydrogen)(?:$|[-/.])/],
  [2, /(?:^|[-/.])(?:sonnet|terra|carbon)(?:$|[-/.])/],
  [1, /(?:^|[-/.])(?:haiku|luna|flash)(?:$|[-/.])/],
];
export const modelTier = (model: string): number | null =>
  TIERS.find(([, pattern]) => pattern.test(model.toLowerCase()))?.[0] ?? null;

const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;
const modelVersion = (model: string): number => {
  const [major = "0", minor = "0"] =
    /\d+(?:[.-]\d{1,2}(?!\d))?/.exec(model)?.[0].split(/[.-]/) ?? [];
  return Number(major) * 100 + Number(minor);
};

/** Antigravity reports one pool for Gemini and one, "3p", for Claude and GPT, for all models. */
function poolLimitsModel(windowId: string, model: string): boolean {
  const pool = /^(gemini|claude|gpt|3p)-/.exec(windowId)?.[1];
  if (pool === undefined) return true;
  if (pool === "3p") return /^(?:claude|gpt)-/.test(model);
  const family = /(argon|carbon)/.exec(windowId)?.[1];
  return model.startsWith(`${pool}-`) && (family === undefined || model.includes(family));
}

/** The open quota windows that count against one model. */
export function applicableUsageWindows(
  provider: ServerProvider,
  model: string,
  now: number,
): ReadonlyArray<ServerProviderUsageWindow> {
  return (provider.usageLimits?.windows ?? []).filter(
    (window) =>
      windowLimitsModel(window, model) &&
      ((provider.driver !== "antigravity" && provider.driver !== "agy") ||
        poolLimitsModel(window.id, model)) &&
      (!window.modelIds || window.modelIds.includes(model)) &&
      (!window.providerIds || window.providerIds.includes(model.split("/")[0] ?? "")) &&
      !(window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now),
  );
}

/** Nearly used up, or at least half used and ahead of an even pace to the reset. */
const isBurning = (window: ServerProviderUsageWindow, now: number): boolean =>
  window.usedPercent >= 90 || (window.usedPercent >= 50 && paceOf(window, now) === "ahead");

function canRun(provider: ServerProvider | undefined, model: string): provider is ServerProvider {
  return (
    provider !== undefined &&
    canStartProviderTurn(provider) &&
    provider.models.some((entry) => entry.slug === model) &&
    !provider.updateRequiredModels?.some((entry) => entry.slug === model)
  );
}

export interface LimitFailoverChoice {
  readonly selection: ModelSelection;
  readonly kind: "cloud" | "local";
  /** Why no similar cloud model was picked; null when one was. */
  readonly reason: "burned" | "burning" | "no-match" | null;
}

// Codex and Claude name the same setting differently.
const isEffort = ({ id }: { readonly id: string }) => id === "effort" || id === "reasoningEffort";

function carriedEffort(
  effort: string | boolean | undefined,
  target: ServerProvider["models"][number],
): Pick<ModelSelection, "options"> {
  const descriptor = target.capabilities?.optionDescriptors?.find(isEffort);
  return typeof effort === "string" &&
    descriptor?.type === "select" &&
    descriptor.options.some((entry) => entry.id === effort)
    ? { options: [{ id: descriptor.id, value: effort }] }
    : {};
}

/**
 * The model that continues a thread stopped by a usage limit: the closest cloud model whose
 * account still has quota to spare, else the chosen fallback, else the local model. Null when none
 * can run.
 */
export function pickLimitFailover(input: {
  readonly source: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly fallback: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly now: number;
  /** `instance:model` keys this thread already tried. */
  readonly tried: ReadonlySet<string>;
  readonly instanceAllowed: (instanceId: ModelSelection["instanceId"]) => boolean;
}): LimitFailoverChoice | null {
  const { source, providers, now } = input;
  const origin = providers.find((entry) => entry.instanceId === source.instanceId);
  const wantedTier = modelTier(source.model) ?? 2;
  const wantedEffort =
    EFFORT_SUFFIX.exec(source.model)?.[1] ?? source.options?.find(isEffort)?.value;
  const spent = origin
    ? applicableUsageWindows(origin, source.model, now).filter((w) => w.usedPercent >= 100)
    : [];
  // The failed account may serve another model only when its spent window covers one model family.
  const sharesSpentQuota = (provider: ServerProvider, model: string) => {
    const sameAccount =
      provider.instanceId === source.instanceId ||
      (origin?.auth.email !== undefined &&
        provider.driver === origin.driver &&
        provider.auth.email === origin.auth.email);
    if (!sameAccount) return false;
    const open = new Set(applicableUsageWindows(provider, model, now).map((w) => w.id));
    return spent.length === 0 || spent.some((window) => open.has(window.id));
  };
  let sawBurning = false;
  let sawBurned = false;
  const candidates = providers.flatMap((provider) => {
    const limits = provider.usageLimits;
    if (
      !limits ||
      limits.unavailable ||
      limits.zeroSpendCap ||
      !input.instanceAllowed(provider.instanceId) ||
      Math.abs(now - Date.parse(limits.checkedAt)) > LIMITS_FRESH_MS
    )
      return [];
    if (
      provider.supportedRuntimeModes?.length &&
      !provider.supportedRuntimeModes.includes(input.runtimeMode)
    )
      return [];
    return provider.models.flatMap((model) => {
      const tier = modelTier(model.slug);
      if (tier === null || Math.abs(tier - wantedTier) > 1 || !canRun(provider, model.slug))
        return [];
      const windows = applicableUsageWindows(provider, model.slug, now);
      if (windows.length === 0) return [];
      if (
        sharesSpentQuota(provider, model.slug) ||
        exhaustedUsageWindow(
          { ...provider, usageLimits: { ...limits, windows: [...windows] } },
          now,
          model.slug,
        )
      ) {
        sawBurned = true;
        return [];
      }
      if (windows.some((window) => isBurning(window, now))) {
        sawBurning = true;
        return [];
      }
      if (input.tried.has(`${provider.instanceId}:${model.slug}`)) return [];
      const effort = EFFORT_SUFFIX.exec(model.slug)?.[1];
      return [
        {
          provider,
          model,
          distance: Math.abs(tier - wantedTier),
          headroom: 100 - Math.max(...windows.map((window) => window.usedPercent)),
          version: modelVersion(model.slug),
          effort: effort === undefined || effort === wantedEffort ? 0 : effort === "high" ? 1 : 2,
        },
      ];
    });
  });
  const best = candidates.toSorted(
    (a, b) =>
      a.distance - b.distance ||
      b.headroom - a.headroom ||
      b.version - a.version ||
      a.effort - b.effort ||
      a.model.slug.localeCompare(b.model.slug),
  )[0];
  if (best !== undefined)
    return {
      selection: {
        instanceId: best.provider.instanceId,
        model: best.model.slug,
        ...carriedEffort(wantedEffort, best.model),
      },
      kind: "cloud",
      reason: null,
    };
  for (const selection of [input.fallback, LOCAL_FALLBACK_MODEL_SELECTION]) {
    const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
    if (
      !canRun(provider, selection.model) ||
      !input.instanceAllowed(provider.instanceId) ||
      provider.usageLimits?.zeroSpendCap ||
      input.tried.has(`${provider.instanceId}:${selection.model}`) ||
      (provider.instanceId === source.instanceId && selection.model === source.model)
    )
      continue;
    const windows = applicableUsageWindows(provider, selection.model, now);
    if (
      windows.some((w) => w.usedPercent >= 100) ||
      (windows.length > 0 && sharesSpentQuota(provider, selection.model))
    )
      continue;
    return {
      selection,
      // The user may choose a cloud model as the fallback; only a model without quota is local.
      kind: windows.length === 0 ? "local" : "cloud",
      reason: sawBurning ? "burning" : sawBurned ? "burned" : "no-match",
    };
  }
  return null;
}

export const REDUCE_CLOUD_USE =
  "Until the limits reset, use the local model for reading, coding, tests and drafts. Keep cloud models for plans, reviews and validation.";

export function failoverText(input: {
  readonly from: string;
  readonly to: string;
  readonly choice: LimitFailoverChoice;
  readonly resetsAt: string | null;
  /** Unused early resets on the limited account. */
  readonly resetCredits: number;
}): string {
  const reset = input.resetsAt === null ? "" : ` It resets ${resetTime(input.resetsAt)}.`;
  const why = {
    burned: " All comparable cloud models have used up their limits.",
    burning: " The remaining cloud limits are being used too fast.",
    "no-match": " No comparable cloud model reports free quota.",
  };
  return `${input.from} reached its usage limit.${reset}${
    input.choice.reason === null ? "" : why[input.choice.reason]
  } Continue this thread on ${input.to}.${
    input.choice.kind === "local"
      ? ` ${REDUCE_CLOUD_USE}`
      : ` ${input.to} receives this thread's context.`
  }${input.resetCredits > 0 ? ` You can also use an early limit reset. ${input.from} has ${input.resetCredits} left.` : ""}`;
}

export interface BurningLimit {
  readonly key: string;
  /** Epoch ms after which the same window may be reported again. */
  readonly until: number;
  readonly line: string;
}

/** Long quota windows that will not last to their reset. Short windows recover by themselves. */
export function burningLimits(
  providers: ReadonlyArray<ServerProvider>,
  now: number,
): ReadonlyArray<BurningLimit> {
  return providers.flatMap((provider) => {
    const limits = provider.usageLimits;
    if (
      !canStartProviderTurn(provider) ||
      !limits ||
      limits.unavailable ||
      now - Date.parse(limits.checkedAt) > LIMIT_FAILOVER_REPEAT_MS
    )
      return [];
    return limits.windows.flatMap((window) => {
      const reset = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
      const long =
        window.windowDurationMins === undefined
          ? window.kind === "weekly" || window.kind === "monthly"
          : window.windowDurationMins >= DAY_MINUTES;
      if (!long || reset <= now || !isBurning(window, now)) return [];
      return [
        {
          key: `burn:${provider.instanceId}:${window.id}`,
          until: Number.isFinite(reset) ? reset : now + 7 * LIMIT_FAILOVER_REPEAT_MS,
          line: `${provider.displayName ?? provider.instanceId}, ${window.label}: ${Math.round(window.usedPercent)}% used${
            window.resetsAt === undefined ? "" : `, resets ${resetTime(window.resetsAt)}`
          }.`,
        },
      ];
    });
  });
}
