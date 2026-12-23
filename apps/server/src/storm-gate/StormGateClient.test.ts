import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Client from "./StormGateClient.ts";
import * as Process from "./StormGateProcess.ts";

const connection = {
  baseUrl: "http://127.0.0.1:12345",
  humanToken: "test-human",
  agentToken: "test-agent",
  namespace: "Global",
  home: "/test/home",
};
const process = Layer.succeed(
  Process.StormGateProcess,
  Process.StormGateProcess.of({
    connection: Effect.succeed(connection),
    withConnection: (use) => use(connection),
    status: Effect.succeed({
      enabled: true,
      running: true,
      namespace: "Global",
      home: "/test/home",
    }),
    stop: Effect.void,
  }),
);
function fixture(response: () => Response) {
  const requests: Array<{ url: string; authorization: string | undefined }> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      requests.push({ url: request.url, authorization: request.headers.authorization });
      return HttpClientResponse.fromWeb(request, response());
    }),
  );
  return {
    requests,
    layer: Client.layer.pipe(
      Layer.provide(process),
      Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
    ),
  };
}
describe("StormGateClient", () => {
  it.effect("keeps role tokens server-side and binds response namespace", () => {
    const f = fixture(() => Response.json({ value: 1 }));
    return Effect.gen(function* () {
      const client = yield* Client.StormGateClient;
      expect(yield* client.request("agent", "GET", "/sources")).toEqual({
        namespace: "Global",
        value: { value: 1 },
      });
      yield* client.request("human", "POST", "/ingest", { content: "hello" });
      expect(f.requests.map((r) => r.authorization)).toEqual([
        "Bearer test-agent",
        "Bearer test-human",
      ]);
    }).pipe(Effect.provide(f.layer));
  });
  it.effect("rejects foreign origins before sending credentials", () => {
    const f = fixture(() => Response.json({}));
    return Effect.gen(function* () {
      const client = yield* Client.StormGateClient;
      for (const path of [
        "https://example.test/",
        "//example.test/",
        "/sources/..",
        "/sources/%2e%2e",
        "/\\example.test/",
        "/bad\npath",
      ]) {
        const result = yield* Effect.result(client.request("agent", "GET", path));
        expect(Result.isFailure(result) && result.failure.code).toBe("invalid_request");
      }
      expect(f.requests).toHaveLength(0);
    }).pipe(Effect.provide(f.layer));
  });
  it.effect.each([
    [404, "not_found"],
    [409, "conflict"],
    [403, "forbidden"],
    [422, "invalid_request"],
    [500, "unavailable"],
  ] as const)("sanitizes HTTP %s", ([status, code]) => {
    const f = fixture(() => new Response("private failure details", { status }));
    return Effect.gen(function* () {
      const client = yield* Client.StormGateClient;
      const result = yield* Effect.result(client.request("agent", "GET", "/sources"));
      expect(Result.isFailure(result) && result.failure.code).toBe(code);
      expect(String(result)).not.toContain("private failure details");
    }).pipe(Effect.provide(f.layer));
  });
  it.effect.each([
    ["invalid JSON", () => new Response("not json"), "malformed"],
    [
      "declared oversize",
      () => new Response("{}", { headers: { "content-length": "12100001" } }),
      "oversized",
    ],
    ["stream oversize", () => new Response("x".repeat(12_100_001)), "oversized"],
  ] as const)("rejects %s", ([_name, response, code]) => {
    const f = fixture(response);
    return Effect.gen(function* () {
      const client = yield* Client.StormGateClient;
      const result = yield* Effect.result(client.request("agent", "GET", "/sources"));
      expect(Result.isFailure(result) && result.failure.code).toBe(code);
    }).pipe(Effect.provide(f.layer));
  });
});
