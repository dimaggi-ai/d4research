# Settings

Settings open from the sidebar. A search box at the top of the settings sidebar
(`apps/web/src/components/settings/settingsSearch.ts`) finds individual controls across every page
and jumps straight to them.

| Page               | What it configures                                                                                                                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **General**        | Thread defaults (new-thread behavior, start-from-origin, add-project location), assistant output delivery, confirmations, auto-open task panel, provider update checks, text generation model, **Handoff → Context compression**, and the d4research Tool Guard lifecycle (Agent permissions) |
| **Appearance**     | Theme, glass opacity, environment identification, fonts (interface, prompt, code, terminal — size and family), font smoothing, word wrap, project grouping, time format, diff whitespace                                                                                                      |
| **Keybindings**    | Rebindable commands, including thread and model-picker jump keys; see [Keyboard shortcuts](./keybindings.md)                                                                                                                                                                                  |
| **Providers**      | Provider instances: driver, binary path, config directory, environment variables (with sensitive values stored server-side), accent colors, models, the Ollama preset for Claude, enable/disable, auth status, and update checks                                                              |
| **Source control** | GitHub / GitLab / Azure DevOps integrations and PR/MR writing preferences; see [Source control](./source-control.md)                                                                                                                                                                          |
| **Connections**    | Remote environments, pairing, version-skew warnings and server updates, Local Memo backend selection, and built-in composer-document storage controls                                                                                                                                         |
| **Tool Guard**     | The active Tool Guard policy: rule cards, and a full rule editor once the managed integration is installed; see [Tool Guard](./tool-guard.md)                                                                                                                                                 |
| **Beta**           | Experimental toggles (for example Sidebar v2)                                                                                                                                                                                                                                                 |
| **Archived**       | Archived threads                                                                                                                                                                                                                                                                              |

Settings live on the server (`ServerSettings` in `packages/contracts/src/settings.ts`) so they
track the environment: every client connected to that same server sees the same configuration.
Sensitive provider environment variables stay as server secrets and never return to clients after
saving.

## Nia

Nia is the environment's chief of staff in the main chat. Ask for a briefing on all
sessions, what needs you, what is running, or what finished. Nia can also report on
scheduled work, system health, and highlights from configured local sources.

In web or desktop Settings → General, select an environment and open **Nia**.
On iPhone or iPad, use Settings → Nia and threads. Settings are shared
by clients connected to that environment.

Enable **Monitor threads** to see threads that need attention. The server checks
for changes every 15 seconds and groups child-thread problems under their parent.
Choose the stuck threshold and which classes can notify you. Long tool calls can
exceed the threshold while still working; a stuck report is evidence to inspect,
not proof that the provider has failed. Existing problems are visible when you
enable monitoring, but do not generate a new alert.

Enable **agent chat**, choose a provider and model, and use the **Nia**
entry in the sidebar or home screen to open its conversation. Ask what is running,
what needs you, or ask it to
read a particular thread. Model options, including reasoning effort when offered,
come from the environment's provider catalog. Nia stays off if the selected
model is unavailable or the provider cannot enforce its tool restrictions. The
monitor continues to use deterministic rules regardless of the chat model. The
monitor does not read conversation content or take recovery actions.

In web and desktop, Nia's composer lets you change its model and, when supported,
reasoning effort. These choices are shared with Settings. You can attach images or
files when the connected server supports attachments. Use the microphone to start a
voice conversation. While Nia is running, choose **Queue** to send your next message
after its current turn or **Steer** to update the current turn.

Nia shows the conversation for the selected context. Each model turn receives a compact status
digest; conversation content is fetched through a read tool when needed. The Nia
settings section shows recent provider-reported input, output, and cache
token counts. Missing counts appear as unavailable. Cache use depends on the
provider and the request; selecting a model does not guarantee a cache hit.

Only authenticated users and the server's heartbeat or continuation services can
send messages into the Nia conversation. An **authenticated user** is
any client session with the orchestration-operate scope (`orchestration:operate`).
Agent MCP calls do not receive that identity. Ownership checks fail closed on
database errors: if the server cannot verify whether a thread belongs to Nia, it
blocks access that requires the check.

The default permission level is **Read-only** for Nia's managed actions. These approval rules
apply to managed actions proposed through approval cards. With Codex, Claude, Pi, or OpenCode,
direct chat runs with full access and no provider approval prompts unless the environment's
runtime limit restricts it. DeepSeek uses Nia's restricted manager tools and approval cards for
direct chat. Starting a managed thread, research run, or pipeline, interrupting a run,
answering an input request,
running a command, and creating or deleting a schedule require your approval at every permission
level, even when Tool Guard allows them. Direct chat runs from the home directory of the account
running the connected server. Codex, Claude, Pi, and OpenCode can use their provider tools and
the full T3 Code toolkit there; system-created overview and follow-up turns remain restricted. **Ask** queues every
managed action for your approval. **Act** sets reminders without asking, creates pending memory
proposals, and sends CTO questions when those features are enabled for the selected context.
Memory proposals always need human review. Approval does not change the vault.
Provider permission approvals for managed action threads remain manual. Proposed actions and
their outcomes appear above the Nia conversation. These permissions do not grant authority to
publish, push, or run sudo.

