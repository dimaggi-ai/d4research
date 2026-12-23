import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as CodexClient from "./client.ts";
import { makeInMemoryStdio } from "./_internal/stdio.ts";
import * as CodexError from "./errors.ts";
import * as CodexReplay from "./replay.ts";

const mockPeerPath = Effect.map(Effect.service(Path.Path), (path) =>
  path.join(import.meta.dirname, "../test/fixtures/codex-app-server-mock-peer.ts"),
);
const mockPeerArgs = (path: string) => [path];

it.layer(NodeServices.layer)("effect-codex-app-server client", (it) => {
  const makeHandle = (env?: Record<string, string>) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const peerCwd = path.join(import.meta.dirname, "..");
      const command = ChildProcess.make(process.execPath, mockPeerArgs(yield* mockPeerPath), {
        cwd: peerCwd,
        ...(env ? { env: { ...process.env, ...env } } : {}),
      });
      return yield* spawner.spawn(command);
    });

  it.effect("initializes, handles typed server requests, and reads account and skills data", () =>
    Effect.gen(function* () {
      const userInputRequests = yield* Ref.make<Array<unknown>>([]);
      const messageDeltas = yield* Ref.make<Array<unknown>>([]);
      const handle = yield* makeHandle();
      const scope = yield* Scope.make();
      const layerClient = CodexClient.layerChildProcess(handle);
      const context = yield* Layer.buildWithScope(layerClient, scope);

      const result = yield* Effect.gen(function* () {
        const client = yield* CodexClient.CodexAppServerClient;

        yield* client.handleServerRequest("item/tool/requestUserInput", (payload) =>
          Ref.update(userInputRequests, (current) => [...current, payload]).pipe(
            Effect.as({
              answers: {
                approved: {
                  answers: ["yes"],
                },
              },
            }),
          ),
        );

        yield* client.handleServerNotification("item/agentMessage/delta", (payload) =>
          Ref.update(messageDeltas, (current) => [...current, payload]),
        );

        const initialized = yield* client.request("initialize", {
          clientInfo: {
            name: "effect-codex-app-server-test",
            title: "Effect Codex App Server Test",
            version: "0.0.0",
          },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: null,
          },
        });
        assert.equal(initialized.userAgent, "mock-codex-app-server");

        yield* client.notify("initialized", undefined);

        const account = yield* client.request("account/read", {});
        assert.equal(account.requiresOpenaiAuth, false);
        assert.deepEqual(account.account, {
          type: "chatgpt",
          email: "mock@example.com",
          planType: "plus",
        });

        const path = yield* Path.Path;
        const peerCwd = path.join(import.meta.dirname, "..");
        const skills = yield* client.request("skills/list", { cwds: [peerCwd] });
        assert.equal(skills.data.length, 1);
        assert.equal(skills.data[0]?.cwd, peerCwd);

        return {
          account,
          skills,
        };
      }).pipe(Effect.provide(context), Effect.ensuring(Scope.close(scope, Exit.void)));

      assert.equal(result.skills.data[0]?.skills.length, 0);
      assert.deepEqual(yield* Ref.get(userInputRequests), [
        {
          isBlocking: true,
          itemId: "item-approval-1",
          threadId: "thread-1",
          turnId: "turn-1",
          questions: [
            {
              id: "approved",
              header: "Approve",
              question: "Continue with the mock skills request?",
              options: [
                {
                  label: "yes",
                  description: "Approve the request",
                },
              ],
            },
          ],
        },
      ]);
      assert.deepEqual(yield* Ref.get(messageDeltas), [
        {
          delta: "Mock server is ready.",
          itemId: "item-1",
          threadId: "thread-1",
          turnId: "turn-1",
        },
      ]);
    }),
  );
  it.effect("a failing notification handler does not starve later handlers for the method", () =>
    Effect.gen(function* () {
      const laterHandlerPayloads = yield* Ref.make<Array<unknown>>([]);
      const handle = yield* makeHandle();
      const scope = yield* Scope.make();
      const clientLayer = CodexClient.layerChildProcess(handle);
      const context = yield* Layer.buildWithScope(clientLayer, scope);

      yield* Effect.gen(function* () {
        const client = yield* CodexClient.CodexAppServerClient;

        yield* client.handleServerRequest("item/tool/requestUserInput", () =>
          Effect.succeed({ answers: { approved: { answers: ["yes"] } } }),
        );
        // First handler dies outright — the pathological case that silently
        // deafened production sessions when dispatch aborted the remaining
        // handlers (the event pump) for the same method.
        yield* client.handleServerNotification("item/agentMessage/delta", () =>
          Effect.die(new Error("poison handler")),
        );
        yield* client.handleServerNotification("item/agentMessage/delta", (payload) =>
          Ref.update(laterHandlerPayloads, (current) => [...current, payload]),
        );

        yield* client.request("initialize", {
          clientInfo: {
            name: "effect-codex-app-server-test",
            title: "Effect Codex App Server Test",
            version: "0.0.0",
          },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: null,
          },
        });
        yield* client.notify("initialized", undefined);

        const path = yield* Path.Path;
        const peerCwd = path.join(import.meta.dirname, "..");
        yield* client.request("skills/list", { cwds: [peerCwd] });
      }).pipe(Effect.provide(context), Effect.ensuring(Scope.close(scope, Exit.void)));

      assert.deepEqual(yield* Ref.get(laterHandlerPayloads), [
        {
          delta: "Mock server is ready.",
          itemId: "item-1",
          threadId: "thread-1",
          turnId: "turn-1",
        },
      ]);
    }),
  );
  it.effect("drains child stderr so large diagnostics cannot block protocol responses", () =>
    Effect.gen(function* () {
      const handle = yield* makeHandle({
        CODEX_APP_SERVER_TEST_STDERR_BYTES: String(512 * 1024),
      });
      const scope = yield* Scope.make();
      const layerClient = CodexClient.layerChildProcess(handle);
      const context = yield* Layer.buildWithScope(layerClient, scope);

      const initialized = yield* Effect.gen(function* () {
        const client = yield* CodexClient.CodexAppServerClient;
        return yield* client.request("initialize", {
          clientInfo: {
            name: "effect-codex-app-server-test",
            title: "Effect Codex App Server Test",
            version: "0.0.0",
          },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: null,
          },
        });
      }).pipe(
        Effect.timeout("5 seconds"),
        Effect.provide(context),
        Effect.ensuring(Scope.close(scope, Exit.void)),
      );

      assert.equal(initialized.userAgent, "mock-codex-app-server");
    }),
  );

  it.effect("warns once about a notification that fails to decode and keeps dispatching", () =>
    Effect.gen(function* () {
      const secret = "codex-notification-secret-sentinel";
      const { stdio, input } = yield* makeInMemoryStdio();
      const warnings: Array<unknown> = [];
      const client = yield* CodexClient.make(stdio).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ logLevel, fiber }) => {
              if (logLevel === "Warn")
                warnings.push(fiber.getRef(References.CurrentLogAnnotations));
            }),
          ]),
        ),
      );
      const delivered = yield* Deferred.make<unknown>();
      yield* client.handleServerNotification("item/agentMessage/delta", (payload) =>
        Deferred.succeed(delivered, payload).pipe(Effect.asVoid),
      );

      const send = (params: unknown) =>
        Queue.offer(
          input,
          new TextEncoder().encode(
            `${JSON.stringify({ method: "item/agentMessage/delta", params })}\n`,
          ),
        );
      const malformed = { itemId: "item-1", threadId: "thread-1", turnId: secret };
      yield* send(malformed);
      yield* send(malformed);
      yield* send({ delta: "ok", itemId: "item-1", threadId: "thread-1", turnId: "turn-1" });

      assert.deepEqual(yield* Deferred.await(delivered), {
        delta: "ok",
        itemId: "item-1",
        threadId: "thread-1",
        turnId: "turn-1",
      });
      assert.lengthOf(warnings, 1);
      expect(warnings[0]).toMatchObject({
        operation: "decode-notification-payload",
        method: "item/agentMessage/delta",
        issueKinds: expect.arrayContaining(["MissingKey"]),
      });
      assert.notInclude(JSON.stringify(warnings), secret);
    }),
  );

  it.effect("a dying notification handler does not retire a live app-server", () =>
    Effect.gen(function* () {
      const handle = yield* makeHandle();
      const client = yield* Layer.build(CodexClient.layerChildProcess(handle)).pipe(
        Effect.flatMap((context) =>
          Effect.service(CodexClient.CodexAppServerClient).pipe(Effect.provide(context)),
        ),
      );
      // Handler defects are isolated from the transport and from later handlers.
      const handlerFailure = CodexError.CodexAppServerRequestError.internalError("Injected");
      yield* client.handleServerNotification("error", () =>
        Effect.fail(handlerFailure).pipe(Effect.orDie),
      );
      const notifications = yield* Ref.make(0);
      yield* client.handleServerNotification("error", () =>
        Ref.update(notifications, (n) => n + 1),
      );
      const response = yield* client.raw.request("mock/notifyThenRespond", {
        notification: {
          method: "error",
          params: {
            error: {
              message: "Fatal error: application network permission was revoked",
              codexErrorInfo: "other",
              additionalDetails: null,
            },
            willRetry: false,
            threadId: "thread-1",
            turnId: "turn-1",
          },
        },
      });

      assert.deepEqual(response, { answered: true });
      assert.equal(yield* Ref.get(notifications), 1);
      assert.deepEqual(yield* client.raw.request("account/read", {}), {
        account: { type: "chatgpt", email: "mock@example.com", planType: "plus" },
        requiresOpenaiAuth: false,
      });
    }),
  );
});

