# d4research docs

d4research is a private workspace for long-running research across models and coding agents. Start with [why it exists and what it covers](./internals/d4research.md). Its application foundation comes from T3 Code; inherited documentation keeps that name when it refers to the actual package, protocol, or release channel.

## Using d4research

The [user guide](./user/README.md) lists every page. Good places to start:

- [Install and first run](./user/install.md)
- [Research workflows](./user/research-workflows.md) and the [starter research scenario](./user/starter-research.md)
- [Product concepts](./user/concepts.md)
- [Settings](./user/settings.md)
- [Remote access](./user/remote-access.md)
- [Troubleshooting](./user/troubleshooting.md)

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
- [18 · Client parity](./internals/18_client-parity.md)

### d4research internals

- [d4research architecture and scope](./internals/d4research.md)
- [Workspace layout](./internals/workspace-layout.md)
- [Terminal renderers](./architecture/terminal-renderers.md)
- [Product contracts](./internals/product-contracts.md)
- [Tool Guard internals](./internals/tool-guard.md)
- [Context handoffs](./internals/context-handoffs.md) · [Handoff compression](./internals/handoff-compression.md)
- [Composer context references](./internals/composer-context-references.md)
- [Orchestration V2 design](./orchestration-v2/README.md) · [Legacy orchestration migration](./internals/legacy-orchestration-migration.md)
- [Open source license notices](./internals/open-source-licenses.md)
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
- [Local deployment](./operations/local-deployment.md) · [Local macOS build](./operations/local-fork-macos-build.md)
- [Apple builds (Xcode Cloud)](./operations/xcode-cloud.md)
- [Merging upstream T3 Code](./operations/upstream-merge.md)
- [Nia Nano watcher](./operations/nano-watch.md)
- [Scenarios: real-app proof for a fix](./internals/15_testing.md#scenarios)
- [Mobile app store screenshots](./operations/mobile-app-store-screenshots.md)
