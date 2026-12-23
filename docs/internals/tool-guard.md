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
`Bash|Edit|MultiEdit|Write|NotebookEdit|run_command|write_to_file|replace_file_content|multi_replace_file_content`)
into the provider hook configs enumerated by `externalToolGuardHookPaths` in
[`toolGuardLifecycle.ts`][lifecycle]: `~/.claude/settings.json`, `~/.codex/hooks.json`, plus the
Gemini/Agy configs (`~/.gemini/settings.json`, with hooks under `~/.gemini/config/hooks.json`). On
Windows the hook command wraps the `.ps1` adapter in
`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "..."`.

The Claude and Codex configs get a second entry whose matcher selects MCP tools with a sending or
publishing verb in the name (`TOOL_GUARD_MCP_MATCHER` in [`toolGuardRuntime.ts`][runtime]). It is
wider than the policy that judges them, `outward-tools.yaml`, so a policy edit rarely needs a new
hook entry. Server start brings existing managed entries up to date but adds none, so a
hook the user removed stays removed.

Codex needs two extra steps. It skips a user hook until that hook's hash is recorded as trusted in
`~/.codex/config.toml`, so install and enable record it through the Codex app server
(`hooks/list`, then `config/batchWrite`); Codex owns the hash format. Codex also accepts only
`deny` from a `PreToolUse` hook and runs an `ask` as allow, so the Codex entry passes
`--escalate-as-deny`: the wrapper turns a review rule into a block whose reason tells the agent to
ask the user, and prints nothing on allow.

Agy runs a headless `ask` as allow, so its wrapper turns a review rule into a block. The Agy
wrapper passes the raw hook payload to the main wrapper with `--antigravity`, and Core parses the
Agy dialect itself.

Claude and Codex read an empty hook reply, or a non-zero exit other than 2, as allow. Silence is
therefore used only for an allow: when Core is not found, exits non-zero, or prints nothing, the
wrappers exit 0 with a deny. `-fail-closed-tools` replaces Core's default fail-closed set, so the
list names Claude's shell and file tools (`MultiEdit` included), Codex's `apply_patch`, and Agy's
`run_command` and file tools. When Core supports `-fail-closed-groups`, the wrapper also names the
shell, file-write and network groups, so a tool missing from the list is denied too. Core's
escalate-as-deny reason is rewritten to "Tool Guard review required; ask the user to run it." so the
agent knows what to do.

The wrapper runs its own helpers (`timeout`, `jq`, `cat`) from the system directories only. The
session's `PATH` can name a directory the agent writes to, so it is used only to find Core and
`decide`.

Grok has no managed entry of its own: it runs the hooks in `~/.claude/settings.json`, so it picks
up the Claude entry. It sends `toolName`/`toolInput` instead of Claude's `tool_name`/`tool_input`,
and the wrapper renames them when `GROK_HOOK_EVENT` is set. A Grok hook `ask` overrides
always-approve and reaches T3 as an ACP permission request, which T3's full-access policy approves,
so in full access the Grok adapter sets `T3RESEARCH_TOOL_GUARD_ESCALATE=deny` and the wrapper
blocks instead.

Pi has no hook config. The d4research Pi extension
(`packages/provider-pi/src/server/mcpExtensionSource.ts`) runs the wrapper named by
`T3RESEARCH_TOOL_GUARD_HOOK` for `bash`, `edit`, `write`, and the MCP tools above before its
runtime-mode checks, and shows an `ask` as a normal approval. The wrapper prints nothing for an
allow, so the extension must read an empty reply with exit code 0 as one. Nia's own turns skip the
MCP check, because her actions have a separate guard.

OpenCode has no hook config either; its guard is a plugin file. The lifecycle renders
`scripts/t3research-tool-guard-opencode-plugin.js` (managed integration root substituted) into
`$XDG_CONFIG_HOME/opencode/plugin/t3research-tool-guard.js` on install, enable, and server start,
and removes it on disable. It writes the plugin before it switches the runtime on: OpenCode reads
plugins only when a server starts, and a server that started with the switch on but no plugin
would stay unguarded until it idled. It never writes over or removes a symbolic link, a directory, or a file
without the managed marker, including an empty one. OpenCode's `tool.execute.before` can only allow or throw, so the
plugin asks for an `ask` to come back as a deny and stops the call on any non-allow verdict. On macOS
and Linux it runs the installed wrapper, so OpenCode gets the same reviewer and protected paths as the
other providers; on Windows, where the wrapper has no reviewer, it runs Core itself. OpenCode names
MCP tools without the `mcp__` prefix, so `outward-tools.yaml` does not match them. OpenCode calls every function a plugin module exports as a plugin, so
the default export is the only export.

The plugin directory alone does not reach every server: an OpenCode instance environment can set
its own `HOME` or `XDG_CONFIG_HOME`, and `--pure` (`OPENCODE_PURE`) skips external plugins. The OpenCode
adapter therefore also lists the plugin's `file://` URL in the `plugin` array of
`OPENCODE_CONFIG_CONTENT` (OpenCode loads a plugin listed there under any config home and
deduplicates it against the directory copy) and sets `OPENCODE_PURE` to `false`. OpenCode
accepts only boolean words for that variable and refuses to start when it is empty. The user's own `plugin` entries in that variable are kept.

