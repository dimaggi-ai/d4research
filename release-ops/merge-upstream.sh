#!/usr/bin/env bash
# Merge upstream T3 Code (pingdotgg/t3code) into d4research without drowning in
# rename noise, and without silently reintroducing upstream identifiers.
#
# Why this exists: d4research renamed @t3tools/* -> @d4research/*, npm/bin
# t3 -> d4research, "t3/..." Effect service tags -> "d4research/...", and
# com.t3tools.t3code -> ai.dimaggi.d4research. A naive `git merge upstream/main`
# is measured (2026-08-23, 292 upstream commits) to *cleanly* merge upstream
# hunks carrying old names into ~187 files — a silently broken tree. This script
# pre-applies the rename map to upstream and to the common ancestor, so the merge
# sees all three versions speaking the same names: reintroductions drop to ~zero
# and every remaining conflict is a real semantic conflict.
#
# Usage:
#   bash release-ops/merge-upstream.sh prepare [upstream-ref]  # build rebranded upstream branch
#   bash release-ops/merge-upstream.sh preview                 # dry-run merge, count conflicts + leaks, list affected fork changes
#   bash release-ops/merge-upstream.sh merge                   # merge the prepared branch without committing, then run resolve
#   bash release-ops/merge-upstream.sh resolve                 # settle conflicts that have one right answer, list the rest
#   bash release-ops/merge-upstream.sh audit                   # list upstream lines the resolved tree leaves out
#   bash release-ops/merge-upstream.sh unwired [--all]         # list upstream code that nothing here uses or that is missing
#   bash release-ops/merge-upstream.sh rename [path...]        # apply rename map to working tree (idempotent)
#   bash release-ops/merge-upstream.sh check                   # check identifiers and the morph map, replay the client baseline
#
# Typical flow:  prepare -> preview -> merge -> resolve -> audit -> unwired -> rename -> check -> test.
# Conflict-resolution rules live in docs/operations/upstream-merge.md.
set -euo pipefail

UPSTREAM_REMOTE="upstream"
UPSTREAM_URL="https://github.com/pingdotgg/t3code"
REBRAND_BRANCH="d4research/upstream-rebrand"
MORPH_MAP="release-ops/upstream-morph-map.mjs"
REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

# In tests a quoted "t3/..." is a branch name and stays. Everywhere else it is an
# Effect service tag, which this fork renames.
TAG_PATTERN='"t3/'

# pingdotgg/t3code is renamed ONLY at these sites. Everywhere else (README
# attribution, GitManager/PR/sourceControl test fixtures, thread-transfer
# report) the upstream slug is deliberate test data or lineage and must stay.
PINGDOTGG_RENAME_FILES="apps/marketing/src/lib/releases.ts
apps/marketing/src/lib/site.ts
apps/server/package.json
apps/web/src/components/desktopUpdate.logic.ts
apps/web/src/components/desktopUpdate.logic.test.ts
apps/web/src/components/desktopUpdate.toast.test.tsx
packages/shared/src/cliRelease.ts
packages/shared/src/cliRelease.test.ts
packages/ssh/src/tunnel.test.ts
scripts/build-npm-platform-packages.ts
scripts/build-npm-platform-packages.test.ts"

# ---------------------------------------------------------------------------
# The rename map. These patterns deliberately do NOT touch the kept
# compatibility names: T3CODE_* env vars, t3.json, t3code/t3code-dev URL
# schemes, t3_session cookie, t3code: localStorage keys, ~/.t3 home,
# t3.codes domains, oxlint-plugin-t3code, com.t3tools.* gradle groups,
# the t3code/pr-NNN branch prefix, or the acp-mock `"name": "t3"` fixture.
# Extend here when the fork renames more.
# ---------------------------------------------------------------------------
apply_rename_map() { # args: files (text, tracked)
  [ "$#" -gt 0 ] || return 0
  perl -pi -e '
    s/com\.t3tools\.t3code/ai.dimaggi.d4research/g;
    s/\@t3tools/\@d4research/g;
    # Fork docs contrast "the upstream `npx t3`" against this fork on purpose;
    # AGENTS.md/README.md describe the inherited T3 Code lineage. Skip those.
    unless (/upstream/ || $ARGV =~ /(AGENTS|README)\.md$/) {
      s/npx t3\@/npx d4research\@/g;
      s/npx t3\b/npx d4research/g;
      s/bunx t3\b/bunx d4research/g;
    }
    s/\bt3\#/d4research#/g;
    s/npm view t3\@/npm view d4research\@/g;
    s/t3-artifact\.tgz/d4research-artifact.tgz/g;
    s/--filter t3(["\s]|$)/--filter d4research$1/g;
    s/--filter=t3\.\.\./--filter=d4research.../g;
    s{node_modules(\\+|\/)t3\1dist}{node_modules${1}d4research${1}dist}g;
    s/(["\x27\x60 (])t3\@(latest|nightly|\$|<|[0-9])/${1}d4research\@${2}/g;
  ' "$@"

  local tagfiles=()
  local f
  for f in "$@"; do
    case "$f" in
      *.test.ts|*.test.tsx) ;;
      *) tagfiles+=("$f") ;;
    esac
  done
  [ "${#tagfiles[@]}" -eq 0 ] || perl -pi -e 's/"t3\//"d4research\//g' "${tagfiles[@]}"

  # Surgical, file-targeted renames a global pattern cannot do safely.
  for f in "$@"; do
    case "$f" in
      apps/server/package.json|*/apps/server/package.json)
        perl -pi -e 's/"name": "t3"/"name": "d4research"/; s/"t3": "\.\/dist\/bin\.mjs"/"d4research": ".\/dist\/bin.mjs"/' "$f" ;;
      apps/server/scripts/cli.ts|*/apps/server/scripts/cli.ts)
        perl -pi -e 's/^(\s*)"t3",$/$1"d4research",/' "$f" ;;
    esac
    local p
    for p in $PINGDOTGG_RENAME_FILES; do
      case "$f" in
        "$p"|*/"$p") perl -pi -e 's/pingdotgg\/t3code/dimaggi-ai\/d4research/g' "$f" ;;
      esac
    done
  done
}

