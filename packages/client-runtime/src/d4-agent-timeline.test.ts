import {
  type D4AgentTranscriptEntry,
  EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  RunId,
  ThreadId,
} from "@d4research/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import {
  appendNiaSystemNotices,
  niaChatItems,
  prependNiaEarlierSessions,
  withoutHeartbeatTrace,
} from "./d4-agent-timeline.ts";
import { buildThreadFeed, deriveThreadFeedPresentation } from "./work-log/threadFeed.ts";

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("nia");
const notice = (
  id: string,
  minute: number,
  context: D4AgentTranscriptEntry["context"] = "Global",
): D4AgentTranscriptEntry => ({
  id,
  role: "system",
  context,
  text: "Completed: Research.\nResearch result",
  createdAt: `2026-07-28T10:${String(minute).padStart(2, "0")}:00.000Z`,
  links: [{ label: "Research", threadId: ThreadId.make("research"), projectId: null }],
});

it("retains only source-only notices in the viewed context and preserves thread links", () => {
  const items = appendNiaSystemNotices(
    [],
    [
      notice("report:global", 1),
      notice("action-created:global", 2),
      notice("archived:global", 3),
      notice("report:private", 4, "YB"),
      notice("d4-overview:existing", 5),
      notice("rotation:notice", 6),
      { ...notice("report:assistant", 7), role: "assistant" },
    ],
    environmentId,
    threadId,
    "Global",
  );
  expect(items.map(({ item }) => item.id)).toEqual([
    "report:global",
    "action-created:global",
    "archived:global",
  ]);
  const item = items[0]!.item;
  expect(item.type).toBe("notification");
  if (item.type !== "notification") throw new Error("Expected notification");
  expect(item.source).toEqual({ kind: "system" });
  expect(item.detail).toContain("Research result");
  expect(item.detail).toContain("t3-thread:");
  // Every render maps the feed again; an unchanged notice must stay the same row.
  expect(
    appendNiaSystemNotices([], [notice("report:global", 1)], environmentId, threadId, "Global")[0],
  ).toBe(items[0]);
});

it("hides legacy waiting cards and keeps announcement links", () => {
  const external = (url: string, label = "Notes") => ({
    label,
    threadId: null,
    projectId: null,
    url,
  });
  const items = appendNiaSystemNotices(
    [],
    [
      notice("forgotten:research:run-1", 1),
      {
        ...notice("inbox:health:release", 2),
        text: "Release\n\nShipped",
        links: [
          external("https://example.com/a"),
          external("https://example.com/b (2)", "Bad [label]"),
          external("javascript:alert(1)"),
        ],
      },
    ],
    environmentId,
    threadId,
    "Global",
  );
  expect(items.map(({ item }) => item.id)).toEqual(["inbox:health:release"]);
  const row = items[0]!;
  const legacy = {
    ...row,
    item: { ...row.item, id: "forgotten:research:run-1" as typeof row.item.id },
  };
  expect(withoutHeartbeatTrace([legacy, row, legacy])).toEqual([row]);
  const item = row.item;
  if (item.type !== "notification") throw new Error("Expected notification");
  expect(item.detail).toBe(
    "Release\n\nShipped\n\n[Notes](https://example.com/a)\n[Bad label](<https://example.com/b (2)>)",
  );
});

it("deduplicates projected and repeated notices without reordering committed items", () => {
  const seed = appendNiaSystemNotices(
    [],
    [notice("report:late", 5), notice("report:early", 1)],
    environmentId,
    threadId,
    "Global",
  );
  const committed = [seed[1]!, seed[0]!];
  const result = appendNiaSystemNotices(
    committed,
    [notice("report:late", 5), notice("report:middle", 3), notice("report:middle", 3)],
    environmentId,
    threadId,
    "Global",
  );
  expect(result.map(({ item }) => item.id)).toEqual([
    "report:middle",
    "report:late",
    "report:early",
  ]);
  expect(result[1]).toBe(committed[0]);
  expect(result[2]).toBe(committed[1]);
  expect(DateTime.formatIso(result[0]!.item.startedAt!)).toBe("2026-07-28T10:03:00.000Z");
  expect(
    appendNiaSystemNotices(result, [notice("report:middle", 3)], environmentId, threadId, "Global"),
  ).toBe(result);
  const empty: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [];
  expect(
    appendNiaSystemNotices(
      empty,
      [notice("report:private", 1, "YB")],
      environmentId,
      threadId,
      "Global",
    ),
  ).toBe(empty);
});

