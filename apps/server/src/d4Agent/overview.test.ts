import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_D4_AGENT_SETTINGS } from "@d4research/contracts/d4Agent";
import {
  ingestOverview,
  markOverviewDelivered,
  matchesOverviewFilter,
  narrationMessages,
  overviewDue,
  overviewHeartbeatId,
  overviewHeartbeatOutcome,
  overviewHiddenMessages,
  overviewIdentity,
  overviewMessageId,
  overviewMetadata,
  overviewPage,
  overviewRevision,
  overviewText,
  OVERVIEW_POST_LIMIT,
  pendingOverview,
  sortOverview,
  updateOverview,
  withoutNarration,
  type OverviewInput,
  type OverviewItem,
  type OverviewSnapshot,
} from "./overview.ts";

const now = Date.parse("2026-10-26T19:00:00Z");
const day = 86_400_000;
const settings = { ...DEFAULT_D4_AGENT_SETTINGS, enabled: true, heartbeatMinutes: 15 as const };
const input = (key: string, overrides: Partial<OverviewInput> = {}): OverviewInput => ({
  key,
  severity: "info",
  title: `Item ${key}`,
  ...overrides,
});
const snapshot = (
  items: ReadonlyArray<OverviewInput>,
  overrides: Partial<OverviewSnapshot> = {},
): OverviewSnapshot => ({
  context: "Global",
  source: "system",
  items,
  ...overrides,
});
const initial = (items: ReadonlyArray<OverviewInput>) =>
  ingestOverview([], snapshot(items), now, true);
const delivered = (items: ReadonlyArray<OverviewItem>) =>
  items.map((item) => ({
    ...item,
    deliveredRevision: item.revision,
    deliveredAt: now,
  }));

