import { describe, expect, it } from "vite-plus/test";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- run actual bounded Git and node test processes in a disposable fixture.
import * as NodeChildProcess from "node:child_process";
import { D4AgentStore, type StoredState } from "../../../d4Agent/D4AgentStore.ts";
import { taskScopeHash } from "../../../d4Agent/brainScope.ts";
import { pipelineFingerprint } from "../../../d4Agent/PipelineCatalog.ts";
import { nanoWatchPrompt } from "@d4research/shared/devPipeline";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import {
  DEFAULT_SERVER_SETTINGS,
  RESEARCH_DELEGATION_BUDGET_PER_TURN,
  RESEARCH_STEP_VISIT_LIMIT,
} from "@d4research/contracts/settings";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  TurnId,
  EventId,
} from "@d4research/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ServerProvider } from "@d4research/contracts/server";
import {
  RESEARCH_RETAINED_RUN_LIMIT,
  ResearchDelegationBudget,
  ResearchDelegationBudgetLive,
} from "./budget.ts";
import * as Cause from "effect/Cause";
import {
  type DelegateThreadSnapshot,
  buildDelegateThreadId,
  DELEGATE_RUNTIME_MODE,
  delegateApprovalDecision,
  extractAssistantText,
  findPipelinePromptFile,
  listPipelinePromptFiles,
  isColdStartProne,
  isTimeoutCause,
  makeResearchDelegateHandler,
  parseDelegateTarget,
  runBoundedDelegation,
  resolveAuthoredPipelineFallbackTargets,
  resolveDelegateTarget,
  settleDelegateThread,
} from "./handlers.ts";
import {
  buildResumeNote,
  readResearchLedger,
  readRunArtifact,
  recordDelegationOutcome,
  researchRunDirectory,
} from "./runArtifacts.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ResearchDelegateError } from "./tools.ts";
import * as ServerConfig from "../../../config.ts";
import {
  ProjectionStoreV2,
  ProjectionStoreThreadNotFoundError,
} from "../../../orchestration-v2/ProjectionStore.ts";
import { ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import * as DateTime from "effect/DateTime";
import { OrchestrationV2AppThread } from "@d4research/contracts/orchestrationV2";
type ProjectionThreadCheckpointContext = {
  threadId: ThreadId;
  projectId: ProjectId;
  workspaceRoot: string;
  worktreePath: string | null;
  checkpoints: ReadonlyArray<unknown>;
};
import { ProviderAdapterRegistryV2 as ProviderAdapterRegistry } from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import { makeLegacyAdapterV2 } from "../../../provider/Layers/LegacyAdapterV2.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";

describe("delegate session isolation", () => {
  it("uses unique thread ids even when parallel calls share one clock tick", () => {
    const first = buildDelegateThreadId(1_000, "delegate-a");
    const second = buildDelegateThreadId(1_000, "delegate-b");
    expect(first).not.toBe(second);
  });

  it("keeps adviser sessions permission-gated", () => {
    expect(DELEGATE_RUNTIME_MODE).toBe("approval-required");
  });

  it("declines every unvalidated headless approval request", () => {
    expect(delegateApprovalDecision("file_read_approval")).toBe("decline");
    expect(delegateApprovalDecision("exec_command_approval")).toBe("decline");
    expect(delegateApprovalDecision("file_change_approval")).toBe("decline");
    expect(delegateApprovalDecision("unknown")).toBe("decline");
  });
});

describe("pipeline prompt-file lookup", () => {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    research: {
      ...DEFAULT_SERVER_SETTINGS.research,
      scenarios: [
        {
          name: "shared",
          pipelinePrompt: "research",
          promptFiles: [
            { name: "rules.md", content: "research rules" },
            { name: "research-only.md", content: "research only" },
          ],
        },
      ],
    },
    dev: {
      scenarios: [
        {
          name: "shared",
          pipelinePrompt: "dev",
          promptFiles: [{ name: "rules.md", content: "dev rules" }],
        },
      ],
      activeScenario: "shared",
    },
  };

  it("keeps same-named research and dev files in separate namespaces", () => {
    expect(
      findPipelinePromptFile(settings, {
        pipelineKind: "research",
        scenario: "shared",
        promptFileName: "rules.md",
      })?.content,
    ).toBe("research rules");
    expect(
      findPipelinePromptFile(settings, {
        pipelineKind: "dev",
        scenario: "shared",
        promptFileName: "rules.md",
      })?.content,
    ).toBe("dev rules");
  });

  it("does not leak a research attachment into a dev delegation", () => {
    expect(
      findPipelinePromptFile(settings, {
        pipelineKind: "dev",
        scenario: "shared",
        promptFileName: "research-only.md",
      }),
    ).toBeNull();
  });

  it("does not fall through to a different scenario's prompt files", () => {
    const withAnotherDevScenario = {
      ...settings,
      dev: {
        ...settings.dev,
        scenarios: [
          ...settings.dev.scenarios,
          {
            name: "other",
            pipelinePrompt: "other",
            promptFiles: [{ name: "other-only.md", content: "must stay scoped" }],
          },
        ],
      },
    };
    expect(
      findPipelinePromptFile(withAnotherDevScenario, {
        pipelineKind: "dev",
        scenario: "shared",
        promptFileName: "other-only.md",
      }),
    ).toBeNull();
    expect(
      findPipelinePromptFile(withAnotherDevScenario, {
        pipelineKind: "dev",
        scenario: "other",
        promptFileName: "other-only.md",
      })?.content,
    ).toBe("must stay scoped");
  });

  it("resolves an unknown scenario to nothing instead of every scenario", () => {
    const withAnotherResearchScenario = {
      ...settings,
      research: {
        ...settings.research,
        scenarios: [
          ...settings.research.scenarios,
          {
            name: "audit",
            pipelinePrompt: "audit",
            promptFiles: [{ name: "audit-only.md", content: "must stay scoped" }],
          },
        ],
      },
    };
    expect(
      findPipelinePromptFile(withAnotherResearchScenario, {
        pipelineKind: "research",
        scenario: "no-such-scenario",
        promptFileName: "audit-only.md",
      }),
    ).toBeNull();
    expect(
      listPipelinePromptFiles(withAnotherResearchScenario, "research", "no-such-scenario"),
    ).toEqual([]);
  });

  it("reads pre-scenario research files only while no scenario is configured", () => {
    const legacy = {
      ...DEFAULT_SERVER_SETTINGS,
      research: {
        ...DEFAULT_SERVER_SETTINGS.research,
        scenarios: [],
        promptFiles: [{ name: "legacy.md", content: "legacy rules" }],
      },
    };
    // Un-migrated: the top-level list *is* the synthetic `default` scenario.
    expect(
      findPipelinePromptFile(legacy, {
        pipelineKind: "research",
        scenario: "default",
        promptFileName: "legacy.md",
      })?.content,
    ).toBe("legacy rules");
    // Migrated: the settings panel copied them into a real scenario, so the
    // stale top-level list must no longer widen every scenario's reach.
    const migrated = {
      ...legacy,
      research: { ...legacy.research, scenarios: settings.research.scenarios },
    };
    expect(
      findPipelinePromptFile(migrated, {
        pipelineKind: "research",
        scenario: "shared",
        promptFileName: "legacy.md",
      }),
    ).toBeNull();
  });
});

