import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { DecisionError } from "../decision/DecisionService.ts";
import { nanoWatchPrompt } from "@d4research/shared/devPipeline";
import {
  NanoWatch,
  evaluateWatchRisk,
  watchRoutes,
  reserveCloud,
  finishCloud,
  watchBlocker,
  watchStatus,
  watchEvidence,
  hasPlanEvidence,
} from "./nanoWatch.ts";

const decodeWatch = Schema.decodeUnknownSync(NanoWatch);

it.effect("sends counts only and leaves acceptance to the validator", () =>
  Effect.gen(function* () {
    const state = {
      runId: "private",
      calls: 6,
      next: "validate" as const,
      visits: { recover: 1 },
      plan: ["private text"],
    };
    const result = yield* evaluateWatchRisk(state, {
      evaluate: (input) => {
        expect(input.state).toEqual({ items: 1, calls: 6, recoveries: 1 });
        return Effect.succeed({
          model: "stub",
          answers: { scrutiny: { type: "noul" as const, noul: 0.95 } },
        });
      },
    });
    expect(result).toContain("recheck");
    const unavailable = yield* evaluateWatchRisk(state, {
      evaluate: () => Effect.fail(new DecisionError({ reason: "disabled", message: "disabled" })),
    });
    expect(unavailable).toContain("unavailable");
    expect(state.next).toBe("validate");
  }),
);

it("keeps account IDs and per-role choices distinct", () => {
  const prompt = nanoWatchPrompt
    .replace("plan !agy:gemini-4-neon-high", "plan !codex-work:gpt-6.3-astra")
    .replace("tests !agy:gemini-4-neon-high", "tests !second:models/checker:latest")
    .replace("worker !piStrata:glimmer-local/muse-glimmer-1.5", "worker !local:mac/another");
  const routes = watchRoutes(prompt);
  expect(routes?.get("worker")).toBe("local:mac/another");
  expect(routes?.get("plan")).toBe("codex-work:gpt-6.3-astra");
  expect(routes?.get("review")).toBe("agy:gemini-4-neon-high");
  expect(routes?.get("tests")).toBe("second:models/checker:latest");
  expect(watchRoutes(prompt + "\nplan !another:model")).toBeNull();
  expect(watchRoutes(prompt.replace("plan !", "missing !"))).toBeNull();
  expect(
    watchRoutes(prompt.replace("plan !codex-work:gpt-6.3-astra", "plan !local:mac/another")),
  ).toBeNull();
});

const pass = (state: typeof NanoWatch.Type | undefined, step: string) => {
  const call = reserveCloud(state, "run", step, "id");
  if (!call) throw new Error(step);
  return finishCloud(
    call.state,
    step === "plan"
      ? "P1 | fix parser | Command: node --test parser.test.js\nWATCH_PASS"
      : "Evidence\nWATCH_PASS",
    false,
    1,
  );
};
it("rejects skipped visits, broken plans and missing evidence", () => {
  const initial = reserveCloud(undefined, "run", "plan", "token", 1)!.state;
  for (const body of ["OK", "P2 | x | y", "P1 | x | y\nWATCH_FIX", "P1 | x | y\nP1 | z | y"]) {
    const retry = finishCloud(initial, body + "\nWATCH_PASS", false, 1);
    expect(retry.next).toBe("plan");
    expect(retry.plan).toBeUndefined();
    expect(watchStatus(initial, retry)).toContain("Call plan next as visit 2");
    const last = { ...initial, visits: { plan: 3 } };
    expect(finishCloud(last, body + "\nWATCH_PASS", false, 1).next).toBe("blocked");
  }
  const state = pass(undefined, "plan");
  expect(reserveCloud(state, "run", "review", "id", 2)).toBeUndefined();
  expect(
    reserveCloud({ ...state, visits: { review: 3 } }, "run", "review", "id", 4),
  ).toBeUndefined();
  expect(hasPlanEvidence(state, "P1 DONE | command passed")).toBe(true);
  expect(hasPlanEvidence(state, "P2 DONE | command passed")).toBe(false);
  expect(hasPlanEvidence(state, "P1 DONE | ")).toBe(false);
});
it("invalidates the verification cursor after edits or failed commands", () => {
  const command = {
    runId: "r",
    threadId: "t",
    type: "command_execution",
    status: "completed",
    completedAt: DateTime.makeUnsafe(3),
    startedAt: DateTime.makeUnsafe(2),
    nodeId: "n",
    input: "node --test parser.test.js",
    commandCwd: "/repo",
    exitCode: 0,
    ordinal: 5,
  };
  const check = (...items: unknown[]) =>
    watchEvidence(
      items as Parameters<typeof watchEvidence>[0],
      "r",
      "t",
      pass(undefined, "plan"),
      "/repo",
      new Set(["n"]),
      4,
    );
  expect(check(command)).toBe(5);
  for (const change of [
    { input: "pwd" },
    { input: "node --test parser.test.js || true" },
    { commandCwd: "/other" },
    { nodeId: "other" },
    { startedAt: DateTime.makeUnsafe(0) },
    { exitCode: undefined },
    { output: "Tests failed" },
    { output: "No tests found" },
    { output: "ℹ tests 0\nℹ pass 0" },
  ])
    expect(check({ ...command, ...change })).toBe(-1);
  expect(check({ ...command, runId: "other" })).toBe(-1);
  expect(check(command, { ...command, ordinal: 6, type: "file_change" })).toBe(-1);
  expect(check(command, { ...command, ordinal: 6, exitCode: 1 })).toBe(-1);
  expect(check({ ...command, monitor: true })).toBe(-1);
});
it("requires plan, both reviews and validation in the current run", () => {
  expect(reserveCloud(undefined, "run", "validate", "id")).toBeUndefined();
  let state = pass(undefined, "plan");
  expect(reserveCloud(state, "run", "tests", "id")).toBeUndefined();
  for (const step of ["review", "tests", "validate"]) {
    expect(watchBlocker(state, "run")).toContain(step);
    state = pass(decodeWatch(state), step);
  }
  expect(watchBlocker(state, "run")).toBeNull();
  expect(watchBlocker(state, "another")).toBeTruthy();
  expect(reserveCloud(state, "run", "recover", "id")).toBeUndefined();
});
it("tells planners and recovery advisers that unfinished code is not a WATCH_FIX", () => {
  const plan = reserveCloud(undefined, "run", "plan", "id");
  expect(plan?.closing).toContain("your plan is ready to follow");
  const review = { runId: "run", next: "review" as const, calls: 1 };
  expect(reserveCloud(review, "run", "recover", "id")?.closing).toContain(
    "the worker can now apply your correction",
  );
  expect(reserveCloud(review, "run", "review", "id")?.closing).toContain(
    "WATCH_FIX means something must change",
  );
});