it.effect.each(["user", "agent", undefined] as const)(
  "checks a recorded user trigger against an outgoing trigger of %s",
  (turnTrigger) => {
    const params = { threadId: "thread", input: [] };
    return Effect.gen(function* () {
      const client = yield* CodexClient.CodexAppServerClient;
      const request = client.request("turn/start", {
        ...params,
        ...(turnTrigger === undefined ? {} : { turnTrigger }),
      });
      if (turnTrigger === "user") {
        assert.equal((yield* request).turn.id, "turn");
        return;
      }
      const error = yield* Effect.flip(request);
      assert.instanceOf(error, CodexError.CodexAppServerTransportError);
      assert.instanceOf(error.cause, CodexReplay.CodexAppServerReplayFrameMismatchError);
    }).pipe(
      Effect.provide(
        CodexReplay.layerReplay({
          provider: "codex",
          protocol: "codex.app-server",
          version: "test",
          scenario: "recorded-turn-trigger",
          entries: [
            {
              type: "expect_outbound",
              frame: { id: 1, method: "turn/start", params: { ...params, turnTrigger: "user" } },
            },
            {
              type: "emit_inbound",
              frame: { id: 1, result: { turn: { id: "turn", items: [], status: "completed" } } },
            },
          ],
        }),
      ),
    );
  },
);

it.live("reports the stderr error when the process exits before initialize", () =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(process.execPath, [
        "-e",
        'throw new Error("Missing optional dependency @openai/codex-darwin-arm64. Reinstall Codex: npm install -g @openai/codex@latest")',
      ]),
    );
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(CodexClient.layerChildProcess(handle), scope);

    const error = yield* Effect.gen(function* () {
      const client = yield* CodexClient.CodexAppServerClient;
      return yield* client.request("initialize", {
        clientInfo: {
          name: "effect-codex-app-server-test",
          title: "Effect Codex App Server Test",
          version: "0.0.0",
        },
        capabilities: {
          experimentalApi: true,
          optOutNotificationMethods: null,
        },
      });
    }).pipe(Effect.flip, Effect.provide(context), Effect.ensuring(Scope.close(scope, Exit.void)));

    assert.instanceOf(error, CodexError.CodexAppServerProcessExitedError);
    assert.equal(
      error.message,
      "Codex App Server process exited with code 1: Error: Missing optional dependency @openai/codex-darwin-arm64. Reinstall Codex: npm install -g @openai/codex@latest",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
