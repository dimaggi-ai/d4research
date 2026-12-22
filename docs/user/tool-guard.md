# Tool Guard

d4research uses each coding provider's native permissions by default. The access selector beside the
composer controls whether the provider asks for approval, accepts routine edits, operates
automatically, or uses full access.

Tool Guard is an optional environment-local integration for macOS, Linux, and Windows. It adds a shared policy
layer and audit log on the machine running the d4research environment. Installing it on one
environment does not change other local or remote environments.

## Install Core

[Tool Guard Core](https://github.com/dimaggi-ai/tool-guard-core) is maintained in the Dimaggi
organization. Install it on the machine running the d4research environment, not on a phone or remote
browser used to control that environment.

The quickest route is to download the archive for macOS, Linux, or Windows from [Tool Guard Core
releases](https://github.com/dimaggi-ai/tool-guard-core/releases), extract it, and make `tg` (`tg.exe`
on Windows) available on `PATH`. Alternatively, build Core from source with Go and Make:

```bash
git clone https://github.com/dimaggi-ai/tool-guard-core.git
cd tool-guard-core
make build
```

The source build writes the executable under `bin/`. If it is not on `PATH`, set
`T3RESEARCH_TOOL_GUARD_BIN` to its absolute path before starting d4research.

## Manage the d4research integration

1. Open **Settings → General → Agent permissions**.
2. Under **d4research Tool Guard**, select **Install**.

After installation, the same settings section provides **Enable**, **Disable**, and **Uninstall**.
Disabling or uninstalling Tool Guard returns the environment to native provider permissions. If an
external Tool Guard hook already exists, d4research lists the provider configuration files that own
it and offers **Replace with d4research**. Replacement requires confirmation, removes only hook
entries identified as Tool Guard, preserves unrelated provider hooks, and then installs the managed
integration. An external OpenCode plugin file is renamed with a `.replaced-by-d4research` suffix.
A plugin listed in an OpenCode config file cannot be removed automatically; d4research names the
file so you can remove the entry yourself. **Uninstall** puts the replaced hooks and plugin files
back. If a provider configuration file cannot be read at that point, the hooks for it are saved
in a `.tool-guard-hooks.json` file next to it. If that file cannot be written either, Tool Guard
stays installed and disabled and names the file; make it writable and select **Uninstall** again.
After replacement, use **Disable**, **Enable**, and **Uninstall** normally.

While Tool Guard is enabled, d4research starts OpenCode with pure mode (`OPENCODE_PURE`) off,
because pure mode skips the guard plugin; your other OpenCode plugins load too. If you set
`OPENCODE_CONFIG_CONTENT`, it must be a JSON or JSONC object, or OpenCode does not start while
Tool Guard is enabled.

**Enable** requires Tool Guard Core. If Core disappears while Tool Guard is enabled, guarded tool
calls are denied. Install Core again, then select **Disable** and **Enable**, or disable Tool
Guard.

The d4research installation copies the provider wrappers and policy profiles into the
environment's d4research data directory. It does not copy Core: every guarded tool call runs the
`tg` found on the server's `PATH` (or set in `T3RESEARCH_TOOL_GUARD_BIN`), so updating that `tg`
takes effect on the next call. If you move `tg` to a different location, restart the server.
Provider configuration files retain unrelated hooks when the managed integration is disabled or
removed.

On Windows, d4research detects `tg.exe`, installs PowerShell hook adapters, and invokes them with a
non-interactive execution-policy bypass. On macOS and Linux it installs the corresponding shell
adapters.

## How the access modes map

Tool Guard enforces its policy in every access mode, including **Full access**. A matching rule
can block a command outright or ask you to review it first. The bundled rules ask about two kinds of
call: ones that destroy something, such as deleting a folder or a database, and final steps that other
people see, such as opening a pull request, sending an email or publishing a package. Tool Guard
writes policy decisions to a local audit log. Full access turns off the provider's own approval
prompts, and Tool Guard still applies. Tool Guard is an additional layer over native provider
permissions, not a replacement. To stop it, disable it in Settings.

On macOS and Linux, if the local decision model (`decide`) is installed, Tool Guard checks the commands
and file changes that a review rule stops. It clears commands that are plainly harmless, such as
deleting build output, and asks the model about the rest. You get a prompt when the command itself
shows a dangerous or final step and the model agrees, or when the model alone is sure. If the model
does not answer within 8 seconds, the text of the command decides: `git push origin main` still asks,
and a file change runs. A Deny rule blocks the call without asking the model. Tools that send, post or
merge something, such as a mail or pull request tool, always ask, because only commands and file
changes are checked this way.

In Claude and Pi threads, **Allow session** covers later calls that match the same review rules
until that agent session ends. A call the model rates as risky, such as a force-push or deleting a
source folder, asks every time and offers no session approval. Without the decision model installed,
every review asks each time.

In Codex threads on Linux, a review appears in d4research as a one-time approval and expires after
about 100 seconds. Codex on other systems, Agy, OpenCode, and Grok in **Full access** cannot pause for
a review. There, a call that still needs one is blocked, and the block message instructs the agent to
ask you to run it yourself. In OpenCode threads Tool Guard checks commands and file changes, but not
tools from MCP servers.

## View and edit the policy

**Settings → Tool Guard** shows the active policy as rule cards — each with its effect (Deny,
Review, or Allow), an explanation, and the pattern it matches. The page works even before you
install anything: without the managed integration it shows the bundled default policy read-only, so
you can review exactly what would be enforced.

Once the managed integration is installed, the same page becomes an editor: add, edit, or delete
rules (rule id, effect, matched field, regex pattern, and description). Saved changes apply to the
managed profile on this environment.