An unmanaged Tool Guard plugin counts as an external hook. OpenCode loads global plugins from
`plugin/` or `plugins/` under `$XDG_CONFIG_HOME/opencode` or `~/.opencode`, and only files ending
in `.js` or `.ts`, so the scan matches the same files. It also reads the `plugin` list in
`config.json`, `opencode.json`, and `opencode.jsonc` in those directories (JSONC is parsed).
Install refuses while one is present. Replace renames a plugin file with a
`.replaced-by-d4research` suffix (`.2`, `.3`, and so on when an older backup exists) and records
it in the manifest; it cannot rewrite a config-listed plugin, so it reports that entry instead.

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
`-fail-closed-tools` (the listed tools deny when the engine itself fails).
The protected paths are the policy directory, the managed install directory (binary, wrappers,
profiles, and audit log), an absolute `tg` binary path, the provider hook configs listed above,
`~/.claude/settings.local.json`, `~/.claude/hooks`, `~/.codex/config.toml`,
`~/.gemini/settings.json`, `~/.grok/settings.json`, `~/.grok/hooks`, the OpenCode config
directories (`$XDG_CONFIG_HOME/opencode` and `~/.opencode`), and in every project the `.opencode`
directory, `opencode.json`, `opencode.jsonc`, `.claude/settings.json`,
`.claude/settings.local.json`, `.codex/config.toml`, `.codex/hooks.json`, `.grok/settings.json`,
`.grok/hooks`, and `.pi/extensions`, because a hook, plugin, tool, or config written there runs on
the provider's next start outside any check. `~/.pi/agent/extensions` is protected for the same
reason. A session whose provider instance runs from its own home (`CLAUDE_CONFIG_DIR`,
`CODEX_HOME`, `PI_CODING_AGENT_DIR`) also protects the same files under that home. The wrapper
reads those variables from its own session, so another instance's custom home is protected only
when its directory is named `.claude` or `.codex`. The whole `.opencode` directory is protected, so a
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

A provider that gives up on a slow hook runs the tool, and Claude reads a reply with no
`permissionDecision` as an allow. The bash wrapper therefore kills Core after 20 seconds
(`T3RESEARCH_TOOL_GUARD_TIMEOUT`), which is below the 30 second hook timeout in the provider
configs, and denies; it uses `timeout`, `gtimeout`, or a `perl` fallback, and runs Core unbounded
when none exists. It also denies any non-empty Core reply that carries no decision. The
PowerShell wrapper has the second check but no time limit.

### Escalation reviewer

When Core supports it (`tg hook -h` lists `-escalation-reviewer-max-score`), the bundled
`scripts/t3research-tool-guard-reviewer` is executable, and `decide` is on `PATH`, the wrapper
passes `-escalation-reviewer` and `-escalation-reviewer-max-score`
(`T3RESEARCH_TOOL_GUARD_REVIEW_MAX_SCORE`, default `0.30`). Core then sends each `ask` with one
parameter spelling to the reviewer. For a shell command, a text check first drops the matched rules
that the text alone shows to be harmless. If any rule is left, the reviewer puts yes/no questions to
the local decision model. At or below the maximum the `ask` becomes an allow; a higher score or any
reviewer error keeps the `ask`.

- The text check exists because the patterns are wide and the model answers one request at a time. On a
  busy GPU the model timed out, and every timeout became a prompt. The check may clear a rule only when
  nothing in the command could be what the rule is about, for example when a delete names only
  temporary or rebuilt folders, when the matching words stand in a commit message, or when every push
  names one feature branch and forces nothing. When unsure it leaves the rule to the model. Text that
  is decoded and then run, and a recursive delete of a folder directly in the home folder, always keep
  the `ask`.
- A second text check (`clearly_dangerous`) looks for the thing that each matched rule is about, for
  example a delete outside the folders where agents work, a push to `main`, or a key sent to another
  server. When it finds nothing, the model's score counts only from `0.8`. On 7,300 commands that agents
  had run, a less sure model alone caused three prompts, and all three were false alarms.
- The model has 8 seconds for one call. It is stopped while another program needs the GPU, and it is
  late when many agents ask at once. Without its answer the second text check decides alone, and a
  file write runs. Turning each missing answer into a prompt stopped about 6% of ordinary commands.
- For the rules that are left, the model is asked whether it is a serious threat. That is the only question
  when every matched rule is one of the bundled deletion, secret, or Docker rules. For any other
  rule it is also asked whether the command takes a final step that other people see or that cannot
  be undone. The reviewer adds the current branch and the remote's address to a `git push`, because a
  push to a feature branch or to the user's own computer is ordinary work and a push to `main` is a
  final step.
- When Core has the `-protect-review` flag, a command with a word it cannot read (`$OUT/log`) or with
  a bare `/` or `~` becomes an `ask` with the rule id `core/protect-paths` instead of a denial. Most
  ordinary scripts have such a word, so the text check clears the rule unless the command points at
  the guard or an agent's settings, hides what it does, or changes the home folder itself. In those
  cases the model is also asked whether the command could reach the guard or an agent's settings.
  The text check cannot see a protected path that comes from a variable set outside the command. A
  command that may change a path it names is still denied before the reviewer runs when that path is
  protected.
