// oxlint-disable effecttsgo/node-builtin-import -- Opt-in integration test creates an isolated temporary runtime home.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS } from "@d4research/contracts/settings";
import * as NodeAssert from "node:assert/strict";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Config from "../apps/server/src/config.ts";
import * as Settings from "../apps/server/src/serverSettings.ts";
import * as Secrets from "../apps/server/src/auth/ServerSecretStore.ts";
import * as Client from "../apps/server/src/storm-gate/StormGateClient.ts";
import * as Process from "../apps/server/src/storm-gate/StormGateProcess.ts";
import * as Service from "../apps/server/src/storm-gate/StormGateService.ts";

const command = process.env.STORM_GATE_TEST_COMMAND;
const remoteUrl = process.env.STORM_GATE_TEST_URL;
const credentialsFile = process.env.STORM_GATE_TEST_CREDENTIALS;
async function main() {
  if (!command && !(remoteUrl && credentialsFile))
    throw new Error(
      "Set STORM_GATE_TEST_COMMAND or both STORM_GATE_TEST_URL and STORM_GATE_TEST_CREDENTIALS; use a synthetic-integration namespace only.",
    );
  const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "d4-sg-e2e-"));
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    stormGate: {
      enabled: true,
      command: command ?? "",
      mode: remoteUrl ? ("remote" as const) : ("managed" as const),
      url: remoteUrl ?? "",
      credentialsFile: credentialsFile ?? "",
      namespace: "synthetic-integration",
    },
  };
  const config = Layer.succeed(Config.ServerConfig, {
    stateDir: home,
    secretsDir: NodePath.join(home, "secrets"),
  } as Config.ServerConfig["Service"]);
  const settingsLayer = Layer.succeed(
    Settings.ServerSettingsService,
    Settings.ServerSettingsService.of({
      start: Effect.void,
      ready: Effect.void,
      getSettings: Effect.succeed(settings),
      withSettingsSnapshot: (use) => use(settings),
      updateSettings: () => Effect.die("unused"),
      updateProviderInstance: () => Effect.die("unused"),
      updateProjectMcpServer: () => Effect.die("unused"),
      updateProjectSettingsOverrides: () => Effect.die("unused"),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.succeed(Stream.empty),
    }),
  );
  const layer = Layer.mergeAll(Service.layerAgent, Service.layerHuman).pipe(
    Layer.provideMerge(Client.layer),
    Layer.provideMerge(Process.layer),
    Layer.provide(settingsLayer),
    Layer.provide(Secrets.layer),
    Layer.provide(config),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const run = Effect.gen(function* () {
    const human = yield* Service.StormGateHuman;
    const agent = yield* Service.StormGateAgent;
    const transport = yield* Client.StormGateClient;
    const lifecycle = yield* Process.StormGateProcess;
    yield* Effect.logInfo("Synthetic integration: starting isolated runtime");
    const content = "# Gateway\nThe synthetic gateway port is 8098.\n";
    const saved = yield* human.saveSource(
      { kind: "create", uri: "synthetic:gateway", content, idempotencyKey: "create-1" },
      "test-human-session",
    );
    const page = yield* agent.readSource({ sourceId: saved.source_id });
    NodeAssert.equal(page.revision.content, content);
    NodeAssert.equal((yield* agent.listSources({})).items.length, 1);
    const denied = yield* Effect.result(
      transport.request("agent", "POST", "/ingest", {
        uri: "synthetic:forbidden",
        content,
        idempotency_key: "forbidden",
      }),
    );
    NodeAssert.equal(Result.isFailure(denied) && denied.failure.code, "forbidden");
    const proposal = yield* agent.proposePage({
      sourceId: saved.source_id,
      expectedRevision: saved.revision_id,
      content: content + "Reviewed.\n",
      idempotencyKey: "proposal-1",
    });
    NodeAssert.equal((yield* agent.listProposals({ kind: "page" })).items.length, 1);
    yield* human.resolvePageProposal({ id: proposal.id, action: "accept" }, "test-human-session");
    const updated = yield* agent.readSource({ sourceId: saved.source_id });
    NodeAssert.ok(updated.revision.content?.includes("Reviewed."));
    const memory = yield* agent.proposeMemory({
      revisionId: updated.revision.revision_id,
      text: "Gateway port",
      start: 0,
      end: 9,
      idempotencyKey: "memory-1",
    });
    NodeAssert.equal((yield* agent.listProposals({ kind: "memory" })).items.length, 1);
    yield* human.acceptMemoryProposal(
      {
        id: memory.id,
        entity: "synthetic-gateway",
        attribute: "port",
        value: 8098,
        validFrom: "2026-01-01T00:00:00Z",
        expectedVersion: 0,
        idempotencyKey: "fact-1",
        evidence: { acceptance: "human", note: "Synthetic test approval" },
      },
      "test-human-session",
    );
    NodeAssert.equal(
      (yield* agent.getFact({ entity: "synthetic-gateway", attribute: "port" })).evidence.actor,
      "test-human-session",
    );
    NodeAssert.equal((yield* agent.listRevisions({ sourceId: saved.source_id })).items.length, 2);
    yield* Effect.logInfo("Synthetic integration: edits, approvals, roles and provenance passed");
    for (let attempt = 0; attempt < 60; attempt++) {
      const result = yield* agent.search({ query: "gateway port", mode: "structural" });
      if (result.indexing.complete && result.results.length) {
        NodeAssert.equal(result.results[0]?.source_id, saved.source_id);
        yield* Effect.logInfo("Synthetic integration: indexing and real retrieval passed");
        break;
      }
      if (attempt === 59) return yield* Effect.die("Indexing did not complete within 60 attempts");
      yield* Effect.sleep("1 second");
    }
    yield* lifecycle.stop;
    yield* Effect.logInfo("Synthetic integration: restart and retained data");
    NodeAssert.ok(
      (yield* agent.readSource({ sourceId: saved.source_id })).revision.content?.includes(
        "Reviewed.",
      ),
    );
    yield* lifecycle.stop;
    NodeAssert.equal((yield* lifecycle.status).running, Boolean(remoteUrl));
  }).pipe(Effect.provide(layer), Effect.scoped, Effect.timeout("180 seconds"));
  try {
    await Effect.runPromise(run);
  } finally {
    // Retain the isolated runtime for diagnosis; it contains synthetic data only.
    await NodeFSP.writeFile(
      NodePath.join(home, "integration-finished"),
      "Synthetic integration stopped.\n",
    );
  }
}
await main();
