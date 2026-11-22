import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE apns_registrations (
    device_id TEXT PRIMARY KEY NOT NULL,
    device_token TEXT NOT NULL,
    topic TEXT NOT NULL,
    environment TEXT NOT NULL CHECK(environment IN ('sandbox', 'production')),
    environment_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`;
});
