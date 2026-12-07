# Tool Guard internals

> For maintainers. Using d4research? See [docs/user/tool-guard.md](../user/tool-guard.md).

Tool Guard is an optional, environment-local policy layer over provider tool calls. The engine
(`tg`) lives in the separate [tool-guard-core](https://github.com/dimaggi-ai/tool-guard-core)
repository; this repo contains the policy profiles (`ops/tool-guard/profiles/`), the hook wrappers
(`scripts/t3research-tool-guard-hook{,.ps1}` and `scripts/t3research-tool-guard-agy-hook{,.ps1}`),
and the managed lifecycle that installs them.

## How interception works

Providers call the guard through their native pre-tool-use hook mechanisms. The lifecycle writes a
`PreToolUse` hook entry (matcher:
`Bash|Edit|Write|NotebookEdit|run_command|write_to_file|replace_file_content|multi_replace_file_content`)
into the provider hook configs enumerated by `externalToolGuardHookPaths` in
[`toolGuardLifecycle.ts`][lifecycle]: `~/.claude/settings.json`, `~/.codex/hooks.json`, plus the
Gemini/Agy configs (`~/.gemini/settings.json`, with hooks under `~/.gemini/config/hooks.json`). On
Windows the hook command wraps the `.ps1` adapter in
`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "..."`.

Codex needs two extra steps. It skips a user hook until that hook's hash is recorded as trusted in
`~/.codex/config.toml`, so install and enable record it through the Codex app server
(`hooks/list`, then `config/batchWrite`); Codex owns the hash format. Codex also accepts only
`deny` from a `PreToolUse` hook and runs an `ask` as allow, so the Codex entry passes
`--escalate-as-deny`: the wrapper turns a review rule into a block whose reason tells the agent to
ask the user, and prints nothing on allow.

Agy runs a headless `ask` as allow, so its wrapper turns a review rule into a block.

Grok has no managed entry of its own: it runs the hooks in `~/.claude/settings.json`, so it picks
up the Claude entry. It sends `toolName`/`toolInput` instead of Claude's `tool_name`/`tool_input`,
and the wrapper renames them when `GROK_HOOK_EVENT` is set. A Grok hook `ask` overrides
always-approve and reaches T3 as an ACP permission request, which T3's full-access policy approves,
so in full access the Grok adapter sets `T3RESEARCH_TOOL_GUARD_ESCALATE=deny` and the wrapper
blocks instead.

Pi has no hook config. The d4research Pi extension
(`packages/provider-pi/src/server/mcpExtensionSource.ts`) runs the wrapper named by
`T3RESEARCH_TOOL_GUARD_HOOK` for `bash`, `edit`, and `write` before its runtime-mode checks, and
shows an `ask` as a normal approval.

OpenCode has no hook config either; its guard is a plugin file. The lifecycle renders
`scripts/t3research-tool-guard-opencode-plugin.js` (managed integration root substituted) into
`$XDG_CONFIG_HOME/opencode/plugin/t3research-tool-guard.js` on install, enable, and server start,
and removes it on disable. It writes the plugin before it switches the runtime on: OpenCode reads
plugins only when a server starts, and a server that started with the switch on but no plugin
would stay unguarded until it idled. It never writes over or removes a symbolic link, a directory, or a file
without the managed marker, including an empty one. OpenCode's `tool.execute.before` can only allow or throw, so the
plugin passes `-escalate-as deny` and stops the call on any non-allow verdict, including an `ask`
or a reply with no decision. OpenCode calls every function a plugin module exports as a plugin, so
the default export is the only export. An unmanaged Tool Guard plugin in any directory OpenCode
loads global plugins from (`plugin/` or `plugins/` under `$XDG_CONFIG_HOME/opencode` or
`~/.opencode`) counts as an external hook: install refuses, and replace renames it with a
`.replaced-by-d4research` suffix.

The wrapper script exits immediately (allowing the tool) unless `T3RESEARCH_TOOL_GUARD_MODE` is
set. The Claude, Codex, Agy, Grok, and Pi adapters set that variable per provider process through
`toolGuardEnvironment` ([`toolGuardRuntime.ts`][runtime]), but only while the managed integration
is enabled. This creates a double gate: a hook entry alone does nothing outside a session launched
by an enabled d4research environment. An OpenCode server serves threads in several runtime modes,
so it gets only the switch and the Core path from `sharedToolGuardEnvironment`, which sets both to
empty strings when unused so values inherited from d4research's own shell cannot turn the plugin
on. The server reads its environment at spawn: an idle shared server restarts when the switch
changes, while a busy one keeps its setting, and sessions opened meanwhile join it, until every
borrower releases it. A per-session server keeps its setting for the session. A configured
external OpenCode server URL is not started by d4research and is not guarded.

When active, the wrapper runs `tg hook` with `-policy-dir`, `-mode`, an audit log at
`<data-dir>/decisions.jsonl`, a `-protect-path` list, and
`-fail-closed-tools bash,write,edit,notebookedit` (those tools deny when the engine itself fails).
The protected paths are the policy directory, the managed install directory (binary, wrappers,
profiles, and audit log), an absolute `tg` binary path, the provider hook configs listed above,
`~/.claude/settings.local.json`, `~/.claude/hooks`, the OpenCode config directories
(`$XDG_CONFIG_HOME/opencode` and `~/.opencode`), and in every project the `.opencode` directory,
`opencode.json`, and `opencode.jsonc`, because a plugin, tool, or config written there runs on
OpenCode's next start outside any check. The whole `.opencode` directory is protected, so a
renamed or linked directory cannot bring one in. The project entries are Core `**`
patterns from the filesystem root; on Windows they cover the drive of the working directory.
Changing these project files therefore needs a human while the guard is on. Core cannot tell a
read from a write in some shell commands, so one that names such a path, such as
`git add opencode.json` or `rg x opencode.json`, is denied too; `cat` and path-less `git` and
`rg` commands are not. Matching is byte-exact, so a differently cased name on a case-insensitive
filesystem is not covered. The OpenCode plugin protects the same paths. A write to
any of them is denied before policy evaluation. The wrapper does
not pass Core's `-protect-self`, because that flag protects all of `~/.claude` and would block
Claude's own memory and plan files. `T3RESEARCH_TOOL_GUARD_BIN`,
`T3RESEARCH_TOOL_GUARD_DATA_DIR`, and `T3RESEARCH_TOOL_GUARD_POLICY_DIR` override binary, audit
directory, and policy directory.

### Escalation reviewer

When Core supports it (`tg hook -h` lists `-escalation-reviewer-max-score`), the bundled
`scripts/t3research-tool-guard-reviewer` is executable, and `decide` is on `PATH`, the wrapper
passes `-escalation-reviewer` and `-escalation-reviewer-max-score`
(`T3RESEARCH_TOOL_GUARD_REVIEW_MAX_SCORE`, default `0.10`). Core then sends each `ask` with one
parameter spelling to the reviewer, which asks the local decision model whether the command
would cause irreversible harm, data loss, or a secret leak. A score at or below the maximum
turns the `ask` into an allow; a higher score, a non-shell tool, or any reviewer error keeps the
`ask`. Core writes the review into the call's audit record as `deep_eval_result`, inside the hash
chain. `T3RESEARCH_TOOL_GUARD_MODEL=0` turns the reviewer off. The wrapper tags calls from
harnesses with no approval dialog (`--escalate-as-deny`) with agent id
`t3research-local-no-dialog`, because a cleared escalation there runs with no human ever seeing it.

## Mode mapping

Every runtime mode, including `full-access`, runs the guard in `enforcement`. Full access lifts the
provider's own approval prompts; Tool Guard's deny and review rules still apply. The adapters pass
the runtime mode as `T3RESEARCH_RUNTIME_MODE` and `T3RESEARCH_TOOL_GUARD_PROFILE`.

The server still regenerates the shadow profile (`ops/tool-guard/profiles/local-coding-shadow/`)
from the enforcement policy on every policy write ([`toolGuardPolicy.ts`][policy],
`writeToolGuardPolicy`), but no runtime mode selects it.

## Policy format

`ops/tool-guard/profiles/local-coding/policy.yaml` is the bundled profile. Its shape mirrors the
`ToolGuardPolicy` interface in
[`packages/contracts/src/toolGuardPolicy.ts`](../../packages/contracts/src/toolGuardPolicy.ts):

- header: `policy_id`, `name`, `version`, `status`, `mode` (`enforcement` | `shadow`)
- `scope`: `tool_names` (`bash`, `shell`, `run_command`) and `tool_groups`
- `rules[]`: `rule_id`, `rule_type: regex`, `conditions` (a `field`/`operator`/`value` matcher or
  `and`/`or` combinations, matching mostly on `parameters.command`), `effect`
  (`deny` | `escalate` | `allow`), and a `citation.excerpt` explaining the rule.

The bundled rules deny recursive deletion of system/home paths and secret exfiltration over the
network. They escalate (require human review) recursive/forced deletes, git history rewrites
and pushes, GitHub publishing actions, npm publishes, and privileged Docker use.

## Managed lifecycle

[`toolGuardLifecycle.ts`][lifecycle] implements the actions `install`, `replace-external`,
`enable`, `disable`, and `uninstall`, exposed over `POST` on the HTTP surface in
[`http.ts`](../../apps/server/src/http.ts) next to `GET /api/tool-guard/status` and the
`GET`/`PUT` pair on `/api/tool-guard/policy`.

- **install** copies the platform hook wrappers and the profiles into the environment's
  d4research data directory (a versioned manifest records `enabled` and `installedAt`), then
  writes the managed hook entries into the provider configs. It never copies Core: the server
  resolves the system `tg` (`findToolGuardBinary`) at startup and on enable, and passes its
  absolute path to provider processes as `T3RESEARCH_TOOL_GUARD_BIN`, so replacing that file
  updates every provider at once. Startup deletes the `bin/` copy that older installs made. Install refuses
  to run while an external (non-managed) Tool Guard hook is present.
- **replace-external** removes only hook entries identified as Tool Guard from the provider
  configs, preserves unrelated hooks, then installs the managed integration. Removed external
  entries are not restored by a later uninstall.
- **enable** / **disable** toggle the manifest flag, add or remove the managed hook entries, and
  flip `setToolGuardRuntimeEnabled` so provider processes stop receiving the guard variables.
- **uninstall** removes the managed installation and hook entries entirely.

[`toolGuardStatus.ts`][status] classifies the environment (`classifyToolGuardIntegration`) into
`managed`, `disabled`, `external`, or unavailable states by combining the manifest, the detected
binary, and hook scans of the provider configs (managed hooks are recognized by the
`t3research-tool-guard-hook` marker). The status payload drives the Settings UI, including
`canReplaceExternal` and the list of `externalHookConfigPaths`.

## Policy visibility and editing

`readToolGuardPolicy` ([apps/server/src/toolGuardPolicy.ts][policy]) resolves the active
`local-coding` policy from the managed profiles first and falls back to the bundled profiles
(`D4RESEARCH_TOOL_GUARD_RESOURCES`/profiles, the packaged `tool-guard/profiles` beside the build,
or `ops/tool-guard/profiles` in a checkout). The response carries
`ToolGuardPolicySource = "managed" | "bundled"`.

The web page **Settings → Tool Guard** (`/settings/tool-guard`,
`apps/web/src/components/settings/ToolGuardSettingsPanel.tsx`) displays each rule as a card
showing its effect, citation, and condition summary. You can create, edit, or delete rules via
`RuleEditDialog` (persisted through `PUT /api/tool-guard/policy`) only when the managed
integration is installed and the policy source is `managed`. If the source is `bundled`, the rules
are read-only, allowing users to inspect the policy before installing.

## Audit

Decisions append to `decisions.jsonl` under the managed data directory, which defaults to
`$T3CODE_HOME/userdata/tool-guard`, or the `audit/` directory beside an installed profile tree.
Settings → Tool Guard → Reviewed escalations lists reviewed escalations from the last 4 MiB of the
managed log (`GET /api/tool-guard/reviews`, [`toolGuardReviews.ts`][reviews]): rule, agent,
score against the maximum, model, and outcome. Escalations cleared on a no-dialog harness are
shown in red. The log stores no command text. `tg verify -file <log>` checks the chain.

[lifecycle]: ../../apps/server/src/toolGuardLifecycle.ts
[status]: ../../apps/server/src/toolGuardStatus.ts
[policy]: ../../apps/server/src/toolGuardPolicy.ts
[reviews]: ../../apps/server/src/toolGuardReviews.ts
[runtime]: ../../packages/shared/src/toolGuardRuntime.ts
