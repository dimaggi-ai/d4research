# Install and First Run

d4research `v0.2.0` is currently a source distribution. The upstream `npx t3`, T3 Code desktop
downloads, and mobile-store apps install T3 Code, not d4research.

## Requirements

- Git access to `dimaggi-ai/d4research`
- Node.js `26.15.1`
- At least one supported provider CLI installed and authenticated on the server machine

## Start d4research

```bash
git clone git@github.com:dimaggi-ai/d4research.git
cd d4research
./scripts/setup.sh
vp run dev
```

The setup script verifies Node, installs Vite+ and dependencies, and reports the provider CLIs it
can find. It is safe to run again. Use `./scripts/setup.sh --check` for a read-only diagnosis.

The development runner prints its actual ports and a one-time pairing URL, for example:

```text
pairingUrl: http://localhost:5733/pair#token=XXXXXXXXXXXX
```

Open the complete URL, including the token. The bare origin cannot pair the browser. Port `5733`
is only the usual development default and shifts when occupied.

## Five-Minute Readiness Check

1. Open **Settings → Providers**. Choose an enabled provider whose status says it can start and
   whose model list contains the model you intend to use. Follow the remediation shown beside a
   provider that is installed but not authenticated, reachable, or model-ready.
2. Add the cloned d4research directory as a project and open a new thread.
3. Optional: open **Settings → Memory** to connect [Almanac](./research-workflows.md#almanac), the
   shared memory for agents. Everything else, including provider switches, works without it.
4. Open the composer's **Workflows** menu. It contains Chat/Plan, named Dev pipelines, named
   Research scenarios, and the shared target policy.
5. Run the [starter research scenario](./starter-research.md), then export the result from the
   thread header on web or desktop.

## Providers

Provider CLIs run on the machine hosting the d4research server. A browser or phone connected to
that server does not supply provider credentials. On mobile, tap a provider to turn it on, sign in,
or change its settings and environment variables; add and install providers on web or desktop.

| Provider   | Default binary | Typical authentication command |
| ---------- | -------------- | ------------------------------ |
| Codex      | `codex`        | `codex login`                  |
| Claude     | `claude`       | `claude auth login`            |
| Cursor     | `cursor-agent` | `agent login`                  |
| Grok Build | `grok`         | `grok login`                   |
| Kiro       | `kiro-cli`     | `kiro-cli login`               |
| OpenCode   | `opencode`     | `opencode auth login`          |
| Junie      | `junie`        | Run `junie` and sign in        |
| Muse       | `muse`         | `muse login`                   |
| Agy        | `agy`          | Follow the CLI's login flow    |

If a CLI is outside the server process's `PATH`, set its absolute **Binary path** on the provider
instance in Settings. A binary being present is not enough: d4research separately reports
authentication, reachability, and model readiness where the provider exposes them.
Muse cannot verify login during its status check; a signed-out instance fails when sending a message.

d4research warns when a provider version has known compatibility problems with your
release. Check **Settings → Providers** on that environment for the recommended
version or range. When its package manager supports installing a specific version,
you can install the recommendation there. Otherwise use the provider's installer
on the environment's machine. An unlisted version is unverified.

When a provider CLI is behind its latest release, its provider card shows the
available version. **Update now** runs the installer that owns the CLI
(Homebrew, mise, or a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or
the CLI's own update command when d4research cannot tell. Claude, Codex, and
OpenCode installs d4research cannot identify stay manual: update them through the
installer you used. d4research runs `mise upgrade`
only for a tool your mise config requests as `latest` when the provider's binary
path is a mise shim or under the tool's `installs/<tool>/latest` link; update a
pinned version, or a path into one version's directory, through mise yourself.
Update a CLI installed with Nix through Nix.
Cursor and Antigravity update with d4research. Homebrew and Chocolatey installs
compare against the version their package manager offers, which can trail the
npm release; update Claude installed with Chocolatey through Chocolatey.

The managed runtimes for Antigravity and for Codex connected through ChatGPT
first install the release d4research tested. When d4research finds a newer compatible
release, their setup in **Settings → Providers** offers an update.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, d4research does not display
their original values.

For provider-specific setup and accounts, see [Codex](./providers-codex.md),
[Claude](./providers-claude.md), [OpenCode](./providers-opencode.md),
[Antigravity](./providers-antigravity.md), [Kiro](./providers-kiro.md),
[Pi](./providers-pi.md), [Muse Code](./providers-muse.md), and [fx](./providers-fx.md).

### Provider check timeouts

If a provider works in its CLI but d4research reports a timeout while checking it,
allow more time in the d4research server's environment. For example, give Codex and
Claude readiness checks 60 seconds:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 vp run dev
```

For a remote environment, set these on the machine running the d4research server.
Keep them in your launcher or service configuration to retain them across
updates, then restart the server. For systemd, add
`Environment=T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` under `[Service]` in a service
override, reload systemd, and restart the service. Provider instances can also
set their own overrides in Settings → Providers.

Each variable extends that provider's readiness-probe deadlines; a phase whose
default is already longer keeps its default. Providers with several phases can
take longer than one deadline in total. Values must be whole milliseconds no
greater than 2147483647; unset or invalid values keep the defaults.

| Provider            | Environment variable                   |
| ------------------- | -------------------------------------- |
| Codex               | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude              | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Cursor              | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity         | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Grok                | `T3CODE_GROK_PROBE_TIMEOUT_MS`         |
| Kiro                | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx                  | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi                  | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code           | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode            | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry agents | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

Longer deadlines also take longer to report a stalled check. These overrides
cover readiness and discovery, including OpenCode server startup. Usage and
config enrichment retain their own shorter limits. Turn execution, package
installation, update checks, and shutdown limits keep their existing behavior.

## Target Selection Is Literal

The Workflows policy never guesses that another model is equivalent to the target authored in a
pipeline:

- **Exact targets only** stops the step if the requested target is unavailable.
- **Use labeled fallback** may use only a `FALLBACK directive: !provider:model` written into that
  scenario.

The run records both requested and resolved targets. If an authored Codex fallback runs because
Opus is unavailable, the result says Codex ran; it never claims Opus ran.

## Local Data

Threads and settings live in the environment's d4research state directory. Linked-worktree
development uses the repository-local `.t3/userdata` state unless an explicit home directory is
provided; a production server uses the `userdata` directory under its configured T3 home. Almanac
keeps its data on the machine where its server runs, which the command in **Settings → Memory**
decides.

See [Troubleshooting](./troubleshooting.md) before deleting or replacing local state.

## Updating a Source Checkout

Stop or finish active agent work, then:

```bash
git pull --ff-only
vp i
vp run dev
```

Maintainers of an existing local systemd/Caddy deployment use `scripts/deploy-local.sh`; it is a
deployment updater, not a clean-machine installer.

## Desktop command

A desktop build includes the `d4research` command-line tool. A fresh installation sets it up on
first launch. After an update, or at any time, use **Install** beside the command in
**Settings → About**. On macOS and Linux it adds a link in `~/.local/bin` or `~/bin`;
on Windows it adds the app's command folder to `PATH`. Open a new terminal afterwards.
If the folder is missing from `PATH`, **Add to PATH** on the Welcome page or in
**Settings → About** updates your shell's startup file. **Remove** removes the command,
and the app does not install it again automatically. An existing command is left in place.

## What Is Supported Today

- Web from the source runner is the primary first-run path.
- Desktop can be built from source and wraps the web client, but no signed d4research installers
  are published yet.
- Mobile can connect to a compatible d4research server, but a d4research-branded store build is not
  part of the current source distribution.
- Remote browsers connect to the server environment; provider CLIs, projects, and credentials remain on
  that server.

Continue with [Product Concepts](./concepts.md), [Research Workflows](./research-workflows.md), and
[Remote Access](./remote-access.md).
