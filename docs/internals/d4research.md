# d4research architecture and scope

d4research is a product-research fork of T3 Code. It asks a focused question: what must a fast coding-agent control surface add to support durable, multi-provider research without hiding execution or weakening permission boundaries?

## Product thesis

Research work differs from an ordinary agent turn in four ways:

1. It benefits from multiple perspectives but needs bounded orchestration.
2. It may outlive one provider session or require a better model midstream.
3. Its useful state includes evidence and uncertainty, not only chat text.
4. Extra automation needs a visible, reversible safety boundary.

d4research therefore extends the existing thread rather than inventing a second workflow engine. The provider still reasons and acts; the product supplies structured prompts, durable handoff context, readiness information, lifecycle controls, and focused local integrations.

## Research additions

### Pipeline prompt contract

A pipeline trigger is recognized only at the start of a prompt: `!research[:scenario]` for research, `!dev[:scenario]` for dev pipelines. Both resolve a **named scenario** the user authored in Settings — the pipeline text is theirs, not a built-in role contract, so the earlier fixed Scout/Analyst/Challenger/Synthesizer roles no longer exist.

At the provider boundary the server expands the stored trigger into an orchestrator brief that quotes the scenario pipeline verbatim and binds it to an execution protocol: step tracing through the plan tool, delegation only via `research_delegate`, and a closing run report. Delegation targets come from `!provider:model[:file.md]` directives resolved against enabled, ready provider instances. Budgets are enforced server-side rather than requested of the model — `RESEARCH_STEP_VISIT_LIMIT` visits per step-target and `RESEARCH_DELEGATION_BUDGET_PER_TURN` delegations per run — and recursive delegation is prohibited.

Expansion is idempotent: the wrapper it emits itself begins with the trigger, so a resend or handoff round-trip would otherwise re-wrap an already-expanded pipeline.

This is intentionally prompt-level orchestration. It works with a provider's real capabilities and avoids a parallel scheduler that could disagree with the durable T3 turn lifecycle.

Prompt files attached to a scenario are inlined server-side into the delegated request and are scoped to that scenario. A lookup for an unknown scenario resolves to nothing rather than widening across scenarios, and a delegation naming a prompt file without its scenario is refused — scoping is a disclosure boundary, and an optional tool argument is not an access control.

### Inline delegation (`!provider:model`)

A prompt whose first token is a bare `!provider:model` directive — with a task after it — is an **inline delegation**: that one turn is answered by the named target instead of the thread's provider. Parse order is load-bearing, because `!research:blog` and `!dev:review` are directive-shaped: `parseDevTrigger`, then `parseResearchTrigger`, then `parseInlineDelegateTrigger`, which additionally refuses `research`, `dev`, and `deep-research` as provider names. A bare trigger with no task is not a delegation.

`parseInlineDelegateTrigger` owns the whole peel (leading whitespace and the client-side `Ultrathink:` effort marker), so composers, timelines, and the server cannot disagree about what parses. `mightBeInlineDelegateTrigger` is its cheap gate for callers that re-derive per render.

`ProviderTurnStartService` offers a starting run to [`tryRunInlineResearchTurn`](../../apps/server/src/orchestration-v2/InlineResearchTurn.ts) before it opens a provider session. No session starts on the visible thread, its provider and model selection stay as they were, and the persisted user message stays the compact trigger. Nia's own chat does not delegate this way. The target must be ready exactly as named: inline delegation authors no scenario, so no fallback may be substituted. A target that cannot be resolved, or a message that carries a `<handoff_context>` block, ends the run with a visible error.

The run uses ordinary records, not a new lifecycle: a `dynamic_tool` item with the `researchDelegate` ledger, an assistant message with the answer, and the `checkpoint.capture` effect that every completed turn requests. The checkpoint matters even though the delegate changes no files, because a restore keeps only turns that have one. Attribution lives in the ledger and the clients' badge; no machine text is added to the answer.

`InlineDelegationRunner` runs the same bounded delegation as the MCP `research_delegate` tool and charges the same budget service, under the step name `inline`. Mixing the two entry points cannot double a thread's ceiling. The delegate runs in a temporary provider session outside the thread and gets no MCP credential, so it has no delegation tool. That is the structural guarantee against recursion.

Stopping the run interrupts the delegation. Every write is conditional on the run still being current, so a late answer cannot land on a run that has already ended.

On the client, a send that parses as a delegation skips the staged handoff and leaves the thread's model selection alone. The staged pick survives for the next normal send, and the banner says so.

