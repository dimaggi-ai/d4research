# Messages and context

Use the composer to send prompts, attach files, reference threads or pull requests, invoke skills, and steer or queue follow-ups.

## Limits and large pastes

- **Message length**: Up to 120,000 characters.
- **Large pastes**: On web and desktop, pasting 2,000 to 90,000 characters creates a card that you can review or remove, up to 8 per message. Longer pastes become a text-file attachment. On mobile, pastes of 32 KiB or more become a text-file attachment. Use `Cmd+Shift+V` (Apple) or `Ctrl+Shift+V` (Windows/Linux) to paste inline instead.

## Formatting

The composer renders Markdown live as you type and reveals raw markers when your cursor enters styled text. The agent receives the exact Markdown you typed.

- Disable live styling, list continuation and nesting, and wrapping of selected text in **Settings → Chat → Rich text composer**.
- Standard Markdown triggers (`- `, `1. `, `- [ ] `, `> `, `# `, `---`, and ` ``` ` + Enter) create lists, quotes, headings, rules, and code blocks.
- In lists/quotes, `Shift+Enter` continues (or exits on an empty line), and `Tab` / `Shift+Tab` indents or outdents.
- In code blocks, `Enter` keeps indentation, `Tab` / `Shift+Tab` indents selected lines, and closing ` ``` ` + Enter (or two blank lines) exits the block.

## Attach files

Attach up to **100 files** per message:

- **Images**: Up to 10 MiB each, 80 MiB total per message. HEIC/HEIF photos are converted to JPEG, and oversized photos are resized automatically.
- **Other files (including videos)**: Up to 50 MiB each (subject to environment limits). On web and desktop, you can attach files up to 2 GiB each on this computer or over a direct LAN or Tailscale connection. Video attachments pass a file path. Only [Antigravity](./providers-antigravity.md#skills-and-attachments) sends supported videos natively to Gemini models.

Files upload to the environment's machine as soon as you attach them, and all uploads must finish before sending. Retry or remove a failed upload. Provider and model limits still apply, including images already in the conversation.

- **Web and desktop**: Drag, paste, or pick files. Reloading before an upload finishes requires re-attaching.
- **Mobile**: Pick files, share into d4research via the system share sheet, or drag images in Android split screen.

Images are compressed client-side to the provider's attachment byte limit; files that cannot be
decoded or remain too large after compression are rejected with an explanation. Dropping a text,
source, Markdown, JSON, or log file creates a collapsed text attachment that travels with the
message. For workspace files the agent can read directly, an `@` mention remains the simplest
unabridged option.

In the desktop app, when the thread's environment runs on this computer, drag a
folder onto the composer or choose **Folder…** from the attach button to add its
path. Nothing is uploaded, so there is no size limit; the agent reads the folder
in place.

See [images and videos](#images-and-videos-in-messages) for previewing and saving media.

<a id="follow-up-messages"></a>

## Send while the agent is working

Choose your default follow-up behavior in **Settings → Chat → Follow-up behavior** (per client).
See [Queued follow-ups](#queued-follow-ups) for **Wait**, **Queue**, and **Steer**.

Shortcuts while a turn is running:

- **Opposite action**: `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) uses the non-default action. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`. On mobile, long-press the send button or use `Cmd/Ctrl+Return` on a hardware keyboard.
- **Send oldest queued message now**: `Ctrl+Enter` sends the first queued message immediately outside the terminal and other text inputs (including while typing in the composer on macOS, or when the composer is empty on Windows/Linux). `Cmd+Shift+Enter` (macOS) or `Ctrl+Shift+Enter` (Windows/Linux) works from anywhere outside the terminal, including while typing in the composer. Remap `thread.steerQueuedMessage` in **Settings → Keybindings**.
- **Edit most recently queued message**: `Option+Up` (macOS) or `Alt+Up` (Windows/Linux) at the start of the composer (`thread.editQueuedMessage`).

Slash commands (such as `/compact` or `/context`) wait for the current turn to finish rather than steering into it. [Goal](#goals) commands are the exception.

## Switching provider mid-chat

Picking a different provider or model in a chat that has already started does not restart anything
on its own. The pick is held, and a banner above the composer reads **Next message hands off to …**.
Send, and that one message goes to the new provider with this chat's context attached. **Cancel
switch** in the banner puts the selection back on the provider the chat is running and clears the
hint. See [Handoff](./concepts.md#handoff).

## Queued follow-ups

On web and desktop, a message sent during a running turn waits as a dashed bubble at the end of the
conversation. **Settings → Chat → Follow-up behavior** chooses when it goes out. **Wait**, the
default, sends it when the turn ends. **Queue** sends it after the agent's next tool call. **Steer**
sends it into the running turn right away.

The arrow under the bubble sends the message now. The X returns it to the composer. Stop returns
every queued message to the composer. The setting applies to the current client. Muse and Agy
cannot take a message during a turn, so their queued messages always wait for the turn to end.
The send-now shortcut waits while the agent needs an approval or an answer.

Mobile keeps its own queue and is not affected by this setting.

## Queue messages offline on mobile

Mobile keeps local copies of draft attachments so you can preview them and queue messages offline. Uploads resume on reconnect, and drafts and queued messages survive app restarts.

## Approvals and user input

When the provider asks for approval (a command, an edit) or for user input, the request surfaces as
a panel directly above the composer with approve/reject actions, in addition to the inline
conversation entry. The composer also collects pending context you attach from elsewhere in the
app — terminal selections, preview element annotations, and review comments — and sends them with
the next message.

## Custom models and defaults

- **Remembered defaults**: d4research remembers your last provider, model, and options for new threads. A project's configured model overrides this. Leaving reasoning level or service tier unset uses the provider's default.
- **Custom models**: Add unlisted models in **Settings → Providers → Models** (web and desktop; not supported for Antigravity, which uses its account catalog).
- **Rename a built-in model across all clients**: Add an entry in the server's `userdata/settings.json`:

```json
{
  "providerInstances": {
    "codex": {
      "driver": "codex",
      "config": { "customModels": [{ "slug": "gpt-5.5", "name": "Team GPT" }] }
    }
  }
}
```

## Ask another model one question

Open a message with `!provider:model` and that one message is answered by the model you named,
inside this chat:

```
!codex:gpt-5.6-sol explain this stack trace
```

The `!` menu completes the target in two steps — provider first, then its models — and only opens at
the very start of a message, so `!` in ordinary prose stays ordinary prose. If the target does not
resolve to a ready provider and model, Send says so and keeps your draft.

What this does and does not do:

- The chat's own model does not change, and no session is restarted or forked. The next message goes
  back to the model the chat was already using.
- The delegate answers once. It reads, it does not write: file changes and commands are declined for
  it, so it cannot touch your worktree.
- Images and files attached to the message go to the delegate too.
- Delegation budgets apply. It is the same bounded delegation a pipeline step uses, drawing on the
  same per-turn ceiling.
- The answer is labeled with the provider and model that actually ran. When that differs from what
  you typed — you wrote `!claude:fable` and `claude-fable-5` answered — the label shows both.
- One at a time per chat. Sending a second delegation while one is running is refused rather than
  quietly replacing it.
- Nothing is hidden. The message stays exactly as you typed it, and stopping the chat stops the
  delegation.

If you have a provider switch staged, a delegation does not consume it: the banner says the handoff
waits for your next normal message, and the switch happens then.

## Pipeline triggers

Two triggers start a pipeline, and both only have an effect at the very start of a message:

| Trigger            | Starts                                 |
| ------------------ | -------------------------------------- |
| `!research:<name>` | A research pipeline, in its own thread |
| `!dev:<name>`      | A dev pipeline, in this thread         |

The **telescope** button inserts `!research:` with the scenario selected in Settings already
filled in; the **Build** control does the same for `!dev:`. Drop the `:<name>` to run whichever
scenario is selected in Settings. Switching one trigger for the other replaces it rather than
stacking both.

See [Research workflows](./research-workflows.md).

## Access and interaction modes

The controls beside the composer set the thread's access mode (see
[Permission modes](./permission-modes.md)) and the interaction mode (**Default** or **Plan**). On
narrow layouts they collapse into one compact controls menu.

## Quote an assistant response

- **Web and desktop**: Select text in an assistant message or an expanded proposed plan and click **Cite** in the toolbar next to the selection. Click the pencil on the chip to add or edit a comment; click the chip to jump back to the source.
- **Mobile**: Long-press an assistant response or proposed plan, select text, and tap **Cite**. Tap a quote chip to edit its comment, remove it, or jump to the source.

Quoted text and comments count toward the message length limit and are preserved across copy/paste and [stashed prompts](#prompt-stash).

## Recall a sent prompt

On web and desktop, press `ArrowUp` in an empty composer to recall earlier prompts in the thread. Older prompts load as you reach them. Press `ArrowDown` to move forward. Recall restores prompt text along with thread and machine mentions. Editing a recalled prompt turns it into a normal draft.

## Suggested next prompt

After a turn completes, the empty composer shows a predicted next message (tab complete) for providers that support it. It is on by default. Turn it off in **Settings → Threads → Suggest next prompt** (web and desktop). Each environment keeps its own setting.

- Press `Tab` or `Right Arrow` to accept or `Escape` to dismiss. On mobile, type a space in the empty composer to accept.
- Each suggestion uses one cached request against your plan's usage. Predictions never run tools.
- Open threads may need a restart to pick up a change to the setting. Codex needs CLI version 0.165+ (update in **Settings → Providers**).

## Edit an earlier prompt

On web and desktop, select **Edit from here** under a sent message to rewind the conversation to before that message and return it to the composer:

- **Revert and keep changes**: Rewinds the conversation only.
- **Revert files too**: Restores workspace files to the checkpoint before that message (including your own edits). Only available for worktree threads when no other thread or active session shares that directory.

Rewinding removes later messages from the active thread and provider history (requires provider rewind support), but cannot undo external actions or separate provider memory.

## Tidy a draft on iPhone and iPad

On devices with Apple Intelligence and iOS 26 or later, turn on **Settings →
Keyboard → Tidy button**. The composer shows a wand button. It fixes typos,
grammar, and dictation filler using Apple's on-device model, so your draft never
leaves the device for this step. The tidied text replaces your draft so you can
review it before sending. Until you edit it, tap the button again to undo.

Code, file paths, URLs, mentions, skills, and attached context are kept exactly
as written. If a rewrite would change any of them, your draft stays as it was.
Drafts longer than 4,000 characters cannot be tidied.

## Prompt stash

On web and desktop, press `Cmd+S` (macOS) or `Ctrl+S` (Windows/Linux) to stash the current draft and its attachments (wait for uploads to finish first). Press the same shortcut in an empty composer to restore the stash (or open the stash menu if you have multiple).

- Holds up to 100 prompts in browser storage; stashes are never auto-deleted.
- Stashes with uploaded files must be restored in their original environment. Uploads expire after 24 hours; use **Attach again** or remove expired files before sending.

## Read replies aloud

Choose a speech provider in **Settings → Voice → Read aloud**, then use **Read aloud**
beside a completed assistant reply. Select it again to stop playback. Leaving the
thread stops it; on mobile, screens opened over the thread, such as a file preview, keep it
reading. Code blocks are skipped by default.

The paragraph and the word being read are highlighted, and the thread scrolls along until
you scroll away. The highlighted word is an estimate unless you download **Word timing** (about 200 MB) in
**Settings → Voice → Read aloud**. With it, your environment lines the reply's words up with the
audio, and reading picked up at a word starts right on it rather than at its sentence. Words not
written in the Latin alphabet are still estimated.

While a reply is read, a small player above the composer pauses, stops, and changes the speed,
and brings you back to the word being read after you scroll away. Click or tap any word in the
reply to continue reading from it. You can also select text in a reply and choose **Read from
here**.

System voices run on your device. d4research doesn't offer hosted read-aloud services.

**Local model** reads replies on your selected environment, so the text never leaves it.
Download a model once from the same settings page, where you can search models and filter them by
language. The list starts filtered to your language, so clear the filter to see every model.
Kokoro (about 220 MB) is the default, with natural English voices plus Spanish, French, Hindi,
Italian, and Portuguese. Qwen3-TTS 1.7B (about 2.8 GB) sounds the most natural and reads numbers
and units best in ten languages, but needs a GPU and about 7 GB of memory; Qwen3-TTS 0.6B (about
2 GB) is close behind and lighter. Tiny models such as Kale TTS, Piper, Kitten TTS Mini, and
Pocket TTS stay fast without a GPU, while the largest need a GPU and several gigabytes of memory.
Models with recorded voices imitate speakers from LibriTTS-R audiobook recordings. A few models
are licensed for non-commercial use only, and their descriptions say so. Like dictation models,
they reuse a copy already in the Hugging Face cache, and on web or desktop you can paste the path
of a copy elsewhere and choose **Use existing**. Local models use the GPU through Metal on Apple silicon Macs and Vulkan on Windows
and Linux, and run on macOS, Windows, and Linux with glibc 2.28 or newer.

On mobile, **Background playback** allows speech to continue while the app is in the background.

## Voice input

Dictate into the composer with the microphone button or `mod+shift+d` (web and desktop). Audio stays on-device or goes only to an environment/provider you explicitly choose in **Settings → Voice**. See [Voice input](./voice-input.md) for setup, mobile dictation, and microphone priority.

## Queued messages

Queued messages appear at the end of the thread (web/desktop) or above the composer (mobile). From a queued message you can:

- **Send now**: Injects it immediately into a running turn (or moves a slash command to the front of the queue).
- **Edit**: Opens the message and its attachments in the composer without losing your existing draft.
- **Remove**: Cancels the queued message.

If you stop the agent or the server restarts, queued messages pause in order. Click **Resume** in an empty composer, **Resume queue** in the mobile queue sheet, or send a new message to continue. When the provider supports native continuation, **Resume** continues without sending a new prompt.

On web and desktop, the composer shows **Interrupt** while the agent is working and the draft is
empty. Adding text or attachments replaces it with a send button for the action selected in
[Follow-up behavior](#send-while-the-agent-is-working). Hold `Cmd` on macOS or `Ctrl` on Windows and
Linux to switch the button to the opposite action.

## Commands and skills

Type `/` for commands or `$` for skills from the selected environment and provider.

Type `:skill-name` to use the same skill picker as a text expander on web, desktop, or mobile. Choosing a local skill inserts its instructions into your draft, without the YAML metadata. Edit or remove the text before sending; the skill file stays available for reuse. Unreadable or truncated files leave your draft unchanged. Remote-only skills still use `$` invocation.

- Skills also appear in the `/` menu unless you disable **Settings → Chat → Show skills in slash menu** (under Advanced).
- Provider commands must start the message. `/model`, `/plan`, `/default`, and `$` skills work on any line.
- `/fork` opens a new thread with the conversation through the last completed agent reply.
- `/compact` reduces context usage when supported by the provider.
- `/clear` starts a fresh provider session in the same thread (earlier messages and diffs stay visible above a **New session** divider).
- After adding or changing skills, plugins, or MCP servers, run **Restart agent session** from the command palette so your next message picks up the new config.
- Turn on **Settings → Appearance → Thread details → Context window** to view reported context usage. For automatic idle compaction on Claude, see [compact long conversations](./providers-claude.md#compact-long-conversations).

### Compact sessions automatically

In **Settings → Providers → Automatic compaction**, enable automatic compaction and choose a
context token threshold and idle timeout. Defaults are **300,000 tokens** and **5 minutes**,
with automatic compaction switched off. Select a project above the settings to override
individual values. Each setting's indicator shows its source and the projects overriding it;
reset a project value to inherit the global default. Native mobile has the same section under
**Maintenance**, including the source of each value.

**Allow background work to continue** is on by default. Claude and Codex can compact between
parent replies while native background commands and provider subagents keep running; Claude
monitors can continue too. The timeout starts when the last parent reply finishes. Background
output does not reset it, but a new parent reply does. Turn this option off to wait for all work
to finish before starting the timeout. It can also be overridden per project.

Active parent turns, queued messages, pending questions, other unfinished tools, and
Delegated tasks still prevent compaction. Sessions without reported context usage,
archived, settled, snoozed, failed, interrupted, and native child threads are skipped. Reading
the conversation does not reset the timer. A compaction never triggers another compaction
without a new conversation turn. The server must remain running; the client can be closed.
After a provider usage limit, automatic compaction waits for a new successful agent turn with
results after the reset. The idle timeout starts from that completed work; the reset time alone
does not trigger compaction.

Compaction uses the provider's normal operation and can consume provider usage.

## Goals

With Codex, Claude, and OpenCode 2.2.5+, send `/goal <criteria>` (for example, `/goal all tests in packages/api pass`) so the agent keeps working across turns until the goal is met.

- `/goal` shows the current goal; `/goal clear` removes it.
- Codex and OpenCode support `/goal pause` and `/goal resume` (stopping pauses the goal).
- On Claude, stopping ends the current turn but keeps the goal active for your next message.
- Sending a new goal or `/goal resume` while working interrupts the current turn unless queued; `/goal clear` and `/goal pause` interrupt only when the agent is actively working on the goal.

## Context in your message

Attached context—files, terminal excerpts, diff/file review comments, preview annotations, pull requests, and threads—appears as inline chips at your cursor. Click a chip to inspect or open its source; copy/paste and [Prompt stash](#prompt-stash) preserve chips across drafts.

- **Pull requests (`#`)**: On web and desktop, type `#` to browse recent PRs in the current repository (linked PRs appear first), type digits to match by number, or type a word to search by text.
- **Threads (`@`)**: Type `@` and part of a thread title to reference a thread on the same server (or on a linked machine when Linked environments is enabled). You can also drag threads from the sidebar onto the composer, or paste a copied thread link. The prompt carries only a reference—the agent reads the thread on demand. Dropping a thread from an unlinked environment attaches a snapshot transcript file instead.
- **Projects (`@`)**: Type `@` and part of a project name to insert its folder path. Projects on the thread's machine appear with their full paths, even outside the current workspace. This references the project folder without changing the thread's workspace; the agent's file access permissions still apply.
- **Models (`@`)**: Type `@` and part of a model or provider name (e.g. `@opus` or `@opus:opencode`) to reference a model in your prompt (such as for delegation) without changing the thread's model.
- **Images vs. files**: Images keep a thumbnail shelf above the composer plus optional inline chips; files live only as inline chips (deleting the last chip removes the file).

## Attached files

Select any file chip in a draft or sent message to preview it (syntax-highlighted code/JSON, rendered/raw Markdown/HTML/CSV/TSV, audio playback, and ZIP folder browsing). Select **Load anyway** when a remote attachment exceeds the preview download limit.

When a preview asks for a file password, enter it and select **Unlock**. d4research uses the password on your device. Web and desktop can unlock supported PDF, ZIP, Office, and OpenDocument files. The mobile app can unlock ZIP attachments, and Android can unlock PDFs. Ebooks protected by DRM need a compatible reader.

## Images and videos in messages

Select an image or video attachment or link to preview it.

- **Web and desktop**: Right-click media to save it or copy its path/URL.
- **Desktop**: Right-click media or any file link and choose **Copy file** to paste the file itself into Finder, Explorer, or another app. A file on a remote environment is downloaded first. On Linux with Wayland, return to d4research if you switched away during the download; the copy finishes then.
- **Mobile**: Long-press a thumbnail and choose **Save or share**.

File links point to the file on the environment's machine, so moving or deleting the original breaks the preview—save a copy if you need to keep it.

## Files outside the workspace

Following an agent's file link to a file outside the workspace opens it read-only. External HTML files cannot load neighboring scripts, styles, or images.

## HTML and PDF files in the file viewer

On web and desktop, HTML and PDF files open rendered (HTML previews are sandboxed from your d4research session; line-specific HTML links open source view). On mobile, PDFs open in the native iOS viewer or an installed Android viewer.
