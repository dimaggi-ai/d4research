import * as C from "@d4research/contracts/stormGate";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Client from "./StormGateClient.ts";
import * as Process from "./StormGateProcess.ts";

export const ProposePage = Schema.Struct({
  sourceId: Schema.String,
  expectedRevision: Schema.String,
  content: Schema.String.check(Schema.isMaxLength(2_000_000)),
  idempotencyKey: Schema.String,
});
export const ProposeMemory = Schema.Struct({
  revisionId: Schema.String,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8000)),
  start: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  end: Schema.Int.check(Schema.isGreaterThan(0)),
  idempotencyKey: Schema.String,
});
export const Proposed = Schema.Struct({ id: Schema.String, status: Schema.Literal("proposed") });

export class StormGateAgent extends Context.Service<
  StormGateAgent,
  {
    readonly status: () => Effect.Effect<C.StormGateStatus, C.StormGateError>;
    readonly listSources: (
      input: C.StormGateListSourcesInput,
    ) => Effect.Effect<C.StormGateListSourcesResult, C.StormGateError>;
    readonly readSource: (
      input: C.StormGateReadSourceInput,
    ) => Effect.Effect<C.StormGateReadSourceResult, C.StormGateError>;
    readonly listRevisions: (
      input: C.StormGateListRevisionsInput,
    ) => Effect.Effect<C.StormGateListRevisionsResult, C.StormGateError>;
    readonly search: (
      input: C.StormGateSearchInput,
    ) => Effect.Effect<C.StormGateSearchResult, C.StormGateError>;
    readonly getFact: (
      input: C.StormGateGetFactInput,
    ) => Effect.Effect<C.StormGateFact, C.StormGateError>;
    readonly listProposals: (
      input: C.StormGateListProposalsInput,
    ) => Effect.Effect<C.StormGateListProposalsResult, C.StormGateError>;
    readonly proposePage: (
      input: typeof ProposePage.Type,
    ) => Effect.Effect<typeof Proposed.Type, C.StormGateError>;
    readonly proposeMemory: (
      input: typeof ProposeMemory.Type,
    ) => Effect.Effect<typeof Proposed.Type, C.StormGateError>;
  }
>()("d4research/storm-gate/StormGateService/StormGateAgent") {}

export class StormGateHuman extends Context.Service<
  StormGateHuman,
  {
    readonly saveSource: (
      input: C.StormGateSaveSourceInput,
      actor: string,
    ) => Effect.Effect<C.StormGateSaveSourceResult, C.StormGateError>;
    readonly resolvePageProposal: (
      input: C.StormGateResolvePageProposalInput,
      actor: string,
    ) => Effect.Effect<C.StormGateProposalResolution, C.StormGateError>;
    readonly acceptMemoryProposal: (
      input: C.StormGateAcceptMemoryProposalInput,
      actor: string,
    ) => Effect.Effect<C.StormGateProposalResolution, C.StormGateError>;
    readonly rejectMemoryProposal: (
      input: C.StormGateRejectMemoryProposalInput,
      actor: string,
    ) => Effect.Effect<C.StormGateProposalResolution, C.StormGateError>;
  }
>()("d4research/storm-gate/StormGateService/StormGateHuman") {}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const pageQuery = (input: { limit?: number; after?: string }) =>
  new URLSearchParams({
    limit: String(input.limit ?? 20),
    ...(input.after ? { after: input.after } : {}),
  }).toString();
const decode = <A>(schema: Schema.Codec<A>, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    // oxlint-disable-next-line t3code/require-error-cause -- StormGateError is a contracts wire error with no cause field; its code names the failure
    Effect.mapError(() => new C.StormGateError({ code: "malformed" })),
  );
const scoped = (namespace: string, value: unknown) => ({ ...record(value), namespace });
const scopedPage = (namespace: string, value: unknown) => {
  const data = record(value);
  return {
    ...data,
    items: Array.isArray(data.items)
      ? data.items.map((item) => scoped(namespace, item))
      : data.items,
  };
};

