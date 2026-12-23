// d4research-tool-guard-managed: rendered into the OpenCode global plugin
// directory by the Tool Guard lifecycle, with the managed integration root
// substituted for __INTEGRATION_ROOT__. OpenCode can only allow or throw from
// tool.execute.before, so every non-allow verdict throws.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Same double gate as the hook wrappers: a plugin file on disk alone is not
// enforcement. Only OpenCode servers launched by an enabled d4research
// environment set T3RESEARCH_TOOL_GUARD_MODE; everywhere else this plugin stays
// out of the way.
const MODE = process.env.T3RESEARCH_TOOL_GUARD_MODE || "";
// d4research always sets the binary, empty when it found no Core, so only PATH is a fallback.
const TG = process.env.T3RESEARCH_TOOL_GUARD_BIN || "tg";
const ROOT = __INTEGRATION_ROOT__;
// Shadow mode records decisions without stopping calls; anything else enforces.
const SHADOW = MODE === "shadow";
const POLICIES = NodePath.join(ROOT, "profiles", SHADOW ? "local-coding-shadow" : "local-coding");
const AUDIT = NodePath.join(ROOT, "audit", "decisions.jsonl");
const SELF = NodeURL.fileURLToPath(import.meta.url);
// The wrapper asks the decision model about an escalated call, so a harmless one still runs here.
// Its Windows version has no reviewer, so this file calls Core itself there.
const WRAPPER =
  // oxlint-disable-next-line t3code/no-global-process-runtime -- OpenCode loads this file on its own
  NodeOS.platform() === "win32"
    ? null
    : NodePath.join(ROOT, "scripts", "t3research-tool-guard-hook");
// Read once, so nothing that runs later in this process can turn the check off.
const ENV = { ...process.env };

// Protect what the guard runs from: its policy, the managed install, the tg
// binary, the OpenCode config directories and every project's .opencode
// directory and OpenCode config (a plugin, tool, or config written there runs
// outside this check on the next start), and the other wrappers' hook configs.
function protectedPaths(cwd) {
  const home = NodeOS.homedir();
  // Core matches ** across path components; a pattern needs the drive root on Windows.
  const anyProject = NodePath.join(NodePath.parse(NodePath.resolve(cwd)).root, "**");
  return [
    ROOT,
    SELF,
    NodePath.dirname(NodePath.dirname(SELF)),
    // The directory OpenCode scans for this process's global plugins, which is not the one
    // this file is in when the server has its own HOME or XDG_CONFIG_HOME.
    NodePath.join(process.env.XDG_CONFIG_HOME || NodePath.join(home, ".config"), "opencode"),
    NodePath.join(home, ".opencode"),
    ...[
      ".opencode",
      "opencode.json",
      "opencode.jsonc",
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".codex/config.toml",
      ".codex/hooks.json",
      ".grok/settings.json",
      ".grok/hooks",
      ".pi/extensions",
    ].map((relative) => NodePath.join(anyProject, relative)),
    ...(NodePath.isAbsolute(TG) ? [TG] : []),
    ...[
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".claude/hooks",
      ".codex/config.toml",
      ".codex/hooks.json",
      ".gemini/config/hooks.json",
      ".gemini/settings.json",
      ".grok/settings.json",
      ".grok/hooks",
      ".pi/agent/extensions",
    ].map((relative) => NodePath.join(home, relative)),
  ];
}

// A review escalation has no approver on this path, so either program must turn it into a block the
// agent can show the user; an unreviewed "ask" is never a pass.
function guardCommand(cwd) {
  if (WRAPPER) {
    return {
      file: WRAPPER,
      argv: ["--escalate-as-deny"],
      env: {
        ...ENV,
        T3RESEARCH_TOOL_GUARD_ESCALATE: "deny",
        T3RESEARCH_TOOL_GUARD_OPENCODE_PLUGIN: SELF,
      },
    };
  }
  const argv = [
    "hook",
    "-policy-dir",
    POLICIES,
    "-mode",
    SHADOW ? "shadow" : "enforcement",
    "-dialect",
    "claude",
    "-agent-id",
    "t3research-local",
    "-escalate-as",
    "deny",
    "-audit-log",
    AUDIT,
  ];
  for (const protectedPath of protectedPaths(cwd)) argv.push("-protect-path", protectedPath);
  // tg allows calls when it loaded no policy; a missing policy directory must
  // not read as an approval. Shadow mode only records, so it never fails closed.
  if (!SHADOW) argv.push("-fail-closed");
  try {
    // tg opens the audit lock file without creating its directory.
    NodeFS.mkdirSync(NodePath.dirname(AUDIT), { recursive: true });
  } catch {
    // An unwritable audit directory is reported by tg itself.
  }
  return { file: TG, argv, env: ENV };
}

// One OpenCode server runs many sessions, so the wait for a verdict must not block it.
function run({ file, argv, env }, cwd, input) {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      file,
      argv,
      { cwd, env, encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL", windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// Not exported: OpenCode calls every function a plugin module exports as a
// plugin, so the default export must be the only one.
async function decide(cwd, toolName, args) {
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    cwd,
    tool_name: toolName,
    tool_input: args || {},
  });
  let out;
  try {
    out = await run(guardCommand(cwd), cwd, payload);
  } catch (err) {
    return {
      decision: "deny",
      reason:
        "Tool Guard could not evaluate this call: " +
        (err && err.message ? err.message : String(err)),
    };
  }
  // The wrapper prints nothing for an allow; it answers every failure with a denial.
  if (WRAPPER && out.trim() === "") return { decision: "allow", reason: "" };
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    return { decision: "deny", reason: "Tool Guard returned an unreadable decision." };
  }
  const hook = parsed && parsed.hookSpecificOutput;
  const decision = hook && hook.permissionDecision;
  if (typeof decision !== "string" || decision === "") {
    return { decision: "deny", reason: "Tool Guard returned no decision." };
  }
  return { decision, reason: (hook && hook.permissionDecisionReason) || "" };
}

export default async (options) => {
  if (!MODE) return {};
  const cwd = (options && (options.directory || options.worktree)) || process.cwd();
  return {
    "tool.execute.before": async (input, output) => {
      const verdict = await decide(cwd, input.tool, output.args);
      // Only an explicit allow runs the tool; deny, ask, or any decision this
      // file does not recognize stops it. Shadow mode never stops a call.
      if (SHADOW || verdict.decision === "allow") return;
      if (verdict.decision === "ask") {
        throw new Error(
          `Tool Guard: ${input.tool} requires human review and was not run. ${verdict.reason} This plugin cannot prompt you; approve out of band.`,
        );
      }
      throw new Error(`Tool Guard: ${input.tool} blocked. ${verdict.reason}`);
    },
  };
};
