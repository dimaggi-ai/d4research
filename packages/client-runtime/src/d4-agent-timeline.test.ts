import {
  type D4AgentTranscriptEntry,
  EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  ThreadId,
} from "@d4research/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { appendNiaSystemNotices, prependNiaEarlierSessions } from "./d4-agent-timeline.ts";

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
