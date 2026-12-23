import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  type ThreadId,
} from "@d4research/contracts/baseSchemas";
import type { ChatAttachment } from "@d4research/contracts/chatAttachment";
import type { ModelSelection } from "@d4research/contracts/modelSelection";
import type { OrchestrationV2AppThread } from "@d4research/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type {
  ProviderAdapter,
  ProviderAdapterEvent,
} from "@d4research/provider-core/server/ProviderAdapter";

export class EphemeralProviderError extends Schema.TaggedError<EphemeralProviderError>()(
  "EphemeralProviderError",
  {
    detail: Schema.String,
  },
) {}

/** Advisory sessions never register a durable thread or mint an MCP credential. */
export const runEphemeralProviderV2 = Effect.fn("EphemeralProviderV2.runEphemeralProviderV2")(
  function <R = never>(input: {
    readonly adapter: ProviderAdapter["Service"];
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
    readonly cwd: string;
    readonly prompts: ReadonlyArray<{
      readonly text: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly timeoutMillis: number;
    }>;
    readonly startTimeoutMillis: number;
    /** Assistant text only; never native events, tool payloads, or provider logs. */
    readonly onAssistantText?: (text: string) => Effect.Effect<void, never, R>;
  }) {
    return Effect.gen(function* () {
      const scope = yield* Scope.make();
      return yield* Effect.gen(function* () {
        const now = yield* DateTime.now;
        const runtimePolicy = {
          cwd: input.cwd,
          runtimeMode: "approval-required" as const,
          interactionMode: "default" as const,
          approvalPolicy: "untrusted",
          sandboxPolicy: { type: "readOnly" },
        };
        const runtime = yield* input.adapter
          .openSession({
            threadId: input.threadId,
            providerSessionId: ProviderSessionId.make(`${input.threadId}:session`),
            modelSelection: input.modelSelection,
            runtimePolicy,
          })
          .pipe(Effect.timeout(input.startTimeoutMillis));
        const providerThread = yield* runtime
          .ensureThread({
            threadId: input.threadId,
            modelSelection: input.modelSelection,
            runtimePolicy,
          })
          .pipe(Effect.timeout(input.startTimeoutMillis));
        const appThread: OrchestrationV2AppThread = {
          id: input.threadId,
          projectId: ProjectId.make(`${input.threadId}:ephemeral`),
          title: "Advisory session",
          providerInstanceId: input.modelSelection.instanceId,
          modelSelection: input.modelSelection,
          runtimeMode: runtimePolicy.runtimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: input.cwd,
          activeProviderThreadId: providerThread.id,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: input.threadId,
          },
          forkedFrom: null,
          createdBy: "system",
          creationSource: "server",
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        };
        let active:
          | {
              runId: RunId;
              ordinal: number;
              completion: Deferred.Deferred<void, EphemeralProviderError>;
              messages: Map<string, string>;
            }
          | undefined;
        const handle = Effect.fn("EphemeralProviderV2.handle")((event: ProviderAdapterEvent) =>
          Effect.gen(function* () {
            if (
              event.type === "runtime_request.updated" &&
              event.runtimeRequest.status === "pending"
            ) {
              const request = event.runtimeRequest;
              yield* runtime.respondToRuntimeRequest({
                requestId: request.id,
                ...(request.kind === "user_input"
                  ? { answers: {} }
                  : {
                      decision: "decline" as const,
                    }),
              });
            }
            if (!active) return;
            if (
              event.type === "message.updated" &&
              event.message.role === "assistant" &&
              event.message.runId === active.runId
            )
              active.messages.set(event.message.id, event.message.text);
            if (
              event.type === "turn_item.updated" &&
              event.turnItem.type === "assistant_message" &&
              event.turnItem.runId === active.runId
            )
              active.messages.set(event.turnItem.messageId, event.turnItem.text);
            if (
              input.onAssistantText &&
              active.ordinal === input.prompts.length &&
              ((event.type === "message.updated" &&
                event.message.role === "assistant" &&
                event.message.runId === active.runId) ||
                (event.type === "turn_item.updated" &&
                  event.turnItem.type === "assistant_message" &&
                  event.turnItem.runId === active.runId))
            )
              yield* input.onAssistantText([...active.messages.values()].join("\n\n"));
            if (
              event.type === "turn.terminal" &&
              event.providerThreadId === providerThread.id &&
              event.runOrdinal === active.ordinal
            ) {
              if (event.status === "completed")
                yield* Deferred.succeed(active.completion, undefined);
              else
                yield* Deferred.fail(
                  active.completion,
                  new EphemeralProviderError({
                    detail: event.failure?.message ?? `Advisory provider turn ${event.status}.`,
                  }),
                );
            }
          }),
        );
        const listener = yield* runtime.events.pipe(
          Stream.runForEach(handle),
          Effect.andThen(
            Effect.fail(
              new EphemeralProviderError({
                detail: "Advisory provider stream ended before completion.",
              }),
            ),
          ),
          Effect.forkScoped({ startImmediately: true }),
        );
        let result = "";
        for (const [index, prompt] of input.prompts.entries()) {
          const runId = RunId.make(`${input.threadId}:run:${index}`);
          const completion = yield* Deferred.make<void, EphemeralProviderError>();
          const messages = new Map<string, string>();
          active = { runId, ordinal: index + 1, completion, messages };
          yield* Effect.gen(function* () {
            yield* runtime.startTurn({
              appThread,
              threadId: input.threadId,
              runId,
              runOrdinal: index + 1,
              providerTurnOrdinal: index + 1,
              attemptId: RunAttemptId.make(`${runId}:attempt`),
              rootNodeId: NodeId.make(`${runId}:root`),
              providerThread,
              message: {
                messageId: MessageId.make(`${runId}:prompt`),
                text: prompt.text,
                attachments: prompt.attachments ?? [],
                createdBy: "system",
                creationSource: "server",
              },
              modelSelection: input.modelSelection,
              runtimePolicy,
            });
            yield* Deferred.await(completion);
          }).pipe(Effect.raceFirst(Fiber.join(listener)), Effect.timeout(prompt.timeoutMillis));
          // A terminal receipt is authoritative. Read back when the provider offers
          // a snapshot to recover native final text that was not streamed.
          const capabilities = yield* input.adapter.getCapabilities();
          if (capabilities.threads.canReadThreadSnapshot) {
            const snapshot = yield* runtime
              .readThreadSnapshot({ providerThread })
              .pipe(Effect.timeout(input.startTimeoutMillis));
            for (const message of snapshot.messages) {
              if (message.role === "assistant" && message.runId === runId)
                messages.set(message.id, message.text);
            }
          }
          result = [...messages.values()].join("\n\n").trim();
        }
        return result;
      }).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.ensuring(Scope.close(scope, Exit.void).pipe(Effect.timeout(10_000), Effect.ignore)),
      );
    });
  },
);
