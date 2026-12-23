// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/any-unknown-in-error-context -- carried over from the fork's Effect language-service suppression
// Scripted subprocesses exercise argv, stdin, framing and exit handling because
// Agy owns its one-shot CLI lifecycle rather than delegating it to an SDK or ACP.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { AgySettings } from "@d4research/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import { ThreadId } from "@d4research/contracts/baseSchemas";
import { bubblewrapPath } from "../advisorySandbox.ts";
import { makeAgyAdapter, type AgyAdapterLiveOptions } from "./AgyAdapter.ts";

const decodeSettings = Schema.decodeSync(AgySettings);

const stepUpdate = (text: string, conversationId = "conv-1") =>
  JSON.stringify({
    event: "step_update",
    step_update: {
      conversation_id: conversationId,
      step_index: 2,
      state: "DONE",
      step_type: "agent_response",
      text_delta: text,
    },
  });

const resultLine = (status: string, response?: string, conversationId = "conv-1") =>
  JSON.stringify({
    event: "result",
    result: {
      conversation_id: conversationId,
      status,
      ...(response === undefined ? {} : { response }),
    },
  });

const initLine = (conversationId = "conv-1") =>
  JSON.stringify({ event: "init", conversation_id: conversationId });

/** Writes a node script that stands in for the agy binary. */
const writeMock = Effect.fn("writeMock")(function* (body: string) {
  const dir = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-agy-behavior-")),
  );
  const file = NodePath.join(dir, "mock-agy.mjs");
  yield* Effect.promise(() => NodeFSP.writeFile(file, body, "utf8"));
  return { dir, file };
});

/** Emits the given stdout lines, then exits with `code`. */
const emitScript = (lines: ReadonlyArray<string>, code = 0) =>
  [
    // Drain stdin so the adapter's prompt write always has a reader.
    "process.stdin.resume();",
    'process.stdin.on("data", () => {});',
    'process.stdin.on("end", () => {',
    ...lines.map((line) => `  console.log(${JSON.stringify(line)});`),
    `  process.exit(${code});`,
    "});",
  ].join("\n");

const startAdapter = Effect.fn("startAdapter")(function* (
  mockFile: string,
  cwd: string,
  options?: AgyAdapterLiveOptions,
) {
  const adapter = yield* makeAgyAdapter(
    decodeSettings({
      binaryPath: process.execPath,
      launchArgs: mockFile,
      defaultModel: "gemini-test",
    }),
    options,
  );
  const threadId = ThreadId.make(`agy-behavior-${cwd.slice(-8)}`);
  yield* adapter.startSession({
    threadId,
    provider: ProviderDriverKind.make("agy"),
    cwd,
    runtimeMode: "full-access",
    modelSelection: {
      instanceId: ProviderInstanceId.make("agy"),
      model: "gemini-test",
    },
  });
  return { adapter, threadId };
});

const collectEvents = Effect.fn("collectEvents")(function* (
  adapter: Awaited<ReturnType<typeof makeAgyAdapter>> extends Effect.Effect<
    infer A,
    infer _E,
    infer _R
  >
    ? A
    : never,
) {
  const firstDelta = yield* Deferred.make<void>();
  const completed = yield* Deferred.make<void>();
  const ref = yield* Ref.make<Array<{ type: string; payload?: unknown }>>([]);
  const fiber = yield* adapter.streamEvents.pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        yield* Ref.update(ref, (events) => [
          ...events,
          { type: event.type, payload: "payload" in event ? event.payload : undefined },
        ]);
        if (event.type === "content.delta") yield* Deferred.succeed(firstDelta, undefined);
        if (event.type === "turn.completed") yield* Deferred.succeed(completed, undefined);
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  // PubSub is intentionally hot. Let the subscription fiber enter the stream
  // before the test asks the adapter to publish turn events.
  for (let attempt = 0; attempt < 4; attempt += 1) yield* Effect.yieldNow;
  return { ref, fiber, firstDelta, completed };
});

/** Yields enough for the adapter's forked stream fibers to drain. */
const settle = Effect.gen(function* () {
  for (let attempt = 0; attempt < 30; attempt += 1) yield* Effect.yieldNow;
});

