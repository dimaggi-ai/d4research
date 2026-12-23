// oxlint-disable effecttsgo/node-builtin-import -- This native child adapter owns lstat checks, captured-child signals, and abortable health probes.
// oxlint-disable effecttsgo/global-timers -- Shutdown waits must use wall time even under an Effect test clock.
// oxlint-disable effecttsgo/global-date -- carried over from the fork's Effect language-service suppression
// oxlint-disable effecttsgo/global-json-in-effect -- Spawned process env must be a JSON string. -- Native HTTP startup deadlines use the same wall clock as AbortSignal.timeout.
// oxlint-disable effecttsgo/global-fetch -- This adapter uses abortable native fetch with redirects disabled and capped body reads.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { StormGateError, type StormGateStatus } from "@d4research/contracts/stormGate";
import type { StormGateSettings } from "@d4research/contracts/settings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";

const isStormGateError = Schema.is(StormGateError);

export interface StormGateConnection {
  readonly baseUrl: string;
  readonly humanToken: string;
  readonly agentToken: string;
  readonly namespace: string;
  readonly home: string;
}

export class StormGateProcess extends Context.Service<
  StormGateProcess,
  {
    readonly connection: Effect.Effect<StormGateConnection, StormGateError>;
    readonly withConnection: <A, E, R>(
      use: (connection: StormGateConnection) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | StormGateError, R>;
    readonly status: Effect.Effect<StormGateStatus, StormGateError>;
    readonly stop: Effect.Effect<void, StormGateError>;
  }
>()("d4research/storm-gate/StormGateProcess") {}

// Node is confined to this boundary so cancellation and shutdown operate on the
// captured child object, and neither inherited output nor credentials reach logs.
interface Running {
  readonly child: NodeChildProcess.ChildProcess;
  readonly exited: Promise<void>;
  readonly command: string;
  readonly connection: StormGateConnection;
  failed: boolean;
  ready: boolean;
}

async function secureHome(home: string): Promise<void> {
  const absolute = NodePath.resolve(home);
  let component = NodePath.parse(absolute).root;
  for (const segment of absolute.slice(component.length).split(/[\\/]/).filter(Boolean)) {
    component = NodePath.join(component, segment);
    if (component === absolute)
      await NodeFSP.mkdir(component, { mode: 0o700 }).catch((error: unknown) => {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      });
    const info = await NodeFSP.lstat(component);
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new StormGateError({ code: "invalid_configuration" });
    if (component === absolute && process.getuid && info.uid !== process.getuid()) {
      throw new StormGateError({ code: "invalid_configuration" });
    }
  }
  await NodeFSP.chmod(absolute, 0o700);
}

async function freePort(signal: AbortSignal): Promise<number> {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const server = NodeNet.createServer();
    const abort = () => {
      server.close();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => {
        signal.removeEventListener("abort", abort);
        if (error || !address || typeof address === "string") reject(error);
        else accept(address.port);
      });
    });
  });
}

async function stopChild(running: Running): Promise<void> {
  if (running.child.exitCode !== null || running.child.signalCode !== null || running.failed)
    return;
  running.child.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (milliseconds: number) =>
    new Promise<boolean>((accept) => {
      timer = setTimeout(() => accept(false), milliseconds);
      void running.exited.then(() => accept(true));
    });
  try {
    // d4-run drains its engine and Docker resources sequentially; its cleanup
    // can take 32 seconds. Killing the launcher sooner can orphan those resources.
    if (await wait(40_000)) return;
    clearTimeout(timer);
    running.child.kill("SIGKILL");
    if (!(await wait(2_000))) throw new StormGateError({ code: "unavailable" });
  } finally {
    clearTimeout(timer);
  }
}

function remoteUrl(value: string): string {
  const url = new URL(value);
  const authority = /^https?:\/\/([^/?#]+)\/?$/.exec(value)?.[1];
  if (
    !authority ||
    authority.includes("@") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i.test(authority)
      ))
  )
    throw new StormGateError({ code: "invalid_configuration" });
  return url.origin;
}

const Credentials = Schema.Struct({
  namespace: Schema.String,
  humanToken: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4096),
    Schema.isPattern(/^[\x21-\x7e]+$/),
  ),
  agentToken: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4096),
    Schema.isPattern(/^[\x21-\x7e]+$/),
  ),
});
const decodeCredentials = Schema.decodeUnknownSync(Schema.fromJsonString(Credentials));

