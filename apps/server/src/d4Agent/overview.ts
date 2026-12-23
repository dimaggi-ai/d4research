import {
  D4_OVERVIEW_HEARTBEAT_MESSAGE_PREFIX,
  D4BrainContext,
  isD4OverviewSilentReply as isSilentReply,
  type D4AgentSettings,
} from "@d4research/contracts/d4Agent";
import { sha256Hex } from "@d4research/shared/hash";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { heartbeatWindowOpen, isQuietHour } from "./policy.ts";
import { MailInvitation } from "./mailInvitation.ts";

export const OverviewItem = Schema.Struct({
  invitation: Schema.optionalKey(MailInvitation),
  context: D4BrainContext,
  source: Schema.String,
  key: Schema.String,
  revision: Schema.String,
  severity: Schema.Literals(["info", "attention", "critical"]),
  title: Schema.String,
  body: Schema.optionalKey(Schema.String),
  recommendation: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  firstSeenAt: Schema.Number,
  lastSeenAt: Schema.Number,
  revisedAt: Schema.optionalKey(Schema.Number),
  deliveredRevision: Schema.NullOr(Schema.String),
  deliveredAt: Schema.NullOr(Schema.Number),
  /** The members of a list item (failed checks, failed units) in its latest snapshot. */
  members: Schema.optionalKey(Schema.Array(Schema.String)),
  /** When each member Nia was told about was last in the list. */
  memberSeenAt: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  status: Schema.Literals(["open", "acknowledged", "snoozed"]),
  snoozedUntil: Schema.NullOr(Schema.Number),
  expiresAt: Schema.optionalKey(Schema.String),
  resolvedAt: Schema.NullOr(Schema.Number),
});
export type OverviewItem = typeof OverviewItem.Type;
export type OverviewInput = Pick<
  OverviewItem,
  "key" | "severity" | "title" | "body" | "recommendation" | "ref" | "expiresAt" | "invitation"
> & {
  readonly observedAt?: number;
  /**
   * The entries a list item counts, such as the failed checks of a health report. The item is
   * news only when an entry joins that was not there in the last day: its title carries counts
   * that move while flaky entries come and go.
   */
  readonly members?: ReadonlyArray<string>;
};
const MEMBER_MEMORY_MS = 24 * 60 * 60 * 1000;
// A list that keeps gaining members (a unit storm) is posted again at most this often.
const MEMBER_RENOTIFY_MS = 6 * 60 * 60 * 1000;
export type OverviewSnapshot = {
  readonly context: D4BrainContext;
  readonly source: string;
  readonly items: ReadonlyArray<OverviewInput>;
};
/** Marks the item's current revision as told to Nia, and with it each of its members. */
export const markOverviewDelivered = (item: OverviewItem, now: number): OverviewItem => ({
  ...item,
  deliveredRevision: item.revision,
  deliveredAt: now,
  ...(item.members === undefined || item.members.length === 0
    ? {}
    : {
        memberSeenAt: {
          ...item.memberSeenAt,
          ...Object.fromEntries(item.members.map((member) => [member, now] as const)),
        },
      }),
});
/** Returns the items a heartbeat sent at `sentAt` to pending: its run ended without an answer. */
export const reopenOverviewDelivery = (
  items: ReadonlyArray<OverviewItem>,
  sentAt: number | undefined,
): ReadonlyArray<OverviewItem> =>
  items.map((item) =>
    item.deliveredAt === sentAt && item.deliveredRevision === item.revision
      ? { ...item, deliveredRevision: null, deliveredAt: null }
      : item,
  );
export const overviewIdentity = (item: Pick<OverviewItem, "context" | "source" | "key">) =>
  JSON.stringify([item.context, item.source, item.key]);
// Numbers in a status line (disk percent, ages, counts) move on every probe; only a change of
// wording or severity is a new state worth telling the user about.
const stableText = (text: string | undefined) =>
  text === undefined ? null : text.replace(/\d+(?:[.,:]\d+)*/g, "#");
export const overviewRevision = (item: OverviewInput) =>
  sha256Hex(
    JSON.stringify(
      item.members === undefined
        ? [
            item.severity,
            stableText(item.title),
            stableText(item.body),
            stableText(item.recommendation),
          ]
        : [item.severity, "members"],
    ),
  );
// Feeds that report news rather than broken work stay in Overview unless critical; intel reaches
// the chat through its own announcement line.
const overviewFeed = (source: string) =>
  source === "mail" ||
  source === "cto" ||
  source.startsWith("intel") ||
  source.startsWith("evolution-") ||
  source.startsWith("brain-evolution-");
