# Command reference (`d4research`)

The `d4research` command starts servers, sets up other devices, and controls threads from a terminal. Run `d4research --help`, or add `--help` to any command, for every option.

To get the command, see [Desktop command](./install.md#desktop-command). From a source checkout, use `node apps/server/src/bin.ts` in its place.

`d4research install` and the archive install scripts name the command `t3`, and the examples in `--help` use that name too. Both names run the same commands. The `t3` package on npm is T3 Code, a different product.

## Start and connect

| Command                   | What it does                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `d4research [path]`       | Start a server in this terminal and open the web app, optionally in a project folder.                                                                       |
| `d4research serve [path]` | Start a server without opening a browser and print pairing details. Common options are `--lan`, `--tailscale-serve`, `--host`, `--port`, and `--base-dir`.  |
| `d4research app [path]`   | Open a folder as a project in the running desktop app.                                                                                                      |
| `d4research up`           | Choose how other devices reach this machine and set up the background service. `--lan` and `--no-lan` answer the access question. `--yes` asks nothing.     |
| `d4research status`       | Show the service and remote access settings. `--json` prints them for scripts.                                                                              |
| `d4research pair`         | Print a one-time pairing link and QR code. Links last 5 minutes unless you set `--ttl`. `--tailscale` pairs over your tailnet, and `--scope` limits access. |

T3 Connect is not part of d4research, so `d4research up --connect` does nothing useful here. See [Remote access](./remote-access.md) for the supported routes.

## Background service and updates

| Command                       | What it does                                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `d4research service`          | `install`, `status`, `restart`, or `uninstall` the background service. `protect` keeps the server alive when agents run a Linux host out of memory. See [Background service](./background-service.md). |
| `d4research update [version]` | Download another version and switch this machine to it. d4research has no public update channel yet, so read [Keeping d4research in sync](./updating.md) first.                                        |
| `d4research install`          | Install the running version as a command. This does not install the background service.                                                                                                                |
| `d4research uninstall`        | Remove the command, the background service, and downloaded versions. Your data stays.                                                                                                                  |

## Threads, projects, and workflows

| Command               | What it does                                                                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `d4research thread`   | `list`, `start`, `send`, `show`, or `configure` threads on the running server. See [Scripts on the host](./outside-agents.md#scripts-on-the-host). |
| `d4research project`  | `add`, `remove`, or `rename` projects.                                                                                                             |
| `d4research workflow` | Start, inspect, and steer workflow runs. See [Workflows](./workflows.md).                                                                          |
| `d4research usage`    | Read `limits`, `tokens`, or `cost` as JSON from the running server. Cost is an estimate at API prices, not what your subscription charges.         |

## Environment, access, and appearance

| Command                  | What it does                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `d4research environment` | `name` this environment, or `link`, `list`, and `unlink` other environments so agents here can work there.       |
| `d4research auth`        | Manage one-time `pairing` codes and signed-in `session` entries.                                                 |
| `d4research apns`        | Set up Apple push notifications for this environment with your own signing key, send a test, or turn them off.   |
| `d4research theme`       | `set`, `show`, or `clear` the environment's theme. See [Environment themes](./appearance.md#environment-themes). |
| `d4research policy`      | Check, show, sign, and create templates for a [managed policy](./managed-policy.md).                             |

## Diagnose problems

| Command                    | What it does                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `d4research doctor`        | Inspect the data folder and offer repairs. `--dry-run` only shows them, and `--fix` applies the recommended ones. It pauses the background service while it works. |
| `d4research triage`        | Investigate a problem with Claude Code, Codex, or Antigravity in your terminal. See [Triage](./triage.md).                                                         |
| `d4research trace summary` | Summarize errors and slow operations from the server's local trace file.                                                                                           |
| `d4research browser`       | `setup` prepares a Linux host for the built-in browser. `open <url>` opens a page in the browser of the thread whose terminal runs it.                             |
| `d4research feedback`      | Save a feedback report on this machine, or `list` the saved reports.                                                                                               |