async function readCredentials(path: string, namespace: string) {
  if (!NodePath.isAbsolute(path) || path.includes("\0"))
    throw new StormGateError({ code: "invalid_configuration" });
  const absolute = NodePath.resolve(path);
  let component = NodePath.parse(absolute).root;
  let expectedFile: NodeFS.Stats | undefined;
  for (const segment of absolute.slice(component.length).split(/[\\/]/).filter(Boolean)) {
    component = NodePath.join(component, segment);
    const info = await NodeFSP.lstat(component);
    if (info.isSymbolicLink() || (component !== absolute && !info.isDirectory()))
      throw new StormGateError({ code: "invalid_configuration" });
    if (component === absolute) expectedFile = info;
  }
  // O_NOFOLLOW closes the final-component swap race; fstat checks the actual
  // opened file, and O_NONBLOCK prevents a swapped FIFO from hanging startup.
  const file = await NodeFSP.open(
    absolute,
    NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0) | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      !expectedFile ||
      info.ino !== expectedFile.ino ||
      info.dev !== expectedFile.dev ||
      (info.mode & 0o7777) !== 0o600 ||
      (process.getuid && info.uid !== process.getuid()) ||
      info.size > 16_384
    )
      throw new StormGateError({ code: "invalid_configuration" });
    const bytes = Buffer.alloc(16_385);
    let length = 0;
    while (length < bytes.length) {
      const read = await file.read(bytes, length, bytes.length - length, null);
      if (read.bytesRead === 0) break;
      length += read.bytesRead;
    }
    if (length > 16_384) throw new StormGateError({ code: "invalid_configuration" });
    const credentials = decodeCredentials(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
    );
    if (credentials.namespace !== namespace || credentials.humanToken === credentials.agentToken)
      throw new StormGateError({ code: "invalid_configuration" });
    return credentials;
  } finally {
    await file.close();
  }
}

async function readProbeBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      if (!reader) break;
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > 16_384) throw new StormGateError({ code: "oversized" });
      chunks.push(chunk.value);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } finally {
    await reader?.cancel();
  }
}

async function probe(
  connection: StormGateConnection,
  signal: AbortSignal,
  deadline: number,
): Promise<boolean> {
  const request = (path: string, token: string) =>
    fetch(`${connection.baseUrl}${path}`, {
      redirect: "error",
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.min(1_000, Math.max(1, deadline - Date.now()))),
      ]),
      headers: { Authorization: `Bearer ${token}` },
    });
  const health = await request("/health", connection.humanToken);
  await readProbeBody(health);
  if (health.status === 401 || health.status === 403)
    throw new StormGateError({ code: "forbidden" });
  if (!health.ok) return false;
  for (const [token, kind] of [
    [connection.humanToken, "human"],
    [connection.agentToken, "agent"],
  ] as const) {
    const identity = await request("/me", token);
    const text = await readProbeBody(identity);
    if (!identity.ok)
      throw new StormGateError({
        code: identity.status === 401 || identity.status === 403 ? "forbidden" : "unavailable",
      });
    let decoded: unknown;
    try {
      decoded = JSON.parse(text);
    } catch {
      throw new StormGateError({ code: "malformed" });
    }
    if (
      typeof decoded !== "object" ||
      decoded === null ||
      !("namespace" in decoded) ||
      decoded.namespace !== connection.namespace ||
      !("kind" in decoded) ||
      decoded.kind !== kind ||
      !("admin" in decoded) ||
      decoded.admin !== false
    ) {
      throw new StormGateError({ code: "forbidden" });
    }
  }
  return true;
}

async function awaitHealth(running: Running, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (running.failed || running.child.exitCode !== null || running.child.signalCode !== null)
      throw new StormGateError({ code: "unavailable" });
    try {
      if (await probe(running.connection, signal, deadline)) return;
    } catch (error) {
      if (isStormGateError(error)) throw error;
      signal.throwIfAborted();
    }
    await NodeTimersPromises.setTimeout(
      Math.min(100, Math.max(1, deadline - Date.now())),
      undefined,
      { signal },
    );
  }
  throw new StormGateError({ code: "timeout" });
}

