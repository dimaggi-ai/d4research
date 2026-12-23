import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { UsageLimitSourceSnapshot } from "@d4research/contracts/providerUsageLimits";
import {
  applyServerProviderCheckStamps,
  applyUsageLimitSourceCheckStamps,
  serverProviderCheckStamps,
  usageLimitSourceCheckStamps,
  type ServerProvider,
} from "@d4research/contracts/server";
import { UsageLimitSourceId } from "@d4research/contracts/usageLimitSourceId";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildSubscriptionUsageSnapshot,
  createWidgetRefresher,
  WIDGET_REFRESH_INTERVAL,
  subscriptionUsageTimeline,
} from "./subscriptionUsageSnapshot";
import { mSource } from "gt-react-native";

const checkedAt = "2026-09-05T12:00:00.000Z";
const now = Date.parse(checkedAt);
const window = {
  id: "session",
  kind: "session",
  label: "5 hours",
  usedPercent: 40,
  resetsAt: "2026-09-05T12:10:00.000Z",
} as const;
const limits = { checkedAt, windows: [window] };
const deepLink = "t3code-dev://settings/usage?tab=limits";
function provider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "private@example.com" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: limits,
    ...overrides,
  };
}
function presentations(providers: readonly ServerProvider[] = [provider()]) {
  return new Map([
    [
      EnvironmentId.make("env"),
      { entry: { target: { label: "Remote" } }, serverConfig: { providers } },
    ],
  ]);
}

