# d4research user guide

Welcome to d4research. This guide explains how d4research works, what you need before starting, what to expect, and where to find documentation for every feature.

## How d4research works

d4research is an open-source control plane for coding agents. It gives the coding agents already installed on your computer (or server) one interface across **desktop**, **web** (served by your own server), and **mobile** (iOS and Android).

![Desktop, web, and phone clients connect to the d4research server on your host, which drives the coding agents installed there; agents talk directly to your provider](./images/how-it-works.svg)

### Core concepts

- **Host (Environment) vs. Clients**: A d4research **server** runs on the machine that holds your code and provider CLIs (your laptop, desktop, workstation, or VPS). Your desktop app, browser, and phone are **clients** connected to one or more environments.
- **d4research is not a harness on its own**: It drives the agent harnesses you already have—Claude Code, Codex, Grok Build, Google Antigravity, OpenCode, Kiro, Pi, Muse Code, fx, or any [ACP](./providers-acp.md) agent. You can switch providers or models mid-thread and even let one agent delegate tasks to another.
- **Projects**: A project points to a folder on an environment (a single Git repo, a [multi-repo folder](./multi-repo-projects.md), or a plain folder). You can also start scratch threads [without a project](./thread-sidebar.md#start-without-a-project).
- **Threads & Worktrees**: Each task gets its own **thread**. Run a thread in the project's main checkout, or choose **New worktree** to give it an isolated Git branch and working directory so multiple agents can work in parallel without stepping on each other.
- **Permission modes**: Control per thread whether an agent asks before acting (**Supervised**), auto-approves file edits (**Auto-accept edits**), uses provider auto-review (**Auto**), or runs without prompts (**Full access**).

## Prerequisites and expectations

- **Bring your own subscription or API keys**: d4research does not resell tokens. You need at least **one installed, authenticated provider** on the host machine before starting a thread (Codex via ChatGPT and Google Antigravity can install and sign in directly from d4research).
- **Code stays on your machine**: Your code and prompts go directly from your host machine to your chosen provider—d4research has no hosted service in between.
- **Your host must stay awake**: Your phone and any other browser are remote controls. If the host machine sleeps or shuts down, agents pause until it wakes. Use the [background service](./background-service.md) for always-on hosts.
- **Git is optional but unlocks the best features**: Branching, isolated worktrees, turn diffs, and one-click PRs require a Git repository (and a signed-in host CLI or token for PRs/issues).
- **No local-model focus**: d4research is designed for frontier coding agents (though OpenAI-compatible local endpoints like Ollama can be used for lightweight [text generation](./text-generation.md) like thread titles).
- **Device vs. server settings**: Appearance, keybinding preferences, and saved PR views live per device; provider configs, thread rules, worktree cleanup, and scheduled tasks live on each server environment (with per-project overrides).

## Quickstart

1. **Install d4research** on the machine where your agents will run ([Install d4research](./install.md)).
2. **Set up at least one agent** via the [Welcome page](./welcome-page.md) or **Settings → Providers** (for example, `claude auth login` or `codex login`).
3. **Open or clone a project** and start a thread ([Working with threads](./thread-sidebar.md)).
4. **Optional — connect your phone or another computer**: Turn on **Network access** in **Settings → Sharing & access**, or run `d4research up --lan` on the host, then create a pairing link ([Remote access](./remote-access.md)).

---

## Documentation index

### Getting started

- [Install d4research](./install.md): Source checkout, desktop command, and provider setup.
- [Welcome page](./welcome-page.md): First-run setup and importing existing Claude, Codex, and Pi sessions.
- [Product concepts](./concepts.md): How threads, providers, devices, and research runs fit together.
- [FAQ](./faq.md): Common questions about d4research and how it relates to T3 Code.
- [Troubleshooting](./troubleshooting.md): Providers that cannot start, stopped turns, failed handoffs, and lost connections.
- [Threads from older T3 Code versions](./thread-migration.md): V1 → V2 database migration and recovery backups.

### Research

- [Research workflows](./research-workflows.md): Research pipelines, deep research, inline delegation, provider handoff, decisions, and Almanac memory.
- [Starter research scenario](./starter-research.md): A first run you can check, using the [sample corpus](./samples/kitten-fluffiness.md).
- [Tool Guard](./tool-guard.md): An optional policy layer and audit log for agent commands.

### Everyday workflow

- [Working with threads](./thread-sidebar.md): Starting threads, scratch threads, pinning, settling, snoozing, archiving, and side chats.
- [Messages and context](./composer.md): Composer formatting, attachments, queueing/steering, `@` threads/models, `#` PRs, `/goal`, stash, and rewind.
- [Permission modes](./permission-modes.md): Supervised, Auto-accept edits, Auto, Full access, push-hook prompts, and provider differences.
- [Diffs and workspace files](./diffs.md): Turn diffs, branch comparisons, commits view, file editor, and inline review comments.
- [Browse and edit files](./files.md): The **Files** tab in the right panel.
- [Source control](./source-control.md): GitHub, GitLab, Forgejo/Gitea, Bitbucket, Azure DevOps, GitCafe, Cursor Origin, Linear and Jira issues, PR review guides, stacks, and PR watching.
- [Tool activity](./tool-activity.md): Reading the tool calls behind an answer.
- [Activity log](./activity-log.md): Inspecting tool calls, hiding work logs / Zen mode, and screen reader announcements.
- [Subagents and delegation](./subagents.md): Parallel subagents started by d4research or by the provider itself.
- [Context in portable handoffs](./portable-handoffs.md): How conversation context transfers across provider switches and forks.
- [Files in question answers](./question-attachments.md): Attaching files and images when answering agent questions.
- [Terminal](./terminal.md): Integrated host terminals, scrollback limits, custom shells, and fish config.

### Workspace tools & media

- [Built-in browser](./browser.md): Preview tabs, profiles, viewports, element picker, annotations, recordings, and agent browser access.
- [Import browser sessions](./browser-import.md): Copying cookies from Chrome, Safari, Firefox, Zen, or Helium into the desktop preview browser.
- [Use d4research as your default browser](./default-browser.md): Opening links and HTML files in d4research on macOS.
- [Devices](./devices.md): Live iOS Simulators, Android Emulators, physical Android devices, SSH device hosts, and Simlock pools.
- [Visual replies and MCP apps](./html-renders.md): Inline HTML charts/diagrams/mockups and interactive MCP Apps.
- [SnapShots](./snap-shot.md): Desktop window capture with accessibility text attached to drafts.
- [Voice input](./voice-input.md): Dictation on your device or on an environment, and transcript cleanup.
- [Prompt links](./prompt-links.md): Shareable prefilled draft links and thread links.

### Projects, automation & customization

- [Settings](./settings.md): What each Settings page covers, and how to set up Nia.
- [Settings and project overrides](./project-settings.md): Scope inheritance, pinning/archiving projects, worktree cleanup, scheduled tasks, and webhooks.
- [Project configuration (`t3.json`) and actions](./t3-json.md): Checked-in repo config, setup/dev/settle scripts, and schema reference.
- [Projects with several repositories](./multi-repo-projects.md): Multi-repo folders, external folders, submodules, and custom worktree layouts.
- [Workflows](./workflows.md): Durable multi-stage TypeScript workflows (Labs) with schedules, webhooks, and approvals.
- [Text generation models](./text-generation.md): Fast/cheap API models for titles, commits, PR descriptions, and voice cleanup.
- [MCP servers and skills](./tools.md): Adding MCP servers to agent sessions and hiding skills, in `settings.json`.
- [Appearance and themes](./appearance.md): Built-in themes, custom palettes/CSS, background images, LaTeX math, and environment themes.
- [Environment theme](./environment-theme.md): Matching d4research to the desktop theme of the machine it runs on.
- [Mobile appearance](./mobile-appearance.md): Themes, glass surfaces, and text on iOS and Android.
- [Custom frontends on desktop](./custom-frontends.md): Hot reload a worktree or use your own build with your existing environments.
- [Keybindings](./keybindings.md): Shortcuts, `keybindings.json` syntax, `when` conditions, and hardware keyboards.
- [Keyboard focus](./keyboard-focus.md): Full keyboard workspace navigation (`F6`, sidebar, and settings).

### Providers

- [Codex](./providers-codex.md): ChatGPT sign-in, CLI/shadow-home multi-account, image generation, async questions, Daybreak.
- [Claude](./providers-claude.md): Multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, OpenRouter.
- [Grok Build](./providers-grok.md): SDK sign-in, existing threads, MCP/plugins, and permissions.
- [Cursor](./cursor.md): Cursor SDK sign-in, models, and MCP servers.
- [Antigravity](./providers-antigravity.md): Managed runtime, Google/Vertex sign-in methods, skills, and quotas.
- [OpenCode](./providers-opencode.md): OpenCode 1.x/2.x, local vs. external servers, compaction, and approvals.
- [Kiro](./providers-kiro.md): Kiro CLI V3, custom agents, and permissions.
- [Pi](./providers-pi.md): Pi setup, extensions, thinking/speed tiers, and folder trust.
- [Muse Code](./providers-muse.md): Muse CLI, `META_API_KEY`, and limitations.
- [fx](./providers-fx.md): fx backends, effort, skills, and permissions.
- [Agy](./providers-agy.md): The Antigravity CLI in print mode, with your terminal's sign-in (early access).
- [Junie](./providers-junie.md): JetBrains Junie CLI, including local models.
- [Local DeepSeek](./providers-deepseek.md): Text answers from a DeepSeek service on your own machine, with an optional fallback provider.
- [ACP providers](./providers-acp.md): ACP Registry agents and local ACP commands.

### Remote, mobile & integrations

- [Remote access](./remote-access.md): LAN/Tailscale pairing, desktop SSH, multi-route failover, load balancing, and linked environments.
- [Outside agents](./outside-agents.md): Connecting Claude Code, Codex, ChatGPT, or bots to d4research over MCP, plus `d4research thread` host scripting.
- [Secrets](./secrets.md): 1Password CLI references and private in-thread agent secret cards.
- [1Password service account](./secrets-1password-service-account.md): Headless 1Password setup with a service account token.
- [1Password Connect](./secrets-1password-connect.md): Headless 1Password setup with a Connect server.

### Operations, monitoring & admin

- [Running d4research in the background](./background-service.md): Background user service, `service.env`, Linux OOM protection, and `d4research doctor`.
- [Updating d4research](./updating.md): Updating a source checkout, remote servers, and providers, and continuing threads after a restart.
- [Usage and limits](./usage.md): Token/cost tracking, custom model pricing, pooled subscription quotas, CLIProxyAPI hubs, and HTTP quota sources.
- [Context window and usage](./context-and-usage.md): The context meter beside the composer and the **Usage** page.
- [Maintenance, power, and diagnostics](./diagnostics.md): Background activity profiles, keep awake, Diagnostics UI, and `d4research trace`.
- [Command reference](./cli.md): Every `d4research` subcommand.
- [Triage an issue](./triage.md): Letting an agent investigate a d4research bug and draft an issue.
- [Managed policy](./managed-policy.md): Machine-wide enterprise configuration via JSON, macOS profiles, and Windows GPO/registry.
- [Open source licenses](./open-source-licenses.md): Viewing third-party license notices in the app.
