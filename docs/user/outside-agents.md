# Outside agents

Agents that d4research did not start can work with an environment through its MCP
server. They can read projects and threads, start and message threads, and
check which providers and models are available. This covers Claude Code or
Codex in your own terminal, ChatGPT, and bots that support MCP. Each agent signs
in once, and you choose what it may do.

## Get the MCP URL

In **Settings → Environments**, open a saved environment's menu and choose
**Copy MCP URL**. The URL is the environment's address followed by `/mcp`, for
example:

```text
https://<environment-address>/mcp
```

The copied URL uses the route this device is connected over, so an agent on the
same device can reach it.

- **An agent on your own computers** can use any address that computer reaches
  the environment at: a LAN or Tailscale address, or `localhost` on
  the host. See [remote access](./remote-access.md).
- **A hosted agent**, such as ChatGPT or a bot running in the cloud, must reach
  the environment from the internet. Use a public HTTPS endpoint that you control. A Tailscale
  address only works from your own tailnet.

## Approve a sign-in

The first time an agent connects, it opens a sign-in page on the environment.
The page names the agent and where its access goes:

- For an agent on your computer, approval returns to a `localhost` address on
  the computer that opened the page.
- For a hosted agent, approval goes to that service, such as `chatgpt.com`.
  Approval gives that service the access you select; only approve a service you trust.

Only approve a sign-in you just started. To approve, enter a pairing code from
**Settings → Sharing & access** or from `d4research auth pairing create` on the host. A
browser already signed in to the environment with permission to manage access
can approve without a code.

Choose what the agent may do: **Auto** is
selected by default, or the closest lower mode allowed by your organization’s
policy. Approving without a code starts at **Read only**:

- **Read only** lets the agent read projects and threads and see
  the available providers and models. It cannot change anything.
- **Supervised** through **Full access** also let it start, message and stop
  threads in every project. A thread it starts or steers cannot run with more
  permissions than the mode you chose.

## What outside agents can call

Some tools only work for an agent running inside a d4research thread, because they act
as that thread: subagents, secret requests, rendered HTML, the browser preview,
devices, and worktree handoff. They still appear in an outside agent's tool
list, but calling one returns an error saying it needs an agent running inside
d4research.

- To hand off work, start a thread with `t3_thread_launch`, then follow it with
  `t3_thread_wait` or `t3_thread_read`, instead of `create_threads` or
  `delegate_task`.
- If a launch reply is lost, call `t3_thread_list` from the same session with the
  original `clientRequestId`, project and environment. Use `allProjects: true` for
  Scratch. An empty list can mean the launch is still in flight. Retrying
  `t3_thread_launch` can start work if the first request never arrived.
- Tools that default to the caller's own project or thread need an explicit
  `projectId` or `threadId`.
- To list threads across projects, call `t3_thread_list` with
  `allProjects: true`, or use `t3_thread_search`.
- Bots can follow turn, approval, PR watch, and workflow events through MCP
  Events (`io.modelcontextprotocol/events`): poll, stream, or subscribe with
  HTTPS webhooks (leases up to 1 hour; the latest 1,000 milestones are buffered
  in memory). For local webhook testing, set
  `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

## Claude Code

```sh
claude mcp add --transport http t3 https://<environment-address>/mcp
claude mcp login t3
```

`claude mcp login` opens the sign-in page in your browser. On a machine
without a browser, add `--no-browser`, open the printed URL elsewhere, and
paste the final URL back when asked. `claude mcp list` shows `t3` as connected
once you approve.

## Codex

```sh
codex mcp add t3 --url https://<environment-address>/mcp
codex mcp login t3
```

`codex mcp login --no-browser` prints the sign-in URL instead of opening it.
`codex mcp list` shows `t3` with OAuth once you approve.

## ChatGPT

Add the environment as a custom MCP app in ChatGPT's apps settings:

1. Create a new app or plugin with a custom MCP server.
2. Set the server URL to `https://<environment-address>/mcp`, using your public HTTPS endpoint.
3. Choose **OAuth** for authentication. ChatGPT discovers the rest; you do not
   need a client ID or secret.
4. Create the app, then approve the sign-in page that opens.

## Other agents and bots

Any agent that supports remote MCP servers over HTTP with OAuth can connect. Give
it the MCP URL and choose OAuth, and the agent finds the sign-in settings itself.
Agents without OAuth support cannot connect.

## Scripts on the host

On the machine that runs the environment, `d4research thread` uses the same tools
without a sign-in:

```sh
id=$(d4research thread start . "Find why the tests are slow")
d4research thread send "$id" "Now fix it" --wait
d4research thread send "$id" "Start over: review the diff" --fresh
d4research thread show "$id"
d4research thread configure "$id" --provider codex --model gpt-5.5
d4research thread list
```

`.` means the project that contains the current folder, or a git worktree of
its repository; a project id also works. A new thread uses the project's
default model and permission mode, and runs in the project folder unless you
pass `--worktree <base-branch>`. Its title is the message's first line, or
`--title`; add `--generate-title` to have it named from the message, as threads
started in the app are. `send` never interrupts: a busy thread gets the message
as its next turn. Pass `-` as the message to read it from stdin.

To choose the model, pass `--provider <instance-id> --model <slug>`. Add
`--option id=value` for each model option, such as `--option effort=high`.
Option ids and values depend on the model; `true` and `false` set on/off
options.

`--wait` prints the agent's reply. It exits 1 when the run fails or stops, and
2 when the agent waits for an answer you give in the app. Add `--json` for a
result that always includes the thread id.

`d4research thread configure` prints a thread's provider and model. With
`--provider` and `--model` (and `--option`), it saves them right away, as the
`t3_thread_configure` tool does. A running turn keeps its model, and the next
turn uses the new one. A running turn blocks a provider change.

To start a fresh provider session in the same thread, pass `--fresh` to
`d4research thread send`. The composer's `/clear` does not work here:
`d4research thread send` passes it to the provider as ordinary message text.

`d4research thread list` shows a thread that asked a question as `needs input`,
and `d4research thread send` answers that question instead of queuing a new turn.
With `--fresh` it exits with an error until the question is answered.

## Remove an agent

Approved agents appear under **Settings → Sharing & access** like other clients.
Revoke one there to cut off its access immediately. A sign-in lasts 30 days;
after that the agent asks you to approve it again.