it.layer(NodeServices.layer)("AgyAdapter behaviour", (it) => {
  it.effect("streams assistant deltas and records the turn transcript", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(
        emitScript([initLine(), stepUpdate("Hello "), stepUpdate("world."), resultLine("SUCCESS")]),
      );
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);

      yield* adapter.sendTurn({ threadId, input: "hi", attachments: [] });
      yield* settle;
      yield* Fiber.interrupt(events.fiber);

      const seen = yield* Ref.get(events.ref);
      const deltas = seen
        .filter((event) => event.type === "content.delta")
        .map((event) => (event.payload as { delta: string }).delta);
      assert.deepStrictEqual(deltas, ["Hello ", "world."]);

      const thread = yield* adapter.readThread(threadId);
      assert.equal(thread.turns.length, 1);
      assert.include(JSON.stringify(thread.turns[0]), "Hello world.");
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(bubblewrapPath === undefined)(
    "keeps a read-only session from writing to disk",
    () =>
      Effect.gen(function* () {
        const mock = yield* writeMock(
          [
            'import * as fs from "node:fs";',
            "const attempt = (path) => {",
            '  try { fs.writeFileSync(path, "x"); return "wrote"; } catch (error) { return error.code; }',
            "};",
            'const text = JSON.stringify({ project: attempt("written"), args: process.argv.slice(2), docker: fs.existsSync("/run/docker.sock") });',
            "process.stdin.resume();",
            'process.stdin.on("end", () => {',
            `  console.log(JSON.stringify({ event: "result", result: { conversation_id: "c", status: "SUCCESS", response: text } }));`,
            "});",
          ].join("\n"),
        );
        const adapter = yield* makeAgyAdapter(
          decodeSettings({
            binaryPath: process.execPath,
            launchArgs: `${mock.file} --dangerously-skip-permissions`,
            defaultModel: "gemini-test",
          }),
        );
        const threadId = ThreadId.make("agy-read-only");
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("agy"),
          cwd: mock.dir,
          runtimeMode: "full-access",
          sandboxMode: "read-only",
          resumeCursor: { schemaVersion: 1, conversationId: "old" },
        });
        const { ref, completed } = yield* collectEvents(adapter);
        yield* adapter.sendTurn({ threadId, input: "review" });
        yield* Deferred.await(completed);
        const events = yield* Ref.get(ref);
        const delta = events.find((event) => event.type === "content.delta")?.payload as {
          delta: string;
        };
        const seen = JSON.parse(delta.delta) as {
          project: string;
          docker: boolean;
          args: ReadonlyArray<string>;
        };
        assert.equal(seen.project, "EROFS");
        assert.isFalse(seen.docker);
        assert.include(seen.args, "--no-server");
        assert.include(seen.args, "--sandbox");
        assert.include(seen.args, "--new-project");
        assert.notInclude(seen.args, "--dangerously-skip-permissions");
        assert.isFalse(
          yield* Effect.promise(() =>
            NodeFSP.access(NodePath.join(mock.dir, "written")).then(
              () => true,
              () => false,
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );

  it.effect("prefers the final result text over accumulated deltas", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(
        emitScript([stepUpdate("partial"), resultLine("SUCCESS", "the final answer")]),
      );
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);
      yield* adapter.sendTurn({ threadId, input: "hi", attachments: [] });
      yield* settle;
      yield* Fiber.interrupt(events.fiber);
      const thread = yield* adapter.readThread(threadId);
      assert.include(JSON.stringify(thread.turns[0]), "the final answer");
      const deltas = (yield* Ref.get(events.ref))
        .filter((event) => event.type === "content.delta")
        .map((event) => (event.payload as { delta: string }).delta);
      assert.deepStrictEqual(
        deltas,
        ["partial"],
        "a divergent terminal response must not be appended as duplicated live text",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("streams an answer returned only in the terminal result", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS", "result-only answer")]));
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);

      yield* adapter.sendTurn({ threadId, input: "hi", attachments: [] });
      yield* settle;
      yield* Fiber.interrupt(events.fiber);

      const deltas = (yield* Ref.get(events.ref))
        .filter((event) => event.type === "content.delta")
        .map((event) => (event.payload as { delta: string }).delta);
      assert.deepStrictEqual(deltas, ["result-only answer"]);
      const thread = yield* adapter.readThread(threadId);
      assert.include(JSON.stringify(thread.turns[0]), "result-only answer");
    }).pipe(Effect.scoped),
  );

  it.effect("captures the resume cursor from the stream", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(
        emitScript([initLine("conv-resume"), resultLine("SUCCESS", "ok", "conv-resume")]),
      );
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const turn = yield* adapter.sendTurn({ threadId, input: "hi", attachments: [] });
      assert.deepStrictEqual(turn.resumeCursor, {
        schemaVersion: 1,
        conversationId: "conv-resume",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("reports a non-SUCCESS result as a failed turn carrying stderr", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(
        [
          "process.stdin.resume();",
          'process.stdin.on("data", () => {});',
          'process.stdin.on("end", () => {',
          '  process.stderr.write("model quota exhausted");',
          `  console.log(${JSON.stringify(resultLine("ERROR"))});`,
          "  process.exit(1);",
          "});",
        ].join("\n"),
      );
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);

      const exit = yield* Effect.exit(adapter.sendTurn({ threadId, input: "hi", attachments: [] }));
      assert.isTrue(Exit.isFailure(exit), "a failed agy turn must surface as an error");
      yield* settle;
      yield* Fiber.interrupt(events.fiber);

      const seen = yield* Ref.get(events.ref);
      const completed = seen.find((event) => event.type === "turn.completed");
      assert.isDefined(completed);
      const payload = completed?.payload as { state: string; errorMessage?: string };
      assert.equal(payload.state, "failed");
      assert.include(payload.errorMessage ?? "", "model quota exhausted");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects SUCCESS without assistant output and emits a failed completion", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS")]));
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);

      const exit = yield* Effect.exit(adapter.sendTurn({ threadId, input: "hi", attachments: [] }));
      assert.isTrue(Exit.isFailure(exit), "empty SUCCESS must not masquerade as useful output");
      yield* settle;
      yield* Fiber.interrupt(events.fiber);

      const completed = (yield* Ref.get(events.ref)).filter(
        (event) => event.type === "turn.completed",
      );
      assert.equal(completed.length, 1);
      assert.deepStrictEqual(completed[0]?.payload, {
        state: "failed",
        errorMessage: "Agy returned SUCCESS without assistant output.",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("names agy's print timeout instead of reporting an empty answer", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(
        [
          "process.stdin.resume();",
          'process.stdin.on("data", () => {});',
          'process.stdin.on("end", () => {',
          '  process.stderr.write("[agy] print timeout after 5m0s with turn in progress; returning partial output");',
          `  console.log(${JSON.stringify(resultLine("SUCCESS"))});`,
          "});",
        ].join("\n"),
      );
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);

      const exit = yield* Effect.exit(adapter.sendTurn({ threadId, input: "hi", attachments: [] }));
      assert.isTrue(Exit.isFailure(exit));
      yield* settle;
      yield* Fiber.interrupt(events.fiber);

      const completed = (yield* Ref.get(events.ref)).find(
        (event) => event.type === "turn.completed",
      );
      const payload = completed?.payload as { state: string; errorMessage?: string };
      assert.equal(payload.state, "failed");
      assert.include(payload.errorMessage ?? "", "print timeout");
    }).pipe(Effect.scoped),
  );

  it.effect("balances turn.started when command spawn fails before a process exists", () =>
    Effect.gen(function* () {
      const cwd = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-agy-missing-binary-")),
      );
      const adapter = yield* makeAgyAdapter(
        decodeSettings({
          binaryPath: NodePath.join(cwd, "definitely-missing-agy"),
          defaultModel: "gemini-test",
        }),
      );
      const threadId = ThreadId.make("agy-spawn-failure");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("agy"),
        cwd,
        runtimeMode: "full-access",
        modelSelection: { instanceId: ProviderInstanceId.make("agy"), model: "gemini-test" },
      });
      const events = yield* collectEvents(adapter);

      const exit = yield* Effect.exit(adapter.sendTurn({ threadId, input: "hi", attachments: [] }));
      assert.isTrue(Exit.isFailure(exit));
      yield* settle;
      yield* Fiber.interrupt(events.fiber);

      const turnEvents = (yield* Ref.get(events.ref)).filter(
        (event) => event.type === "turn.started" || event.type === "turn.completed",
      );
      assert.deepStrictEqual(
        turnEvents.map((event) => event.type),
        ["turn.started", "turn.completed"],
      );
      assert.equal((turnEvents[1]?.payload as { state?: string } | undefined)?.state, "failed");
      assert.equal((yield* adapter.listSessions())[0]?.status, "ready");
    }).pipe(Effect.scoped),
  );

  it.effect("ignores malformed stdout lines instead of failing the turn", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(
        emitScript([
          "not json at all",
          '{"event":"unknown_kind"}',
          "",
          stepUpdate("still fine"),
          resultLine("SUCCESS", "still fine"),
        ]),
      );
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const turn = yield* adapter.sendTurn({ threadId, input: "hi", attachments: [] });
      assert.isDefined(turn.turnId);
      const thread = yield* adapter.readThread(threadId);
      assert.include(JSON.stringify(thread.turns[0]), "still fine");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects an empty prompt without spawning", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS")]));
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const exit = yield* Effect.exit(
        adapter.sendTurn({ threadId, input: "   ", attachments: [] }),
      );
      assert.isTrue(Exit.isFailure(exit));
    }).pipe(Effect.scoped),
  );

  it.effect("requires a cwd on startSession", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS")]));
      const adapter = yield* makeAgyAdapter(
        decodeSettings({ binaryPath: process.execPath, launchArgs: mock.file }),
      );
      const exit = yield* Effect.exit(
        adapter.startSession({
          threadId: ThreadId.make("agy-no-cwd"),
          provider: ProviderDriverKind.make("agy"),
          runtimeMode: "full-access",
        }),
      );
      assert.isTrue(Exit.isFailure(exit), "a session without cwd must not start");
    }).pipe(Effect.scoped),
  );

  it.effect("fails a turn for an unknown thread", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS")]));
      const adapter = yield* makeAgyAdapter(
        decodeSettings({ binaryPath: process.execPath, launchArgs: mock.file }),
      );
      const exit = yield* Effect.exit(
        adapter.sendTurn({
          threadId: ThreadId.make("agy-missing"),
          input: "hi",
          attachments: [],
        }),
      );
      assert.isTrue(Exit.isFailure(exit));
    }).pipe(Effect.scoped),
  );

  it.effect("drops the session on stopSession so later turns fail loudly", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS", "ok")]));
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      yield* adapter.sendTurn({ threadId, input: "hi", attachments: [] });
      assert.isTrue(yield* adapter.hasSession(threadId));

      yield* adapter.stopSession(threadId);
      assert.isFalse(yield* adapter.hasSession(threadId));
      const exit = yield* Effect.exit(adapter.readThread(threadId));
      assert.isTrue(Exit.isFailure(exit));
    }).pipe(Effect.scoped),
  );

  it.effect("lists live sessions and does not expose stopped ones", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS", "ok")]));
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      assert.equal((yield* adapter.listSessions()).length, 1);
      yield* adapter.stopSession(threadId);
      assert.equal((yield* adapter.listSessions()).length, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("reports interactive callbacks as unsupported", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(emitScript([resultLine("SUCCESS", "ok")]));
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- deliberately tests unsupported heterogeneous calls.
      for (const call of [
        adapter.respondToRequest(threadId),
        adapter.respondToUserInput(threadId),
        adapter.rollbackThread(threadId),
      ] as ReadonlyArray<Effect.Effect<unknown, unknown, never>>) {
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- failure shape is the subject under test.
        assert.isTrue(Exit.isFailure(yield* Effect.exit(call)));
      }
    }).pipe(Effect.scoped),
  );
});

