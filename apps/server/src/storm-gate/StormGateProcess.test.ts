// oxlint-disable effecttsgo/node-builtin-import -- Tests execute synthetic native children and verify filesystem modes, symlinks, and exit cleanup.
// oxlint-disable effecttsgo/effect-try-without-catch -- Tests assert on flipped failures.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttp from "node:http";
import { describe, expect, it, vi } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type StormGateSettings,
  type ServerSettings as SettingsValue,
} from "@d4research/contracts/settings";
import { StormGateError } from "@d4research/contracts/stormGate";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as StormGateProcess from "./StormGateProcess.ts";

async function fixture(enabled = true, script?: string, changes?: PubSub.PubSub<SettingsValue>) {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d4-storm-process-"));
  const command = NodePath.join(directory, "fake engine;$");
  const record = NodePath.join(directory, "record.json");
  await NodeFSP.writeFile(
    command,
    `#!${process.execPath}\n${
      script ??
      `
const http = require('node:http');
const fs = require('node:fs');
const args = process.argv.slice(2);
const tokens = JSON.parse(process.env.STORM_API_TOKENS);
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({args, tokens, pid: process.pid}));
http.createServer((req,res) => {
  if (req.url === '/health') {res.end('ok');return;}
  const identity = tokens[req.headers.authorization?.slice(7)];
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify(identity));
}).listen(Number(args[args.indexOf('--port')+1]), '127.0.0.1');
`
    }`,
    { mode: 0o700 },
  );
  let current: StormGateSettings = {
    ...DEFAULT_SERVER_SETTINGS.stormGate,
    enabled,
    command,
    namespace: "environment-one",
  };
  const secretNames: string[] = [];
  const store = new Map<string, Uint8Array>();
  const settingsLock = Semaphore.makeUnsafe(1);
  const read = Effect.sync(() => ({ ...DEFAULT_SERVER_SETTINGS, stormGate: current }));
  const settings = ServerSettings.ServerSettingsService.of({
    start: Effect.void,
    ready: Effect.void,
    getSettings: settingsLock.withPermits(1)(read),
    withSettingsSnapshot: (use) => settingsLock.withPermits(1)(read.pipe(Effect.flatMap(use))),
    updateSettings: (patch) =>
      settingsLock.withPermits(1)(
        Effect.gen(function* () {
          current = { ...current, ...patch.stormGate };
          const value = yield* read;
          if (changes) yield* PubSub.publish(changes, value);
          return value;
        }),
      ),
    updateProviderInstance: () => Effect.die("unused"),
    updateProjectMcpServer: () => Effect.die("unused"),
    updateProjectSettingsOverrides: () => Effect.die("unused"),
    streamChanges: Stream.empty,
    subscribeChanges: changes
      ? PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription))
      : Effect.succeed(Stream.empty),
  });
  const secrets = ServerSecretStore.ServerSecretStore.of({
    get: () => Effect.succeed(Option.none()),
    set: () => Effect.die("unused"),
    create: () => Effect.die("unused"),
    remove: () => Effect.die("unused"),
    getOrCreateRandom: (name, size) =>
      Effect.sync(() => {
        secretNames.push(name);
        const bytes = store.get(name) ?? new Uint8Array(size).fill(store.size + 1);
        store.set(name, bytes);
        return bytes;
      }),
  });
  const layer = StormGateProcess.layer.pipe(
    Layer.provide(
      Layer.succeed(ServerConfig.ServerConfig, {
        stateDir: directory,
      } as ServerConfig.ServerConfig["Service"]),
    ),
    Layer.provide(Layer.succeed(ServerSettings.ServerSettingsService, settings)),
    Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, secrets)),
  );
  return {
    directory,
    command,
    record,
    layer,
    secretNames,
    settings,
    update: (patch: Partial<StormGateSettings>) => {
      current = { ...current, ...patch };
    },
    cleanup: () => NodeFSP.rm(directory, { recursive: true, force: true }),
  };
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function remoteFixture() {
  const f = await fixture();
  const credentialsFile = NodePath.join(f.directory, "credentials.json");
  let credentials = {
    namespace: "environment-one",
    humanToken: "remote-human-token",
    agentToken: "remote-agent-token",
  };
  await NodeFSP.writeFile(credentialsFile, JSON.stringify(credentials), { mode: 0o600 });
  const behavior = {
    namespace: "environment-one",
    humanKind: "human",
    agentKind: "agent",
    admin: false,
    healthCode: 200,
    blockHealth: false,
    redirect: "",
    identityRedirect: "",
    oversized: false,
  };
  const requests: Array<{ path: string; token: string }> = [];
  const blocked: NodeHttp.ServerResponse[] = [];
  const blockWaiters: Array<{ count: number; accept: () => void }> = [];
  const server = NodeHttp.createServer((request, response) => {
    const token = request.headers.authorization?.slice(7) ?? "";
    requests.push({ path: request.url ?? "", token });
    if (request.url === "/blocked" || (request.url === "/health" && behavior.blockHealth)) {
      blocked.push(response);
      for (const waiter of blockWaiters) if (blocked.length >= waiter.count) waiter.accept();
      return;
    }
    const redirect = request.url === "/health" ? behavior.redirect : behavior.identityRedirect;
    if (redirect) {
      response.writeHead(302, { location: redirect });
      response.end();
      return;
    }
    if (request.url === "/health") {
      response.writeHead(behavior.healthCode);
      response.end(behavior.oversized ? "x".repeat(16_385) : "ok");
      return;
    }
    const kind =
      token === credentials.humanToken
        ? behavior.humanKind
        : token === credentials.agentToken
          ? behavior.agentKind
          : undefined;
    if (!kind) {
      response.writeHead(401);
      response.end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ namespace: behavior.namespace, kind, admin: behavior.admin }));
  });
  await new Promise<void>((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing synthetic server port");
  const url = `http://127.0.0.1:${address.port}`;
  f.update({ mode: "remote", url, credentialsFile });
  return {
    ...f,
    credentialsFile,
    url,
    server,
    behavior,
    requests,
    credentials: () => credentials,
    waitForBlocked: (count: number) =>
      new Promise<void>((accept) => {
        if (blocked.length >= count) accept();
        else blockWaiters.push({ count, accept });
      }),
    releaseBlocked: () => {
      for (const response of blocked) response.end("done");
    },
    rotate: async () => {
      credentials = {
        ...credentials,
        humanToken: "rotated-human-token",
        agentToken: "rotated-agent-token",
      };
      const next = `${credentialsFile}.next`;
      await NodeFSP.writeFile(next, JSON.stringify(credentials), { mode: 0o600 });
      await NodeFSP.rename(next, credentialsFile);
    },
    cleanup: async () => {
      await new Promise<void>((accept, reject) => {
        server.close((error) => (error ? reject(error) : accept()));
        server.closeAllConnections();
      });
      await f.cleanup();
    },
  };
}

describe("StormGateProcess", () => {
  it.effect("disabled status does not start or obtain secrets", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture(false));
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          expect(yield* service.status).toMatchObject({ enabled: false, running: false });
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({ code: "disabled" });
          expect(f.secretNames).toEqual([]);
        }).pipe(Effect.provide(f.layer));
        expect(
          yield* Effect.tryPromise(() => NodeFSP.stat(f.record)).pipe(Effect.flip),
        ).toBeDefined();
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect(
    "starts once, isolates roles, restarts on namespace change and stops captured children",
    () =>
      Effect.gen(function* () {
        const f = yield* Effect.promise(() => fixture());
        let finalPid = 0;
        try {
          yield* Effect.gen(function* () {
            const service = yield* StormGateProcess.StormGateProcess;
            const first = yield* service.connection;
            expect(yield* service.connection).toEqual(first);
            const record = JSON.parse(
              yield* Effect.promise(() => NodeFSP.readFile(f.record, "utf8")),
            );
            expect(record.args.slice(0, 4)).toEqual([
              "d4-run",
              "--home",
              NodePath.join(f.directory, "storm-gate"),
              "--port",
            ]);
            expect(record.tokens[first.humanToken]).toEqual({
              namespace: "environment-one",
              kind: "human",
              admin: false,
            });
            expect(record.tokens[first.agentToken]).toEqual({
              namespace: "environment-one",
              kind: "agent",
              admin: false,
            });
            expect((yield* Effect.promise(() => NodeFSP.stat(first.home))).mode & 0o777).toBe(
              0o700,
            );
            expect(f.secretNames).toHaveLength(2);
            f.update({ namespace: "environment-two" });
            const second = yield* service.connection;
            expect(second.namespace).toBe("environment-two");
            expect(second.humanToken).not.toBe(first.humanToken);
            expect(alive(record.pid)).toBe(false);
            finalPid = JSON.parse(
              yield* Effect.promise(() => NodeFSP.readFile(f.record, "utf8")),
            ).pid;
            expect(yield* service.status).toMatchObject({ running: true });
          }).pipe(Effect.provide(f.layer));
          expect(alive(finalPid)).toBe(false);
        } finally {
          yield* Effect.promise(f.cleanup);
        }
      }),
  );

  it.effect(
    "releases settings and lifecycle permits while captured callbacks run concurrently",
    () =>
      Effect.gen(function* () {
        const f = yield* Effect.promise(() => fixture());
        try {
          yield* Effect.gen(function* () {
            const service = yield* StormGateProcess.StormGateProcess;
            const firstEntered = yield* Deferred.make<void>();
            const secondEntered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const captured: StormGateProcess.StormGateConnection[] = [];
            const request = (entered: Deferred.Deferred<void>) =>
              service.withConnection((connection) =>
                Effect.gen(function* () {
                  captured.push(connection);
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                  return connection;
                }),
              );
            const first = yield* request(firstEntered).pipe(Effect.forkScoped);
            yield* Deferred.await(firstEntered);
            // This uses the same semaphore as withSettingsSnapshot, reproducing
            // the real settings service's mutation serialization.
            yield* f.settings.updateSettings({ stormGate: { namespace: "environment-two" } });
            const second = yield* request(secondEntered).pipe(Effect.forkScoped);
            yield* Deferred.await(secondEntered);
            expect(captured.map((value) => value.namespace)).toEqual([
              "environment-one",
              "environment-two",
            ]);
            const record = JSON.parse(
              yield* Effect.promise(() => NodeFSP.readFile(f.record, "utf8")),
            );
            expect(record.tokens[captured[1]!.humanToken]).toEqual({
              namespace: "environment-two",
              kind: "human",
              admin: false,
            });
            expect(record.tokens[captured[1]!.agentToken]).toEqual({
              namespace: "environment-two",
              kind: "agent",
              admin: false,
            });
            yield* Deferred.succeed(release, undefined);
            expect((yield* Fiber.join(first)).namespace).toBe("environment-one");
            expect((yield* Fiber.join(second)).namespace).toBe("environment-two");
          }).pipe(Effect.provide(f.layer));
        } finally {
          yield* Effect.promise(f.cleanup);
        }
      }),
  );

  it.effect("permits concurrent HTTP callbacks and settings mutation during blocked requests", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(remoteFixture);
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          const request = (role: "human" | "agent") =>
            service.withConnection((connection) =>
              Effect.tryPromise({
                try: async (signal) => {
                  // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Exercise blocked native HTTP callback I/O with cancellation.
                  const response = await fetch(`${connection.baseUrl}/blocked`, {
                    signal,
                    headers: {
                      Authorization: `Bearer ${role === "human" ? connection.humanToken : connection.agentToken}`,
                    },
                  });
                  await response.text();
                  return connection;
                },
                catch: () => new StormGateError({ code: "unavailable" }),
              }),
            );
          const human = yield* request("human").pipe(Effect.forkScoped);
          yield* Effect.promise(() => f.waitForBlocked(1));
          const agent = yield* request("agent").pipe(Effect.forkScoped);
          yield* Effect.promise(() => f.waitForBlocked(2));
          yield* f.settings.updateSettings({
            stormGate: { enabled: false, namespace: "environment-two" },
          });
          expect(
            f.requests.filter((value) => value.path === "/blocked").map((value) => value.token),
          ).toEqual([f.credentials().humanToken, f.credentials().agentToken]);
          f.releaseBlocked();
          expect((yield* Fiber.join(human)).namespace).toBe("environment-one");
          expect((yield* Fiber.join(agent)).namespace).toBe("environment-one");
          expect(f.server.listening).toBe(true);
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect("releases settings while remote status waits for its authenticated health probe", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(remoteFixture);
      f.behavior.blockHealth = true;
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          const probing = yield* service.status.pipe(Effect.forkScoped);
          yield* Effect.promise(() => f.waitForBlocked(1));
          yield* f.settings.updateSettings({ stormGate: { enabled: false } });
          f.releaseBlocked();
          expect(yield* Fiber.join(probing)).toMatchObject({ enabled: true, running: true });
          expect(yield* service.status).toMatchObject({ enabled: false, running: false });
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect(
    "settings subscription stops a managed child without a subsequent service request",
    () =>
      Effect.gen(function* () {
        const changes = yield* PubSub.unbounded<SettingsValue>();
        const f = yield* Effect.promise(() => fixture(true, undefined, changes));
        let watcher: NodeFS.FSWatcher | undefined;
        const stopped = NodePath.join(f.directory, "stopped");
        yield* Effect.promise(() =>
          NodeFSP.appendFile(
            f.command,
            `\nprocess.on('SIGTERM', () => {fs.writeFileSync(${JSON.stringify(stopped)}, 'done');process.exit(0);});\n`,
          ),
        );
        const observed = new Promise<void>((accept) => {
          watcher = NodeFS.watch(f.directory, (_event, file) => {
            if (file === "stopped") accept();
          });
        });
        try {
          yield* Effect.gen(function* () {
            const service = yield* StormGateProcess.StormGateProcess;
            const entered = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const blocked = yield* service
              .withConnection(() =>
                Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
              )
              .pipe(Effect.forkScoped);
            yield* Deferred.await(entered);
            yield* f.settings.updateSettings({ stormGate: { enabled: false } });
            yield* Effect.promise(() => observed);
            yield* Deferred.succeed(release, undefined);
            yield* Fiber.join(blocked);
            expect(yield* Effect.promise(() => NodeFSP.readFile(stopped, "utf8"))).toBe("done");
          }).pipe(Effect.provide(f.layer));
        } finally {
          watcher?.close();
          yield* Effect.promise(f.cleanup);
        }
      }),
  );

  it.effect("rejects symlink home and relative commands before spawning", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture());
      try {
        yield* Effect.promise(() =>
          NodeFSP.symlink(f.directory, NodePath.join(f.directory, "storm-gate")),
        );
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
            code: "invalid_configuration",
          });
          f.update({ command: "relative-command" });
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
            code: "invalid_configuration",
          });
          expect(f.secretNames).toEqual([]);
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect("reports early child exit and permits a later retry", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture(true, "process.exit(3);"));
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
            code: "unavailable",
          });
          expect(yield* service.status).toMatchObject({ running: false });
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
            code: "unavailable",
          });
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect("cancellation during startup stops the captured child", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture());
      const pidFile = NodePath.join(f.directory, "started.json");
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          f.command,
          `#!${process.execPath}
const fs = require('node:fs');
const http = require('node:http');
const args = process.argv.slice(2);
http.createServer((req,res) => {res.writeHead(200);res.write('waiting');}).listen(Number(args.at(-1)), '127.0.0.1', () => {fs.writeFileSync(${JSON.stringify(`${pidFile}.tmp`)}, JSON.stringify({pid:process.pid}));fs.renameSync(${JSON.stringify(`${pidFile}.tmp`)}, ${JSON.stringify(pidFile)});});
`,
        ),
      );
      let watcher: NodeFS.FSWatcher | undefined;
      const started = new Promise<void>((accept) => {
        watcher = NodeFS.watch(f.directory, (_event, file) => {
          if (file === "started.json") accept();
        });
      });
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          const starting = yield* Effect.forkScoped(service.connection);
          yield* Effect.promise(() => started);
          const { pid } = JSON.parse(
            yield* Effect.promise(() => NodeFSP.readFile(pidFile, "utf8")),
          );
          yield* Fiber.interrupt(starting);
          expect(alive(pid)).toBe(false);
          expect(yield* service.status).toMatchObject({ running: false });
        }).pipe(Effect.provide(f.layer));
      } finally {
        watcher?.close();
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect("lets launcher cleanup finish after the former two-second deadline", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture());
      const completed = NodePath.join(f.directory, "cleanup-completed");
      yield* Effect.promise(() =>
        NodeFSP.appendFile(
          f.command,
          `
process.on('SIGTERM', () => setTimeout(() => {
  fs.writeFileSync(${JSON.stringify(completed)}, 'done');
  process.exit(0);
}, 2100));
`,
        ),
      );
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          yield* service.connection;
          const { pid } = JSON.parse(
            yield* Effect.promise(() => NodeFSP.readFile(f.record, "utf8")),
          );
          yield* service.stop;
          expect(alive(pid)).toBe(false);
          expect(yield* Effect.promise(() => NodeFSP.readFile(completed, "utf8"))).toBe("done");
          expect(yield* service.status).toMatchObject({ running: false });
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect("force-kills a stalled launcher after its forty-second grace", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(() => fixture());
      yield* Effect.promise(() =>
        NodeFSP.appendFile(f.command, "\nprocess.on('SIGTERM', () => {});\n"),
      );
      const nativeTimeout = globalThis.setTimeout;
      const graceWaits: number[] = [];
      // Accelerate only the supervisor's shutdown deadline; real child exit and
      // HTTP I/O still run, and the production layer has no test-only settings.
      const timer = vi
        .spyOn(globalThis, "setTimeout")
        .mockImplementation((callback, milliseconds, ...args) => {
          if (milliseconds === 40_000) graceWaits.push(milliseconds);
          // oxlint-disable-next-line effecttsgo/global-timers -- Accelerate only the native captured-child shutdown deadline.
          return nativeTimeout(callback, milliseconds === 40_000 ? 1 : milliseconds, ...args);
        });
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          yield* service.connection;
          const { pid } = JSON.parse(
            yield* Effect.promise(() => NodeFSP.readFile(f.record, "utf8")),
          );
          yield* service.stop;
          expect(graceWaits).toEqual([40_000]);
          expect(alive(pid)).toBe(false);
          expect(yield* service.status).toMatchObject({ running: false });
        }).pipe(Effect.provide(f.layer));
      } finally {
        timer.mockRestore();
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect(
    "remote mode verifies both roles, reloads rotated credentials and leaves the server running",
    () =>
      Effect.gen(function* () {
        const f = yield* Effect.promise(remoteFixture);
        try {
          yield* Effect.gen(function* () {
            const service = yield* StormGateProcess.StormGateProcess;
            expect(yield* service.status).toMatchObject({ enabled: true, running: true, home: "" });
            const first = yield* service.connection;
            expect(first).toEqual({ ...f.credentials(), baseUrl: f.url, home: "" });
            expect(f.requests).toHaveLength(3);
            yield* service.connection;
            expect(f.requests).toHaveLength(3);
            expect(
              f.requests
                .filter((request) => request.path === "/me")
                .map((request) => request.token),
            ).toContain(first.agentToken);
            yield* service.stop;
            expect(f.server.listening).toBe(true);
            yield* Effect.promise(f.rotate);
            const second = yield* service.connection;
            expect(second.humanToken).not.toBe(first.humanToken);
            expect(second.agentToken).not.toBe(first.agentToken);
            expect(f.requests).toHaveLength(6);
            yield* TestClock.adjust("31 seconds");
            yield* service.connection;
            expect(f.requests).toHaveLength(9);
            expect(f.secretNames).toEqual([]);
          }).pipe(Effect.provide(f.layer));
          expect(f.server.listening).toBe(true);
          expect(
            yield* Effect.tryPromise(() =>
              NodeFSP.stat(NodePath.join(f.directory, "storm-gate")),
            ).pipe(Effect.flip),
          ).toBeDefined();
          expect(
            yield* Effect.tryPromise(() => NodeFSP.stat(f.record)).pipe(Effect.flip),
          ).toBeDefined();
        } finally {
          yield* Effect.promise(f.cleanup);
        }
      }),
  );

  it.effect("remote status reports unreachable service without exposing raw errors", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(remoteFixture);
      try {
        f.behavior.healthCode = 503;
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          expect(yield* service.status).toEqual({
            enabled: true,
            running: false,
            namespace: "environment-one",
            home: "",
            detail: "unavailable",
          });
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
            code: "unavailable",
          });
          f.update({ enabled: false });
          f.requests.length = 0;
          expect(yield* service.status).toMatchObject({ enabled: false, running: false });
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({ code: "disabled" });
          expect(f.requests).toEqual([]);
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect(
    "rejects remote URLs with plaintext external hosts, credentials, queries, fragments or paths",
    () =>
      Effect.gen(function* () {
        const f = yield* Effect.promise(remoteFixture);
        try {
          yield* Effect.gen(function* () {
            const service = yield* StormGateProcess.StormGateProcess;
            for (const url of [
              "http://example.com",
              "http://127.1",
              "http://2130706433",
              "https://user:secret@example.com",
              "https://example.com/path",
              `${f.url}?secret=1`,
              `${f.url}#fragment`,
              "file:///tmp/server",
              "https://example.com/../",
            ]) {
              f.update({ url });
              expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
                code: "invalid_configuration",
              });
              expect(yield* service.status).toMatchObject({
                running: false,
                detail: "invalid_configuration",
              });
            }
            expect(f.requests).toEqual([]);
          }).pipe(Effect.provide(f.layer));
        } finally {
          yield* Effect.promise(f.cleanup);
        }
      }),
  );

  it.effect(
    "requires an owned regular private bounded credentials file with matching namespace and separate tokens",
    () =>
      Effect.gen(function* () {
        const f = yield* Effect.promise(remoteFixture);
        try {
          yield* Effect.gen(function* () {
            const service = yield* StormGateProcess.StormGateProcess;
            for (const contents of [
              "{",
              "x".repeat(16_385),
              JSON.stringify({ ...f.credentials(), namespace: "another-environment" }),
              JSON.stringify({ ...f.credentials(), agentToken: f.credentials().humanToken }),
              JSON.stringify({ namespace: "environment-one" }),
            ]) {
              yield* Effect.promise(() => NodeFSP.writeFile(f.credentialsFile, contents));
              expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
                code: "invalid_configuration",
              });
            }
            yield* Effect.promise(() =>
              NodeFSP.writeFile(f.credentialsFile, JSON.stringify(f.credentials())),
            );
            yield* Effect.promise(() => NodeFSP.chmod(f.credentialsFile, 0o644));
            expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
              code: "invalid_configuration",
            });
            yield* Effect.promise(() => NodeFSP.chmod(f.credentialsFile, 0o600));
            if (process.getuid) {
              const uid = process.getuid();
              const owner = vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
              try {
                expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
                  code: "invalid_configuration",
                });
              } finally {
                owner.mockRestore();
              }
            }
            const link = NodePath.join(f.directory, "credentials-link");
            yield* Effect.promise(() => NodeFSP.symlink(f.credentialsFile, link));
            f.update({ credentialsFile: link });
            expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
              code: "invalid_configuration",
            });
            const parentLink = NodePath.join(f.directory, "parent-link");
            yield* Effect.promise(() => NodeFSP.symlink(f.directory, parentLink));
            f.update({ credentialsFile: NodePath.join(parentLink, "credentials.json") });
            expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
              code: "invalid_configuration",
            });
            for (const credentialsFile of [
              f.directory,
              "relative-credentials.json",
              NodePath.join(f.directory, "missing.json"),
            ]) {
              f.update({ credentialsFile });
              expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
                code: "invalid_configuration",
              });
            }
            expect(f.requests).toEqual([]);
          }).pipe(Effect.provide(f.layer));
        } finally {
          yield* Effect.promise(f.cleanup);
        }
      }),
  );

  it.effect("denies remote identities with the wrong namespace, role or admin privilege", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(remoteFixture);
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          for (const patch of [
            { namespace: "other" },
            { humanKind: "agent" },
            { agentKind: "human" },
            { admin: true },
          ]) {
            Object.assign(
              f.behavior,
              {
                namespace: "environment-one",
                humanKind: "human",
                agentKind: "agent",
                admin: false,
              },
              patch,
            );
            expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
              code: "forbidden",
            });
            expect(yield* service.status).toMatchObject({ running: false, detail: "forbidden" });
          }
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect("accepts HTTPS roots and the named and IPv6 loopback HTTP roots", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(remoteFixture);
      const transport = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = new URL(String(input));
        const token = new Headers(init?.headers).get("authorization")?.slice(7);
        return Promise.resolve(
          new Response(
            url.pathname === "/health"
              ? "ok"
              : JSON.stringify({
                  namespace: "environment-one",
                  kind: token === f.credentials().humanToken ? "human" : "agent",
                  admin: false,
                }),
          ),
        );
      });
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          for (const url of [
            "https://storm.example.invalid",
            "http://localhost:12345",
            "http://[::1]:12345",
          ]) {
            f.update({ url });
            expect((yield* service.connection).baseUrl).toBe(url);
          }
          expect(f.requests).toEqual([]);
        }).pipe(Effect.provide(f.layer));
      } finally {
        transport.mockRestore();
        yield* Effect.promise(f.cleanup);
      }
    }),
  );

  it.effect("does not forward either role token through health or identity redirects", () =>
    Effect.gen(function* () {
      const f = yield* Effect.promise(remoteFixture);
      const target = yield* Effect.promise(remoteFixture);
      try {
        yield* Effect.gen(function* () {
          const service = yield* StormGateProcess.StormGateProcess;
          f.behavior.redirect = `${target.url}/health`;
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
            code: "unavailable",
          });
          f.behavior.redirect = "";
          f.behavior.identityRedirect = `${target.url}/me`;
          expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
            code: "unavailable",
          });
          expect(target.requests).toEqual([]);
        }).pipe(Effect.provide(f.layer));
      } finally {
        yield* Effect.promise(f.cleanup);
        yield* Effect.promise(target.cleanup);
      }
    }),
  );

  it.effect(
    "caps remote health bodies and stops only the previously managed process when switching modes",
    () =>
      Effect.gen(function* () {
        const f = yield* Effect.promise(remoteFixture);
        try {
          yield* Effect.gen(function* () {
            const service = yield* StormGateProcess.StormGateProcess;
            f.update({ mode: "managed" });
            yield* service.connection;
            const { pid } = JSON.parse(
              yield* Effect.promise(() => NodeFSP.readFile(f.record, "utf8")),
            );
            f.update({ mode: "remote" });
            yield* service.connection;
            expect(alive(pid)).toBe(false);
            expect(f.server.listening).toBe(true);
            // A fresh credential pair invalidates the successful handshake.
            yield* Effect.promise(f.rotate);
            f.behavior.oversized = true;
            expect(yield* service.connection.pipe(Effect.flip)).toMatchObject({
              code: "oversized",
            });
          }).pipe(Effect.provide(f.layer));
        } finally {
          yield* Effect.promise(f.cleanup);
        }
      }),
  );
});