describe("subscription widget snapshots", () => {
  it("uses provider data and its observation time without exposing account emails", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ displayName: "private@example.com" })]),
      deepLink,
    );
    expect(snapshot.checkedAt).toBe(now);
    expect(snapshot.providers[0]).toMatchObject({
      name: "Codex",
      windows: [{ remaining: 60 }],
      expiresAt: now + 10 * 60_000,
    });
    expect(snapshot.url).toBe(deepLink);
    expect(JSON.stringify(snapshot)).not.toContain("private@example.com");
  });
  it("clears data after removing environments", () => {
    expect(buildSubscriptionUsageSnapshot(new Map(), deepLink).providers).toEqual([]);
  });
  it.each<{ name: string; overrides: Partial<ServerProvider> }>([
    { name: "disabled", overrides: { enabled: false } },
    {
      name: "missing",
      overrides: { installed: false, status: "error", usageLimits: undefined },
    },
    {
      name: "API-key",
      overrides: {
        usageLimits: { checkedAt, windows: [], unavailable: { reason: "unsupported" } },
      },
    },
  ])("hides $name providers", ({ overrides }) => {
    expect(
      buildSubscriptionUsageSnapshot(presentations([provider(overrides)]), deepLink).providers,
    ).toEqual([]);
  });
  it.each([
    { name: "Codex", driver: "codex" },
    { name: "Claude", driver: "claudeAgent" },
  ])("only shows $name when $name and OpenCode are configured", ({ name, driver }) => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        provider({
          instanceId: ProviderInstanceId.make(driver),
          driver: ProviderDriverKind.make(driver),
        }),
        provider({
          instanceId: ProviderInstanceId.make("opencode"),
          driver: ProviderDriverKind.make("opencode"),
          usageLimits: undefined,
        }),
      ]),
      deepLink,
    );
    expect(snapshot.providers).toHaveLength(1);
    expect(snapshot.providers[0]).toMatchObject({
      name,
      totalWindows: 1,
      windows: [{ remaining: 60 }],
    });
    expect(
      subscriptionUsageTimeline(snapshot, now + 15 * 60_000, mSource)[0]?.props.providers,
    ).toEqual([expect.objectContaining({ name, totalWindows: 0, windows: [] })]);
  });
  it("keeps an enabled provider visible before its first usage read", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ usageLimits: undefined })]),
      deepLink,
    );
    expect(snapshot.checkedAt).toBe(0);
    expect(snapshot.providers).toMatchObject([
      { name: "Codex", detail: "No limits available", windows: [], expiresAt: 0, totalWindows: 0 },
    ]);
  });

  it("splits a pooled window by account without exposing emails", () => {
    const claude = (id: string, overrides: Partial<ServerProvider>) =>
      provider({
        instanceId: ProviderInstanceId.make(id),
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", email: `${id}@example.com` },
        ...overrides,
      });
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        claude("smol", {
          displayName: "smol",
          accentColor: "#4c6ef5",
          usageLimits: {
            checkedAt,
            windows: [{ ...window, usedPercent: 29, windowDurationMins: 300 }],
          },
        }),
        claude("relay", {
          displayName: "relay@example.com",
          usageLimits: {
            checkedAt,
            windows: [{ ...window, id: "seven_day", kind: "weekly", label: "Weekly" }],
          },
        }),
        claude("rex", {
          usageLimits: {
            checkedAt,
            windows: [{ ...window, resetsAt: "2026-09-05T11:50:00.000Z" }],
          },
        }),
      ]),
      deepLink,
    );
    const session = snapshot.providers[0]?.windows.find((w) => w.kind === "session");
    expect(session?.accounts).toStrictEqual([
      { name: "RE" },
      { name: "RE2", remaining: 60, refill: 0 },
      {
        name: "smol",
        color: "#4c6ef5",
        remaining: 71,
        refill: 29,
        resetsAt: Date.parse(window.resetsAt),
        reset: expect.any(String),
        durationMs: 300 * 60_000,
      },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("example.com");
  });
  it("uses upstream deduplication for a native account also present in a proxy hub", () => {
    const input = new Map([
      [
        EnvironmentId.make("env"),
        {
          entry: { target: { label: "Remote" } },
          serverConfig: {
            providers: [provider()],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("hub"),
                kind: "cliproxy" as const,
                label: "Hub",
                checkedAt,
                accounts: [
                  {
                    id: "account",
                    driver: ProviderDriverKind.make("codex"),
                    email: " PRIVATE@example.com ",
                    usageLimits: limits,
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    expect(buildSubscriptionUsageSnapshot(input, deepLink).providers[0]?.detail).toBe(
      "Subscription remaining",
    );
    input.get(EnvironmentId.make("env"))!.serverConfig.providers = [];
    const snapshot = buildSubscriptionUsageSnapshot(input, deepLink);
    expect(snapshot.providers[0]?.name).toBe("Codex");
    expect(JSON.stringify(snapshot)).not.toContain("example.com");
  });
  it("keeps unavailable quotas distinct from zero usage and omits provider error messages", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        provider({
          usageLimits: {
            ...limits,
            unavailable: { reason: "probeFailed", message: "token secret" },
          },
        }),
      ]),
      deepLink,
    );
    expect(snapshot.providers[0]?.windows).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toContain("token secret");
    expect(
      buildSubscriptionUsageSnapshot(
        presentations([
          provider({ usageLimits: { checkedAt, windows: [{ ...window, usedPercent: 0 }] } }),
        ]),
        deepLink,
      ).providers[0]?.windows[0]?.remaining,
    ).toBe(100);
  });
  it("bounds OS storage and puts the most constrained windows first", () => {
    const windows = Array.from({ length: 20 }, (_, index) => ({
      ...window,
      id: `${index}`,
      usedPercent: index * 5,
    }));
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ usageLimits: { checkedAt, windows } })]),
      deepLink,
    );
    expect(snapshot.providers[0]?.windows).toHaveLength(6);
    expect(snapshot.providers[0]?.totalWindows).toBe(20);
    expect(snapshot.providers[0]?.windows[0]?.remaining).toBe(5);
  });
  it("includes every limit for the scrollable Android widget", () => {
    const windows = Array.from({ length: 20 }, (_, index) => ({
      ...window,
      id: `${index}`,
      usedPercent: index * 5,
    }));
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ usageLimits: { checkedAt, windows } })]),
      deepLink,
      Infinity,
    );
    expect(snapshot.providers[0]?.windows.map((window) => window.remaining)).toEqual(
      Array.from({ length: 20 }, (_, index) => 5 + index * 5),
    );
  });
  it("marks unknown or distant reset times stale after fifteen minutes", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        provider({ usageLimits: { checkedAt, windows: [{ ...window, resetsAt: undefined }] } }),
      ]),
      deepLink,
    );
    expect(snapshot.providers[0]?.expiresAt).toBe(now + 15 * 60_000);
    expect(snapshot.providers[0]?.windows[0]?.reset).toBe("Reset time unavailable");
  });
  it("schedules a reset boundary without inventing a zero quota", () => {
    const snapshot = buildSubscriptionUsageSnapshot(presentations(), deepLink);
    const timeline = subscriptionUsageTimeline(snapshot, now, mSource);
    expect(timeline.map((entry) => entry.date.getTime())).toEqual([now, now + 10 * 60_000]);
    expect(timeline[1]?.props.providers[0]?.windows).toEqual([]);
    expect(subscriptionUsageTimeline(snapshot, now + 60 * 60_000, mSource)).toHaveLength(1);
  });
  it("expires providers independently without inventing a refill", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        provider(),
        provider({
          instanceId: ProviderInstanceId.make("claude"),
          driver: ProviderDriverKind.make("claudeAgent"),
          usageLimits: { checkedAt, windows: [{ ...window, resetsAt: undefined }] },
        }),
      ]),
      deepLink,
    );
    const timeline = subscriptionUsageTimeline(snapshot, now, mSource);
    expect(timeline.map((entry) => entry.date.getTime())).toEqual([
      now,
      now + 10 * 60_000,
      now + 15 * 60_000,
    ]);
    expect(timeline[1]?.props.providers[0]?.windows).toEqual([]);
    expect(timeline[1]?.props.providers[1]?.windows[0]?.remaining).toBe(60);
    expect(timeline[2]?.props.providers.every((provider) => provider.windows.length === 0)).toBe(
      true,
    );
  });
  it("marks a malformed check time immediately stale without storing null", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ usageLimits: { ...limits, checkedAt: "invalid" } })]),
      deepLink,
    );
    expect(snapshot.checkedAt).toBe(0);
    expect(snapshot.providers[0]).toMatchObject({ expiresAt: 0, windows: [] });
    expect(subscriptionUsageTimeline(snapshot, now, mSource)).toHaveLength(1);
    expect(JSON.stringify(snapshot)).not.toContain("null");
  });
  it("uses the freshest copy of an account across environments before pooling", () => {
    const input = presentations();
    input.set(EnvironmentId.make("other"), {
      entry: { target: { label: "Other" } },
      serverConfig: {
        providers: [
          provider({
            usageLimits: {
              checkedAt: new Date(now + 60_000).toISOString(),
              windows: [{ ...window, usedPercent: 80 }],
            },
          }),
        ],
      },
    });
    const snapshot = buildSubscriptionUsageSnapshot(input, deepLink);
    expect(snapshot.providers[0]?.detail).toBe("Subscription remaining");
    expect(snapshot.providers[0]?.windows[0]?.remaining).toBe(20);
  });

  it("extends widget expiry after unchanged polls via check-stamp deltas without resending catalogs", () => {
    const farReset = "2026-09-05T18:00:00.000Z";
    const models = Array.from({ length: 20 }, (_, index) => ({
      slug: `model-${index}`,
      name: `Model ${index}`,
      isCustom: false,
      capabilities: null,
    }));
    const initialProvider = provider({
      models,
      usageLimits: { checkedAt, windows: [{ ...window, resetsAt: farReset }] },
    });
    const initialHub: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("hub"),
      kind: "cliproxy",
      label: "Team Hub",
      checkedAt,
      accounts: [
        {
          id: "claude-acc",
          driver: ProviderDriverKind.make("claudeAgent"),
          email: "claude@example.com",
          models: ["claude-sonnet"],
          usageLimits: { checkedAt, windows: [{ ...window, resetsAt: farReset }] },
        },
      ],
    };

    const makePresentations = (
      providers: ReadonlyArray<ServerProvider>,
      usageLimitSources: ReadonlyArray<UsageLimitSourceSnapshot>,
    ) =>
      new Map([
        [
          EnvironmentId.make("env"),
          {
            entry: { target: { label: "Remote" } },
            serverConfig: { providers, usageLimitSources },
          },
        ],
      ]);

    const before = buildSubscriptionUsageSnapshot(
      makePresentations([initialProvider], [initialHub]),
      deepLink,
    );
    expect(before.checkedAt).toBe(now);
    expect(before.providers.map((entry) => entry.expiresAt)).toEqual([
      now + 15 * 60_000,
      now + 15 * 60_000,
    ]);

    const tenMinutesLater = "2026-09-05T12:10:00.000Z";
    const tenMinutesLaterMs = Date.parse(tenMinutesLater);
    const providerStamps = serverProviderCheckStamps(
      [initialProvider],
      [
        {
          ...initialProvider,
          checkedAt: tenMinutesLater,
          usageLimits: { ...initialProvider.usageLimits!, checkedAt: tenMinutesLater },
        },
      ],
    );
    const sourceStamps = usageLimitSourceCheckStamps(
      [initialHub],
      [
        {
          ...initialHub,
          checkedAt: tenMinutesLater,
          accounts: [
            {
              ...initialHub.accounts[0]!,
              usageLimits: { ...initialHub.accounts[0]!.usageLimits, checkedAt: tenMinutesLater },
            },
          ],
        },
      ],
    );

    const updatedProviders = applyServerProviderCheckStamps([initialProvider], providerStamps);
    const updatedSources = applyUsageLimitSourceCheckStamps([initialHub], sourceStamps);
    expect(updatedProviders[0]?.models).toBe(models);
    expect(updatedSources[0]?.accounts[0]?.models).toBe(initialHub.accounts[0]?.models);

    const after = buildSubscriptionUsageSnapshot(
      makePresentations(updatedProviders, updatedSources),
      deepLink,
    );
    expect(after.checkedAt).toBe(tenMinutesLaterMs);
    expect(after.providers.map((entry) => entry.expiresAt)).toEqual([
      tenMinutesLaterMs + 15 * 60_000,
      tenMinutesLaterMs + 15 * 60_000,
    ]);
  });
});

