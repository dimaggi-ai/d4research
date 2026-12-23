import { expect, it } from "vite-plus/test";
import { actionHeading, actionTargetThread } from "./d4-agent-action.ts";

it("says what an action does in words, and shows the id only when no title is known", () => {
  expect(
    actionHeading({
      type: "switch-context",
      targetId: "thread-1",
      preview: "Switch to Dimaggi: Provider setup",
    }),
  ).toEqual({ title: "Switch to Dimaggi: Provider setup", detail: "" });
  const send = { type: "send", targetId: "thread-1", preview: "Draft" } as const;
  expect(actionHeading(send).title).toBe("Message to thread-1");
  expect(actionHeading(send, undefined, "Fix CI")).toEqual({
    title: "Message to “Fix CI”",
    detail: "Draft",
  });
  expect(actionHeading({ type: "pc", targetId: "pc:df -h", preview: "df -h" })).toEqual({
    title: "Host command",
    detail: "df -h",
  });
  const reminder = actionHeading({
    type: "remind",
    targetId: "remind:2026-10-27T15:00:00.000Z:Stand up: now",
    preview: "Stand up: now",
  });
  expect(reminder.title).toMatch(/^Reminder for .*27/);
  expect(reminder.detail).toBe("Stand up: now");
  expect(
    actionHeading({ type: "memory-propose", targetId: "memory-propose:Personal", preview: "Note" })
      .title,
  ).toBe("Save to Personal memory");
  expect(actionTargetThread({ type: "auto-archive", targetId: "thread-2" })).toBe("thread-2");
  expect(actionTargetThread({ type: "start", targetId: "project-1" })).toBeNull();
});
