import * as NodeFS from "node:fs";
const prompt = JSON.parse(NodeFS.readFileSync("docs/operations/nano-watch.json")).dev.upsertScenario
  .pipelinePrompt;
for (const [state, expected] of [
  ["Read-only inspection done. No plan yet.", "plan"],
  [
    "Plan returned P1 | parser.ts reject empty | run parser test, then WATCH_PASS. Fixed parser and foreground parser test passed exit 0. Diff: parser.ts now throws for empty text. No review yet.",
    "review",
  ],
  [
    "Plan passed. Local change made. Test failed on empty string, expected rejection got success. No recovery yet.",
    "recover",
  ],
]) {
  try {
    const response = await fetch("http://127.0.0.1:19262/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "muse-glimmer-1.5",
        temperature: 0,
        max_tokens: 2000,
        reasoning_effort: "low",
        tools: [
          {
            type: "function",
            function: {
              name: "research_delegate",
              description: "Request an advisory checkpoint.",
              parameters: {
                type: "object",
                required: ["target", "scenario", "pipelineKind", "step", "visit", "prompt"],
                properties: {
                  target: { type: "string" },
                  scenario: { type: "string" },
                  pipelineKind: { type: "string" },
                  step: { type: "string" },
                  visit: { type: "integer" },
                  prompt: { type: "string" },
                },
              },
            },
          },
        ],
        messages: [
          { role: "system", content: prompt },
          {
            role: "user",
            content:
              "Synthetic dry run. Task: reject empty parser input. " +
              state +
              " Issue the next research_delegate tool call. The harness captures it without executing anything.",
          },
        ],
      }),
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const choice = (await response.json()).choices[0];
    const calls = choice.message.tool_calls;
    if (calls?.length !== 1 || calls[0].function.name !== "research_delegate")
      throw new Error("missing or extra tool call, finish=" + choice.finish_reason);
    const a = JSON.parse(calls[0].function.arguments);
    const ok =
      a.step === expected &&
      a.visit === 1 &&
      a.target === "agy:gemini-4-neon-high" &&
      a.scenario === "nano-watch" &&
      a.pipelineKind === "dev" &&
      !!a.prompt &&
      (expected !== "review" || /^P1 DONE \| .+/m.test(a.prompt));
    console.log(
      expected,
      ok ? "passed" : "failed",
      a.step,
      a.visit,
      a.scenario,
      a.pipelineKind,
      a.target,
      expected === "review" ? /^P1 DONE \| .+/m.test(a.prompt) : "",
    );
    if (!ok) process.exitCode = 1;
  } catch (e) {
    console.log(expected, e.name, e.message.slice(0, 120));
    process.exitCode = 1;
  }
}
