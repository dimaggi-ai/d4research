import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ExternalLauncherBrowserSpawnError } from "@d4research/contracts/editor";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestConsole from "effect/testing/TestConsole";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as Sqlite from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as ServerLogger from "./serverLogger.ts";
import * as ServerSettings from "./serverSettings.ts";
import {
  announceStartupPairingUrl,
  logBrowserAutoOpenUnavailable,
  maybeOpenBrowser,
  openStartupBrowser,
} from "./serverRuntimeStartup.ts";
import * as NodeUtil from "node:util";
import * as Console from "effect/Console";

interface ExportedRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const layerCollector = (requests: Array<ExportedRequest>) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push({
          url: request.url,
          headers: request.headers,
          body:
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
        });
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
      }),
    ),
  );

const layerConfig = (overrides: Partial<ServerConfig.ServerConfig["Service"]>) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) =>
      ServerConfig.make({
        ...config,
        logLevel: "Info",
        traceTimingEnabled: false,
        traceMaxBytes: 1024,
        traceMaxFiles: 1,
        ...overrides,
      }),
    ),
  ).pipe(
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-server-logger-test-" }).pipe(
        Layer.provide(NodeServices.layer),
        Layer.orDie,
      ),
    ),
  );

/**
 * Runs `program` (one log line by default) inside a span so the tracer logger
 * has somewhere to attach an event, then reports both what the collector
 * received and what landed on the span.
 */
const logInSpanThrough = (
  overrides: Partial<ServerConfig.ServerConfig["Service"]>,
  program: Effect.Effect<void> = Effect.log("server logger under test"),
) =>
  Effect.gen(function* () {
    const requests: Array<ExportedRequest> = [];
    const spans: Array<Tracer.NativeSpan> = [];
    const layerTracer = Layer.succeed(
      Tracer.Tracer,
      Tracer.make({
        span: (spanOptions) => {
          const span = new Tracer.NativeSpan(spanOptions);
          spans.push(span);
          return span;
        },
      }),
    );
    yield* program.pipe(
      Effect.withSpan("server-logger-test"),
      Effect.provide(
        Layer.mergeAll(
          ServerLogger.layer.pipe(
            Layer.provide(layerConfig(overrides)),
            Layer.provide(layerCollector(requests)),
          ),
          layerTracer,
        ),
      ),
    );
    return { requests, spans };
  });

const printThroughConsole = (
  fields: object,
  program = Effect.logWarning("pull request watch check failed", fields),
) =>
  Effect.gen(function* () {
    const printed: Array<string> = [];
    const testConsole = {
      ...globalThis.console,
      log: (...args: ReadonlyArray<unknown>) => {
        printed.push(NodeUtil.format(...args));
      },
    } satisfies Console.Console;
    yield* program.pipe(
      Effect.provide(
        ServerLogger.layer.pipe(Layer.provide(layerConfig({})), Layer.provide(layerCollector([]))),
      ),
      Effect.provideService(Console.Console, testConsole),
    );
    return printed.join("\n");
  });

const layerExternalLauncher = (
  launchBrowser: ExternalLauncher.ExternalLauncher["Service"]["launchBrowser"],
) =>
  Layer.succeed(
    ExternalLauncher.ExternalLauncher,
    ExternalLauncher.ExternalLauncher.of({
      resolveAvailableEditors: () => Effect.succeed([]),
      resolveFileManagerRevealKind: () => Effect.undefined,
      resolveSettledAvailableEditors: () => Effect.succeed([]),
      resolveSettledFileManagerRevealKind: () => Effect.undefined,
      launchBrowser,
      launchEditor: () => Effect.void,
    }),
  );

const printedLines = Effect.map(TestConsole.logLines, (lines) =>
  lines.map((line) => (Array.isArray(line) ? line.join(" ") : String(line))),
);

