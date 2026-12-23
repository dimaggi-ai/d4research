import { ThreadId } from "@d4research/contracts/baseSchemas";
import type { D4AgentActionSummary } from "@d4research/contracts/d4Agent";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

/** The thread an action acts on, so its card can name and open it. */
export function actionTargetThread(
  record: Pick<D4AgentActionSummary, "type" | "targetId">,
): ThreadId | null {
  switch (record.type) {
    case "send":
    case "interrupt":
    case "resume":
    case "continue-on":
    case "answer":
    case "archive":
    case "auto-archive":
    case "settle":
    case "unsettle":
    case "snooze":
    case "unsnooze":
      return ThreadId.make(record.targetId);
    default:
      return null;
  }
}

/** The tag of an action that creates a thread, or null for every other action. */
export function launchTag(type: D4AgentActionSummary["type"]): string | null {
  return type === "prepare-routine"
    ? "Prepare routine"
    : type === "start"
      ? "New thread"
      : type === "research"
        ? "Research"
        : type === "pipeline"
          ? "Pipeline"
          : null;
}

const formatTime = (iso: string) =>
  Option.match(DateTime.make(iso), {
    onNone: () => iso,
    onSome: (at) =>
      DateTime.formatLocal(at, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
  });

// The server builds a reminder's target as `remind:<ISO time>:<text>`.
const REMINDER_TIME = /^remind:(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)):/;

/** What an action card says it does. Approvals rely on it, so an unknown title falls back to its id. */
export function actionHeading(
  record: Pick<D4AgentActionSummary, "type" | "targetId" | "preview">,
  projectTitle?: string,
  threadTitle?: string,
): { title: string; detail: string } {
  const { type, targetId, preview } = record;
  const thread = threadTitle ? `“${threadTitle}”` : targetId;
  const project = projectTitle ?? targetId;
  // Actions on a memory context have the target `<type>:<context>`.
  const context = targetId.slice(type.length + 1);
  switch (type) {
    case "switch-context":
      return { title: preview, detail: "" };
    case "start":
    case "research":
    case "pipeline":
    case "prepare-routine":
      return { title: project, detail: preview };
    case "send":
      return { title: `Message to ${thread}`, detail: preview };
    case "answer":
      return { title: `Answer to ${thread}`, detail: preview };
    case "continue-on":
      return { title: `Switch the model of ${thread}`, detail: preview };
    case "interrupt":
      return { title: `Stop ${thread}`, detail: preview };
    case "resume":
      return { title: `Resume ${thread}`, detail: preview };
    case "archive":
    case "auto-archive":
      return { title: `Archive ${thread}`, detail: preview };
    case "settle":
      return { title: `Settle ${thread}`, detail: preview };
    case "unsettle":
      return { title: `Unsettle ${thread}`, detail: preview };
    case "snooze":
      return {
        title: `Snooze ${thread}`,
        detail: preview.replace(
          /^Until (\S+)$/,
          (_, until: string) => `Until ${formatTime(until)}`,
        ),
      };
    case "unsnooze":
      return { title: `Unsnooze ${thread}`, detail: preview };
    case "pc":
      return { title: "Host command", detail: preview };
    case "remind": {
      const at = REMINDER_TIME.exec(targetId)?.[1];
      return { title: at ? `Reminder for ${formatTime(at)}` : "Reminder", detail: preview };
    }
    case "cancel-reminder":
      return { title: "Cancel reminder", detail: "" };
    case "memory-propose":
      return { title: `Save to ${context} memory`, detail: preview };
    case "cto-ask":
      return { title: `Question for the ${context} CTO`, detail: preview };
    case "activate-routine":
      return { title: "Activate routine", detail: preview };
    case "schedule":
      return { title: `Schedule a task in ${project}`, detail: preview };
    case "unschedule":
      return { title: "Delete scheduled task", detail: preview };
    case "set-schedule-enabled":
      return { title: "Change scheduled task", detail: preview };
  }
}
