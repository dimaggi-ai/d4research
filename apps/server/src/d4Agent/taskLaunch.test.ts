import { ProjectId, RunId, ThreadId } from "@d4research/contracts/baseSchemas";
import { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { OrchestrationV2TurnItem } from "@d4research/contracts/orchestrationV2";
import type { D4AgentAction } from "@d4research/contracts/d4Agent";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import {
  assessTask,
  taskReview,
  composeStartPrompt,
  launchPreviewsMatch,
  parseTaskOutcome,
  startActionProblem,
  startTaskMode,
} from "./taskLaunch.ts";

const start = (
  overrides: Partial<Extract<D4AgentAction, { type: "start" }>> = {},
): Extract<D4AgentAction, { type: "start" }> => ({
  type: "start",
  projectId: ProjectId.make("project"),
  text: "Fix the flaky login test.",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
  doneWhen: "pnpm test login passes 20 runs in a row.",
  ...overrides,
});
const root = { workspaceRoot: "/repo", workspace: "root" } as const;

describe("start task modes", () => {
  it("treats a start card without a mode as a single task", () => {
    assert.equal(startTaskMode(start()), "single");
    assert.isNull(startActionProblem(start()));
  });

  it("asks a single task to verify and report its outcome before it settles", () => {
    const prompt = composeStartPrompt(start(), root);
    assert.isTrue(prompt.startsWith("Fix the flaky login test.\n\n---\nBrief\n"));
    assert.include(prompt, "Single task.");
    assert.include(prompt, "Outcome: completed");
    assert.include(prompt, "a finished turn is not proof of success");
    assert.include(prompt, "settles automatically after a verified completion");
  });

  it("gives the task thread a self-contained brief with target, constraints and done-when", () => {
    const prompt = composeStartPrompt(start({ constraints: "Do not touch CI config." }), root);
    assert.include(prompt, "Target directory: /repo. Work only inside it.");
    assert.include(prompt, "Constraints: Do not touch CI config.");
    assert.include(prompt, "Done when: pnpm test login passes 20 runs in a row.");
    assert.include(prompt, "you cannot see the conversation that produced it");
    assert.include(
      composeStartPrompt(start(), { workspaceRoot: "/repo", workspace: "worktree" }),
      "a fresh worktree of /repo created for this task",
    );
  });

  it("refuses a single task without a done-when check", () => {
    const { doneWhen: _doneWhen, ...withoutCheck } = start();
    assert.include(startActionProblem(withoutCheck) ?? "", "doneWhen");
  });

  it("refuses a loop without completion criteria", () => {
    assert.include(startActionProblem(start({ mode: "loop" })) ?? "", "completionCriteria");
    assert.include(startActionProblem(start({ maxIterations: 3 })) ?? "", "loop");
  });

  it("runs a loop until its criteria hold, with no iteration cap, and keeps it open", () => {
    const prompt = composeStartPrompt(
      start({ mode: "loop", completionCriteria: "All login tests pass 20 times." }),
      root,
    );
    assert.notInclude(prompt, "Done when:");
    assert.include(prompt, "Loop task.");
    assert.include(prompt, "Keep going until every criterion holds.");
    assert.notInclude(prompt, "budget");
    assert.notInclude(prompt, "at most");
    assert.include(prompt, "All login tests pass 20 times.");
    assert.include(prompt, "This thread stays open after it reports.");
    assert.include(prompt, "you need the user's input");
  });

  it("stops a loop at a budget only when the user chose one", () => {
    const prompt = composeStartPrompt(
      start({ mode: "loop", completionCriteria: "Done.", maxIterations: 40 }),
      root,
    );
    assert.include(prompt, "The user set a budget of 40 iterations");
    assert.include(prompt, "`Outcome: needs-input`");
  });
});

describe("parseTaskOutcome", () => {
  it("reads the worker's final outcome line", () => {
    assert.equal(parseTaskOutcome("Tests: 12 passed\nOutcome: completed"), "completed");
    assert.equal(parseTaskOutcome("0 tests failed\nOutcome: completed"), "completed");
    assert.equal(
      parseTaskOutcome(
        "Previously tests failed. Fixed and reran, 40 passed.\n**Outcome:** completed",
      ),
      "completed",
    );
    assert.isNull(parseTaskOutcome("Example:\n```\nOutcome: failed\n```"));
    assert.equal(parseTaskOutcome("**Outcome:** blocked — no credentials"), "blocked");
    assert.equal(
      parseTaskOutcome("Outcome: failed\nretrying\nOutcome: needs-input"),
      "needs-input",
    );
  });

  it("does not infer success when the worker gave no outcome", () => {
    assert.isNull(parseTaskOutcome("I fixed it."));
    assert.isNull(parseTaskOutcome("Outcome: completed\nTests failed"));
    assert.isNull(parseTaskOutcome("Tests failed.\nOutcome: completed"));
    assert.isNull(parseTaskOutcome("Outcome: completed with errors"));
    assert.isNull(parseTaskOutcome("Outcome: failed\nOutcome: completed"));
    assert.isNull(parseTaskOutcome("Example:\n~~~text\nOutcome: completed"));
    assert.isNull(parseTaskOutcome("Outcome: completed"));
    assert.isNull(parseTaskOutcome("The outcome was completed successfully."));
  });
});

describe("task evidence", () => {
  const threadId = ThreadId.make("task");
  const runId = RunId.make("latest");
  const proof = {
    threadId,
    runId,
    ordinal: 2,
    type: "command_execution",
    input: "vp test",
    commandCwd: "/repo",
    nodeId: "tool",
    startedAt: DateTime.makeUnsafe(0),
    completedAt: DateTime.makeUnsafe(1),
    exitCode: 0,
    status: "completed",
  };
  const assess = (items: readonly unknown[], criteria: string | undefined) =>
    assessTask(
      criteria,
      threadId,
      runId,
      items as readonly OrchestrationV2TurnItem[],
      "completed",
      DateTime.makeUnsafe(2),
      { cwd: "/repo", nodes: new Set(["tool"]) },
    );
  it("matches the latest foreground check only in this thread and run after the last edit", () => {
    assert.isTrue(
      assess([{ ...proof, output: "✓ retries after 1 failed attempt" }], "Command: vp test")
        .verified,
    );
    assert.isTrue(
      assess([{ ...proof, exitCode: undefined, providerSucceeded: true }], "Command: vp test")
        .verified,
    );
    assert.equal(
      assess([{ ...proof, exitCode: undefined }], "Command: vp test").checks[0]?.status,
      "manual",
    );
    for (const change of [{ input: "python edit.py" }, { type: "dynamic_tool" }])
      assert.isFalse(
        assess([proof, { ...proof, ordinal: 3, ...change }], "Command: vp test").verified,
      );
    for (const input of ["/usr/bin/bash -lc 'vp test'", '/bin/zsh -lc "vp test"']) {
      assert.isTrue(
        assess([{ ...proof, input, completionWake: "always" }], "Command: vp test").verified,
      );
    }
    for (const change of [
      { threadId: "sibling" },
      { commandCwd: "/other" },
      { nodeId: "old" },
      { toolNonExecutionKind: "user-rejected" },
      { runId: "earlier" },
      { status: "running" },
      { status: "failed" },
      { exitCode: undefined },
      { outputIndicatesFailure: true },
      { output: "Tests failed" },
      { monitor: true },
      { completedAt: null },
      { completedAt: DateTime.makeUnsafe(3), completionWake: "always" },
      { input: "/bin/bash -lc 'vp test' || true" },
      { input: "vp test || true" },
    ])
      assert.isFalse(assess([{ ...proof, ...change }], "Command: vp test").verified);
    assert.isFalse(
      assess([proof, { ...proof, type: "file_change", ordinal: 3 }], "Command: vp test").verified,
    );
    const edit = { ...proof, type: "file_change", ordinal: 1 };
    assert.isFalse(assess([edit, proof], "Command: vp test").verified);
    assert.isTrue(
      assess([edit, { ...proof, startedAt: DateTime.makeUnsafe(1) }], "Command: vp test").verified,
    );
    assert.isFalse(assess([proof], "Command: vp test\nCommand: vp test").verified);
    assert.isFalse(
      assess([{ ...proof, ordinal: 3, exitCode: 1 }, proof], "Command: vp test").verified,
    );
    for (const criteria of [undefined, "", "Command: vp test\n".repeat(17), "Review the result"]) {
      assert.isFalse(assess([proof], criteria).verified);
    }
  });
  it("proposes only unresolved checks without copying output or replaying commands", () => {
    const review = taskReview(
      assess(
        [proof, { ...proof, ordinal: 3, input: "build", exitCode: 1, output: "private" }],
        "Command: vp test\nCommand: build\nCommand: lint\nInspect the layout",
      ),
    );
    assert.deepEqual(review.unresolved, [
      { criterion: 2, next: "repair-and-recheck" },
      { criterion: 3, next: "collect-evidence" },
      { criterion: 4, next: "human-review" },
    ]);
    assert.isFalse(review.verified);
    assert.notInclude(JSON.stringify(review), "private");
    assert.notInclude(JSON.stringify(review), "vp test");
  });
});

describe("launchPreviewsMatch", () => {
  const preview = {
    projectId: ProjectId.make("project"),
    workspaceRoot: "/work/project",
    workspace: "root" as const,
    runtimeMode: "approval-required",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    mode: "single" as const,
    prompt: "Fix it.",
  };

  it("matches only when every approved launch detail is unchanged", () => {
    assert.isTrue(launchPreviewsMatch(preview, { ...preview }));
    assert.isFalse(launchPreviewsMatch(preview, { ...preview, workspaceRoot: "/elsewhere" }));
    assert.isFalse(launchPreviewsMatch(preview, { ...preview, runtimeMode: "auto" }));
    assert.isFalse(launchPreviewsMatch(preview, { ...preview, prompt: "Fix it twice." }));
    assert.isFalse(
      launchPreviewsMatch(preview, {
        ...preview,
        modelSelection: { ...preview.modelSelection, model: "other" },
      }),
    );
  });
});