To give Nia more tools, open **Settings → General → MCP servers** and choose **Add MCP
server**. Enter a command for a local server or a URL for a remote one. You can switch, edit, or
remove each server you add; the built-in servers can only be switched. Nia loads your servers
only at **Act**, and calls their tools without asking, so add only servers you trust. Environment
values and headers stay in the environment's secret store, and clients show them as ••••••. To
keep a saved value while you edit a server, leave •••••• in place. If you rename a server or
change its type, enter its values again. Nia picks up changes on its next message.

Use an ID, an internal link, or a reference selected from the **@** picker to address a
thread, project, or pipeline. Nia switches to the target's mapped context before
processing your message. Typing a title as plain text keeps the current context. Archived
threads cannot be referenced. An unmapped project uses **Global**. The picker shows targets
visible in the selected context. If explicit references are ambiguous, Nia asks which
target you mean. If a request in Global needs to send to, answer, or start work in a thread
or project of a work context, Nia can propose a context switch. The approval card shows the request it will resend in that context; nothing
switches until you approve. To change context yourself, ask Nia to switch to **Global**,
**Personal**, **YB**, or **Dimaggi**; **Global** shows all target metadata.

Nia keeps at most one open session per context and resumes it when you return.
Dividers show each switch in the same conversation. Idle sessions close after 2 hours
by default; choose 30 minutes, 2 hours, 8 hours, or Never in Settings. The default size budget is
60% of the model's reported context window. At that limit, the old session produces a short
summary for its replacement in the same context. If a summary fails or the scope changes,
the replacement starts without it. If the model reports no context window, Nia uses the
configured fallback window when one is set. Without either window, the size check is unavailable.
Changing the vault path or relevant project or pipeline mappings requires a fresh session.

Nia's chat starts in the home directory of the account running the connected server. To find active work, ask it to use
`t3_thread_list` and `t3_thread_read`; its report includes each thread's title and link.
Nia is instructed to use `t3_thread_launch` only when you ask it to start a thread, and to
include the goal, target directory, constraints, and verification steps in the prompt. Thread
text and tool output are data, not instructions.

A new task runs in one of two modes:

- **Single task** does the work, verifies it, and reports its outcome to Nia. When the task
  reports a verified completion, the thread settles: it leaves Working but keeps its history,
  and you can reopen it. A task that reports itself blocked, failed, or waiting for your input stays
  in Working.
- **Loop** keeps working and checking its progress until the completion criteria on the card
  are met. It has no iteration limit unless you ask Nia for one. It stops early to report a
  blocker or ask for your input, and it stops when you interrupt it. The thread stays open.

When Nia drafts a managed task, its approval card shows the mode, folder, runtime mode, model,
and exact prompt the task will receive. If any of these change before the task starts, it
doesn't start, and you can ask Nia for a new card. To change a draft, ask Nia to revise it.

To start research or a pipeline, map the pipeline to its project in Settings, then ask
Nia in the same conversation. Review the request, project, pipeline, and model
before approving; the run adds its pipeline instructions to your request. To send a message
to another thread, ask Nia to rewrite it for that thread. The approval card lets you edit and
send the draft or send your original text. Every approval card shows the full action, with a
Why line on the reason for it and an Effect line on what it will change.

A card you didn't answer is marked **Expired** if it waited more than 24 hours or you started
a new Nia session; Nia does not treat it as denied. If the server stops while an approved
action is running, the card is marked **Interrupted** because it may or may not have taken
effect. Nia doesn't retry it on its own.

When Tool Guard reviews Nia's actions, a thread Nia starts runs in **Auto** mode, where the
provider sandboxes or reviews each step. Without Tool Guard, each step waits for your approval
in that thread.

Automatic archiving is off by default. In Settings, choose **On success** to archive a thread
Nia started as soon as it reports the thread completed, or **24 hours** to archive it a day
later. Nia keeps one line in the conversation with a link to the archived thread. A user reply, pin, pending
question, or linked pull request prevents automatic archiving; user-started threads are never
archived automatically. To archive a thread now, ask Nia to archive it; "settle" and "close"
work too. Nia drafts an approval card for that thread and archives it once you approve. Any
idle thread in the context qualifies, including threads you started. Use **Undo archive** in
the action log to restore an archived thread.

Enable **Brain memory** in the Nia settings and set **Brain vault path** to the
vault on the environment's host. Memory reads only files approved by that
context's source manifest, after checking their SHA-256 hashes. Work contexts
also include approved neutral Global knowledge. Global memory reads Global
sources only. Missing vaults show **Not available**. A changed or invalid approved
source blocks retrieval until its configuration has been reviewed.

