import type { D4AgentTranscriptEntry } from "@d4research/contracts/d4Agent";
import { EnvironmentId, RunId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@d4research/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import {
  niaChatItems,
  niaConversationItems,
  niaTrackingNotices,
  prependNiaEarlierSessions,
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

it("shows only the finished last reply of an Overview heartbeat turn, unless it is the silent marker", () => {
  const at = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");
  const base = { sourceThreadId: threadId, item: { threadId, startedAt: at, updatedAt: at } };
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
  const overview = row("overview", "system", { type: "notification", source: { kind: "system" } });
  const command = row("command", "work", { type: "notification", source: { kind: "command" } });
  const conversation = [command, reply("normal", "work", "Overview")];
  expect(niaConversationItems(conversation, null)).toBe(conversation);
  const location = "**Where:** Sunnyvale Public Library, 665 W. Olive Ave, Sunnyvale";
  const event = reply("event", "work", location);
  expect(niaConversationItems([event], null)[0]?.item).toMatchObject({
    text: "**Where:** [Sunnyvale Public Library, 665 W. Olive Ave, Sunnyvale](https://maps.apple.com/?q=Sunnyvale%20Public%20Library%2C%20665%20W.%20Olive%20Ave%2C%20Sunnyvale)",
  });
  expect(event.item).toMatchObject({ text: location });
  const linked = [reply("linked", "work", "Where: [Library](https://maps.apple.com/?q=Library)")];
  expect(niaConversationItems(linked, null)).toBe(linked);
  expect(niaConversationItems([overview, ...conversation], null)).toEqual(conversation);
  const items = [
    overview,
    row("cut:tool", "cut", { type: "reasoning", text: "…", streaming: false }),
    reply("cut:reply", "cut", "**NOTHING_TO_REPORT**"),
    prompt("silent", "d4-agent:overview-heartbeat:1"),
    reply("silent:reply", "silent", "**NOTHING_TO_REPORT**"),
    prompt("alert", "d4-agent:overview-heartbeat:2"),
    reply("alert:narration", "alert", "Let me read the log."),
    row("alert:tool", "alert", { type: "reasoning", text: "…", streaming: false }),
    reply("alert:reply", "alert", "The backup failed. NOTHING_TO_REPORT is not the case."),
    prompt("streaming", "d4-agent:overview-heartbeat:3"),
    reply("streaming:reply", "streaming", "The", true),
    prompt("running", "d4-agent:overview-heartbeat:4"),
    reply("running:narration", "running", "Let me check the disks."),
    prompt("user", "message:user"),
    reply("user:reply", "user", "NOTHING_TO_REPORT"),
  ];
  expect(niaConversationItems(items, RunId.make("running")).map(({ item }) => item.id)).toEqual([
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
    ["user_message", "d4-agent:own"],
  ]);
  const own = { ...first[2]!, visibility: "local" as const };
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
    "d4-agent:own",
  ]);
  expect(result[2]).toBe(own);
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

it("lists the viewed context's tracking notices, newest first, in History", () => {
  const entry = (id: string, context = "Global", role = "system") =>
    ({
      id,
      role,
      context,
      text: id,
      createdAt: "2026-07-28T10:00:00.000Z",
      links: [],
    }) as unknown as D4AgentTranscriptEntry;
  const notices = niaTrackingNotices({
    brainContext: "Global",
    transcript: [
      entry("report:a"),
      entry("forgotten:research:run-1"),
      entry("inbox:health:release"),
      entry("report:private", "YB"),
      entry("d4-overview:existing"),
      entry("report:assistant", "Global", "assistant"),
    ],
  });
  expect(notices.map((notice) => notice.id)).toEqual(["inbox:health:release", "report:a"]);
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
      activeRunId,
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
      },
    );
  const idle = chat([], null);
  const shown = deriveThreadFeedPresentation(buildThreadFeed(idle), null, new Set());
  expect(shown.map((entry) => entry.id)).toEqual(["question", "answer", "nia-waiting:nia"]);

  const runId = RunId.make("run");
  const reply = { ...idle[1]!, item: { ...idle[1]!.item, runId } };
  expect(
    chat([reply], runId)
      .slice(-2)
      .map((row) => row.item.id),
  ).toEqual(["nia-waiting:nia", "answer"]);
});
