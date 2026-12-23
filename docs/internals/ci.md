# CI quality gates

> For maintainers. Using d4research? See [docs/user](../user/).

[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) runs on pull requests and on pushes to
`main`. Its last job, **Check**, is the only one that branch protection has to require: it passes
when every other job passed or was skipped on purpose. Add each new job to that job's `needs`; otherwise its failure does
not block a merge.

- **Changes** decides which jobs a diff needs, using `.github/scripts/ci-changes.cjs`. A path the
  script does not recognize runs every job. `vp run check:changed` uses the same rules locally.
- **Lint** always runs. `vpr check` covers formatting, lint rules, and types for the whole workspace.
  The job also checks unused code, generated files, and the translation catalogs.
- **UI and PWA regressions** always runs. It drives a production build in a browser and then proves
  that the regression tests reject known faults.
- **Mobile Native Static Analysis** (`vp run lint:mobile`) needs a macOS runner, so it runs only
  after a merge to `main`, not on pull requests. Run it yourself when you change Swift or Kotlin.
- **Release Smoke** runs the release-only workflow steps, so a broken release step shows up before a
  version is tagged.

`.github/workflows/release.yml` builds the macOS, Linux, and Windows desktop artifacts, each for
`arm64` and `x64`, and publishes one GitHub release. It signs only when platform credentials are
present. macOS passkey builds also require `APPLE_TEAM_ID` and the `MACOS_PROVISIONING_PROFILE`
secret; Windows uses Azure Trusted Signing. Without the core signing credentials, it still releases
unsigned artifacts.

Preflight shares pnpm's lockfile verification results with the desktop build jobs through a small
artifact. This avoids repeating dependency checks, especially on Windows, without transferring the
large registry metadata cache. pnpm checks the current lockfile and policy before it reuses a result.
If the artifact is unavailable, installation runs the checks again.

See [Release Checklist](../operations/03_release.md) for the full release/signing setup checklist.
