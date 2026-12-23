# d4research

A multi-provider coding agent workspace for structured research built on the [T3 Code](https://github.com/pingdotgg/t3code) foundation. Run Codex, Claude, Cursor, Grok, Junie, Muse, OpenCode, and Agy agents side by side. Hand off context between them mid-conversation without leaving the thread. Replay authored pipelines that delegate steps across models under server-enforced budgets. Layer optional tool-safety policies on top.

Licensed under the MIT License (see [LICENSE](LICENSE)). d4research is a fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code) (MIT, Copyright (c) 2026 T3 Tools Inc.); the fork's changes are listed in [FORK_CHANGES.md](FORK_CHANGES.md).

It works with Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, d4research can control it.

**Run this fork from source** — see [Setup](#setup) below. The `v0.1.0` GitHub release is
source-only; no d4research binaries, npm package, or Docker image are published yet. The upstream
`npx t3` and T3 Code desktop/mobile releases install the original T3 Code, not this fork.

Desktop artifacts are cut on a maintainer machine rather than in CI, so when they do land the platform set tracks whatever that machine can build — a Linux `x86_64` AppImage via `vp run dist:desktop:linux` — and the binaries are unsigned. macOS and Windows installers are not published; build them from source with the matching `dist:desktop:*` script, or run from source on any platform.

### Requirements

- Git clone access to [dimaggi-ai/d4research](https://github.com/dimaggi-ai/d4research)
- Node.js `26.15.1` (see `package.json` engines)
- At least one provider CLI installed and authenticated (see [Providers](#supported-providers))

### Setup

```bash
git clone git@github.com:dimaggi-ai/d4research.git
cd d4research

# Verifies the Node runtime, installs Vite+ and dependencies,
# and reports which provider CLIs are usable.
./scripts/setup.sh

vp run dev
```

`scripts/setup.sh` is idempotent, so re-run it whenever the environment looks
wrong. Pass `--check` to diagnose without changing anything. It is deliberately
a shell script rather than one of the `scripts/*.ts` entry points, because the
most common failure it catches is a Node binary that reports a version but
crashes on execution — at which point nothing written in TypeScript can run.

To set the environment up by hand instead:

```bash
curl -fsSL https://vite.plus | bash   # Vite+ build tool, one-time
vp i
vp run dev
```

`vp run dev` prints a `[dev-runner]` line with the ports it actually bound
(`5733` for the web client and `13773` for the server by default; both shift if
occupied), followed by a pairing URL:

```
pairingUrl: http://localhost:5733/pair#token=XXXXXXXXXXXX
```

Open that URL. The web app requires pairing, so the bare origin will not
authenticate. Connect from any browser, including remote devices via
[Tailscale or SSH](./docs/user/remote-access.md).

> [!NOTE]
> `http://localhost:3773` is the port used by a production `vp run start`
> build, not by `vp run dev`.

### Updating

Pull the latest source and reinstall:

```bash
git pull
vp i
vp run dev
```

`scripts/deploy-local.sh` rebuilds an existing local deployment using a systemd restart; it does not install on a fresh machine.

---

## T3 Code Base Features

The fork retains these parts of the upstream T3 Code platform:

- **Multi-surface clients** -- Web app, Electron desktop (macOS/Windows/Linux), and React Native mobile (iOS/Android)
- **Provider adapters** -- Codex, Claude, Cursor, Grok, Junie, Muse, OpenCode, Agy, Kiro, Pi, fx, and ACP Registry. Each runs in its own process with native auth
- **Integrated terminals** -- Full PTY terminals alongside the chat, with provider tool access
- **Source control** -- Git integration, diffs, checkpoints, branch management, commit message generation
- **File previews** -- Syntax-highlighted code, images, PDFs, and Jupyter notebooks
- **Checkpoint diff/restore** -- Roll back any provider change to a prior filesystem state
- **Remote access** -- Connect from any device via Tailscale or an SSH tunnel
- **Background service** -- Run headless on Linux as a systemd service
- **Keyboard-driven** -- Configurable keybindings with chord support
- **Provider instances** -- Multiple accounts per provider driver with separate auth and config
- **Settings** -- General, appearance, keybindings, providers, source control, environments, and experimental features (Labs)

## d4research Additions

Features layered on top of the T3 Code base:

### Pipelines

A pipeline is a numbered plan you author once and replay on demand. One model orchestrates it, follows your steps verbatim, and delegates individual steps to other models. Two kinds share the same engine — the same server-enforced budgets, the same tracing, the same honesty rules — and differ only in trigger and intent:

| Kind         | Trigger            | Runs                                                    | The orchestrator                                       |
| ------------ | ------------------ | ------------------------------------------------------- | ------------------------------------------------------ |
| **Research** | `!research:<name>` | In its own thread, so a long investigation stays intact | Synthesizes evidence; does not edit files              |
| **Dev**      | `!dev:<name>`      | In place, because the work belongs to the conversation  | Applies the final change itself; delegates only advise |

Both are configured as **named scenarios** — create one per kind of work (`blog`, `audit`, `review`) in **Settings → Research** and **Settings → Dev pipelines**. A bare `!research` or `!dev` runs the scenario selected in Settings. Naming a scenario that does not exist stops the run and lists the ones you have, rather than improvising a pipeline.

Dev pipelines ship with a working default — a plan → build → review + verify chain that picks distinct model families for each role from whatever providers you have ready, so the reviewer is never the author.

**Directives.** Inside a pipeline, `!provider:model` names a delegation target, while `!provider:model:file.md` hands that delegate one of your attached prompt files. The provider matches by name; the model fragment can be partial if unambiguous (`fable` → `claude-fable-5`). Typing `!` in the pipeline editor completes providers, then models, then attached files. Live validation shows what each directive resolved to, or exactly why it did not, before you run anything.

The composer's **Workflows** menu combines Chat/Plan, named Dev and Research scenarios, and one
shared target policy. **Exact targets only** fails an unavailable step. **Use labeled fallback**
accepts only a `FALLBACK directive: !provider:model` authored in that scenario. Delegation results
always record the requested and actual target, so a fallback never impersonates the unavailable
model.

**Prompt files.** Attach Markdown role prompts to a scenario and reference them by name. The server inlines their contents into the delegated request, so the orchestrator's own context never carries the file bodies. A file is readable only by the scenario it is attached to, so an `audit` role prompt cannot reach a `blog` run.

**Budgets, enforced by the server rather than requested of the model.** A step may delegate to the same target at most 3 times, and a run has a hard ceiling of 24 delegations. Loops are allowed and provably terminate: when a guard trips, the orchestrator must say which loop was cut and synthesize from what it has. Delegates cannot delegate further.

**Tracing and honesty.** Every message is prefixed `[step N | visit K]`, the banner above the composer shows the step ledger, and delegations appear in the thread as ordinary tool calls with their step and visit numbers. Each run ends with a `RUN STATE` report naming every step's targets, visits used, and outcome. A delegate that timed out, refused, or returned empty is reported as failed — never paraphrased into a result, and never claimed to have run at all.

Research pipelines can orchestrate from Claude, Codex, Cursor, Grok, Muse, or OpenCode (the adapters that expose d4research MCP tools). Junie and Agy can be delegation targets inside any pipeline but cannot orchestrate one.

### Same-Thread Provider Handoff

Switch models mid-conversation without leaving the thread. A handoff replaces the provider's own session but never creates a second thread, changes the thread ID or route, forks the transcript, or switches branch or worktree.

Your next message makes the switch: the server passes a selection of the earlier conversation to the new provider, which then answers that message. **Settings → General → Handoff** offers three modes. **Bounded history** keeps the original request and recent messages, **Direct** sends the history uncut when it fits the model, and **Smart compaction** lets local models decide what stays verbatim and what is summarized. See [Context in portable handoffs](./docs/user/portable-handoffs.md).

### Skills

Portable `SKILL.md` instruction files are inventoried in every root your agents already read: the shared `~/.agents/skills` user root, Claude's and Codex's own locations, Agy's registry, and the current project. The system deduplicates entries when roots alias each other through a symlink and reports every root that reaches an entry.

Select skills at two scopes: **global** in **Settings → Skills** (every turn in every chat) or **chat** from the composer's Skills control (that chat only, surviving reloads and provider handoffs). The two share a 12-skill ceiling, duplicates are charged once, and message bubbles badge which scope applied. Attaching a skill hands the agent a short reference and asks it to read the file — it costs a few lines rather than the whole text, and it never executes anything.

Install a skill from a Git repository and it is shared with compatible coding CLIs automatically. Installing the whole Agy plugin package is a separate opt-in, because a plugin can carry executable hooks and MCP servers on top of the instructions.

### Almanac Memory

[Almanac](./docs/user/research-workflows.md#almanac) is an optional knowledge service for past conversations, documents, and short memories. Connect it in **Settings → Memory**, and agents from every provider can search it, read sources, and save findings. It runs where you run it; d4research does not include it.

### Managed Tool Guard

Install, enable, disable, and uninstall [Dimaggi Tool Guard Core](https://github.com/dimaggi-ai/tool-guard-core) per environment in **Settings → Tool Guard**. While it is on, its rules apply in every access mode, including **Full access**. A matching rule blocks a command or asks you to review it first.

Provider-native permissions remain the default. Tool Guard is opt-in and environment-scoped. The same page has a rule editor: add, change, or remove rules, choose the effect (deny, escalate, or allow), and set the regex pattern and scope.

### Voice Workflows

Optional local speech-to-text, summarization, and text-to-speech for voice-driven research sessions, plus an in-thread player for generated audio with scrubbing, 15-second skips, and 1×–2× playback rates. Requires local voice services (not included in a generic source checkout).

### System Monitor

Open **System Monitor** from the lower-left navigation to inspect environment health, including
CPU, memory, GPU, disks, services, processes, and Tool Guard status. Usage and context data stay in
the dedicated Usage page and thread context meter. Requires the local `sysmon` service.

### Composer Additions

Beyond the upstream composer, d4research adds pipeline triggers with autocomplete (`!research:`, `!dev:`), the Skills control for per-chat selections, and pasted-text cards: on web and desktop, a paste of 2,000 to 90,000 characters becomes a card (up to 8 per message) that you can review and remove, instead of burying your instruction under a wall of log. A longer paste is attached as a text file, which the agent can read in parts.

---

## Supported Providers

Install and authenticate each CLI before starting sessions. See [provider setup docs](./docs/user/install.md) for details.

| Provider                                  | CLI            | Notes                  |
| ----------------------------------------- | -------------- | ---------------------- |
| [Codex](./docs/user/providers-codex.md)   | `codex`        | OpenAI Codex CLI       |
| [Claude](./docs/user/providers-claude.md) | `claude`       | Anthropic Claude Code  |
| Cursor                                    | `cursor-agent` | Cursor agent mode      |
| Grok                                      | `grok`         | xAI Grok CLI           |
| [Junie](./docs/user/providers-junie.md)   | `junie`        | JetBrains Junie CLI    |
| [Muse](./docs/user/providers-muse.md)     | `muse`         | Meta Muse Code CLI     |
| OpenCode                                  | `opencode`     | OpenCode CLI           |
| Agy                                       | `agy`          | Google Antigravity CLI |

Multiple instances of the same provider can run with separate auth via Settings > Providers.

## Project Structure

```
apps/
  web/          Web client (React, Vite, TanStack Router)
  desktop/      Electron desktop app (macOS, Windows, Linux)
  mobile/       React Native mobile app (iOS, Android)
  server/       Node.js WebSocket server (Effect-TS)
  marketing/    Marketing site
packages/
  contracts/    Shared types, schemas, and wire protocol
  shared/       Shared utilities (settings, model selection)
  client-runtime/  Client-side state management
  ssh/          SSH connection support
  tailscale/    Tailscale integration
ops/
  tool-guard/   Tool Guard profiles and policy files
scripts/        Build, release, deploy, and QA scripts
docs/           User guides, internals, and runbooks
```

## Documentation

- [Documentation index](./docs/README.md)
- [Research workflows](./docs/user/research-workflows.md)
- [The composer](./docs/user/composer.md) — mentions, skills, pipeline triggers, pasted context
- [Settings](./docs/user/settings.md)
- [Tool Guard lifecycle](./docs/user/tool-guard.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Remote access](./docs/user/remote-access.md)
- [Background service](./docs/user/background-service.md)
- [Architecture overview](./docs/internals/01_architecture.md)
- [d4research scope](./docs/internals/d4research.md)
- [Docker QA stack](./docs/operations/docker-qa.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Customize a project icon](./docs/user/project-settings.md)
- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Connect Claude Code, Codex, ChatGPT and other agents over MCP](./docs/user/outside-agents.md)
- [Keeping app and server in sync](./docs/user/updating.md)
- [Source control integrations](./docs/user/source-control.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)
- Linux: [run d4research as a background service](./docs/user/background-service.md)
- [FAQ](./docs/user/faq.md)

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for policy and [AGENTS.md](./AGENTS.md) for agent instructions.

## Attribution

d4research is a product-research fork of [T3 Code](https://github.com/pingdotgg/t3code) by [Ping](https://ping.gg). The application architecture, event-sourced server, provider adapters, and multi-surface clients are inherited from T3 Code. Compatibility names (`t3`, `T3CODE_HOME`, package identifiers) are retained where changing them would break protocols, storage, or deployment workflows.

d4research is unofficial and is not affiliated with or endorsed by T3 Tools, Inc. The MIT license covers the source code only, not the T3 Code name, wordmark, logos, or application icons; see [TRADEMARK.md](./TRADEMARK.md).
