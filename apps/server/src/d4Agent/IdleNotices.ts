import {
  isDelegatedAppThread,
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@d4research/contracts/orchestrationV2";
import type { D4AgentSettings, D4AgentTranscriptEntry } from "@d4research/contracts/d4Agent";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { formatThreadLink } from "@d4research/shared/threadLinks";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { D4AgentStore } from "./D4AgentStore.ts";
import * as Overview from "./overview.ts";
import type { OverviewInbox } from "./OverviewInbox.ts";
import type { IdleRun, OverviewThreads } from "./OverviewThreads.ts";

// A thread whose last run ended an hour ago with nothing after it waits on the user.
const FORGOTTEN_IDLE_MS = 60 * 60_000;
// Bookkeeping right after a run ends (checkpoint, settle, title) still bumps the thread.
const FORGOTTEN_ACTIVITY_SLACK_MS = 5 * 60_000;
// Avoid surfacing an entire week's backlog on first use.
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

// A snoozed thread comes back when the snooze ends, so only what happens after that addresses it.
function addressed(thread: OrchestrationV2ThreadShell, run: IdleRun) {
  const since = Math.max(
    Date.parse(run.completedAt),
    thread.snoozedUntil == null ? 0 : DateTime.toEpochMillis(thread.snoozedUntil),
  );
  return (
    (thread.lastVisitedAt != null && DateTime.toEpochMillis(thread.lastVisitedAt) >= since) ||
    (thread.latestUserMessageAt != null &&
      DateTime.toEpochMillis(thread.latestUserMessageAt) > since) ||
    DateTime.toEpochMillis(thread.updatedAt) > since + FORGOTTEN_ACTIVITY_SLACK_MS
  );
}

/** The thread stopped after this run, and nothing in it or by the user has moved it on. */
export function atRest(thread: OrchestrationV2ThreadShell, run: IdleRun, now: number) {
  return (
    thread.latestRunId === run.runId &&
    thread.activeRunId === null &&
    thread.pendingRuntimeRequest === null &&
    !thread.pendingBackgroundTasks?.length &&
    thread.settledAt === null &&
    thread.settledOverride !== "settled" &&
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    (thread.snoozedUntil == null || DateTime.toEpochMillis(thread.snoozedUntil) <= now)
  );
}

function waiting(thread: OrchestrationV2ThreadShell, run: IdleRun, now: number) {
  return atRest(thread, run, now) && !addressed(thread, run);
}

// The minute scan discovers candidates. Check only those candidates against fresh shells on
// each visible client refresh so opening a thread on either device clears it on both.
export const waitingThreads = Effect.fn("D4Agent.waitingThreads")(function* (
  candidates: readonly IdleRun[],
  threads: ThreadManagementService["Service"],
  now: number,
) {
  const rows = [];
  for (const run of candidates) {
    const shell = yield* threads
      .getThreadShell(run.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell && waiting(shell, run, now))
      rows.push({ threadId: shell.id, title: shell.title, completedAt: run.completedAt });
  }
  return rows;
});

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
/** Returns undefined when the check failed, so the caller keeps the threads it already knows. */
export const scanWaitingThreads = Effect.fn("D4Agent.scanWaitingThreads")(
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
    // A marker whose run left the idle list (a newer run, past seven days, or an archived
    // thread) is dropped here.
    const idleRun = new Map<string, string>(idle.map((run) => [run.threadId, run.runId]));
    const reported = Object.fromEntries(
      Object.entries(previous).filter(
        ([threadId, entry]) =>
          idleRun.get(threadId) === entry.runId && now - entry.at < FORGOTTEN_RETAIN_MS,
      ),
    );
    const candidates = new Map<string, IdleRun>();
    for (const [threadId, runId] of excluded)
      if (idleRun.get(threadId) !== runId) excluded.delete(threadId);
    for (const run of idle) {
      if (
        own.has(run.threadId) ||
        candidates.has(run.threadId) ||
        excluded.get(run.threadId) === run.runId
      )
        continue;
      // Older servers recorded both the initial backlog and actual reminders. Only the
      // initial backlog needs suppressing now. New reminders never need a stored marker.
      const firstSeen = reported[run.threadId]?.at;
      if (
        firstSeen !== undefined &&
        firstSeen - Date.parse(run.completedAt) >= FORGOTTEN_SEED_POST_MS
      )
        continue;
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
      if (!waiting(thread, run, now)) {
        if (addressed(thread, run)) excluded.set(run.threadId, run.runId);
        continue;
      }
      if (seeding && now - Date.parse(run.completedAt) >= FORGOTTEN_SEED_POST_MS) {
        reported[thread.id] = { runId: run.runId, at: now };
        continue;
      }
      candidates.set(thread.id, run);
    }
    const unchanged =
      Object.keys(previous).length === Object.keys(reported).length &&
      Object.entries(reported).every(([threadId, entry]) => previous[threadId] === entry);
    if (seeding || !unchanged)
      yield* store.update((value) => ({ ...value, forgottenReported: reported }));
    return [...candidates.values()];
  },
  Effect.catch(() =>
    Effect.logWarning("Nia forgotten-thread check will be retried").pipe(Effect.as(undefined)),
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
