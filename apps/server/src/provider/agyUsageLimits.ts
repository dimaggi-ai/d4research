import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@d4research/contracts/providerUsageLimits";
import * as HostProcess from "@d4research/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@d4research/provider-core/server/usageLimits";
import {
  ANTIGRAVITY_QUOTA_ENDPOINTS,
  antigravitySummaryWindows,
  decodeAntigravityQuotaSummary,
} from "./antigravityUsageLimits.ts";

// Agy falls back to this file when no desktop keyring is reachable. Agy refreshes
// the access token whenever it runs, and the status check runs `agy models` first.
const TokenFile = Schema.Struct({
  id_token_email: Schema.optional(Schema.String),
  token: Schema.Struct({
    access_token: Schema.NonEmptyString,
    expiry: Schema.optional(Schema.String),
  }),
});
const decodeTokenFile = Schema.decodeEffect(Schema.fromJsonString(TokenFile));

export const readAgyUsageLimits = Effect.fn("readAgyUsageLimits")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const home = environment.HOME?.trim() || (yield* HostProcess.HomeDirectory);
  const tokenPath = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");

  const read = Effect.gen(function* () {
    if (!(yield* fs.exists(tokenPath))) {
      return {
        email: undefined,
        usageLimits: makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
          message: "Agy keeps its sign-in in the system keyring here. Run /usage in agy.",
        }),
      };
    }
    const file = yield* fs.readFileString(tokenPath).pipe(Effect.flatMap(decodeTokenFile));
    const email = file.id_token_email?.trim() || undefined;
    const expiresAt = Date.parse(file.token.expiry ?? "");
    if (Number.isFinite(expiresAt) && expiresAt <= (yield* Clock.currentTimeMillis)) {
      return {
        email,
        usageLimits: makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "Agy sign-in token expired. Run agy once to refresh it.",
        }),
      };
    }
    // Agy reads the daily endpoint; merge both and keep each bucket's most-used reading.
    const responses = yield* Effect.forEach(
      ANTIGRAVITY_QUOTA_ENDPOINTS,
      (endpoint) =>
        Effect.gen(function* () {
          const requestedAt = yield* Clock.currentTimeMillis;
          const response = yield* client.execute(
            HttpClientRequest.post(`${endpoint}/v1internal:retrieveUserQuotaSummary`).pipe(
              HttpClientRequest.setHeaders({
                Authorization: `Bearer ${file.token.access_token}`,
                "User-Agent": `antigravity/hub/2.24.0 (aidev_client; os_type=${platform}; arch=${architecture}; cl=963137146)`,
              }),
              HttpClientRequest.bodyJsonUnsafe({}),
            ),
          );
          const summary = yield* HttpClientResponse.filterStatusOk(response).pipe(
            Effect.flatMap((ok) => ok.json),
            Effect.flatMap(decodeAntigravityQuotaSummary),
          );
          return yield* antigravitySummaryWindows(summary, requestedAt);
        }).pipe(
          Effect.timeout("10 seconds"),
          Effect.orElseSucceed((): ServerProviderUsageWindow[] => []),
        ),
      { concurrency: "unbounded" },
    );
    const windows = new Map<string, ServerProviderUsageWindow>();
    for (const window of responses.flat()) {
      const previous = windows.get(window.id);
      if (!previous || window.usedPercent > previous.usedPercent) windows.set(window.id, window);
    }
    const usageLimits: ServerProviderUsageLimits =
      windows.size > 0
        ? makeUsageLimits({ checkedAt, windows: windows.values() })
        : makeUnavailableUsageLimits({
            checkedAt,
            reason: "probeFailed",
            message: "Agy did not return usable quota information.",
          });
    return { email, usageLimits };
  });
  return yield* read.pipe(
    Effect.timeout("20 seconds"),
    Effect.orElseSucceed(() => ({
      email: undefined,
      usageLimits: makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Could not read Agy limits. Refresh provider status to retry.",
      }),
    })),
  );
});