export const overviewRoutine = (item: Pick<OverviewItem, "source" | "severity" | "invitation">) =>
  item.invitation === undefined &&
  (item.severity === "info" || (item.severity === "attention" && overviewFeed(item.source)));
export const cleanOverviewText = (text: string, limit = 200) =>
  text
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\[\[|\]\]/g, "")
    .slice(0, limit);
const order = { critical: 0, attention: 1, info: 2 };
export const sortOverview = (items: ReadonlyArray<OverviewItem>) =>
  items.toSorted(
    (a, b) =>
      order[a.severity] - order[b.severity] ||
      (b.revisedAt ?? b.firstSeenAt) - (a.revisedAt ?? a.firstSeenAt) ||
      overviewIdentity(a).localeCompare(overviewIdentity(b)),
  );

// Research ideas are the overview items an intel or evolution producer marks for a research run.
const isResearchIdea = (item: Pick<OverviewItem, "recommendation">) =>
  item.recommendation?.includes("Propose !research:") === true;
export type OverviewFilter = {
  readonly includeClosed?: boolean;
  readonly source?: string;
  readonly context?: D4BrainContext;
  readonly severity?: OverviewItem["severity"];
  readonly researchIdeas?: boolean;
  /** Inclusive lower bound on the time the item last changed, in epoch milliseconds. */
  readonly since?: number;
  /** Exclusive upper bound on the same time. */
  readonly until?: number;
};
const overviewChangedAt = (item: OverviewItem) => item.revisedAt ?? item.firstSeenAt;
export const matchesOverviewFilter = (item: OverviewItem, filter: OverviewFilter) =>
  (filter.includeClosed === true || (item.resolvedAt === null && item.status !== "acknowledged")) &&
  (filter.source === undefined || item.source === filter.source) &&
  (filter.context === undefined || item.context === filter.context) &&
  (filter.severity === undefined || item.severity === filter.severity) &&
  (filter.researchIdeas !== true || isResearchIdea(item)) &&
  (filter.since === undefined || overviewChangedAt(item) >= filter.since) &&
  (filter.until === undefined || overviewChangedAt(item) < filter.until);
const OVERVIEW_PAGE_LIMIT = 20;
// The full list outgrows what a model harness reads in one tool result, so models get pages of
// items without the server's delivery bookkeeping (revision hashes, delivery marks).
export function overviewPage(
  items: ReadonlyArray<OverviewItem>,
  offset = 0,
  limit = OVERVIEW_PAGE_LIMIT,
) {
  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
  const page = items.slice(offset, offset + limit).map((item) => ({
    key: item.key,
    context: item.context,
    source: item.source,
    severity: item.severity,
    status: item.status,
    title: item.title,
    ...(item.body === undefined ? {} : { body: item.body }),
    ...(item.recommendation === undefined ? {} : { recommendation: item.recommendation }),
    ...(item.ref === undefined ? {} : { ref: item.ref }),
    changedAt: iso(overviewChangedAt(item)),
    ...(item.snoozedUntil === null ? {} : { snoozedUntil: iso(item.snoozedUntil) }),
    ...(item.resolvedAt === null ? {} : { resolvedAt: iso(item.resolvedAt) }),
  }));
  const next = offset + page.length;
  return {
    total: items.length,
    offset,
    nextOffset: next < items.length ? next : null,
    items: page,
  };
}