describe("research delegate handler", () => {
  it("uses the exact production flow with a gated workspace-scoped adviser session", async () => {
    await Effect.gen(function* () {
      const started = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([]);
      const sent = yield* Ref.make<ReadonlyArray<string>>([]);
      const stopped = yield* Ref.make<ReadonlyArray<string>>([]);
      const failStart = yield* Ref.make(false);
      const failWarmup = yield* Ref.make(false);
      const failApprovalResponse = yield* Ref.make(false);
      const failUserInputResponse = yield* Ref.make(false);
      const warmupBusyReads = yield* Ref.make(0);
      const activeDelegateThreadId = yield* Ref.make<string | null>(null);
      const approvalDecision = yield* Deferred.make<string>();
      const userInputAnswers = yield* Deferred.make<Record<string, unknown>>();
      const runtimeEvents = yield* PubSub.unbounded<never>();
      const delegateTurns = yield* Ref.make<ReadonlyArray<{ id: TurnId; items: unknown[] }>>([]);
      const instanceId = ProviderInstanceId.make("codex");
      const provider = ProviderDriverKind.make("codex");
      const providerSnapshot = {
        instanceId,
        driver: provider,
        enabled: true,
        installed: true,
        version: "test",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-08-08T00:00:00.000Z",
        models: [
          {
            slug: "gpt-5.6-sol",
            name: "GPT-5.6-Sol",
            isCustom: false,
            capabilities: null,
          },
          {
            slug: "glm-5.2:cloud",
            name: "GLM 5.2 Cloud",
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      } satisfies ServerProvider;
      const adapter = {
        provider,
        capabilities: { sessionModelSwitch: "in-session" as const },
        startSession: (input: Record<string, unknown>) =>
          Effect.gen(function* () {
            yield* Ref.update(started, (all) => [...all, input]);
            if (yield* Ref.get(failStart)) return yield* Effect.die("start exploded");
            yield* Ref.set(activeDelegateThreadId, String(input.threadId));
            return {
              provider,
              providerInstanceId: instanceId,
              threadId: input.threadId,
              cwd: input.cwd,
              runtimeMode: input.runtimeMode,
              status: "ready",
              model: "gpt-5.6-sol",
              createdAt: "2026-08-08T00:00:00.000Z",
              updatedAt: "2026-08-08T00:00:00.000Z",
            };
          }),
        sendTurn: (input: { threadId: string; input?: string }) =>
          Effect.gen(function* () {
            if (input.input === "Reply with the single word: OK" && (yield* Ref.get(failWarmup))) {
              return yield* Effect.die("warm-up transport failed");
            }
            if (input.input !== "Reply with the single word: OK") {
              const warmupStillBusy = (yield* Ref.get(warmupBusyReads)) > 0;
              if (warmupStillBusy) return yield* Effect.die("real turn overlapped warm-up");
            }
            yield* Ref.update(sent, (all) => [...all, input.input ?? ""]);
            yield* PubSub.publish(runtimeEvents, {
              type: "request.opened",
              provider,
              eventId: EventId.make("request"),
              createdAt: "2026-08-08T00:00:00Z",
              threadId: input.threadId,
              requestId: "delegate-read-request",
              payload: { requestType: "file_read_approval", detail: "read the workspace" },
            } as never);
            if (yield* Ref.get(failApprovalResponse)) return yield* Effect.never;
            yield* Deferred.await(approvalDecision);
            yield* PubSub.publish(runtimeEvents, {
              type: "user-input.requested",
              provider,
              eventId: EventId.make("request"),
              createdAt: "2026-08-08T00:00:00Z",
              threadId: input.threadId,
              requestId: "delegate-question",
              payload: { questions: [] },
            } as never);
            if (yield* Ref.get(failUserInputResponse)) return yield* Effect.never;
            yield* Deferred.await(userInputAnswers);
            const id = TurnId.make(`delegate-turn-${(yield* Ref.get(delegateTurns)).length}`);
            yield* Ref.update(delegateTurns, (turns) => [
              ...turns,
              { id, items: [{ text: "review verdict: PASS" }] },
            ]);
            if (input.input === "Reply with the single word: OK") {
              yield* Ref.set(warmupBusyReads, 0);
            }
            const eventBase = {
              eventId: EventId.make("answer"),
              provider,
              threadId: input.threadId,
              createdAt: "2026-08-08T00:00:00Z",
            };
            yield* PubSub.publish(runtimeEvents, {
              ...eventBase,
              type: "content.delta",
              payload: { streamKind: "assistant_text", delta: "review verdict: PASS" },
            } as never);
            yield* PubSub.publish(runtimeEvents, {
              ...eventBase,
              type: "turn.completed",
              payload: { state: "completed" },
            } as never);
            return { threadId: input.threadId, turnId: id };
          }),
        readThread: (threadId: string) =>
          Ref.get(delegateTurns).pipe(Effect.map((turns) => ({ threadId, turns }))),
        listSessions: () =>
          Effect.all([
            Ref.getAndUpdate(warmupBusyReads, (reads) => Math.max(0, reads - 1)),
            Ref.get(activeDelegateThreadId),
          ]).pipe(
            Effect.map(([reads, activeThreadId]) =>
              reads > 0
                ? [
                    {
                      threadId: activeThreadId,
                      status: "running",
                    },
                  ]
                : [],
            ),
          ),
        stopSession: (threadId: string) => Ref.update(stopped, (all) => [...all, String(threadId)]),
        interruptTurn: () => Effect.void,
        respondToRequest: (_threadId: string, _requestId: string, decision: string) =>
          Effect.gen(function* () {
            if (yield* Ref.get(failApprovalResponse)) {
              return yield* Effect.die("approval response transport failed");
            }
            yield* Deferred.succeed(approvalDecision, decision);
          }),
        respondToUserInput: (
          _threadId: string,
          _requestId: string,
          answers: Record<string, unknown>,
        ) =>
          Effect.gen(function* () {
            if (yield* Ref.get(failUserInputResponse)) {
              return yield* Effect.die("user-input response transport failed");
            }
            yield* Deferred.succeed(userInputAnswers, answers);
          }),
        hasSession: () => Effect.succeed(true),
        rollbackThread: (threadId: string) =>
          Ref.get(delegateTurns).pipe(Effect.map((turns) => ({ threadId, turns }))),
        stopAll: () => Effect.void,
        streamEvents: Stream.fromPubSub(runtimeEvents),
      } as never;
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        dev: {
          scenarios: [
            {
              name: "review",
              pipelinePrompt: "review",
              promptFiles: [{ name: "rules.md", content: "CHECK THE BOUNDARY" }],
            },
          ],
          activeScenario: "review",
        },
      };
      const settingsRef = yield* Ref.make(settings);
      const settingsLayer = Layer.succeed(
        ServerSettingsService,
        ServerSettingsService.of({
          start: Effect.void,
          ready: Effect.void,
          getSettings: Ref.get(settingsRef),
          updateSettings: () => Effect.die("unused"),
          updateProviderInstance: () => Effect.die("unused"),
          updateProjectMcpServer: () => Effect.die("unused"),
          updateProjectSettingsOverrides: () => Effect.die("unused"),
          withSettingsSnapshot: () => Effect.die("unused"),
          streamChanges: Stream.empty,
          subscribeChanges: Effect.succeed(Stream.empty),
        }),
      );
      const registryLayer = Layer.succeed(
        ProviderAdapterRegistry,
        ProviderAdapterRegistry.of({
          get: () =>
            Effect.succeed(
              makeLegacyAdapterV2(adapter, instanceId, { resolveAttachmentPath: () => null }),
            ),

          list: () => Effect.succeed([instanceId]),
        }),
      );
      const notesWorkspace = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "notes-handler-",
      });
      const orchestratorContext: ProjectionThreadCheckpointContext = {
        threadId: ThreadId.make("orchestrator-thread"),
        projectId: ProjectId.make("project"),
        workspaceRoot: notesWorkspace,
        worktreePath: "/workspace/project/.worktrees/task",
        checkpoints: [],
      };
      const orchestratorContextRef = yield* Ref.make<
        Option.Option<ProjectionThreadCheckpointContext>
      >(Option.some(orchestratorContext));
      const projectionLayer = Layer.mergeAll(
        Layer.mock(ProjectionStoreV2)({
          getThread: () =>
            Ref.get(orchestratorContextRef).pipe(
              Effect.flatMap((value) =>
                Option.isSome(value)
                  ? Effect.succeed(
                      OrchestrationV2AppThread.make({
                        id: value.value.threadId,
                        projectId: value.value.projectId,
                        title: "Project",
                        providerInstanceId: instanceId,
                        modelSelection: { instanceId, model: "gpt-5.6-sol" },
                        runtimeMode: "approval-required",
                        interactionMode: "default",
                        branch: null,
                        worktreePath: value.value.worktreePath,
                        activeProviderThreadId: null,
                        lineage: {
                          parentThreadId: null,
                          relationshipToParent: null,
                          rootThreadId: value.value.threadId,
                        },
                        forkedFrom: null,
                        createdBy: "user",
                        creationSource: "web",
                        createdAt: DateTime.makeUnsafe("2026-08-08T00:00:00Z"),
                        updatedAt: DateTime.makeUnsafe("2026-08-08T00:00:00Z"),
                        archivedAt: null,
                        settledOverride: null,
                        settledAt: null,
                        lastVisitedAt: null,
                        deletedAt: null,
                      }),
                    )
                  : Effect.fail(
                      new ProjectionStoreThreadNotFoundError({
                        threadId: ThreadId.make("missing"),
                      }),
                    ),
              ),
            ),
        }),
        Layer.mock(ProjectStoreV2)({
          getShell: (projectId) =>
            Effect.succeed(
              Option.some({
                id: projectId,
                title: "Project A",
                workspaceRoot: notesWorkspace,
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-08-08T00:00:00.000Z",
                updatedAt: "2026-08-08T00:00:00.000Z",
              }),
            ),
        }),
      );
      const invocation = {
        environmentId: EnvironmentId.make("environment"),
        capabilities: new Set(["research"] as const),
        issuedAt: 0,
        thread: {
          threadId: ThreadId.make("orchestrator-thread"),
          providerSessionId: "provider-session",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        },
        client: undefined,
        requestNamespace: "provider-session",
      };
      const fileSystem = yield* FileSystem.FileSystem;
      const configBaseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "delegate-handler-test-",
      });
      const configLayer = ServerConfig.layerTest(process.cwd(), configBaseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const layer = Layer.mergeAll(
        settingsLayer,
        registryLayer,
        ProviderRegistryMock.layer([providerSnapshot]),
        projectionLayer,
        ResearchDelegationBudgetLive,
        NodeServices.layer,
        NodeCrypto.layer,
        FetchHttpClient.layer,
        configLayer,
      );

      const unauthorized = yield* makeResearchDelegateHandler({ pollDelay: Effect.void })({
        target: "codex:gpt-5.6-sol",
        prompt: "This must be rejected before any delegate work starts.",
        pipelineKind: "dev",
        scenario: "review",
        step: "authorization-check",
        visit: 1,
      }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...invocation,
          capabilities: new Set<McpInvocationContext.McpCapability>(),
        }),
        Effect.provide(layer),
        Effect.map(() => ({ _tag: "Right" as const })),
        Effect.catch((left) => Effect.succeed({ _tag: "Left" as const, left })),
      );
      expect(unauthorized).toMatchObject({
        _tag: "Left",
        left: { failureKind: "authorization" },
      });
      expect(yield* Ref.get(started)).toEqual([]);

      // A prompt file with no scenario must fail closed. Searching every
      // scenario instead would inline attachments this run has no claim to.
      const unscoped = yield* makeResearchDelegateHandler({ pollDelay: Effect.void })({
        target: "codex:gpt-5.6-sol",
        prompt: "Review the change.",
        promptFileName: "rules.md",
        pipelineKind: "dev",
        step: "scope-check",
        visit: 1,
      }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provide(layer),
        Effect.map(() => ({ _tag: "Right" as const })),
        Effect.catch((left) => Effect.succeed({ _tag: "Left" as const, left })),
      );
      expect(unscoped).toMatchObject({
        _tag: "Left",
        left: { detail: expect.stringContaining("needs the scenario it is attached to") },
      });
      expect(yield* Ref.get(started)).toEqual([]);
      expect(yield* Ref.get(sent)).toEqual([]);

      const result = yield* makeResearchDelegateHandler({ pollDelay: Effect.void })({
        target: "codex:gpt-5.6-sol",
        prompt: "Review the change.",
        promptFileName: "rules.md",
        pipelineKind: "dev",
        scenario: "review",
        step: "3",
        visit: 1,
      }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provide(layer),
      );

      expect(result).toMatchObject({
        target: "codex:gpt-5.6-sol",
        step: "3",
        visit: 1,
        text: "review verdict: PASS",
        truncated: false,
        remainingBudget: RESEARCH_DELEGATION_BUDGET_PER_TURN - 1,
      });
      expect(yield* Ref.get(started)).toEqual([
        expect.objectContaining({
          runtimeMode: "approval-required",
          cwd: "/workspace/project/.worktrees/task",
          modelSelection: { instanceId, model: "gpt-5.6-sol" },
        }),
      ]);
      expect(yield* Ref.get(sent)).toEqual([
        "--- PROMPT FILE: rules.md ---\nCHECK THE BOUNDARY\n\nReview the change.",
      ]);
      expect(yield* Ref.get(stopped)).toHaveLength(1);
      expect(yield* Deferred.await(approvalDecision)).toBe("decline");
      expect(yield* Deferred.await(userInputAnswers)).toEqual({});

      const cloudResult = yield* makeResearchDelegateHandler({ pollDelay: Effect.void })({
        target: "codex:glm-5.2:cloud",
        prompt: "Review after the cold start.",
        pipelineKind: "dev",
        scenario: "review",
        step: "3b",
        visit: 1,
      }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provide(layer),
      );
      expect(cloudResult.text).toBe("review verdict: PASS");
      expect((yield* Ref.get(sent)).slice(-2)).toEqual([
        "Reply with the single word: OK",
        "Review after the cold start.",
      ]);
      expect(yield* Ref.get(warmupBusyReads)).toBe(0);
      expect(yield* Ref.get(stopped)).toHaveLength(2);

      // A warm-up failure must not be swallowed. Sending the real prompt into
      // the same possibly-running session could overlap turns and return the
      // warm-up answer as the pipeline result; fail so the caller can fallback.
      yield* Ref.set(failWarmup, true);
      const sentBeforeFailedWarmup = (yield* Ref.get(sent)).length;
      const failedWarmup = yield* Effect.exit(
        makeResearchDelegateHandler({ pollDelay: Effect.void })({
          target: "codex:glm-5.2:cloud",
          prompt: "must never be sent after a failed warm-up",
          pipelineKind: "dev",
          scenario: "review",
          step: "3c",
          visit: 1,
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provide(layer),
        ),
      );
      expect(failedWarmup._tag).toBe("Failure");
      expect((yield* Ref.get(sent)).slice(sentBeforeFailedWarmup)).toEqual([]);
      expect(yield* Ref.get(stopped)).toHaveLength(3);
      yield* Ref.set(failWarmup, false);

      // Cleanup wraps the whole delegate lifecycle, not merely the final turn.
      // A failed start must still stop the synthetic session and unsubscribe
      // its hot approval stream instead of leaking a headless delegate.
      yield* Ref.set(failStart, true);
      const failedStart = yield* Effect.exit(
        makeResearchDelegateHandler({ pollDelay: Effect.void })({
          target: "codex:gpt-5.6-sol",
          prompt: "This turn must not start.",
          pipelineKind: "dev",
          scenario: "review",
          step: "4",
          visit: 1,
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provide(layer),
        ),
      );
      expect(failedStart._tag).toBe("Failure");
      expect(yield* Ref.get(stopped)).toHaveLength(4);

      yield* Ref.set(failStart, false);
      yield* Ref.set(settingsRef, settings);
      yield* Ref.set(failApprovalResponse, true);
      const failedApproval = yield* Effect.exit(
        makeResearchDelegateHandler({ pollDelay: Effect.void })({
          target: "codex:gpt-5.6-sol",
          prompt: "trigger an approval",
          pipelineKind: "dev",
          scenario: "review",
          step: "approval-failure",
          visit: 1,
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provide(layer),
          Effect.timeout(2_000),
        ),
      );
      expect(failedApproval._tag).toBe("Failure");
      if (failedApproval._tag === "Failure") {
        const failure = Cause.findErrorOption(failedApproval.cause);
        expect(Option.isSome(failure)).toBe(true);
        if (Option.isSome(failure)) {
          expect(failure.value).toMatchObject({
            _tag: "ResearchDelegateError",
            detail: expect.stringContaining("approval response transport failed"),
          });
        }
      }
      expect(yield* Ref.get(stopped)).toHaveLength(5);

      yield* Ref.set(failApprovalResponse, false);
      yield* Ref.set(failUserInputResponse, true);
      const failedUserInput = yield* Effect.exit(
        makeResearchDelegateHandler({ pollDelay: Effect.void })({
          target: "codex:gpt-5.6-sol",
          prompt: "trigger a user-input request",
          pipelineKind: "dev",
          scenario: "review",
          step: "user-input-failure",
          visit: 1,
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provide(layer),
          Effect.timeout(2_000),
        ),
      );
      expect(failedUserInput._tag).toBe("Failure");
      if (failedUserInput._tag === "Failure") {
        const failure = Cause.findErrorOption(failedUserInput.cause);
        expect(Option.isSome(failure)).toBe(true);
        if (Option.isSome(failure)) {
          expect(failure.value).toMatchObject({
            _tag: "ResearchDelegateError",
            detail: expect.stringContaining("user-input response transport failed"),
          });
        }
      }
      expect(yield* Ref.get(stopped)).toHaveLength(6);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });
});

/**
 * One adapter + layer for the inline-delegation contract tests. Built once per
 * test so the budget Ref is shared exactly as the server runtime shares it
 * between the MCP toolkit and the orchestration reactor.
 */
interface InlineDelegationHarnessOptions {
  readonly scenario?: { name: string; pipelinePrompt: string; promptFiles: never[] };
  readonly answer?: () => string;
  /** Gives the orchestrator thread a project, so pipeline delegations record artifacts. */
  readonly workspaceRoot?: string;
  readonly records?: {
    readonly nodes?: readonly unknown[];
    readonly turnItems?: readonly unknown[];
    readonly runs: ReadonlyArray<unknown>;
    readonly messages: ReadonlyArray<unknown>;
  };
  /** Makes every delegate turn fail instead of answering. */
  readonly failTurns?: boolean;
  readonly failNextTurn?: () => boolean;
  readonly failAfterOutput?: boolean;
}

const makeInlineDelegationHarness = Effect.fnUntraced(function* (
  options: InlineDelegationHarnessOptions = {},
) {
  const instanceId = ProviderInstanceId.make("codex");
  const provider = ProviderDriverKind.make("codex");
  const providerSnapshot = {
    instanceId,
    driver: provider,
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-08T00:00:00.000Z",
    models: ["gpt-5.6-sol", "gpt-6.3-astra"].map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: null,
    })),
    usageLimits: {
      checkedAt: "2026-08-08T00:00:00.000Z",
      windows: [],
      unavailable: { reason: "unsupported" },
    },
    slashCommands: [],
    skills: [],
  } satisfies ServerProvider;
  const runtimeEvents = yield* PubSub.unbounded<never>();
  const fileSystem = yield* FileSystem.FileSystem;
  const configBaseDir = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "inline-delegation-test-",
  });
  const turns = yield* Ref.make<ReadonlyArray<{ items: ReadonlyArray<unknown> }>>([]);
  const sentAttachments = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const sentText = yield* Ref.make("");
  const adapter = {
    provider,
    capabilities: { sessionModelSwitch: "in-session" },
    startSession: (input: { threadId: ThreadId }) => Effect.succeed({ threadId: input.threadId }),
    streamEvents: Stream.fromPubSub(runtimeEvents),
    sendTurn: (sendInput: {
      readonly threadId: ThreadId;
      readonly input?: string | undefined;
      readonly attachments?: ReadonlyArray<unknown>;
    }) =>
      options.failTurns === true || options.failNextTurn?.()
        ? Effect.die("delegate session crashed")
        : Ref.set(sentAttachments, sendInput.attachments ?? []).pipe(
            Effect.andThen(Ref.set(sentText, sendInput.input ?? "")),
            Effect.andThen(
              Ref.update(turns, (all) => [
                ...all,
                { items: [{ text: options.answer?.() ?? "delegate answer" }] },
              ]),
            ),
            Effect.andThen(
              PubSub.publish(runtimeEvents, {
                eventId: EventId.make("answer"),
                provider,
                threadId: sendInput.threadId,
                createdAt: "2026-08-08T00:00:00Z",
                type: "content.delta",
                payload: {
                  streamKind: "assistant_text",
                  delta: options.answer?.() ?? "delegate answer",
                },
              } as never),
            ),
            Effect.andThen(
              PubSub.publish(runtimeEvents, {
                eventId: EventId.make("done"),
                provider,
                threadId: sendInput.threadId,
                createdAt: "2026-08-08T00:00:00Z",
                type: "turn.completed",
                payload: { state: options.failAfterOutput ? "failed" : "completed" },
              } as never),
            ),
            Effect.as({ threadId: sendInput.threadId, turnId: TurnId.make("delegate-turn") }),
          ),
    readThread: (threadId: string) =>
      Ref.get(turns).pipe(Effect.map((all) => ({ threadId, turns: all }))),
    listSessions: () => Effect.succeed([]),
    stopSession: () => Effect.void,
    respondToRequest: () => Effect.void,
    respondToUserInput: () => Effect.void,
  } as never;
  const layer = Layer.mergeAll(
    Layer.succeed(
      ServerSettingsService,
      ServerSettingsService.of({
        start: Effect.void,
        ready: Effect.void,
        getSettings: Effect.succeed({
          ...DEFAULT_SERVER_SETTINGS,
          ...(options.scenario && {
            dev: { scenarios: [options.scenario], activeScenario: options.scenario.name },
          }),
        }),
        updateSettings: () => Effect.die("unused"),
        updateProviderInstance: () => Effect.die("unused"),
        updateProjectMcpServer: () => Effect.die("unused"),
        updateProjectSettingsOverrides: () => Effect.die("unused"),
        withSettingsSnapshot: () => Effect.die("unused"),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.succeed(Stream.empty),
      }),
    ),
    Layer.succeed(
      ProviderAdapterRegistry,
      ProviderAdapterRegistry.of({
        get: () =>
          Effect.succeed(
            makeLegacyAdapterV2(adapter, instanceId, {
              resolveAttachmentPath: ({ name }) => `/attachments/${name}`,
            }),
          ),

        list: () => Effect.succeed([instanceId]),
      }),
    ),
    ProviderRegistryMock.layer([providerSnapshot]),
    Layer.mock(ProjectionStoreV2)({
      getThreadShell: () =>
        Effect.succeed({
          activeRunId: "turn-1",
          projectId: "project",
          worktreePath: null,
        } as never),
      getThread: () =>
        options.workspaceRoot === undefined
          ? Effect.fail(
              new ProjectionStoreThreadNotFoundError({ threadId: ThreadId.make("missing") }),
            )
          : Effect.succeed({ projectId: ProjectId.make("project"), worktreePath: null } as never),
      getThreadRecords: () =>
        Effect.succeed((options.records ?? { runs: [], messages: [] }) as never),
    }),
    Layer.mock(ProjectStoreV2)({
      getShell: () =>
        Effect.succeed(
          options.workspaceRoot === undefined
            ? Option.none()
            : Option.some({
                id: ProjectId.make("project"),
                title: "Project",
                workspaceRoot: options.workspaceRoot,
              } as never),
        ),
    }),
    ResearchDelegationBudgetLive,
    NodeServices.layer,
    NodeCrypto.layer,
    FetchHttpClient.layer,
    ServerConfig.layerTest(process.cwd(), configBaseDir).pipe(Layer.provide(NodeServices.layer)),
  );
  const invocation = {
    environmentId: EnvironmentId.make("environment"),
    capabilities: new Set(["research"] as const),
    issuedAt: 0,
    thread: {
      threadId: ThreadId.make("orchestrator-thread"),
      providerSessionId: "provider-session",
      providerInstanceId: instanceId,
      turnId: TurnId.make("turn-1"),
    },
    client: undefined,
    requestNamespace: "provider-session",
  };
  return { layer, invocation, sentAttachments, sentText, turns };
});

