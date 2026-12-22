# Nia Nano watcher

## Planning and tracking

The preset includes planning and progress instructions directly in the worker prompt. No skill installation is required. The design uses the small, testable tasks from [Superpowers writing-plans](https://github.com/obra/superpowers/blob/main/skills/writing-plans/SKILL.md) and the project's existing [Beads](https://github.com/steveyegge/beads) tracker. Beads is optional outside Beads repositories.

The planner returns 1–12 rows like `P1 | reject empty input in parser.ts | Command: node --test test/parser.test.js`. The server stores those rows and forwards them to later advisers. Each review packet needs one ordered evidence line per item, for example `P1 DONE | parser.ts, parser test passed, exit 0`. Nano runs each distinct approved test command after the plan and latest edits. The watcher accepts supported test runners only (for example node --test, pytest and cargo test). It checks recorded commands, workspace, timing and exit code 0 against the plan. The Pi adapter reads a numeric exit code or the final status of the matching oh-my-pi shell trace. Missing results, timeouts, incomplete output and background jobs cannot verify a test. oh-my-pi moves a command to the background after 60 seconds, so the planner must name focused tests that finish within 50 seconds. Keep the D4 Pi extension enabled for delegation. It registers `research_delegate` and `research_artifact_read` as native tools. By default oh-my-pi runs extension tools as shell commands, and any later shell command voids the test evidence. Normal approval prompts still apply. A later recorded command or file change invalidates that check. If the provider omits command evidence, the watcher blocks completion. The final worker report needs evidence followed by `Outcome: completed`. Nia shows checkpoint progress in thread status. A resumed run needs fresh calls and retains the existing delegation budget constraints.

At validation, the server asks the configured OpenJev endpoint about regression risk using only counts of plan items, recoveries and calls. It sends no code, command output, plan text or identifiers to that endpoint. As a heuristic, a score of 0.5 or above asks for extra regression scrutiny. Missing or invalid replies and a five-second timeout request an explicit regression check. No decision can skip cloud validation.

Run `node scripts/nano-watch-smoke.mjs` from the repository root with the local model available on port 19262. This sends three synthetic cases, checks the returned tool arguments and executes no tools. It does not test live account handoffs.

## Setup

Create a Dev pipeline named `nano-watch` in web Settings. The editor fills in the six role lines for new pipelines. For an earlier copy, replace the old prompt with the pipelinePrompt from nano-watch.json. The JSON is also a server settings patch. Map dev:nano-watch to a project in Nia settings for scoped use. Without a mapping it is available only in Global.

Nia chat and the task worker are separate selections. Keep Nia on the local model. For a watcher request select oh-my-pi (Pi instance `piStrata`, model `glimmer-local/muse-glimmer-1.5`) in the task worker picker. The preset does not override a different selection. Match the worker line to that selection. Only the worker should edit files and run tests.

To change a role, replace its whole target starting with `!`. Type `!` to pick the account, then choose the model. Use exact instance IDs, including when two subscriptions use the same provider. One account may fill several advisory roles. The preset gives all five the same order: Gemini Neon High, Claude Opus 5.6, Codex Astra, Kimi, then DeepSeek. Subscription prices do not control routing. Allowances remain separate.

## Subscription routing

The worker stays pinned. Junie cannot fill advisory roles because D4 cannot keep that CLI read-only. The watcher refuses such a route before it starts. Agy can advise on Linux with `bwrap` (bubblewrap) installed. D4 then runs it with the whole disk read-only, a temporary state folder and no shared Agy server, and Agy's own sandbox blocks network access for shell commands. On other systems Agy is skipped. For advisory roles the server checks the provider registry at launch and again before each call. Exact policy never switches accounts. Under labeled fallback policy, the role line is the first choice and each `FALLBACK` line adds an approved backup in priority order. `FALLBACK cloud !account:model-id` covers all five roles. `FALLBACK review !account:model-id` covers one role. To change the order for every step, edit the five role lines and the shared `FALLBACK cloud` lines. Remove any account that must not see the material. Approve the revised scenario before using it.

The server skips unavailable targets, zero spending caps and exhausted applicable quota windows. A ready primary with unknown limits remains eligible by explicit selection. An account with a window at 90% or more moves behind the accounts with more left. Automatic substitution requires a matching quota window checked within five minutes, with no reported probe failure. The server probes older readings again before it chooses. Accounts that report no quota, such as Ollama cloud, can be backups, and a spent allowance shows only when a call fails. Without an eligible route the call stops.

If a call fails to start, returns an error or comes back empty, the server sends the same step to the next eligible account. This does not use another visit. A timeout stops the run. The server records every attempt with its requested and actual target in the delegation ledger.

## Setup and monitoring

The server checks availability before launch. Editing routes changes the approved pipeline fingerprint. Review the new routing and approve again before continuing. Advisory calls can include task details, source changes and test output. Use only accounts authorized for that material.

Ask Nia “Use Nano watcher mode to fix the failing parser test in this project.” Verify the project, worker and scenario on the approval card. The approved pipeline opens one task thread. Direct !dev:nano-watch use outside Nia runs the prompt without the server watcher.

Nia stores checkpoint state per task and run. Handoffs use the existing thread-local files (`ledger.jsonl`, `steps/*.md` and JSON receipts). Read prior steps with `research_artifact_read` using the paths in the resume note. The thread remains authoritative. Kumbuka is optional and receives no automatic export. Inspect the task thread and its research-runs artifacts for evidence. The server requires plan, review, tests and validate in order. A rejection requires recover and a new review cycle. Each call uses a separate advisory session. The limit is 12 calls per run and 3 visits per step. One WATCH_PASS on its own last line advances a stage (plan rows may follow it). A reply without a readable verdict or usable plan rows may be asked for again within the visit limit. Each result carries a `watcher` field with the server's decision, and the worker follows it. WATCH_FIX requests recovery during review or validation. A truncated response stops the run. So does an empty or failed one when no approved account is left.

Nia posts one possible-stall alert per unchanged active run and update timestamp after 15 minutes. Pending approvals and background jobs are exempt. Inspect the linked task before interrupting. The alert does not terminate or duplicate work. A crash requires an approved follow-up in the same thread.

At review, test review, validation and completion the server checks Git independently in the selected worktree. It runs `git diff --check HEAD` and fingerprints HEAD, the staged and working diffs, and non-ignored untracked files. The root research-runs directory is excluded to avoid invalidation by the audit log. Git must have a HEAD and the workspace must be the repository root. Verification blocks on read failure, changed state, a Git command exceeding 5 seconds or 8 MiB of output, more than 512 new files, more than 16 MiB of new regular files, or a 10-second overall timeout. Resume with fresh review after correcting the cause.

Only the fingerprint is added to cloud requests. Nano still supplies the sanitized diff and test evidence. Identical fingerprints verify continuity, not the correctness or completeness of Nano's description. The watcher cannot prevent writes before planning. Blocked tasks stay visible. To retire the mode, finish or stop pending tasks and remove the scenario and its project mapping.

## When a usage limit stops a thread

Settings → General → Nia → your machine → Threads and system → Setup has “When a usage limit stops a thread”:

- **Ask first** is the default. Nia shows a card with the next model. Approving it continues the same thread there.
- **Automatic** continues without a card. It needs Act mode. Tool Guard can still hold or refuse the switch. Each switch is reported in Nia chat.
- **Do nothing** turns the watch off.

Nia looks for a model in the same or a neighboring strength tier (the tiers are listed in `limitFailover.ts`) on an account that has quota left and is not using it too fast. An account counts as too fast at 90% used, or at 50% when it is ahead of an even pace to the reset. Only limits read within the last 15 minutes count. If no account qualifies, Nia uses the Fallback model from settings, then the local model (Muse Glimmer), and asks you to keep cloud models for plans, reviews and validation. It never picks a model whose strength it does not know.

The new provider receives the thread's context. Use Automatic only when every enabled account may see that material, or turn the provider off for the project.

Nia posts one notice per long quota window that is running out too fast.

This feature has these limits:

- With auto-resume on, which is the default, Nia acts only when the reset is more than an hour away. After a switch, auto-resume does not run for that thread. Cancelling auto-resume on a thread also stops Nia from switching it. With snooze for limited threads on, Nia never switches.
- Threads in Full access get only a notice unless Nia settings have a Tool Guard address.
- The provider must report a reset time with the failure. Nia does not see other limit failures.
- It covers threads in the current Nia context that stopped in the last two hours. Subagent threads are skipped.
- Pipeline threads keep their approved models and get only a notice. The same applies in Read-only mode.
- Each stopped run is handled once. If the switch fails, open the thread and choose a model.