it("shows only the finished last reply of an Overview heartbeat turn, unless it is the silent marker", () => {
  const base = appendNiaSystemNotices(
    [],
    [notice("report:seed", 1)],
    environmentId,
    threadId,
    "Global",
  )[0]!;
  let position = 0;
  const row = (id: string, runId: string, item: object) =>
    ({
      ...base,
      position: position++,
      visibility: "local",
      item: { ...base.item, id, runId, ...item },
    }) as OrchestrationV2ProjectedTurnItem;
  const prompt = (runId: string, messageId: string) =>
    row(`prompt:${runId}`, runId, { type: "user_message", messageId, text: "Overview heartbeat." });
  const reply = (id: string, runId: string, text: string, streaming = false) =>
    row(id, runId, { type: "assistant_message", messageId: id, text, streaming });
  const items = [
    prompt("silent", "d4-agent:overview-heartbeat:1"),
    reply("silent:reply", "silent", "**NOTHING_TO_REPORT**"),
    prompt("alert", "d4-agent:overview-heartbeat:2"),
    reply("alert:narration", "alert", "Let me read the log."),
    row("alert:tool", "alert", { type: "reasoning", text: "…", streaming: false }),
    reply("alert:reply", "alert", "The backup failed. NOTHING_TO_REPORT is not the case."),
    prompt("streaming", "d4-agent:overview-heartbeat:3"),
    reply("streaming:reply", "streaming", "The", true),
    prompt("user", "message:user"),
    reply("user:reply", "user", "NOTHING_TO_REPORT"),
  ];
  expect(
    appendNiaSystemNotices(items, [], environmentId, threadId, "Global").map(({ item }) => item.id),
  ).toEqual(["alert:reply", "prompt:user", "user:reply"]);
  expect(withoutHeartbeatTrace(items).map(({ item }) => item.id)).toEqual([
    "alert:reply",
    "prompt:user",
    "user:reply",
  ]);
});

it("puts earlier sessions ahead of the thread's own items without repeating them", () => {
  const entry = (
    id: string,
    role: D4AgentTranscriptEntry["role"],
    minute: number,
    text: string,
    context: D4AgentTranscriptEntry["context"] = "Global",
  ): D4AgentTranscriptEntry => ({
    id,
    role,
    context,
    text,
    createdAt: `2026-07-28T10:${String(minute).padStart(2, "0")}:00.000Z`,
    links: [],
  });
  const transcript = [
    entry("d4-agent:old", "user", 1, "Any news today?"),
    entry("message:old", "assistant", 2, "Two items need attention."),
    entry("rotation:old", "system", 3, "Session size limit reached. New Global session."),
    entry("d4-overview:old", "system", 4, "Overview\nBackups failed"),
    entry("message:other", "assistant", 5, "Private", "YB"),
    entry("d4-agent:own", "user", 6, "Already in this thread"),
    entry("message:late", "assistant", 20, "Said in this thread"),
  ];
  const created = Date.parse("2026-07-28T10:10:00.000Z");
  const first = prependNiaEarlierSessions(
    [],
    transcript,
    environmentId,
    threadId,
    "Global",
    created,
  );
  expect(first.map(({ item }) => [item.type, item.id])).toEqual([
    ["user_message", "d4-agent:old"],
    ["assistant_message", "message:old"],
    ["notification", "d4-overview:old"],
    ["user_message", "d4-agent:own"],
  ]);
  const own = { ...first[3]!, visibility: "local" as const };
  const result = prependNiaEarlierSessions(
    [own],
    transcript,
    environmentId,
    threadId,
    "Global",
    created,
  );
  expect(result.map(({ item }) => item.id)).toEqual([
    "d4-agent:old",
    "message:old",
    "d4-overview:old",
    "d4-agent:own",
  ]);
  expect(result[3]).toBe(own);
  // A refetched transcript with the same content keeps the rows the feed caches key on.
  expect(result[0]).toBe(first[0]);
  const none: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [];
  expect(
    prependNiaEarlierSessions(
      none,
      transcript,
      environmentId,
      threadId,
      "Global",
      Date.parse("2026-07-28T10:00:00.000Z"),
    ),
  ).toBe(none);
});

it("keeps earlier replies visible and the waiting list out of a running turn", () => {
  const chat = (own: ReadonlyArray<OrchestrationV2ProjectedTurnItem>, activeRunId: RunId | null) =>
    niaChatItems(
      own,
      [
        { ...notice("question", 1), role: "user" },
        { ...notice("answer", 2), role: "assistant" },
        notice("report:done", 3),
      ],
      environmentId,
      threadId,
      "Global",
      Date.parse("2026-07-28T10:10:00.000Z"),
      {
        threads: [
          {
            threadId: ThreadId.make("disk"),
            title: "Disk",
            completedAt: "2026-07-28T10:04:00.000Z",
          },
        ],
        title: "Waiting on you",
        relativeTime: () => "1h ago",
        activeRunId,
      },
    );
  const idle = chat([], null);
  const shown = deriveThreadFeedPresentation(buildThreadFeed(idle), null, new Set());
  expect(shown.map((entry) => entry.id)).toEqual([
    "question",
    "answer",
    "report:done",
    "nia-waiting:nia",
  ]);

  const runId = RunId.make("run");
  const reply = { ...idle[1]!, item: { ...idle[1]!.item, runId } };
  expect(
    chat([reply], runId)
      .slice(-2)
      .map((row) => row.item.id),
  ).toEqual(["nia-waiting:nia", "answer"]);
});