const makeAgent = Effect.gen(function* () {
  const client = yield* Client.StormGateClient;
  const process = yield* Process.StormGateProcess;
  return StormGateAgent.of({
    status: Effect.fn("StormGateAgent.status")(() => process.status),
    listSources: Effect.fn("StormGateAgent.listSources")(function* (input) {
      const result = yield* client.request("agent", "GET", `/sources?${pageQuery(input)}`);
      return yield* decode(
        C.StormGateListSourcesResult,
        scopedPage(result.namespace, result.value),
      );
    }),
    readSource: Effect.fn("StormGateAgent.readSource")(function* (input) {
      const result = yield* client.request(
        "agent",
        "GET",
        `/sources/${encodeURIComponent(input.sourceId)}${input.revisionId ? `?revision_id=${encodeURIComponent(input.revisionId)}` : ""}`,
      );
      const source = scoped(result.namespace, result.value);
      return yield* decode(C.StormGateReadSourceResult, { source, revision: source });
    }),
    listRevisions: Effect.fn("StormGateAgent.listRevisions")(function* (input) {
      const result = yield* client.request(
        "agent",
        "GET",
        `/sources/${encodeURIComponent(input.sourceId)}/revisions?${pageQuery(input)}`,
      );
      return yield* decode(
        C.StormGateListRevisionsResult,
        scopedPage(result.namespace, result.value),
      );
    }),
    search: Effect.fn("StormGateAgent.search")(function* (input) {
      const result = yield* client.request("agent", "POST", "/search", {
        query: input.query,
        top_k: input.topK ?? 5,
        mode: input.mode ?? "hybrid",
      });
      return yield* decode(C.StormGateSearchResult, scoped(result.namespace, result.value));
    }),
    getFact: Effect.fn("StormGateAgent.getFact")(function* (input) {
      const query = new URLSearchParams({
        ...(input.validAt ? { valid_at: input.validAt } : {}),
        ...(input.knownAt ? { known_at: input.knownAt } : {}),
      });
      const result = yield* client.request(
        "agent",
        "GET",
        `/facts/${encodeURIComponent(input.entity)}/${encodeURIComponent(input.attribute)}?${query}`,
      );
      return yield* decode(C.StormGateFact, scoped(result.namespace, result.value));
    }),
    listProposals: Effect.fn("StormGateAgent.listProposals")(function* (input) {
      const result = yield* client.request(
        "agent",
        "GET",
        `/${input.kind === "page" ? "page" : "memory"}-proposals?${pageQuery(input)}`,
      );
      return yield* decode(C.StormGateListProposalsResult, {
        ...record(result.value),
        kind: input.kind,
      });
    }),
    proposePage: Effect.fn("StormGateAgent.proposePage")(function* (input) {
      const result = yield* client.request("agent", "POST", "/page-proposals", {
        source_id: input.sourceId,
        expected_revision: input.expectedRevision,
        content: input.content,
        idempotency_key: input.idempotencyKey,
      });
      return yield* decode(Proposed, result.value);
    }),
    proposeMemory: Effect.fn("StormGateAgent.proposeMemory")(function* (input) {
      const result = yield* client.request("agent", "POST", "/memory-proposals", {
        revision_id: input.revisionId,
        text: input.text,
        start: input.start,
        end: input.end,
        idempotency_key: input.idempotencyKey,
      });
      return yield* decode(Proposed, result.value);
    }),
  });
});
const makeHuman = Effect.gen(function* () {
  const client = yield* Client.StormGateClient;
  return StormGateHuman.of({
    saveSource: Effect.fn("StormGateHuman.saveSource")(function* (input, _actor) {
      const result =
        input.kind === "create"
          ? yield* client.request("human", "POST", "/ingest", {
              uri: input.uri,
              content: input.content,
              idempotency_key: input.idempotencyKey,
              create_only: true,
            })
          : yield* client.request(
              "human",
              "PUT",
              `/sources/${encodeURIComponent(input.sourceId)}`,
              {
                content: input.content,
                expected_revision: input.expectedRevision,
                idempotency_key: input.idempotencyKey,
              },
            );
      return yield* decode(C.StormGateSaveSourceResult, result.value);
    }),
    resolvePageProposal: Effect.fn("StormGateHuman.resolvePageProposal")(function* (input, actor) {
      const result = yield* client.request(
        "human",
        "POST",
        `/page-proposals/${encodeURIComponent(input.id)}/resolve`,
        { action: input.action, actor },
      );
      return yield* decode(C.StormGateProposalResolution, result.value);
    }),
    acceptMemoryProposal: Effect.fn("StormGateHuman.acceptMemoryProposal")(
      function* (input, actor) {
        const result = yield* client.request(
          "human",
          "POST",
          `/memory-proposals/${encodeURIComponent(input.id)}/accept`,
          {
            entity: input.entity,
            attribute: input.attribute,
            value: input.value,
            valid_from: input.validFrom,
            expected_version: input.expectedVersion,
            idempotency_key: input.idempotencyKey,
            evidence: input.evidence.note,
            acceptance: "human",
            actor,
          },
        );
        return yield* decode(C.StormGateProposalResolution, result.value);
      },
    ),
    rejectMemoryProposal: Effect.fn("StormGateHuman.rejectMemoryProposal")(
      function* (input, _actor) {
        const result = yield* client.request(
          "human",
          "DELETE",
          `/memory-proposals/${encodeURIComponent(input.id)}`,
        );
        return yield* decode(C.StormGateProposalResolution, result.value);
      },
    ),
  });
});
export const layerAgent = Layer.effect(StormGateAgent, makeAgent);
export const layerHuman = Layer.effect(StormGateHuman, makeHuman);
