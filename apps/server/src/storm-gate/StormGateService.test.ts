import { describe, expect, it } from "@effect/vitest";
import { StormGateError } from "@d4research/contracts/stormGate";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Client from "./StormGateClient.ts";
import * as Process from "./StormGateProcess.ts";
import * as Service from "./StormGateService.ts";

const encodeStormGateError = Schema.encodeSync(StormGateError);
const isStormGateError = Schema.is(StormGateError);

const namespace = "test-environment";
const created = "2026-11-06T12:00:00Z";
const sourceId = "00000000-0000-4000-8000-000000000001";
const revisionId = "00000000-0000-4000-8000-000000000002";
const proposalId = "00000000-0000-4000-8000-000000000003";
const source = {
  id: sourceId,
  uri: "note:sample",
  current_revision: revisionId,
  content_hash: "content-hash",
  created_at: created,
  metadata: { title: "Sample" },
};
const revision = {
  id: revisionId,
  revision_id: revisionId,
  source_id: sourceId,
  content_hash: "content-hash",
  created_at: created,
  metadata: {},
};
const saved = {
  source_id: sourceId,
  revision_id: revisionId,
  content_hash: "content-hash",
  indexing: "queued",
};
const pageProposal = {
  id: proposalId,
  source_id: sourceId,
  expected_revision: revisionId,
  content: "Proposed content",
  status: "proposed",
  created_at: created,
  uri: source.uri,
  stale: false,
};
const memoryProposal = {
  id: proposalId,
  text: "Candidate fact",
  revision_id: revisionId,
  start_offset: 0,
  end_offset: 6,
  status: "proposed",
  created_at: created,
  source_id: sourceId,
  uri: source.uri,
  evidence: "Sample",
};

function fixture(...responses: unknown[]) {
  const calls: { role: string; method: string; path: string; body: unknown }[] = [];
  const client = Client.StormGateClient.of({
    request: (role, method, path, body) =>
      Effect.suspend(() => {
        calls.push({ role, method, path, body });
        if (responses.length === 0) return Effect.die("Unexpected engine request");
        const value = responses.shift();
        return isStormGateError(value) ? Effect.fail(value) : Effect.succeed({ namespace, value });
      }),
  });
  const process = Process.StormGateProcess.of({
    connection: Effect.die("Service must use the client boundary"),
    withConnection: () => Effect.die("Service must use the client boundary"),
    status: Effect.succeed({
      enabled: true,
      running: true,
      namespace,
      home: "/test/state/storm-gate",
    }),
    stop: Effect.void,
  });
  const dependencies = Layer.merge(
    Layer.succeed(Client.StormGateClient, client),
    Layer.succeed(Process.StormGateProcess, process),
  );
  return {
    calls,
    layer: Layer.merge(Service.layerAgent, Service.layerHuman).pipe(Layer.provide(dependencies)),
  };
}

