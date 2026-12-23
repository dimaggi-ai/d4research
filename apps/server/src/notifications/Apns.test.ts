// oxlint-disable effecttsgo/node-builtin-import -- Tests generate signing keys and serve APNs responses over local HTTP/2 sockets.
import * as NodeCrypto from "node:crypto";
// eslint-disable-next-line t3code/namespace-node-imports -- Node's EventEmitter export assignment hides once on namespace imports in the server typecheck.
import { once } from "node:events";
import * as NodeHttp2 from "node:http2";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AgentMonitorUpdate } from "@d4research/contracts/agentMonitor";
import { AuthSessionId } from "@d4research/contracts/baseSchemas";
import type { ApnsRegistration } from "@d4research/contracts/apns";
import * as DateTime from "effect/DateTime";
import * as TestClock from "effect/testing/TestClock";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as AgentMonitor from "../orchestration-v2/AgentMonitorReactor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Apns from "./Apns.ts";

const registration: ApnsRegistration = {
  deviceId: "device-one",
  deviceToken: "AB".repeat(32),
  topic: "ai.dimaggi.d4research.dev",
  environment: "sandbox",
  environmentId: "environment-one",
};
const sessionId = AuthSessionId.make("apns-owner");
const eligibleUpdate = Schema.decodeUnknownSync(AgentMonitorUpdate)({
  threadId: "thread-one",
  revision: 1,
  report: {
    schemaVersion: 1,
    runId: null,
    attemptId: null,
    classification: "needs_user",
    reason: "pending_request",
    attentionRequired: true,
    notificationEligible: true,
    reportKey: "report-one",
    observedAt: "2026-01-01T00:00:00Z",
    runStatus: null,
    pendingRequestId: null,
  },
});
const keyId = "ABCDEFGHIJ";
const teamId = "CR2PTQ345T";

const secretsLayer = Layer.sync(ServerSecretStore.ServerSecretStore, () => {
  const stored = new Map<string, Uint8Array>();
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.sync(() => Option.fromUndefinedOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    create: (name, value) => Effect.sync(() => void stored.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const value = stored.get(name) ?? new Uint8Array(bytes);
        stored.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
});

const withApns = <A, E, R>(
  run: (keyFile: string) => Effect.Effect<A, E, R>,
  options?: Parameters<typeof Apns.layer>[0],
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const keyFile = `${directory}/AuthKey.p8`;
      const pair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      yield* fs.writeFileString(
        keyFile,
        pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      );
      return yield* Effect.gen(function* () {
        const sessions = yield* AuthSessions.AuthSessionRepository;
        const now = yield* DateTime.now;
        yield* sessions.create({
          sessionId,
          subject: "phone",
          scopes: ["orchestration:read"],
          method: "bearer-access-token",
          client: {
            label: null,
            ipAddress: null,
            userAgent: null,
            deviceType: "mobile",
            os: null,
            browser: null,
          },
          issuedAt: now,
          expiresAt: DateTime.add(now, { hours: 1 }),
        });
        return yield* run(keyFile);
      }).pipe(Effect.provide(Layer.mergeAll(Apns.layer(options), AuthSessions.layer)));
    }),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.fresh(SqlitePersistence.layerMemory),
        Layer.fresh(secretsLayer),
      ),
    ),
  );

const localApns = (
  respond: (stream: NodeHttp2.ServerHttp2Stream, headers: NodeHttp2.IncomingHttpHeaders) => void,
) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const server = NodeHttp2.createServer();
      const sessions = new Set<NodeHttp2.ServerHttp2Session>();
      server.on("session", (session) => {
        sessions.add(session);
        session.on("close", () => sessions.delete(session));
        session.on("error", () => {});
      });
      server.on("stream", respond);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a local TCP address.");
      return { server, sessions, endpoint: `http://127.0.0.1:${address.port}` };
    }),
    ({ server, sessions }) =>
      Effect.promise(async () => {
        for (const session of sessions) session.destroy();
        const closed = once(server, "close");
        server.close();
        await closed;
      }),
  );

