import { expect, it } from "@effect/vitest";
import type { AuthSessionState } from "@d4research/contracts/auth";
import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { clientRpcRequiredScopes } from "@d4research/contracts/clientRpcPermissions";
import { WS_METHODS } from "@d4research/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Cause from "effect/Cause";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { AVAILABLE_CONNECTION_STATE, PrimaryConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type * as RpcSession from "../rpc/session.ts";
import { createAlmanacEnvironmentAtoms, joinDocument } from "./almanac.ts";

const environmentId = EnvironmentId.make("test-environment");
const target = new PrimaryConnectionTarget({
  environmentId,
  label: "Test",
  httpBaseUrl: "https://memory.example.test",
  wsBaseUrl: "wss://memory.example.test",
});
const readerMayDelete: AuthSessionState = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: clientRpcRequiredScopes(WS_METHODS.almanacForget, undefined),
};

const harness = Effect.gen(function* () {
  const calls: string[] = [];
  const answer = (name: string, value: unknown) => () =>
    Effect.sync(() => {
      calls.push(name);
      return value;
    });
  const session = {
    client: {
      [WS_METHODS.almanacBrowse]: answer("browse", {
        categories: [],
        memories: [],
        passages: [],
        nextOffset: null,
        total: null,
      }),
      [WS_METHODS.almanacSearch]: answer("search", { passages: [], indexingIncomplete: false }),
      [WS_METHODS.almanacRecall]: answer("recall", { memories: [] }),
      [WS_METHODS.almanacForget]: answer("forget", { result: "forgotten" }),
    },
  } as unknown as RpcSession.RpcSession;
  const state = yield* SubscriptionRef.make({
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online" as const,
    phase: "connected" as const,
    attempt: 1,
    generation: 1,
  });
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state,
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(
      Option.some({
        environmentId,
        label: target.label,
        httpBaseUrl: target.httpBaseUrl,
        socketUrl: `${target.wsBaseUrl}/ws`,
        httpAuthorization: null,
        target,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const registry = EnvironmentRegistry.EnvironmentRegistry.of({
    run: (_id: EnvironmentId, effect: Effect.Effect<unknown, never>) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_id: EnvironmentId, stream: Stream.Stream<unknown, never>) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    stateChanges: () => SubscriptionRef.changes(state),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const atoms = createAlmanacEnvironmentAtoms(
    Atom.runtime(
      Layer.merge(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry),
        RpcHttp.layerRemoteHttpClient(async () => Response.json(readerMayDelete)),
      ),
    ),
  );
  return { calls, atoms };
});

it.effect("a window focus repeats the listing, a new command the search and recall too", () =>
  Effect.gen(function* () {
    const { calls, atoms } = yield* harness;
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const queries = [
      atoms.almanacBrowseQuery({ environmentId, path: "", offset: 0 }),
      atoms.almanacSearchQuery({ environmentId, query: "q", limit: 20 }),
      atoms.almanacRecallQuery({ environmentId, query: "q", limit: 20 }),
    ];
    for (const query of queries) registry.mount(query as Atom.Atom<unknown>);
    const settle = Effect.forEach(queries, (query) =>
      AtomRegistry.getResult(
        registry,
        query as unknown as Atom.Atom<AsyncResult.AsyncResult<unknown, never>>,
        { suspendOnWaiting: true },
      ).pipe(Effect.tap(() => Effect.yieldNow)),
    );
    yield* settle;
    expect(calls.toSorted()).toEqual(["browse", "recall", "search"]);
    calls.length = 0;
    atoms.refreshListings(environmentId, registry);
    yield* settle;
    expect(calls).toEqual(["browse"]);
    calls.length = 0;
    atoms.refresh(environmentId, registry);
    yield* settle;
    expect(calls.toSorted()).toEqual(["browse", "recall", "search"]);
    // The page's own write must still drop a deleted note from the results at once.
    calls.length = 0;
    yield* atoms.almanacForgetCommand.run(registry, {
      environmentId,
      input: { memoryId: "note" },
    });
    yield* settle;
    expect(calls.toSorted()).toEqual(["browse", "forget", "recall", "search"]);
  }),
);

it("a failed later window keeps the text already read", () => {
  const window = (start: number) =>
    start === 0
      ? AsyncResult.success({ uri: "u", start: 0, end: 4, total: 8, content: "0123" })
      : AsyncResult.failure<never, string>(Cause.fail("offline"));
  const result = joinDocument(window as never);
  expect(result._tag).toBe("Failure");
  expect(AsyncResult.getOrElse(result, () => null)).toEqual({ content: "0123", complete: false });
});

it.each([[[0]], [[4]], [[0, 4, 8]]])(
  "a refresh that fails at %j keeps the page text",
  (failing) => {
    const window = (start: number) => {
      const content = "0123456789".slice(start, start + 4);
      const seen = AsyncResult.success({
        uri: "u",
        start,
        end: start + content.length,
        total: 10,
        content,
      });
      return failing.includes(start)
        ? AsyncResult.failure<typeof seen.value, string>(Cause.fail("offline"), {
            previousSuccess: Option.some(seen),
          })
        : seen;
    };
    const result = joinDocument(window);
    expect(result._tag).toBe("Failure");
    expect(AsyncResult.getOrElse(result, () => null)).toEqual({
      content: "0123456789",
      complete: true,
    });
  },
);

it.each([
  ["memory:n#v3", 3],
  ["memory:n#v12?scope=user:ann", 12],
  ["memory:n?scope=user:ann#v3", 3],
  ["memory:n?scope=team#1#v3", 3],
  ["memory:n#v3?scope=a#v9", 3],
  ["file:plan#v3", undefined],
])("an edit of %s names version %s", (uri, version) => {
  const result = joinDocument(() =>
    AsyncResult.success({ uri, start: 0, end: 4, total: 4, content: "Text" }),
  );
  expect(AsyncResult.getOrElse(result, () => null)?.version).toBe(version);
});
