import {
  D4_OVERVIEW_HEARTBEAT_MESSAGE_PREFIX,
  type D4AgentTranscriptEntry,
  type D4AgentState,
  isD4OverviewSilentReply,
  type D4BrainContext,
} from "@d4research/contracts/d4Agent";
import {
  type EnvironmentId,
  MessageId,
  type RunId,
  type ThreadId,
  TurnItemId,
} from "@d4research/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@d4research/contracts/orchestrationV2";
import { formatThreadLink } from "@d4research/shared/threadLinks";
import type { ThreadStructureVisibleTurnItem } from "./state/models.ts";
import * as DateTime from "effect/DateTime";

export function niaTrackingNotices(state: Pick<D4AgentState, "brainContext" | "transcript">) {
  return (state.transcript ?? [])
    .filter(
      (entry) =>
        entry.role === "system" &&
        entry.context === state.brainContext &&
        /^(?:action-created|report|archived|inbox):/.test(entry.id),
    )
    .reverse();
}

export function isNiaSystemRow(
  row: OrchestrationV2ProjectedTurnItem | ThreadStructureVisibleTurnItem,
): boolean {
  return row.item.type === "notification" && row.item.source.kind === "system";
}

function linkEventAddress(text: string): string {
  if (!/where:|location:/i.test(text) || text.includes("```") || text.includes("~~~")) return text;
  return text.replace(
    /^((?:[-*] )?(?:\*\*)?(?:Where|Location):(?:\*\*)?[ \t]+)([^\r\n]{1,500})$/gim,
    (line, prefix: string, address: string) => {
      if (!/\b\d+\s+\S/.test(address) || /[[\]<>*`\\]|:\/\//.test(address)) return line;
      const query = encodeURIComponent(address.trim())
        .replaceAll("(", "%28")
        .replaceAll(")", "%29");
      return `${prefix}[${address}](https://maps.apple.com/?q=${query})`;
    },
  );
}

const linkedRows = new WeakMap<
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProjectedTurnItem
>();
function withEventAddress(row: OrchestrationV2ProjectedTurnItem) {
  const item = row.item;
  if (item.type !== "assistant_message" || item.streaming) return row;
  const cached = linkedRows.get(row);
  if (cached) return cached;
  const text = linkEventAddress(item.text);
  const linked = text === item.text ? row : { ...row, item: { ...item, text } };
  linkedRows.set(row, linked);
  return linked;
}

// An Overview heartbeat turn shows only Nia's finished last reply, and nothing when that reply is
// the silent marker: its prompt, its work and its earlier narration never reach the chat. Which
// reply is the last one is known only once the turn is over.
export function niaConversationItems(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  activeRunId: RunId | null,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const visible = rows.some(isNiaSystemRow) ? rows.filter((row) => !isNiaSystemRow(row)) : rows;
  const items = visible.some((row) => withEventAddress(row) !== row)
    ? visible.map(withEventAddress)
    : visible;
  const lastReply = new Map<string, TurnItemId | null>();
  const prompted = new Set<string>();
  for (const { item } of items) {
    if (item.type !== "user_message" || item.runId === null) continue;
    prompted.add(item.runId);
    if (item.messageId.startsWith(D4_OVERVIEW_HEARTBEAT_MESSAGE_PREFIX))
      lastReply.set(item.runId, null);
  }
  // Loaded history can start inside a heartbeat turn, after its prompt.
  for (const { item } of items)
    if (
      item.type === "assistant_message" &&
      item.runId !== null &&
      !prompted.has(item.runId) &&
      !item.streaming &&
      isD4OverviewSilentReply(item.text)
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
        item.runId !== activeRunId &&
        lastReply.get(item.runId) === item.id &&
        !item.streaming &&
        !isD4OverviewSilentReply(item.text)),
  );
}

/** Whether a run works without a word in the chat, as Nia's own check-ins do until they reply. */
export function runIsSilent(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  shown: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  runId: RunId | null,
): boolean {
  const ofRun = ({ item }: OrchestrationV2ProjectedTurnItem) => item.runId === runId;
  return runId !== null && rows.some(ofRun) && !shown.some(ofRun);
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

// Nia's state is refetched on a timer. Reusing a row whose entry did not change keeps the feed
// caches, which key on row identity, from rebuilding the whole history on every refetch.
const transcriptRows = new Map<
  string,
  { signature: string; row: OrchestrationV2ProjectedTurnItem }
>();

function transcriptRow(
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
  const cached = transcriptRows.get(key);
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
        : {
            ...base,
            title: null,
            type: "assistant_message",
            messageId: MessageId.make(entry.id),
            text: linkEventAddress(text),
            streaming: false,
          },
  };
  if (transcriptRows.size >= 2_000) transcriptRows.clear();
  transcriptRows.set(key, { signature, row });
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
      entry.role !== "system",
  );
  return earlier.length === 0
    ? items
    : [...earlier.map((entry) => transcriptRow(entry, environmentId, threadId)), ...items];
}

/**
 * The Nia chat: the conversation of this and earlier sessions, then the threads that wait for the
 * user right now. That last row belongs only to the displayed feed; each poll replaces it under
 * one ID, and it leaves with the last waiting thread. Other tracking updates are in History.
 */
export function niaChatItems(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  transcript: ReadonlyArray<D4AgentTranscriptEntry>,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  context: D4BrainContext | undefined,
  earlierSessionsEnd: number | undefined,
  activeRunId: RunId | null,
  waiting?: {
    readonly threads: NonNullable<D4AgentState["waitingThreads"]>;
    readonly title: string;
    readonly relativeTime: (at: string) => string;
  },
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const conversation = niaConversationItems(items, activeRunId);
  const rows =
    context === undefined || earlierSessionsEnd === undefined
      ? conversation
      : prependNiaEarlierSessions(
          conversation,
          transcript,
          environmentId,
          threadId,
          context,
          earlierSessionsEnd,
        );
  if (!waiting?.threads.length) return rows;
  const lines = waiting.threads.map(({ threadId, title, completedAt }) => {
    const link = formatThreadLink({ environmentId, threadId }, title);
    return `- ${link} · ${waiting.relativeTime(completedAt)}`;
  });
  const latest = waiting.threads.reduce((a, b) =>
    Date.parse(a.completedAt) >= Date.parse(b.completedAt) ? a : b,
  );
  const row = transcriptRow(
    {
      id: `nia-waiting:${threadId}`,
      role: "assistant",
      context: "Global",
      text: `**${waiting.title}**\n\n${lines.join("\n")}`,
      createdAt: latest.completedAt,
      links: [],
    },
    environmentId,
    threadId,
  );
  // A running turn keeps the end of the chat for its own reply and activity.
  const turnStart =
    activeRunId === null ? -1 : rows.findIndex(({ item }) => item.runId === activeRunId);
  const at = turnStart === -1 ? rows.length : turnStart;
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}
