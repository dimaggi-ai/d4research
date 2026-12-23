# Managed policy

A managed policy lets an administrator configure d4research for every user on a machine. It sets
defaults and locks for settings, and limits such as the broadest permission mode or which
providers may run. The d4research server on the machine enforces it for every app that connects:
the desktop app, a browser, or the mobile app.

## Roll out a policy

1. Write the policy as JSON, starting from the [example](#write-a-policy).
2. Run `d4research policy check policy.json`. It prints what the policy will do, or what is wrong with it.
3. Deploy the policy to each machine with your device management tool, in
   [one of the supported places](#where-the-policy-goes).
4. Restart d4research on the machine. The server reads the policy only when it starts.
5. Run `d4research policy show` on the machine to
   [check what the server loaded](#check-what-the-server-loaded).

The desktop app includes the `d4research` command; see [Desktop command](./install.md#desktop-command).

## Write a policy

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "supportUrl": "https://it.example.com/t3",
  "settings": {
    "defaultRuntimeMode": { "value": "approval-required", "locked": false },
    "enableAgentBrowserAccess": { "value": false, "locked": true }
  },
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop", "local-browser"],
    "telemetry": false
  }
}
```

`schemaVersion` and `organization` are required. Users see the organization's name in Settings
and beside each control the policy locks. If you set `supportUrl`, users also see a **Get help** link. [`settings`](#settings)
sets defaults and locks, and [`limits`](#limits) restricts what d4research may do.

Users who can read the policy can see its values. Do not put credentials in it.

## Where the policy goes

Use one of these per machine:

| OS      | Native policy                                                                                        | Policy file                                       |
| ------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| macOS   | Configuration profile for `ai.dimaggi.d4research`                                                    | `/Library/Application Support/T3Code/policy.json` |
| Windows | Group Policy template, or a `Policy` JSON value (both under `HKLM\SOFTWARE\Policies\T3Tools\T3Code`) | `C:\Program Files\T3Code\policy.json`             |
| Linux   |                                                                                                      | `/etc/t3code/policy.json`                         |

d4research does not merge sources. If a machine has both a native policy and a policy file, d4research
refuses to start until you remove one.

**Policy file.** Copy the JSON to the path for the OS. Make it and its folder writable only by
administrators.

**macOS configuration profile.** Add a custom settings payload for the preference domain
`ai.dimaggi.d4research`. The payload's keys are the policy's top-level keys (`schemaVersion`,
`organization`, `supportUrl`, `settings`, `limits`); JSON objects become dictionaries and lists
become arrays. To make the payload from a policy file you checked, run
`plutil -convert xml1 -o ai.dimaggi.d4research.plist policy.json` and upload the result, or run
`d4research policy templates <directory> --policy policy.json` to write a complete
`macos/t3code.mobileconfig`. Install it as
a device profile, since d4research ignores user profiles, and deploy only one profile for this domain.
A profile cannot hold `null`, so use a policy file if a setting's value must be `null`.

**Windows Group Policy.** Run `d4research policy templates <directory>` and copy
`windows/t3code.admx` and `windows/en-US/t3code.adml` into your `PolicyDefinitions` folder or
central store, or import them into Intune. The policies appear under Computer Configuration >
Administrative Templates > T3 Code (the compatibility label). Set **Organization** whenever you set another policy.
Locks and provider fields go in the two JSON policies, as the same objects a policy file would hold.
Machines pick up a change at the next Group Policy refresh; run `gpupdate /target:computer /force`
to apply it now, then restart d4research.
Setting **Allow webhook tasks** or **Allow importing browser cookies** to **Disabled** turns that
feature off. **Allow T3 Connect** and **Allow usage data** remain compatibility controls; they do
not enable removed hosted services. Setting other policies to **Disabled** restricts nothing,
the same as **Not Configured**.

**Windows registry value.** Instead of the template, set the `Policy` value (`REG_SZ`) to the whole policy as one line of JSON,
from Group Policy Preferences or an Intune script. d4research reads it through the Windows registry
API, so it works where registry tools such as `reg.exe` are blocked for users. Use one or the other:
d4research refuses to start when the key holds both a `Policy` value and the template's settings. In
PowerShell, as an administrator:

```powershell
$json = (Get-Content -Raw -Encoding UTF8 policy.json) -replace '\r?\n\s*', ''
New-Item -Path HKLM:\SOFTWARE\Policies\T3Tools\T3Code -Force | Out-Null
Set-ItemProperty -Path HKLM:\SOFTWARE\Policies\T3Tools\T3Code -Name Policy -Value $json -Type String
```

## Host the policy remotely

Deploy a pointer once, then change the policy by replacing one file on a web server:

1. Create a signing key: `openssl genpkey -algorithm ed25519 -out key.pem`, then `openssl pkey -in key.pem -pubout`. Keep `key.pem` private.
2. Sign the policy and publish the result at an `https` URL that needs no sign-in and does not redirect: `d4research policy sign policy.json --key key.pem --url https://it.example.com/t3.jwt > t3.jwt`.
3. Deploy this pointer in any location above, except the Windows GPO template: use the registry `Policy` value or the policy file there. It cannot hold `settings` or `limits` of its own. `d4research policy check` on the pointer confirms that the published policy works.

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "remote": {
    "url": "https://it.example.com/t3.jwt",
    "publicKeys": ["-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"]
  }
}
```

d4research downloads the policy every time it starts. If it cannot download or use it, it applies the last copy that worked. With no such copy, it **refuses to start**, so make sure each machine can reach the URL the first time.

To start without restrictions in that case instead, add `"required": false` to `remote`. Do not use this when the policy is a security control: the saved copy is in the user's home folder, so a user who deletes it and blocks the URL gets around the policy.

d4research also accepts any earlier policy you signed for the same URL. To retire one, sign with a new key and remove the old key from the pointer.

To change the signing key, deploy both public keys in `publicKeys`, publish a policy signed with the new key, then remove the old one. Versions without remote policy support refuse to start with a pointer, so update d4research first.

## Check what the server loaded

Run `d4research policy show` as the user who runs d4research. It prints the installed policy and its
fingerprint, then says whether the running server loaded that policy or an older one. The server
reads the policy only when it starts, so "Restart d4research to apply the installed policy" means it
still enforces the old one. In Settings, users see that your organization manages the environment,
and each locked control shows **Managed by**.

## Change or remove a policy

After you deploy, change, or remove a policy, restart the d4research server on the machine: quit and
reopen the desktop app, or run `d4research service restart` for the
[background service](./background-service.md). Reconnecting a phone or browser does not reload the
policy.

To remove a policy, delete the file, remove the profile, set the Group Policy settings to
**Not Configured**, or delete the registry value, then restart
the server. Users get back the settings they had chosen, since d4research never writes policy values
into them.

## When d4research refuses to start

d4research refuses to start rather than run with a policy it cannot fully enforce. That includes a
policy it cannot read or parse, a setting it does not know, a value of the wrong type, a key this
version does not support, or a machine with both a native policy and a file. The error names where
the policy came from and what is wrong.

`d4research policy check` validates the JSON file and its supported settings. It does not
check whether the machine also has a native policy. For a profile or registry value, check
the JSON before you convert it. For the Group Policy template, validate a complete policy file with
the same settings before copying its `settings` and `limits.providers.instances` objects into the
two JSON policies. A policy written for a newer version can use keys an older one
cannot enforce, so upgrade d4research before you deploy a policy that uses them.

## Settings

Each key under `settings` is a setting's path in the server's `settings.json`, such as
`storageCleanup.logsAfterDays`. Run `d4research policy settings` to list every path a policy can manage,
with its default.

- `"locked": false` sets a default. It applies wherever the user has not chosen a value of their
  own, and users can change it.
- `"locked": true` sets the value. Users and agents cannot change it, in Settings or in a project's
  settings, and Settings shows the control as managed by your organization. Removing the policy
  brings back the user's own value.

A few settings need care:

- A default cannot add an entry, such as a provider instance, because users could never remove it.
  Lock the entry instead, or set provider fields with [`providers.instances`](#providers).
- A setting that can be empty, such as `defaultModelSelection`, is managed as a whole. You cannot
  manage one field inside it.
- `defaultRuntimeMode` cannot be broader than [`maxRuntimeMode`](#permission-modes).
- `worktreeCleanup`, which projects can also set, overrides the `worktree` rules in
  `storageCleanup`. Lock it along with those rules; d4research refuses a policy that locks only the
  rules.
- Manage `idleCompaction`, not the older `compactIdleThreads`. A Claude instance's own idle
  compaction choice still wins over the global `idleCompaction` value, including a locked global
  value. Lock the provider instance too when its choice must be enforced.
- A provider instance's fields override each other, so lock `providerInstances.<id>` as a whole,
  or pin single fields with [`providers.instances`](#providers). d4research refuses a lock on one
  field inside an instance. A whole-instance lock covers only that instance; to cover every
  instance of a provider, use `providers.instances`.
- A locked object also locks the fields you leave out, at their defaults. This includes fields a
  later version adds.

## Limits

`limits` restricts what d4research may do. Leave a key out to keep d4research's normal behavior.

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop"],
    "connect": false,
    "webhookTasks": false,
    "browserCookieImport": false,
    "previewTunnel": false,
    "worktreeLayoutCommands": false,
    "telemetry": false,
    "providers": {
      "allowedDrivers": ["claudeAgent", "codex"],
      "instances": {
        "claudeAgent": {
          "locked": true,
          "environment": [{ "name": "CLAUDE_CODE_USE_BEDROCK", "value": "1" }]
        }
      }
    },
    "updates": { "mode": "auto", "feedUrl": "https://updates.example.com/t3code/" }
  }
}
```

### Permission modes

`maxRuntimeMode` is the broadest [permission mode](./permission-modes.md) any thread may use:
`approval-required` (Supervised), `auto-accept-edits`, `auto`, or `full-access`. It covers threads
that users start, agents start, and scheduled tasks start. A thread already above the limit cannot
run another turn until someone lowers its mode; its queued messages send once that happens. New
threads start at the limit when the user's default is above it.

With `maxRuntimeMode` set, you own each provider's launch settings: binary path, launch arguments,
config home, and the environment variables set on each provider. They come from
[`providers.instances`](#providers) or d4research's defaults, and users cannot change them, because a
wrapper script, a launch flag, or a variable such as `NODE_OPTIONS` could otherwise turn off the
provider's approvals. Pin the variables your users need, such as a gateway URL, in
`providers.instances`.

Variables in the environment that starts d4research itself still reach providers, and a default
binary path such as `claude` is looked up on that environment's `PATH`. The desktop app builds that
environment from settings the user controls, such as their shell profile, so a user could put their
own `claude` earlier on their `PATH`. Pin an absolute `binaryPath` in `providers.instances` for each
provider you allow.

ACP agents' own mode menus have no effect under `maxRuntimeMode`, except Antigravity's, whose modes
d4research can place under the limit. Users still choose which ACP Registry agent runs; leave
`acpRegistry` out of `allowedDrivers` to stop that.

The limit decides which modes d4research asks the provider for. It is not a sandbox; see
[What a policy does not cover](#what-a-policy-does-not-cover).

### Clients

`clients` lists how the server may run:

- `desktop`: as the desktop app's own server.
- `local-browser`: as a server only browsers on this machine reach, such as `d4research serve`.
- `remote`: reachable from phones and other computers over the network.

`remote` controls whether the server is reachable from the network. A server reachable from the network also accepts browsers on this machine, and the two local kinds differ in how d4research was started. On machines with the
desktop app, keep `desktop` in the list, or the app cannot start.

Without `remote`, the server listens only on a loopback address, creates no pairing links, and
signs out devices that paired earlier. It does not start with a host other than a loopback
address or `localhost`. The source-deployment [background service](./background-service.md)
sets `T3CODE_HOST=127.0.0.1`. For a CLI-managed service, an explicit `T3CODE_HOST` in `service.env`
overrides its LAN preference. Older services without a `T3CODE_LAN` setting keep LAN access;
use `d4research up --no-lan` when no host override is set, or set the host to `127.0.0.1`,
then restart the service. The desktop app starts with network access and Tailscale Serve off.
Hosted T3 Connect is not included; the `connect` policy field remains for compatibility.

When it starts, the server also tries to turn off each Tailscale Serve route, HTTPS or TCP, that forwards
to it, such as one that `d4research pair --tailscale` set up, and leaves other routes alone. It does not start
while such a route stays on, or while Tailscale's Serve status cannot be read; the error names the
command that turns the route off. A route whose target is a name, such as `localhost` or another
machine's name on the same port, also stops it, since a name can resolve to this server; change the route
or d4research's port. If Tailscale is installed but does not answer, as on a Mac where it was never set up, the
server does not start until Tailscale is set up or removed. It does start when Tailscale is not
installed, not running, or
logged out, since nothing forwards then; a route that Tailscale kept returns when Tailscale runs again,
so restart d4research after that.

### Other capabilities

- `webhookTasks: false`: scheduled tasks cannot use webhook triggers. Existing webhook tasks stay but do not run and cannot be turned back on while the policy is active. Users can still edit or delete them.
- `browserCookieImport: false`: users cannot import cookies from another browser into d4research's
  browser.
- `previewTunnel: false`: other devices cannot load this machine's `localhost` pages themselves.
  Browser tabs stream from it instead, and port forwarding and **Open on this device** are
  unavailable. This wins over the user's
  [Preview tunnel setting](./remote-access.md#browser-on-a-remote-environment).
- `worktreeLayoutCommands: false`: `t3.json` `worktreeLayout` `create` and `remove` commands do
  not run.
- `linkedEnvironments: false`: turns off [linked environments](./remote-access.md), including
  existing links. d4research stops reading, waiting on, or interrupting threads through them and
  stops checking whether linked machines are reachable. Users can still unlink and revoke access.
  Policies that lock the older `linkedEnvironmentsEnabled` setting to `false` keep working and
  mean the same.
- `mcpGateway: false`: leaves [MCP](tools.md) sign-in to the agents, and starts d4research's
  command servers with every Claude session. Policies that lock the older `mcpGatewayEnabled`
  setting to `false` keep working and mean the same.
- `telemetry: false`: disables telemetry where supported. d4research does not include
  the upstream hosted relay or its product usage reporting. A policy cannot enable them.

### Providers

`providers.allowedDrivers` lists the providers that may run, by ID: `codex` (Codex),
`claudeAgent` (Claude), `cursor` (Cursor), `grok` (Grok), `opencode` (OpenCode), `antigravity`
(Antigravity), `fx` (fx), `kiro` (Kiro), `pi` (Pi), `muse` (Muse Code), and `acpRegistry` (ACP
Registry).
`d4research policy check` rejects an ID this version does not know. Threads on other providers stay,
marked unavailable, and users can still turn those providers off.

`providers.instances` sets fields on every instance of a provider, such as an environment variable
that routes Claude through Amazon Bedrock or a base URL for a company gateway. `binaryPath` and
`launchArgs` work only for providers that have those settings. With `"locked": true`, users cannot
change the fields you set. With `"locked": false`, the fields fill in only what the user left
empty. A `codex` entry that is locked, or any `codex` entry under `maxRuntimeMode`, also rules out
[Connect a ChatGPT account](./providers-codex.md#connect-a-chatgpt-account), since that runtime would skip
your fields. In the same way, an `opencode` entry that is locked or under `maxRuntimeMode` rules out a server URL, so OpenCode starts the binary you set.

### Updates

- `mode`: `auto` keeps the normal update flow. `off` stops d4research from checking for updates, for
  machines that get d4research through device management.
- `feedUrl`: d4research updates from your own mirror instead of GitHub: the desktop app, `d4research update`,
  and updates started from another device. Publish only the versions you have approved, laid out
  as on a GitHub release. The release's update files (`latest.yml`, `latest-mac.yml`,
  `latest-linux.yml`, `latest-linux-arm64.yml`, and their `nightly` versions if you allow nightly)
  and the desktop installers they list go at the URL's root. The release's `d4research-*` archives and
  `SHA256SUMS` go under `v<version>/`. A `d4research` run through `npx` comes from npm, so pin it with your
  package tooling.
- `allowNightly: false`: the nightly channel is unavailable.

## What a policy does not cover

The policy controls what d4research does. Agents run through each provider's own CLI, which reads its
own configuration, such as `~/.claude`, and which a user can also run outside d4research. To restrict
those CLIs, use their own managed configuration, such as Claude Code's managed settings.

On a managed Windows machine, the desktop app does not run a WSL environment. A d4research server a
user starts inside WSL reads `/etc/t3code/policy.json` in that distro, not the Windows policy.
Deploy the policy file there too if your users run d4research in WSL.

Without `remote`, d4research does not expose the server, but a user can still forward its local port
with other tools.

A user with administrator rights on the machine can edit or remove the policy. d4research enforces
the policy in its own processes, which run as the user, so it stops users from changing managed
settings in d4research but does not stop a user who modifies or replaces d4research itself. A build from before managed policy also ignores it. To control which builds can run, use your device
management tool's application controls.
