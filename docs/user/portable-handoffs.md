# Context in portable handoffs

When you switch providers mid-thread, continue after a portable restart, or fork a thread the provider cannot resume natively, d4research transfers a budgeted selection of conversation history to the new provider session.

## What transfers

- By default, short conversations transfer intact.
- Longer conversations prioritize the original request, recent user/assistant turns (including partial work from interrupted turns), and key activity like command outcomes.
- Your new prompt is never shortened to make history fit.
- Codex receives historical messages directly when supported; other providers receive attributed conversation context.
- Reasoning traces, raw tool-call state, and attachments are not copied.
- Omitted history is referenced so the agent can retrieve saved messages on demand using d4research's thread-reading tool. Still, repeat any critical constraint in your next message if you want to be sure.

## Choose a handoff mode

In **Settings → General → Handoff → Automatic handoff** on web or desktop, choose how provider switches transfer context:

- **Bounded history** keeps the default selection described above.
- **Direct (no compaction)** transfers the covered historical text intact when it fits the new
  model's context window. History that does not fit goes through smart compaction. Provider
  reasoning, native tool state, and attachments still do not transfer.
- **Smart compaction** uses local models to judge context against your current request. It keeps
  essential messages verbatim where space allows, summarizes useful background, and drops filler.
  Your visible thread stays unchanged, and retrieval references remain available.

Smart mode uses Bonsai by default. You can configure a separate local judge model and an
OpenAI-compatible endpoint, plus an optional second local judge. Set both the second model and
endpoint to enable it; when the judges disagree, the higher importance score wins. These endpoints
run on the server's machine, including when you connect from a phone or tablet.

If judging fails, smart mode tries a local summary. If summarization also fails, it falls back to
bounded text with an omission marker. Model output can miss details; repeat critical constraints
in your current request. Short histories that fit the output limit need no model call.

## Context limits and configuration

If the target session doesn't have enough context room, d4research automatically starts a fresh provider session with a bounded history selection and sends your request—no manual `/compact` needed. If your request and attachments alone exceed the model's window, shorten the message or choose a larger-context model.

- **History budget**: Operators can set `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` (default `16000`, range `1024`–`64000`) to adjust the initial history allowance. Direct mode bypasses this allowance while keeping the transfer ceiling and model capacity checks. Imported history has a separate 64,000-byte ceiling.
- **Fallback estimates**: When a model doesn't report capacity, d4research assumes a 128,000-token window, reserves at least 16,000 tokens (or 25%) for instructions/tools/work, and estimates 1 token per 4 UTF-8 bytes of history, 8,192 tokens per image, and 4,096 tokens per other attachment.
- **Model changes**: Changing models or context-window options keeps reported usage for the same native conversation, while refreshing model-specific limits and discarding stale compaction thresholds.
- Running background work stays intact during recovery—let it finish or stop it before retrying a handoff.
