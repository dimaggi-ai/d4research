# Running d4research in the Background

d4research can run as a user-level systemd service on Linux. The current source distribution uses
the repository-owned unit and build artifacts described below.

This is a maintainer-managed deployment. From the d4research checkout:

```bash
T3CODE_DEPLOY_RESTART_MODE=build-only \
T3CODE_DEPLOY_REQUIRE_VOICE=0 \
bash scripts/deploy-local.sh --build-only

install -d ~/.local/share/d4research
ln -sfn "$(pwd -P)" ~/.local/share/d4research/current
install -Dm644 ops/systemd/d4research.service \
  ~/.config/systemd/user/d4research.service
systemctl --user daemon-reload
systemctl --user enable --now d4research.service
```

Check the service and recent logs:

```bash
systemctl --user status d4research.service
journalctl --user -u d4research.service -n 100 --no-pager
```

Update an existing installation from its checkout with:

```bash
bash scripts/deploy-local.sh
```

The deployment script builds first, then schedules a detached restart and waits for the web
manifest and app root to become ready. Let active provider and terminal work finish before an
update. The stable `~/.local/share/d4research/current` link keeps the unit independent of a
developer-specific checkout path.

Disable and remove the user unit with:

```bash
systemctl --user disable --now d4research.service
rm ~/.config/systemd/user/d4research.service
systemctl --user daemon-reload
```

This does not delete the checkout or its d4research state. Back up the configured T3 home before
removing local data. The background service currently requires Linux with systemd.

Detailed readiness, voice-service, and worker-log behavior is in
[Local Deployment](../operations/local-deployment.md).

## Host pressure warnings

When the host is in trouble, the sidebar (or a pill at the bottom of the thread
list on mobile) says so: **Low on memory** (this can happen before
memory runs out), **Almost out of disk space** (where d4research keeps its data and
worktrees), **Machine overloaded** (work waiting for a CPU), or **Disk I/O waits**
(some tasks are waiting for disk reads or writes).
A machine that is merely busy shows nothing. With several machines in trouble,
one notice covers them all. On Linux the warning names the agents using the most
memory or CPU, and you can force stop one there to free the machine for the
rest. Their threads also show a warning icon in the thread list.

You can hide the notice until the problem clears, for an hour, or until tomorrow
(on mobile, swipe the pill away to hide it until the problem clears). Hiding
lasts only on that device, and a different problem always shows. A notice hidden
until the problem clears also shows again if the problem comes back later, or if
no device was connected to that machine for a while. The thread warning icons
stay. A machine running an older d4research can't tell when a problem clears, so
there only the timed choices are offered and a swipe hides the pill for an hour.

## Reclaim database space

d4research removes superseded internal history on its own while it runs; your
conversations are kept.

To keep a large database small, turn on **Settings > Labs > Delete old tool
calls** on each machine. Once that machine's database passes 1 GiB, d4research
permanently deletes tool calls, their output and reasoning from inactive threads:

- **Subagents:** after 2 days without activity. The parent thread keeps the
  prompt and the answer.
- **Other threads:** after 30 days without activity.
- **Compacted threads:** 2 days after a compaction, long tool input and output
  from before it is deleted. The start and end of a long input stay, and commands
  keep the last 2,000 characters of their output.

Messages, answers, plans, failed steps, checkpoints, rendered pages, side chats
and anything a live fork still shows are kept. Turning the setting off stops the
deletion but does not bring anything back. The provider's own session files are
not changed.

Databases created before automatic shrinking was added still hold the freed
space on disk until a one-time offline repair returns it. Settings > Maintenance
(web, desktop and mobile) suggests the repair when at least 1 GiB can be
reclaimed.

When the desktop app or the background service runs d4research on that machine,
select **Reclaim** in Settings on web or desktop. d4research checks for free disk
space, then stops, repairs the database, and starts again. It is offline while
the repair runs, and running agents stop. If the repair fails, Settings shows
why.

In other cases, such as a server you started by hand, run `d4research doctor` on the
machine that hosts the environment. It reports the database size and the
space it can reclaim, then asks which repairs to run;
pass `--fix` to run the recommended ones without a prompt (for scripts), or
`--dry-run` to only report. An installed background service for the same data
directory is stopped for the repair and started again afterwards, also when
the repair fails. Quit a server you started by hand, or the desktop app, first:
the repair refuses to touch a database that is in use, and names the server
process that holds it when it can tell. While the repair runs, a server started
for the same data directory, for example by a desktop app connecting over SSH,
is refused until the repair ends. Use `--base-dir` for a different data
directory.

The repair's time grows with the size of the whole database, not only the
space it reclaims, and can exceed an hour on a large database or a slow disk;
`d4research doctor` shows each step as it runs. It rebuilds the database through a
temporary copy, so it needs free space of about twice the data still in use
(the database size minus the reclaimable space): once in the system temporary
directory (on Linux and macOS, `TMPDIR`, or `/var/tmp` when it is not set) and
once next to the database for its write-ahead log.

If your environment still has its previous database (`state.sqlite`) next to
the current one, that file remains available for rollback. `d4research doctor` offers to
delete it, but never selects that repair for you and `--fix` skips it: once it
is gone, a release that uses the previous database starts with no threads or settings. It does
not offer to delete it while any project or thread you have not deleted is
missing from the current database, so the old file stays available for
recovery.
