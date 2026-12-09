import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@d4research/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("106_DropProjectMemories", (it) => {
  it.effect("keeps project memories saved before the upgrade", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 120 });
      yield* sql`
        INSERT INTO project_memories (project_id, name, description, content, updated_at)
        VALUES ('web', 'stack', 'Build stack', 'Vite', '2026-12-09')
      `;
      yield* runMigrations();
      const rows = yield* sql<{ readonly content: string }>`
        SELECT content FROM project_memories WHERE project_id = 'web' AND name = 'stack'
      `;
      assert.deepStrictEqual(
        rows.map((row) => row.content),
        ["Vite"],
      );
    }),
  );
});
