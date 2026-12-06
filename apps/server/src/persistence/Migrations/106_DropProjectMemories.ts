import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Almanac is the only memory store; project memory rows are dropped, not migrated.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TABLE IF EXISTS project_memories`;
});