describe("ServerLoggerLive", () => {
  it.effect("prints request failures without their connection tickets", () =>
    Effect.gen(function* () {
      const body = yield* printThroughConsole(
        {},
        Effect.logError(
          Cause.die(
            new Error("RequestParseError (GET /ws?wsTicket=ticket-secret&dpop=proof-secret)"),
          ),
        ),
      );
      assert.include(body, "wsTicket=<redacted>&dpop=<redacted>");
      assert.notInclude(body, "ticket-secret");
      assert.notInclude(body, "proof-secret");
    }),
  );

  it.effect("prints a cause passed as a log field instead of collapsing it", () =>
    Effect.gen(function* () {
      const output = yield* printThroughConsole({
        threadId: "thread-1",
        cause: Cause.fail(new Error("gh: HTTP 502 from api.github.com")),
      });

      assert.include(output, "threadId: 'thread-1'");
      assert.include(output, "gh: HTTP 502 from api.github.com");
      assert.notInclude(output, "[Object]");
    }),
  );

  it.effect("attaches log messages to the active span when no logs endpoint is configured", () =>
    Effect.gen(function* () {
      const { requests, spans } = yield* logInSpanThrough({});

      assert.lengthOf(requests, 0);
      assert.lengthOf(spans, 1);
      assert.deepEqual(
        spans[0]?.events.map(([name]) => name),
        ["server logger under test"],
      );
    }),
  );

  describe("startup pairing URL", () => {
    const pairingToken = "PAIRTOKEN7Q4K9";
    const pairingUrl = `http://localhost:3773/pair#token=${pairingToken}`;
    const announce = announceStartupPairingUrl(pairingUrl).pipe(
      Effect.andThen(logBrowserAutoOpenUnavailable),
    );

    it.effect("prints the full URL and sends no log export request", () =>
      Effect.gen(function* () {
        const { requests, spans } = yield* logInSpanThrough({}, announce);

        assert.lengthOf(requests, 0);
        assert.isTrue(
          spans.some((span) =>
            span.events.some(([name]) => name.includes("Authentication required")),
          ),
        );
        const printed = (yield* TestConsole.logLines).map((line) =>
          Array.isArray(line) ? line.join(" ") : String(line),
        );
        assert.isTrue(printed.some((line) => line.includes(`pairingUrl: ${pairingUrl}`)));
      }).pipe(Effect.provide(TestConsole.layer)),
    );

    it.effect("keeps the token off the span events the trace file records", () =>
      Effect.gen(function* () {
        const { spans } = yield* logInSpanThrough({}, announce);

        const events = JSON.stringify(
          spans.flatMap((span) => span.events.map(([name, , attributes]) => [name, attributes])),
        );
        assert.include(events, "Authentication required");
        assert.notInclude(events, pairingToken);
      }).pipe(Effect.provide(TestConsole.layer)),
    );

    it.effect("prints the pairing URL and opens the browser on the server's own URL", () =>
      Effect.gen(function* () {
        const launched: Array<string> = [];
        let issuedPairingUrl: string | undefined;
        const layerAuth = Layer.effect(
          EnvironmentAuth.EnvironmentAuth,
          Effect.map(EnvironmentAuth.EnvironmentAuth, (real) =>
            EnvironmentAuth.EnvironmentAuth.of({
              ...real,
              issueStartupPairingUrl: (baseUrl) =>
                real.issueStartupPairingUrl(baseUrl).pipe(
                  Effect.tap((url) =>
                    Effect.sync(() => {
                      issuedPairingUrl = url;
                    }),
                  ),
                ),
            }),
          ),
        ).pipe(
          Layer.provide(EnvironmentAuth.layer),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(Sqlite.layerMemory),
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerEnvironment.layerIdentity),
          Layer.provideMerge(layerConfig({ host: "localhost", port: 3773 })),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        yield* openStartupBrowser.pipe(
          Effect.provide(
            Layer.mergeAll(
              layerAuth,
              layerExternalLauncher((target) => Effect.sync(() => void launched.push(target))),
            ),
          ),
        );

        // Another OS account can read a launcher's command line, so the token stays off it.
        assert.deepStrictEqual(launched, ["http://localhost:3773"]);
        assert.isDefined(issuedPairingUrl);
        assert.isTrue(issuedPairingUrl.startsWith("http://localhost:3773/pair#token="));
        const printed = yield* printedLines;
        assert.isTrue(printed.some((line) => line.trim() === `pairingUrl: ${issuedPairingUrl}`));
      }).pipe(Effect.provide(TestConsole.layer)),
    );

    it.effect("keeps the token out of traces when the browser fails to open", () =>
      Effect.gen(function* () {
        const failingLaunch = maybeOpenBrowser(pairingUrl).pipe(
          Effect.provide(
            Layer.mergeAll(
              layerConfig({ noBrowser: false }),
              Layer.mock(ExternalLauncher.ExternalLauncher)({
                launchBrowser: (target) =>
                  Effect.fail(
                    new ExternalLauncherBrowserSpawnError({
                      target,
                      command: "xdg-open",
                      args: [target],
                      cause: new Error("spawn xdg-open ENOENT"),
                    }),
                  ).pipe(Effect.withSpan("externalLauncher.launchBrowser")),
              }),
            ),
          ),
        );
        const { spans } = yield* logInSpanThrough({}, failingLaunch);

        const recorded = JSON.stringify(
          spans.map((span) => ({
            name: span.name,
            events: span.events.map(([name, , attributes]) => [name, attributes]),
            exit:
              span.status._tag === "Ended" && Exit.isFailure(span.status.exit)
                ? Cause.pretty(span.status.exit.cause)
                : null,
          })),
        );
        assert.include(recorded, "browser auto-open unavailable");
        assert.notInclude(recorded, pairingToken);
      }),
    );
  });
});