export function ingestOverview(
  previous: ReadonlyArray<OverviewItem>,
  snapshot: OverviewSnapshot,
  now: number,
  initialized: boolean,
): ReadonlyArray<OverviewItem> {
  const old = new Map(previous.map((item) => [overviewIdentity(item), item]));
  const incoming = new Set(snapshot.items.map((item) => item.key));
  // A producer may add a namespace to its keys ("<id>" becomes "mail:<id>"). An item it already
  // sent under the bare key, with unchanged content, is not new. Identical content under an
  // unrelated key still is.
  const renamedFrom = (key: string, revision: string) => {
    const bare = key.slice(key.indexOf(":") + 1);
    if (bare === key || incoming.has(bare)) return undefined;
    const item = old.get(overviewIdentity({ ...snapshot, key: bare }));
    return item?.revision === revision && item.deliveredRevision === revision ? item : undefined;
  };
  const next = previous
    .filter((item) => item.context !== snapshot.context || item.source !== snapshot.source)
    .concat(
      previous
        .filter(
          (item) =>
            item.context === snapshot.context &&
            item.source === snapshot.source &&
            !incoming.has(item.key),
        )
        .map((item) => ({ ...item, resolvedAt: item.resolvedAt ?? now })),
      snapshot.items.map((raw) => {
        const { observedAt, members, ...input } = raw;
        const existing = old.get(overviewIdentity({ ...snapshot, key: input.key }));
        const revision = overviewRevision(raw);
        const remembered = Object.entries(existing?.memberSeenAt ?? {}).filter(
          ([, seenAt]) => now - seenAt < MEMBER_MEMORY_MS,
        );
        const known = new Set(remembered.map(([name]) => name));
        const listed = new Set(existing?.members ?? []);
        // A member Nia was never told about stays news until a heartbeat delivers it, even when
        // the list empties in between; only a member new since the last snapshot resets delivery.
        const joined =
          members !== undefined &&
          members.some((member) => !known.has(member) && !listed.has(member)) &&
          (existing?.deliveredAt == null || now - existing.deliveredAt >= MEMBER_RENOTIFY_MS);
        const unheard = members !== undefined && members.some((member) => !known.has(member));
        // A snapshot without members (a probe that timed out) keeps what Nia already heard.
        const memberSeenAt =
          remembered.length === 0
            ? {}
            : {
                memberSeenAt: Object.fromEntries([
                  ...remembered,
                  ...(members ?? [])
                    .filter((member) => known.has(member))
                    .map((member) => [member, now] as const),
                ]),
              };
        // Known members leaving or returning keep the item as delivered as it was.
        const settled =
          members !== undefined && !unheard && existing?.deliveredRevision === existing?.revision;
        // Older servers silently marked routine mail delivered. Retry only open invitations
        // when the typed notice first arrives, even if its rendered deadline also changed.
        const upgraded =
          snapshot.source === "mail" &&
          input.invitation !== undefined &&
          existing !== undefined &&
          existing.invitation === undefined;
        const changed =
          (existing?.revision !== revision && !upgraded) || (existing !== undefined && joined);
        const seen = existing === undefined ? renamedFrom(input.key, revision) : undefined;
        if (seen !== undefined)
          return {
            ...input,
            context: snapshot.context,
            source: snapshot.source,
            revision,
            firstSeenAt: seen.firstSeenAt,
            lastSeenAt: now,
            revisedAt: seen.revisedAt ?? seen.firstSeenAt,
            deliveredRevision: revision,
            deliveredAt: seen.deliveredAt,
            status: seen.status,
            snoozedUntil: seen.snoozedUntil,
            resolvedAt: null,
          };
        return {
          ...input,
          ...(members === undefined ? {} : { members }),
          ...memberSeenAt,
          context: snapshot.context,
          source: snapshot.source,
          revision,
          firstSeenAt: existing?.firstSeenAt ?? now,
          lastSeenAt: now,
          revisedAt: changed ? (observedAt ?? now) : (existing.revisedAt ?? existing.firstSeenAt),
          deliveredRevision:
            joined || upgraded
              ? null
              : settled && existing !== undefined
                ? revision
                : (existing?.deliveredRevision ?? null),
          deliveredAt: upgraded ? null : (existing?.deliveredAt ?? null),
          status: changed ? ("open" as const) : existing.status,
          snoozedUntil: changed ? null : existing.snoozedUntil,
          resolvedAt: null,
        };
      }),
    )
    .filter((item) => item.resolvedAt === null || now - item.resolvedAt < 7 * 86_400_000);
  if (initialized) return next;
  const first = sortOverview(
    next.filter(
      (item) =>
        item.context === snapshot.context &&
        item.source === snapshot.source &&
        item.resolvedAt === null &&
        (item.expiresAt === undefined || Date.parse(item.expiresAt) > now),
    ),
  );
  const silent = new Set(first.slice(5).map(overviewIdentity));
  return next.map((item) =>
    silent.has(overviewIdentity(item)) && !(item.source === "mail" && item.invitation)
      ? markOverviewDelivered(item, now)
      : item,
  );
}
// Global is the single overview chat: it carries every context's items, while a work context
// sees only its own.
export const overviewVisible = (item: Pick<OverviewItem, "context">, context: D4BrainContext) =>
  context === "Global" || item.context === context;