describe("overview ingestion and delivery", () => {
  it("deduplicates delivered revisions, retains acknowledgements, and reopens changed items", () => {
    const original = input("updates");
    const first = initial([original]);
    const acknowledged = updateOverview(delivered(first), "Global", "updates", "ack", now);
    const repeated = ingestOverview(acknowledged, snapshot([original]), now + 1000, true);
    assert.lengthOf(repeated, 1);
    assert.equal(repeated[0]?.status, "acknowledged");
    assert.isEmpty(pendingOverview(repeated, "Global", now + 1000));
    const changed = ingestOverview(
      repeated,
      snapshot([input("updates", { title: "New updates" })]),
      now + 2000,
      true,
    );
    assert.equal(changed[0]?.status, "open");
    assert.equal(changed[0]?.firstSeenAt, now);
    assert.notEqual(changed[0]?.revision, first[0]?.revision);
    assert.lengthOf(pendingOverview(changed, "Global", now + 2000), 1);
    assert.isEmpty(pendingOverview(delivered(changed), "Global", now + 2000));
  });

  it("does not re-report delivered content that its source re-keyed", () => {
    const shown = delivered(initial([input("a", { title: "Invoice" })]));
    const rekeyed = ingestOverview(
      shown,
      snapshot([input("mail:a", { title: "Invoice" }), input("mail:b", { title: "New" })]),
      now + 1000,
      true,
    );
    assert.deepEqual(
      pendingOverview(rekeyed, "Global", now + 1000).map((item) => item.key),
      ["mail:b"],
    );
    assert.equal(rekeyed.find((item) => item.key === "mail:a")?.firstSeenAt, now);
  });

  it("reports a new item whose content matches one already delivered under another key", () => {
    const shown = delivered(initial([input("a", { title: "Invoice" })]));
    const next = ingestOverview(
      shown,
      snapshot([input("a", { title: "Invoice" }), input("b", { title: "Invoice" })]),
      now + 1000,
      true,
    );
    assert.deepEqual(
      pendingOverview(next, "Global", now + 1000).map((item) => item.key),
      ["b"],
    );
  });

  it("recovers a mail notice silently suppressed by an older server without reopening dismissed mail", () => {
    const plain = input("mail-invite:legacy", {
      title: "Muse invitation",
      severity: "attention",
      recommendation: "The email says the invitation expires soon. Check the original email.",
    });
    const feed = snapshot([plain], { source: "mail" });
    const old = delivered(ingestOverview([], feed, now, true));
    const upgraded = {
      ...feed,
      items: [{ ...plain, invitation: { service: "Muse" as const, deadline: null } }],
    };
    const migrated = ingestOverview(old, upgraded, now + 1, true);
    assert.lengthOf(pendingOverview(migrated, "Global", now + 1), 1);
    assert.isEmpty(
      pendingOverview(
        ingestOverview(delivered(migrated), upgraded, now + 2, true),
        "Global",
        now + 2,
      ),
    );
    for (const status of ["snoozed", "acknowledged"] as const) {
      const held = old.map((row) => ({ ...row, status, snoozedUntil: now + day }));
      const formatted = {
        ...upgraded,
        items: upgraded.items.map((item) => ({ ...item, recommendation: "Reformatted deadline" })),
      };
      assert.isEmpty(
        pendingOverview(ingestOverview(held, formatted, now + 1, true), "Global", now + 1),
      );
    }
  });

  it("refreshes lastSeenAt on every current snapshot without changing firstSeenAt or revision", () => {
    const first = initial([input("seen")]);
    const repeated = ingestOverview(first, snapshot([input("seen")]), now + 1000, true);
    assert.equal(repeated[0]?.lastSeenAt, now + 1000);
    assert.equal(repeated[0]?.firstSeenAt, now);
    assert.equal(repeated[0]?.revision, first[0]?.revision);
  });

  it("includes severity, title, body and recommendation in the revision, but excludes ref and expiry", () => {
    const original = input("revision", { body: "body", recommendation: "recommendation" });
    const revision = overviewRevision(original);
    for (const changed of [
      { severity: "attention" as const },
      { title: "Changed" },
      { body: "Changed" },
      { recommendation: "Changed" },
    ])
      assert.notEqual(overviewRevision({ ...original, ...changed }), revision);
    assert.equal(
      overviewRevision({ ...original, ref: "reference", expiresAt: "2026-10-27T00:00:00Z" }),
      revision,
    );
  });

  it("silently marks all but the top five delivered on first source ingestion", () => {
    const inputs = Array.from({ length: 8 }, (_, index) =>
      input(String(index), index === 7 ? { severity: "critical" } : {}),
    );
    const first = ingestOverview([], snapshot(inputs), now, false);
    const pending = pendingOverview(first, "Global", now);
    assert.lengthOf(first, 8);
    assert.lengthOf(pending, 5);
    assert.equal(pending[0]?.key, "7");
    assert.lengthOf(
      first.filter((item) => item.deliveredRevision === item.revision),
      3,
    );
    const repeated = ingestOverview(first, snapshot(inputs), now + 1000, true);
    assert.lengthOf(pendingOverview(repeated, "Global", now + 1000), 5);
  });

  it("resolves missing items only in that context and source, then drops them after seven days", () => {
    const first = initial([input("missing")]);
    const personal = ingestOverview(
      first,
      snapshot([input("private")], { context: "Personal" }),
      now,
      true,
    );
    const anotherSource = ingestOverview(
      personal,
      snapshot([input("other")], { source: "threads" }),
      now,
      true,
    );
    const resolved = ingestOverview(anotherSource, snapshot([]), now + 1000, true);
    assert.equal(resolved.find((item) => item.key === "missing")?.resolvedAt, now + 1000);
    assert.isEmpty(
      pendingOverview(
        resolved.filter((item) => item.source === "system" && item.context === "Global"),
        "Global",
        now + 1000,
      ),
    );
    assert.equal(resolved.find((item) => item.key === "private")?.resolvedAt, null);
    assert.equal(resolved.find((item) => item.key === "other")?.resolvedAt, null);
    const beforeExpiry = ingestOverview(resolved, snapshot([]), now + 7 * day, true);
    assert.isTrue(beforeExpiry.some((item) => item.key === "missing"));
    const expired = ingestOverview(beforeExpiry, snapshot([]), now + 7 * day + 1000, true);
    assert.isFalse(expired.some((item) => item.key === "missing"));
    assert.lengthOf(expired, 2);
  });

  it("holds delivery at 22:00 and 06:59 Pacific and releases it at 07:00", () => {
    const pending = initial([input("quiet")]);
    for (const timestamp of ["2026-10-27T05:00:00Z", "2026-10-27T13:59:00Z"]) {
      const at = Date.parse(timestamp);
      assert.isFalse(overviewDue(settings, pending, at, at - day, false));
    }
    const at = Date.parse("2026-10-27T14:00:00Z");
    assert.isTrue(overviewDue(settings, pending, at, at - day, false));
  });

  it("critical bypasses the heartbeat interval but respects quiet hours, activity, and disabled settings", () => {
    const ordinary = initial([input("ordinary")]);
    const critical = initial([input("critical", { severity: "critical" })]);
    assert.isFalse(overviewDue(settings, ordinary, now, now - 60_000, false));
    assert.isTrue(overviewDue(settings, critical, now, now - 60_000, false));
    const quiet = Date.parse("2026-10-27T05:00:00Z");
    assert.isFalse(overviewDue(settings, critical, quiet, quiet - day, false));
    assert.isFalse(overviewDue(settings, critical, now, now - day, true));
    assert.isFalse(overviewDue({ ...settings, enabled: false }, critical, now, now - day, false));
    assert.isFalse(
      overviewDue({ ...settings, heartbeatMinutes: null }, critical, now, now - day, false),
    );
  });

  it("message IDs remain stable across retries and ordering, but change for revision, context, or count changes", () => {
    const first = initial([input("a"), input("b")]);
    const id = overviewMessageId("Global", first, ["Personal: 2 new items"]);
    assert.equal(overviewMessageId("Global", first.toReversed(), ["Personal: 2 new items"]), id);
    const repeated = ingestOverview(first, snapshot([input("a"), input("b")]), now + 1000, true);
    assert.equal(overviewMessageId("Global", repeated, ["Personal: 2 new items"]), id);
    const changed = ingestOverview(
      repeated,
      snapshot([input("a", { title: "Changed" }), input("b")]),
      now + 2000,
      true,
    );
    assert.notEqual(overviewMessageId("Global", changed, ["Personal: 2 new items"]), id);
    assert.equal(
      overviewMessageId("Global", changed, ["Personal: 2 new items"]),
      overviewMessageId("Global", changed.toReversed(), ["Personal: 2 new items"]),
    );
    assert.notEqual(overviewMessageId("Personal", first, ["Personal: 2 new items"]), id);
    assert.notEqual(overviewMessageId("Global", first, ["Personal: 3 new items"]), id);
  });

  it("supports snooze expiry, explicit reopen, and acknowledgement round trips", () => {
    const first = initial([input("controls")]);
    const snoozed = updateOverview(first, "Global", "controls", "snooze", now, 30);
    assert.equal(snoozed[0]?.status, "snoozed");
    assert.isEmpty(pendingOverview(snoozed, "Global", now + 29 * 60_000));
    assert.lengthOf(pendingOverview(snoozed, "Global", now + 30 * 60_000), 1);
    const reopened = updateOverview(
      delivered(snoozed),
      "Global",
      overviewIdentity(first[0]!),
      "reopen",
      now + 1000,
    );
    assert.equal(reopened[0]?.status, "open");
    assert.equal(reopened[0]?.snoozedUntil, null);
    assert.equal(reopened[0]?.deliveredAt, null);
    assert.lengthOf(pendingOverview(reopened, "Global", now + 1000), 1);
    const acknowledged = updateOverview(reopened, "Global", "controls", "ack", now + 2000);
    assert.isEmpty(pendingOverview(acknowledged, "Global", now + 2000));
    assert.lengthOf(
      pendingOverview(
        updateOverview(acknowledged, "Global", "controls", "reopen", now + 3000),
        "Global",
        now + 3000,
      ),
      1,
    );
  });

  it("Global carries every context as metadata while work contexts see only their own", () => {
    const first = initial([
      input("public", { title: "Global title", recommendation: "Global recommendation" }),
    ]);
    const mixed = ingestOverview(
      first,
      snapshot(
        [
          input("private", {
            title: "Private title",
            body: "Private body",
            recommendation: "Private recommendation",
          }),
        ],
        { context: "Personal" },
      ),
      now,
      true,
    );
    const global = pendingOverview(mixed, "Global", now);
    const personal = pendingOverview(mixed, "Personal", now);
    assert.lengthOf(global, 2);
    assert.deepEqual(
      personal.map((item) => item.key),
      ["private"],
    );
    assert.equal(
      overviewText(global.toSorted((a, b) => a.key.localeCompare(b.key))),
      "• Personal: Private title: Private recommendation\n• Global title: Global recommendation",
    );
    assert.isUndefined(
      overviewMetadata(
        global.find((item) => item.key === "private")!,
        "Global",
      ).body,
    );
    assert.equal(overviewMetadata(personal[0]!, "Personal").body, "Private body");
    assert.equal(updateOverview(mixed, "Personal", "public", "ack", now), mixed);
    assert.equal(
      pendingOverview(updateOverview(mixed, "Global", "private", "ack", now), "Global", now)[0]
        ?.key,
      "public",
    );
  });

  it("a list item is news only when a member joins that was not there in the last day", () => {
    const doctor = (failures: ReadonlyArray<string>, warnings: number) =>
      snapshot([
        input("doctor", {
          severity: failures.length > 0 ? "attention" : "info",
          title: `doctor: ${failures.length} failures, ${warnings} warnings`,
          members: failures,
        }),
      ]);
    const delivered = (items: ReadonlyArray<OverviewItem>) =>
      items.map((item) => markOverviewDelivered(item, now));
    const first = ingestOverview([], doctor(["ollama"], 2), now, true);
    assert.lengthOf(pendingOverview(first, "Global", now), 1);
    let items: ReadonlyArray<OverviewItem> = delivered(first);
    for (const [index, next] of [
      doctor(["ollama"], 3),
      doctor([], 2),
      doctor(["ollama"], 1),
    ].entries()) {
      items = ingestOverview(items, next, now + (index + 1) * 60_000, true);
      assert.isEmpty(pendingOverview(items, "Global", now + (index + 1) * 60_000));
    }
    assert.equal(items[0]?.title, "doctor: 1 failures, 1 warnings");
    const joined = ingestOverview(items, doctor(["ollama", "disk"], 1), now + day / 2, true);
    assert.lengthOf(pendingOverview(joined, "Global", now + day / 2), 1);
    const forgotten = ingestOverview(
      delivered(ingestOverview(joined, doctor([], 0), now + day / 2 + 1000, true)),
      doctor(["disk"], 0),
      now + 2 * day,
      true,
    );
    assert.lengthOf(pendingOverview(forgotten, "Global", now + 2 * day), 1);
  });

  it("a failure that was never told stays news after the list empties in between", () => {
    const doctor = (failures: ReadonlyArray<string>) =>
      snapshot([
        input("doctor", {
          severity: failures.length > 0 ? "attention" : "info",
          title: `doctor: ${failures.length} failures`,
          members: failures,
        }),
      ]);
    const routine = (items: ReadonlyArray<OverviewItem>) =>
      items.map((item) => markOverviewDelivered(item, now));
    const quiet = ingestOverview([], doctor(["gpu"]), now, true);
    assert.lengthOf(pendingOverview(quiet, "Global", now), 1);
    const cleared = routine(ingestOverview(quiet, doctor([]), now + 60_000, true));
    const back = ingestOverview(cleared, doctor(["gpu"]), now + 120_000, true);
    assert.lengthOf(pendingOverview(back, "Global", now + 120_000), 1);
  });

  it("a probe that times out keeps the members Nia was already told about", () => {
    const units = (failed: ReadonlyArray<string> | undefined) =>
      snapshot([
        input("units", {
          severity: failed === undefined || failed.length === 0 ? "info" : "attention",
          title: failed === undefined ? "units unknown" : `${failed.length} failed units`,
          ...(failed === undefined ? {} : { members: failed }),
        }),
      ]);
    const told = (items: ReadonlyArray<OverviewItem>) =>
      items.map((item) => markOverviewDelivered(item, now));
    const failed = told(ingestOverview([], units(["x.service"]), now, true));
    const unknown = told(ingestOverview(failed, units(undefined), now + 60_000, true));
    const again = ingestOverview(unknown, units(["x.service"]), now + 120_000, true);
    assert.isEmpty(pendingOverview(again, "Global", now + 120_000));
  });

  it("groups sources that share a label under one heading", () => {
    const items = [
      ...ingestOverview([], snapshot([input("a")], { source: "evolution-Global" }), now, true),
      ...ingestOverview([], snapshot([input("b")], { source: "threads" }), now, true),
      ...ingestOverview(
        [],
        snapshot([input("c")], { source: "evolution-Dimaggi", context: "Dimaggi" }),
        now,
        true,
      ),
    ];
    const headings = overviewText(items)
      .split("\n")
      .filter((line) => line.endsWith(":"));
    assert.lengthOf(headings, 2);
  });

  it("renders thread refs as link tokens that cannot be broken by their titles", () => {
    const [item] = initial([input("t", { title: "Fix [x]|y", ref: "thread:abc" })]);
    assert.equal(overviewText([item!]), "• [[thread:abc|Fix xy]]");
  });

  it("renders up to the post limit with an overflow count and excludes expired pending items", () => {
    const items = initial(
      Array.from({ length: OVERVIEW_POST_LIMIT + 2 }, (_, index) => input(String(index))),
    );
    const lines = overviewText(items, []).split("\n");
    assert.lengthOf(lines, OVERVIEW_POST_LIMIT + 1);
    assert.equal(lines[OVERVIEW_POST_LIMIT], "+2 more");
    const expired = initial([input("expired", { expiresAt: "2026-10-26T14:00:00.000Z" })]);
    assert.isEmpty(pendingOverview(expired, "Global", now));
    const stale = initial([
      input("invite", {
        invitation: { service: "Email", deadline: "2026-10-26T18:00:00Z" },
        expiresAt: "2026-11-16T18:00:00Z",
      }),
    ]);
    assert.isEmpty(pendingOverview(stale, "Global", now));
    const dated = initial([
      input("dated", { invitation: { service: "Email", deadline: "2026-10-26" } }),
    ]);
    const midnight = Date.parse("2026-10-27T00:00:00");
    assert.lengthOf(pendingOverview(dated, "Global", midnight - 1), 1);
    assert.isEmpty(pendingOverview(dated, "Global", midnight));
  });
});