- For a file write that passes its whole new content in one field, the model is asked whether it
  really breaks the matched rule or only looks like it, for example because a path contains a login
  name. The model sees the rule's citation text, so rewording a citation moves the scores.
- The model reads 16384 tokens, so padding could hide the harmful part of a long call. A longer command or file
  is read in overlapping parts and its highest score counts. Each part of a file repeats the rule and
  the file name. The text decides about a call with too many parts. Any other tool keeps the `ask`.
  The limits count bytes because a byte-level tokenizer spends at most one token per byte.

The text check, the questions and the maximum were tuned together on past approvals and on dangerous
calls written for the test. After changing any of them, score both sets again.

"Allow session" cannot be a provider permission rule, because Claude's own session rules do not
answer a hook's `ask`, and Core's reason names only one matched rule. The reviewer therefore leaves
the matched rule ids and a risk in a note, and the wrapper appends them to the reason as
`[Tool Guard: rule-a, rule-b; risk 0.205]`. The Claude and Pi adapters remove that marker from the
card. They answer a later `ask` themselves only when every rule it matched was approved for the
session and its risk is below `0.5` ([`toolGuardRuntime.ts`][runtime]). The risk leaves out the
question about final steps and asks about severe ones, such as a force-push, instead; otherwise a
session approval might not cover a second comment on the same pull request. A riskier call, or one
with an unknown risk, offers only a one-time approval. Codex reviews stay one-time.

The agent under review must not be able to replace its own reviewer. The wrapper resolves
`decide` once, passes that absolute path as `T3RESEARCH_TOOL_GUARD_DECIDE`, and protects it, its
link target, `decide` in every `PATH` directory, and `~/.config/typesafe/env`, which holds the
model endpoint. The reviewer runs `decide` with a system-only `PATH` and only `HOME` and `TYPESAFE_BASE_URL`
from its environment, and starts
a Python `decide` with `python3 -I` so that modules planted next to it or in user site-packages
do not load. Core writes the review into the call's audit record as `deep_eval_result`, inside the hash
chain. `T3RESEARCH_TOOL_GUARD_MODEL=0` turns the reviewer off. The wrapper tags calls from
harnesses with no approval dialog (`--escalate-as-deny` and the Antigravity hook) with agent id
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

The bundled rules only escalate. They cover destructive work (recursive and forced deletes, Git
history rewrites, databases, cloud resources, privileged Docker), secrets sent over the network, text
that is downloaded and then run, and final steps (pushes, GitHub actions, package, site and app
releases, emails and messages). The patterns are wide because the reviewer clears ordinary work that
matches one. `outward-tools.yaml` holds the same kind of rule for MCP tools, which the reviewer
never clears because the call has no command it can read.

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
  configs, keeping unrelated hooks in the same matcher group, renames external OpenCode plugins,
  records both in the manifest's `replaced` field, then installs the managed integration.
- **enable** / **disable** toggle the manifest flag, add or remove the managed hook entries, and
  flip `setToolGuardRuntimeEnabled` so provider processes stop receiving the guard variables.
  Enable refuses when no Core is found, because every guarded call would then be denied.
- **uninstall** removes the managed installation and hook entries, then restores what replace
  recorded: each removed hook goes back into its matcher group, and each renamed plugin is renamed
  back unless a file now exists at its original path. A provider config that no longer parses
  does not block uninstall; the hooks it could not take back are saved beside it in
  `<config>.tool-guard-hooks.json`, because the manifest is deleted.

Replace records each change in the manifest (as disabled) before making it, so a crash leaves a
record uninstall can restore from, and a failure while replacing undoes the changes already made.
The install is recorded as enabled only after the managed hooks are added. Provider configs and
the manifest are written to a temporary file and renamed into place, so a crash cannot truncate
them. Lifecycle actions run one at a time, so two replace requests cannot overwrite each other's
record. Uninstall keeps the manifest when a replaced hook can be neither written back nor saved
beside its config, and saves a replace record it cannot read to
`<state>/tool-guard/replaced-integrations.json` before deleting the install.

Server start (after `fixPath`, so a service started with a minimal `PATH` still finds Core) and
enable rewrite the installed wrappers when the bundled copies differ. Each wrapper is written to a
`.new` file and renamed over the old one, because bash reads a running script from disk as it
executes. Profiles are copied only on install, because Settings saves policy edits into them. A
failed refresh at start is logged and keeps the installed wrappers; the guard still starts.

Providers run the Core path found at start or enable. Status reports when that file is gone (calls
are denied until Core is back and the guard is disabled and enabled), when the manifest says
enabled but the runtime switch is off, and when a provider config (default or instance home) no
longer holds the managed hook. Each of these sets `needsAttention`, and Settings then shows a
warning instead of "Enabled". Status does not check Codex hook trust, the OpenCode plugin file, or
an external OpenCode server.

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