// Other contexts reach Global as metadata only (title, status, links), never their bodies.
export const overviewMetadata = (item: OverviewItem, context: D4BrainContext): OverviewItem => {
  if (item.context === context) return item;
  const { body: _body, ...metadata } = item;
  return metadata;
};
export const pendingOverview = (
  items: ReadonlyArray<OverviewItem>,
  context: D4BrainContext,
  now: number,
) =>
  sortOverview(
    items.filter(
      (item) =>
        overviewVisible(item, context) &&
        item.resolvedAt === null &&
        item.status !== "acknowledged" &&
        (item.status !== "snoozed" || (item.snoozedUntil !== null && item.snoozedUntil <= now)) &&
        (item.expiresAt === undefined || Date.parse(item.expiresAt) > now) &&
        (item.invitation?.deadline == null ||
          (item.invitation.deadline.length === 10
            ? Date.parse(`${item.invitation.deadline}T23:59:59.999`) >= now
            : Date.parse(item.invitation.deadline) > now)) &&
        item.deliveredRevision !== item.revision,
    ),
  );
const overviewQuietHours = (settings: D4AgentSettings) =>
  settings.quietHours ?? {
    startMinute: 22 * 60,
    endMinute: 7 * 60,
    utcOffsetMinutes: -480,
    timeZone: "America/Los_Angeles",
  };
export const overviewQuiet = (settings: D4AgentSettings, now: number) =>
  isQuietHour(now, overviewQuietHours(settings));
export function overviewDue(
  settings: D4AgentSettings,
  items: ReadonlyArray<OverviewItem>,
  now: number,
  lastAt: number,
  busy: boolean,
) {
  const quiet = overviewQuietHours(settings);
  return (
    settings.enabled &&
    settings.heartbeatMinutes !== null &&
    !busy &&
    !isQuietHour(now, quiet) &&
    (items.some((item) => item.severity === "critical") ||
      heartbeatWindowOpen({ settings: { ...settings, quietHours: quiet }, now, lastAt, busy }))
  );
}
export const overviewMessageId = (
  context: D4BrainContext,
  items: ReadonlyArray<OverviewItem>,
  counts: ReadonlyArray<string> = [],
) =>
  `d4-overview:${sha256Hex(JSON.stringify([context, items.map((item) => [overviewIdentity(item), item.revision]).sort(), counts]))}`;
const OVERVIEW_HEARTBEAT_PREFIX = D4_OVERVIEW_HEARTBEAT_MESSAGE_PREFIX.slice("d4-agent:".length);
export const overviewHeartbeatId = (messageId: string) => OVERVIEW_HEARTBEAT_PREFIX + messageId;
const RUN_STOPPED = new Set(["failed", "interrupted", "cancelled", "rolled_back"]);
type HeartbeatRun = {
  readonly id: string;
  readonly userMessageId: string;
  readonly status: string;
};
type HeartbeatMessage = {
  readonly id: string;
  readonly runId: string | null;
  readonly role: string;
  readonly text: string;
};
/** "failed" means the model gave no judgement, so the caller must show the list itself. */
export function overviewHeartbeatOutcome(
  runs: ReadonlyArray<HeartbeatRun>,
  messages: ReadonlyArray<HeartbeatMessage>,
  messageId: string,
): "open" | "answered" | "failed" {
  const run = runs.find(
    (entry) => String(entry.userMessageId) === `d4-agent:${OVERVIEW_HEARTBEAT_PREFIX}${messageId}`,
  );
  if (run === undefined) return "open";
  if (RUN_STOPPED.has(run.status)) return "failed";
  if (run.status !== "completed") return "open";
  return messages.some(
    (message) =>
      message.runId === run.id && message.role === "assistant" && message.text.trim() !== "",
  )
    ? "answered"
    : "failed";
}
// A heartbeat turn shows only the final reply of a completed run, and only when that reply is not
// the silent marker. Interim text, replies of stopped runs and the list posts of older builds stay
// in the thread history as the trace.
export function overviewHiddenMessages(
  runs: ReadonlyArray<HeartbeatRun>,
  messages: ReadonlyArray<HeartbeatMessage>,
): ReadonlySet<string> {
  const hidden = new Set(
    messages
      .filter((message) => String(message.id).startsWith("d4-overview:"))
      .map((message) => message.id),
  );
  for (const run of runs) {
    if (!String(run.userMessageId).startsWith(`d4-agent:${OVERVIEW_HEARTBEAT_PREFIX}`)) continue;
    const replies = messages.filter(
      (message) => message.runId === run.id && message.role === "assistant",
    );
    const final = run.status === "completed" ? replies.at(-1) : undefined;
    for (const reply of replies)
      if (reply !== final || isSilentReply(reply.text)) hidden.add(reply.id);
  }
  return hidden;
}
/**
 * What Nia says while she works ("I'll check the threads…"): every reply of a run except its last.
 * Earlier sessions are shown from her saved history, where each of these would be its own message.
 */
