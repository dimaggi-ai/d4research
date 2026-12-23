# Settings

Open Settings from the sidebar. The search box at the top of the settings list finds a single
control on any page and takes you to it.

| Page                        | What you can change                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **General**                 | [Nia](#nia), provider handoff, [decisions](./research-workflows.md#decisions), project list order, language, time format, thread notifications, and confirmations |
| **Appearance**              | Themes, contrast, glass opacity, chat width, sidebar rows, fonts, math, animations, and environment identification                                                |
| **Chat**                    | Tool calls in chat, where threads open, send shortcut, follow-up behavior, and where links and subagents open                                                     |
| **Diffs & pull requests**   | Diff colors, layout, whitespace, and whether pull requests open in d4research                                                                                     |
| **Keybindings**             | Shortcuts for every command; see [Keybindings](./keybindings.md)                                                                                                  |
| **Voice**                   | Dictation, read aloud, microphone, language, and dictionaries; see [Voice input](./voice-input.md)                                                                |
| **SnapShots**               | Window capture and its shortcut; see [SnapShots](./snap-shot.md)                                                                                                  |
| **Providers**               | Provider accounts, models, text generators, and automatic CLI updates                                                                                             |
| **Tools**                   | MCP servers and saved tool approvals; see [MCP servers and skills](./tools.md)                                                                                    |
| **Threads**                 | Default and fallback models, permissions, snooze, auto-settle, resuming after usage limits, and thread titles                                                     |
| **Browser**                 | Agent browser access, profiles, viewport, recording, and where links open                                                                                         |
| **Devices**                 | Simulators, emulators, and phones agents can use; see [Devices](./devices.md)                                                                                     |
| **Scheduled tasks**         | Tasks that run on a schedule                                                                                                                                      |
| **Research**                | Research pipelines and their models                                                                                                                               |
| **Memory**                  | [Almanac](./research-workflows.md#almanac) and other shared memory                                                                                                |
| **Dev pipelines**           | Named development pipelines                                                                                                                                       |
| **Skills**                  | Skills available to agents                                                                                                                                        |
| **Tool Guard**              | Installing [Tool Guard](./tool-guard.md) and editing its policy                                                                                                   |
| **Projects**                | Project overview, actions, repositories, and overrides; see [project overrides](./project-settings.md)                                                            |
| **Source control & issues** | Git hosts, issue trackers, merge method, and how commits and pull requests are written                                                                            |
| **Worktrees**               | Location, cleanup, branch names, and submodules                                                                                                                   |
| **Environments**            | Connected machines, linked environments, and load balancing                                                                                                       |
| **Sharing & access**        | Network access, Tailscale HTTPS, pairing links, and authorized clients; see [Remote access](./remote-access.md)                                                   |
| **Secrets**                 | Secret providers; see [Secrets](./secrets.md)                                                                                                                     |
| **Maintenance**             | Disk cleanup, keep awake, background activity, continuing threads after restarts, and diagnostics                                                                 |
| **Labs**                    | Features that are still being tried out                                                                                                                           |
| **About**                   | Version, the `d4research` command, and the [Welcome page](./welcome-page.md)                                                                                      |
| **Archive**                 | Archived threads                                                                                                                                                  |

Settings that affect agents, such as providers, threads, and Nia, are stored on the environment, so
every client connected to it sees the same values. Appearance and some chat and voice settings are
stored on each device. Values you mark as sensitive in a provider's environment variables stay on
the server and are never sent back to a client.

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

Turn on **Enable Nia**, choose a **Chat model**, and use the **Nia**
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
after its current turn or **Steer** to update the current turn. The model for the tasks Nia
starts is **Task model**, in the same place.

Nia shows the conversation for the selected context: your messages, Nia's replies, and the
threads that wait for you. Reminders, task updates, and earlier actions are under **Activity**.
To show tool calls too, turn on **Tool calls in chat**: in the chat's menu on web and desktop, or
under **Activity** on iPhone and iPad.

Each model turn receives a compact status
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
direct chat. Direct chat runs from the home directory of the account
running the connected server. Codex, Claude, Pi, and OpenCode can use their provider tools and
the full d4research toolkit there; system-created overview and follow-up turns remain restricted.

**Ask** queues every managed action for your approval.

**Act** needs Tool Guard and a [decision model](./research-workflows.md#decisions). When you ask Nia in chat to
message, start, stop, resume, or archive a thread, run research or a pipeline, answer a thread's
question, run a command, or create or pause a schedule, it happens without a card. Before each
action, the decision model compares it with your message. If you did not ask for it, or the check
is unavailable, a card waits for you. A desktop command or an answer that Tool Guard marks as
deleting, publishing, or touching secrets also waits, and so do deleting a schedule, setting up a
routine, and switching context. Act also sets reminders, creates pending memory proposals, and
sends CTO questions when those features are enabled for the selected context. Memory proposals
always need human review. Approval does not change the vault.

In Act, Nia keeps your threads going. When a thread has been stopped for five minutes and you
are not in it, the decision model reads the end of its last answer:

- If ordinary work is left, or the thread asks you to pick an option and recommends one, Nia tells
  it to go on with the recommended option.
- If the next step is final or can't be undone, such as sending an email, opening a pull request,
  deploying, or deleting data, the thread is listed under the threads waiting for you in Nia's chat.
- If the task is finished, nothing happens.

Nia's message tells the thread that you approved nothing new, and the thread's own Tool Guard still
applies. Nia stops after ten messages in a row without one from you, or when a thread did no work
after the last one. Threads that stopped more than two hours ago are left alone. To keep a thread
stopped, settle, snooze, or archive it.

Provider permission approvals for managed action threads remain manual. Proposed actions
appear above the Nia conversation until you answer; their outcomes are under **Activity**. These
permissions do not grant authority to publish, push, or run sudo.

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
Nia in the same conversation. If a card appears, review the request, project, pipeline, and model
before approving; the run adds its pipeline instructions to your request. To send a message
to another thread, ask Nia to rewrite it for that thread. An approval card lets you edit and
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

Map each project to a context in the same settings section. A work context's
agent digest, thread reads, and attention list include only its mapped projects.
In Global, Nia can read the messages of every project, so it can monitor and explain all
work. It acts on a
work project only after you approve a switch to that project's context. To remove a project's
mapping, choose **Unmapped** in its context setting.
Notifications outside the Nia conversation keep their existing behavior.

CTO tools are available only in Dimaggi sessions. Switch on **CTO** under **MCP servers** to use
them. The default **CTO base URL**, under its **Setup**, is `http://127.0.0.1:9093` on the environment's host. Status,
brief, and task-list reads are available at every permission level. CTO questions
require Ask approval or Act mode. Only one question can run at a time. Nia
can continue while it waits, and the answer appears in the same session. If you
change context or start a new session before it arrives, a preview stays in the
action log. Disabling Nia or the **CTO** server cancels the request. Task execution, task changes,
direction saves, and service operations are unavailable through these tools.

**Heartbeat** is off by default. Choose 15, 30, or 60 minutes to have Nia review new or
changed **Overview** items. The item list is not posted to the chat. Nia posts an analysis
only when an item needs your attention, and posts nothing otherwise. Each list stays in
the server log and in the history of Nia's session thread. Background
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

Switch on **Host** under **MCP servers** to check failed user and system services, disk usage, pending OS
updates, doctor results (`/var/lib/system-doctor/status.json`), and server health. Choose the disk warning percentage under its **Setup**. These checks
run on the environment's host, including when Nia's chat is off. Updates are checked at most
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