const HANGING_MOCK = [
  "process.stdin.resume();",
  'process.stdin.on("data", () => {});',
  "setInterval(() => {}, 1000);",
].join("\n");

const EXIT_WITH_OPEN_PIPE_MOCK = [
  'import { spawn } from "node:child_process";',
  "process.stdin.resume();",
  'process.stdin.on("data", () => {});',
  'process.stdin.on("end", () => {',
  // The grandchild inherits stdout/stderr for one second after its parent
  // exits. Waiting only on exitCode passes; joining the pipe readers wedges.
  '  spawn(process.execPath, ["-e", "setTimeout(() => {}, 1000)"], { stdio: ["ignore", 1, 2] });',
  `  console.log(${JSON.stringify(resultLine("SUCCESS", "parent answered"))});`,
  "  process.exit(0);",
  "});",
].join("\n");

describe("AgyAdapter process lifecycle", () => {
  it.live("atomically rejects a second concurrent turn on the same adapter and thread", () =>
    Effect.gen(function* () {
      const delayedSuccess = [
        "process.stdin.resume();",
        'process.stdin.on("data", () => {});',
        'process.stdin.on("end", () => {',
        `  setTimeout(() => { console.log(${JSON.stringify(
          resultLine("SUCCESS", "winner"),
        )}); process.exit(0); }, 80);`,
        "});",
      ].join("\n");
      const mock = yield* writeMock(delayedSuccess);
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);

      const exits = yield* Effect.all(
        [
          Effect.exit(adapter.sendTurn({ threadId, input: "first", attachments: [] })),
          Effect.exit(adapter.sendTurn({ threadId, input: "second", attachments: [] })),
        ],
        { concurrency: 2 },
      );
      yield* Deferred.await(events.completed);
      yield* Fiber.interrupt(events.fiber);

      assert.equal(exits.filter(Exit.isSuccess).length, 1);
      const failures = exits.filter(Exit.isFailure);
      assert.equal(failures.length, 1);
      assert.include(JSON.stringify(failures[0]), "already has a turn in progress");
      const seen = yield* Ref.get(events.ref);
      assert.equal(seen.filter((event) => event.type === "turn.started").length, 1);
      assert.equal(seen.filter((event) => event.type === "turn.completed").length, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("accepts a final answer after two hours of work", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(
        [
          'import { watch } from "node:fs";',
          "process.stdin.resume();",
          'process.stdin.on("end", () => {',
          '  const watcher = watch(".", (_, name) => {',
          '    if (name !== "finish") return;',
          "    watcher.close();",
          `    console.log(${JSON.stringify(resultLine("SUCCESS", "working...done"))});`,
          "  });",
          `  console.log(${JSON.stringify(stepUpdate("working..."))});`,
          "});",
        ].join("\n"),
      );
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir);
      const events = yield* collectEvents(adapter);
      const turn = yield* Effect.forkChild(
        Effect.exit(adapter.sendTurn({ threadId, input: "long work", attachments: [] })),
      );
      yield* Deferred.await(events.firstDelta);
      yield* TestClock.adjust("2 hours");
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(mock.dir, "finish"), ""));
      assert.isTrue(Exit.isSuccess(yield* Fiber.join(turn)));
      yield* Deferred.await(events.completed);
      yield* Fiber.interrupt(events.fiber);
      const seen = yield* Ref.get(events.ref);
      const completed = seen.filter((event) => event.type === "turn.completed");
      assert.lengthOf(completed, 1);
      assert.include(completed[0]?.payload as object, { state: "completed" });
      assert.equal((yield* adapter.listSessions())[0]?.status, "ready");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("bounds stream drains when a descendant keeps the parent pipes open", () =>
    Effect.gen(function* () {
      const mock = yield* writeMock(EXIT_WITH_OPEN_PIPE_MOCK);
      const { adapter, threadId } = yield* startAdapter(mock.file, mock.dir, {
        drainTimeout: "150 millis",
      });

      const exit = yield* Effect.exit(
        adapter.sendTurn({ threadId, input: "exit with inherited pipes", attachments: [] }),
      );
      assert.isTrue(Exit.isSuccess(exit), "an inherited pipe must preserve the parent's answer");

      const sessions = yield* adapter.listSessions();
      assert.equal(sessions[0]?.status, "ready");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("marks an interrupted turn cancelled rather than failed", () =>
    Effect.gen(function* () {
      const hangingMock = yield* writeMock(
        `console.log(${JSON.stringify(stepUpdate("started"))});\n${HANGING_MOCK}`,
      );
      const { adapter, threadId } = yield* startAdapter(hangingMock.file, hangingMock.dir);
      const events = yield* collectEvents(adapter);

      const turnFiber = yield* Effect.forkChild(
        Effect.exit(adapter.sendTurn({ threadId, input: "long work", attachments: [] })),
      );
      yield* Deferred.await(events.firstDelta);
      yield* adapter.interruptTurn(threadId, undefined as never);
      yield* Fiber.join(turnFiber);
      yield* Deferred.await(events.completed);
      yield* Fiber.interrupt(events.fiber);

      const seen = yield* Ref.get(events.ref);
      const completed = seen.find((event) => event.type === "turn.completed");
      assert.isDefined(
        completed,
        `an interrupted turn must still complete; saw: ${seen.map((event) => event.type).join(", ")}`,
      );
      const payload = completed?.payload as { state: string } | undefined;
      assert.equal(payload?.state, "cancelled");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