it("requires the actual approved test through delegation and detects changes after review", async () => {
  await Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "nano-watch-test-" });
    const git = (...args: string[]) =>
      NodeChildProcess.execFileSync("git", args, { cwd, timeout: 5000 });
    git("init", "-q");
    yield* fs.writeFileString(cwd + "/broken.js", "throw Error('still broken')\n");
    git("add", "broken.js");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "baseline",
    );
    const scenario = {
      name: "nano-watch",
      pipelinePrompt: nanoWatchPrompt.replaceAll("agy:gemini-4-neon-high", "codex:gpt-5.6-sol"),
      promptFiles: [],
    };
    const threadId = ThreadId.make("d4-action:watch"),
      projectId = ProjectId.make("project"),
      pipelineId = "dev:nano-watch";
    const state = yield* Ref.make({
      agentThreads: [
        {
          threadId,
          projectId,
          pipelineId,
          context: "Global",
          scopeHash: taskScopeHash(
            "Global",
            DEFAULT_SERVER_SETTINGS.d4Agent,
            projectId,
            pipelineId,
          ),
          pipelineHash: pipelineFingerprint({ ...scenario, kind: "dev" }),
        },
      ],
    } as unknown as StoredState);
    const commands: unknown[] = [];
    const record = Effect.fnUntraced(function* (input: string) {
      const startedAt = yield* DateTime.now;
      const output = NodeChildProcess.execFileSync(
        input === "pwd" ? "pwd" : process.execPath,
        input === "pwd" ? [] : ["--test", "broken.js"],
        { cwd, encoding: "utf8", timeout: 5000 },
      );
      commands.push({
        type: "command_execution",
        input,
        output,
        threadId,
        runId: "turn-1",
        commandCwd: cwd,
        status: "completed",
        exitCode: 0,
        startedAt,
        completedAt: yield* DateTime.now,
        nodeId: "root",
        ordinal: commands.length + 1,
      });
    });
    let failures = 0;
    let answer = "P1 | fix broken.js | Command: node --test broken.js\nWATCH_PASS";
    const harness = yield* makeInlineDelegationHarness({
      workspaceRoot: cwd,
      answer: () => answer,
      failNextTurn: () => failures-- > 0,
      scenario,
      records: {
        runs: [{ id: "turn-1", rootNodeId: "root" }],
        nodes: [],
        messages: [],
        turnItems: commands,
      },
    });
    const call = (step: string) =>
      makeResearchDelegateHandler({ pollDelay: Effect.void })({
        step,
        visit: 1,
        target: "codex:gpt-5.6-sol",
        pipelineKind: "dev",
        scenario: "nano-watch",
        prompt: step === "plan" ? "Fix broken.js" : "P1 DONE | OK",
      });
    yield* Effect.gen(function* () {
      expect((yield* call("plan")).watcher).toContain("Call review next as visit 1");
      answer = "Looks good\nWATCH_PASS";
      yield* record("pwd");
      expect(yield* Effect.isFailure(call("review"))).toBe(true);
      expect((yield* Ref.get(state)).agentThreads?.[0]?.nanoWatch?.calls).toBe(1);
      yield* fs.writeFileString(cwd + "/broken.js", "require('node:assert').equal(2+2,4);\n");
      yield* record("node --test broken.js");
      // The first account crashes, so the approved backup takes the same visit.
      failures = 1;
      expect(yield* call("review")).toMatchObject({
        resolvedTarget: "codex:gpt-6.3-astra",
        substituted: true,
      });
      expect((yield* Ref.get(state)).agentThreads?.[0]?.nanoWatch?.calls).toBe(2);
      // Another command voids the evidence; a clean rerun with unchanged files restores it.
      yield* record("pwd");
      expect(yield* Effect.isFailure(call("tests"))).toBe(true);
      yield* record("node --test broken.js");
      yield* call("tests");
      yield* fs.writeFileString(cwd + "/extra", "unreviewed");
      expect(yield* Effect.isFailure(call("validate"))).toBe(true);
      yield* fs.remove(cwd + "/extra");
      expect((yield* call("validate")).watcher).toContain("Outcome: completed");
      expect((yield* Ref.get(state)).agentThreads?.[0]?.nanoWatch?.next).toBe("done");
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        ...harness.invocation,
        thread: { ...harness.invocation.thread, threadId },
      }),
      Effect.provide(
        Layer.merge(
          Layer.mock(D4AgentStore)({
            workspace: cwd,
            get: Ref.get(state),
            update: (change) => Ref.updateAndGet(state, change),
          }),
          harness.layer,
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
});