it.effect(
  "persists registration upserts, normalizes refreshed tokens, and unregisters idempotently",
  () =>
    withApns(() =>
      Effect.gen(function* () {
        const apns = yield* Apns.Apns;
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(yield* apns.status, {
          configured: false,
          registeredDeviceCount: 0,
          lastError: null,
        });
        yield* apns.register(registration, sessionId, ["orchestration:read"]);
        yield* apns.register(
          {
            ...registration,
            deviceToken: "CD".repeat(32),
            environment: "production",
            topic: "ai.dimaggi.d4research",
            environmentId: "environment-two",
          },
          sessionId,
          ["orchestration:read"],
        );
        assert.deepEqual(
          yield* sql`SELECT device_id, device_token, topic, environment, environment_id FROM apns_registrations`,
          [
            {
              device_id: registration.deviceId,
              device_token: "cd".repeat(32),
              topic: "ai.dimaggi.d4research",
              environment: "production",
              environment_id: "environment-two",
            },
          ],
        );
        assert.deepEqual(yield* apns.status, {
          configured: false,
          registeredDeviceCount: 1,
          lastError: null,
        });
        yield* apns.unregister({ deviceId: registration.deviceId }, sessionId, [
          "orchestration:read",
        ]);
        yield* apns.unregister({ deviceId: registration.deviceId }, sessionId, [
          "orchestration:read",
        ]);
        assert.deepEqual(yield* apns.status, {
          configured: false,
          registeredDeviceCount: 0,
          lastError: null,
        });
      }),
    ),
);

it.effect("configures a valid P-256 key and disabling preserves registered devices", () =>
  withApns((keyFile) =>
    Effect.gen(function* () {
      const apns = yield* Apns.Apns;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* apns.register(registration, sessionId, ["orchestration:read"]);
      yield* apns.configure({ keyFile, keyId, teamId });
      assert.deepEqual(yield* apns.status, {
        configured: true,
        registeredDeviceCount: 1,
        lastError: null,
      });
      const saved = yield* secrets.get("apns-credentials");
      assert.isTrue(Option.isSome(saved));
      yield* apns.disable;
      assert.deepEqual(yield* apns.status, {
        configured: false,
        registeredDeviceCount: 1,
        lastError: null,
      });
      assert.isTrue(Option.isNone(yield* secrets.get("apns-credentials")));
    }),
  ),
);

it.effect(
  "rejects malformed credentials and non-P-256 keys without replacing valid credentials",
  () =>
    withApns((keyFile) =>
      Effect.gen(function* () {
        const apns = yield* Apns.Apns;
        const fs = yield* FileSystem.FileSystem;
        yield* apns.configure({ keyFile, keyId, teamId });
        assert.equal(
          (yield* apns.configure({ keyFile, keyId: "invalid", teamId }).pipe(Effect.flip))
            .operation,
          "configuration",
        );
        const pair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "secp384r1" });
        yield* fs.writeFileString(
          keyFile,
          pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        );
        assert.equal(
          (yield* apns.configure({ keyFile, keyId, teamId }).pipe(Effect.flip)).operation,
          "configuration",
        );
        yield* fs.writeFileString(keyFile, "invalid private key");
        assert.equal(
          (yield* apns.configure({ keyFile, keyId, teamId }).pipe(Effect.flip)).operation,
          "configuration",
        );
        assert.deepEqual(yield* apns.status, {
          configured: true,
          registeredDeviceCount: 0,
          lastError: null,
        });
      }),
    ),
);

it.effect("reports a missing key without claiming or sending a test push", () =>
  withApns(() =>
    Effect.gen(function* () {
      const apns = yield* Apns.Apns;
      const sql = yield* SqlClient.SqlClient;
      yield* apns.register(registration, sessionId, ["orchestration:read"]);
      assert.equal((yield* apns.test.pipe(Effect.flip)).operation, "configuration");
      assert.lengthOf(yield* sql`SELECT * FROM agent_monitor_device_claims`, 0);
    }),
  ),
);

