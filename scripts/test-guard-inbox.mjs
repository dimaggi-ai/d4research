import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import { openGuardReview } from "../apps/server/src/provider/ToolGuardReview.ts";

const dir = NodeFS.mkdtempSync("/tmp/guard-test-");
const inbox = await openGuardReview(dir);
const fixture = dir + "/fixture";
NodeFS.writeFileSync(
  fixture,
  `#!/bin/bash
cat >/dev/null
echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"fixture"}}'
`,
  { mode: 0o700 },
);
const shell = { tool_name: "Bash", tool_input: { command: "echo test" } };
const run = (endpoint, call = shell) =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      "bash",
      ["scripts/t3research-tool-guard-hook", "--escalate-as-deny", "--review-inbox"],
      {
        timeout: 4000,
        env: {
          HOME: dir,
          PATH: process.env.PATH,
          T3RESEARCH_TOOL_GUARD_MODE: "enforcement",
          T3RESEARCH_TOOL_GUARD_BIN: fixture,
          T3RESEARCH_TOOL_GUARD_DATA_DIR: dir,
          D4RESEARCH_CODEX_DESKTOP_REVIEW: "1",
          D4_GUARD_INBOX: endpoint,
        },
      },
      (err, out) => (err ? reject(err) : resolve(out)),
    );
    child.stdin.end(JSON.stringify({ session_id: "fixture", cwd: "/tmp", ...call }));
  });
try {
  let calls = 0;
  inbox.register(async ({ session, details }) => {
    NodeAssert.equal(session, "fixture");
    NodeAssert.equal(JSON.parse(details).request.command, "echo test");
    return ++calls === 1;
  });
  NodeAssert.equal(await run(inbox.endpoint), "");
  NodeAssert.equal(
    JSON.parse(await run(inbox.endpoint)).hookSpecificOutput.permissionDecision,
    "deny",
  );
  NodeAssert.equal(
    JSON.parse(await run("0:" + inbox.endpoint.split(":")[1])).hookSpecificOutput
      .permissionDecision,
    "deny",
  );
  NodeAssert.equal(calls, 2);
  inbox.register(async ({ details }) => {
    NodeAssert.deepEqual(JSON.parse(details).request, {
      tool: "mcp__mail__send_message",
      input: { to: "a" },
    });
    return true;
  });
  NodeAssert.equal(
    await run(inbox.endpoint, { tool_name: "mcp__mail__send_message", tool_input: { to: "a" } }),
    "",
  );
  NodeAssert.equal(
    JSON.parse(await run(inbox.endpoint, { tool_name: "Write", tool_input: { command: "x" } }))
      .hookSpecificOutput.permissionDecision,
    "deny",
  );
  await new Promise((resolve, reject) => {
    const socket = NodeNet.createConnection(inbox.endpoint.split(":")[1]);
    socket.on("error", reject);
    inbox.register(async (_, signal) => {
      signal.addEventListener("abort", resolve, { once: true });
      socket.destroy();
      return false;
    });
    socket.write(JSON.stringify({ session: "fixture", details: "cancel" }) + "\n");
  });
  console.log("PASS disconnect cancels review");
  console.log("PASS one-shot approval, denial, server identity");
} finally {
  inbox.close();
  NodeFS.rmSync(dir, { recursive: true, force: true });
}
