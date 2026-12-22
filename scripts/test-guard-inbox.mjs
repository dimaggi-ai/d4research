import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createConnection } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { openGuardReview } from "../apps/server/src/provider/ToolGuardReview.ts";

const dir = mkdtempSync("/tmp/guard-test-");
const inbox = await openGuardReview(dir);
const fixture = dir + "/fixture";
writeFileSync(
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
    const child = execFile(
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
    assert.equal(session, "fixture");
    assert.equal(JSON.parse(details).request.command, "echo test");
    return ++calls === 1;
  });
  assert.equal(await run(inbox.endpoint), "");
  assert.equal(JSON.parse(await run(inbox.endpoint)).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(
    JSON.parse(await run("0:" + inbox.endpoint.split(":")[1])).hookSpecificOutput
      .permissionDecision,
    "deny",
  );
  assert.equal(calls, 2);
  inbox.register(async ({ details }) => {
    assert.deepEqual(JSON.parse(details).request, {
      tool: "mcp__mail__send_message",
      input: { to: "a" },
    });
    return true;
  });
  assert.equal(
    await run(inbox.endpoint, { tool_name: "mcp__mail__send_message", tool_input: { to: "a" } }),
    "",
  );
  assert.equal(
    JSON.parse(await run(inbox.endpoint, { tool_name: "Write", tool_input: { command: "x" } }))
      .hookSpecificOutput.permissionDecision,
    "deny",
  );
  await new Promise((resolve, reject) => {
    const socket = createConnection(inbox.endpoint.split(":")[1]);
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
  rmSync(dir, { recursive: true, force: true });
}
