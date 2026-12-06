import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The fork dropped project_memories for the almanac-only-memory refactor, but the
// upstream project-memory backend (RPCs + MCP tools) was restored afterward, so the
// table must exist again. Rows stay gone; only the schema is recreated.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_memories (
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, name)
  )`;
});
