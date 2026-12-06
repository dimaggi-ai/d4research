import * as Schema from "effect/Schema";

const Id = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.makeFilter((value) => value !== "." && value !== ".."),
);
const Content = Schema.String.check(Schema.isMaxLength(2000000));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Limit = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100));
const Page = { limit: Schema.optionalKey(Limit), after: Schema.optionalKey(Id) };
const Metadata = Schema.Record(Schema.String, Schema.Json);

export const StormGateStatus = Schema.Struct({
  enabled: Schema.Boolean,
  running: Schema.Boolean,
  namespace: Schema.String,
  home: Schema.String,
  detail: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
});
export type StormGateStatus = typeof StormGateStatus.Type;
export const StormGateSource = Schema.Struct({
  namespace: Id,
  id: Id,
  uri: Id,
  current_revision: Id,
  content_hash: Id,
  created_at: Schema.String,
  metadata: Schema.optionalKey(Metadata),
});
export type StormGateSource = typeof StormGateSource.Type;
export const StormGateRevision = Schema.Struct({
  namespace: Id,
  source_id: Id,
  revision_id: Id,
  content_hash: Id,
  content: Schema.optionalKey(Content),
  created_at: Schema.String,
  metadata: Metadata,
});
export type StormGateRevision = typeof StormGateRevision.Type;
export const StormGateListSourcesInput = Schema.Struct(Page);
export type StormGateListSourcesInput = typeof StormGateListSourcesInput.Type;
export const StormGateListSourcesResult = Schema.Struct({
  items: Schema.Array(StormGateSource),
  next_cursor: Schema.NullOr(Id),
});
export type StormGateListSourcesResult = typeof StormGateListSourcesResult.Type;
export const StormGateReadSourceInput = Schema.Struct({
  sourceId: Id,
  revisionId: Schema.optionalKey(Id),
});
export type StormGateReadSourceInput = typeof StormGateReadSourceInput.Type;
export const StormGateReadSourceResult = Schema.Struct({
  source: StormGateSource,
  revision: StormGateRevision,
});
export type StormGateReadSourceResult = typeof StormGateReadSourceResult.Type;
export const StormGateListRevisionsInput = Schema.Struct({ sourceId: Id, ...Page });
export type StormGateListRevisionsInput = typeof StormGateListRevisionsInput.Type;
export const StormGateListRevisionsResult = Schema.Struct({
  items: Schema.Array(StormGateRevision),
  next_cursor: Schema.NullOr(Id),
});
export type StormGateListRevisionsResult = typeof StormGateListRevisionsResult.Type;
export const StormGateIndexing = Schema.Struct({
  total_chunks: Count,
  indexed_chunks: Count,
  complete: Schema.Boolean,
});
export type StormGateIndexing = typeof StormGateIndexing.Type;
export const StormGateSearchInput = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  mode: Schema.optionalKey(Schema.Literals(["hybrid", "structural"])),
  topK: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(10)),
  ),
});
export type StormGateSearchInput = typeof StormGateSearchInput.Type;
export const StormGateSearchResult = Schema.Struct({
  namespace: Id,
  results: Schema.Array(
    Schema.Struct({
      source_id: Id,
      revision_id: Id,
      path: Schema.String,
      text: Schema.String,
      content_hash: Id,
      start_offset: Count,
      end_offset: Count,
      answer_class: Id,
    }),
  ),
  indexing: StormGateIndexing,
  elapsed_ms: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  mode: Id,
  model_id: Schema.NullOr(Id),
});
export type StormGateSearchResult = typeof StormGateSearchResult.Type;
export const StormGateGetFactInput = Schema.Struct({
  entity: Id,
  attribute: Id,
  validAt: Schema.optionalKey(Id),
  knownAt: Schema.optionalKey(Id),
});
export type StormGateGetFactInput = typeof StormGateGetFactInput.Type;
export const StormGateEvidence = Schema.Struct({
  acceptance: Schema.Literal("human"),
  note: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  actor: Schema.optionalKey(Id),
});
export type StormGateEvidence = typeof StormGateEvidence.Type;
export const StormGateFact = Schema.Struct({
  namespace: Id,
  entity: Id,
  attribute: Id,
  value: Schema.Json,
  current_version: Count,
  version: Count,
  valid_from: Schema.String,
  recorded_at: Schema.String,
  evidence: StormGateEvidence,
  answer_class: Id,
});
export type StormGateFact = typeof StormGateFact.Type;
const ProposalStatus = Schema.Literals(["proposed", "accepted", "rejected"]);
export const StormGatePageProposal = Schema.Struct({
  id: Id,
  source_id: Id,
  expected_revision: Id,
  content: Content,
  status: ProposalStatus,
  created_at: Schema.String,
  uri: Id,
  stale: Schema.Boolean,
});
export type StormGatePageProposal = typeof StormGatePageProposal.Type;
export const StormGateMemoryProposal = Schema.Struct({
  id: Id,
  text: Schema.String,
  revision_id: Id,
  start_offset: Count,
  end_offset: Count,
  status: ProposalStatus,
  created_at: Schema.String,
  source_id: Id,
  uri: Id,
  evidence: Schema.String,
});
export type StormGateMemoryProposal = typeof StormGateMemoryProposal.Type;
export const StormGateListProposalsInput = Schema.Struct({
  kind: Schema.Literals(["page", "memory"]),
  ...Page,
});
export type StormGateListProposalsInput = typeof StormGateListProposalsInput.Type;
export const StormGateListProposalsResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    items: Schema.Array(StormGatePageProposal),
    next_cursor: Schema.NullOr(Id),
  }),
  Schema.Struct({
    kind: Schema.Literal("memory"),
    items: Schema.Array(StormGateMemoryProposal),
    next_cursor: Schema.NullOr(Id),
  }),
]);
export type StormGateListProposalsResult = typeof StormGateListProposalsResult.Type;
export const StormGateSaveSourceInput = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("create"), uri: Id, content: Content, idempotencyKey: Id }),
  Schema.Struct({
    kind: Schema.Literal("edit"),
    sourceId: Id,
    expectedRevision: Id,
    content: Content,
    idempotencyKey: Id,
  }),
]);
export type StormGateSaveSourceInput = typeof StormGateSaveSourceInput.Type;
export const StormGateSaveSourceResult = Schema.Struct({
  source_id: Id,
  revision_id: Id,
  content_hash: Id,
  indexing: Schema.String,
});
export type StormGateSaveSourceResult = typeof StormGateSaveSourceResult.Type;
export const StormGateResolvePageProposalInput = Schema.Struct({
  id: Id,
  action: Schema.Literals(["accept", "reject"]),
});
export type StormGateResolvePageProposalInput = typeof StormGateResolvePageProposalInput.Type;
export const StormGateAcceptMemoryProposalInput = Schema.Struct({
  id: Id,
  entity: Id,
  attribute: Id,
  value: Schema.Json,
  validFrom: Id,
  expectedVersion: Count,
  idempotencyKey: Id,
  evidence: Schema.Struct({
    acceptance: Schema.Literal("human"),
    note: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  }),
});
export type StormGateAcceptMemoryProposalInput = typeof StormGateAcceptMemoryProposalInput.Type;
export const StormGateRejectMemoryProposalInput = Schema.Struct({ id: Id });
export type StormGateRejectMemoryProposalInput = typeof StormGateRejectMemoryProposalInput.Type;
export const StormGateProposalResolution = Schema.Struct({ id: Id, status: ProposalStatus });
export type StormGateProposalResolution = typeof StormGateProposalResolution.Type;

export class StormGateError extends Schema.TaggedError<StormGateError>()("StormGateError", {
  code: Schema.Literals([
    "disabled",
    "invalid_configuration",
    "unavailable",
    "timeout",
    "not_found",
    "conflict",
    "invalid_request",
    "forbidden",
    "oversized",
    "malformed",
  ]),
  status: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(400), Schema.isLessThanOrEqualTo(599)),
  ),
}) {
  override get message(): string {
    return `Storm Gate operation failed (${this.code}).`;
  }
}
