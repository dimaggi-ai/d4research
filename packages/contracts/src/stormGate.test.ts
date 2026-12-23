import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  StormGateError,
  StormGateSaveSourceInput,
  StormGateAcceptMemoryProposalInput,
  StormGateSearchResult,
  StormGateSearchInput,
  StormGateRevision,
  StormGateListSourcesResult,
  StormGateListProposalsResult,
} from "./stormGate.ts";
import {
  ServerSettings,
  ServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
} from "./settings.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const decodePatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeSources = Schema.decodeUnknownSync(StormGateListSourcesResult);
const decodeProposals = Schema.decodeUnknownSync(StormGateListProposalsResult);
const decodeSearchResult = Schema.decodeUnknownSync(StormGateSearchResult);
const decodeRevision = Schema.decodeUnknownSync(StormGateRevision);
const encodeError = Schema.encodeSync(StormGateError);

describe("Storm Gate settings", () => {
  it("decodes old settings with the engine disabled and no executable or namespace", () => {
    expect(decodeSettings({}).stormGate).toEqual({
      mode: "managed",
      url: "",
      credentialsFile: "",
      enabled: false,
      command: "",
      namespace: "",
    });
    expect(decodeSettings({ stormGate: { enabled: true } }).stormGate).toEqual({
      mode: "managed",
      url: "",
      credentialsFile: "",
      enabled: true,
      command: "",
      namespace: "",
    });
  });
  it("preserves legacy managed configuration when decoding old settings", () => {
    expect(
      decodeSettings({ stormGate: { enabled: true, command: "/opt/engine", namespace: "notes" } })
        .stormGate,
    ).toEqual({
      mode: "managed",
      url: "",
      credentialsFile: "",
      enabled: true,
      command: "/opt/engine",
      namespace: "notes",
    });
  });
  it("accepts remote settings without putting credentials in the URL", () => {
    const remote = {
      mode: "remote",
      url: "https://knowledge.example.test",
      credentialsFile: "/etc/d4/storm-gate.json",
      namespace: "shared-notes",
    };
    const patch = decodePatch({ stormGate: remote });
    expect(patch.stormGate).toEqual(remote);
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual(["providers:manage"]);
    for (const url of [
      "https://knowledge.example.test/",
      "http://localhost:8080",
      "http://127.0.0.1:8080",
      "http://[::1]:8080",
      "",
    ])
      expect(decodePatch({ stormGate: { url } }).stormGate?.url).toBe(url);
  });
  it.each([
    "http://knowledge.example.test",
    "ftp://localhost",
    "https://knowledge.example.test/base",
    "https://user:secret@example.test",
    "https://example.test?token=secret",
    "https://example.test#secret",
    "relative",
    "https://" + "x".repeat(4096),
  ])("rejects unsafe remote URL %s", (url) => {
    expect(() => decodePatch({ stormGate: { url } })).toThrow();
  });
  it.each(["credentials.json", "./credentials.json", "/etc/credentials\u0000"])(
    "requires an absolute credentials file path: %s",
    (credentialsFile) => {
      expect(() => decodePatch({ stormGate: { credentialsFile } })).toThrow();
    },
  );
  it("accepts absolute credentials file paths and rejects unknown connection modes", () => {
    for (const credentialsFile of ["", "/etc/d4/storm-gate.json", "C:\\d4\\credentials.json"])
      expect(decodePatch({ stormGate: { credentialsFile } }).stormGate?.credentialsFile).toBe(
        credentialsFile,
      );
    expect(() => decodePatch({ stormGate: { mode: "automatic" } })).toThrow();
  });
  it("allows a partial patch and requires provider management permission", () => {
    const patch = decodePatch({ stormGate: { command: "/opt/storm-gate/bin/engine" } });
    expect(patch.stormGate).toEqual({ command: "/opt/storm-gate/bin/engine" });
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual(["providers:manage"]);
    expect(
      requiredScopesForServerSettingsPatch(
        decodePatch({ almanac: { command: "/usr/bin/almanac" } }),
      ),
    ).toEqual(["providers:manage"]);
    expect(
      requiredScopesForServerSettingsPatch(
        decodePatch({ decision: { baseUrl: "http://127.0.0.1:8000" } }),
      ),
    ).toEqual(["providers:manage"]);
  });
  it.each(["engine", "./engine", "http://localhost:8000", "/bin/engine\u0000"])(
    "rejects a command string: %s",
    (command) => {
      expect(() => decodePatch({ stormGate: { command } })).toThrow();
    },
  );
  it("accepts platform absolute executable paths", () => {
    for (const command of [
      "/opt/engine",
      "C:\\engine\\engine.exe",
      "/opt/Storm Gate/engine",
      "C:\\Program Files\\engine.exe",
      "/opt/engine;$safe",
      "",
    ])
      expect(decodePatch({ stormGate: { command } }).stormGate?.command).toBe(command);
  });
});
describe("Storm Gate boundaries", () => {
  it("requires a revision guard for edits and accepts creates without one", () => {
    const decode = Schema.decodeUnknownSync(StormGateSaveSourceInput);
    expect(
      decode({ kind: "create", uri: "research:note", content: "note", idempotencyKey: "key" }).kind,
    ).toBe("create");
    expect(() =>
      decode({ kind: "edit", sourceId: "source", content: "note", idempotencyKey: "key" }),
    ).toThrow();
  });
  it("validates JSON fact values, evidence, and expected versions", () => {
    const decode = Schema.decodeUnknownSync(StormGateAcceptMemoryProposalInput);
    const input = {
      id: "p",
      entity: "e",
      attribute: "a",
      value: { count: 2 },
      validFrom: "2026-11-06T00:00:00Z",
      expectedVersion: 0,
      idempotencyKey: "key",
      evidence: { acceptance: "human", note: "Reviewed" },
    };
    expect(decode(input).value).toEqual({ count: 2 });
    expect(() => decode({ ...input, expectedVersion: -1 })).toThrow();
    expect(() => decode({ ...input, value: undefined })).toThrow();
    expect(() => decode({ ...input, evidence: { acceptance: "agent", note: "" } })).toThrow();
  });
  it("decodes empty lists and search without requiring fact provenance", () => {
    expect(decodeSources({ items: [], next_cursor: null })).toEqual({
      items: [],
      next_cursor: null,
    });
    expect(
      decodeProposals({
        kind: "page",
        items: [],
        next_cursor: null,
      }).kind,
    ).toBe("page");
    expect(
      decodeSearchResult({
        namespace: "research",
        results: [],
        indexing: { total_chunks: 0, indexed_chunks: 0, complete: true },
        elapsed_ms: 0,
        mode: "lexical",
        model_id: null,
      }).results,
    ).toEqual([]);
  });
  it("bounds search queries and result counts", () => {
    const decode = Schema.decodeUnknownSync(StormGateSearchInput);
    expect(decode({ query: "topic", mode: "structural", topK: 10 }).topK).toBe(10);
    for (const topK of [0, 11, 1.5]) expect(() => decode({ query: "topic", topK })).toThrow();
    expect(() => decode({ query: "x".repeat(2001) })).toThrow();
    expect(() => decode({ query: "topic", mode: "remote" })).toThrow();
  });
  it("accepts revision history summaries without content", () => {
    expect(
      decodeRevision({
        namespace: "research",
        source_id: "s",
        revision_id: "r",
        content_hash: "hash",
        created_at: "2026-11-06T00:00:00Z",
        metadata: {},
      }).content,
    ).toBeUndefined();
  });
  it("bounds errors and does not expose arbitrary upstream messages", () => {
    const decode = Schema.decodeUnknownSync(StormGateError);
    const error = decode({
      _tag: "StormGateError",
      code: "unavailable",
      status: 503,
      message: "token=secret",
    });
    expect(error.message).toBe("Storm Gate operation failed (unavailable).");
    expect(JSON.stringify(encodeError(error))).not.toContain("secret");
    expect(() => decode({ _tag: "StormGateError", code: "private upstream text" })).toThrow();
    expect(() => decode({ _tag: "StormGateError", code: "unavailable", status: 900 })).toThrow();
  });
});