describe("inline delegation shares the pipeline delegation budget", () => {
  it("draws both entry points from one per-run ceiling and one accounting map", async () => {
    await Effect.gen(function* () {
      const harness = yield* makeInlineDelegationHarness();
      // One `Effect.provide` builds the budget Ref once, exactly as the server
      // runtime does for the MCP toolkit and the orchestration reactor.
      const charged = yield* Effect.gen(function* () {
        const pipelineCall = yield* makeResearchDelegateHandler({ pollDelay: Effect.void })({
          target: "codex:gpt-5.6-sol",
          prompt: "pipeline step",
          step: "2",
          visit: 1,
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, harness.invocation),
        );
        const inlineCall = yield* runBoundedDelegation({
          orchestratorThreadId: ThreadId.make("orchestrator-thread"),
          runId: "orchestrator-thread:turn-1",
          requestedTarget: "codex:gpt-5.6-sol",
          resolvedTarget: "codex:gpt-5.6-sol",
          substituted: false,
          parsedTarget: { instanceId: "codex", model: "gpt-5.6-sol" },
          prompt: "inline question",
          attachments: [],
          resolvePromptFile: Effect.succeed(null),
          step: "inline",
          visit: 1,
          pollDelay: Effect.void,
        });
        return { pipelineCall, inlineCall };
      }).pipe(Effect.provide(harness.layer));

      expect(charged.pipelineCall.remainingBudget).toBe(RESEARCH_DELEGATION_BUDGET_PER_TURN - 1);
      // The inline turn is charged against the same run, not a fresh ceiling.
      expect(charged.inlineCall.remainingBudget).toBe(RESEARCH_DELEGATION_BUDGET_PER_TURN - 2);
      expect(charged.inlineCall.text).toBe("delegate answer");
      expect(charged.inlineCall.step).toBe("inline");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });

  it("delivers a turn's attachments to the delegate instead of dropping them", async () => {
    await Effect.gen(function* () {
      const harness = yield* makeInlineDelegationHarness();
      const attachment = {
        type: "image" as const,
        id: "attachment-1",
        name: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 128,
      };
      yield* runBoundedDelegation({
        orchestratorThreadId: ThreadId.make("orchestrator-thread"),
        runId: "orchestrator-thread:turn-attachments",
        requestedTarget: "codex:gpt-5.6-sol",
        resolvedTarget: "codex:gpt-5.6-sol",
        substituted: false,
        parsedTarget: { instanceId: "codex", model: "gpt-5.6-sol" },
        prompt: "what is in this screenshot?",
        attachments: [attachment],
        resolvePromptFile: Effect.succeed(null),
        step: "inline",
        visit: 1,
        pollDelay: Effect.void,
      }).pipe(Effect.provide(harness.layer));

      expect(yield* Ref.get(harness.sentAttachments)).toEqual([attachment]);
      // Agy takes text only, so the saved path is all it gets of the file.
      expect(yield* Ref.get(harness.sentText)).toContain("/attachments/screenshot.png");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });

  it("still burns budget when the model names a prompt file that does not exist", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "notes-prompt-error-" });
      const harness = yield* makeInlineDelegationHarness({ workspaceRoot });
      // "Every research_delegate call burns budget" is the loop guard: a model
      // retrying an invalid argument must run out of budget, not retry free.
      const charged = yield* Effect.gen(function* () {
        const rejected = yield* Effect.exit(
          makeResearchDelegateHandler({ pollDelay: Effect.void })({
            target: "codex:gpt-5.6-sol",
            prompt: "pipeline step",
            promptFileName: "does-not-exist.md",
            scenario: "missing-scenario",
            step: "2",
            visit: 1,
          }).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, harness.invocation),
          ),
        );
        const accepted = yield* makeResearchDelegateHandler({ pollDelay: Effect.void })({
          target: "codex:gpt-5.6-sol",
          prompt: "pipeline step",
          step: "3",
          visit: 1,
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, harness.invocation),
        );
        return { rejected, accepted };
      }).pipe(Effect.provide(harness.layer));

      expect(charged.rejected._tag).toBe("Failure");
      const entries = yield* readResearchLedger(
        researchRunDirectory(path, workspaceRoot, harness.invocation.thread.threadId),
      );
      expect(entries.some((entry) => entry.step === "2" && entry.outcome === "failure")).toBe(true);
      // Two calls, two charges — the rejected one included.
      expect(charged.accepted.remainingBudget).toBe(RESEARCH_DELEGATION_BUDGET_PER_TURN - 2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });
});

