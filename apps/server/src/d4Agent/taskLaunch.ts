import type {
  D4AgentAction,
  D4AgentLaunchPreview,
  D4AgentTaskMode,
} from "@d4research/contracts/d4Agent";
import type { OrchestrationV2TurnItem } from "@d4research/contracts/orchestrationV2";
import type { RunId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { StoredAgentThread } from "./D4AgentStore.ts";
import * as DateTime from "effect/DateTime";

type Assessment = NonNullable<typeof StoredAgentThread.Type.assessment>;

type StartAction = Extract<D4AgentAction, { type: "start" }>;

export type TaskOutcome = "completed" | "blocked" | "failed" | "needs-input";

export function startTaskMode(action: StartAction): D4AgentTaskMode {
  return action.mode ?? "single";
}

/** A loop needs explicit criteria; without them it would have no honest place to stop. */
export function startActionProblem(action: StartAction): string | null {
  if (startTaskMode(action) === "loop" && action.completionCriteria === undefined)
    return "A loop task needs completionCriteria that say when the work is done.";
  if (startTaskMode(action) === "single" && action.maxIterations !== undefined)
    return "maxIterations applies only to loop tasks.";
  if (startTaskMode(action) === "single" && action.doneWhen === undefined)
    return "A single task needs doneWhen: the check that proves it is finished.";
  return null;
}

const OUTCOME_LINE =
  "Report evidence first. After all other tools finish, run each approved Command: check exactly as written in the target directory, separately in the foreground and only if permitted. Other checks require human review. End with exactly one line `Outcome: completed`, `Outcome: blocked`, `Outcome: failed` or `Outcome: needs-input`. Remember that a finished turn is not proof of success. Write completed only when verification passed.";

export interface StartTarget {
  readonly workspaceRoot: string;
  readonly workspace: "root" | "worktree";
}

/** The self-contained brief: the task thread never sees the chat that produced it. */
function briefSection(action: StartAction, target: StartTarget): string {
  const folder =
    target.workspace === "worktree"
      ? `a fresh worktree of ${target.workspaceRoot || "the project"} created for this task`
      : target.workspaceRoot || "the project root";
  const doneWhen =
    startTaskMode(action) === "single" ? `Done when: ${action.doneWhen ?? ""}\n` : "";
  return `Brief
Target directory: ${folder}. Work only inside it.
Constraints: ${action.constraints ?? "None beyond the request above."}
${doneWhen}This brief is all the context you get; you cannot see the conversation that produced it. If something essential is missing or ambiguous, stop with \`Outcome: needs-input\` and name what you need instead of guessing.`;
}

/** The exact prompt a start card delivers to its task thread. */
export function composeStartPrompt(action: StartAction, target: StartTarget): string {
  if (startTaskMode(action) === "single") {
    return `${action.text}

---
${briefSection(action, target)}

---
Single task. Do the work, then verify the result against the done-when check with concrete evidence such as commands run, tests and changed files. ${OUTCOME_LINE} Nia reads this result, and the thread settles automatically after a verified completion.`;
  }
  const budget =
    action.maxIterations === undefined
      ? ""
      : ` The user set a budget of ${action.maxIterations} iterations; if it runs out first, stop with \`Outcome: needs-input\` and list the criteria still unmet.`;
  return `${action.text}

---
${briefSection(action, target)}

---
Loop task. Work in iterations: choose the next step, do it, then check every completion criterion below with concrete evidence. Keep going until every criterion holds. Stop only to report when the work is complete, you are blocked, a step failed and cannot be recovered, or you need the user's input.${budget}

Completion criteria:
${action.completionCriteria ?? ""}

After each iteration, identify which criteria still lack evidence and revise the next step to address them. Do not repeat side effects. If progress requires new permission or the same failure persists without a new approach, stop and ask for input. This thread stays open after it reports.

${OUTCOME_LINE}`;
}

// Match summary lines only. Test names and descriptions of earlier failures are not verdicts.
const failedSummary =
  /^(?:tests?|checks?|verification|build)[: ]+\s*(?:failed|skipped|not run|did not (?:run|pass)|[1-9]\d* failed)\b|^[1-9]\d* (?:failed|failures?)\b/i;

export function parseTaskOutcome(result: string): TaskOutcome | null {
  let fence: string | undefined;
  let evidence = false;
  let failure = false;
  let verdicts = 0;
  let outcome: TaskOutcome | null = null;
  for (const raw of result.trimEnd().split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    outcome = null;
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line === marker) fence = undefined;
      continue;
    }
    if (fence) continue;
    const match =
      /^(?:Outcome:|\*\*Outcome:\*\*|\*\*Outcome\*\*:)[ \t]+(completed|blocked|failed|needs-input)\b(.*)$/i.exec(
        line,
      );
    if (!match) {
      evidence = true;
      failure ||= failedSummary.test(line);
      continue;
    }
    verdicts++;
    const value = match[1]?.toLowerCase();
    if (value === "completed" && verdicts === 1 && evidence && !failure && !match[2])
      outcome = "completed";
    if (value === "failed" || value === "blocked" || value === "needs-input") outcome = value;
  }
  return outcome;
}

