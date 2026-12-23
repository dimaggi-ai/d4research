#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-console -- A standalone script with one HTTP call.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { NIA_USER_INSTRUCTIONS } from "@d4research/provider-core/server/d4AgentPolicy";
import { userClock } from "../../apps/server/src/d4Agent/policy.ts";
import { cases, failures, now, tails, threads, timeZone } from "./cases.ts";

const { values: flags } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "muse-glimmer-1.5" },
    url: { type: "string", default: "http://127.0.0.1:19262/v1" },
    baseline: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
    concurrency: { type: "string", default: "8" },
  },
});

interface Message {
  readonly role: string;
  readonly content: string | null;
  readonly tool_calls?: ReadonlyArray<{
    readonly id: string;
    readonly function: { readonly name: string; readonly arguments: string };
  }>;
  readonly tool_call_id?: string;
}
interface Row {
  readonly id: string;
  readonly model: string;
  readonly sample: number;
  readonly reply: string;
  readonly failures: ReadonlyArray<string>;
  readonly error?: string;
}

const tool = (name: string, description: string, properties = {}) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties } },
});
const tools = [
  tool("t3_thread_list", "List threads."),
  tool("t3_thread_read", "Read one thread.", { threadId: { type: "string" } }),
];

function toolResult(name: string, args: string): unknown {
  if (name === "t3_thread_list") return { threads };
  const threadId = args.match(/"threadId"\s*:\s*"([^"]+)"/)?.[1] ?? "";
  const messages = tails[threadId];
  if (messages === undefined) return { error: "Thread not found." };
  return { ...threads.find((thread) => thread.threadId === threadId), messages };
}

const context = `Current time: ${userClock(now, {
  startMinute: 0,
  endMinute: 0,
  utcOffsetMinutes: 0,
  timeZone,
})}\nBound context: Global`;

async function answer(prompt: string): Promise<string> {
  const messages: Array<Message> = [
    { role: "system", content: NIA_USER_INSTRUCTIONS },
    { role: "user", content: `${context}\n\nUser message:\n${prompt}` },
  ];
  for (let step = 0; step < 8; step++) {
    const response = await fetch(`${flags.url}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(120_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: flags.model,
        max_tokens: 4_000,
        reasoning_effort: "low",
        tools,
        messages,
      }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    const body = (await response.json()) as { choices: ReadonlyArray<{ message: Message }> };
    const message = body.choices[0]!.message;
    if (!message.tool_calls?.length) return message.content ?? "";
    messages.push(message);
    for (const call of message.tool_calls)
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(toolResult(call.function.name, call.function.arguments)),
      });
  }
  throw new Error("No answer after 8 steps.");
}

if (!flags.out) throw new Error("Pass --out <dir>.");
const out = flags.out;
const samples = Number(flags.samples);
const selected = cases.filter(({ id }) => !flags.case || flags.case.split(",").includes(id));
const jobs = selected.flatMap((test) =>
  Array.from({ length: samples }, (_, index) => ({ test, sample: index + 1 })),
);
const rows: Array<Row> = [];
await Promise.all(
  Array.from({ length: Number(flags.concurrency) }, async () => {
    for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) {
      const base = { id: job.test.id, model: flags.model, sample: job.sample };
      rows.push(
        await answer(job.test.prompt).then(
          (reply) => ({ ...base, reply, failures: failures(job.test, reply) }),
          (error: unknown) => ({ ...base, reply: "", failures: [], error: String(error) }),
        ),
      );
    }
  }),
);

const passes = (all: ReadonlyArray<Row>, id: string) => {
  const scored = all.filter((row) => row.id === id && row.model === flags.model && !row.error);
  return { passed: scored.filter((row) => row.failures.length === 0).length, of: scored.length };
};
const baseline = flags.baseline
  ? (JSON.parse(NodeFS.readFileSync(flags.baseline, "utf8")) as ReadonlyArray<Row>)
  : [];
const summary = selected.map(({ id }) => ({
  id,
  ...passes(rows, id),
  ...(flags.baseline ? { baseline: passes(baseline, id) } : {}),
  failures: [...new Set(rows.filter((row) => row.id === id).flatMap((row) => row.failures))],
  errors: rows.filter((row) => row.id === id && row.error).length,
}));
NodeFS.mkdirSync(out, { recursive: true });
NodeFS.writeFileSync(NodePath.join(out, "results.json"), JSON.stringify(rows, null, 2));
NodeFS.writeFileSync(NodePath.join(out, "summary.json"), JSON.stringify(summary, null, 2));
for (const row of summary) console.log(JSON.stringify(row));
if (summary.some(({ passed, of }) => passed * 2 <= of)) process.exitCode = 1;
