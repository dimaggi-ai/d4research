# T3Research Tool Guard Core integration

Core source, releases, and engine documentation live in the Dimaggi
[tool-guard-core repository](https://github.com/dimaggi-ai/tool-guard-core). This directory contains
the d4research policy profiles and an optional Linux companion for Beads.

T3Research keeps its per-thread access selector and passes the selected mode to
provider hooks through `T3RESEARCH_RUNTIME_MODE`. When managed Tool Guard is enabled,
it enforces policy in every mode, including Full access.

Native provider permissions remain the default. The server reports whether Core
is unavailable, available, installed but disabled, managed by this wrapper, or
already managed by another local installation. Settings installs the wrappers
and profiles in the environment's T3 home and uses the local Core binary. It never
replaces or duplicates an existing Tool Guard hook automatically.

The wrappers are Core-only integrations. They do not run `tg-proxy`, use an
Enterprise approval service, issue approver tokens, or expose an Enterprise
management plane.

## Optional Beads reporting on Linux

The Bash hook reads a local tag for a linked thread. It never calls Beads. Use the bundled
profiles with this feature. The tag replaces the default agent ID, which can affect custom
policies that match on agent ID. The hook must receive the same `T3CODE_THREAD_ID` as the companion.

Run `python3 -I ops/tool-guard/beads/test_bridge.py` with `tg` and `bd` in `~/.local/bin`.
The tests use a temporary database. To enable reporting, install `beads/tg-beads` as
`~/.local/bin/tg-beads` and the two `beads/tg-beads-retry.*` units in `~/.config/systemd/user/`.
Run `systemctl --user daemon-reload` and `systemctl --user enable --now tg-beads-retry.timer`.

1. Before a guarded call, link a claimed task with
   `tg-beads bind ISSUE --assignee OWNER --db /path/to/.beads/embeddeddolt --audit /path/to/decisions.jsonl`.
   Use the audit file written by this environment's hook.
2. Run `tg-beads status` to find the trace. Only if a denial stopped the task, confirm it
   within one hour with `tg-beads block ISSUE --trace-id TRACE`. GitHub review requests leave
   the task unchanged.
3. The timer retries confirmed pending reports at login and every two minutes. If an update
   has an unknown outcome, check the issue notes for the trace before taking further action.
4. Run `tg-beads unbind` to cancel pending reports for the thread. Resume a blocked task
   through Beads after review. To stop all retries, run
   `systemctl --user disable --now tg-beads-retry.timer`.