describe("subscription widget expiry", () => {
  const maxAgeDeadline = now + 15 * 60_000;
  function single(resetsAt: string) {
    return buildSubscriptionUsageSnapshot(
      presentations([provider({ usageLimits: { checkedAt, windows: [{ ...window, resetsAt }] } })]),
      deepLink,
    ).providers[0];
  }

  it.each(["2026-09-05T11:50:00.000Z", checkedAt])(
    "keeps usage whose reset at %s already happened when observed",
    (resetsAt) => {
      expect(single(resetsAt)).toMatchObject({
        detail: "Subscription remaining",
        expiresAt: maxAgeDeadline,
        windows: [{ remaining: 60, reset: expect.stringMatching(/^Reset /) }],
      });
    },
  );

  it.each([
    { resetAccount: 1, expiresAt: maxAgeDeadline, label: /^Reset / },
    { resetAccount: 0, expiresAt: now + 2 * 60_000, label: /^Next reset / },
  ])(
    "compares a pooled reset with its own account's observation (account $resetAccount)",
    ({ resetAccount, expiresAt, label }) => {
      // Account 0 was observed at 12:00, account 1 at 12:05; the pooled reset is at 12:02.
      const snapshot = buildSubscriptionUsageSnapshot(
        presentations(
          [checkedAt, "2026-09-05T12:05:00.000Z"].map((accountCheckedAt, index) =>
            provider({
              instanceId: ProviderInstanceId.make(`codex-${index}`),
              auth: { status: "authenticated", email: `account-${index}@example.com` },
              usageLimits: {
                checkedAt: accountCheckedAt,
                windows: [
                  {
                    ...window,
                    resetsAt:
                      index === resetAccount
                        ? "2026-09-05T12:02:00.000Z"
                        : "2026-09-05T13:00:00.000Z",
                  },
                ],
              },
            }),
          ),
        ),
        deepLink,
      );
      expect(snapshot.providers[0]).toMatchObject({
        detail: "2 accounts · pooled",
        expiresAt,
        windows: [{ remaining: 60, reset: expect.stringMatching(label) }],
      });
    },
  );
});

describe("widget refresh probes", () => {
  it("throttles each connected environment independently and retries failures", async () => {
    const probe = vi
      .fn<(id: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const refresh = createWidgetRefresher(probe);
    await refresh([], now);
    expect(probe).not.toHaveBeenCalled();
    await refresh(["first"], now);
    await refresh(["first", "second"], now + 1);
    expect(probe.mock.calls).toEqual([["first"], ["second"]]);
    await refresh(["first"], now + WIDGET_REFRESH_INTERVAL);
    expect(probe.mock.calls).toEqual([["first"], ["second"], ["first"]]);
  });

  it("does not overlap a slow probe even after the refresh interval", async () => {
    let finish!: () => void;
    const probe = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const refresh = createWidgetRefresher(probe);
    const first = refresh(["one", "one"], now);
    await refresh(["one"], now + WIDGET_REFRESH_INTERVAL);
    expect(probe).toHaveBeenCalledTimes(1);
    finish();
    await first;
  });
});
