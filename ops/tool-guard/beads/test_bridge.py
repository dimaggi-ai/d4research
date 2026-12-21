import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

CLI = Path(__file__).resolve().with_name("tg-beads")
REPO = CLI.parents[3]
BD = Path.home() / ".local/bin/bd"
CANARY = "sensitive-payload-DO-NOT-COPY"
DENIED = {
    "hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": CANARY,
    }
}


class BridgeTest(unittest.TestCase):
    def test_wrapped_denials(self):
        wrapper = REPO / "scripts/t3research-tool-guard-hook"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            env = dict(
                HOME=tmp,
                PATH=os.defpath,
                T3RESEARCH_TOOL_GUARD_MODE="enforcement",
                T3RESEARCH_TOOL_GUARD_BIN=str(Path.home() / ".local/bin/tg"),
                T3RESEARCH_TOOL_GUARD_DATA_DIR=tmp,
            )
            policy = REPO / "ops/tool-guard/profiles/local-coding/policy.yaml"
            for grok in (False, True):
                for command, expected in [
                    ("gh pr create --draft", "review"),
                    (None, "denied"),
                ]:
                    tool, args = (
                        ("Bash", {"command": command})
                        if command
                        else ("Write", {"file_path": str(policy), "content": CANARY})
                    )
                    payload = {"tool_name": tool, "tool_input": args}
                    flags = ["--escalate-as-deny"]
                    if grok:
                        payload = {"toolName": tool, "toolInput": args}
                        env.update(
                            GROK_HOOK_EVENT="PreToolUse",
                            T3RESEARCH_TOOL_GUARD_ESCALATE="deny",
                        )
                        flags = []
                    proc = subprocess.run(
                        [wrapper, *flags],
                        env=env,
                        cwd=tmp,
                        input=json.dumps(payload),
                        text=True,
                        capture_output=True,
                        check=True,
                        timeout=6,
                    )
                    audit = (path / "decisions.jsonl").read_text().splitlines()[-1]
                    self.assertEqual(self.bridge(audit, "inspect")["outcome"], expected)
                    self.assertEqual(
                        self.bridge(proc.stdout, "inspect")["outcome"], expected
                    )

    def bridge(self, data, *args, ok=True, **kw):
        raw = data if isinstance(data, str) else json.dumps(data)
        proc = subprocess.run(
            [CLI, *args], input=raw, capture_output=True, text=True, timeout=20, **kw
        )
        self.assertNotIn(CANARY, proc.stdout + proc.stderr)
        self.assertEqual(proc.returncode, 0 if ok else 2, proc.stderr)
        if ok:
            return json.loads(proc.stdout)

    def test_hook_dialects(self):
        for decision, expected in [
            ("allow", "allowed"),
            ("deny", "denied"),
            ("ask", "review"),
            ("force_ask", "review"),
        ]:
            self.assertEqual(
                self.bridge({"decision": decision, "reason": CANARY}, "inspect")[
                    "outcome"
                ],
                expected,
            )
        self.assertEqual(
            self.bridge(DENIED, "inspect"), {"outcome": "denied", "updated": False}
        )
        self.assertEqual(
            self.bridge({**DENIED, "decision": "deny"}, "inspect")["outcome"], "denied"
        )
        self.assertEqual(
            self.bridge(
                {"decision": "deny", "reason": "Tool Guard review required; " + CANARY},
                "inspect",
            )["outcome"],
            "review",
        )

    def test_audit(self):
        for action, expected in [
            ("allowed", "allowed"),
            ("allowed_shadow", "shadow"),
            ("escalated", "review"),
            ("flagged", "flagged"),
            ("denied", "denied"),
        ]:
            record = {
                "action_taken": action,
                "decision": "denied",
                "decision_reason": CANARY,
                "trace_id": "trc-12",
            }
            self.assertEqual(self.bridge(record, "inspect")["outcome"], expected)
        rows = (
            json.dumps(record)
            + "\n"
            + json.dumps(
                {
                    "trace_id": "trc-13",
                    "action_taken": "allowed_shadow",
                    "decision": "denied",
                }
            )
        )
        self.assertEqual(
            self.bridge(rows, "inspect", "--trace-id", "trc-13")["outcome"], "shadow"
        )
        self.bridge(rows, "inspect", ok=False)
        self.bridge(rows, "inspect", "--trace-id", "trc-0", ok=False)
        self.bridge(rows + "\n" + rows, "inspect", "--trace-id", "trc-13", ok=False)

    def test_invalid(self):
        for data in [
            "",
            CANARY,
            "a" * (4 * 1024 * 1024 + 1),
            {},
            [],
            {"decision": "denied"},
            {"decision": "deny", "trace_id": "123"},
            {"action_taken": "denied", "mode": "shadow", "decision": "denied"},
            {"decision": "allow", **DENIED},
            {
                "hookSpecificOutput": {
                    "hookEventName": "PostToolUse",
                    "permissionDecision": "deny",
                }
            },
            '{"decision":"allow","decision":"deny"}',
        ]:
            self.bridge(data, "inspect", ok=False)

    def test_real_tool_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            policy = Path(tmp) / "policy.yaml"
            for effect, mode, expected in [
                ("deny", "enforcement", "denied"),
                ("deny", "shadow", "shadow"),
                ("escalate", "enforcement", "review"),
            ]:
                policy.write_text(f"""policy_id: fixture
name: Fixture
version: 1
status: approved
mode: {mode}
scope:
  tool_names: [bash]
rules:
  - rule_id: fixture-rule
    rule_type: regex
    conditions:
      field: parameters.command
      operator: regex
      value: 'test-marker'
    effect: {effect}
    citation:
      excerpt: "{CANARY}"
""")
                audit = Path(tmp) / f"{effect}-{mode}.jsonl"
                result = subprocess.run(
                    [
                        str(Path.home() / ".local/bin/tg"),
                        "hook",
                        "-policy",
                        str(policy),
                        "-mode",
                        mode,
                        "-escalate-as",
                        "deny",
                        "-audit-log",
                        str(audit),
                    ],
                    input=json.dumps(
                        {
                            "tool_name": "Bash",
                            "tool_input": {"command": "echo test-marker"},
                        }
                    ),
                    cwd=tmp,
                    timeout=6,
                    capture_output=True,
                    text=True,
                    check=True,
                )
                self.assertEqual(
                    self.bridge(result.stdout, "inspect")["outcome"],
                    "allowed" if mode == "shadow" else expected,
                )
                self.assertEqual(
                    self.bridge(audit.read_text(), "inspect")["outcome"], expected
                )

    def test_login_without_beads(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = self.bridge(
                "", "flush", env={"HOME": tmp, "PATH": os.defpath}, cwd=tmp
            )
            self.assertEqual(result, {"results": []})
            self.assertFalse((Path(tmp) / ".local").exists())

    def test_beads(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            env = dict(
                HOME=tmp,
                PATH=os.defpath,
                BEADS_ACTOR="fixture",
                USER="fixture",
                CI="true",
                BD_DISABLE_METRICS="1",
                BD_DISABLE_EVENT_FLUSH="1",
                NO_COLOR="1",
                T3CODE_THREAD_ID="thread-1",
                T3RESEARCH_TOOL_GUARD_MODE="enforcement",
                T3RESEARCH_TOOL_GUARD_BIN=str(Path.home() / ".local/bin/tg"),
                T3RESEARCH_TOOL_GUARD_DATA_DIR=tmp,
            )
            link = path / ".local/bin/bd"
            link.parent.mkdir(parents=True)
            link.symlink_to(BD)
            (link.parent / "tg").symlink_to(Path.home() / ".local/bin/tg")

            def call(*args, code=0):
                proc = subprocess.run(
                    args,
                    env=env,
                    cwd=tmp,
                    input="",
                    capture_output=True,
                    text=True,
                    timeout=20,
                )
                self.assertNotIn(CANARY, proc.stdout + proc.stderr)
                self.assertEqual(proc.returncode, code, proc.stderr + proc.stdout[:160])
                return proc.stdout.strip()

            def bd(*args):
                return call(BD, "--sandbox", *args)

            def run(*args, code=0):
                raw = call(CLI, *args, code=code)
                return json.loads(raw) if raw else {}

            bd(
                "init",
                "--skip-agents",
                "--skip-hooks",
                "--non-interactive",
                "--prefix",
                "demo",
            )

            def new():
                issue = bd("create", "Fixture", "--description", "test", "--silent")
                bd("update", issue, "--claim", "--notes", "preserved")
                return issue

            def show(name):
                return json.loads(bd("show", name, "--json"))[0]

            issue, other = new(), new()
            audit = path / "decisions.jsonl"

            def bind(name=issue, owner="fixture", code=0):
                return run(
                    "bind",
                    name,
                    "--db",
                    path / ".beads/embeddeddolt",
                    "--assignee",
                    owner,
                    "--audit",
                    audit,
                    code=code,
                )

            def fire(review=False):
                policy = REPO / "ops/tool-guard/profiles/local-coding/policy.yaml"
                event = (
                    {
                        "tool_name": "Bash",
                        "tool_input": {"command": "gh pr create --draft"},
                    }
                    if review
                    else {
                        "tool_name": "Write",
                        "tool_input": {"file_path": str(policy), "content": CANARY},
                    }
                )
                result = subprocess.run(
                    [
                        REPO / "scripts/t3research-tool-guard-hook",
                        "--escalate-as-deny",
                    ],
                    input=json.dumps(event),
                    text=True,
                    capture_output=True,
                    cwd=tmp,
                    env=env,
                    timeout=6,
                    check=True,
                )
                self.assertEqual(
                    self.bridge(result.stdout, "inspect")["outcome"],
                    "review" if review else "denied",
                )
                return json.loads(audit.read_text().splitlines()[-1])["trace_id"]

            def block(trace, name=issue, code=0):
                return run("block", name, "--trace-id", trace, code=code)

            unbound = fire()
            bind(owner="wrong", code=2)
            bind(name=issue[:-1], code=2)
            bind()
            block(unbound, code=2)
            block(fire(True), code=2)
            denied = fire()
            block(denied, other, code=2)
            env["T3CODE_THREAD_ID"] = "thread-2"
            bind(other)
            block(denied, other, code=2)
            env["T3CODE_THREAD_ID"] = "thread-1"
            self.assertEqual(run("status")["recent_denials"], [denied])
            self.assertEqual(run("flush")["results"], [])
            self.assertEqual(show(issue)["status"], "in_progress")
            original = audit.read_bytes()
            audit.write_bytes(original.replace(b'"org_id":"', b'"org_id":"bad'))
            block(denied, code=2)
            audit.write_bytes(original)
            link.unlink()
            self.assertEqual(block(denied, code=75)["state"], "pending")
            marker = path / ".local/state/tg-beads/pending"
            self.assertTrue(marker.is_file())
            self.assertEqual(run("flush")["results"], ["pending"])
            link.write_text("#!/usr/bin/python3 -I\nimport time\ntime.sleep(30)\n")
            link.chmod(0o700)
            self.assertEqual(run("flush")["results"], ["pending"])
            link.unlink()
            self.assertEqual(show(issue)["status"], "in_progress")
            link.symlink_to(BD)
            if os.getenv("TG_BEADS_TEST_SYSTEMD") == "1":
                result = subprocess.run(
                    [
                        "systemd-run",
                        "--user",
                        "--quiet",
                        "--wait",
                        "--pipe",
                        "--collect",
                        "--property=NoNewPrivileges=yes",
                        "--property=RestrictAddressFamilies=AF_UNIX",
                        "--property=UMask=0077",
                        "--property=RuntimeMaxSec=30s",
                        "--setenv=HOME=" + tmp,
                        str(CLI),
                        "flush",
                    ],
                    capture_output=True,
                    text=True,
                    timeout=35,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["results"], ["applied"])
            else:
                self.assertEqual(run("flush")["results"], ["applied"])
            self.assertFalse(marker.exists())
            self.assertEqual(run("flush")["results"], [])
            state = show(issue)
            self.assertEqual(state["status"], "blocked")
            self.assertIn("preserved", state["notes"])
            self.assertIn(denied, state["notes"])
            self.assertNotIn(CANARY, json.dumps(state))
            self.assertEqual(state["notes"].count("Tool Guard"), 1)
            bd("update", issue, "--status=in_progress")
            self.assertFalse(block(denied)["updated"])
            self.assertEqual(show(issue)["status"], "in_progress")
            self.assertEqual(show(issue)["notes"], state["notes"])
            self.assertEqual(show(other)["status"], "in_progress")
            bind()
            later = fire()
            link.unlink()
            block(later, code=75)
            bd("update", issue, "--if-assignee=fixture", "--assignee=changed")
            link.symlink_to(BD)
            self.assertEqual(run("flush")["results"], ["conflict"])
            self.assertEqual(show(issue)["notes"], state["notes"])
            run("unbind")
            self.assertFalse(run("status")["linked"])
            block(later, code=2)
            env["T3CODE_THREAD_ID"] = "thread-2"
            delayed = fire()
            link.unlink()
            link.write_text(f"""#!/usr/bin/python3 -I
import os, subprocess, sys
if 'update' in sys.argv:
    subprocess.run([{str(BD)!r},*sys.argv[1:]],check=True)
    sys.exit(1)
os.execv({str(BD)!r},sys.argv)
""")
            link.chmod(0o700)
            self.assertTrue(block(delayed, other)["updated"])
            self.assertEqual(show(other)["notes"].count("Tool Guard"), 1)
            self.assertFalse(block(delayed, other)["updated"])
            bd("update", other, "--status=in_progress")
            link.unlink()
            link.symlink_to(BD)
            bind(other)
            abandoned = fire()
            link.unlink()
            block(abandoned, other, code=75)
            self.assertTrue(marker.exists())
            run("unbind")
            self.assertFalse(marker.exists())
            link.symlink_to(BD)
            self.assertEqual(run("flush")["results"], [])
            self.assertEqual(show(other)["status"], "in_progress")

            # Change ownership after the pre-check and before the real guarded update.
            bind(other)
            race = fire()
            previous = show(other)["notes"]
            link.unlink()
            link.write_text(f"""#!/usr/bin/python3 -I
import os, subprocess, sys
if 'update' in sys.argv:
    subprocess.run([{str(BD)!r}, '--sandbox', 'update', {other!r}, '--assignee=changed'],
                   check=True, stdout=subprocess.DEVNULL)
os.execv({str(BD)!r},sys.argv)
""")
            link.chmod(0o700)
            result = block(race, other, code=3)
            self.assertEqual(result["state"], "conflict")
            self.assertFalse(result["updated"])
            changed = show(other)
            self.assertEqual(changed["assignee"], "changed")
            self.assertEqual(changed["status"], "in_progress")
            self.assertEqual(changed["notes"], previous)


if __name__ == "__main__":
    unittest.main(verbosity=2)
