# Messages and context

Give the agent a task in the composer. Add files, quote a previous response, or
include a skill when the task needs more context.

Messages can contain up to 120,000 characters. Longer drafts stay in the composer
so you can shorten them or split them into several messages.

Pasting 32 KiB or more of text adds that fragment as a text-file attachment so
the agent can inspect it without filling the model context. A smaller paste also
becomes an attachment when inserting it would exceed the message limit. On a
hardware keyboard, use `Cmd+Shift+V` on Apple devices or `Ctrl+Shift+V` elsewhere
to keep a large paste editable in the composer instead.

## Formatting

The composer writes Markdown and shows it styled as you type. When your cursor
is on styled text, its Markdown shows instead, such as `**bold**`, and the
markers edit like any other text: delete them to remove the style, or change
`**` to `*` for italic. The style updates when your cursor leaves. To write
plain Markdown with no styling, turn off **Settings → Chat → Rich text
composer**. Lines starting with `- `, `1. `, `- [ ] `, `> `, `# ` or `---`
become lists, task lists, quotes, headings and rules; ` ``` ` followed by Enter
opens a code block. What you typed is what the agent receives, markers and
numbering included, and `#1234` without a space still looks up a pull request.

Some styled text containing or touching literal Markdown characters, such as a
bold `path\` or `2*3`, keeps its styling without showing markers. Use formatting
shortcuts or turn off rich text to edit the formatting of those ranges.

Enter sends. In a list or quote, **Shift+Enter** continues it, and Shift+Enter
on an empty line moves out one level, then leaves it; **Tab** nests a list item
under the one above and **Shift+Tab** moves it back out. In a code block, Enter
starts a new line at the current indentation, **Tab** and **Shift+Tab** indent
the selected lines, and a closing ` ``` ` followed by Enter, or two blank lines
at the end, leave the block. **Backspace** at the start of a code block turns it
back into plain lines. Choose the language in a code block's corner to change
it. Very large code blocks are shown without syntax highlighting.

## Attach files