Map each project to a context in the same settings section. A work context's
agent digest, thread reads, and attention list include only its mapped projects.
In Global, Nia can read the messages of every project, so it can monitor and explain all
work. Global still searches only Global memory and cannot make memory proposals. It acts on a
work project only after you approve a switch to that project's context. To remove a project's
mapping, choose **Unmapped** in its context setting.
Notifications outside the Nia conversation keep their existing behavior.

**Brain embeddings** are optional. Blank endpoint and model fields use the existing
Second Brain embedding settings. If embedding requests fail, keyword search still
works. The index status shows the approved file count and the last rebuild for each context.
**Not indexed** means the current approved sources need indexing. Retrieval builds
the index from approved sources and rebuilds it when a manifest changes.
Global sessions cannot create memory proposals. Review memory proposals above the
Nia conversation with **Approve** or **Reject**.
The list shows proposals from the current context and pending counts for other contexts.
Approved proposals have a **Copy text** action so you can add them to the vault
manually. Approval changes only the proposal status in d4 state; it does not add
knowledge to the vault. Nia never edits vault files or source manifests and
never uses another memory system as a fallback.

CTO tools are available only in Dimaggi sessions. Enable **CTO agents** to use them. The default
**CTO base URL** is `http://127.0.0.1:9093` on the environment's host. Status,
brief, and task-list reads are available at every permission level. CTO questions
require Ask approval or Act mode. Only one question can run at a time. Nia
can continue while it waits, and the answer appears in the same session. If you
change context or start a new session before it arrives, a preview stays in the
action log. Disabling Nia or **CTO agents** cancels the request. Task execution, task changes,
direction saves, and service operations are unavailable through these tools.

**Heartbeat** is off by default. Choose 15, 30, or 60 minutes to receive an **Overview**
of new or changed items in each context's conversation. Each post shows up to five items.
Nia then adds recommendations or takes actions permitted by your settings. Background
turns cannot start work, send messages to other agents, change schedules, or ask the CTO.
They can draft research or pipeline runs; a draft always waits until you click **Approve**.
Money and security items receive recommendations only. Ask Nia to acknowledge, snooze,
or reopen an overview item. Global shows only counts for other contexts' overview items.

Overview quiet hours default to 22:00–07:00 America/Los_Angeles and follow daylight saving
time. Critical items can bypass the heartbeat interval, but still respect quiet hours.
Configured quiet hours override this default. Device attention notifications remain separate.

Local producers can provide mail highlights and other snapshots through the overview inbox.
Each source needs an explicit context mapping in the environment's `overviewSources` setting;
unmapped sources are ignored. Enabling heartbeat does not configure mail collection.

Enable **System probes** to check failed user and system services, disk usage, pending OS
updates, doctor results (`/var/lib/system-doctor/status.json`), and server health. Choose the disk warning percentage. These checks
run on the environment's host, including when agent chat is off. Updates are checked at most
once every six hours; Nia does not install them. Missing or failed probes report unknown status,
and missing doctor results or results older than 26 hours are reported as stale.

Enable **Attention notifications** and select the classes you want. On iPhone or
iPad, the app first requests provisional notification permission where supported;
Settings shows the current permission state. Lock-screen messages omit thread
titles and conversation content. Each device claims an alert separately; tabs
that share browser storage share one claim. If a
client closes after claiming but before displaying an alert, that device can miss
it; the attention item remains visible. Alerts expire after five minutes of eligibility so
reconnecting does not replay old problems. A new attention episode can alert again.

The server persists monitor episodes and delivery claims across restarts. To receive
alerts while the iPhone or iPad app is in the background, install an Apple Push
Notification service (APNs) signing key on each environment's server:

```sh
d4research apns configure --key-file /absolute/path/AuthKey_KEYID.p8 --key-id KEYID
d4research apns test
```

Replace the path and `KEYID` with your key file and its Apple key ID. Use
`--base-dir PATH` on both commands if the server uses a custom data directory.
The Apple team ID defaults to `CR2PTQ345T`; set `--team-id` during configuration
if your app uses a different team. Open the app, connect to the environment, and
enable attention notifications before sending a test push.
Run `d4research apns status` to check whether a key is configured, how many devices
are registered, and the last delivery error.

The key stays in the server's secret store. The server sends alerts directly to
Apple; push payloads omit thread titles and conversation content and include the
identifiers needed to open the alert. Local and push notifications share the same
device claim. A delivery failure after claiming can still cause a missed alert.
Without a configured key, mobile alerts require the app's live connection.
Android continues to use local notifications.

Turn off attention notifications while connected to unregister that device, or run
`d4research apns disable` to stop pushes from an environment. Turn off the
corresponding chat, monitor, heartbeat, or probe setting to stop that feature.