it.live(
  "counts APNs outcomes and deletes invalid registrations while retaining transient failures",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const responses = new Map([
          ["ab".repeat(32), { status: 200 }],
          ["cd".repeat(32), { status: 410, reason: "Unregistered" }],
          ["ef".repeat(32), { status: 400, reason: "BadDeviceToken" }],
          ["12".repeat(32), { status: 503, reason: "ServiceUnavailable" }],
          ["56".repeat(32), { status: 403, reason: "InvalidProviderToken" }],
        ]);
        const received: string[] = [];
        const delayed = Promise.withResolvers<NodeHttp2.ServerHttp2Stream>();
        let delayOldToken = false;
        const server = yield* localApns((stream, headers) => {
          const token = String(headers[":path"]).split("/").at(-1)!;
          received.push(token);
          if (delayOldToken && token === "ab".repeat(32)) {
            delayed.resolve(stream);
            return;
          }
          const response = responses.get(token)!;
          stream.respond({ ":status": response.status });
          stream.end(JSON.stringify(response));
        });
        yield* withApns(
          (keyFile) =>
            Effect.gen(function* () {
              const apns = yield* Apns.Apns;
              const sql = yield* SqlClient.SqlClient;
              yield* apns.configure({ keyFile, keyId, teamId });
              for (const [deviceToken] of responses)
                yield* apns.register(
                  { ...registration, deviceId: deviceToken, deviceToken },
                  sessionId,
                  ["orchestration:read"],
                );
              assert.deepEqual(yield* apns.test, { sent: 1, failed: 4 });
              assert.equal(received.length, 5);
              const remaining = yield* sql<{
                device_token: string;
              }>`SELECT device_token FROM apns_registrations ORDER BY device_token`;
              assert.deepEqual(
                remaining.map((row) => row.device_token),
                ["12".repeat(32), "56".repeat(32), "ab".repeat(32)],
              );
              // Only a transient rejection frees its claim for the next sweep to send again.
              const released: string[] = [];
              yield* apns.deliverAgent(eligibleUpdate).pipe(
                Effect.provideService(
                  AgentMonitor.AgentMonitorReactor,
                  AgentMonitor.AgentMonitorReactor.of({
                    sweep: Effect.void,
                    snapshot: Effect.succeed([]),
                    changes: Stream.empty,
                    start: () => Effect.void,
                    claimAttention: () => Effect.succeed({ claimed: true }),
                    releaseAttention: ({ clientId }) =>
                      Effect.sync(() => void released.push(clientId)),
                  }),
                ),
              );
              assert.deepEqual(released, ["12".repeat(32)]);
              delayOldToken = true;
              const sending = yield* apns.test.pipe(Effect.forkChild);
              const staleRequest = yield* Effect.promise(() => delayed.promise);
              yield* apns.register(
                {
                  ...registration,
                  deviceId: "ab".repeat(32),
                  deviceToken: "34".repeat(32),
                },
                sessionId,
                ["orchestration:read"],
              );
              staleRequest.respond({ ":status": 410 });
              staleRequest.end(JSON.stringify({ reason: "Unregistered" }));
              assert.deepEqual(yield* Fiber.join(sending), { sent: 0, failed: 3 });
              const refreshed = yield* sql<{
                device_token: string;
              }>`SELECT device_token FROM apns_registrations WHERE device_id=${"ab".repeat(32)}`;
              assert.equal(refreshed[0]?.device_token, "34".repeat(32));
              const sessions = yield* AuthSessions.AuthSessionRepository;
              yield* sessions.revoke({ sessionId, revokedAt: yield* DateTime.now });
              const beforeRevocation = received.length;
              assert.deepEqual(yield* apns.test, { sent: 0, failed: 0 });
              assert.equal(received.length, beforeRevocation);
              assert.equal((yield* apns.status).registeredDeviceCount, 0);
            }),
          { endpoint: server.endpoint },
        );
      }),
    ),
);

it.effect("restricts registration ownership and removes revoked and expired sessions", () =>
  withApns(() =>
    Effect.gen(function* () {
      const apns = yield* Apns.Apns;
      const sessions = yield* AuthSessions.AuthSessionRepository;
      const now = yield* DateTime.now;
      const other = AuthSessionId.make("other-phone");
      const admin = AuthSessionId.make("admin-phone");
      for (const id of [other, admin])
        yield* sessions.create({
          sessionId: id,
          subject: id,
          scopes: id === admin ? ["orchestration:read", "access:write"] : ["orchestration:read"],
          method: "bearer-access-token",
          client: {
            label: null,
            ipAddress: null,
            userAgent: null,
            deviceType: "mobile",
            os: null,
            browser: null,
          },
          issuedAt: now,
          expiresAt: DateTime.add(now, { hours: 1 }),
        });
      yield* apns.register(registration, sessionId, ["orchestration:read"]);
      assert.equal(
        (yield* apns
          .unregister({ deviceId: registration.deviceId }, other, ["orchestration:read"])
          .pipe(Effect.flip)).operation,
        "authorization",
      );
      assert.equal(
        (yield* apns
          .register({ ...registration, deviceToken: "ff".repeat(32) }, other, [
            "orchestration:read",
          ])
          .pipe(Effect.flip)).operation,
        "authorization",
      );
      assert.equal(
        (yield* apns
          .unregister({ deviceId: registration.deviceId }, admin, ["orchestration:read"])
          .pipe(Effect.flip)).operation,
        "authorization",
      );
      yield* apns.unregister({ deviceId: registration.deviceId }, admin, [
        "orchestration:read",
        "access:write",
      ]);
      assert.equal((yield* apns.status).registeredDeviceCount, 0);
      yield* apns.register(registration, sessionId, ["orchestration:read"]);
      yield* sessions.revoke({ sessionId, revokedAt: now });
      // The revoked owner's not-yet-pruned row must not lock out an active reclaiming session.
      yield* apns.register(registration, other, ["orchestration:read"]);
      assert.equal((yield* apns.status).registeredDeviceCount, 1);
      yield* TestClock.adjust("2 hours");
      assert.equal((yield* apns.status).registeredDeviceCount, 0);
      assert.equal(
        (yield* apns.register(registration, other, ["orchestration:read"]).pipe(Effect.flip))
          .operation,
        "authorization",
      );
    }),
  ),
);
