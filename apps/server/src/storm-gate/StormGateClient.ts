import { StormGateError } from "@d4research/contracts/stormGate";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Process from "./StormGateProcess.ts";

export class StormGateClient extends Context.Service<
  StormGateClient,
  {
    readonly request: (
      role: "human" | "agent",
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      body?: unknown,
    ) => Effect.Effect<{ namespace: string; value: unknown }, StormGateError>;
  }
>()("d4research/storm-gate/StormGateClient") {}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const process = yield* Process.StormGateProcess;
  const client = yield* HttpClient.HttpClient;
  return StormGateClient.of({
    request: Effect.fn("StormGateClient.request")(
      function* (role, method, path, body) {
        if (
          !path.startsWith("/") ||
          path.startsWith("//") ||
          path.includes("\\") ||
          path.split(/[/?#]/).some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment)) ||
          /[\r\n\0]/.test(path)
        )
          return yield* new StormGateError({ code: "invalid_request" });
        return yield* process.withConnection((connection) =>
          Effect.scoped(
            Effect.gen(function* () {
              const url = new URL(path, connection.baseUrl);
              if (url.origin !== new URL(connection.baseUrl).origin)
                return yield* new StormGateError({ code: "invalid_request" });
              let request = HttpClientRequest.make(method)(url.href).pipe(
                HttpClientRequest.setHeader(
                  "authorization",
                  `Bearer ${role === "human" ? connection.humanToken : connection.agentToken}`,
                ),
              );
              if (body !== undefined)
                request = request.pipe(HttpClientRequest.bodyJsonUnsafe(body));
              const response = yield* (
                HttpClient.withScope(client)
                  .execute(request)
                  // oxlint-disable-next-line t3code/require-error-cause -- StormGateError is a contracts wire error with no cause field; its code names the failure
                  .pipe(Effect.mapError(() => new StormGateError({ code: "unavailable" })))
              );
              if (response.status < 200 || response.status >= 300) {
                const code =
                  response.status === 404
                    ? "not_found"
                    : response.status === 409
                      ? "conflict"
                      : response.status === 403
                        ? "forbidden"
                        : response.status === 422
                          ? "invalid_request"
                          : response.status === 413
                            ? "oversized"
                            : "unavailable";
                return yield* new StormGateError({
                  code,
                  status: response.status >= 400 && response.status <= 599 ? response.status : 502,
                });
              }
              const maximum = 12_100_000;
              if (Number(response.headers["content-length"]) > maximum)
                return yield* new StormGateError({ code: "oversized" });
              let size = 0;
              const decoder = new TextDecoder();
              const text = yield* response.stream.pipe(
                Stream.mapError(() => new StormGateError({ code: "unavailable" })),
                Stream.runFoldEffect(
                  () => "",
                  (prior, chunk) => {
                    size += chunk.byteLength;
                    return size > maximum
                      ? Effect.fail(new StormGateError({ code: "oversized" }))
                      : Effect.succeed(prior + decoder.decode(chunk, { stream: true }));
                  },
                ),
              );
              const value = yield* decodeJson(text + decoder.decode()).pipe(
                // oxlint-disable-next-line t3code/require-error-cause -- StormGateError is a contracts wire error with no cause field; its code names the failure
                Effect.mapError(() => new StormGateError({ code: "malformed" })),
              );
              return { namespace: connection.namespace, value };
            }),
          ).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })),
        );
      },
      Effect.timeoutOrElse({
        duration: "60 seconds",
        orElse: () => Effect.fail(new StormGateError({ code: "timeout" })),
      }),
    ),
  });
});
export const layer = Layer.effect(StormGateClient, make);
