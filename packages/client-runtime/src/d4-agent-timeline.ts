import {
  D4_OVERVIEW_HEARTBEAT_MESSAGE_PREFIX,
  type D4AgentTranscriptEntry,
  type D4AgentState,
  isD4OverviewSilentReply,
  type D4BrainContext,
  type EnvironmentId,
  MessageId,
  type OrchestrationV2ProjectedTurnItem,
  type ThreadId,
  TurnItemId,
} from "@d4research/contracts";
import { formatThreadLink } from "@d4research/shared/threadLinks";
import * as DateTime from "effect/DateTime";

export function niaTrackingNotices(state: Pick<D4AgentState, "brainContext" | "transcript">) {
  return (state.transcript ?? [])
    .filter(
      (entry) =>
        entry.role === "system" &&
        entry.context === state.brainContext &&
        /^(?:action-created|report|archived):/.test(entry.id),
    )
    .reverse();
}

// An Overview heartbeat turn shows only Nia's finished last reply, and nothing when that reply is
// the silent marker: its prompt, its work and its earlier narration never reach the chat.
export function withoutHeartbeatTrace(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const lastReply = new Map<string, TurnItemId | null>();
  for (const { item } of items)
    if (
      item.type === "user_message" &&
      item.runId !== null &&
      item.messageId.startsWith(D4_OVERVIEW_HEARTBEAT_MESSAGE_PREFIX)
    )
      lastReply.set(item.runId, null);
  if (lastReply.size === 0) return items;
  for (const { item } of items)
    if (item.type === "assistant_message" && item.runId !== null && lastReply.has(item.runId))
      lastReply.set(item.runId, item.id);
  return items.filter(
    ({ item }) =>
      item.runId === null ||
      !lastReply.has(item.runId) ||
      (item.type === "assistant_message" &&
        lastReply.get(item.runId) === item.id &&
        !item.streaming &&
        !isD4OverviewSilentReply(item.text)),
  );
}

