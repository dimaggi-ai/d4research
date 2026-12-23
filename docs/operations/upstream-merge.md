# Merging upstream T3 Code

d4research forked from `pingdotgg/t3code` and renamed its identity surface
(`@t3tools/*` → `@d4research/*`, npm/bin `t3` → `d4research`, Effect tags
`"t3/…"` → `"d4research/…"`, bundle id `com.t3tools.t3code` →
`ai.dimaggi.d4research`). A naive `git merge upstream/main` is worse than it
looks: measured against 292 upstream commits (2026-08-23), it cleanly merges
upstream hunks carrying the old names into ~187 files — the merge "succeeds"
and the build is silently broken.

`release-ops/merge-upstream.sh` fixes this by rebranding upstream on a helper
branch first, so the merge compares like against like.

## Procedure

Start from a clean integration branch based on the intended d4 release. Compare
local `main` with the commits used for the running service and mobile build.
If they differ, identify which changes each branch carries before picking a base.
Keep the same checkout, machine and Node version through the comparison.

```sh
bash release-ops/merge-upstream.sh prepare   # fetch upstream, build rebranded branch
bash release-ops/merge-upstream.sh preview   # inspect conflicts, leaks and fork changes to recheck
bash release-ops/merge-upstream.sh merge     # merge without committing; settles routine conflicts and lists the rest
# … resolve conflicts (rules below) …
bash release-ops/merge-upstream.sh rename    # re-neutralize old names in resolved files
vp i                                        # refresh dependencies after resolution
bash release-ops/merge-upstream.sh check     # validate the map, scan identifiers and compare replays
vp run check                                 # upstream's type-aware lint gate
vp run test:perf:client                      # run the same client checks as CI
vp run --filter d4research build             # build the web client and server
```

`vp run check` runs `effect-tsgo vp check`, which is oxlint with type-aware rules. Effect's
diagnostics now run as `effecttsgo/*` rules, configured in `EFFECT_RULES` in `vite.config.ts`. To
suppress one, write `// oxlint-disable-next-line effecttsgo/<rule> -- <reason>`. Comments that
start with `@effect-diagnostics` no longer have any effect. For a focused pass, run
`node_modules/.bin/effect-tsgo vp lint <files>`. Legacy `Layer.mock` and `vi.mock` tests are
exempted through `oxlint-plugin-t3code/legacy-mock-soup-allowlist.json`.

### Recheck fork changes

`preview` matches incoming files against the
[morphing map](../../release-ops/upstream-morph-map.json), including both names
of a moved file. Review each match even if Git merged it cleanly. Use the
symbols to find the corresponding code on both sides. Keep one implementation
that preserves the listed behavior, then run the entry's tests. A match alone
does not justify keeping the fork's version.

When code moves, keep the old path in `upstream` and update `local`, `symbols`
and `tests` in the same change. Use exact paths relative to the repository root.
`node release-ops/upstream-morph-map.mjs check` validates the map and confirms
that local files and tests exist. It cannot detect a renamed symbol or prove
that a test still covers the behavior. The merge helper runs this check
before comparing replays.

### Check performance after resolution

The merge helper saves a client baseline under the Git directory, keyed by
both parent commits. Run `check` during conflict resolution or on the merge
commit before adding another commit. A missing baseline skips the comparison.
To recover it, run `node scripts/benchmark-client.mjs` at the first parent in
a separate checkout, save stdout outside the repository, then pass that file
to the same command on the merged code.

Investigate a replay when all three batch medians exceed the baseline median
by more than 10%. Timing warnings are advisory. A failed assertion blocks the
merge.
For build changes, compare repeated builds on the same inputs and verify
that bundled dependencies still appear in `dist/third-party-licenses.json`
under `apps/web`. Run focused tests and typechecks for the affected packages.
Follow the web regression checks in `AGENTS.md` before shipping.

`prepare` renames upstream and the common ancestor with the same map, and `merge`
records the renamed ancestor in our history first. Both steps matter. If only
upstream is renamed, Git counts each fork rename as a fork edit, so it conflicts
with any upstream edit on a neighboring line. For 1,909 upstream commits on
2026-12-22, renaming the ancestor cut content conflicts from 864 to 373.

If `preview` lists identifier leaks outside the removed clusters, the rename map
has drifted. Fix the map in `release-ops/merge-upstream.sh` before merging.

`merge` runs `resolve` when Git stops on conflicts. `resolve` settles the
conflicts that have one right answer and lists the rest:

- Files that belong to removed integrations are deleted, but only when `HEAD`
  does not have them. The list is `REMOVED` in `release-ops/merge-resolve.mjs`.
