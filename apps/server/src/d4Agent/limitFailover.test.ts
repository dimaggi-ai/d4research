import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ModelSelection } from "@d4research/contracts/modelSelection";
import type { ServerProvider } from "@d4research/contracts/server";
import type { ServerProviderUsageWindow } from "@d4research/contracts/providerUsageLimits";
import {
  burningLimits,
  failoverText,
  LOCAL_FALLBACK_MODEL_SELECTION,
  modelTier,
  pickLimitFailover,
} from "./limitFailover.ts";

// The windows, percentages and resets below are the account readings of 2026-12-22 16:32Z.
const now = Date.parse("2026-12-22T16:32:00Z");
const EFFORTS = ["low", "medium", "high", "xhigh"];

function provider(
  instanceId: string,
  driver: string,
  models: ReadonlyArray<string>,
  windows?: ReadonlyArray<ServerProviderUsageWindow>,
  extra: Partial<ServerProvider> = {},
): ServerProvider {
  const effortId = driver === "codex" ? "reasoningEffort" : "effort";
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-22T16:30:00Z",
    models: models.map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities:
        driver === "codex" || driver === "claudeAgent"
          ? {
              optionDescriptors: [
                {
                  id: effortId,
                  label: "Effort",
                  type: "select",
                  options: EFFORTS.map((id) => ({ id, label: id })),
                },
              ],
            }
          : null,
    })),
    skills: [],
    slashCommands: [],
    ...(windows === undefined
      ? {}
      : { usageLimits: { checkedAt: "2026-12-22T16:30:00Z", windows: [...windows] } }),
    ...extra,
  };
}
const weekly = (
  id: string,
  usedPercent: number,
  resetsAt: string,
  extra: Partial<ServerProviderUsageWindow> = {},
): ServerProviderUsageWindow => ({
  id,
  kind: "weekly",
  label: id,
  usedPercent,
  resetsAt,
  windowDurationMins: 10_080,
  ...extra,
});
const FRESH_RESET = "2026-12-29T10:00:00Z";
const codex = (used: number, reset = "2026-12-29T02:24:00Z") =>
  provider("codex", "codex", ["gpt-6.2-sol", "gpt-5.6-luna"], [weekly("weekly", used, reset)]);
const claude = (used: number, reset = "2026-12-23T21:00:00Z") =>
  provider(
    "claudeAgent",
    "claudeAgent",
    ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"],
    [weekly("seven_day", used, reset)],
  );
const agy = (gemini: number, thirdParty: number, reset?: string) =>
  provider(
    "agy",
    "agy",
    ["gemini-3.8-neon-medium", "gemini-3.8-neon-high", "claude-opus-5-6", "gemini-3.8-helium-high"],
    [
      weekly("gemini-weekly", gemini, reset ?? "2026-12-26T22:14:00Z"),
      weekly("3p-weekly", thirdParty, reset ?? "2026-12-28T03:00:00Z"),
    ],
  );
const nano = provider("piStrata", "pi", ["glimmer-local/muse-glimmer-1.5"]);
const sol: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-6.2-sol",
  options: [{ id: "reasoningEffort", value: "high" }],
};
const pick = (
  providers: ReadonlyArray<ServerProvider>,
  extra: Partial<Parameters<typeof pickLimitFailover>[0]> = {},
) =>
  pickLimitFailover({
    source: sol,
    providers,
    fallback: LOCAL_FALLBACK_MODEL_SELECTION,
    runtimeMode: "full-access",
    now,
    tried: new Set(),
    instanceAllowed: () => true,
    ...extra,
  });

it("picks Nano on the real readings, where every cloud account is spent or burning", () => {
  assert.deepEqual(pick([codex(100), claude(91), agy(93, 53), nano]), {
    selection: LOCAL_FALLBACK_MODEL_SELECTION,
    kind: "local",
    reason: "burning",
  });
});

it("picks the same tier on the account with the most quota and keeps the effort", () => {
  const choice = pick([codex(100), claude(20, FRESH_RESET), agy(5, 5, FRESH_RESET), nano]);
  assert.equal(choice?.kind, "cloud");
  // Neon has no effort option; its effort is part of the model name.
  assert.include(["gemini-3.8-neon-high", "claude-opus-5-6"], choice?.selection.model);
  assert.equal(choice?.selection.instanceId, "agy");
  const claudeOnly = pick([codex(100), claude(5, FRESH_RESET), nano]);
  assert.deepEqual(claudeOnly?.selection, {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-5-6",
    options: [{ id: "effort", value: "high" }],
  });
});

it("reads the Gemini and Claude pools of one agy account separately", () => {
  assert.equal(
    pick([codex(100), agy(100, 5, FRESH_RESET), nano])?.selection.model,
    "claude-opus-5-6",
  );
  assert.equal(
    pick([codex(100), agy(5, 100, FRESH_RESET), nano])?.selection.model,
    "gemini-3.8-neon-high",
  );
});