# Tracked text files, minus vendored/lockfile/patch paths we must never rewrite.
list_text_files() { # args: [pathspec...]
  git grep -Il '' -- "${@:-.}" \
    ':(exclude).repos' ':(exclude)pnpm-lock.yaml' ':(exclude)patches' \
    ':(exclude).plans' ':(exclude)apps/server/scripts/acp-mock-agent.ts' \
    ':(exclude)release-ops/merge-upstream.sh' \
    ':(exclude)docs/operations/upstream-merge.md' \
    ':(exclude)scripts/upstream-morph-map.test.ts' \
    2>/dev/null || true
}

ensure_upstream_remote() {
  git remote get-url "$UPSTREAM_REMOTE" >/dev/null 2>&1 \
    || git remote add "$UPSTREAM_REMOTE" "$UPSTREAM_URL"
  git fetch "$UPSTREAM_REMOTE" --quiet
}

# Commit a fully renamed copy of $1 with the given parents, and print its hash.
rebrand_commit() { # args: commit, message, parent...
  local ref="$1" message="$2"; shift 2
  local wt; wt="$(mktemp -d /tmp/d4r-upstream-rebrand.XXXXXX)"
  git worktree add --force --detach "$wt" "$ref" >/dev/null 2>&1
  local tree
  tree="$(
    cd "$wt"
    # Only files that hold an old name need rewriting. git's own text test keeps
    # sources with NUL literals (ChatComposer.tsx), which GNU grep calls binary.
    mapfile -t files < <(list_text_files | xargs -d '\n' grep -laE 't3|pingdotgg')
    apply_rename_map "${files[@]}"
    git add -A
    git write-tree
  )"
  git worktree remove --force "$wt"
  local parents=() parent
  for parent in "$@"; do parents+=(-p "$parent"); done
  git -c user.name="d4research-rebrand" -c user.email="rebrand@localhost" \
    commit-tree "$tree" "${parents[@]}" -m "$message"
}

cmd_prepare() {
  local ref="${1:-$UPSTREAM_REMOTE/main}"
  ensure_upstream_remote
  local base; base="$(git merge-base HEAD "$ref")"
  local short; short="$(git rev-parse --short "$ref")"
  echo "upstream ref: $ref ($short), merge-base: ${base:0:9}"
  echo "upstream commits to merge: $(git rev-list --count HEAD.."$ref")"

  # Rename the common ancestor as well as upstream. With an unrenamed ancestor,
  # every fork rename counts as a fork edit and conflicts with any upstream edit
  # beside it (measured 2026-12-22 on 1,909 commits: 864 content conflicts).
  local base_file; base_file="$(mktemp)"
  rebrand_commit "$base" \
    "chore: mechanical d4research rebrand of merge base ${base:0:11} (merge helper)" \
    "$base" > "$base_file" &
  local base_job=$!
  local renamed_base renamed
  renamed="$(rebrand_commit "$ref" "rebrand $short" "$ref")"
  wait "$base_job"
  renamed_base="$(cat "$base_file")"
  rm -f "$base_file"
  renamed="$(git -c user.name="d4research-rebrand" -c user.email="rebrand@localhost" \
    commit-tree "$renamed^{tree}" -p "$renamed_base" -p "$ref" \
    -m "chore: mechanical d4research rebrand of upstream $short (merge helper)")"
  git branch -f "$REBRAND_BRANCH" "$renamed"
  echo "prepared branch: $REBRAND_BRANCH"
  echo "next: bash release-ops/merge-upstream.sh preview"
}

