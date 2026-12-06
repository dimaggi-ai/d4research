import { describe, expect, it } from "vite-plus/test";
import { CLIENT_GUARDED_RPC_SCOPES, clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";

describe("Storm Gate permissions", () => {
  it.each([
    WS_METHODS.stormGateStatus,
    WS_METHODS.stormGateListSources,
    WS_METHODS.stormGateReadSource,
    WS_METHODS.stormGateListRevisions,
    WS_METHODS.stormGateSearch,
    WS_METHODS.stormGateGetFact,
    WS_METHODS.stormGateListProposals,
  ])("keeps %s available to query clients while the server authorizes reads", (method) => {
    expect(Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)).toBe(false);
    expect(clientRpcRequiredScopes(method, {})).toEqual([]);
  });
  it.each([
    WS_METHODS.stormGateSaveSource,
    WS_METHODS.stormGateResolvePageProposal,
    WS_METHODS.stormGateAcceptMemoryProposal,
    WS_METHODS.stormGateRejectMemoryProposal,
  ])("requires human settings scope for %s", (method) => {
    expect(clientRpcRequiredScopes(method, {})).toEqual(["settings:write"]);
  });
});