it("groups a digest from several sources under source headings", () => {
  const mail = ingestOverview(
    [],
    snapshot([input("m", { title: "Bill due" })], { source: "mail" }),
    now,
    true,
  );
  const intel = ingestOverview(
    mail,
    snapshot([input("i", { title: "Radar", recommendation: "Read: https://x/#yb" })], {
      source: "intel",
    }),
    now,
    true,
  );
  assert.equal(
    overviewText(intel, []),
    "Mail:\n• Bill due\nDaily intel:\n• Radar: Read: https://x/#yb",
  );
});

it("adds an authenticated local-file token for an overview report", () => {
  const intel = ingestOverview(
    [],
    snapshot(
      [
        input("i", {
          title: "Daily intel: 2026-11-07",
          recommendation: "Security updates selected for review.",
          ref: "file:///var/www/intel/2026-11-07.md",
        }),
      ],
      { source: "intel" },
    ),
    now,
    true,
  );
  assert.equal(
    overviewText(intel, []),
    "• Daily intel: 2026-11-07: Security updates selected for review. [[file:file:///var/www/intel/2026-11-07.md|Read report]]",
  );
});

it("shows another context's evolution suggestion in Global under one heading, without its body", () => {
  const mail = ingestOverview(
    [],
    snapshot([input("m", { title: "Bill due" })], { source: "mail" }),
    now,
    true,
  );
  const items = ingestOverview(
    mail,
    snapshot(
      [
        input("e", {
          title: "Use case: status digests",
          body: "Evidence from a YB thread",
          recommendation: "Approve the playbook note.",
        }),
      ],
      { source: "evolution-yb", context: "YB" },
    ),
    now,
    true,
  );
  const global = pendingOverview(items, "Global", now).map((item) =>
    overviewMetadata(item, "Global"),
  );
  assert.equal(
    overviewText(global, []),
    "Mail:\n• Bill due\nSuggestions for Nia:\n• YB: Use case: status digests: Approve the playbook note.",
  );
  assert.notInclude(JSON.stringify(global), "Evidence from a YB thread");
});