const pipelineDelegation = (overrides: { readonly step: string; readonly runId: string }) => ({
  orchestratorThreadId: ThreadId.make("d4-action:audit"),
  requestedTarget: "codex:gpt-5.6-sol",
  resolvedTarget: "codex:gpt-5.6-sol",
  substituted: false,
  parsedTarget: { instanceId: "codex", model: "gpt-5.6-sol" },
  prompt: `step ${overrides.step}`,
  attachments: [],
  resolvePromptFile: Effect.succeed(null),
  visit: 1,
  pollDelay: Effect.void,
  ...overrides,
});

const interruptedRecords = {
  runs: [
    {
      id: "run-1",
      ordinal: 1,
      status: "cancelled",
      startedAt: "2026-10-27T16:00:00Z",
      userMessageId: "m-1",
    },
    {
      id: "run-2",
      ordinal: 2,
      status: "running",
      startedAt: "2026-10-27T17:00:00Z",
      userMessageId: "m-2",
    },
  ],
  messages: [
    { id: "m-1", role: "user", text: "!research:default Audit the model router" },
    { id: "m-2", role: "user", text: "Resume the interrupted pipeline run." },
  ],
};

describe("server-side research step artifacts", () => {
  it("persists each outcome, success and failure, with the full text and a ledger line", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "research-runs-test-" });
      const runDirectory = researchRunDirectory(
        path,
        workspaceRoot,
        ThreadId.make("d4-action:audit"),
      );

      const ok = yield* makeInlineDelegationHarness({ workspaceRoot });
      const answered = yield* runBoundedDelegation(
        pipelineDelegation({ step: "1", runId: "d4-action:audit:run-1" }),
      ).pipe(Effect.provide(ok.layer));
      expect(answered.text).toBe("delegate answer");

      const failing = yield* makeInlineDelegationHarness({ workspaceRoot, failTurns: true });
      const failed = yield* Effect.exit(
        runBoundedDelegation(
          pipelineDelegation({ step: "2", runId: "d4-action:audit:run-1" }),
        ).pipe(Effect.provide(failing.layer)),
      );
      expect(failed._tag).toBe("Failure");

      const ledger = yield* readResearchLedger(runDirectory);
      expect(ledger.map((entry) => [entry.seq, entry.step, entry.outcome])).toEqual([
        [1, "1", "failure"], // durable partial checkpoint before terminal success
        [2, "1", "success"],
        [3, "2", "failure"],
      ]);
      expect(ledger[1]).toMatchObject({
        runId: "d4-action:audit:run-1",
        visit: 1,
        requestedTarget: "codex:gpt-5.6-sol",
        resolvedTarget: "codex:gpt-5.6-sol",
        substituted: false,
        artifact: "steps/002-step1-v1-codex-gpt-5.6-sol.md",
      });
      expect(ledger[2]?.failureKind).toBe("error");
      const artifact = yield* fs.readFileString(path.join(runDirectory, ledger[0]!.artifact));
      expect(artifact).toContain("delegate answer");
      expect(yield* fs.readDirectory(path.join(runDirectory, "steps"))).not.toContainEqual(
        expect.stringMatching(/\.tmp$/),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });

  it("keeps the step result when the artifact cannot be written", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "research-runs-test-" });
      // A file where the run directory should go makes every write fail.
      const blocked = path.join(root, "blocked");
      yield* fs.writeFileString(blocked, "not a directory");
      const written = yield* recordDelegationOutcome({
        runDirectory: blocked,
        outcome: {
          runId: "run",
          step: "1",
          visit: 1,
          requestedTarget: "codex:gpt-5.6-sol",
          resolvedTarget: "codex:gpt-5.6-sol",
          substituted: false,
          durationMs: 1,
          completedAtMs: 0,
          result: { ok: true, text: "answer", truncated: false },
        },
      });
      expect(written).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });

  it("carries the interrupted run's spend into the resumed run instead of resetting it", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "research-runs-test-" });
      const before = yield* makeInlineDelegationHarness({ workspaceRoot });
      yield* runBoundedDelegation(
        pipelineDelegation({ step: "1", runId: "d4-action:audit:run-1" }),
      ).pipe(Effect.provide(before.layer));
      yield* runBoundedDelegation(
        pipelineDelegation({ step: "2", runId: "d4-action:audit:run-1" }),
      ).pipe(Effect.provide(before.layer));

      // A fresh budget service, as after a server restart.
      const after = yield* makeInlineDelegationHarness({
        workspaceRoot,
        records: interruptedRecords,
      });
      const resumed = yield* runBoundedDelegation({
        ...pipelineDelegation({ step: "3", runId: "d4-action:audit:run-2" }),
        orchestratorRunId: "run-2",
      }).pipe(Effect.provide(after.layer));
      expect(resumed.remainingBudget).toBe(RESEARCH_DELEGATION_BUDGET_PER_TURN - 3);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });

  it("injects a RESUME block listing the ledger, and reads artifacts back inside the run only", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "research-runs-test-" });
      const harness = yield* makeInlineDelegationHarness({ workspaceRoot });
      yield* runBoundedDelegation(
        pipelineDelegation({ step: "1", runId: "d4-action:audit:run-1" }),
      ).pipe(Effect.provide(harness.layer));

      const note = yield* buildResumeNote({
        threadId: ThreadId.make("d4-action:audit"),
        currentRunId: "run-2",
        runs: interruptedRecords.runs,
        messages: interruptedRecords.messages,
        workspaceRoot,
      });
      expect(note).toContain("--- RESUME (server ledger, verbatim) ---");
      expect(note).toContain("was cancelled by a server restart");
      expect(note).toContain("steps/002-step1-v1-codex-gpt-5.6-sol.md");
      expect(note).toContain("research_artifact_read");

      const runDirectory = researchRunDirectory(
        path,
        workspaceRoot,
        ThreadId.make("d4-action:audit"),
      );
      const read = yield* readRunArtifact({
        runDirectory,
        artifact: "steps/002-step1-v1-codex-gpt-5.6-sol.md",
        offset: 0,
      });
      expect(read.ok && read.text).toContain("delegate answer");
      for (const artifact of [
        "../../etc/passwd",
        "/etc/passwd",
        "steps/../ledger.jsonl",
        "notes.md",
      ]) {
        expect((yield* readRunArtifact({ runDirectory, artifact, offset: 0 })).ok).toBe(false);
      }

      expect(
        yield* buildResumeNote({
          threadId: ThreadId.make("d4-action:audit"),
          currentRunId: "run-1",
          runs: interruptedRecords.runs,
          messages: interruptedRecords.messages,
          workspaceRoot,
        }),
      ).toBe("");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });
});

