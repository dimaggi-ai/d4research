# Terminal renderers

Terminal sessions remain server-owned PTYs. Clients receive the existing raw byte stream and send
input and resize events over the existing terminal contracts; renderer choices never cross the
wire.

## Ghostty alignment

iOS, Android, and web use the official `libghostty-vt` C ABI for terminal state, parsing, reflow,
and scrollback:

- iOS links the official XCFramework and draws the render state in UIKit.
- Android links the native shared library and converts render state into a compact JNI snapshot.
- Web loads a separately cached WebAssembly build and reads render state into a Canvas 2D surface.
- All three use the revision in `native/libghostty-vt/VERSION`.

Platform adapters deliberately handle only platform-specific behavior. Android manages its Kotlin
Canvas and touch integration. Web handles browser font shaping, the hidden IME textarea, clipboard
and DOM input, and its Canvas renderer. The web adapter also delegates application mouse encoding,
word and line selection, and OSC 8 hyperlink metadata to the official ABI. Browser conventions
remain available: holding Shift bypasses application mouse capture, and the platform link modifier
opens hyperlinks. React does not participate in terminal frames.

The web runtime is singleton-scoped per browser tab so split terminals share one compiled module
and memory. Each visible terminal owns and frees its own terminal, render state, row iterator, cell
iterator, key and mouse encoder, and input event handles. Restoring captured scrollback temporarily
detaches the PTY callback so historical device queries cannot emit replies into the current shell.

## Updating Ghostty

The canonical vendor lives at the repository root: `native/libghostty-vt/VERSION` is the single
source of truth for the upstream pin (the upstream `LICENSE` lives beside it). Update it, rebuild
Android, then run:

```sh
pnpm --dir apps/web build:ghostty-wasm
```

Commit the regenerated web `wasm` artifacts. The build embeds the pinned revision into the binary as
semver build metadata, and the focused web ABI test reads it back through `ghostty_build_info` and
compares it against the root `VERSION` — so the web vendor directory holds only the artifacts, drift
cannot hide, and there is no second pin to keep in sync. The same test enforces the artifact budget
and exercises repeated create/write/free cycles with multi-codepoint graphemes.
