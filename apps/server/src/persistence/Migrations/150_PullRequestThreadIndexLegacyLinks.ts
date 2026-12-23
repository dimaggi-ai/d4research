import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // PullRequestThreadIndex already ran on installed databases, so widening its WHERE there
  // would never reach them. Rebuild the index here so it also covers threads that still carry
  // the legacy single linkedPullRequest. Keep the WHERE identical to
  // ProjectionStore.getThreadsWithPullRequests so sweeps walk it.
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_threads_pull_requests_idx`;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_threads_pull_requests_idx
    ON orchestration_v2_projection_threads(updated_at, thread_id, archived_at)
    WHERE deleted_at IS NULL
      AND (
        (CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.pullRequests[0]') END) IS NOT NULL
        OR (CASE WHEN json_valid(payload_json)
          THEN json_type(payload_json, '$.pullRequests') IS NULL
            AND json_type(payload_json, '$.linkedPullRequest') = 'object'
          END)
      )
  `;
});