Attach up to 100 files per message. Each image can be up to 10 MiB, with at most
80 MiB of images in one message. Other files, including videos, can be up to
50 MiB each, subject to the environment's upload support and limit. The agent
receives them on the environment's machine. Provider and model limits still
apply, including images already in the conversation. A video attachment gives
the agent a file path; only [Antigravity](./providers-antigravity.md#skills-and-attachments)
sends supported videos to Gemini models as video.

Paste or drag image files into the composer to attach them. Images are compressed client-side to
the provider's attachment byte limit; files that cannot be decoded or remain too large after
compression are rejected with an explanation.

Pasting a large block of text or dropping a text, source, Markdown, JSON, or log file creates a
collapsed text attachment. Small attachments travel directly with the message. When the complete
request approaches the provider's 120,000-character input limit, d4research first saves the whole
document to the environment's local Memo in 16,000-character chunks. The message then carries a
compact beginning/end preview plus exact `memory_search` tokens that let the agent retrieve only
the pieces it needs. Each Memo-backed document can contain up to 2,000,000 characters.

Memo must confirm the write before the draft can be cleared. Normal sends clear optimistically
during dispatch and restore the draft if the server rejects the turn start; queued sends clear once
the message is waiting in the thread. If local Memo is disabled, unavailable, or times out, the
request stays in the composer and Send becomes available again for a retry. A very large
unsent attachment keeps only a bounded browser-storage preview across a page reload. If the app
asks for the complete source, remove the stale attachment chip and then reattach the file before
sending.

Chunk retrieval works when the selected provider receives d4research's memory tools. Other
providers still see the compact preview, and the full local Memo copy stays available after a
handoff to a provider with `memory_search`. For workspace files the agent can read directly, an
`@` mention remains the simplest unabridged option.

Memo-backed attachments use durable local storage. With the built-in SQLite backend, open
**Settings → Connections → Stored composer documents** to see complete and interrupted writes and
permanently delete one document's Memo rows. The original message and bounded preview remain in the
authoritative transcript, but later agents can no longer retrieve deleted chunks. Deletion is
idempotent, so retrying an already-completed delete is safe.

The external Memo REST contract does not provide list or delete operations. d4research identifies
that effective backend in Settings and directs you to manage retention in the external service
instead of pretending its rows were removed. Switching backends hides the other backend's rows; it
does not delete them. Sequentially reattaching unchanged content with the same name and project
title reuses the committed document; duplicate copies can still arise across simultaneous sends or
after a project rename, and deleting that document removes every copy with its exact document key.

## Upload attachments

Uploads begin when you add an attachment. All uploads must finish before the
message can send. Retry or remove a failed upload. On web and desktop, reloading
before an upload finishes requires you to attach that file again.

You can drag or paste images into the web or desktop composer. On web and desktop, HEIC and HEIF photos are converted to JPEG. Photos selected from the mobile photo library are converted too, and photos over the image limit are resized to fit. On mobile, you can also send files to d4research through another app's system share sheet. On Android, you can drag images from another app into the message input in split screen.

See [images and videos](#images-and-videos-in-messages) for previewing and saving media.

<a id="follow-up-messages"></a>

## Send while the agent is working

On web and desktop, choose **Settings → Chat → Follow-up behavior** to queue
new messages for a later turn or steer the running turn immediately. The setting
applies to this client; already queued messages keep their place. Queued messages
are saved on the server and can be edited or removed before they send.
When Enter sends, `Cmd+Enter` on macOS or `Ctrl+Enter` on Windows and Linux uses
the opposite action: it steers when your default is Queue and queues when your
default is Steer.
If your **Send shortcut** requires `Cmd+Enter` or `Ctrl+Enter`, that shortcut uses
your default follow-up behavior; add **Shift** to use the opposite action. This
applies only to multiline messages when you choose the multiline send option.

Use `Cmd+Shift+Enter` on macOS or `Ctrl+Shift+Enter` on Windows and Linux to send
the oldest queued message as a steer. This leaves the current draft intact and
requires an active turn that supports steering. If that shortcut sends the opposite
action for your draft, move focus outside the composer to steer the queued message. Change
`thread.steerQueuedMessage` in **Settings → Keybindings** to use another shortcut.

Press `Option+Up` on macOS or `Alt+Up` on Windows and Linux with the cursor at the
start of the composer to edit the most recently queued message. Change
`thread.editQueuedMessage` to use another shortcut.

Mobile has the same choice under **Settings → Chat**. While a turn is
running the send button shows which action it will take. Long-press it to use the
other action for a single message. From a hardware keyboard, `Cmd+Return`
(`Ctrl+Return` on Android) uses the other action, or `Cmd+Shift+Return`
(`Ctrl+Shift+Return`) when Return inserts a new line. The button only offers
Steer when the running agent supports it.

## Switching provider mid-chat

Picking a different provider or model in a chat that has already started does not restart anything
on its own. The pick is held, and a banner above the composer reads **Next message hands off to …**.
Send, and that one message goes to the new provider with this chat's context attached. **Cancel
switch** in the banner puts the selection back on the provider the chat is running and clears the
hint. See [Handoff](./concepts.md#handoff).

## Queued follow-ups

On web and desktop, a message sent during a running turn waits as a dashed bubble at the end of the
conversation. **Settings → General → Follow-up behavior** chooses when it goes out. **Wait**, the
default, sends it when the turn ends. **Queue** sends it after the agent's next tool call. **Steer**
sends it into the running turn right away.

The arrow under the bubble sends the message now. The X returns it to the composer. Stop returns
every queued message to the composer. The setting applies to the current client. Muse and Agy
cannot take a message during a turn, so their queued messages always wait for the turn to end.

`Cmd+Shift+Enter` on macOS or `Ctrl+Shift+Enter` on Windows and Linux sends the oldest queued
message now. Change `thread.steerQueuedMessage` in **Settings → Keybindings** to use another
shortcut. The send waits while the agent needs an approval or an answer.

Mobile keeps its own queue and is not affected by this setting.

## Approvals and user input

When the provider asks for approval (a command, an edit) or for user input, the request surfaces as
a panel directly above the composer with approve/reject actions, in addition to the inline
conversation entry. The composer also collects pending context you attach from elsewhere in the
app — terminal selections, preview element annotations, and review comments — and sends them with
the next message.

## Stash

To rename a built-in model on every client, edit the server's `settings.json` in its `userdata`
directory. Add a custom model entry with the built-in model ID and a new name under that provider
instance:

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

## Model defaults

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

On web and desktop, select text within one assistant response and choose
**Cite in composer**. You can add a comment about the quote and write instructions
around it.

Select the quote in a draft or sent message to return to its source. If the source
is unavailable or has changed, the saved quote remains readable.

The chip shows your comment when it has one, or a short quote preview otherwise. Use the pencil
button to add or change the comment. To remove the citation, place the caret beside its chip and
delete it like other inline context. Copying, reloading, and restoring a
[stashed prompt](#prompt-stash) keep each comment
with its quote, and sending tells the agent which words were quoted and which comment you wrote.
The quoted text and comment count toward the message limit.

Mobile displays saved quotes and comments, but does not create citations or
navigate to their sources.

## Recall a sent prompt

Press `ArrowUp` in an empty composer to bring back the last prompt you sent in this thread. Press
`ArrowUp` again to go further back, and `ArrowDown` to come forward. Moving forward past the newest
prompt clears the composer. Recall walks the prompts loaded in the thread. Attachments, terminal
context, and other extras from the original message are not restored, only the text you typed. A
composer that holds an attachment or a picked element does not count as empty.

When the composer has text, the arrow keys move the caret as usual. Recall takes over only while
the text is an unedited recalled prompt, with the caret on the first visual line for `ArrowUp` or
the last visual line for `ArrowDown`, counting wrapped lines. Editing a recalled prompt turns it
into a normal draft.

## Suggested next prompt

Turn on **Suggest next prompt** in Settings > Labs. After a Claude or Codex turn completes, the
empty composer shows a predicted next message. Press `Tab` to fill it in, then edit or send it, or
press `Escape` to dismiss it. Each suggestion is one extra request that reuses the turn's prompt
cache, so it uses a little of your plan's usage. Claude skips suggestions on the first turn of a
thread and near usage limits. Codex needs version 0.165 or later; if T3 Code manages
Codex, update it in Settings > Providers. Codex follows a change to the setting at once; open Claude
threads follow it after they restart. Suggestions show on web and desktop.

## Edit an earlier prompt

On web and desktop, choose **Edit from here** beneath a sent message to rewind
the conversation to before that message. Choose **Revert and keep changes** to
leave workspace files as they are, or **Revert files too** to put the workspace back
to its checkpoint from before that message. That also undoes edits you made yourself.
File restore is only offered for threads running in a worktree, and it is
refused when another thread or agent session also uses that directory, a folder
inside it, or a folder that contains it, since
restoring would erase their changes. A thread that works in the project directory
rewinds the conversation only. The selected prompt and its attachments return to the composer for editing and
resending. Any unsent draft stays above the restored prompt.

This removes the selected message and later conversation from the active thread
and provider history. It does not undo external actions or separate provider
memory. The action is available only when the provider supports rewind.

## Prompt stash

On web and desktop, press `Cmd+S` (macOS) or `Ctrl+S` (Windows, Linux) to save
the current prompt and its attachments. Wait for uploads to finish first.
In an empty composer, the same shortcut restores a single stash or opens the
stash menu when there are several.

Stashes with uploaded files must be restored in their original environment.
Files are retained for 24 hours. After an upload expires, restore the prompt,
then use **Attach again** or remove the missing file before sending.

## Voice input on web and desktop

Use the composer's microphone or `mod+shift+d` to dictate into your draft. Audio
is transcribed on an environment you choose in **Settings → Voice**; nothing is
sent until you choose one. See [Voice input](./voice-input.md).

## Voice input on mobile

Use the composer's microphone to record, then confirm to transcribe. Text is
inserted where your selection was when recording started, ready for you to review
and edit before sending.

By default, audio stays on the phone. Local transcription needs a supported iPhone
with iOS 26 or later, or Android 12 or later with compatible Google speech services.
To use a paired environment instead, open **Settings → Voice → Transcribe on**,
choose the environment, and confirm. Finished recordings go only to that environment,
even when a draft belongs to another one. This also works on phones without local
speech recognition. If the chosen environment disconnects, dictation stops; it never
switches hosts. Choose **This device** to revoke access and discard pending audio.
For [cloud dictation](./voice-input.md#choose-where-audio-goes), open **Cloud providers**
under the environment in **Settings → Voice** and confirm which provider may receive recordings.
On Android, keep d4research open while recording and transcribing.

On-device dictation may need a network connection to download a speech model the
first time. After that it works offline for that language. iPhone dictates in the
first of your preferred languages (**Settings → General → Language & Region**)
that Apple’s speech model supports. If none is supported, it tries the app’s
language. Android transcribes on the device while you
record and finishes after you stop. Recordings can be up to five
minutes long. Canceling or an audio interruption discards the recording and
preserves your existing draft. Navigating to another screen keeps dictation active;
use the floating controls to finish or cancel. While recording, the screen stays
awake; it can sleep normally once recording stops.

Choose a preferred order in **Settings → Voice**. Voice input requests the first
connected microphone in the list. The list mixes kinds (built-in, other wired, other
Bluetooth, and CarPlay on iOS) with wired and Bluetooth devices you have dictated
with, listed by name. Drag to rank them together:
for example, put **Other Bluetooth** above your AirPods so a new headset is preferred
while the AirPods microphone stays low. By default, CarPlay comes after the built-in
microphone on iOS. Swipe a device left to forget it. Android may use another input
when the preferred microphone cannot be routed. Devices with the same name may share
a saved preference, but simultaneous same-name inputs remain separately selectable.

d4research deletes the temporary recording from your phone after transcription or
cancellation. The transcript stays in your draft until you send the message to the agent.

## Tidy a draft on iPhone and iPad

On devices with Apple Intelligence and iOS 26 or later, turn on **Settings →
Keyboard → Tidy button**. The composer shows a wand button. It fixes typos,
grammar, and dictation filler using Apple's on-device model, so your draft never
leaves the device for this step. The tidied text replaces your draft so you can
review it before sending. Until you edit it, tap the button again to undo.

Code, file paths, URLs, mentions, skills, and attached context are kept exactly
as written. If a rewrite would change any of them, your draft stays as it was.
Drafts longer than 4,000 characters cannot be tidied.

## Queued messages

On web and desktop, the composer shows **Interrupt** while the agent is working and the draft is
empty. Adding text or attachments replaces it with a send button for the action selected in [Follow-up behavior](#send-while-the-agent-is-working): a queue icon for Queue or a steer arrow for Steer. Click it or press your send shortcut to use that action. Hold `Cmd` on macOS or `Ctrl` on
Windows and Linux to switch the button to the opposite action, then click, or use the opposite-action
shortcut described above.

On web and desktop, queued messages appear at the end of the thread as dashed messages that have
not been sent yet. On mobile they appear above the composer. Each shows its text and any attached
images. **Send now** sends a message right away, into the running turn if there is one. You can
also edit or remove it.

If you stop the agent, or if the server restarts, queued messages keep their order and are held.
Press **Resume** in an empty composer, or **Resume queue** in the mobile queue sheet, to continue. **Resume** also continues a stopped
run or one that hit a usage limit, even with nothing queued. Sending a new message also resumes the queue, unless it steers a turn that is already
running. You can edit or remove held messages without starting them.

The pencil on a queued message opens it in the composer for editing. The original message
stays in the queue until you save, and it is highlighted while you edit. The message's
attachments appear above the text with a remove control, and new images can be added the usual way.
The checkmark saves the queued message in place; **Cancel** next to it leaves it unchanged. Whatever
you had typed in the composer before starting the edit is restored afterwards. If the queued
message starts or is removed while you are editing, the edit ends: changed content moves into the
composer when it is empty, and is discarded otherwise.

## Commands and skills

Type `/` for commands or `$` to add a skill from the selected environment and
provider. On mobile, both are also available before starting a thread on
**New task**.

The slash menu also includes skills unless you turn off **Settings → Chat →
Show skills in slash menu**, under Advanced. Only skills enabled for the provider are listed.

After adding or changing skills, plugins, or MCP servers, use **Restart agent
session** in the command palette on web and desktop. The conversation continues;
your next message starts the agent again with the new setup.

Provider commands must start the message to run. d4research commands such as
`/model` and `/plan`, and skill mentions, work on any line.

Send `/compact` in an existing conversation to reduce context usage when the
provider supports it.

Send `/clear` on its own, or pick it from the slash menu, to start a fresh session
in the same thread. Your next message goes to a new provider session that doesn't see the
earlier messages, and the thread marks where it began with **New session**.
Earlier messages and diffs stay in the thread. Dismiss the notice above the
composer to keep the current session instead.

On web and desktop, turn on **Context window** in **Settings → Appearance →
Thread details** to see context usage in the thread details card. It appears
once the provider reports usage.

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

With Codex and Claude, send `/goal` followed by what "done" means, for example
`/goal all tests in packages/api pass`. The agent keeps working across turns
until it judges the goal met. The thread shows **Goal** while it works, and a
line at the end of the thread (above the composer on mobile) shows the goal and
its progress.

- `/goal` alone shows the current goal. `/goal clear` removes it.
- Codex also supports `/goal pause` and `/goal resume`. Stopping a Codex goal
  pauses it, and so does Codex ending its work without meeting the goal.
- Stopping Claude ends the current turn, but the goal stays set. Claude checks it
  again at the end of your next message.
- Sending a new goal, or `/goal resume`, while the agent works stops the current
  turn and starts the goal, unless you queue it. `/goal clear` and `/goal pause`
  stop the turn only when it is working on the goal. Other goal commands wait for
  the turn to end.

## Context in your message

Context you attach lands where your cursor is, as a chip inside your text: a terminal excerpt,
a review comment from a diff or file, a preview annotation, or a file. You can type before and
after a chip, move it by cutting and pasting, and delete it like a character. Hover a chip for
its brief details. Select a terminal excerpt to open its captured output, or select a review
comment, picked element, or preview annotation to open its full details. Chips read as "Terminal
excerpt, Terminal 1 lines 3-4" and similar to screen readers.

A pull request appears as its icon and number. Its color reflects whether it was open, draft,
merged, or closed when it was attached. Select it to inspect the captured title and branches,
then choose **Open pull request** to visit the pull request. On web and desktop, type `#` to browse the newest
pull requests in the current project's repository. Pull requests linked to the thread are included
from any repository and listed first, after any exact number match. Continue typing digits to filter the recent list
by any part of its pull request numbers. A complete number is also resolved directly, even when that
pull request is older than the recent list. Type a single word after `#` to search pull requests in
the repository by text. Choose a result to insert it as a chip.

Another thread can be context too. Type `@` followed by part of its title to pick one from
the same server, or from a machine it links to while the Linked environments beta is on; those
show the machine's name. On web and desktop you can also drag a thread out of the sidebar and
drop it on the composer; a multi-selection drops together. On any client, **Copy thread** copies a
link to the thread that pastes into a composer as its chip. The chip shows the thread's
current title and opens it when selected. Your prompt only carries a reference: the agent reads the thread's
history on demand, rather than embedding the full transcript in your prompt. Attaching a
thread does not change it, and the agent cannot send messages to it unless you ask.

A thread from a linked machine, picked, pasted or dropped, stays a reference that the agent reads
on that machine. A pasted link to a thread on any other machine stays a link. Dropping a thread
from any other environment attaches a saved transcript file. The source
environment must be connected and up to date. The transcript includes the visible history and
saved text context at the time of the drop; later messages and the contents of attached files
are not copied. The agent can read the saved transcript after the source disconnects. Normal
file attachment limits apply.

Type `@` and part of a model or provider name, such as `@opus`, to name that model for the
agent, for example when delegating. It does not change the thread's model. Join words with
`:`, `/` or `-`, as in `@opus:opencode`.

Images keep their thumbnail shelf above the text and also get a chip at your cursor, so you can
say exactly which image you mean. Deleting an image chip leaves the image on the shelf; removing
the thumbnail asks first when the image is still mentioned in your text, then removes both. Files
exist only as chips: deleting a file's last chip removes the file from the message.

Copy text that holds chips and paste it into another draft, in the same thread or another one,
and the chips come along with what they point to. Images and files are fetched again from the
environment they came from; while that happens the chip shows a dashed outline, and if it cannot
complete d4research tells you and leaves the chip for you to remove or replace. A chip whose
context is no longer available shows the same dashed outline; hover it for what to do.

Copying a message with the copy button, or copying text out of it, gives other apps readable
Markdown with a link in place of each chip. Older messages that were sent before chips still
show their context. Stashing a prompt keeps its chips and what they point to; restoring brings
them back.

On mobile, tap a chip to inspect its content. File references open the current file; attached
files show the copy that was attached to the message.

## Attached files

Select a file chip in your draft or a sent message to preview it. Code and JSON use syntax
highlighting; Markdown, HTML, CSV, and TSV offer rendered and raw views. Audio files have
playback controls. Large text files show a limited preview; save the file to read it in full.

On web and desktop, files open beside the conversation with the same controls as a workspace
file: a header row with the view toggle, **Copy contents** and **Save file**. On mobile, documents
open in the same file screen as workspace files; its menu holds **Copy contents**, **Save or
share** and **Open in file viewer**. Pictures, videos and PDFs keep their native viewers, and
other document formats such as Word or Pages open in the device's own viewer when it has one.
If nothing on the device can show a format, save or share it to open it elsewhere. A ZIP up to
50 MB opens as a folder list on every surface; on mobile, select a file inside it to preview,
save, or add it to chat.

## Images and videos in messages

Select an image or video attachment or link to preview it. Playback support depends
on your browser or device; save an unsupported video to open it in another app.

On web and desktop, right-click media to save it or copy its path or URL. On mobile,
touch and hold an image or video thumbnail and choose **Save or share**. On iOS,
return to the thumbnail to open this menu after watching a full-screen video.

File links refer to the environment's machine, including when you connect remotely.
Previews use the original file, even outside the workspace. Moving or deleting it
can break the preview, so save a copy if you need to keep it.

## Files outside the workspace

Follow an agent's file link to read a report or other file outside the workspace.
These files open read-only. An HTML file outside the workspace cannot load scripts,
styles, or images from neighboring files.

## HTML and PDF files in the file viewer

On web and desktop, HTML and PDF files open as rendered pages. Switch an HTML
file to source view to read its markup; a link to a specific line opens source
automatically. HTML previews cannot access your d4research session.

The file viewer recognizes images, HTML, and PDF files by their filename extension,
including filenames or folders containing `#` or `?`.

On mobile, select a PDF attachment or link to open it. iOS uses the native viewer;
Android opens a compatible installed file viewer.

## Local development on iPhone and iPad

Open **Settings → On this device → Local development** to work without a d4 server.
Import text files or create files in the workspace, then save your edits before asking
the model for changes. Review each proposal before applying it. Export the workspace
to keep a copy of its files and conversation.

Choose Apple Intelligence on a supported device with iOS 26 or later, or import a small
GGUF model compatible with the bundled runtime. Bonsai 2 requires PrismML's custom
runtime and is not supported in this build. Models run on the device unless you select
**Cloud API — optional** and configure an HTTPS OpenAI-compatible endpoint. Cloud mode
sends the task, conversation, file names, and selected file to that endpoint. API keys
are stored in this device's Keychain; there is no automatic cloud fallback.

JavaScript scratch tests run the editor's contents with `console.log` and
`assert(condition, message)`. They have a two-second limit and no imports, dependencies,
or network access. Shell commands, package installation, and native builds still need
a development machine. New conversation clears the conversation and keeps the files;
export first if you want to keep the conversation.
