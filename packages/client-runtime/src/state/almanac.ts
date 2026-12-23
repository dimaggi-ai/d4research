import type {
  AlmanacBrowseInput,
  AlmanacReadInput,
  AlmanacReadResult,
  AlmanacSearchInput,
} from "@d4research/contracts/almanac";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { WS_METHODS } from "@d4research/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
  /** The version of a note this text is; an edit of it names this one. */
  readonly version?: number;
}

// A note outside the shared scope names its scope before or after the version.
const noteVersion = (uri: string) => {
  const version = /^memory:[^#?]+(?:\?.*)?#v(\d+)(?=\?|$)/.exec(uri)?.[1];
  return version ? { version: Number(version) } : {};
};

/**
 * Puts the windows a provider hands out back together, reading each one where the last ended.
 * A window whose refresh failed counts with the text it had, so nothing already read goes away.
 */
export function joinDocument<E>(
  readWindow: (start: number) => AsyncResult.AsyncResult<AlmanacReadResult, E>,
): AsyncResult.AsyncResult<AlmanacDocument, E> {
  let content = "";
  let start = 0;
  let version: { version?: number } = {};
  let failed: AsyncResult.Failure<AlmanacReadResult, E> | undefined;
  for (let window = 1; ; window += 1) {
    const result = readWindow(start);
    if (result._tag === "Failure") failed ??= result;
    const part = Option.getOrUndefined(AsyncResult.value(result));
    if (part) {
      content += part.content;
      if (window === 1) version = noteVersion(part.uri);
      if (part.end < part.total && part.end > start && window < MAX_WINDOWS) {
        start = part.end;
        continue;
      }
    }
    const document = { content, complete: !!part && part.end >= part.total, ...version };
    if (window === 1 && !part) return AsyncResult.map(result, () => document);
    if (failed) {
      return AsyncResult.failure(failed.cause, {
        previousSuccess: Option.some(AsyncResult.success(document)),
        waiting: failed.waiting,
      });
    }
    return result._tag === "Success"
      ? AsyncResult.map(result, () => document)
      : AsyncResult.success(document, { waiting: true });
  }
}

type Scoped<T> = { readonly environmentId: EnvironmentId } & T;

export function createAlmanacEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const revision = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.keepAlive),
  );
  const rankedRevision = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.keepAlive),
  );
  /**
   * For a window focus: a change made elsewhere may be missing. Reranking a search or a recall
   * takes seconds, so those are not repeated and show such a change once their answer is stale.
   */
  const refreshListings = (environmentId: EnvironmentId, registry: AtomRegistry.AtomRegistry) => {
    registry.update(revision(environmentId), (value) => value + 1);
  };
  /** After a write or a new connection command every earlier answer is out of date. */
  const refresh = (environmentId: EnvironmentId, registry: AtomRegistry.AtomRegistry) => {
    refreshListings(environmentId, registry);
    registry.update(rankedRevision(environmentId), (value) => value + 1);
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
  const ranked = {
    staleTimeMs: 30_000,
    refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      rankedRevision(environmentId),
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
    ...ranked,
    label: "almanac:search",
    tag: WS_METHODS.almanacSearch,
  });
  const recall = createEnvironmentRpcQueryAtomFamily(runtime, {
    ...ranked,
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
    refreshListings,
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
