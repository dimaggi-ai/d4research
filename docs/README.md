# d4research docs

d4research is a private workspace for long-running research across models and coding agents. Start with [why it exists and what it covers](./internals/d4research.md). Its application foundation comes from T3 Code; inherited documentation keeps that name when it refers to the actual package, protocol, or release channel.

## Using d4research

- [Research workflows](./user/research-workflows.md)
- [Starter research scenario](./user/starter-research.md)
- [Starter sample corpus](./user/samples/kitten-fluffiness.md)
- [Install and first run](./user/install.md) · [Welcome page](./user/welcome-page.md) · [FAQ](./user/faq.md)
- [Product concepts](./user/concepts.md)
- [Troubleshooting](./user/troubleshooting.md)
- [The composer](./user/composer.md)
- [Settings](./user/settings.md)
- [Appearance](./user/appearance.md)
- [Mobile appearance](./user/mobile-appearance.md)
- [Context window and usage](./user/context-and-usage.md)
- [Preview and in-app browser](./user/preview-browser.md)
- [Tool Guard](./user/tool-guard.md)
- [Permission modes](./user/permission-modes.md)
- [Diffs and workspace files](./user/diffs.md) · [Subagents and delegation](./user/subagents.md)
- [Project config (`t3.json`)](./user/t3-json.md)
- [Projects with several repositories](./user/multi-repo-projects.md)
- [Keyboard shortcuts](./user/keybindings.md)
- [Keyboard focus](./user/keyboard-focus.md)
- [Terminal history](./user/terminal.md)

- [Voice input](./user/voice-input.md)
- [Text generation models](./user/text-generation.md)
- [Workflows](./user/workflows.md) · [Prompt links](./user/prompt-links.md) · [MCP servers and skills](./user/tools.md) · [Activity log](./user/activity-log.md)
- [Visual replies](./user/html-renders.md)
- [Import browser sessions](./user/browser-import.md)
- [Organizing threads](./user/thread-sidebar.md)
- [Review usage](./user/usage.md)
- [Customize a project icon](./user/project-settings.md)
- [SnapShots](./user/snap-shot.md)
- [Use d4research as your default browser](./user/default-browser.md)
- [Devices](./user/devices.md)
- [Secrets](./user/secrets.md) ([1Password service account](./user/secrets-1password-service-account.md) · [1Password Connect](./user/secrets-1password-connect.md))
- [Remote access](./user/remote-access.md)
- [Keeping app and server in sync](./user/updating.md)
- [Source control integrations](./user/source-control.md)
- [Background service (Linux)](./user/background-service.md)
- [Maintenance and diagnostics](./user/diagnostics.md) · [CLI reference](./user/cli.md) · [Managed policy](./user/managed-policy.md)
- [V1 migration](./user/thread-migration.md) · [Portable handoffs](./user/portable-handoffs.md) · [Question attachments](./user/question-attachments.md) · [Open source licenses](./user/open-source-licenses.md)
- Provider guides: [Codex](./user/providers-codex.md) · [Claude](./user/providers-claude.md) · [Agy](./user/providers-agy.md) · [Junie](./user/providers-junie.md) · [Muse](./user/providers-muse.md) · [OpenCode](./user/providers-opencode.md) · [Antigravity](./user/providers-antigravity.md) · [Pi](./user/providers-pi.md) · [Grok Build](./user/providers-grok.md) · [Local DeepSeek](./user/providers-deepseek.md) · [Kiro](./user/providers-kiro.md) · [fx](./user/providers-fx.md) · [ACP providers](./user/providers-acp.md)
- [Triage an issue](./user/triage.md)
- [Outside agents (MCP)](./user/outside-agents.md)

Mobile app: [apps/mobile/README.md](../apps/mobile/README.md)

---

## Working on d4research

Everything below is for maintainers. Setup lives in the [root README](../README.md) and the
[development runbook](./operations/00_development.md); policy in [CONTRIBUTING.md](../CONTRIBUTING.md)
and [TRADEMARK.md](../TRADEMARK.md); agent rules in [AGENTS.md](../AGENTS.md).

Internal docs preserve architectural decisions, trust boundaries, conventions, and cross-cutting
traps that the source alone does not explain. Most code changes do not need an internal
documentation update. Follow the [documentation rules](../AGENTS.md#documentation) before adding
anything.

### Internals (in reading order)

- [00 · Glossary](./internals/00_glossary.md)
- [01 · Architecture](./internals/01_architecture.md)
- [02 · Effect services](./internals/02_effect-services.md)
- [03 · Providers](./internals/03_providers.md)
- [04 · Environment auth](./internals/04_environment-auth.md)
- [05 · Remote environments](./internals/05_remote.md)
- [07 · Server updates](./internals/07_server-updates.md)
- [09 · Connection runtime](./internals/09_connection-runtime.md)
- [10 · Web UI](./internals/10_web-ui.md)
- [11 · Mobile layout](./internals/11_mobile-layout.md)
- [12 · Mobile navigation](./internals/12_mobile-navigation.md)
- [13 · Mobile development lifecycle](./internals/13_mobile-development.md)
- [14 · Translating the UI (i18n)](./internals/14_i18n.md)
- [15 · Testing](./internals/15_testing.md)
- [16 · Performance regression checks](./internals/16_performance-regressions.md)
- [17 · Scripts](./internals/17_scripts.md)

### d4research internals

- [d4research architecture and scope](./internals/d4research.md)
- [Workspace layout](./internals/workspace-layout.md)
- [Terminal renderers](./architecture/terminal-renderers.md)
- [Product contracts](./internals/product-contracts.md)
- [Tool Guard internals](./internals/tool-guard.md)
- [Handoff compression](./internals/handoff-compression.md)
- [Adding a provider](./internals/adding-a-provider.md)
- [Model classification](./internals/model-manifest.md)
- [Resource telemetry](./internals/resource-telemetry.md)
- [CI gates](./internals/ci.md)
- [Assistant citations](./internals/assistant-citations.md)
- [Devices](./internals/devices.md)

### Runbooks

- [00 · Development and local builds](./operations/00_development.md)
- [01 · Dev container](./operations/01_devcontainer.md)
- [03 · Release](./operations/03_release.md)
- [04 · Observability](./operations/04_observability.md)
- [Docker QA stack](./operations/docker-qa.md)
- [Local deployment](./operations/local-deployment.md)
- [Scenarios: real-app proof for a fix](./internals/15_testing.md#scenarios)
- [Mobile app store screenshots](./operations/mobile-app-store-screenshots.md)
