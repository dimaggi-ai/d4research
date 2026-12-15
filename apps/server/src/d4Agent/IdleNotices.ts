import {
  isDelegatedAppThread,
  isListedThreadLineage,
  type D4AgentSettings,
  type D4AgentTranscriptEntry,
} from "@d4research/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { formatThreadLink } from "@d4research/shared/threadLinks";

import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { D4AgentStore } from "./D4AgentStore.ts";
import * as Overview from "./overview.ts";
import type { OverviewInbox } from "./OverviewInbox.ts";
import type { OverviewThreads } from "./OverviewThreads.ts";

// A thread whose last run ended an hour ago with nothing after it waits on the user.
const FORGOTTEN_IDLE_MS = 60 * 60_000;
// Bookkeeping right after a run ends (checkpoint, settle, title) still bumps the thread.
const FORGOTTEN_ACTIVITY_SLACK_MS = 5 * 60_000;
// The first check after deploy posts only recent idle threads and records the rest silently.
const FORGOTTEN_SEED_POST_MS = 3 * 3_600_000;
const FORGOTTEN_RETAIN_MS = 14 * 86_400_000;
const ANNOUNCED_RETAIN_MS = 30 * 86_400_000;
const TRANSCRIPT_LIMIT = 200;

// A notice goes into the chat as a system message under the entry's id, so clients that still
// merge the transcript skip it. Thread links name no environment: they open in the chat's own.
export function noticeMessage(entry: D4AgentTranscriptEntry): { title: string; text: string } {
  const links = entry.links.flatMap((link) => {
    if (link.threadId !== null)
      return [formatThreadLink({ environmentId: null, threadId: link.threadId }, link.label)];
    if (link.url === undefined || !/^https?:\/\//i.test(link.url)) return [];
    const label =
      link.label
        .replace(/[[\]\\\r\n]/g, " ")
        .replace(/\s+/g, " ")
        .trim() || link.url;
    const destination = /[()<>\s]/.test(link.url) ? `<${link.url.replace(/[<>]/g, "")}>` : link.url;
    return [`[${label}](${destination})`];
  });
  return {
    title: entry.text.split("\n")[0]?.trim() || entry.text,
    text: links.length > 0 ? `${entry.text}\n\n${links.join("\n")}` : entry.text,
  };
}

// One visible line per idle run, written without the model and outside the heartbeat.
interface ForgottenServices {
  readonly store: D4AgentStore["Service"];
  readonly threads: ThreadManagementService["Service"];
  readonly overviewThreads: Option.Option<OverviewThreads["Service"]>;
  /**
   * Thread id -> the idle run of a thread this check never reports (a subagent, an archived or
   * settled thread). Kept by the caller for the process, so such a thread is read once per run
   * instead of every minute.
   */
  readonly excluded: Map<string, string>;
}
export const reportForgottenThreads = Effect.fn("D4Agent.reportForgottenThreads")(
  function* (services: ForgottenServices, now: number) {
    const { store, threads, overviewThreads, excluded } = services;
    if (Option.isNone(overviewThreads)) return [];
    const idle = yield* overviewThreads.value.readIdle(FORGOTTEN_IDLE_MS);
    const state = yield* store.get;
    const own = new Set<string>([
      ...(state.chatThreadIds ?? []),
      ...(state.agentThreads ?? []).map((entry) => entry.threadId),
    ]);
    const seeding = state.forgottenReported === undefined;
    const previous = state.forgottenReported ?? {};
    // A marker whose run left the idle list (a newer run, or past seven days)
    // can never match again, so it is dropped here.
    const idleRun = new Map<string, string>(idle.map((run) => [run.threadId, run.runId]));
    const reported = Object.fromEntries(
      Object.entries(previous).filter(
        ([threadId, entry]) =>
          idleRun.get(threadId) === entry.runId && now - entry.at < FORGOTTEN_RETAIN_MS,
      ),
    );
    const createdAt = DateTime.formatIso(DateTime.makeUnsafe(now));
    const lines: Array<D4AgentTranscriptEntry> = [];
    for (const [threadId, runId] of excluded)
      if (idleRun.get(threadId) !== runId) excluded.delete(threadId);
    for (const run of idle) {
      if (
        own.has(run.threadId) ||
        reported[run.threadId]?.runId === run.runId ||
        excluded.get(run.threadId) === run.runId
      )
        continue;
      // One shell per new candidate keeps the minute check off the full snapshot.
      const thread = yield* threads.getThreadShell(run.threadId);
      if (
        thread === null ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.projectId === state.projectId ||
        // Subagents, side chats, workflow steps and delegated children report to their parent.
        !isListedThreadLineage(thread.lineage) ||
        isDelegatedAppThread(thread) ||
        thread.settledAt !== null
      ) {
        excluded.set(run.threadId, run.runId);
        continue;
      }
      if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > now)
        continue;
      const completedAt = Date.parse(run.completedAt);
      const quietSince = completedAt + FORGOTTEN_ACTIVITY_SLACK_MS;
      if (
        thread.latestRunId !== run.runId ||
        thread.activeRunId !== null ||
        thread.pendingRuntimeRequest !== null ||
        (thread.pendingBackgroundTasks?.length ?? 0) > 0
      )
        continue;
      reported[thread.id] = { runId: run.runId, at: now };
      // Activity after the run settles it for good: record it without a line.
      if (
        DateTime.toEpochMillis(thread.updatedAt) > quietSince ||
        (thread.latestUserMessageAt !== null &&
          DateTime.toEpochMillis(thread.latestUserMessageAt) > quietSince)
      )
        continue;
      if (seeding && now - completedAt >= FORGOTTEN_SEED_POST_MS) continue;
      const hours = Math.max(1, Math.floor((now - completedAt) / 3_600_000));
      lines.push({
        id: `forgotten:${thread.id}:${run.runId}`,
        role: "system",
        text: `Waiting on you: ${thread.title}. Finished ${hours} h ago, no activity since.`,
        context: "Global",
        createdAt,
        links: [{ label: thread.title, threadId: thread.id, projectId: thread.projectId }],
      });
    }
    const unchanged =
      Object.keys(previous).length === Object.keys(reported).length &&
      Object.entries(reported).every(([threadId, entry]) => previous[threadId] === entry);
    if (!seeding && lines.length === 0 && unchanged) return [];
    yield* store.update((value) => ({
      ...value,
      forgottenReported: reported,
      ...(lines.length === 0
        ? {}
        : { transcript: [...(value.transcript ?? []), ...lines].slice(-TRANSCRIPT_LIMIT) }),
    }));
    return lines;
  },
  Effect.catch(() =>
    Effect.logWarning("Nia forgotten-thread check will be retried").pipe(Effect.as([])),
  ),
);

