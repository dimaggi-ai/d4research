import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE apns_registrations ADD COLUMN session_id TEXT`;
  // Existing registrations cannot be assigned to an authenticated owner.
  yield* sql`DELETE FROM apns_registrations`;
  yield* sql`CREATE TABLE apns_delivery_status (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    status INTEGER NOT NULL,
    reason TEXT NOT NULL,
    occurred_at INTEGER NOT NULL
  )`;
});
