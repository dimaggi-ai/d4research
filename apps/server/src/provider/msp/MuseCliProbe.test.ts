import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
/** Opt-in authenticated CLI probe: T3_MUSE_MSP_PROBE=1 vp test run MuseCliProbe.
 * Scratch workspaces keep real CLI session logs outside the repository. */
// oxlint-disable effecttsgo/node-builtin-import -- carried over from the fork's Effect language-service suppression
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, assert } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ProviderRuntimeEvent } from "@d4research/contracts/providerRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe } from "vite-plus/test";
import { ServerConfig } from "../../config.ts";
import * as McpProviderSessions from "@d4research/provider-core/server/McpProviderSessions";
import { makeMuseTextGeneration } from "../../textGeneration/MuseTextGeneration.ts";
import { makeMuseAdapter } from "../Layers/MuseAdapter.ts";
import { checkMuseProviderStatus } from "../Layers/MuseProvider.ts";

const settings = {
  enabled: true,
  binaryPath: process.env.T3_MUSE_BINARY ?? "muse",
  model: "",
  disableSandbox: false,
  sandboxNetwork: "",
  customModels: [],
} as const;

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "muse-cli-probe-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(McpProviderSessions.layer),
);

const museSessionsRoot = NodePath.join(NodeOS.homedir(), ".local", "share", "muse", "sessions");
const listSessionLogs = (dir: string, out: Array<string> = []): Array<string> => {
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) listSessionLogs(full, out);
    else if (entry.name === "session.jsonl") out.push(full);
  }
  return out;
};

const scratchWorkspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "muse-cli-probe-" });
});