const withBudget = <A>(
  body: (budget: ResearchDelegationBudget["Service"]) => Effect.Effect<A>,
): Promise<A> =>
  Effect.gen(function* () {
    const budget = yield* ResearchDelegationBudget;
    return yield* body(budget);
  }).pipe(Effect.provide(ResearchDelegationBudgetLive), Effect.runPromise);

describe("parseDelegateTarget", () => {
  it("splits on the first colon only, keeping colon-bearing models whole", () => {
    expect(parseDelegateTarget("claudeAgent:glm-5.2:cloud")).toEqual({
      instanceId: "claudeAgent",
      model: "glm-5.2:cloud",
    });
  });

  it("rejects malformed targets", () => {
    expect(parseDelegateTarget("claudeAgent")).toBeNull();
    expect(parseDelegateTarget(":model")).toBeNull();
    expect(parseDelegateTarget("claudeAgent:")).toBeNull();
  });
});

const readyDelegateProvider = (input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly model: string;
}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(input.instanceId),
  driver: ProviderDriverKind.make(input.driver),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-08-08T00:00:00.000Z",
  models: [
    {
      slug: input.model,
      name: input.model,
      isCustom: false,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
});

describe("resolveDelegateTarget", () => {
  const providers = [
    readyDelegateProvider({
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      model: "claude-fable-5",
    }),
    readyDelegateProvider({
      instanceId: "codex",
      driver: "codex",
      model: "gpt-5.6-sol",
    }),
  ];

  it("uses the exact requested model when it is ready", () => {
    expect(
      resolveDelegateTarget({
        target: "claudeAgent:claude-fable-5",
        fallbackTargets: ["codex:gpt-5.6-sol"],
        policy: "labeled-fallback",
        providers,
      }),
    ).toMatchObject({
      ok: true,
      requestedTarget: "claudeAgent:claude-fable-5",
      resolvedTarget: "claudeAgent:claude-fable-5",
      substituted: false,
    });
  });

  it("uses only an explicitly listed fallback and labels the actual model", () => {
    expect(
      resolveDelegateTarget({
        target: "claudeAgent:claude-opus-5",
        fallbackTargets: ["codex:gpt-5.6-sol"],
        policy: "labeled-fallback",
        providers,
      }),
    ).toMatchObject({
      ok: true,
      requestedTarget: "claudeAgent:claude-opus-5",
      resolvedTarget: "codex:gpt-5.6-sol",
      substituted: true,
    });
  });

  it("never invents an equivalent model or bypasses Exact policy", () => {
    const noAuthoredFallback = resolveDelegateTarget({
      target: "claudeAgent:claude-opus-5",
      policy: "labeled-fallback",
      providers,
    });
    const exact = resolveDelegateTarget({
      target: "claudeAgent:claude-opus-5",
      fallbackTargets: ["codex:gpt-5.6-sol"],
      policy: "exact",
      providers,
    });

    expect(noAuthoredFallback).toMatchObject({ ok: false });
    expect(noAuthoredFallback.ok ? "" : noAuthoredFallback.detail).toContain(
      "No explicit fallback targets",
    );
    expect(exact).toMatchObject({ ok: false });
    expect(exact.ok ? "" : exact.detail).toContain("Exact");
  });
});

describe("resolveAuthoredPipelineFallbackTargets", () => {
  const providers = [
    readyDelegateProvider({ instanceId: "codex", driver: "codex", model: "gpt-5.6-sol" }),
  ];

  it("authorizes only directives on explicitly labeled FALLBACK lines", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      research: {
        ...DEFAULT_SERVER_SETTINGS.research,
        scenarios: [
          {
            name: "review",
            pipelinePrompt: "PRIMARY: !codex:missing-model\nFALLBACK directive: !codex:gpt-5.6-sol",
            promptFiles: [],
          },
        ],
        activeScenario: "review",
      },
    };

    expect(
      resolveAuthoredPipelineFallbackTargets({
        pipelineKind: "research",
        scenario: "review",
        settings,
        providers,
      }),
    ).toEqual(["codex:gpt-5.6-sol"]);
    expect(
      resolveAuthoredPipelineFallbackTargets({
        pipelineKind: "research",
        scenario: undefined,
        settings,
        providers,
      }),
    ).toEqual([]);
  });
});

describe("ResearchDelegateError", () => {
  it("exposes the detail as the error message the MCP layer renders", () => {
    const error = new ResearchDelegateError({
      detail: 'Fallback target "codex:x" is not labeled FALLBACK in the dev pipeline scenario.',
      failureKind: "authorization",
    });

    expect(error.message).toBe(error.detail);
    expect(error.message.length).toBeGreaterThan(0);
  });
});