describe("StormGateService agent reads", () => {
  it.effect("reads process status without requesting engine data", () => {
    const f = fixture();
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      expect(yield* agent.status()).toEqual({
        enabled: true,
        running: true,
        namespace,
        home: "/test/state/storm-gate",
      });
      expect(f.calls).toEqual([]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("maps raw source pages and replaces any response namespace", () => {
    const f = fixture({
      items: [{ ...source, namespace: "wrong-environment" }],
      next_cursor: sourceId,
    });
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      expect(yield* agent.listSources({ limit: 2, after: sourceId })).toEqual({
        items: [{ ...source, namespace }],
        next_cursor: sourceId,
      });
      expect(f.calls).toEqual([
        {
          role: "agent",
          method: "GET",
          path: `/sources?limit=2&after=${sourceId}`,
          body: undefined,
        },
      ]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("splits a raw source revision into source and revision records", () => {
    const f = fixture({ ...source, ...revision, id: sourceId, content: "Sample content" });
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      const result = yield* agent.readSource({ sourceId, revisionId });
      expect(result.source).toEqual({ ...source, metadata: {}, namespace });
      expect(result.revision).toEqual({
        namespace,
        source_id: sourceId,
        revision_id: revisionId,
        content_hash: "content-hash",
        content: "Sample content",
        created_at: created,
        metadata: {},
      });
      expect(f.calls[0]).toEqual({
        role: "agent",
        method: "GET",
        path: `/sources/${sourceId}?revision_id=${revisionId}`,
        body: undefined,
      });
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("decodes content-free history and preserves an opaque revision cursor", () => {
    const cursor = `${created}|${revisionId}`;
    const f = fixture({ items: [revision], next_cursor: cursor });
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      const result = yield* agent.listRevisions({ sourceId, after: cursor });
      expect(result.items).toEqual([
        {
          namespace,
          source_id: sourceId,
          revision_id: revisionId,
          content_hash: "content-hash",
          created_at: created,
          metadata: {},
        },
      ]);
      expect(result.next_cursor).toBe(cursor);
      expect(f.calls[0]?.path).toBe(
        `/sources/${sourceId}/revisions?${new URLSearchParams({ limit: "20", after: cursor })}`,
      );
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("maps search modes, top_k, partial index coverage and source spans", () => {
    const hit = {
      source_id: sourceId,
      revision_id: revisionId,
      path: "heading",
      text: "Sample",
      content_hash: "content-hash",
      start_offset: 0,
      end_offset: 6,
      answer_class: "semantic_source",
    };
    const raw = {
      results: [hit],
      indexing: { total_chunks: 3, indexed_chunks: 1, complete: false },
      elapsed_ms: 1.5,
      mode: "structural",
      model_id: "test-model",
    };
    const f = fixture(raw, { ...raw, mode: "hybrid" });
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      expect(yield* agent.search({ query: "Sample", mode: "structural", topK: 2 })).toEqual({
        ...raw,
        namespace,
      });
      yield* agent.search({ query: "Sample" });
      expect(f.calls).toEqual([
        {
          role: "agent",
          method: "POST",
          path: "/search",
          body: { query: "Sample", mode: "structural", top_k: 2 },
        },
        {
          role: "agent",
          method: "POST",
          path: "/search",
          body: { query: "Sample", mode: "hybrid", top_k: 5 },
        },
      ]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("keeps exact JSON facts, current version and temporal query parameters", () => {
    const raw = {
      entity: "a/b",
      attribute: "status?",
      value: { active: true, count: 2 },
      version: 1,
      current_version: 3,
      valid_from: created,
      recorded_at: created,
      evidence: { acceptance: "human", note: "Reviewed source", actor: "session-1" },
      answer_class: "exact_keyed",
    };
    const f = fixture(raw);
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      expect(
        yield* agent.getFact({
          entity: raw.entity,
          attribute: raw.attribute,
          validAt: created,
          knownAt: created,
        }),
      ).toEqual({ ...raw, namespace });
      expect(f.calls[0]?.path).toBe(
        `/facts/a%2Fb/status%3F?${new URLSearchParams({ valid_at: created, known_at: created })}`,
      );
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("returns distinct page and memory proposal wrappers from raw engine pages", () => {
    const f = fixture(
      { items: [pageProposal], next_cursor: null },
      { items: [memoryProposal], next_cursor: proposalId },
    );
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      expect(yield* agent.listProposals({ kind: "page" })).toEqual({
        kind: "page",
        items: [pageProposal],
        next_cursor: null,
      });
      expect(yield* agent.listProposals({ kind: "memory", limit: 1 })).toEqual({
        kind: "memory",
        items: [memoryProposal],
        next_cursor: proposalId,
      });
      expect(f.calls.map((call) => [call.role, call.path])).toEqual([
        ["agent", "/page-proposals?limit=20"],
        ["agent", "/memory-proposals?limit=1"],
      ]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("uses agent credentials for CAS page and evidence-span memory proposals", () => {
    const f = fixture(
      { id: proposalId, status: "proposed" },
      { id: proposalId, status: "proposed", evidence: "Sample", answer_class: "semantic_memory" },
    );
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      expect(
        yield* agent.proposePage({
          sourceId,
          expectedRevision: revisionId,
          content: "Updated",
          idempotencyKey: "page-key",
        }),
      ).toEqual({ id: proposalId, status: "proposed" });
      expect(
        yield* agent.proposeMemory({
          revisionId,
          text: "Candidate",
          start: 0,
          end: 6,
          idempotencyKey: "memory-key",
        }),
      ).toEqual({ id: proposalId, status: "proposed" });
      expect(f.calls).toEqual([
        {
          role: "agent",
          method: "POST",
          path: "/page-proposals",
          body: {
            source_id: sourceId,
            expected_revision: revisionId,
            content: "Updated",
            idempotency_key: "page-key",
          },
        },
        {
          role: "agent",
          method: "POST",
          path: "/memory-proposals",
          body: {
            revision_id: revisionId,
            text: "Candidate",
            start: 0,
            end: 6,
            idempotency_key: "memory-key",
          },
        },
      ]);
    }).pipe(Effect.provide(f.layer));
  });
});

describe("StormGateService human writes", () => {
  it.effect("creates only with human credentials and preserves edit CAS and retry keys", () => {
    const f = fixture(saved, saved);
    return Effect.gen(function* () {
      const human = yield* Service.StormGateHuman;
      expect(
        yield* human.saveSource(
          { kind: "create", uri: source.uri, content: "New", idempotencyKey: "create-key" },
          "session-1",
        ),
      ).toEqual(saved);
      expect(
        yield* human.saveSource(
          {
            kind: "edit",
            sourceId,
            expectedRevision: revisionId,
            content: "Updated",
            idempotencyKey: "edit-key",
          },
          "session-1",
        ),
      ).toEqual(saved);
      expect(f.calls).toEqual([
        {
          role: "human",
          method: "POST",
          path: "/ingest",
          body: {
            uri: source.uri,
            content: "New",
            idempotency_key: "create-key",
            create_only: true,
          },
        },
        {
          role: "human",
          method: "PUT",
          path: `/sources/${sourceId}`,
          body: { content: "Updated", expected_revision: revisionId, idempotency_key: "edit-key" },
        },
      ]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("adds the authenticated actor when resolving pages and accepting JSON facts", () => {
    const resolution = { id: proposalId, status: "accepted" };
    const f = fixture(
      { ...saved, ...resolution },
      { ...resolution, entity: "sample", attribute: "state", version: 2 },
    );
    return Effect.gen(function* () {
      const human = yield* Service.StormGateHuman;
      expect(
        yield* human.resolvePageProposal({ id: proposalId, action: "accept" }, "session-author"),
      ).toEqual(resolution);
      expect(
        yield* human.acceptMemoryProposal(
          {
            id: proposalId,
            entity: "sample",
            attribute: "state",
            value: { state: "active" },
            validFrom: created,
            expectedVersion: 1,
            idempotencyKey: "accept-key",
            evidence: { acceptance: "human", note: "Source checked" },
          },
          "session-author",
        ),
      ).toEqual(resolution);
      expect(f.calls).toEqual([
        {
          role: "human",
          method: "POST",
          path: `/page-proposals/${proposalId}/resolve`,
          body: { action: "accept", actor: "session-author" },
        },
        {
          role: "human",
          method: "POST",
          path: `/memory-proposals/${proposalId}/accept`,
          body: {
            entity: "sample",
            attribute: "state",
            value: { state: "active" },
            valid_from: created,
            expected_version: 1,
            idempotency_key: "accept-key",
            evidence: "Source checked",
            acceptance: "human",
            actor: "session-author",
          },
        },
      ]);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("rejects memory through the human delete endpoint", () => {
    const f = fixture({ id: proposalId, status: "rejected" });
    return Effect.gen(function* () {
      const human = yield* Service.StormGateHuman;
      expect(yield* human.rejectMemoryProposal({ id: proposalId }, "session-1")).toEqual({
        id: proposalId,
        status: "rejected",
      });
      expect(f.calls).toEqual([
        {
          role: "human",
          method: "DELETE",
          path: `/memory-proposals/${proposalId}`,
          body: undefined,
        },
      ]);
    }).pipe(Effect.provide(f.layer));
  });
});

describe("StormGateService response failures", () => {
  it.effect("replaces malformed response details with a fixed safe error", () => {
    const f = fixture({
      items: [{ uri: "secret-token-value", content: "private content" }],
      next_cursor: null,
    });
    return Effect.gen(function* () {
      const agent = yield* Service.StormGateAgent;
      const error = yield* agent.listSources({}).pipe(Effect.flip);
      expect(error.code).toBe("malformed");
      expect(error.message).toBe("Storm Gate operation failed (malformed).");
      const encoded = JSON.stringify(encodeStormGateError(error));
      expect(encoded).not.toContain("secret-token-value");
      expect(encoded).not.toContain("private content");
    }).pipe(Effect.provide(f.layer));
  });

  it.effect("preserves client conflicts rather than decoding them as malformed responses", () => {
    const conflict = new StormGateError({ code: "conflict", status: 409 });
    const f = fixture(conflict);
    return Effect.gen(function* () {
      const human = yield* Service.StormGateHuman;
      expect(
        yield* human
          .saveSource(
            {
              kind: "edit",
              sourceId,
              expectedRevision: revisionId,
              content: "Updated",
              idempotencyKey: "edit-key",
            },
            "session-1",
          )
          .pipe(Effect.flip),
      ).toBe(conflict);
    }).pipe(Effect.provide(f.layer));
  });
});