export function narrationMessages(messages: ReadonlyArray<HeartbeatMessage>): ReadonlySet<string> {
  const last = new Map<string, string>();
  const narration = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant" || message.runId === null || !message.text.trim()) continue;
    const previous = last.get(message.runId);
    if (previous !== undefined) narration.add(previous);
    last.set(message.runId, message.id);
  }
  return narration;
}

// Histories saved before narration was left out name no run, but Pi's message IDs name the turn.
const PI_MESSAGE = /^(message:provider:pi:.+)%3Am\d+%3Ac\d+$/;
export function withoutNarration<T extends { readonly id: string }>(
  transcript: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const turnOf = (entry: T | undefined) => entry && PI_MESSAGE.exec(entry.id)?.[1];
  return transcript.filter((entry, index) => {
    const turn = turnOf(entry);
    return turn === undefined || turn !== turnOf(transcript[index + 1]);
  });
}

// One post carries the whole morning digest; the rest follows on the next heartbeat.
export const OVERVIEW_POST_LIMIT = 30;
const sourceLabels: Record<string, string> = {
  mail: "Mail",
  intel: "Daily intel",
  system: "System",
  threads: "Threads",
  scheduled: "Scheduled runs",
  cto: "CTO",
};
// The daily evolution round writes one source per context (evolution-global, evolution-yb, ...).
const sourceLabel = (source: string) =>
  sourceLabels[source] ?? (source.startsWith("evolution-") ? "Suggestions for Nia" : source);
// Thread refs become [[thread:ID|title]] links, which the server validates before display.
const overviewLine = (item: OverviewItem, context: D4BrainContext) => {
  const thread = item.ref?.startsWith("thread:") ? item.ref.slice("thread:".length) : null;
  const title =
    thread === null || /[|\]]/.test(thread)
      ? item.title
      : `[[thread:${thread}|${item.title.replace(/[[\]|]/g, "")}]]`;
  const label = item.context === context ? "" : `${item.context}: `;
  const file = item.ref?.startsWith("file:///") && !/[|\]]/.test(item.ref) ? item.ref : null;
  return `• ${label}${title}${item.recommendation ? `: ${item.recommendation}` : ""}${file ? ` [[file:${file}|Read report]]` : ""}`;
};
export const overviewText = (
  items: ReadonlyArray<OverviewItem>,
  counts: ReadonlyArray<string> = [],
  context: D4BrainContext = "Global",
) => {
  const shown = items.slice(0, OVERVIEW_POST_LIMIT);
  // Several sources share one label (every evolution-<context> source), so group by label.
  const labels = [...new Set(shown.map((item) => sourceLabel(item.source)))];
  const body =
    labels.length < 2
      ? shown.map((item) => overviewLine(item, context))
      : labels.flatMap((label) => [
          `${label}:`,
          ...shown
            .filter((item) => sourceLabel(item.source) === label)
            .map((item) => overviewLine(item, context)),
        ]);
  return [
    ...body,
    ...(items.length > OVERVIEW_POST_LIMIT ? [`+${items.length - OVERVIEW_POST_LIMIT} more`] : []),
    ...counts,
  ].join("\n");
};
export function updateOverview(
  items: ReadonlyArray<OverviewItem>,
  context: D4BrainContext,
  key: string,
  op: "ack" | "snooze" | "reopen",
  now: number,
  minutes = 60,
): ReadonlyArray<OverviewItem> {
  const matching = items.filter(
    (item) =>
      overviewVisible(item, context) && (overviewIdentity(item) === key || item.key === key),
  );
  if (matching.length !== 1 || !Number.isInteger(minutes) || minutes < 1 || minutes > 525600)
    return items;
  return items.map((item) =>
    item !== matching[0]
      ? item
      : {
          ...item,
          status: op === "ack" ? "acknowledged" : op === "snooze" ? "snoozed" : "open",
          snoozedUntil: op === "snooze" ? now + minutes * 60_000 : null,
          ...(op === "reopen" ? { deliveredRevision: null, deliveredAt: null } : {}),
        },
  );
}
