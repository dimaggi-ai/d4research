# Agy

Agy runs Google's [Antigravity CLI](https://antigravity.google/docs/getting-started) (`agy`) in its non-interactive print mode. It uses the binary and Google sign-in you already have in your terminal. It is marked as early access.

For most work, use the [Antigravity](./providers-antigravity.md) provider instead. It uses the same CLI and adds approval prompts, managed updates, and sign-in from Settings.

## Set up Agy

1. Install the Antigravity CLI on the server machine and sign in by running `agy`.
2. Run `agy models` in the same terminal to confirm that your account lists models.
3. Open **Settings → Providers**. Agy shows as ready when `agy` is on `PATH`; otherwise set **Binary path**.

## Settings

| Setting              | Default   | Description                                                                 |
| -------------------- | --------- | --------------------------------------------------------------------------- |
| **Binary path**      | `agy`     | Path to the CLI.                                                            |
| **Default model**    | `default` | Model for threads that do not choose one. `default` uses the account's own. |
| **Launch arguments** | _(empty)_ | Extra arguments for every Agy turn.                                         |

To use a second Google account, add another Agy instance with a binary path or environment variables that point to that account's configuration.

## Permissions and limits

- **Full access** lets Agy run tools without asking. Every other permission mode runs Agy in its own sandbox. Agy cannot ask for approval in a thread.
- d4research sends Agy text only. An attached file arrives as the path where it is saved.
- Agy answers one turn at a time. Messages you send meanwhile wait in the queue.
- Agy cannot use d4research's tools, so it cannot run a [research pipeline](./research-workflows.md). It can be a delegation target inside one.
- Agy has no rollback or native fork. Switching to or from another provider uses a [portable handoff](./portable-handoffs.md).
- A message longer than 96,000 characters, including the context d4research adds, loses its middle part. The text Agy receives says how much was left out.

## Troubleshooting

- **No models right after a restart**: The first model check can take up to 20 seconds. Refresh the provider in Settings.
- **Model discovery failed**: Run `agy models` on the server machine. An expired sign-in shows up there.