it("first ingestion ignores expired items when selecting the five current notices", () => {
  const expired = Array.from({ length: 5 }, (_, index) =>
    input(`expired${index}`, { severity: "critical", expiresAt: "2026-10-25T00:00:00Z" }),
  );
  const items = ingestOverview([], snapshot([...expired, input("current")]), now, false);
  assert.deepEqual(
    pendingOverview(items, "Global", now).map((item) => item.key),
    ["current"],
  );
  const mail = ingestOverview(
    [],
    snapshot(
      [
        ...Array.from({ length: 6 }, (_, i) => input(String(i), { severity: "attention" })),
        input("z-invite", { invitation: { service: "GitHub", deadline: null } }),
      ],
      { source: "mail" },
    ),
    now,
    false,
  );
  assert.include(
    pendingOverview(mail, "Global", now).map((item) => item.key),
    "z-invite",
  );
});
it("repeated snapshots preserve arrival ordering while refreshing lastSeenAt", () => {
  const first = initial([input("older")]);
  const next = ingestOverview(first, snapshot([input("older"), input("newer")]), now + 1000, true);
  const repeated = ingestOverview(
    next,
    snapshot([input("older"), input("newer")]),
    now + 2000,
    true,
  );
  assert.deepEqual(
    pendingOverview(repeated, "Global", now + 2000).map((item) => item.key),
    ["newer", "older"],
  );
  assert.equal(repeated.find((item) => item.key === "older")?.lastSeenAt, now + 2000);
});

