# Handoff modes and compaction

A provider switch keeps the d4research thread. Only the provider-native session changes: the thread
ID, route, visible transcript, branch, and worktree stay, and no path may create or navigate to
another thread.

[Context handoffs](./context-handoffs.md) covers what the server selects from saved history. This
page covers how the switch is triggered and how the selection is shortened.

## The server owns the transfer

`Orchestrator.ts` prepares a handoff whenever a turn starts on another provider instance, and
`ProviderTurnStartService.ts` delivers it with that turn. Clients send only the user's message and
the target model. Do not attach history on the client as well: the new agent would read it twice, and
the copy would stay in the saved message for good.

On web and desktop, a pick takes effect in one of two ways:

- With no live provider session, the thread's model changes at once.
- With a live session, the pick is staged until the next message, so the running session is not
  replaced by a click. `resolveProviderHandoffForSelection` is the only predicate for this. The
  banner, the released provider lock, and both send paths (`onSend` and the plan follow-up) read it,
  so they cannot disagree.

A staged target can become unavailable before the next message. The banner follows the raw draft
pick, not the composer's substituted selection, so it stays visible as a warning while messages
continue on the current provider. A send that still reaches an unavailable target stops with an
error instead of switching.

## Modes

The mode is applied when the turn is delivered, not when it is prepared, because only then is the
target's remaining context known.

- **Bounded** is the default. Nia and scoped agent tasks always use it.
- **Direct** lifts the history allowance to the model's window. History that still does not fit
  goes through smart compaction.
- **Smart** asks a local judge which messages the next agent needs, keeps those verbatim within the
  budget, and summarizes the rest.

Direct and smart mode first restore the covered history from storage, since preparation has already
shortened it.

Smart compaction must never block a turn. Without a usable judge it writes one summary of the whole
transcript, and without a usable summary it truncates with an omission marker.

## The local judge

`localJudge.ts` reads the probabilities of single-letter answers, so it needs an endpoint that
returns token probabilities. Endpoints that do not return them still work, but every answer then
counts as certain. An answer outside the offered letters is an error, so that callers
fall back instead of acting on it.

The judge and summary endpoints are on the server's own machine by default. The judge endpoints are
configurable, so a non-local address sends conversation text to that address.

## Older messages and clients

Clients used to append a `<handoff_context>` block to the message, and before that wrote a separate
handoff turn. Saved threads still contain both. The parsers in
`packages/shared/src/providerHandoffPrompt.ts` keep them folded behind a **Handed off to …** row on
web and mobile, so removing a parser would expose the raw block in old chats. The block is matched
from the last opening tag backwards, because the client always appended it last; a block that the
user pasted earlier in the text must stay visible.

`POST /api/handoff/prepare` and `POST /api/handoff/compress` also remain for older clients. The
**Context compression** settings and the Research setting **Bypass compression** affect only these
two routes, not automatic handoffs.
