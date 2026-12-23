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
const TG_RAW = process.env.T3RESEARCH_TOOL_GUARD_BIN || "tg";
// Returns "" when there is no such program. A relative PATH entry is skipped, because it points into
// the project, where the agent can write.
function resolveOnPath(bin) {
  if (NodePath.isAbsolute(bin)) return bin;
  for (const dir of (process.env.PATH || "").split(NodePath.delimiter)) {
    if (!NodePath.isAbsolute(dir)) continue;
    for (const candidate of [NodePath.join(dir, bin), NodePath.join(dir, `${bin}.exe`)]) {
      try {
        NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
        if (NodeFS.statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return "";
}
const TG = resolveOnPath(TG_RAW);
const ROOT = __INTEGRATION_ROOT__;
// Shadow mode records decisions without stopping calls; anything else enforces.
const SHADOW = MODE === "shadow";
const POLICIES = NodePath.join(ROOT, "profiles", SHADOW ? "local-coding-shadow" : "local-coding");
const AUDIT = NodePath.join(ROOT, "audit", "decisions.jsonl");
const SELF = NodeURL.fileURLToPath(import.meta.url);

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
    TG,
    ...(() => {
      const extra = [NodePath.join(home, ".config", "typesafe", "env")];
      try {
        const real = NodeFS.realpathSync(TG);
        if (real && real !== TG) extra.push(real);
      } catch {}
      const decideBin = resolveOnPath("decide");
      if (decideBin) {
        extra.push(decideBin);
        try {
          const real = NodeFS.realpathSync(decideBin);
          if (real && real !== decideBin) extra.push(real);
        } catch {}
      }
      for (const dir of (process.env.PATH || "").split(NodePath.delimiter)) {
        if (!NodePath.isAbsolute(dir)) continue;
        // A tg or decide placed earlier on PATH would run on the next start.
        for (const bin of NodePath.isAbsolute(TG_RAW) ? ["decide"] : ["decide", TG_RAW]) {
          extra.push(NodePath.join(dir, bin), NodePath.join(dir, `${bin}.exe`));
        }
      }
      return extra;
    })(),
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

// Not exported: OpenCode calls every function a plugin module exports as a
// plugin, so the default export must be the only one.
function decide(cwd, toolName, args) {
  if (!TG) return { decision: "deny", reason: "Tool Guard Core was not found." };
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    cwd,
    tool_name: toolName,
    tool_input: args || {},
  });
  const argv = [
    "hook",
    // tg allows calls when it loaded no policy; a missing policy directory must
    // not read as an approval. Shadow mode only records, so it never fails closed.
    // First, because Core up to 0.8.1 stops at an unknown flag and then denies
    // only when it has already read a fail-closed flag.
    ...(SHADOW ? [] : ["-fail-closed"]),
    "-policy-dir",
    POLICIES,
    "-mode",
    SHADOW ? "shadow" : "enforcement",
    "-dialect",
    "claude",
    "-agent-id",
    "t3research-local",
    // A review escalation has no approver on this path, so it must become a
    // block the agent can show the user; an unreviewed "ask" is never a pass.
    "-escalate-as",
    "deny",
    "-audit-log",
    AUDIT,
  ];
  for (const protectedPath of protectedPaths(cwd)) argv.push("-protect-path", protectedPath);
  try {
    // tg opens the audit lock file without creating its directory.
    NodeFS.mkdirSync(NodePath.dirname(AUDIT), { recursive: true });
  } catch {
    // An unwritable audit directory is reported by tg itself.
  }

  let out;
  try {
    // The call blocks OpenCode's whole server, so a stalled tg must end; a timeout throws and denies.
    out = NodeChildProcess.execFileSync(TG, argv, {
      input: payload,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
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
      const verdict = decide(cwd, input.tool, output.args);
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
