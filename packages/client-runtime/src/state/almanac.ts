import type {
  AlmanacBrowseInput,
  AlmanacReadInput,
  AlmanacReadResult,
  AlmanacSearchInput,
} from "@d4research/contracts/almanac";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { WS_METHODS } from "@d4research/contracts/rpc";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const READ_WINDOW = 8000;
const MAX_WINDOWS = 40;

export interface AlmanacDocument {
  readonly content: string;
  /** False while later parts load, and for a document past the read limit. */
  readonly complete: boolean;
}

/** Puts the windows a provider hands out back together, reading each one where the last ended. */
export function joinDocument<E>(
  readWindow: (start: number) => AsyncResult.AsyncResult<AlmanacReadResult, E>,
): AsyncResult.AsyncResult<AlmanacDocument, E> {
  let content = "";
  let start = 0;
  for (let window = 1; ; window += 1) {
    const result = readWindow(start);
    if (result._tag === "Initial" && window > 1) {
      return AsyncResult.success({ content, complete: false }, { waiting: true });
    }
    if (result._tag !== "Success") {
      return AsyncResult.map(result, () => ({ content, complete: false }));
    }
    content += result.value.content;
    const { end, total } = result.value;
    if (end >= total || end <= start || window === MAX_WINDOWS) {
      return AsyncResult.map(result, () => ({ content, complete: end >= total }));
    }
    start = end;
  }
}

type Scoped<T> = { readonly environmentId: EnvironmentId } & T;

export function createAlmanacEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const revision = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.keepAlive),
  );
  const refresh = (environmentId: EnvironmentId, registry: AtomRegistry.AtomRegistry) => {
    registry.update(revision(environmentId), (value) => value + 1);
  };
  const refreshTrigger = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    revision(environmentId);
  const onSettled = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => refresh(environmentId, registry));
  const query = {
    staleTimeMs: 30_000,
    refreshTrigger,
  };
  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    ...query,
    label: "almanac:status",
    tag: WS_METHODS.almanacStatus,
  });
  const browse = createEnvironmentRpcQueryAtomFamily(runtime, {
    ...query,
    label: "almanac:browse",
    tag: WS_METHODS.almanacBrowse,
  });
  const search = createEnvironmentRpcQueryAtomFamily(runtime, {
    ...query,
    label: "almanac:search",
    tag: WS_METHODS.almanacSearch,
  });
  const recall = createEnvironmentRpcQueryAtomFamily(runtime, {
    ...query,
    label: "almanac:recall",
    tag: WS_METHODS.almanacRecall,
  });
  const read = createEnvironmentRpcQueryAtomFamily(runtime, {
    ...query,
    label: "almanac:read",
    tag: WS_METHODS.almanacRead,
  });
  // The server hands out a document in windows; readers want the whole text.
  const document = Atom.family((environmentId: EnvironmentId) =>
    Atom.family((sourceId: string) =>
      Atom.make((get) =>
        joinDocument((start) =>
          get(read({ environmentId, input: { sourceId, start, maxChars: READ_WINDOW } })),
        ),
      ),
    ),
  );
  return {
    refresh,
    almanacStatusQuery: (environmentId: EnvironmentId) => status({ environmentId, input: {} }),
    almanacBrowseQuery: ({ environmentId, ...input }: Scoped<AlmanacBrowseInput>) =>
      browse({ environmentId, input }),
    almanacSearchQuery: ({ environmentId, ...input }: Scoped<AlmanacSearchInput>) =>
      search({ environmentId, input }),
    almanacRecallQuery: ({ environmentId, ...input }: Scoped<AlmanacSearchInput>) =>
      recall({ environmentId, input }),
    almanacReadQuery: ({ environmentId, ...input }: Scoped<AlmanacReadInput>) =>
      read({ environmentId, input }),
    almanacDocumentQuery: (environmentId: EnvironmentId, sourceId: string) =>
      document(environmentId)(sourceId),
    almanacRememberCommand: createEnvironmentRpcCommand(runtime, {
      label: "almanac:remember",
      tag: WS_METHODS.almanacRemember,
      onSettled,
    }),
    almanacUpdateCommand: createEnvironmentRpcCommand(runtime, {
      label: "almanac:update",
      tag: WS_METHODS.almanacUpdate,
      onSettled,
    }),
    almanacForgetCommand: createEnvironmentRpcCommand(runtime, {
      label: "almanac:forget",
      tag: WS_METHODS.almanacForget,
      onSettled,
    }),
  };
}