describe("extractAssistantText", () => {
  it("returns the codex agentMessage, not the echoed prompt or reasoning", () => {
    // Shape codex app-server thread/read returns: the echoed prompt and
    // intermediate reasoning share the turn with the real answer.
    const thread = {
      turns: [
        {
          items: [
            { type: "userMessage", content: [{ type: "text", text: "Reply with OK" }] },
            { type: "reasoning", content: ["thinking about it"] },
            { type: "agentMessage", text: "OK" },
          ],
        },
      ],
    };
    expect(extractAssistantText(thread)).toBe("OK");
  });

  it("is empty for an in-progress codex turn that has no agentMessage yet", () => {
    // The window the poll must not exit on: turn exists, answer does not.
    const thread = { turns: [{ items: [{ type: "userMessage", content: [] }] }] };
    expect(extractAssistantText(thread)).toBe("");
  });

  it("reads claude/opencode role+content blocks and skips the user turn", () => {
    const thread = {
      turns: [
        {
          items: [
            { role: "user", content: [{ type: "text", text: "question" }] },
            { role: "assistant", content: [{ type: "text", text: "answer" }] },
          ],
        },
      ],
    };
    expect(extractAssistantText(thread)).toBe("answer");
  });

  it("reads the ACP assistant snapshot while ignoring its prompt/result record", () => {
    const thread = {
      turns: [
        {
          items: [
            {
              prompt: [{ type: "text", text: "Return exactly ACP_OK" }],
              result: { stopReason: "end_turn" },
            },
            { id: "assistant:1", type: "agentMessage", text: "ACP_OK" },
          ],
        },
      ],
    };
    expect(extractAssistantText(thread)).toBe("ACP_OK");
    expect(extractAssistantText({ turns: [{ items: [thread.turns[0]!.items[0]!] }] })).toBe("");
  });

  it("reads agy plain-string and { text } items", () => {
    expect(extractAssistantText({ turns: [{ items: ["hello ", { text: "world" }] }] })).toBe(
      "hello world",
    );
  });

  it("is empty when there are no turns", () => {
    expect(extractAssistantText({ turns: [] })).toBe("");
  });
});

describe("isColdStartProne", () => {
  it("flags Ollama cloud models so they get a warm-up turn", () => {
    expect(isColdStartProne("kimi-k2.7-code:cloud")).toBe(true);
    expect(isColdStartProne("glm-5.2:cloud")).toBe(true);
  });

  it("leaves warm hosted/local models on the fast path", () => {
    expect(isColdStartProne("claude-fable-5")).toBe(false);
    expect(isColdStartProne("gpt-5.6-terra")).toBe(false);
    expect(isColdStartProne("gemini-3.6-flash-high")).toBe(false);
  });
});

describe("ResearchDelegationBudget", () => {
  it("atomically caps a burst of parallel delegations", async () => {
    const charges = await withBudget((budget) =>
      Effect.all(
        Array.from({ length: RESEARCH_DELEGATION_BUDGET_PER_TURN * 4 }, (_, index) =>
          budget.charge({
            runId: "parallel-run",
            step: `step-${index}`,
            target: `provider:model-${index}`,
          }),
        ),
        { concurrency: "unbounded" },
      ),
    );
    expect(charges.filter((charge) => charge.ok)).toHaveLength(RESEARCH_DELEGATION_BUDGET_PER_TURN);
    expect(charges.filter((charge) => !charge.ok)).toHaveLength(
      RESEARCH_DELEGATION_BUDGET_PER_TURN * 3,
    );
  });

  it("cuts a step→target loop at the visit limit while other steps continue", () =>
    withBudget((budget) =>
      Effect.gen(function* () {
        const base = { runId: "run-1", target: "codex:gpt-5.6-terra" };
        for (let visit = 0; visit < RESEARCH_STEP_VISIT_LIMIT; visit++) {
          const charge = yield* budget.charge({ ...base, step: "3" });
          expect(charge.ok).toBe(true);
        }
        const cut = yield* budget.charge({ ...base, step: "3" });
        expect(cut.ok).toBe(false);
        expect(cut.reason).toContain('Step "3"');
        // Same target from a different step is a different loop.
        const otherStep = yield* budget.charge({ ...base, step: "4" });
        expect(otherStep.ok).toBe(true);
      }),
    ));

  it("exhausts the per-run total and reports zero remaining", () =>
    withBudget((budget) =>
      Effect.gen(function* () {
        for (let call = 0; call < RESEARCH_DELEGATION_BUDGET_PER_TURN; call++) {
          const charge = yield* budget.charge({
            runId: "run-2",
            step: `step-${call}`,
            target: `provider:model-${call}`,
          });
          expect(charge.ok).toBe(true);
        }
        const spent = yield* budget.charge({
          runId: "run-2",
          step: "extra",
          target: "provider:model-extra",
        });
        expect(spent.ok).toBe(false);
        expect(spent.remaining).toBe(0);
        expect(spent.reason).toContain("budget exhausted");
      }),
    ));

  it("tracks turns independently even when they belong to one durable thread", () =>
    withBudget((budget) =>
      Effect.gen(function* () {
        const drain = { step: "1", target: "a:b" };
        for (let call = 0; call < RESEARCH_STEP_VISIT_LIMIT; call++) {
          yield* budget.charge({ runId: "thread-3:turn-a", ...drain });
        }
        const cutFirstTurn = yield* budget.charge({ runId: "thread-3:turn-a", ...drain });
        expect(cutFirstTurn.ok).toBe(false);
        // A new turn in the same thread is a new pipeline run immediately;
        // no one-hour idle timer may carry exhaustion across user requests.
        const nextTurn = yield* budget.charge({ runId: "thread-3:turn-b", ...drain });
        expect(nextTurn.ok).toBe(true);
      }),
    ));

  it("never evicts an active run when the retained-run bound is reached", () =>
    withBudget((budget) =>
      Effect.gen(function* () {
        const first = yield* budget.charge({
          runId: "oldest-run",
          step: "1",
          target: "a:b",
        });
        expect(first.remaining).toBe(RESEARCH_DELEGATION_BUDGET_PER_TURN - 1);

        for (let index = 1; index < RESEARCH_RETAINED_RUN_LIMIT; index += 1) {
          const charge = yield* budget.charge({
            runId: `run-${index}`,
            step: "1",
            target: "a:b",
          });
          expect(charge.ok).toBe(true);
        }

        const overflow = yield* budget.charge({
          runId: "overflow-run",
          step: "1",
          target: "a:b",
        });
        expect(overflow.ok).toBe(false);
        expect(overflow.reason).toContain("capacity");

        // Capacity pressure must not reset the oldest possibly-active run.
        const continued = yield* budget.charge({
          runId: "oldest-run",
          step: "1",
          target: "a:b",
        });
        expect(continued.ok).toBe(true);
        expect(continued.remaining).toBe(RESEARCH_DELEGATION_BUDGET_PER_TURN - 2);
      }),
    ));
});

describe("isTimeoutCause", () => {
  // The RUN STATE report needs to distinguish a blown deadline from a crash;
  // both arrive through the same catchCause.
  it("recognizes Effect timeout failures", () => {
    const timeoutLike = { _tag: "TimeoutError" };
    expect(isTimeoutCause(Cause.fail(timeoutLike))).toBe(true);
  });

  it("recognizes prose timeout messages from adapters", () => {
    expect(isTimeoutCause(Cause.fail(new Error("Agy turn timed out after 6 minutes")))).toBe(true);
  });

  it("does not classify ordinary crashes as timeouts", () => {
    expect(isTimeoutCause(Cause.fail(new Error("spawn E2BIG")))).toBe(false);
    expect(isTimeoutCause(Cause.die(new Error("boom")))).toBe(false);
  });
});

// A scripted stand-in for a provider adapter's readThread. Each entry is the
// snapshot a poll would observe at that moment. Content is deliberately
// generic ("preamble", "answer") — no prompts, files, or article text.
const snap = (text: string): DelegateThreadSnapshot =>
  text === "" ? { turns: [] } : { turns: [{ items: [{ text }] }] };

const scriptedReader = (script: ReadonlyArray<DelegateThreadSnapshot>) =>
  Effect.gen(function* () {
    const index = yield* Ref.make(0);
    const readThread = Effect.gen(function* () {
      const i = yield* Ref.getAndUpdate(index, (n) => Math.min(n + 1, script.length - 1));
      return script[i]!;
    });
    return yield* Effect.succeed(readThread);
  });

const runSettle = (
  script: ReadonlyArray<DelegateThreadSnapshot>,
  opts?: { turnsBefore?: number; stableReads?: number; maxAttempts?: number },
): Promise<string> =>
  Effect.gen(function* () {
    const readThread = yield* scriptedReader(script);
    const thread = yield* settleDelegateThread({
      readThread,
      turnsBefore: opts?.turnsBefore ?? 0,
      maxAttempts: opts?.maxAttempts ?? 50,
      stableReads: opts?.stableReads ?? 3,
      pollDelay: Effect.void, // no real waiting in tests
    });
    return extractAssistantText(thread);
  }).pipe(Effect.runPromise);

