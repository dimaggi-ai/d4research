# memo-local

A local memory service for d4research: SQLite FTS5 full-text search plus local MiniLM embeddings, over HTTP. It was imported on 2026-12-08 from the local-only folder `projects/products/memo-local` (internal tracker #148) so the code is no longer stuck on one machine.

**Status: prototype (M0/M1). Not for exposure beyond localhost.** The 2026-12-07 independent audit (NEON-011) found:
- no tests;
- an unauthenticated HTTP API;
- a duplicate add that overwrites a valid embedding with `NULL` (`src/store.js`);
- an unaligned `Float32Array` read;
- an O(N) vector scan.

Fix these before any wider use.

It sits under `infra/`, outside the pnpm workspace, so it does not join the monorepo build. It keeps its own npm `package.json` and lockfile.

## Run

```bash
cd infra/memo-local
npm ci
node src/server.js        # binds locally; see src/server.js for the port
```

The embedding model files (about 380 MB in `node_modules`) are not committed. `npm ci` restores them.
