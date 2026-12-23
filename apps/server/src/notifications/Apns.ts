import { ApnsError, type ApnsRegistration, type ApnsStatus } from "@d4research/contracts/apns";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@d4research/contracts/auth";
import type { AuthSessionId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { AgentMonitorUpdate } from "@d4research/contracts/agentMonitor";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as AgentMonitor from "../orchestration-v2/AgentMonitorReactor.ts";
import * as D4Agent from "../d4Agent/D4Agent.ts";
import { forkParked } from "../serverActivation.ts";
import { ApnsTransportError, createApnsTransport } from "./apnsTransport.ts";

const credentialsSchema = Schema.Struct({
  privateKey: Schema.String,
  keyId: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{10}$/)),
  teamId: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{10}$/)),
});
const secretName = "apns-credentials";
const isApnsError = Schema.is(ApnsError);
interface RegistrationRow {
  readonly device_id: string;
  readonly session_id: AuthSessionId;
  readonly device_token: string;
  readonly topic: string;
  readonly environment: "sandbox" | "production";
  readonly environment_id: string;
}

export class Apns extends Context.Service<
  Apns,
  {
    readonly register: (
      input: ApnsRegistration,
      sessionId: AuthSessionId,
      scopes: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<void, ApnsError>;
    readonly unregister: (
      input: { readonly deviceId: string },
      sessionId: AuthSessionId,
      scopes: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<void, ApnsError>;
    readonly status: Effect.Effect<ApnsStatus, ApnsError>;
    readonly configure: (input: {
      readonly keyFile: string;
      readonly keyId: string;
      readonly teamId: string;
    }) => Effect.Effect<void, ApnsError>;
    readonly disable: Effect.Effect<void, ApnsError>;
    readonly test: Effect.Effect<{ readonly sent: number; readonly failed: number }, ApnsError>;
    readonly deliverAgent: (
      update: AgentMonitorUpdate,
    ) => Effect.Effect<void, ApnsError, AgentMonitor.AgentMonitorReactor>;
    readonly sweep: Effect.Effect<
      void,
      ApnsError,
      AgentMonitor.AgentMonitorReactor | D4Agent.D4Agent
    >;
    readonly start: () => Effect.Effect<
      void,
      never,
      Scope.Scope | AgentMonitor.AgentMonitorReactor | D4Agent.D4Agent
    >;
  }
>()("d4research/notifications/Apns") {}

const make = Effect.fn("Apns.make")(function* (
  options: Parameters<typeof createApnsTransport>[1] = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  let cached: { text: string; transport: ReturnType<typeof createApnsTransport> } | undefined;

  const transport = Effect.fn("Apns.transport")(function* () {
    const stored = yield* (
      secrets
        .get(secretName)
        // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
        .pipe(Effect.mapError(() => new ApnsError({ operation: "configuration" })))
    );
    if (Option.isNone(stored)) {
      cached = undefined;
      return undefined;
    }
    const text = new TextDecoder().decode(stored.value);
    if (cached?.text === text) return cached.transport;
    const credentials = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(credentialsSchema))(
      text,
      // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
    ).pipe(Effect.mapError(() => new ApnsError({ operation: "configuration" })));
    const client = yield* Effect.try({
      try: () => createApnsTransport(credentials, options),
      catch: () => new ApnsError({ operation: "configuration" }),
    });
    cached = { text, transport: client };
    return client;
  });
  const activeSession = Effect.fn("Apns.activeSession")(function* (sessionId: AuthSessionId) {
    const session = yield* (
      sessions
        .getById({ sessionId })
        // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
        .pipe(Effect.mapError(() => new ApnsError({ operation: "storage" })))
    );
    const now = yield* Clock.currentTimeMillis;
    return Option.isSome(session) &&
      session.value.revokedAt === null &&
      DateTime.toEpochMillis(session.value.expiresAt) > now &&
      session.value.scopes.includes(AuthOrchestrationReadScope)
      ? session.value
      : undefined;
  });
  const registrations = Effect.gen(function* () {
    const rows =
      yield* sql<RegistrationRow>`SELECT device_id, device_token, topic, environment, environment_id, session_id FROM apns_registrations`;
    const active: RegistrationRow[] = [];
    for (const row of rows) {
      if (row.session_id && (yield* activeSession(row.session_id))) active.push(row);
      else
        yield* sql`DELETE FROM apns_registrations WHERE device_id=${row.device_id} AND session_id IS ${row.session_id}`;
    }
    return active;
  });
  const authorize = Effect.fn("Apns.authorize")(function* (
    deviceId: string,
    sessionId: AuthSessionId,
    scopes: ReadonlyArray<AuthEnvironmentScope>,
  ) {
    const session = yield* activeSession(sessionId);
    if (!session || !scopes.includes(AuthOrchestrationReadScope))
      return yield* new ApnsError({ operation: "authorization" });
    const rows =
      yield* sql<RegistrationRow>`SELECT session_id FROM apns_registrations WHERE device_id=${deviceId}`;
    const owner = rows[0]?.session_id;
    // A stale owner from a revoked session must not lock the device out; only an
    // active foreign owner needs access-write to be reassigned.
    const ownerActive = owner && owner !== sessionId ? yield* activeSession(owner) : undefined;
    if (
      ownerActive &&
      !(session.scopes.includes(AuthAccessWriteScope) && scopes.includes(AuthAccessWriteScope))
    )
      return yield* new ApnsError({ operation: "authorization" });
  });
  const storageError = (error: unknown) =>
    isApnsError(error) ? error : new ApnsError({ operation: "storage" });
  const register = Effect.fn("Apns.register")(
    (
      input: ApnsRegistration,
      sessionId: AuthSessionId,
      scopes: ReadonlyArray<AuthEnvironmentScope>,
    ) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* authorize(input.deviceId, sessionId, scopes);
          const now = yield* Clock.currentTimeMillis;
          yield* sql`INSERT INTO apns_registrations(device_id, device_token, topic, environment, environment_id, updated_at, session_id)
      VALUES (${input.deviceId}, ${input.deviceToken.toLowerCase()}, ${input.topic}, ${input.environment}, ${input.environmentId}, ${now}, ${sessionId})
      ON CONFLICT(device_id) DO UPDATE SET device_token=excluded.device_token, topic=excluded.topic,
      environment=excluded.environment, environment_id=excluded.environment_id, updated_at=excluded.updated_at, session_id=excluded.session_id`;
        }),
      ),
    Effect.mapError(storageError),
  );
  const unregister = Effect.fn("Apns.unregister")(
    (
      input: { readonly deviceId: string },
      sessionId: AuthSessionId,
      scopes: ReadonlyArray<AuthEnvironmentScope>,
    ) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* authorize(input.deviceId, sessionId, scopes);
          yield* sql`DELETE FROM apns_registrations WHERE device_id=${input.deviceId}`;
        }),
      ),
    Effect.mapError(storageError),
  );
  const status = Effect.gen(function* () {
    const configured = (yield* transport()) !== undefined;
    const devices = yield* registrations;
    const errors = yield* sql<
      NonNullable<ApnsStatus["lastError"]>
    >`SELECT status, reason, occurred_at AS "occurredAt" FROM apns_delivery_status WHERE id=1`;
    return { configured, registeredDeviceCount: devices.length, lastError: errors[0] ?? null };
  }).pipe(Effect.mapError(storageError));
  const configure = Effect.fn("Apns.configure")(
    function* (input: {
      readonly keyFile: string;
      readonly keyId: string;
      readonly teamId: string;
    }) {
      const privateKey = yield* fs.readFileString(input.keyFile);
      const credentials = yield* Schema.decodeUnknownEffect(credentialsSchema)({
        privateKey,
        keyId: input.keyId,
        teamId: input.teamId,
      });
      yield* Effect.try({
        try: () => createApnsTransport(credentials, options),
        catch: () => new ApnsError({ operation: "configuration" }),
      });
      const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(credentialsSchema))(
        credentials,
      );
      yield* secrets.set(secretName, new TextEncoder().encode(encoded));
      cached = undefined;
    },
    // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
    Effect.mapError(() => new ApnsError({ operation: "configuration" })),
  );
  const disable = secrets
    .remove(secretName)
    // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
    .pipe(Effect.mapError(() => new ApnsError({ operation: "configuration" })));

  const send = Effect.fn("Apns.send")(function* (
    client: ReturnType<typeof createApnsTransport>,
    registration: RegistrationRow,
    payload: Readonly<Record<string, unknown>>,
  ) {
    // Recheck immediately before each send; a revocation during a sweep must stop later devices.
    if (!(yield* activeSession(registration.session_id))) return { sent: false, retryable: true };
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        client.send(
          {
            deviceToken: registration.device_token,
            topic: registration.topic,
            environment: registration.environment,
            payload,
          },
          signal,
        ),
      catch: (cause) =>
        cause instanceof ApnsTransportError ? cause : new ApnsTransportError(cause, false),
    }).pipe(
      Effect.match({
        // Other 4xx (bad credentials, topic or token) fail the same way on every resend. The
        // transport drops its cached token on ExpiredProviderToken, so that one resend can succeed.
        onSuccess: (value) => ({
          ...value,
          retryable:
            value.status === 429 || value.status >= 500 || value.reason === "ExpiredProviderToken",
        }),
        onFailure: (cause) => ({
          status: 0,
          reason:
            cause instanceof ApnsTransportError && cause.retryable
              ? "ConnectionFailure"
              : "DeliveryUnknown",
          retryable: cause instanceof ApnsTransportError && cause.retryable,
        }),
      }),
    );
    if (result.status !== 200) {
      const reason = result.reason ?? "UnknownReason";
      const now = yield* Clock.currentTimeMillis;
      yield* Effect.logWarning("APNs notification rejected", { status: result.status, reason });
      yield* sql`INSERT INTO apns_delivery_status(id, status, reason, occurred_at) VALUES (1, ${result.status}, ${reason}, ${now})
        ON CONFLICT(id) DO UPDATE SET status=excluded.status, reason=excluded.reason, occurred_at=excluded.occurred_at`.pipe(
        Effect.mapError(storageError),
      );
    }
    if (
      result.status === 410 ||
      result.reason === "BadDeviceToken" ||
      result.reason === "Unregistered"
    ) {
      // A response to an old token must not remove a concurrently refreshed registration.
      yield* sql`DELETE FROM apns_registrations WHERE device_id=${registration.device_id} AND device_token=${registration.device_token}
        AND topic=${registration.topic} AND environment=${registration.environment} AND session_id=${registration.session_id}`.pipe(
        // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
        Effect.mapError(() => new ApnsError({ operation: "storage" })),
      );
    }
    return { sent: result.status === 200, retryable: result.retryable };
  });
  const payload = (
    registration: RegistrationRow,
    kind: "agent" | "system",
    threadId: ThreadId | null,
  ) => ({
    aps: {
      alert:
        kind === "agent"
          ? { title: "Thread needs attention", body: "Open the thread to review its status." }
          : { title: "System needs attention", body: "Open Nia to review host health." },
      sound: "default",
    },
    body: {
      deepLink:
        threadId === null
          ? "/settings/thread-preferences"
          : `/threads/${encodeURIComponent(registration.environment_id)}/${encodeURIComponent(threadId)}`,
    },
  });
  const deliverAgent = Effect.fn("Apns.deliverAgent")(function* (update: AgentMonitorUpdate) {
    if (!update.report?.notificationEligible) return;
    const client = yield* transport();
    if (!client) return;
    const monitor = yield* AgentMonitor.AgentMonitorReactor;
    const reportKey = update.report.reportKey;
    const devices = yield* registrations.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
      Effect.mapError(() => new ApnsError({ operation: "storage" })),
    );
    yield* Effect.forEach(
      devices,
      (device) =>
        Effect.gen(function* () {
          const existing =
            yield* sql`SELECT 1 FROM agent_monitor_device_claims WHERE thread_id=${update.threadId} AND report_key=${reportKey} AND client_id=${device.device_id}`;
          if (existing.length > 0) return;
          const claim = yield* (
            monitor
              .claimAttention({ threadId: update.threadId, reportKey, clientId: device.device_id })
              // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
              .pipe(Effect.mapError(() => new ApnsError({ operation: "storage" })))
          );
          // Claim before contacting APNs: an ambiguous network failure cannot safely be retried.
          if (claim.claimed) {
            const result = yield* send(client, device, payload(device, "agent", update.threadId));
            if (result.retryable)
              yield* monitor.releaseAttention({
                threadId: update.threadId,
                reportKey,
                clientId: device.device_id,
              });
          }
        }).pipe(Effect.catch(() => Effect.logWarning("APNs notification delivery failed"))),
      { concurrency: 4, discard: true },
    );
  });
  const sweep = Effect.gen(function* () {
    const client = yield* transport();
    if (!client) return;
    const monitor = yield* AgentMonitor.AgentMonitorReactor;
    for (const update of yield* monitor.snapshot.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
      Effect.mapError(() => new ApnsError({ operation: "storage" })),
    ))
      yield* deliverAgent(update);
    const d4 = yield* D4Agent.D4Agent;
    const state = yield* (
      d4
        .getSystemHealth()
        // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
        .pipe(Effect.mapError(() => new ApnsError({ operation: "storage" })))
    );
    const devices = yield* registrations.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
      Effect.mapError(() => new ApnsError({ operation: "storage" })),
    );
    for (const check of state.systemHealth) {
      if (check.status !== "attention" || !check.notificationEligible) continue;
      yield* Effect.forEach(
        devices,
        (device) =>
          Effect.gen(function* () {
            const claim = yield* (
              d4
                .claimSystemAttention({ reportKey: check.reportKey, clientId: device.device_id })
                // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
                .pipe(Effect.mapError(() => new ApnsError({ operation: "storage" })))
            );
            if (claim.claimed) {
              const result = yield* send(client, device, payload(device, "system", state.threadId));
              if (result.retryable)
                yield* d4.releaseSystemAttention({
                  reportKey: check.reportKey,
                  clientId: device.device_id,
                });
            }
          }).pipe(Effect.catch(() => Effect.logWarning("APNs notification delivery failed"))),
        { concurrency: 4, discard: true },
      );
    }
  });
  const test = Effect.gen(function* () {
    const client = yield* transport();
    if (!client) return yield* new ApnsError({ operation: "configuration" });
    const devices = yield* registrations.pipe(
      // oxlint-disable-next-line t3code/require-error-cause -- ApnsError is a contracts wire error with no cause field; its operation names the failure
      Effect.mapError(() => new ApnsError({ operation: "storage" })),
    );
    const results = yield* Effect.forEach(
      devices,
      (device) =>
        send(client, device, {
          aps: {
            alert: { title: "d4research", body: "Push notifications are working." },
            sound: "default",
          },
          body: { deepLink: "/settings/thread-preferences" },
        }).pipe(
          Effect.map((result) => result.sent),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 4 },
    );
    return {
      sent: results.filter(Boolean).length,
      failed: results.filter((value) => !value).length,
    };
  });
  const start = () =>
    forkParked(
      sweep.pipe(
        Effect.catch(() => Effect.logWarning("APNs notification sweep failed")),
        Effect.repeat(Schedule.spaced("15 seconds")),
      ),
    );
  return Apns.of({
    register,
    unregister,
    status,
    configure,
    disable,
    test,
    deliverAgent,
    sweep,
    start,
  });
});

export const layer = (options?: Parameters<typeof createApnsTransport>[1]) =>
  Layer.effect(Apns, make(options)).pipe(Layer.provide(AuthSessions.layer));