# Patterns that must not exist outside known-good locations. Notably absent:
# pingdotgg/t3code (legitimate in test fixtures + README attribution) and bare
# `t3 serve`-style prose (kept lineage docs) — audit those by eye instead.
LEAK_PATTERNS='@t3tools
com\.t3tools\.t3code
"t3/
npx t3[ @]
bunx t3[ @]
npm view t3@
--filter t3($|[" ])
--filter=t3\.\.\.
t3-artifact\.tgz
node_modules[/\\]+t3[/\\]'

# Keep this list empty unless a compatibility identifier is both intentional
# and too narrowly scoped for the explicit exclusions above.
KNOWN_GAP_EXCLUDES=()

leak_grep() { # args: pattern, extra git-grep args...; returns 0 if leaks found
  local pat="$1"; shift
  local status=0 test_excludes=()
  [ "$pat" != "$TAG_PATTERN" ] || test_excludes=(':(exclude)*.test.ts' ':(exclude)*.test.tsx')
  git grep -nE -e "$pat" "$@" -- . \
    ':(exclude).repos' ':(exclude)pnpm-lock.yaml' ':(exclude)patches' \
    ':(exclude).plans' ':(exclude)release-ops/merge-upstream.sh' \
    ':(exclude)docs/operations/upstream-merge.md' ':(exclude)scripts/upstream-morph-map.test.ts' \
    "${test_excludes[@]}" \
    "${KNOWN_GAP_EXCLUDES[@]}" || status=$?
  if [ "$status" -gt 1 ]; then
    echo "git grep failed while checking pattern '$pat' (status $status)" >&2
  fi
  return "$status"
}

# Match the exact pair of parents in this checkout, even when resolution took several days.
client_baseline_path() {
  git rev-parse --git-path "d4-client-perf-$1-$2.json"
}

check_client_baseline() {
  local base incoming baseline
  if incoming="$(git rev-parse --verify --quiet MERGE_HEAD)"; then
    base="$(git rev-parse HEAD)"
  elif incoming="$(git rev-parse --verify --quiet HEAD^2)"; then
    base="$(git rev-parse HEAD^1)"
  else
    return 0
  fi
  baseline="$(client_baseline_path "$base" "$incoming")"
  if [ -f "$baseline" ]; then
    echo "Comparing client replay against $baseline"
    node scripts/benchmark-client.mjs "$baseline"
  else
    echo "No client baseline for this merge in this checkout. Timing comparison skipped."
  fi
}

cmd_check() {
  local bad=0 map_bad=0 pat
  node "$MORPH_MAP" check || map_bad=1
  while IFS= read -r pat; do
    if leak_grep "$pat"; then
      echo "^^ LEAK: pattern '$pat' found" >&2
      bad=1
    else
      local status=$?
      if [ "$status" -gt 1 ]; then
        return "$status"
      fi
    fi
  done <<< "$LEAK_PATTERNS"
  if [ "$bad" -eq 0 ]; then
    echo "check clean: no upstream identifiers leaked"
    [ "$map_bad" -eq 0 ] || return 1
    check_client_baseline || return $?
  else
    echo "FAIL: upstream identifiers present — run: bash release-ops/merge-upstream.sh rename" >&2
  fi
  return "$bad"
}

cmd_preview() {
  git rev-parse --verify --quiet "$REBRAND_BRANCH" >/dev/null \
    || { echo "no $REBRAND_BRANCH branch — run prepare first" >&2; exit 1; }
  local out; out="$(mktemp)"
  local tree=""
  if git merge-tree --write-tree --merge-base="$REBRAND_BRANCH^1" --name-only HEAD "$REBRAND_BRANCH" > "$out" 2>&1; then
    tree="$(head -1 "$out")"
    echo "CLEAN merge (no conflicts). Result tree: $tree"
  else
    tree="$(head -1 "$out")"
    echo "content conflicts:       $(grep -c '^CONFLICT (content)' "$out" || true)"
    echo "modify/delete conflicts: $(grep -c '^CONFLICT (modify/delete)' "$out" || true)"
    echo "--- conflicted files (first 40) ---"
    grep '^CONFLICT' "$out" | sed 's/^CONFLICT ([^)]*): //' | sort -u | awk 'NR<=40'
  fi
  echo "--- upstream-identifier leaks in the merged result (want: none outside deleted clusters) ---"
  echo "    Review removed integrations against docs/operations/upstream-merge.md."
  echo "    Keep pullRequest, sourceControl and mobile agent-awareness."
  local pat leaks="" matches status
  while IFS= read -r pat; do
    status=0
    matches="$(git grep -lE -e "$pat" "$tree" 2>"$out.grep-error")" || status=$?
    if [ "$status" -gt 1 ]; then
      cat "$out.grep-error" >&2
      rm -f "$out" "$out.grep-error"
      return "$status"
    fi
    [ "$pat" != "$TAG_PATTERN" ] || matches="$(printf '%s' "$matches" | grep -vE '\.test\.tsx?$' || true)"
    leaks+="$(printf '%s' "$matches" | sed "s/^$tree://")"$'\n'
  done <<< "$LEAK_PATTERNS"
  printf '%s' "$leaks" | grep -vE 'pnpm-lock|\.repos/|\.plans/' \
    | grep -vE 'docs/(internals/server-updates|operations/release|user/background-service)\.md' \
    | sort -u | grep . || echo "none"
  rm -f "$out" "$out.grep-error"
  # Without rename detection a move lists its former path as well as the new one.
  git diff --no-renames --name-only -z "HEAD...$REBRAND_BRANCH" | node "$MORPH_MAP" report \
    || echo "morph map report unavailable; read release-ops/upstream-morph-map.json by hand" >&2
}

cmd_merge() {
  git rev-parse --verify --quiet "$REBRAND_BRANCH" >/dev/null \
    || { echo "no $REBRAND_BRANCH branch — run prepare first" >&2; exit 1; }
  [ -z "$(git status --porcelain)" ] || { echo "working tree not clean" >&2; exit 1; }
  # Record the renamed ancestor in our history so Git compares both sides with it.
  # It holds no upstream change that HEAD lacks, so the tree stays ours.
  git merge -q -s ours --no-ff "$REBRAND_BRANCH^1" \
    -m "chore: record the rebranded merge base (merge helper)"
  local baseline
  baseline="$(client_baseline_path "$(git rev-parse HEAD)" "$(git rev-parse "$REBRAND_BRANCH")")"
  echo "Recording pre-merge client replay in $baseline"
  node scripts/benchmark-client.mjs > "$baseline.tmp"
  mv "$baseline.tmp" "$baseline"
  echo "merging $REBRAND_BRANCH into $(git branch --show-current)…"
  # rerere replays resolutions recorded in an earlier merge; zdiff3 also shows the common base.
  git config rerere.enabled true
  # Never commits: a merge without conflicts can still use a name our side stopped importing.
  local conflicts=0
  git -c merge.conflictStyle=zdiff3 -c merge.renameLimit=20000 \
    merge --no-ff --no-commit "$REBRAND_BRANCH" || conflicts=1
  # Git also exits nonzero when it could not start the merge.
  git rev-parse --verify --quiet MERGE_HEAD >/dev/null || exit "$conflicts"
  [ "$conflicts" -eq 0 ] || cmd_resolve
  echo ""
  [ "$conflicts" -eq 0 ] || echo "Resolve the files listed above."
  echo "Before committing the merge, run:"
  echo "  bash release-ops/merge-upstream.sh rename   # re-neutralize any old names"
  echo "  vp i                                        # refresh dependencies"
  echo "  effect-tsgo tsrs --noEmit                   # in each package; finds names we no longer import"
  echo "  vp run i18n:generate                        # in apps/web and apps/mobile, then vp fmt"
  echo "  bash release-ops/merge-upstream.sh audit    # upstream lines the result lacks"
  echo "  bash release-ops/merge-upstream.sh unwired  # upstream code nothing here uses or that is missing"
  echo "  bash release-ops/merge-upstream.sh check    # map, names and client replay"
  echo "See docs/operations/upstream-merge.md for the resolution rules."
  return "$conflicts"
}

cmd_resolve() {
  node release-ops/merge-resolve.mjs
}

cmd_rename() {
  local files
  mapfile -t files < <(list_text_files "$@")
  [ "${#files[@]}" -gt 0 ] || { echo "no matching text files"; return 0; }
  apply_rename_map "${files[@]}"
  [ "$#" -gt 0 ] || node release-ops/brand-copy.mjs
  git diff --stat | tail -3
  echo "rename pass done (idempotent — empty diffstat above means nothing needed renaming)"
}

case "${1:-}" in
  prepare) shift; cmd_prepare "$@" ;;
  preview) cmd_preview ;;
  merge)   cmd_merge ;;
  resolve) cmd_resolve ;;
  audit)   node release-ops/merge-resolve.mjs audit ;;
  unwired) shift; node release-ops/merge-unwired.mjs "$@" ;;
  rename)  shift; cmd_rename "$@" ;;
  rename-copies) shift; apply_rename_map "$@" ;; # used by merge-resolve.mjs on temporary files
  check)   cmd_check ;;
  *) sed -n '2,26p' "$0"; exit 2 ;;
esac
