import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Agent from "../../../storm-gate/StormGateService.ts";
import * as Threads from "../../../orchestration-v2/ThreadManagementService.ts";
import { layerInProcessMcpServer, toolkitRegistration } from "../../McpHttpServer.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { StormGateToolkit } from "./tools.ts";

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "storm-gate-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "storm-gate-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});
const source = {
  namespace: "test",
  id: "source-1",
  uri: "notes/example.md",
  current_revision: "revision-1",
  content_hash: "hash-1",
  created_at: "2026-01-01T00:00:00Z",
};
const revision = {
  namespace: "test",
  source_id: source.id,
  revision_id: source.current_revision,
  content_hash: source.content_hash,
  content: "Original evidence",
  created_at: source.created_at,
  metadata: {},
};
const searchResult = {
  namespace: "test",
  results: [
    {
      source_id: source.id,
      revision_id: revision.revision_id,
      path: source.uri,
      text: revision.content,
      content_hash: source.content_hash,
      start_offset: 0,
      end_offset: 17,
      answer_class: "source_revision",
    },
  ],
  indexing: { total_chunks: 1, indexed_chunks: 1, complete: true },
  elapsed_ms: 1,
  mode: "hybrid",
  model_id: null,
};
const fact = {
  namespace: "test",
  entity: "release",
  attribute: "status",
  value: "approved",
  current_version: 1,
  version: 1,
  valid_from: source.created_at,
  recorded_at: source.created_at,
  evidence: { acceptance: "human" as const, note: "Checked original evidence" },
  answer_class: "exact_fact",
};
const pageInput = {
  sourceId: source.id,
  expectedRevision: revision.revision_id,
  content: "Proposed replacement",
  idempotencyKey: "page-request-1",
};
const memoryInput = {
  revisionId: revision.revision_id,
  text: "Proposed interpretation",
  start: 0,
  end: 17,
  idempotencyKey: "memory-request-1",
};
const proposalCases = [
  { tool: "knowledge_propose_page", method: "proposePage", input: pageInput },
  { tool: "knowledge_propose_memory", method: "proposeMemory", input: memoryInput },
] as const;

function call(tool: string, access: "read-only" | "full-access", input: Record<string, unknown>) {
  const calls: { method: string; input: unknown }[] = [];
  const record = <A>(method: string, input: unknown, result: A) =>
    Effect.sync(() => {
      calls.push({ method, input });
      return result;
    });
  const registration = toolkitRegistration(StormGateToolkit, Handlers.layer).pipe(
    Layer.provideMerge(layerInProcessMcpServer),
    Layer.provide(
      Layer.mock(Agent.StormGateAgent)({
        search: (input) => record("search", input, searchResult),
        readSource: (input) => record("readSource", input, { source, revision }),
        getFact: (input) => record("getFact", input, fact),
        proposePage: (input) =>
          record("proposePage", input, { id: "page-proposal-1", status: "proposed" as const }),
        proposeMemory: (input) =>
          record("proposeMemory", input, { id: "memory-proposal-1", status: "proposed" as const }),
      }),
    ),
    Layer.provide(
      Layer.mock(Threads.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
      }),
    ),
  );
  const scope: Invocation.McpInvocationScope = {
    environmentId: EnvironmentId.make("storm-gate-test"),
    requestNamespace: "storm-gate-test",
    issuedAt: 0,
    capabilities: new Set(),
    thread: undefined,
    client: { sessionId: "client-1", label: "test", access },
  };
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server.callTool({ name: tool, arguments: input });
    const text = result.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    return { result, text, calls };
  }).pipe(
    Effect.provide(registration),
    Effect.provideService(Invocation.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, client),
    Effect.provideService(McpSchema.McpRequestContext, {
      clientId: 1,
      protocolVersion: "2025-06-18",
      clientCapabilities: {},
      clientInfo: { name: "storm-gate-test", version: "1" },
    }),
  );
}

it.effect("allows read-only clients to search and preserves revision provenance", () =>
  Effect.gen(function* () {
    const input = { query: "Original", mode: "hybrid", topK: 3 };
    const { result, text, calls } = yield* call("knowledge_search", "read-only", input);
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(text)).toEqual(searchResult);
    expect(calls).toEqual([{ method: "search", input }]);
  }),
);
it.effect("allows read-only clients to read an explicit source revision", () =>
  Effect.gen(function* () {
    const input = { sourceId: source.id, revisionId: revision.revision_id };
    const { result, text, calls } = yield* call("knowledge_read", "read-only", input);
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(text)).toEqual({ source, revision });
    expect(calls).toEqual([{ method: "readSource", input }]);
  }),
);
it.effect("allows read-only clients to look up exact facts with temporal bounds", () =>
  Effect.gen(function* () {
    const input = {
      entity: fact.entity,
      attribute: fact.attribute,
      validAt: fact.valid_from,
      knownAt: fact.recorded_at,
    };
    const { result, text, calls } = yield* call("knowledge_fact", "read-only", input);
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(text)).toEqual(fact);
    expect(calls).toEqual([{ method: "getFact", input }]);
  }),
);
it.effect.each(proposalCases)(
  "refuses $tool for read-only clients before invoking the agent service",
  ({ tool, input }) =>
    Effect.gen(function* () {
      const { result, text, calls } = yield* call(tool, "read-only", input);
      expect(result.isError).toBe(true);
      expect(text).toContain("approved for read-only access");
      expect(calls).toEqual([]);
    }),
);
it.effect.each(proposalCases)(
  "allows $tool for full-access clients and only creates a proposal",
  ({ tool, method, input }) =>
    Effect.gen(function* () {
      const { result, text, calls } = yield* call(tool, "full-access", input);
      expect(result.isError).not.toBe(true);
      expect(JSON.parse(text)).toEqual({
        id: method === "proposePage" ? "page-proposal-1" : "memory-proposal-1",
        status: "proposed",
      });
      expect(calls).toEqual([{ method, input }]);
    }),
);
it("exposes exactly five agent tools without human acceptance, direct writes, or deletion", () => {
  expect(Object.keys(StormGateToolkit.tools).sort()).toEqual([
    "knowledge_fact",
    "knowledge_propose_memory",
    "knowledge_propose_page",
    "knowledge_read",
    "knowledge_search",
  ]);
});
