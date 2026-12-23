// oxlint-disable effecttsgo/node-builtin-import -- carried over from the fork's Effect language-service suppression
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AgySettings } from "@d4research/contracts/settings";
import { DEFAULT_MODEL_BY_PROVIDER } from "@d4research/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import { ThreadId } from "@d4research/contracts/baseSchemas";
import { BUILT_IN_DRIVERS } from "../builtInDrivers.ts";
import { AGY_PROMPT_MAX_CHARS, makeAgyAdapter, prepareAgyPrompt } from "./AgyAdapter.ts";

const decodeSettings = Schema.decodeSync(AgySettings);

it.layer(NodeServices.layer)("AgyAdapter", (it) => {
  it.effect("keeps both ends of oversized prompts with an explicit omission marker", () =>
    Effect.sync(() => {
      assert.equal(decodeSettings({}).defaultModel, "default");
      assert.equal(DEFAULT_MODEL_BY_PROVIDER[ProviderDriverKind.make("agy")], "default");
      const input = `HEAD:${"x".repeat(300_000)}:TAIL_SENTINEL`;
      const prepared = prepareAgyPrompt(input);
      assert.equal(prepared.text.length, AGY_PROMPT_MAX_CHARS);
      assert.isAbove(prepared.omittedChars, 0);
      assert.isTrue(prepared.text.startsWith("HEAD:"));
      assert.isTrue(prepared.text.endsWith(":TAIL_SENTINEL"));
      assert.include(prepared.text, `${prepared.omittedChars} characters omitted`);
      assert.deepStrictEqual(prepareAgyPrompt("small prompt"), {
        text: "small prompt",
        omittedChars: 0,
      });
    }),
  );

  it.effect.each(["gemini-test", "default", " DeFaUlT "])(
    "registers AGY and streams a complete mock turn with %s",
    (model) =>
      Effect.gen(function* () {
        assert.include(
          BUILT_IN_DRIVERS.map((driver) => driver.driverKind),
          ProviderDriverKind.make("agy"),
        );

        const tempDir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-agy-adapter-")),
        );
        const mockPath = NodePath.join(tempDir, "mock-agy.mjs");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            mockPath,
            [
              `const args = process.argv.slice(2);
const expected = ${JSON.stringify(model.trim().toLowerCase() === "default" ? [] : ["--model", model])};
const index = args.indexOf("--model");
if (expected.length ? index < 0 || args[index + 1] !== expected[1] : index >= 0) throw new Error("Unexpected model arguments: " + JSON.stringify(args));`,
              'console.log(JSON.stringify({event:"init",conversation_id:"agy-conversation-1"}));',
              'console.log(JSON.stringify({event:"step_update",step_update:{conversation_id:"agy-conversation-1",step_index:2,state:"ACTIVE",step_type:"agent_response",text_delta:"hello from agy"}}));',
              'console.log(JSON.stringify({event:"result",result:{conversation_id:"agy-conversation-1",status:"SUCCESS",response:"hello from agy",usage:{input_tokens:120,output_tokens:30,thinking_tokens:10,cache_read_tokens:20,total_tokens:150}}}));',
            ].join("\n"),
            "utf8",
          ),
        );

        const adapter = yield* makeAgyAdapter(
          decodeSettings({
            binaryPath: process.execPath,
            launchArgs: mockPath,
            defaultModel: "gemini-test",
          }),
        );
        const runtimeEventsRef = yield* Ref.make<
          Array<
            typeof adapter.streamEvents extends Stream.Stream<infer Event, infer _Error, infer _Env>
              ? Event
              : never
          >
        >([]);
        const completed = yield* Deferred.make<void>();
        const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              yield* Ref.update(runtimeEventsRef, (events) => [...events, event]);
              if (event.type === "turn.completed") yield* Deferred.succeed(completed, undefined);
            }),
          ),
          Effect.forkChild,
        );
        const threadId = ThreadId.make("agy-adapter-test");
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("agy"),
          cwd: tempDir,
          runtimeMode: "full-access",
          modelSelection: {
            instanceId: ProviderInstanceId.make("agy"),
            model,
          },
        });
        const turn = yield* adapter.sendTurn({
          threadId,
          input: "hello",
          attachments: [],
        });
        assert.deepStrictEqual(turn.resumeCursor, {
          schemaVersion: 1,
          conversationId: "agy-conversation-1",
        });

        yield* Deferred.await(completed);
        yield* Fiber.interrupt(runtimeEventsFiber);
        const runtimeEvents = yield* Ref.get(runtimeEventsRef);
        assert.include(
          runtimeEvents.map((event) => event.type),
          "content.delta",
        );
        assert.include(
          runtimeEvents.map((event) => event.type),
          "turn.completed",
        );
        const delta = runtimeEvents.find((event) => event.type === "content.delta");
        assert.equal(delta?.payload.delta, "hello from agy");
        const completion = runtimeEvents.find((event) => event.type === "turn.completed");
        assert.deepStrictEqual(completion?.payload.tokenUsage, {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 120,
          outputTokens: 30,
          reasoningTokens: 10,
          cachedInputTokens: 20,
        });
      }).pipe(Effect.scoped),
  );

  /**
   * Regression: the prompt used to ride in argv. A research delegate carries
   * shared memory context and routinely exceeds Linux's 128KB MAX_ARG_STRLEN,
   * so every delegated agy draft died with E2BIG before the model ran — the
   * silent reason agy models were never actually evaluated in a pipeline.
   */
  it.effect("sends an over-argv-limit prompt through without E2BIG", () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-agy-bigprompt-")),
      );
      const mockPath = NodePath.join(tempDir, "mock-agy.mjs");
      // Echoes back how many prompt bytes reached stdin and its tail. Agy's
      // hosted runner silently cuts oversized input, so preserving the final
      // task is as avoiding argv/E2BIG.
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          mockPath,
          [
            'let received = "";',
            'process.stdin.on("data", (chunk) => { received += chunk.toString("utf8"); });',
            'process.stdin.on("end", () => {',
            '  console.log(JSON.stringify({event:"result",result:{conversation_id:"c1",status:"SUCCESS",response:`stdin_chars=${received.length};tail=${received.slice(-64)}`}}));',
            "});",
          ].join("\n"),
          "utf8",
        ),
      );

      const adapter = yield* makeAgyAdapter(
        decodeSettings({
          binaryPath: process.execPath,
          launchArgs: mockPath,
          defaultModel: "gemini-test",
        }),
      );
      const threadId = ThreadId.make("agy-bigprompt-test");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("agy"),
        cwd: tempDir,
        runtimeMode: "full-access",
        modelSelection: {
          instanceId: ProviderInstanceId.make("agy"),
          model: "gemini-test",
        },
      });

      const runtimeEventsRef = yield* Ref.make<ReadonlyArray<{ type: string }>>([]);
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Ref.update(runtimeEventsRef, (events) => [...events, event])),
        Effect.forkChild,
      );
      for (let attempt = 0; attempt < 4; attempt += 1) yield* Effect.yieldNow;

      // Comfortably past MAX_ARG_STRLEN and Agy's silent input cutoff.
      const hugePrompt = `HEAD:${"x".repeat(300_000)}:TAIL_SENTINEL`;
      const prepared = prepareAgyPrompt(hugePrompt);
      yield* adapter.sendTurn({ threadId, input: hugePrompt, attachments: [] });

      for (let attempt = 0; attempt < 40; attempt += 1) yield* Effect.yieldNow;

      const thread = yield* adapter.readThread(threadId);
      const serialized = JSON.stringify(thread);
      assert.include(
        serialized,
        `stdin_chars=${prepared.text.length}`,
        "the bounded prompt must reach the CLI over stdin",
      );
      assert.include(serialized, ":TAIL_SENTINEL", "the final task must survive truncation");
      yield* Fiber.interrupt(runtimeEventsFiber);
      assert.include(
        (yield* Ref.get(runtimeEventsRef)).map((event) => event.type),
        "runtime.warning",
      );
    }).pipe(Effect.scoped),
  );

  /**
   * Regression: ids were a bare in-process counter, so every server restart
   * replayed `agy-turn-1, 2, 3…`. The projector keys persisted rows by these
   * ids, so a new turn appended into a message from a long-dead conversation.
   * Two adapters in one test stand in for two server boots.
   */
  it.effect("issues turn ids that never repeat across adapter instances", () =>
    Effect.gen(function* () {
      const tempDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-agy-ids-")),
      );
      const mockPath = NodePath.join(tempDir, "mock-agy.mjs");
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          mockPath,
          'console.log(JSON.stringify({event:"result",result:{conversation_id:"c1",status:"SUCCESS",response:"ok"}}));',
          "utf8",
        ),
      );

      const settings = decodeSettings({
        binaryPath: process.execPath,
        launchArgs: mockPath,
        defaultModel: "gemini-test",
      });

      // One boot: start a session and take a turn id.
      const bootTurnId = Effect.fn("bootTurnId")(function* (threadName: string) {
        const adapter = yield* makeAgyAdapter(settings);
        const threadId = ThreadId.make(threadName);
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("agy"),
          cwd: tempDir,
          runtimeMode: "full-access",
          modelSelection: {
            instanceId: ProviderInstanceId.make("agy"),
            model: "gemini-test",
          },
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "hi", attachments: [] });
        return String(turn.turnId);
      });

      const first = yield* bootTurnId("agy-ids-boot-1");
      const second = yield* bootTurnId("agy-ids-boot-2");

      assert.notEqual(
        first,
        second,
        "turn ids must not collide across adapter instances (server restarts)",
      );
    }).pipe(Effect.scoped),
  );
});