// The chat renders Markdown links as new-tab anchors; the server accepts only http(s) URLs.
function externalLink(link: D4AgentTranscriptEntry["links"][number]): string[] {
  if (link.url === undefined || !/^https?:\/\//i.test(link.url)) return [];
  const label =
    link.label
      .replace(/[[\]\\\r\n]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || link.url;
  const destination = /[()<>\s]/.test(link.url) ? `<${link.url.replace(/[<>]/g, "")}>` : link.url;
  return [`[${label}](${destination})`];
}

// Rows are rebuilt on every render and every state poll; a reused row keeps the timeline's
// incremental entries, which key on row identity, from re-deriving and re-measuring the feed.
const noticeRows = new Map<string, { signature: string; row: OrchestrationV2ProjectedTurnItem }>();

export function appendNiaSystemNotices(
  allItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  transcript: ReadonlyArray<D4AgentTranscriptEntry>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  context: D4BrainContext,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const items = withoutHeartbeatTrace(allItems);
  const ids = new Set(items.flatMap((row) => [row.item.id, row.sourceItemId]));
  const notices = transcript.filter(
    (entry) =>
      entry.role === "system" &&
      entry.context === context &&
      /^(?:action-created|report|archived|forgotten|inbox):/.test(entry.id),
  );
  let result: OrchestrationV2ProjectedTurnItem[] | undefined;
  let nextPosition = items.reduce((next, row) => Math.max(next, row.position + 1), 0);
  let nextOrdinal = items.reduce((next, row) => Math.max(next, row.item.ordinal + 1), 0);
  for (const entry of notices) {
    const id = TurnItemId.make(entry.id);
    if (ids.has(id)) continue;
    ids.add(id);
    const at = DateTime.makeUnsafe(entry.createdAt);
    const links = entry.links.flatMap((link) =>
      link.threadId === null
        ? externalLink(link)
        : [formatThreadLink({ environmentId, threadId: link.threadId }, link.label)],
    );
    const detail = links.length > 0 ? `${entry.text}\n\n${links.join("\n")}` : entry.text;
    const summary = entry.text.split("\n")[0]?.trim() || entry.text;
    result ??= [...items];
    const position = nextPosition++;
    const ordinal = nextOrdinal++;
    const key = `${environmentId}\u0000${threadId}\u0000${entry.id}`;
    const signature = `${position}\u0000${ordinal}\u0000${entry.createdAt}\u0000${detail}`;
    const cached = noticeRows.get(key);
    const row: OrchestrationV2ProjectedTurnItem =
      cached?.signature === signature
        ? cached.row
        : noticeRow(id, threadId, at, summary, detail, position, ordinal);
    if (cached?.signature !== signature) {
      if (noticeRows.size >= 2_000) noticeRows.clear();
      noticeRows.set(key, { signature, row });
    }
    // Keep committed ordering authoritative; only place supplemental notices by time.
    const insertion = result.findIndex(
      (existing) =>
        DateTime.toEpochMillis(existing.item.startedAt ?? existing.item.updatedAt) >
        DateTime.toEpochMillis(at),
    );
    if (insertion === -1) result.push(row);
    else result.splice(insertion, 0, row);
  }
  return result ?? items;
}

function noticeRow(
  id: TurnItemId,
  threadId: ThreadId,
  at: DateTime.Utc,
  summary: string,
  detail: string,
  position: number,
  ordinal: number,
): OrchestrationV2ProjectedTurnItem {
  return {
    position,
    visibility: "synthetic",
    sourceThreadId: threadId,
    sourceItemId: id,
    item: {
      id,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed",
      title: summary,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "notification",
      source: { kind: "system" },
      outcome: "completed",
      summary,
      detail,
    },
  };
}

// Older transcripts carry session bookkeeping posts; they are not messages for the user.
const SESSION_NOTICE =
  /^(New session\.|Resumed \S+ session\.|Context changed to \S+\. New session\.|Session size limit reached\. New \S+ session\.)$/;

// Nia's state is refetched on a timer. Reusing a row whose entry did not change keeps the feed
// caches, which key on row identity, from rebuilding the whole history on every refetch.
const earlierRows = new Map<string, { signature: string; row: OrchestrationV2ProjectedTurnItem }>();

function earlierRow(
  entry: D4AgentTranscriptEntry,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): OrchestrationV2ProjectedTurnItem {
  const links = entry.links.flatMap((link) =>
    link.threadId === null
      ? externalLink(link)
      : entry.text.includes(link.threadId)
        ? []
        : [formatThreadLink({ environmentId, threadId: link.threadId }, link.label)],
  );
  const text = links.length > 0 ? `${entry.text}\n\n${links.join("\n")}` : entry.text;
  const key = `${environmentId}\u0000${threadId}\u0000${entry.id}`;
  const signature = `${entry.role}\u0000${entry.createdAt}\u0000${entry.attachments?.length ?? 0}\u0000${text}`;
  const cached = earlierRows.get(key);
  if (cached?.signature === signature) return cached.row;
  const id = TurnItemId.make(entry.id);
  const at = DateTime.makeUnsafe(entry.createdAt);
  const base = {
    id,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed" as const,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  const summary = entry.text.split("\n")[0]?.trim() || entry.text;
  const row: OrchestrationV2ProjectedTurnItem = {
    position: 0,
    visibility: "synthetic",
    sourceThreadId: threadId,
    sourceItemId: id,
    item:
      entry.role === "user"
        ? {
            ...base,
            title: null,
            type: "user_message",
            messageId: MessageId.make(entry.id),
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            text,
            attachments: entry.attachments ?? [],
          }
        : entry.role === "assistant"
          ? {
              ...base,
              title: null,
              type: "assistant_message",
              messageId: MessageId.make(entry.id),
              text,
              streaming: false,
            }
          : {
              ...base,
              title: summary,
              type: "notification",
              source: { kind: "system" },
              outcome: "completed",
              summary,
              detail: text,
            },
  };
  if (earlierRows.size >= 2_000) earlierRows.clear();
  earlierRows.set(key, { signature, row });
  return row;
}

/**
 * Nia starts a new thread for every session, so one thread holds only the latest part of the
 * conversation. This puts what was said in earlier sessions ahead of the thread's own items.
 */
export function prependNiaEarlierSessions(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  transcript: ReadonlyArray<D4AgentTranscriptEntry>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  context: D4BrainContext,
  threadCreatedAtMs: number,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const own = new Set<string>(
    items.flatMap((row) =>
      row.item.type === "user_message" || row.item.type === "assistant_message"
        ? [row.item.id, row.sourceItemId, row.item.messageId]
        : [row.item.id, row.sourceItemId],
    ),
  );
  const earlier = transcript.filter(
    (entry) =>
      entry.context === context &&
      entry.text.trim() !== "" &&
      Date.parse(entry.createdAt) < threadCreatedAtMs &&
      !own.has(entry.id) &&
      !(entry.role === "system" && SESSION_NOTICE.test(entry.text)),
  );
  return earlier.length === 0
    ? items
    : [...earlier.map((entry) => earlierRow(entry, environmentId, threadId)), ...items];
}