// Codex records the shell invocation. Accept only a single literal argument, never
// expansions, a chain of commands outside the quotes or an inferred substring.
export function commandKey(input: string) {
  const trimmed = input.trim();
  const wrapped =
    /^\/(?:usr\/)?bin\/(?:bash|zsh|sh) -l?c (?:'([^'\r\n]+)'|"([^"\\$`\r\n]+)")$/.exec(trimmed);
  return wrapped?.[1] ?? wrapped?.[2] ?? trimmed;
}

// The worker cannot nominate the command that proves success after seeing its result.
// Read only recorded events. Never evaluate a command from a task brief or its reply.
export function assessTask(
  criteria: string | undefined,
  threadId: ThreadId,
  runId: RunId,
  items: readonly OrchestrationV2TurnItem[],
  outcome: TaskOutcome | null,
  completedAt: DateTime.Utc,
  scope: { readonly cwd: string | undefined; readonly nodes: ReadonlySet<string> },
): Assessment {
  const lines =
    criteria
      ?.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean) ?? [];
  const approved = new Set(
    lines
      .map((line) => /^Command: (.+)$/.exec(line)?.[1])
      .filter((line): line is string => !!line)
      .map(commandKey),
  );
  const commands = new Map<
    string,
    Extract<OrchestrationV2TurnItem, { type: "command_execution" }>
  >();
  let lastEdit = -1;
  let lastEditEnd = -Infinity;
  for (const item of items) {
    if (item.threadId !== threadId || item.runId !== runId) continue;
    // A shell command or an opaque tool can mutate files without a file_change event.
    if (
      item.type === "file_change" ||
      item.type === "dynamic_tool" ||
      (item.type === "command_execution" && !approved.has(commandKey(item.input)))
    ) {
      lastEdit = Math.max(lastEdit, item.ordinal);
      lastEditEnd =
        item.completedAt == null
          ? Infinity
          : Math.max(lastEditEnd, DateTime.toEpochMillis(item.completedAt));
    }
    if (item.type !== "command_execution" || item.nodeId == null || !scope.nodes.has(item.nodeId))
      continue;
    const key = commandKey(item.input);
    if ((commands.get(key)?.ordinal ?? -1) < item.ordinal) commands.set(key, item);
  }
  // An absent legacy brief or an oversized checklist must never pass vacuously.
  const used = new Set<string>();
  const checks = (lines.length > 0 && lines.length <= 16 ? lines : [""]).map((line) => {
    const command = /^Command: (.+)$/.exec(line)?.[1]?.trim();
    if (!command) return { status: "manual" as const };
    const key = commandKey(command);
    if (used.has(key)) return { status: "manual" as const };
    used.add(key);
    const item = commands.get(key);
    if (
      !item ||
      item.ordinal <= lastEdit ||
      (lastEdit >= 0 &&
        (item.startedAt == null || DateTime.toEpochMillis(item.startedAt) < lastEditEnd))
    )
      return { status: "missing" as const };
    const ordinal = item.ordinal;
    if (!scope.cwd || item.commandCwd !== scope.cwd || item.toolNonExecutionKind !== undefined)
      return { status: "manual" as const, ordinal };
    if (
      item.status === "failed" ||
      item.outputIndicatesFailure ||
      (item.output !== undefined &&
        item.output
          .slice(-32768)
          .split(/\r?\n/)
          .some((line) => failedSummary.test(line.trim()))) ||
      (item.exitCode !== undefined && item.exitCode !== 0)
    )
      return { status: "failed" as const, ordinal };
    // completionWake describes provider capability even for ordinary foreground calls.
    if (
      item.status !== "completed" ||
      item.monitor ||
      item.completedAt == null ||
      DateTime.toEpochMillis(item.completedAt) > DateTime.toEpochMillis(completedAt)
    )
      return { status: "missing" as const, ordinal };
    if (item.exitCode === undefined && item.providerSucceeded !== true)
      return { status: "manual" as const, ordinal };
    return { status: "passed" as const, ordinal };
  });
  return {
    runId,
    claim: outcome,
    checks,
    verified: outcome === "completed" && checks.every((check) => check.status === "passed"),
  };
}

// A proposal for the next conversation, never a queue of commands to replay.
export function taskReview(assessment: Assessment) {
  const steps = {
    manual: "human-review",
    missing: "collect-evidence",
    failed: "repair-and-recheck",
  } as const;
  const unresolved = assessment.checks.flatMap((check, index) =>
    check.status === "passed" ? [] : [{ criterion: index + 1, next: steps[check.status] }],
  );
  return { ...assessment, unresolved };
}

export function launchPreviewsMatch(a: D4AgentLaunchPreview, b: D4AgentLaunchPreview): boolean {
  return (
    a.projectId === b.projectId &&
    a.workspaceRoot === b.workspaceRoot &&
    a.workspace === b.workspace &&
    a.runtimeMode === b.runtimeMode &&
    a.mode === b.mode &&
    a.prompt === b.prompt &&
    a.modelSelection.instanceId === b.modelSelection.instanceId &&
    a.modelSelection.model === b.modelSelection.model &&
    JSON.stringify(a.modelSelection.options ?? []) ===
      JSON.stringify(b.modelSelection.options ?? [])
  );
}
