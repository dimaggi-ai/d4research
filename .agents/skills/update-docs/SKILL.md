---
name: update-docs
description: Review the whole d4research codebase and bring docs/ plus the product contracts spec up to date. Use when asked to "update docs", "refresh documentation", "update product contracts", "update specs", or after landing a feature that changes architecture, providers, tool guard, handoff, or the contracts package.
---

# Update Project Documentation & Product Contracts

Regenerate and verify the documentation set in `docs/` and the product-contract
spec derived from `packages/contracts/src`. Every claim written into docs MUST
be verified against current source — never copy forward stale prose.

## Scope

- `docs/README.md` — index; must list every doc file with a one-line description.
- `docs/architecture/` — cross-cutting design docs.
- `docs/internals/` — subsystem internals (providers, tool-guard, handoff
  compression, connection runtime, workspace layout, CI, scripts…).
- `docs/internals/product-contracts.md` — summary of the core modules in the
  contracts package: what each one governs, its key exported schemas/unions,
  and which sides consume it (server / web / desktop / mobile). It is not a
  full catalog.
- `docs/operations/` — release, observability, QA.
- `docs/user/` — user-facing guides (install, providers, tool guard,
  permission modes, keybindings…).

## Procedure

1. **Diff-driven survey.** `git log --oneline -60` and `git diff --stat
   <last-docs-commit>..HEAD` to find what changed since docs were last touched
   (find it with `git log --oneline -20 -- docs/`). Read the touched
   subsystems' source as well as the commit messages.
2. **Contracts summary.** Check each section of
   `docs/internals/product-contracts.md` against its module in
   `packages/contracts/src`. Delete sections for removed modules and update key
   exports (schemas, unions, method maps like `WS_METHODS` /
   `ORCHESTRATION_V2_WS_METHODS`) where they changed. Add a section only for a
   module that other parts of the system are built on. Note cross-module
   relationships (rpc.ts aggregation, environmentHttp.ts HTTP mirror,
   baseSchemas.ts branded IDs).
3. **Verify stale claims.** For each doc that names counts, defaults, paths,
   env vars, model lists, or port numbers, grep the source for the current
   value (e.g. built-in driver list in
   `apps/server/src/provider/builtInDrivers.ts`, tool-guard mode mapping in
   `packages/shared/src/toolGuardRuntime.ts`, handoff defaults in
   `packages/contracts/src/settings.ts`). Fix in place.
4. **Coverage check.** Confirm docs exist for: provider adapter system + each
   built-in driver, tool guard (modes, managed lifecycle, external hooks,
   policy editor), provider handoff + local Memo + context compression,
   composer (mentions/skills/slash commands), context-window & token usage,
   preview/browser automation, settings surface, workspace file
   index/browser. Create a missing doc in the matching directory, following
   neighboring files' tone and heading style.
5. **Index.** Update `docs/README.md` so it lists exactly the current doc
   files.
6. **Fan out when large.** If more than ~3 subsystems changed, delegate one
   read-only exploration subagent per subsystem (providers, tool-guard,
   web/composer, contracts) and write docs from their verified reports; keep
   authorship (the writing) in one place for consistent voice.

## Rules

- Only modify files under `docs/`. Never "fix" code to match docs — file the
  discrepancy in the final report instead.
- Keep the existing four-directory taxonomy; do not invent new top-level dirs.
- Cite nothing you have not confirmed in code during this run.
- Do not commit unless explicitly asked; leave changes for review.
- Finish with a report: files created/updated (one line each) + a list of
  code-vs-docs discrepancies that need a human/code decision.