describe("settleDelegateThread", () => {
  it("returns a one-shot answer once it has been stable", async () => {
    const answer = "the complete answer";
    expect(await runSettle([snap(answer), snap(answer), snap(answer), snap(answer)])).toBe(answer);
  });

  it("waits past a streaming preamble for the grown, settled answer", async () => {
    // Reasoning models stream an intent line first, then the real answer.
    const script = [
      snap("I'll verify the claims"),
      snap("I'll verify the claims. Result:"),
      snap("I'll verify the claims. Result: full answer body"),
      snap("I'll verify the claims. Result: full answer body"),
      snap("I'll verify the claims. Result: full answer body"),
      snap("I'll verify the claims. Result: full answer body"),
    ];
    expect(await runSettle(script)).toContain("full answer body");
  });

  it("does not settle on a preamble while text is still growing", async () => {
    // If it settled early this would return the short preamble, not the answer.
    const script = [
      snap("prefix"),
      snap("prefix growing"),
      snap("prefix growing more"),
      snap("prefix growing more done"),
      snap("prefix growing more done"),
      snap("prefix growing more done"),
      snap("prefix growing more done"),
    ];
    expect(await runSettle(script)).toBe("prefix growing more done");
  });

  it("returns empty when the delegate never produces text", async () => {
    // The handler turns an empty result into a typed 'empty' failure.
    expect(await runSettle([snap(""), snap(""), snap("")], { maxAttempts: 5 })).toBe("");
  });

  it("ignores an in-progress turn with no assistant text yet", async () => {
    // turnsBefore=1 and a lone empty turn: not a new answer.
    expect(
      await runSettle([{ turns: [{ items: [] }] }, { turns: [{ items: [] }] }], {
        turnsBefore: 1,
        maxAttempts: 4,
      }),
    ).toBe("");
  });

  it("documents the silent-gap limitation: a preamble stable across the window settles", async () => {
    // A provider that emits a preamble then goes output-silent (e.g. a long
    // tool call) longer than stableReads polls will settle on the preamble.
    // This is the known gap that needs a provider completion signal.
    const preamble = "I'll search the web";
    expect(
      await runSettle([snap(preamble), snap(preamble), snap(preamble), snap(preamble)], {
        stableReads: 2,
      }),
    ).toBe(preamble);
  });
});

describe("settleDelegateThread with a busy signal", () => {
  // The live failure shape: the delegate posts a short intent line, the text
  // goes perfectly stable while the provider works silently for minutes, and
  // the real answer only lands when the session leaves "running".
  it("waits out a stable preamble while the session is busy", async () => {
    const preamble = "I'm validating the claims against primary sources";
    const answer = preamble + " Result table: | claim | url |";
    const script = [
      snap(preamble),
      snap(preamble),
      snap(preamble),
      snap(preamble),
      snap(preamble),
      snap(answer),
      snap(answer),
      snap(answer),
      snap(answer),
      snap(answer),
    ];
    const busyScript = [true, true, true, true, true, false, false, false, false, false];
    const text = await Effect.gen(function* () {
      const readThread = yield* scriptedReader(script);
      const busyIndex = yield* Ref.make(0);
      const isBusy = Ref.getAndUpdate(busyIndex, (n) =>
        Math.min(n + 1, busyScript.length - 1),
      ).pipe(Effect.map((i) => busyScript[i]!));
      const thread = yield* settleDelegateThread({
        readThread,
        turnsBefore: 0,
        maxAttempts: 50,
        stableReads: 2,
        pollDelay: Effect.void,
        isBusy,
      });
      return extractAssistantText(thread);
    }).pipe(Effect.runPromise);
    expect(text).toContain("Result table");
  });

  it("accepts a settled answer after a successful idle probe", async () => {
    const answer = "final answer body";
    const text = await Effect.gen(function* () {
      const readThread = yield* scriptedReader([
        snap(answer),
        snap(answer),
        snap(answer),
        snap(answer),
      ]);
      const thread = yield* settleDelegateThread({
        readThread,
        turnsBefore: 0,
        maxAttempts: 20,
        stableReads: 2,
        pollDelay: Effect.void,
        isBusy: Effect.succeed(false),
      });
      return extractAssistantText(thread);
    }).pipe(Effect.runPromise);
    expect(text).toBe(answer);
  });

  it("fails closed when provider status cannot prove the turn is idle", async () => {
    const exit = await Effect.gen(function* () {
      const readThread = yield* scriptedReader([snap("stable preamble")]);
      return yield* Effect.exit(
        settleDelegateThread({
          readThread,
          turnsBefore: 0,
          maxAttempts: 20,
          stableReads: 2,
          pollDelay: Effect.void,
          isBusy: Effect.die("status unavailable"),
        }),
      );
    }).pipe(Effect.runPromise);
    expect(exit._tag).toBe("Failure");
  });

  it("still bounds a session that never stops reporting busy", async () => {
    const text = await Effect.gen(function* () {
      const readThread = yield* scriptedReader([snap("stuck preamble")]);
      const thread = yield* settleDelegateThread({
        readThread,
        turnsBefore: 0,
        maxAttempts: 10,
        stableReads: 2,
        pollDelay: Effect.void,
        isBusy: Effect.succeed(true),
      });
      return extractAssistantText(thread);
    }).pipe(Effect.runPromise);
    // maxAttempts spent → returns what exists; the handler's outer timeout and
    // empty/preamble rules take it from there.
    expect(text).toBe("stuck preamble");
  });
});

describe("research Notes recovery", () => {
  it("records and charges a missing prompt file when resuming a completed step", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "notes-resume-prompt-" });
      const before = yield* makeInlineDelegationHarness({ workspaceRoot });
      yield* runBoundedDelegation(
        pipelineDelegation({ step: "1", runId: "d4-action:audit:run-1" }),
      ).pipe(Effect.provide(before.layer));
      const after = yield* makeInlineDelegationHarness({
        workspaceRoot,
        records: interruptedRecords,
      });
      yield* Effect.gen(function* () {
        const failed = yield* Effect.exit(
          runBoundedDelegation({
            ...pipelineDelegation({ step: "1", runId: "d4-action:audit:run-2" }),
            orchestratorRunId: "run-2",
            resolvePromptFile: Effect.fail(
              new ResearchDelegateError({
                detail: "Missing fixture prompt file",
                failureKind: "error",
              }),
            ),
          }),
        );
        expect(failed._tag).toBe("Failure");
        const next = yield* runBoundedDelegation({
          ...pipelineDelegation({ step: "2", runId: "d4-action:audit:run-2" }),
          orchestratorRunId: "run-2",
        });
        expect(next.remainingBudget).toBe(RESEARCH_DELEGATION_BUDGET_PER_TURN - 3);
      }).pipe(Effect.provide(after.layer));
      const entries = yield* readResearchLedger(
        researchRunDirectory(path, workspaceRoot, "d4-action:audit"),
      );
      expect(
        entries.some(
          (entry) =>
            entry.runId === "d4-action:audit:run-2" &&
            entry.step === "1" &&
            entry.outcome === "failure",
        ),
      ).toBe(true);
      expect(yield* Ref.get(after.turns)).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });

  it("preserves partial text on provider failure and reuses completed evidence on resume", async () => {
    await Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "notes-recovery-" });
      const first = yield* makeInlineDelegationHarness({ workspaceRoot });
      yield* runBoundedDelegation(
        pipelineDelegation({ step: "1", runId: "d4-action:audit:run-1" }),
      ).pipe(Effect.provide(first.layer));
      const failed = yield* makeInlineDelegationHarness({ workspaceRoot, failAfterOutput: true });
      const exit = yield* Effect.exit(
        runBoundedDelegation(
          pipelineDelegation({ step: "2", runId: "d4-action:audit:run-1" }),
        ).pipe(Effect.provide(failed.layer)),
      );
      expect(exit._tag).toBe("Failure");
      const directory = researchRunDirectory(path, workspaceRoot, "d4-action:audit");
      const entries = yield* readResearchLedger(directory);
      const failure = entries.findLast(
        (entry) => entry.step === "2" && entry.failureKind !== "partial",
      )!;
      const partial = yield* readRunArtifact({
        runDirectory: directory,
        artifact: failure.artifact,
        offset: 0,
      });
      expect(partial.ok && partial.text).toContain("delegate answer");
      expect(partial.ok && partial.text).toContain("Partial output");
      const after = yield* makeInlineDelegationHarness({
        workspaceRoot,
        records: interruptedRecords,
      });
      const answer = yield* runBoundedDelegation({
        ...pipelineDelegation({ step: "1", runId: "d4-action:audit:run-2" }),
        orchestratorRunId: "run-2",
      }).pipe(Effect.provide(after.layer));
      expect(answer.text).toBe("delegate answer");
      expect(yield* Ref.get(after.turns)).toHaveLength(0);
      expect(yield* readResearchLedger(directory)).toHaveLength(entries.length);
      yield* runBoundedDelegation({
        ...pipelineDelegation({ step: "2", runId: "d4-action:audit:run-2" }),
        orchestratorRunId: "run-2",
      }).pipe(Effect.provide(after.layer));
      expect(yield* Ref.get(after.turns)).toHaveLength(1);
      yield* runBoundedDelegation({
        ...pipelineDelegation({ step: "1", runId: "d4-action:audit:run-2" }),
        prompt: "Revised instructions",
        orchestratorRunId: "run-2",
      }).pipe(Effect.provide(after.layer));
      expect(yield* Ref.get(after.turns)).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
  });
});