async function checkRemoteHealth(
  connection: StormGateConnection,
  signal: AbortSignal,
): Promise<void> {
  if (!(await probe(connection, signal, Date.now() + 3_000))) {
    throw new StormGateError({ code: "unavailable" });
  }
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const lock = yield* Semaphore.make(1);
  const home = NodePath.join(config.stateDir, "storm-gate");
  let running: Running | undefined;
  let remoteHandshake: { connection: StormGateConnection; expires: number } | undefined;

  const stopUnlocked = Effect.fn("StormGateProcess.stop")(
    function* () {
      const previous = running;
      if (!previous) return;
      yield* Effect.tryPromise({
        try: () => stopChild(previous),
        catch: () => new StormGateError({ code: "unavailable" }),
      });
      if (running === previous) running = undefined;
    },
    // Keep the lifecycle lock until this captured launcher finishes cleanup.
    Effect.uninterruptible,
  );

  const reconcile = Effect.fn("StormGateProcess.reconcile")(function* (current: StormGateSettings) {
    if (
      running &&
      (!current.enabled ||
        current.mode === "remote" ||
        running.command !== current.command ||
        running.connection.namespace !== current.namespace)
    ) {
      yield* stopUnlocked();
    }
  });

  const remoteConnection = Effect.fn("StormGateProcess.remoteConnection")(function* (
    current: StormGateSettings,
  ) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(current.namespace))
      return yield* Effect.fail(new StormGateError({ code: "invalid_configuration" }));
    const baseUrl = yield* Effect.try({
      try: () => remoteUrl(current.url ?? ""),
      catch: () => new StormGateError({ code: "invalid_configuration" }),
    });
    const credentials = yield* Effect.tryPromise({
      try: () => readCredentials(current.credentialsFile ?? "", current.namespace),
      catch: () => new StormGateError({ code: "invalid_configuration" }),
    });
    const connection: StormGateConnection = { ...credentials, baseUrl, home: "" };
    const cached = remoteHandshake;
    if (
      !cached ||
      cached.expires <= (yield* Clock.currentTimeMillis) ||
      cached.connection.baseUrl !== connection.baseUrl ||
      cached.connection.namespace !== connection.namespace ||
      cached.connection.humanToken !== connection.humanToken ||
      cached.connection.agentToken !== connection.agentToken
    ) {
      // Credentials are reread on every call; only the authenticated handshake
      // is reused, and only for this exact endpoint and both role credentials.
      remoteHandshake = undefined;
      yield* Effect.tryPromise({
        try: (signal) => checkRemoteHealth(connection, signal),
        catch: (error) =>
          isStormGateError(error) ? error : new StormGateError({ code: "unavailable" }),
      });
      remoteHandshake = { connection, expires: (yield* Clock.currentTimeMillis) + 30_000 };
    }
    return connection;
  });

  const connect = Effect.fn("StormGateProcess.connect")(function* (current: StormGateSettings) {
    yield* reconcile(current);
    if (!current.enabled) return yield* Effect.fail(new StormGateError({ code: "disabled" }));
    if (
      !/^[A-Za-z0-9_.-]{1,128}$/.test(current.namespace) ||
      (current.mode !== undefined && current.mode !== "managed" && current.mode !== "remote")
    ) {
      return yield* Effect.fail(new StormGateError({ code: "invalid_configuration" }));
    }
    if (current.mode === "remote") return yield* remoteConnection(current);
    if (
      !NodePath.isAbsolute(current.command) ||
      current.command.includes("\0") ||
      !/^[A-Za-z0-9_.-]{1,128}$/.test(current.namespace)
    ) {
      return yield* Effect.fail(new StormGateError({ code: "invalid_configuration" }));
    }
    if (
      running &&
      running.ready &&
      !running.failed &&
      running.child.exitCode === null &&
      running.child.signalCode === null
    )
      return running.connection;
    yield* stopUnlocked();
    yield* Effect.tryPromise({
      try: () => secureHome(home),
      catch: () => new StormGateError({ code: "invalid_configuration" }),
    });
    const suffix = NodeCrypto.createHash("sha256").update(current.namespace).digest("hex");
    const human = yield* (
      secrets
        .getOrCreateRandom(`storm-gate-human-${suffix}`, 32)
        // oxlint-disable-next-line t3code/require-error-cause -- StormGateError is a contracts wire error with no cause field; its code names the failure
        .pipe(Effect.mapError(() => new StormGateError({ code: "unavailable" })))
    );
    const agent = yield* (
      secrets
        .getOrCreateRandom(`storm-gate-agent-${suffix}`, 32)
        // oxlint-disable-next-line t3code/require-error-cause -- StormGateError is a contracts wire error with no cause field; its code names the failure
        .pipe(Effect.mapError(() => new StormGateError({ code: "unavailable" })))
    );
    const humanToken = Buffer.from(human).toString("base64url");
    const agentToken = Buffer.from(agent).toString("base64url");
    if (human.length < 32 || agent.length < 32 || humanToken === agentToken)
      return yield* Effect.fail(new StormGateError({ code: "invalid_configuration" }));
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const port = await freePort(signal);
        signal.throwIfAborted();
        const connection = {
          baseUrl: `http://127.0.0.1:${port}`,
          humanToken,
          agentToken,
          namespace: current.namespace,
          home,
        };
        const child = NodeChildProcess.spawn(
          current.command,
          ["d4-run", "--home", home, "--port", String(port)],
          {
            shell: false,
            stdio: "ignore",
            env: {
              ...process.env,
              STORM_API_TOKENS: JSON.stringify({
                [humanToken]: { namespace: current.namespace, kind: "human", admin: false },
                [agentToken]: { namespace: current.namespace, kind: "agent", admin: false },
              }),
            },
          },
        );
        const owned: Running = {
          child,
          connection,
          command: current.command,
          failed: false,
          ready: false,
          exited: new Promise((accept) => {
            child.once("exit", () => accept());
            child.once("error", () => {
              owned.failed = true;
              accept();
            });
          }),
        };
        running = owned;
        await awaitHealth(owned, signal);
        owned.ready = true;
        return connection;
      },
      catch: (error) =>
        isStormGateError(error) ? error : new StormGateError({ code: "unavailable" }),
    }).pipe(Effect.onError(() => stopUnlocked().pipe(Effect.ignore)));
  });

  const snapshot = settings.getSettings.pipe(
    // oxlint-disable-next-line t3code/require-error-cause -- StormGateError is a contracts wire error with no cause field; its code names the failure
    Effect.mapError(() => new StormGateError({ code: "unavailable" })),
  );
  const withConnection: StormGateProcess["Service"]["withConnection"] = (use) =>
    lock
      .withPermits(1)(snapshot.pipe(Effect.flatMap((value) => connect(value.stormGate))))
      .pipe(
        // A request owns this captured connection after lifecycle reconciliation.
        // Callback I/O must not hold either settings or lifecycle permits.
        Effect.flatMap(use),
        Effect.timeoutOrElse({
          duration: "60 seconds",
          orElse: () => Effect.fail(new StormGateError({ code: "timeout" })),
        }),
      );

  const status = lock
    .withPermits(1)(
      Effect.gen(function* () {
        const current = (yield* snapshot).stormGate;
        yield* reconcile(current);
        const base = {
          enabled: current.enabled,
          namespace: current.namespace,
          home: current.mode === "remote" ? "" : home,
        };
        if (current.mode === "remote") {
          if (!current.enabled) return { ...base, running: false };
          return yield* remoteConnection(current).pipe(
            Effect.map(() => ({ ...base, running: true })),
            Effect.catch((error) =>
              Effect.succeed({ ...base, running: false, detail: error.code }),
            ),
          );
        }
        return {
          ...base,
          running:
            !!running &&
            running.ready &&
            !running.failed &&
            running.child.exitCode === null &&
            running.child.signalCode === null,
        };
      }),
    )
    .pipe(
      Effect.timeoutOrElse({
        duration: "60 seconds",
        orElse: () => Effect.fail(new StormGateError({ code: "timeout" })),
      }),
    );

  // Subscribe during construction so a settings update can retire an owned
  // launcher even when no later request asks for a connection or status.
  const changes = yield* settings.subscribeChanges;
  yield* Stream.runForEach(changes, () =>
    lock
      .withPermits(1)(snapshot.pipe(Effect.flatMap((value) => reconcile(value.stormGate))))
      .pipe(Effect.ignore),
  ).pipe(Effect.forkScoped);

  const stop = lock.withPermits(1)(stopUnlocked());
  yield* Effect.addFinalizer(() => stop.pipe(Effect.ignore));
  return StormGateProcess.of({
    connection: withConnection(Effect.succeed),
    withConnection,
    status,
    stop,
  });
});

export const layer = Layer.effect(StormGateProcess, make);
