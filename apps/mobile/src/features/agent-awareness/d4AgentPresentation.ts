import type {
  D4AgentAction,
  D4AgentActionSummary,
  D4AgentState,
  D4AgentSystemCheck,
  D4BrainContext,
  OrchestrationV2ProjectedTurnItem,
  ProjectId,
  D4AgentSettings,
} from "@d4research/contracts";
import { D4AgentError } from "@d4research/contracts";
import * as Schema from "effect/Schema";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import {
  fileRoutePathSegments,
  resolveFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";

/** The ThreadFile route a file link in Nia's chat opens, or null when the link is not a file. */
export function niaFileLinkRoute(
  href: string,
  workspaceRoot: string | null | undefined,
): { readonly path: string[]; readonly line?: string } | null {
  const presentation = resolveMarkdownLinkPresentation(href);
  if (presentation.kind !== "file") return null;
  const path = resolveFileLinkPath(workspaceRoot, presentation.path);
  if (path === null) return null;
  return {
    path: fileRoutePathSegments(resolveWorkspaceRelativeFilePath(workspaceRoot, path) ?? path),
    ...(presentation.line ? { line: String(presentation.line) } : {}),
  };
}

export function systemCheckLabel(check: D4AgentSystemCheck): string {
  return {
    "user-units": "User services",
    "system-units": "System services",
    "os-updates": "OS updates",
    doctor: "Doctor",
    "root-disk": "Root disk",
    "data-disk": "Data disk",
    server: "Server health",
  }[check.id];
}
export function systemCheckStatus(check: D4AgentSystemCheck): string {
  if (check.status === "unavailable") return "Not available";
  if (check.status === "disabled") return "Off";
  if (check.status === "info") return check.title ?? "Information";
  const status = check.status === "attention" ? "Needs attention" : "Healthy";
  if ((check.id === "os-updates" || check.id === "doctor") && check.title)
    return `${status} · ${check.title}`;
  if (check.value === null) return status;
  if (check.id === "root-disk" || check.id === "data-disk")
    return `${status} · ${check.value}% used`;
  if (check.id === "user-units" || check.id === "system-units")
    return `${status} · ${check.value} failed services`;
  return status;
}
export function agentUnavailableMessage(reason: D4AgentState["unavailableReason"]): string {
  switch (reason) {
    case "disabled":
      return "Agent chat is off. Enable it in Settings → Nia and threads.";
    case "model-not-selected":
      return "Choose an agent model in Settings → Nia and threads.";
    case "provider-unavailable":
      return "The selected provider is unavailable. Check its connection in Settings.";
    case "model-unavailable":
      return "The selected model is unavailable. Choose an available model in Settings → Nia and threads.";
    case "model-mismatch":
      return "This thread's model differs from the Nia model. Select the configured Nia model in the composer, or change it in Settings → Nia and threads.";
    case "option-unavailable":
      return "The selected model options are unavailable. Update them in Settings → Nia and threads.";
    case "sandbox-unavailable":
      return "The selected provider cannot enforce the agent permissions. Choose a supported provider in Settings → Nia and threads.";
    case null:
      return "";
  }
}

export function projectBelongsToAgentContext(
  projectId: ProjectId,
  context: D4BrainContext,
  mappings: D4AgentSettings["projectContexts"],
): boolean {
  return context === "Global" || mappings[projectId] === context;
}

export function brainIndexStatus(index: D4AgentState["brainIndexes"][number]): string {
  if (index.status === "refused")
    return "Context operation refused; inspect the selected scope configuration.";
  const status = {
    ready: "Ready",
    "not-available": "Not available",
    "not-indexed": "Not indexed",
    disabled: "Off",
  }[index.status];
  return `${status} · ${index.files} files · Last rebuild: ${index.lastRebuild ?? "Not available"}`;
}

/** The untruncated text a pending card shows, where the summary preview is capped. */
export function actionFullText(action: D4AgentAction): string | null {
  if (action.type === "activate-routine")
    return `${action.readiness.summary}\n\n${action.readiness.checks.map((check) => `${check.passed ? "Passed" : "Failed"}: ${check.label} (${check.evidence})`).join("\n")}\n\nLimitations: ${action.readiness.limitations.join("; ") || "None reported"}`;
  if (action.type === "set-schedule-enabled")
    return `${action.enabled ? "Enable" : "Disable"} scheduled task ${action.taskId}`;
  if ("text" in action) return action.text;
  if (action.type === "pc") return action.command;
  if (action.type === "answer") return JSON.stringify(action.answers);
  return null;
}

// Context switches carry a readable server-filled preview; launches name their project; other
// actions show their raw target.
export function actionHeading(
  record: Pick<D4AgentActionSummary, "type" | "targetId" | "preview">,
  projectTitle?: string,
): { title: string; detail: string } {
  if (record.type === "switch-context") return { title: record.preview, detail: "" };
  if (launchTag(record.type) !== null)
    return { title: projectTitle ?? record.targetId, detail: record.preview };
  return { title: `${record.type} · ${record.targetId}`, detail: record.preview };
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

export function approveLabel(type: D4AgentActionSummary["type"]): string {
  return type === "activate-routine"
    ? "Activate routine"
    : type === "send"
      ? "Send"
      : type === "archive"
        ? "Archive"
        : type === "switch-context"
          ? "Switch"
          : launchTag(type) !== null
            ? "Create thread"
            : "Approve";
}

// Older transcripts carry session bookkeeping posts; they are not messages for the user.
const SESSION_NOTICE =
  /^(New session\.|Resumed \S+ session\.|Context changed to \S+\. New session\.|Session size limit reached\. New \S+ session\.)$/;
export function isSessionNotice(entry: { role: string; text: string }): boolean {
  return entry.role === "system" && SESSION_NOTICE.test(entry.text);
}

export function postTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

const isD4AgentError = Schema.is(D4AgentError);

export function agentOpenFailureMessage(failure: unknown): string {
  if (isD4AgentError(failure)) {
    switch (failure.reason) {
      case "disabled":
      case "model-not-selected":
      case "provider-unavailable":
      case "model-unavailable":
      case "option-unavailable":
      case "sandbox-unavailable":
        return agentUnavailableMessage(failure.reason);
    }
  }
  return "Could not open Nia. Try again.";
}

/** Task status events Nia records outside the conversation. They belong to History, not the chat. */
// The server posts these into Nia's thread on its own (Overview). The chat shows the
// conversation only; History lists them.
export function isNiaSystemRow(row: OrchestrationV2ProjectedTurnItem): boolean {
  return row.item.type === "notification" && row.item.source.kind === "system";
}

export function niaTrackingNotices<
  Entry extends { id: string; role: string; context: string },
>(state: {
  readonly brainContext: string;
  readonly transcript?: ReadonlyArray<Entry> | undefined;
}): ReadonlyArray<Entry> {
  return (state.transcript ?? [])
    .filter(
      (entry) =>
        entry.role === "system" &&
        entry.context === state.brainContext &&
        /^(?:action-created|report|archived):/.test(entry.id),
    )
    .reverse();
}