export const inboxNoticeId = (source: string, key: string) => `inbox:${source}:${key}`;

// Announced inbox items are posted once as written, held only by quiet hours.
interface AnnounceServices {
  readonly store: D4AgentStore["Service"];
  readonly overviewInbox: Option.Option<OverviewInbox["Service"]>;
}
export const announceInbox = Effect.fn("D4Agent.announceInbox")(
  function* (services: AnnounceServices, config: D4AgentSettings, now: number) {
    const { store, overviewInbox } = services;
    if (Option.isNone(overviewInbox) || Overview.overviewQuiet(config, now)) return [];
    const inbox = yield* overviewInbox.value.read(config.overviewSources);
    const previous = (yield* store.get).announcedInboxKeys ?? {};
    const createdAt = DateTime.formatIso(DateTime.makeUnsafe(now));
    const present = new Set<string>();
    const lines: Array<D4AgentTranscriptEntry> = [];
    const revisions: Record<string, string> = {};
    for (const snapshot of inbox.snapshots)
      for (const item of snapshot.items) {
        if (item.announce !== true) continue;
        const id = inboxNoticeId(snapshot.source, item.key);
        present.add(id);
        if (Object.hasOwn(previous, id) || lines.some((line) => line.id === id)) continue;
        revisions[id] = Overview.overviewRevision(item);
        lines.push({
          id,
          role: "system",
          text: item.body === undefined ? item.title : `${item.title}\n\n${item.body}`,
          context: snapshot.context,
          createdAt,
          links: (item.links ?? []).map((link) => ({
            label: link.label,
            threadId: null,
            projectId: null,
            url: link.url,
          })),
        });
      }
    const kept = Object.entries(previous).filter(
      ([id, at]) => present.has(id) || now - Date.parse(at) < ANNOUNCED_RETAIN_MS,
    );
    if (lines.length === 0 && kept.length === Object.keys(previous).length) return [];
    yield* store.update((value) => ({
      ...value,
      announcedInboxKeys: {
        ...Object.fromEntries(kept),
        ...Object.fromEntries(lines.map((line) => [line.id, createdAt])),
      },
      announcedInboxRevisions: {
        ...Object.fromEntries(
          Object.entries(value.announcedInboxRevisions ?? {}).filter(([id]) =>
            kept.some(([keptId]) => keptId === id),
          ),
        ),
        ...revisions,
      },
      ...(lines.length === 0
        ? {}
        : { transcript: [...(value.transcript ?? []), ...lines].slice(-TRANSCRIPT_LIMIT) }),
    }));
    return lines;
  },
  Effect.catch(() =>
    Effect.logWarning("Nia inbox announcement will be retried").pipe(Effect.as([])),
  ),
);