it("does not reuse the spent account, even under a second instance", () => {
  const account = { auth: { status: "authenticated", email: "a@example.com" } } as const;
  const first = { ...codex(100), ...account };
  const second = {
    ...codex(5, FRESH_RESET),
    ...account,
    instanceId: ProviderInstanceId.make("codex-2"),
  };
  assert.equal(pick([first, second, nano])?.kind, "local");
  const other = {
    ...second,
    auth: { status: "authenticated", email: "b@example.com" },
  } as const;
  assert.equal(pick([first, other, nano])?.selection.instanceId, "codex-2");
});

it("stays on the account when only one model family is spent", () => {
  const provider = claude(20, FRESH_RESET);
  const limits = provider.usageLimits!;
  const opusSpent = {
    ...provider,
    usageLimits: {
      ...limits,
      windows: [
        ...limits.windows,
        weekly("opus", 100, FRESH_RESET, { modelIds: ["claude-opus-5-6"] }),
      ],
    },
  };
  const choice = pick([opusSpent, nano], {
    source: { instanceId: provider.instanceId, model: "claude-opus-5-6" },
  });
  assert.equal(choice?.selection.model, "claude-sonnet-5-6");
});

it("ignores stale, unreadable, blocked and tried accounts", () => {
  const healthy = claude(5, FRESH_RESET);
  const limits = healthy.usageLimits!;
  assert.equal(pick([codex(100), healthy, nano])?.kind, "cloud");
  for (const broken of [
    { ...healthy, usageLimits: { ...limits, checkedAt: "2026-12-22T15:00:00Z" } },
    { ...healthy, usageLimits: { ...limits, zeroSpendCap: true } },
    { ...healthy, auth: { status: "unauthenticated" } } as ServerProvider,
    { ...healthy, enabled: false },
  ] as ReadonlyArray<ServerProvider>)
    assert.equal(pick([codex(100), broken, nano])?.kind, "local");
  assert.equal(
    pick([codex(100), healthy, nano], { instanceAllowed: (id) => id !== "claudeAgent" })?.kind,
    "local",
  );
  assert.equal(
    pick([codex(100), healthy, nano], { tried: new Set(["claudeAgent:claude-opus-5-6"]) })
      ?.selection.model,
    "claude-sonnet-5-6",
  );
});

it("returns nothing when the local model cannot run either", () => {
  assert.isNull(pick([codex(100)]));
  assert.isNull(pick([codex(100), { ...nano, enabled: false }]));
});

it("never picks a model of unknown strength", () => {
  assert.isNull(modelTier("gemini-3.8-helium-high"));
  assert.isNull(modelTier("some-new-model"));
});

it("reports only long windows that will not last", () => {
  const lines = burningLimits(
    [
      codex(100),
      claude(91),
      agy(93, 53),
      nano,
      provider(
        "short",
        "codex",
        ["gpt-6.2-sol"],
        [
          {
            id: "5h",
            kind: "session",
            label: "5h",
            usedPercent: 95,
            windowDurationMins: 300,
            resetsAt: "2026-12-22T18:00:00Z",
          },
        ],
      ),
      provider("even", "codex", ["gpt-6.2-sol"], [weekly("weekly", 60, "2026-12-23T16:32:00Z")]),
    ],
    now,
  ).map(({ key }) => key);
  assert.deepEqual(lines, [
    "burn:codex:weekly",
    "burn:claudeAgent:seven_day",
    "burn:agy:gemini-weekly",
    "burn:agy:3p-weekly",
  ]);
});

it("says who receives the context, and how to reduce use on the local model", () => {
  const cloud = failoverText({
    from: "Sol (Codex)",
    to: "Opus 5.6 (Claude)",
    choice: { selection: sol, kind: "cloud", reason: null },
    resetsAt: "2026-12-29T02:24:00Z",
    resetCredits: 1,
  });
  assert.include(cloud, "Opus 5.6 (Claude) receives this thread's context.");
  assert.include(cloud, "Sol (Codex) has 1 left.");
  const local = failoverText({
    from: "Sol (Codex)",
    to: "Nano (Local)",
    choice: { selection: sol, kind: "local", reason: "burning" },
    resetsAt: null,
    resetCredits: 0,
  });
  assert.include(local, "being used too fast");
  assert.include(local, "use the local model for reading, coding, tests and drafts");
});

it("tries the local model when the chosen fallback is spent", () => {
  const fallback = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-6" };
  assert.equal(
    pick([codex(100), claude(100), nano], { fallback })?.selection.instanceId,
    "piStrata",
  );
  // A cloud fallback the user chose is used while it has quota, and is not called local.
  assert.deepInclude(pick([codex(100), claude(91), nano], { fallback }), {
    selection: fallback,
    kind: "cloud",
    reason: "burning",
  });
});