- Translation catalogs and package manifests are merged key by key. When both
  sides changed a value, ours stays.
- Our lockfile stays.
- Import lists are combined, and a hunk where one side only reformatted the code
  takes the other side.
- A file that the fork copied from a later upstream commit is merged against the
  closest upstream version, not against the common ancestor.

Git's `rerere` then replays resolutions you already made, for example after
`git merge --abort`. Check replayed files before staging them.

`merge` leaves the result uncommitted, even without conflicts. A clean merge can
still use a name that our side stopped importing, so run the type checks first.

Before committing, run `bash release-ops/merge-upstream.sh audit`. For each file
both sides changed, it lists the upstream lines that the merged file lacks. Check
that each one was left out on purpose.

Then run `bash release-ops/merge-upstream.sh unwired`. Where the fork keeps its own
version of a screen, upstream's new helpers merge without a conflict but nothing
calls them. The command lists those helpers, and upstream names that the merged
files lack, with the places where upstream uses them. Connect each one or leave it
out on purpose. If the unused code check reports an upstream name, look here before
you delete it. Add `--all` to include names that were already unused or missing
before the merge.

`rename` also runs `release-ops/brand-copy.mjs`, which changes "T3 Code" to
"d4research" in the visible copy, including the server messages that the app
shows, and moves each translation to its new key. In `docs/user` it also changes
`t3 <command>` to `d4research <command>`. The triage prompt, its playbook, and the
bug report templates keep pointing at the d4research repository, so agents don't
file our bugs upstream. Lines that our side already had committed stay as they
are, because they name T3 Code on purpose.

Upstream lands several hundred commits a day. Merge often, because conflicts
grow with the gap.

## Conflict-resolution rules

- **`package.json` version fields**: keep ours. The d4research release line
  (0.2.0+) is deliberately isolated from upstream's versioning.
- **`pnpm-lock.yaml`**: take ours (`git checkout --ours pnpm-lock.yaml`), then
  `vp i` after the merge to fold in upstream's dependency changes.
- **Removed integrations**: relay, T3 Connect and Clerk, cloud speech, telemetry
  export, the Nitro client and the docs site stay removed. `REMOVED` in
  `release-ops/merge-resolve.mjs` holds the paths, so add new ones there.
  Reconsider one only if upstream's change reveals functionality we actually
  depend on.
- **Migrations**: keep the fork's migration IDs and append upstream's new
  migrations after the fork's highest ID, in upstream order. Never renumber a
  migration that has already shipped in a fork release.
- **Clusters the fork keeps** (they are live and wired; never `git rm` them
  wholesale): `apps/server/src/{pullRequest,sourceControl}/` and
  `apps/mobile/src/features/agent-awareness/` (local notifications). Merge
  them three-way like any other code. Before deleting any directory, confirm
  it is absent from `HEAD` (`git ls-tree -r --name-only HEAD -- <dir>`). A
  directory that upstream still has and the fork still has is a merge, not a
  removal.
- **Heavily hand-edited files** (real semantic conflicts; read both sides):
  `apps/server/src/server.ts` and its tests, `packages/client-runtime/src/
  {authorization,connection}/`, `packages/shared/src/connectAuth.ts`,
  `scripts/build-desktop-artifact.ts`, `.github/workflows/release.yml`,
  `docs/`, `README.md`, `AGENTS.md`.

## Names that must NOT be renamed

The fork keeps T3 compatibility names on purpose. The map and the `check`
gate already know these; keep it that way when editing either:

- `T3CODE_*` env vars, `t3.json`, `t3code://`/`t3code-dev://` schemes,
  `t3_session` cookie, `t3code:` localStorage keys, `~/.t3` home dir.
- `t3.codes` domains, `oxlint-plugin-t3code` and the `t3code/` lint-rule
  namespace, the `t3code/pr-NNN` branch prefix.
- `com.t3tools.{composereditor,nativecontrols,reviewdiff,terminal}` gradle
  groups (only the full `com.t3tools.t3code` app id was renamed).
- Branch names such as `"t3/newer"` in test files.
- `pingdotgg/t3code` in test fixtures (GitManager, pull-request and
  source-control suites, thread-transfer report) and README attribution.
  Only the six release/desktop-update/marketing sites use the fork slug.
- The acp-mock fixture `"name": "t3"` in
  `apps/server/scripts/acp-mock-agent.ts`.
- Fork docs sentences contrasting "the upstream `npx t3`" with this fork
  (README, docs/user/\*). The rename map skips lines containing "upstream".

## Identity gate

Release, update, and user command examples are covered by the same identifier
leak check as source files. Do not add documentation exclusions for stale
upstream package or executable names.