it("requires cloud recovery then fresh reviews after a rejection", () => {
  const state = pass(pass(undefined, "plan"), "review");
  const pending = reserveCloud(state, "run", "tests", "id")!.state;
  expect(reserveCloud(pending, "run", "tests", "id2")).toBeUndefined();
  const rejected = finishCloud(pending, "Missing test\nWATCH_FIX", false, 1);
  expect(reserveCloud(rejected, "run", "validate", "id")).toBeUndefined();
  expect(pass(rejected, "recover").next).toBe("review");
  expect(pass(state, "recover").next).toBe("review");
});
it("reads the verdict and rows as real models write them", () => {
  const state = reserveCloud(undefined, "run", "plan", "id")!;
  expect(state.closing).toContain("WATCH_PASS");
  const row = "P1 | fix parser | Command: node --test parser.test.js";
  for (const text of [
    "Findings\n\nWATCH_PASS\n" + row,
    "Findings\n" + row + "\n**WATCH_PASS**",
    "- **P1** | fix parser | Command: `node --test parser.test.js`\n\nWATCH_PASS",
  ]) {
    const done = finishCloud(state.state, text, false, 1);
    expect(done.next).toBe("review");
    expect(done.plan).toEqual([row]);
    expect(watchStatus(state.state, done)).toContain("Call review next as visit 1");
  }
  const review = reserveCloud(pass(undefined, "plan"), "run", "review", "id")!.state;
  for (const text of ["WATCH_PASS\nbut only if the test is fixed", "ok\nWATCH_PASS\nWATCH_FIX"])
    expect(finishCloud(review, text, false, 1).next).toBe("review");
  const fix = finishCloud(review, "Missing case\nWATCH_FIX", false, 1);
  expect(watchStatus(review, fix)).toContain("Call recover next");
  expect(watchStatus(review, { ...fix, next: "blocked" })).toContain("Outcome: blocked");
});
it("blocks incomplete replies, exhausted budgets and interrupted calls", () => {
  const state = reserveCloud(undefined, "run", "plan", "id")!.state;
  expect(watchBlocker(state, "run")).toBeTruthy();
  for (const text of ["WATCH_PASS", "OK", "plan\nWATCH_FIX"])
    expect(finishCloud(state, text, false, 1).next).toBe("plan");
  expect(finishCloud(state, "", false, 1).next).toBe("blocked");
  const row = "P1 | fix parser | Command: node --test parser.test.js";
  expect(finishCloud(state, row + "\nWATCH_FIX", false, 1).next).toBe("blocked");
  expect(finishCloud(state, "plan\nWATCH_PASS", true, 1).next).toBe("blocked");
  expect(
    reserveCloud({ runId: "run", calls: 12, next: "review" }, "run", "review", "id"),
  ).toBeUndefined();
});