describe("filtered overview reads", () => {
  const intel = ingestOverview(
    [],
    snapshot(
      [
        input("idea-today", {
          title: "DuckDB extension",
          body: "Idea body",
          recommendation: "Propose !research:yb-feature",
          observedAt: now,
        }),
        input("radar-today", { recommendation: "Read: radar", observedAt: now }),
        input("idea-old", { recommendation: "Propose !research:default", observedAt: now - day }),
      ],
      { source: "intel" },
    ),
    now,
    true,
  );
  const items = ingestOverview(
    intel,
    snapshot([input("disk", { severity: "critical" })], { source: "system" }),
    now,
    true,
  );

  it("combines source, research-idea and date filters", () => {
    const filter = { source: "intel", researchIdeas: true, since: now - 60_000 };
    assert.deepEqual(
      items.filter((item) => matchesOverviewFilter(item, filter)).map((item) => item.key),
      ["idea-today"],
    );
    assert.deepEqual(
      items
        .filter((item) => matchesOverviewFilter(item, { until: now - 60_000 }))
        .map((item) => item.key),
      ["idea-old"],
    );
    assert.deepEqual(
      items
        .filter((item) => matchesOverviewFilter(item, { severity: "critical", context: "Global" }))
        .map((item) => item.key),
      ["disk"],
    );
  });

  it("hides acknowledged items unless closed items are requested", () => {
    const acked = updateOverview(items, "Global", "disk", "ack", now);
    assert.isFalse(acked.some((item) => item.key === "disk" && matchesOverviewFilter(item, {})));
    assert.isTrue(
      acked.some(
        (item) => item.key === "disk" && matchesOverviewFilter(item, { includeClosed: true }),
      ),
    );
  });

  it("pages in sorted order and strips delivery bookkeeping", () => {
    const sorted = sortOverview(items);
    const first = overviewPage(sorted, 0, 3);
    assert.equal(first.total, 4);
    assert.equal(first.nextOffset, 3);
    assert.deepEqual(
      first.items.map((item) => item.key),
      sorted.slice(0, 3).map((item) => item.key),
    );
    const last = overviewPage(sorted, first.nextOffset ?? 0, 3);
    assert.deepEqual(
      last.items.map((item) => item.key),
      [sorted[3]!.key],
    );
    assert.isNull(last.nextOffset);
    const idea = overviewPage(sorted).items.find((item) => item.key === "idea-today");
    assert.deepEqual(idea, {
      key: "idea-today",
      context: "Global",
      source: "intel",
      severity: "info",
      status: "open",
      title: "DuckDB extension",
      body: "Idea body",
      recommendation: "Propose !research:yb-feature",
      changedAt: "2026-10-26T19:00:00.000Z",
    });
  });
});

