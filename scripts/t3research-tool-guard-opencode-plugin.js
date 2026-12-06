// d4research-tool-guard-managed: rendered into ~/.config/opencode/plugin/ by
// the Tool Guard lifecycle, with the managed policy and audit paths substituted
// for __POLICIES_ROOT__/__AUDIT_LOG__. OpenCode can only allow or throw from
// tool.execute.before, so every non-allow verdict throws.
import * as NodeChildProcess from "node:child_process";

// Same double gate as the hook wrappers: a plugin file on disk alone is not
// enforcement. Only sessions launched by an enabled d4research environment set
// T3RESEARCH_TOOL_GUARD_MODE; everywhere else this plugin stays out of the way.
const MODE = process.env.T3RESEARCH_TOOL_GUARD_MODE || "";
const TG = process.env.T3RESEARCH_TOOL_GUARD_BIN || process.env.TG_BIN || "tg";
const POLICIES_ROOT = __POLICIES_ROOT__;
const AUDIT = __AUDIT_LOG__;
// Shadow mode logs decisions without stopping calls; anything else enforces.
const SHADOW = MODE === "shadow";
const POLICIES = `${POLICIES_ROOT}/${SHADOW ? "local-coding-shadow" : "local-coding"}`;

function decide(cwd, toolName, args) {
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    cwd,
    tool_name: toolName,
    tool_input: args || {},
  });
  const argv = [
    "hook",
    "-policy-dir",
    POLICIES,
    "-mode",
    SHADOW ? "shadow" : "enforcement",
    "-dialect",
    "claude",
    // A review escalation has no approver on this path, so it must become a
    // block the agent can show the user; an unreviewed "ask" is never a pass.
    "-escalate-as",
    "deny",
    // tg allows calls when it loaded no policy; a missing policy directory
    // must not read as an approval.
    "-fail-closed",
  ];
  if (AUDIT) argv.push("-audit-log", AUDIT);

  let out;
  try {
    out = NodeChildProcess.execFileSync(TG, argv, { input: payload, encoding: "utf8" });
  } catch (err) {
    return {
      decision: "deny",
      reason:
        "Tool Guard could not evaluate this call: " +
        (err && err.message ? err.message : String(err)),
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch (_err) {
    return { decision: "deny", reason: "Tool Guard returned an unreadable decision." };
  }
  const hook = parsed && parsed.hookSpecificOutput;
  return {
    decision: (hook && hook.permissionDecision) || "allow",
    reason: (hook && hook.permissionDecisionReason) || "",
  };
}

export default async (options) => {
  if (!MODE) return {};
  const cwd = (options && (options.directory || options.worktree)) || process.cwd();
  return {
    "tool.execute.before": async (input, output) => {
      const verdict = decide(cwd, input.tool, output.args);
      // Only an explicit allow runs the tool; deny, ask, or any decision this
      // file does not recognize stops it.
      if (verdict.decision === "allow") return;
      if (verdict.decision === "ask") {
        throw new Error(
          `Tool Guard: ${input.tool} requires human review and was not run. ${verdict.reason} This plugin cannot prompt you; approve out of band.`,
        );
      }
      throw new Error(`Tool Guard: ${input.tool} blocked. ${verdict.reason}`);
    },
  };
};