Prompt-file resolution is deferred behind the charge (`resolvePromptFile`), not moved in front of it: "every `research_delegate` call burns budget" is the loop guard that stops a model retrying an invalid prompt-file argument for free.

### Same-thread provider handoff

An active chat can move to another model without creating a new thread. This is a permanent product invariant, not an implementation preference: a handoff may replace the provider-native session, but it must never create another d4research thread, change the thread ID or route, fork the visible transcript, branch, or worktree, or present the receiving provider as a separate chat. Any proposed change that does so is a regression.

On the next send, the client passes only the message and the target model, on the same thread ID. The server selects the history for the new provider and delivers it with that turn; see [Handoff modes and compaction](./handoff-compression.md). No memory write sits on this path, so an unavailable memory store cannot block the switch.

The visible transcript remains authoritative. Almanac is the only memory store: agents read and write it through the `almanac_*` MCP tools.

### Oversized composer text

A pasted block or dropped text file up to 90,000 characters (three quarters of the 120,000-character provider input limit) travels in the message as a pasted context. Longer text becomes an ordinary file attachment: the provider receives a path on the environment's machine instead of the text. Dropped files are measured in bytes, which are never fewer than their characters. The composed message is still checked against the input limit at send time.

### Tool Guard lifecycle

d4research does not replace provider permission modes. Native provider behavior is the default. Users may install a managed Tool Guard copy into a specific environment, then enable or disable its hooks for that server and uninstall it completely.

The managed installation copies versioned binaries, platform-native wrappers, and profiles into the environment rather than depending on a developer checkout. Hooks are gated by the d2 server runtime and remain inert outside an enabled environment. The lifecycle is exposed in Settings, and a dedicated **Settings → Tool Guard** page shows the active policy — read-only from the bundled profile before installation, editable once managed. Both are covered by focused server and web tests on macOS, Linux, and Windows paths. See [tool-guard.md](./tool-guard.md).

### Readiness and usage visibility

Provider snapshots carry optional account usage data (`ServerProviderUsage`): plan type and rolling
rate-limit windows with utilization and reset times. Context and cost history are presented through
the thread context meter and lower-left Usage page. The lower-left System Monitor is intentionally
limited to environment health and Tool Guard status.

### Local environment integrations

The voice conversation flow calls local transcription, summarization, and speech endpoints. The system panel calls the d2 Mission Control monitor. The Docker QA stack supplies isolated substitutes for these dependencies. They are deployment integrations, not assumptions embedded in the core event-sourced server.

## Inherited foundation

The fork keeps T3 Code's Node WebSocket server, typed contracts, provider adapters, event-sourced commands/events/projectors, receipt-driven side effects, checkpoints, and web/desktop/mobile clients. It also preserves compatibility-facing names like `T3CODE_HOME`, the `t3code://` scheme and the `~/.t3` folder to avoid breaking users or protocols. The command is `d4research`; only the launcher that the archive install scripts create is still named `t3`.

Research changes must continue to account for:

- web, desktop, and mobile surfaces where the feature is applicable;
- local, remote, Tailscale, and SSH connections;
- Codex, Claude, Cursor, Grok, OpenCode, Junie, and other configured adapters;
- reversible UI states and typed wire contracts;
- performance on long threads and remote connections.

## Current boundaries

- The repository is public and installed from source. The `v0.1.0` GitHub release is source-only, and no `d4research` npm package is published.
- A pipeline executes the scenario the user wrote. It does not guarantee delegation: a pipeline with no `!provider:model` directives runs entirely on the orchestrating model, and a step may resolve in fewer visits than its budget allows.
- Provider handoff carries its context in the receiving message. It does not depend on a memory service.
- Almanac is optional. Without a configured Almanac command, agents have no shared memory store. Providers without the injected d4research MCP toolkit cannot use the `almanac_*` tools.
- Voice and Mission Control require the matching local deployment services.
- Tool Guard is optional and environment-scoped on macOS, Linux, and Windows.
- d4research is not a claim that all inherited T3 user documentation or compatibility identifiers have been renamed.

## Change checklist

When extending the research layer, verify that:

- the user can see, reverse, or recover every lifecycle transition;
- a provider handoff keeps the exact thread ID, route, transcript, branch, and worktree, and cannot start the receiving provider without an attached visible-thread context block;
- displayed provider readiness matches the server's actual configured state;
- claims distinguish suggested work from completed work;
- local integrations fail clearly and do not become undeclared hosted dependencies;
- Tool Guard remains opt-in and provider-native permissions still work without it;
- user-visible behavior is documented under `docs/user/`, internals here, and deployment procedures under `docs/operations/`.