it("a heartbeat turn shows only a final reply that is not the silent marker", () => {
  const run = (id: string, status: string) => ({
    id,
    status,
    userMessageId: `d4-agent:${overviewHeartbeatId("d4-overview:abc")}`,
  });
  const reply = (id: string, runId: string | null, text: string, role = "assistant") => ({
    id,
    runId,
    role,
    text,
  });
  const runs = [
    run("silent", "completed"),
    run("alert", "completed"),
    run("open", "running"),
    run("stopped", "failed"),
    { id: "user", status: "completed", userMessageId: "d4-agent:1" },
  ];
  const hidden = overviewHiddenMessages(runs, [
    reply("d4-overview:old", null, "• Disk needs attention", "system"),
    reply("s1", "silent", "Checking the backup."),
    reply("s2", "silent", "**Nothing_to_report**.\n"),
    reply("a1", "alert", "Reading the thread."),
    reply("a2", "alert", "Backup is stuck; NOTHING_TO_REPORT otherwise."),
    reply("o1", "open", "Still working."),
    reply("f1", "stopped", "Reading the thread."),
    reply("u1", "user", "NOTHING_TO_REPORT"),
  ]);
  assert.deepEqual([...hidden].sort(), ["a1", "d4-overview:old", "f1", "o1", "s1", "s2"]);
  const outcome = (status: string, replies: number) =>
    overviewHeartbeatOutcome(
      [run("r", status)],
      Array.from({ length: replies }, (_, index) => reply(`m${index}`, "r", "Nothing to report.")),
      "d4-overview:abc",
    );
  assert.equal(outcome("running", 1), "open");
  assert.equal(outcome("completed", 1), "answered");
  assert.equal(outcome("completed", 0), "failed");
  assert.equal(outcome("interrupted", 1), "failed");
  assert.equal(overviewHeartbeatOutcome([], [], "d4-overview:abc"), "open");
});

it("keeps only the last reply of a turn in Nia's saved history", () => {
  const message = (id: string, runId: string | null, text: string, role = "assistant") => ({
    id,
    runId,
    role,
    text,
  });
  const narration = narrationMessages([
    message("u1", "run-1", "Status", "user"),
    message("a1", "run-1", "I'll check the threads."),
    message("a2", "run-1", "Two are running."),
    message("a3", "run-1", " "),
    message("b1", "run-2", "Backup failed."),
    message("c1", null, "Outside a turn."),
  ]);
  assert.deepEqual([...narration], ["a1"]);

  const pi = (turn: string, part: number) => ({
    id: `message:provider:pi:native-item:provider-turn%3A${turn}%3Am${part}%3Ac1`,
  });
  const saved = [
    pi("t1", 1),
    pi("t1", 4),
    { id: "d4-agent:1" },
    pi("t2", 2),
    pi("t3", 1),
    { id: "message:provider:claude:1" },
    { id: "message:provider:claude:2" },
  ];
  assert.deepEqual(withoutNarration(saved), saved.slice(1));
});