describe.runIf(process.env.T3_MUSE_MSP_PROBE === "1")("Muse CLI probe", () => {
  it.layer(layer)("real muse serve", (it) => {
    // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opt-in real CLI inference awaits protocol events and retains its bounded network deadline.
    it.effect(
      "status check reports a signed-in install with a model catalog",
      () =>
        Effect.gen(function* () {
          const snapshot = yield* checkMuseProviderStatus(settings);
          assert.equal(snapshot.status, "ready", snapshot.message);
          assert.equal(snapshot.auth.status, "authenticated");
          assert.isAtLeast(snapshot.models.length, 1);
          assert.isTrue(snapshot.models.some((model) => model.isDefault));
        }),
      60_000,
    );

    // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opt-in real CLI inference awaits protocol events and retains its bounded network deadline.
    it.effect(
      "completes a real turn with streamed assistant text",
      () =>
        Effect.gen(function* () {
          const cwd = yield* scratchWorkspace;
          const adapter = yield* makeMuseAdapter(settings);
          const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
          const events: ProviderRuntimeEvent[] = [];
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) => {
              events.push(event);
              return Queue.offer(queue, event);
            }),
            Effect.forkScoped({ startImmediately: true }),
          );
          const threadId = ThreadId.make("muse-cli-probe");
          yield* adapter.startSession({ threadId, cwd, runtimeMode: "approval-required" });
          const sent = yield* adapter.sendTurn({
            threadId,
            input: "Reply with exactly the word PONG and nothing else.",
          });
          assert.equal(sent.turnId[14], "7");
          let event = yield* Queue.take(queue);
          while (event.type !== "turn.completed") event = yield* Queue.take(queue);
          const completed = event;
          assert.equal(
            completed.payload.state,
            "completed",
            completed.payload.state === "failed" ? completed.payload.errorMessage : undefined,
          );
          const text = events
            .filter((event) => event.type === "content.delta")
            .map((event) => (event.type === "content.delta" ? event.payload.delta : ""))
            .join("");
          assert.include(text, "PONG");
          assert.isTrue(events.some((event) => event.type === "thread.started"));
          yield* adapter.stopAll();
        }),
      120_000,
    );

    // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opt-in real CLI inference awaits protocol events and retains its bounded network deadline.
    it.effect(
      "starts a session with the t3-code MCP server configured (sessionMcp capability)",
      () =>
        Effect.gen(function* () {
          const cwd = yield* scratchWorkspace;
          const adapter = yield* makeMuseAdapter(settings);
          const events: ProviderRuntimeEvent[] = [];
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) => Effect.sync(() => void events.push(event))),
            Effect.forkScoped({ startImmediately: true }),
          );
          const threadId = ThreadId.make("muse-cli-probe-mcp");
          yield* (yield* McpProviderSessions.McpProviderSessions).set({
            browserToolsAvailable: true,
            environmentId: EnvironmentId.make("probe"),
            threadId,
            providerSessionId: "probe-session",
            providerInstanceId: ProviderInstanceId.make("muse"),
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer probe",
            capabilities: new Set(["preview"]),
          });
          yield* Effect.addFinalizer(() =>
            McpProviderSessions.McpProviderSessions.use((sessions) => sessions.clear(threadId)),
          );
          const started = yield* adapter.startSession({
            threadId,
            cwd,
            runtimeMode: "approval-required",
          });
          assert.isDefined(started.resumeCursor);
          assert.isFalse(
            events.some(
              (event) =>
                event.type === "runtime.warning" && event.payload.message.includes("sessionMcp"),
            ),
          );
          yield* adapter.stopAll();
        }),
      60_000,
    );

    // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opt-in real CLI inference awaits protocol events and retains its bounded network deadline.
    it.effect(
      "switches to plan posture and back without losing the session",
      () =>
        Effect.gen(function* () {
          const cwd = yield* scratchWorkspace;
          const adapter = yield* makeMuseAdapter(settings);
          const queue = yield* Queue.unbounded<ProviderRuntimeEvent>();
          yield* adapter.streamEvents.pipe(
            Stream.runForEach((event) => Queue.offer(queue, event)),
            Effect.forkScoped({ startImmediately: true }),
          );
          const take = <T extends ProviderRuntimeEvent["type"]>(type: T) =>
            Effect.gen(function* () {
              while (true) {
                const event = yield* Queue.take(queue);
                if (event.type === type) return event as Extract<ProviderRuntimeEvent, { type: T }>;
              }
            });
          const threadId = ThreadId.make("muse-cli-probe-plan");
          yield* adapter.startSession({ threadId, cwd, runtimeMode: "approval-required" });
          // The respawn and same-session resume inside sendTurn must succeed
          // for the turn to complete; a failed resume surfaces as a turn error.
          yield* adapter.sendTurn({
            threadId,
            input: "Reply with exactly the word PLAN.",
            interactionMode: "plan",
          });
          assert.equal((yield* take("turn.completed")).payload.state, "completed");
          yield* adapter.sendTurn({
            threadId,
            input: "Reply with exactly the word BACK.",
            interactionMode: "default",
          });
          assert.equal((yield* take("turn.completed")).payload.state, "completed");
          yield* adapter.stopAll();
        }),
      240_000,
    );

    // oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opt-in real CLI inference awaits protocol events and retains its bounded network deadline.
    it.effect(
      "text generation returns structured JSON without leaking history",
      () =>
        Effect.gen(function* () {
          const cwd = yield* scratchWorkspace;
          const generation = yield* makeMuseTextGeneration(settings);
          const logsBefore = new Set(
            NodeFS.existsSync(museSessionsRoot) ? listSessionLogs(museSessionsRoot) : [],
          );
          const result = yield* generation.generateThreadTitle({
            cwd,
            modelSelection: { instanceId: ProviderInstanceId.make("muse"), model: "default" },
            message: "Add a Muse provider driver that speaks MSP over stdio",
          });
          assert.isString(result.title);
          assert.isAbove(result.title.length, 0);
          // The generation session must leave no log behind: any session
          // log that appears during this generation is a leak. Snapshot by
          // path, since live stores also hold unrelated sessions.
          const after = NodeFS.existsSync(museSessionsRoot)
            ? listSessionLogs(museSessionsRoot)
            : [];
          const leaked = after.filter((path) => !logsBefore.has(path));
          assert.deepEqual(leaked, []);
        }),
      120_000,
    );
  });
});
