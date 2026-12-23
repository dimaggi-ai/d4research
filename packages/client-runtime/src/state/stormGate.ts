import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { WS_METHODS } from "@d4research/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createStormGateEnvironmentAtoms<R, E>(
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
  return {
    refresh,
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "storm-gate:status",
      tag: WS_METHODS.stormGateStatus,
      staleTimeMs: 5_000,
      refreshTrigger,
    }),
    sources: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "storm-gate:sources",
      tag: WS_METHODS.stormGateListSources,
      staleTimeMs: 5_000,
      refreshTrigger,
    }),
    source: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "storm-gate:source",
      tag: WS_METHODS.stormGateReadSource,
      staleTimeMs: 5_000,
      refreshTrigger,
    }),
    revisions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "storm-gate:revisions",
      tag: WS_METHODS.stormGateListRevisions,
      staleTimeMs: 5_000,
      refreshTrigger,
    }),
    search: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "storm-gate:search",
      tag: WS_METHODS.stormGateSearch,
      staleTimeMs: 5_000,
      refreshTrigger,
    }),
    fact: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "storm-gate:fact",
      tag: WS_METHODS.stormGateGetFact,
      staleTimeMs: 5_000,
      refreshTrigger,
    }),
    proposals: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "storm-gate:proposals",
      tag: WS_METHODS.stormGateListProposals,
      staleTimeMs: 5_000,
      refreshTrigger,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "storm-gate:save",
      tag: WS_METHODS.stormGateSaveSource,
      onSettled,
    }),
    resolvePage: createEnvironmentRpcCommand(runtime, {
      label: "storm-gate:resolvePage",
      tag: WS_METHODS.stormGateResolvePageProposal,
      onSettled,
    }),
    acceptMemory: createEnvironmentRpcCommand(runtime, {
      label: "storm-gate:acceptMemory",
      tag: WS_METHODS.stormGateAcceptMemoryProposal,
      onSettled,
    }),
    rejectMemory: createEnvironmentRpcCommand(runtime, {
      label: "storm-gate:rejectMemory",
      tag: WS_METHODS.stormGateRejectMemoryProposal,
      onSettled,
    }),
  };
}
