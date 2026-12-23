import { ProviderThreadId, ProviderSessionId } from "@d4research/contracts";
import * as markdownLinks from "@d4research/shared/markdownLinks";
import { deriveRevertTurnCountByUserMessageId } from "../session-logic";
import { findRevertCheckpoint } from "@d4research/client-runtime/state/thread-checkpoints";
import { rewindFileRestore } from "@d4research/client-runtime/state/thread-repositories";
import { rewindToMessage } from "./chat/chatViewSend";
import * as session from "../state/session";
import {
  environmentContextReference,
  responseContextRecord,
  responseContextReference,
  reviewCommentContextRecord,
  terminalContextRecord,
  threadContextReference,
} from "../lib/composerContextRecords";
import {
  environmentContextRecord,
  threadContextRecord,
} from "@d4research/shared/composerContextReferences";
import {
  collectAudioArtifactPaths,
  prepareRevertedMessageAttachments,
  shouldRetargetThreadPullRequestPanel,
  isThreadWokeUnseen,
  mergeDirectPreviewAnnotation,
  resolveVisibleWorktreeSetup,
  boundAttachmentIds,
  planComposerTurn,
  deriveTimelineWorking,
  snapshotComposerSend,
  withMessageContext,
  deriveAvailableRevertTurnCounts,
  resolveProactiveTurnDiffRevision,
} from "./ChatView.logic";
import {
  isThreadEnvironmentLocked,
  recallCheckoutIsRepo,
  rememberCheckoutIsRepo,
  resolveThreadErrorBanner,
} from "./ChatView.logic";
import { threadShellHasStarted } from "./ChatView.logic";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderDriverKind,
  type ServerProvider,
} from "@d4research/contracts";
import { deriveProviderInstanceEntries, NO_PROVIDER_MODEL_SELECTION } from "../providerInstances";
import type { RightPanelSurface } from "../rightPanelStore";
import {
  ensureInlineContextReferences,
  formatInlineContextReference,
} from "@d4research/client-runtime/composer-editor/inline-context-references";
import {
  CheckpointId,
  CheckpointScopeId,
  ContextHandoffId,
  CommandId,
  EnvironmentId,
  NodeId,
  TurnItemId,
  MessageId,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ProviderInstanceId,
  ThreadId,
  RunId,
  type OrchestrationV2ProjectedTurnItem,
  type WorktreeSetupSnapshot,
} from "@d4research/contracts";
import type { CodexArtifactTemplate } from "@d4research/shared/codexArtifactTemplates";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AsyncResult, Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadDetails } from "../state/threads";

import type { Thread, TurnDiffSummary } from "../types";
import { DraftId, hydrateImagesFromPersisted, useComposerDraftStore } from "../composerDraftStore";
import { derivePhase } from "../session-logic";
import { makeThreadFixture, makeThreadProjectionFixture } from "../test-fixtures";
import {
  agentControlledBrowserCloseConfirmation,
  ENVIRONMENT_RECONNECT_WARNING_GRACE_MS,
  getAntigravitySendBlockReason,
  resolveBackgroundDraftWorkspaceOptions,
  resolveComposerInteractionMode,
  restorePlanFollowUpComposer,
  resolveComposerProviderSelection,
  resolveProactiveTurnDiffAction,
  resolveDraftHeroState,
  resolveWorktreeSetupProgress,
  isPaintOnlyThreadTimeline,
  MAX_HIDDEN_MOUNTED_TERMINAL_THREADS,
  peekHeldThreadTimeline,
  peekRememberedThreadTimeline,
  reconcileMountedTerminalThreadIds,
  rememberReadyThreadTimeline,
  resetHeldThreadTimeline,
  resolveDraftPromotionNavigationTarget,
  resolveSendEnvMode,
  resolveThreadMetadataUpdateForNextTurn,
  resolveThreadSwitchTimeline,
  scheduleEnvironmentReconnectWarning,
  codexArtifactTemplatePromptToAppend,
  shouldDockDraftHeroForSubmission,
  shouldReleaseTimelineAnchorForToolActivity,
  shouldRefocusComposerOnWindowFocus,
  shouldOpenProactivePullRequest,
  shouldOpenProactiveTurnDiff,
  shouldRenderPreviewMiniPlayer,
  branchMismatchKey,
  buildExpiredTerminalContextToastCopy,
  createLocalDispatchSnapshot,
  deriveCommittedServerUserMessageIds,
  deriveComposerSendState,
  deriveLockedProvider,
  dismissBranchMismatchForSession,
  getStartedThreadModelChangeBlockReason,
  hasEnvironmentReconnectWarningGraceElapsed,
  hasCompactableConversation,
  hasServerAcknowledgedLocalDispatch,
  isBranchMismatchDismissedForSession,
  resolveEffectiveInteractionMode,
  startNewThreadForProject,
  shouldShowBranchMismatchBanner,
  shouldShowPlanFollowUpPrompt,
  shouldWriteThreadErrorToCurrentServerThread,
  threadKeysShareEnvironment,
  timelineHasEphemeralPreviewUrls,
  waitForRevertedMessage,
  resolveProactiveSubagentsOfferRevision,
  hasThreadStartCheckpoint,
} from "./ChatView.logic";
import {
  deriveProactiveSubagentsKey,
  reconcileProjectedSubagent,
} from "./chat/threadSubagentsPanel.logic";

const environmentId = EnvironmentId.make("environment-local");
const projectId = ProjectId.make("project-1");
const threadId = ThreadId.make("thread-1");
const now = "2026-03-29T00:00:00.000Z";
const helloWorldTemplate: CodexArtifactTemplate = {
  artifactKind: "document",
  displayName: "Hello World",
  skillDirectory: "/Users/test/.codex/skills/artifact-template-hello-world",
  skillName: "artifact-template-hello-world",
};

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return makeThreadFixture({
    id: threadId,
    environmentId,
    projectId,
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    runtime: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

const completedTurn = {
  runId: RunId.make("turn-1"),
  status: "completed" as const,
  requestedAt: now,
  startedAt: "2026-03-29T00:00:01.000Z",
  completedAt: "2026-03-29T00:00:10.000Z",
  assistantMessageId: null,
};

const readySession = {
  status: "completed" as const,
  providerName: "codex",
  providerInstanceId: ProviderInstanceId.make("codex"),
  activeRunId: null,
  lastError: null,
  updatedAt: "2026-03-29T00:00:10.000Z",
};

describe("resolveDraftPromotionNavigationTarget", () => {
  const serverThreadRef = { environmentId, threadId };
  const preparingRun = {
    ...completedTurn,
    status: "preparing" as const,
    startedAt: null,
    completedAt: null,
  };

  it("stays on the draft until the server owns the send", () => {
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef,
        serverThread: makeThread({ latestRun: preparingRun }),
        backgroundSubmissionPending: false,
      }),
    ).toBeNull();
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef,
        serverThread: makeThread(),
        backgroundSubmissionPending: false,
      }),
    ).toBeNull();
  });

  it("promotes a persisted send while its worktree is still preparing", () => {
    const serverThread = makeThread({ latestRun: preparingRun, latestUserMessageAt: now });
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef,
        serverThread,
        backgroundSubmissionPending: false,
      }),
    ).toBe(serverThreadRef);
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef,
        serverThread,
        backgroundSubmissionPending: true,
      }),
    ).toBeNull();
  });

  it("navigates once the run starts or startup stops", () => {
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef,
        serverThread: makeThread({ latestRun: completedTurn }),
        backgroundSubmissionPending: false,
      }),
    ).toBe(serverThreadRef);
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef,
        serverThread: makeThread({
          latestRun: { ...preparingRun, status: "failed" as const },
        }),
        backgroundSubmissionPending: false,
      }),
    ).toBe(serverThreadRef);
  });

  it("defers while a background submission is pending", () => {
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef,
        serverThread: makeThread({ latestRun: completedTurn }),
        backgroundSubmissionPending: true,
      }),
    ).toBeNull();
  });
});

describe("resolveEffectiveInteractionMode", () => {
  it("forces build mode when legacy plan mode is disabled", () => {
    expect(
      resolveEffectiveInteractionMode({
        planModeEnabled: false,
        composerInteractionMode: "plan",
        threadInteractionMode: "plan",
      }),
    ).toBe("default");
  });

  it("uses the saved mode while legacy plan mode is enabled", () => {
    expect(
      resolveEffectiveInteractionMode({
        planModeEnabled: true,
        composerInteractionMode: null,
        threadInteractionMode: "plan",
      }),
    ).toBe("plan");
  });
});

describe("resolveThreadMetadataUpdateForNextTurn", () => {
  const modelSelection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  };

  it("updates a stale local thread branch to the active checkout", () => {
    expect(
      resolveThreadMetadataUpdateForNextTurn({
        currentModelSelection: modelSelection,
        currentBranch: "feature/thread",
        nextBranch: "feature/checkout",
      }),
    ).toEqual({ branch: "feature/checkout", worktreePath: null });
  });

  it("does not write metadata when the model and branch are unchanged", () => {
    expect(
      resolveThreadMetadataUpdateForNextTurn({
        currentModelSelection: modelSelection,
        nextModelSelection: modelSelection,
        currentBranch: "feature/current",
        nextBranch: "feature/current",
      }),
    ).toBeNull();
  });
});

it("only plays explicitly linked audio files still present in the checkpoint history", () => {
  using extract = vi.spyOn(markdownLinks, "extractMarkdownLinkHrefs");
  const messages = [{ role: "assistant" as const, text: "[listen](/workspace/mix.WAV)" }];
  const file = { path: "mix.WAV", kind: "modified" as const, additions: 1, deletions: 0 };
  const added = { files: [file, { ...file, path: "other.mp3" }] };
  expect(
    collectAudioArtifactPaths(
      [{ files: [{ ...file, path: "file.ts" }] }],
      [
        {
          role: "assistant",
          get text(): string {
            throw new Error("Scanned message text without an audio candidate");
          },
        },
      ],
      "/workspace",
    ),
  ).toEqual([]);
  expect(collectAudioArtifactPaths([added], messages, "/workspace")).toEqual(["mix.WAV"]);
  expect(collectAudioArtifactPaths([added], messages, "/workspace")).toEqual(["mix.WAV"]);
  expect(extract).toHaveBeenCalledOnce();
  expect(collectAudioArtifactPaths([added], messages, "/other")).toEqual([]);
  messages[0]!.text = "[second](/workspace/other.mp3)";
  expect(collectAudioArtifactPaths([added], messages, "/workspace")).toEqual(["other.mp3"]);
  messages[0]!.text = "[listen](/workspace/mix.WAV)";
  expect(
    collectAudioArtifactPaths(
      [added, { files: [{ ...file, kind: "deleted" }] }],
      messages,
      "/workspace",
    ),
  ).toEqual([]);
});

describe("deriveComposerSendState", () => {
  it("treats expired terminal pills as non-sendable content", () => {
    const state = deriveComposerSendState({
      prompt: "[Terminal 1](t3-context://v1/terminal/ctx-expired)",
      imageCount: 0,
      terminalContexts: [
        {
          id: "ctx-expired",
          threadId,
          terminalId: "default",
          terminalLabel: "Terminal 1",
          lineStart: 4,
          lineEnd: 4,
          text: "",
          createdAt: now,
        },
      ],
    });

    expect(state.trimmedPrompt).toBe("");
    expect(state.sendableTerminalContexts).toEqual([]);
    expect(state.expiredTerminalContextCount).toBe(1);
    expect(state.hasSendableContent).toBe(false);
  });

  it("keeps text sendable while excluding expired terminal pills", () => {
    const state = deriveComposerSendState({
      prompt: `yoo [Terminal 1](t3-context://v1/terminal/ctx-expired) waddup`,
      imageCount: 0,
      terminalContexts: [
        {
          id: "ctx-expired",
          threadId,
          terminalId: "default",
          terminalLabel: "Terminal 1",
          lineStart: 4,
          lineEnd: 4,
          text: "",
          createdAt: now,
        },
      ],
    });

    expect(state.trimmedPrompt).toBe("yoo  waddup");
    expect(state.expiredTerminalContextCount).toBe(1);
    expect(state.hasSendableContent).toBe(true);
  });

  it("treats element contexts as sendable content (no text, no images, no terminals)", () => {
    const state = deriveComposerSendState({
      prompt: "",
      imageCount: 0,
      terminalContexts: [],
      elementContextCount: 1,
    });

    expect(state.trimmedPrompt).toBe("");
    expect(state.expiredTerminalContextCount).toBe(0);
    expect(state.hasSendableContent).toBe(true);
  });

  it("does NOT treat zero element contexts as sendable", () => {
    expect(
      deriveComposerSendState({
        prompt: "",
        imageCount: 0,
        terminalContexts: [],
        elementContextCount: 0,
      }).hasSendableContent,
    ).toBe(false);
  });
});

describe("buildExpiredTerminalContextToastCopy", () => {
  it("formats empty and omission guidance", () => {
    expect(buildExpiredTerminalContextToastCopy(1, "empty")).toEqual({
      title: "Expired terminal context won't be sent",
      description: "Remove it or re-add it to include terminal output.",
    });
    expect(buildExpiredTerminalContextToastCopy(2, "omitted")).toEqual({
      title: "Expired terminal contexts omitted from message",
      description: "Re-add them if you want that terminal output included.",
    });
  });
});

describe("getStartedThreadModelChangeBlockReason", () => {
  const providers = [
    {
      instanceId: ProviderInstanceId.make("codex"),
    },
    {
      instanceId: ProviderInstanceId.make("grok"),
      requiresNewThreadForModelChange: true,
    },
  ];

  it("allows model changes before a provider session has started", () => {
    expect(
      getStartedThreadModelChangeBlockReason({
        providers,
        hasStartedSession: false,
        currentModelSelection: {
          instanceId: ProviderInstanceId.make("grok"),
          model: "grok-build",
        },
        nextModelSelection: {
          instanceId: ProviderInstanceId.make("grok"),
          model: "grok-other",
        },
      }),
    ).toBeNull();
  });

  it("allows unchanged model selections for restricted providers", () => {
    expect(
      getStartedThreadModelChangeBlockReason({
        providers,
        hasStartedSession: true,
        currentModelSelection: {
          instanceId: ProviderInstanceId.make("grok"),
          model: "grok-build",
        },
        nextModelSelection: {
          instanceId: ProviderInstanceId.make("grok"),
          model: "grok-build",
        },
      }),
    ).toBeNull();
  });

  it("allows a restricted model change when the current thread supports context handoff", () => {
    expect(
      getStartedThreadModelChangeBlockReason({
        providers,
        hasStartedSession: true,
        supportsProviderSwitchingViaHandoff: true,
        currentModelSelection: { instanceId: ProviderInstanceId.make("grok"), model: "grok-build" },
        nextModelSelection: { instanceId: ProviderInstanceId.make("grok"), model: "grok-other" },
      }),
    ).toBeNull();
  });

  it("blocks started-session model changes for providers that require a new thread", () => {
    expect(
      getStartedThreadModelChangeBlockReason({
        providers,
        hasStartedSession: true,
        currentModelSelection: {
          instanceId: ProviderInstanceId.make("grok"),
          model: "grok-build",
        },
        nextModelSelection: {
          instanceId: ProviderInstanceId.make("grok"),
          model: "grok-other",
        },
      }),
    ).toEqual({
      title: "Start a new chat to change models",
      description:
        "This provider does not allow switching models after a conversation has started.",
    });
  });
});

describe("resolveSendEnvMode", () => {
  it("keeps worktree mode only for git repositories", () => {
    expect(resolveSendEnvMode({ requestedEnvMode: "worktree", isGitRepo: true })).toBe("worktree");
    expect(resolveSendEnvMode({ requestedEnvMode: "worktree", isGitRepo: false })).toBe("local");
  });
});

describe("branchMismatchKey", () => {
  it("builds a key from thread id and both branches", () => {
    expect(branchMismatchKey("thread-1", { threadBranch: "feat/a", currentBranch: "feat/b" })).toBe(
      "thread-1:feat/a:feat/b",
    );
  });

  it("returns null without a thread or mismatch", () => {
    expect(branchMismatchKey(null, { threadBranch: "a", currentBranch: "b" })).toBeNull();
    expect(branchMismatchKey("thread-1", null)).toBeNull();
  });
});

describe("shouldShowBranchMismatchBanner", () => {
  const base = {
    hasMismatch: true,
    isDismissed: false,
    composerHasContent: false,
    wasShownForCurrentMismatch: false,
  };

  it("stays hidden during passive browsing (even though the composer autofocuses)", () => {
    expect(shouldShowBranchMismatchBanner(base)).toBe(false);
  });

  it("shows once the composer has draft content", () => {
    expect(shouldShowBranchMismatchBanner({ ...base, composerHasContent: true })).toBe(true);
  });

  it("stays mounted after the draft clears once shown for the current mismatch", () => {
    expect(shouldShowBranchMismatchBanner({ ...base, wasShownForCurrentMismatch: true })).toBe(
      true,
    );
  });

  it("never shows when dismissed or without a mismatch", () => {
    expect(
      shouldShowBranchMismatchBanner({ ...base, composerHasContent: true, isDismissed: true }),
    ).toBe(false);
    expect(
      shouldShowBranchMismatchBanner({ ...base, composerHasContent: true, hasMismatch: false }),
    ).toBe(false);
  });
});

describe("shouldShowPlanFollowUpPrompt", () => {
  const base = {
    pendingUserInputCount: 0,
    interactionMode: "plan" as const,
    latestTurnSettled: true,
    hasActionableProposedPlan: true,
    hasComposerAttachments: false,
  };

  it("shows plan actions for a settled actionable plan without attachments", () => {
    expect(shouldShowPlanFollowUpPrompt(base)).toBe(true);
  });

  it("hides plan actions while the composer has staged attachments", () => {
    expect(shouldShowPlanFollowUpPrompt({ ...base, hasComposerAttachments: true })).toBe(false);
  });

  it("preserves the existing plan follow-up gates", () => {
    expect(shouldShowPlanFollowUpPrompt({ ...base, pendingUserInputCount: 1 })).toBe(false);
    expect(shouldShowPlanFollowUpPrompt({ ...base, interactionMode: "default" })).toBe(false);
    expect(shouldShowPlanFollowUpPrompt({ ...base, latestTurnSettled: false })).toBe(false);
    expect(shouldShowPlanFollowUpPrompt({ ...base, hasActionableProposedPlan: false })).toBe(false);
  });
});
describe("session branch mismatch dismissal", () => {
  it("tracks dismissed keys and treats other keys as active", () => {
    expect(isBranchMismatchDismissedForSession("t1:a:b")).toBe(false);
    dismissBranchMismatchForSession("t1:a:b");
    expect(isBranchMismatchDismissedForSession("t1:a:b")).toBe(true);
    expect(isBranchMismatchDismissedForSession("t1:a:c")).toBe(false);
    expect(isBranchMismatchDismissedForSession(null)).toBe(false);
  });
});

describe("reconcileMountedTerminalThreadIds", () => {
  it("keeps open threads and makes the active thread most recent", () => {
    expect(
      reconcileMountedTerminalThreadIds({
        currentThreadIds: ["thread-a", "thread-b", "thread-c"],
        openThreadIds: ["thread-a", "thread-b", "thread-c"],
        activeThreadId: "thread-a",
        activeThreadTerminalOpen: true,
        maxHiddenThreadCount: 2,
      }),
    ).toEqual(["thread-b", "thread-c", "thread-a"]);
  });

  it("drops closed threads and enforces the hidden mounted cap", () => {
    const ids = Array.from(
      { length: MAX_HIDDEN_MOUNTED_TERMINAL_THREADS + 2 },
      (_, index) => `thread-${index}`,
    );
    expect(
      reconcileMountedTerminalThreadIds({
        currentThreadIds: ids,
        openThreadIds: ids.slice(1),
        activeThreadId: null,
        activeThreadTerminalOpen: false,
      }),
    ).toEqual(ids.slice(-MAX_HIDDEN_MOUNTED_TERMINAL_THREADS));
  });
});

describe("shouldWriteThreadErrorToCurrentServerThread", () => {
  it("requires the environment, route thread, and target thread to match", () => {
    const routeThreadRef = { environmentId, threadId };

    expect(
      shouldWriteThreadErrorToCurrentServerThread({
        serverThread: { environmentId, id: threadId },
        routeThreadRef,
        targetThreadId: threadId,
      }),
    ).toBe(true);
    expect(
      shouldWriteThreadErrorToCurrentServerThread({
        serverThread: null,
        routeThreadRef,
        targetThreadId: threadId,
      }),
    ).toBe(false);
  });
});

describe("startNewThreadForProject", () => {
  it("starts a thread through the supplied shared handler for the active project", () => {
    const calls: Array<{ environmentId: EnvironmentId; projectId: ProjectId }> = [];
    const projectRef = { environmentId, projectId };

    expect(
      startNewThreadForProject(projectRef, (nextProjectRef) => {
        calls.push(nextProjectRef);
        return Promise.resolve();
      }),
    ).toBe(true);
    expect(calls).toEqual([projectRef]);
  });

  it("does nothing when the active project is unavailable", () => {
    let called = false;

    expect(
      startNewThreadForProject(null, () => {
        called = true;
        return Promise.resolve();
      }),
    ).toBe(false);
    expect(called).toBe(false);
  });
});

describe("isThreadEnvironmentLocked", () => {
  it.each([
    { name: "an empty unbound thread", providerThread: null, expected: false },
    {
      name: "an imported session bound before its first run",
      providerThread: "imported",
      expected: true,
    },
  ])("locks $name: $expected", ({ providerThread, expected }) => {
    expect(
      isThreadEnvironmentLocked({
        messageCount: 0,
        hasRuntime: false,
        activeProviderThreadId:
          providerThread === null ? null : ProviderThreadId.make(providerThread),
      }),
    ).toBe(expected);
  });
});

describe("buildExpiredTerminalContextToastCopy", () => {
  it("refers to several expired contexts as them", () => {
    expect(buildExpiredTerminalContextToastCopy(2, "empty")).toEqual({
      title: "Expired terminal contexts won't be sent",
      description: "Remove them or re-add them to include terminal output.",
    });
    expect(buildExpiredTerminalContextToastCopy(2, "omitted")).toEqual({
      title: "Expired terminal contexts omitted from message",
      description: "Re-add them if you want that terminal output included.",
    });
    expect(buildExpiredTerminalContextToastCopy(1, "omitted").description).toBe(
      "Re-add it if you want that terminal output included.",
    );
  });
});

describe("hasServerAcknowledgedLocalDispatch", () => {
  it("does not acknowledge unchanged server state", () => {
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: completedTurn, runtime: readySession }),
    );

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "ready",
        latestRun: completedTurn,
        runtime: readySession,
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(false);
  });

  it("acknowledges a settled newer background turn", () => {
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: completedTurn, runtime: readySession }),
      { submissionIntent: "background" },
    );
    const newerTurn = {
      ...completedTurn,
      runId: RunId.make("turn-2"),
      requestedAt: "2026-03-29T00:01:00.000Z",
      startedAt: "2026-03-29T00:01:01.000Z",
      completedAt: "2026-03-29T00:01:30.000Z",
    };

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "ready",
        latestRun: newerTurn,
        runtime: { ...readySession, updatedAt: newerTurn.completedAt },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });

  it("holds a first send while the thread shell still reports a preparing run", () => {
    const localDispatch = createLocalDispatchSnapshot(makeThread());
    const preparingRun = {
      ...completedTurn,
      status: "preparing" as const,
      startedAt: null,
      completedAt: null,
    };

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "disconnected",
        latestRun: preparingRun,
        runtime: { ...readySession, status: "preparing", activeRunId: preparingRun.runId },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(false);
  });

  it.each([
    ["queued", "message-queued", true],
    ["queued", "message-before-send", false],
    ["preparing", "message-queued", false],
    ["starting", "message-queued", false],
  ] as const)("acknowledges %s with latest message %s: %s", (status, messageId, acknowledged) => {
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: completedTurn, runtime: readySession }),
      { latestUserMessageId: MessageId.make("message-before-send") },
    );
    // The shell hides the silent compaction run, so its runtime reports the queued message's run.
    const queuedRun = {
      ...completedTurn,
      runId: RunId.make("turn-queued"),
      status: "queued" as const,
      requestedAt: "2026-03-29T00:01:00.000Z",
      startedAt: null,
      completedAt: null,
    };

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: queuedRun,
        latestUserMessageId: MessageId.make(messageId),
        runtime: { ...readySession, status },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(acknowledged);
  });

  it("waits for the matching running turn before acknowledging", () => {
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: completedTurn, runtime: readySession }),
    );
    const runningTurn = {
      ...completedTurn,
      runId: RunId.make("turn-2"),
      status: "running" as const,
      requestedAt: "2026-03-29T00:01:00.000Z",
      startedAt: "2026-03-29T00:01:01.000Z",
      completedAt: null,
    };

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: runningTurn,
        runtime: {
          ...readySession,
          status: "running",
          activeRunId: RunId.make("turn-other"),
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(false);
    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: runningTurn,
        runtime: {
          ...readySession,
          status: "running",
          activeRunId: runningTurn.runId,
        },
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });

  it("acknowledges a steering message projected onto the current running run", () => {
    const runningRun = {
      ...completedTurn,
      status: "running" as const,
      completedAt: null,
    };
    const runningRuntime = {
      ...readySession,
      status: "running" as const,
      activeRunId: runningRun.runId,
    };
    const localDispatch = createLocalDispatchSnapshot(
      makeThread({ latestRun: runningRun, runtime: runningRuntime }),
      { latestUserMessageId: MessageId.make("message-before-steer") },
    );

    expect(
      hasServerAcknowledgedLocalDispatch({
        localDispatch,
        phase: "running",
        latestRun: runningRun,
        latestUserMessageId: MessageId.make("message-steer"),
        runtime: runningRuntime,
        hasPendingApproval: false,
        hasPendingUserInput: false,
        threadError: null,
      }),
    ).toBe(true);
  });

  it("acknowledges pending user interaction and errors immediately", () => {
    const localDispatch = createLocalDispatchSnapshot(makeThread());
    const common = {
      localDispatch,
      phase: "ready" as const,
      latestRun: null,
      runtime: null,
      hasPendingApproval: false,
      hasPendingUserInput: false,
      threadError: null,
    };

    expect(hasServerAcknowledgedLocalDispatch({ ...common, hasPendingApproval: true })).toBe(true);
    expect(hasServerAcknowledgedLocalDispatch({ ...common, hasPendingUserInput: true })).toBe(true);
    expect(hasServerAcknowledgedLocalDispatch({ ...common, threadError: "failed" })).toBe(true);
  });
});

describe("deriveCommittedServerUserMessageIds", () => {
  it("tracks only committed user turn items, not assistant rows or projection-only messages", () => {
    const turnStartId = MessageId.make("message-turn-start");
    const steerId = MessageId.make("message-steer");
    const assistantId = MessageId.make("message-assistant");
    const committedAt = DateTime.makeUnsafe("2026-06-26T17:50:15.180Z");
    const runId = RunId.make("run:thread:thread-1:ordinal:1");
    const visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("turn-item:message-turn-start"),
        item: {
          id: TurnItemId.make("turn-item:message-turn-start"),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: committedAt,
          completedAt: committedAt,
          updatedAt: committedAt,
          createdBy: "user",
          creationSource: "web",
          type: "user_message",
          messageId: turnStartId,
          inputIntent: "turn_start",
          text: "start",
          attachments: [],
        },
      },
      {
        position: 1,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("turn-item:message-assistant"),
        item: {
          id: TurnItemId.make("turn-item:message-assistant"),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "completed",
          title: null,
          startedAt: committedAt,
          completedAt: committedAt,
          updatedAt: committedAt,
          type: "assistant_message",
          messageId: assistantId,
          text: "working",
          streaming: false,
        },
      },
      {
        position: 2,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("turn-item:message-steer"),
        item: {
          id: TurnItemId.make("turn-item:message-steer"),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "completed",
          title: null,
          startedAt: committedAt,
          completedAt: committedAt,
          updatedAt: committedAt,
          createdBy: "user",
          creationSource: "web",
          type: "user_message",
          messageId: steerId,
          inputIntent: "steer",
          text: "continue",
          attachments: [],
        },
      },
    ];

    expect(deriveCommittedServerUserMessageIds(visibleTurnItems)).toEqual(
      new Set([turnStartId, steerId]),
    );
  });
});

describe("agent browser close confirmation", () => {
  const surfaces = [
    { id: "browser:one", kind: "preview", resourceId: "tab-1" },
    { id: "browser:two", kind: "preview", resourceId: "tab-2" },
    { id: "diff", kind: "diff" },
  ] satisfies RightPanelSurface[];

  it("only warns for browsers under active agent control", () => {
    expect(
      agentControlledBrowserCloseConfirmation(surfaces, {
        "tab-1": { controller: "none" },
        "tab-2": { controller: "human" },
      }),
    ).toBeNull();

    expect(
      agentControlledBrowserCloseConfirmation([surfaces[0]!], {
        "tab-1": { controller: "agent" },
      }),
    ).toBe(
      [
        "Close browser while the agent is using it?",
        "The agent is actively controlling this browser. Closing it may interrupt the current browser action.",
      ].join("\n"),
    );
  });

  it("counts every agent-controlled browser in a bulk close", () => {
    expect(
      agentControlledBrowserCloseConfirmation(surfaces, {
        "tab-1": { controller: "agent" },
        "tab-2": { controller: "agent" },
      }),
    ).toContain("Close 2 browsers");
  });
});

describe("floating browser preview", () => {
  it("only hides the duplicate while the same browser is rendered in the panel", () => {
    expect(shouldRenderPreviewMiniPlayer(null, null)).toBe(false);
    expect(
      shouldRenderPreviewMiniPlayer(
        { kind: "browser", tabId: "tab-1" },
        {
          id: "browser:one",
          kind: "preview",
          resourceId: "tab-1",
        },
      ),
    ).toBe(false);
    expect(
      shouldRenderPreviewMiniPlayer(
        { kind: "browser", tabId: "tab-1" },
        {
          id: "browser:two",
          kind: "preview",
          resourceId: "tab-2",
        },
      ),
    ).toBe(true);
    expect(
      shouldRenderPreviewMiniPlayer(
        { kind: "browser", tabId: "tab-1" },
        { id: "diff", kind: "diff" },
      ),
    ).toBe(true);
  });
});

describe("proactive panels", () => {
  it("opens an existing pull request on entry and follows newly observed links", () => {
    expect(shouldOpenProactivePullRequest(undefined, "project:repo:42")).toBe(true);
    expect(shouldOpenProactivePullRequest(null, "project:repo:42")).toBe(true);
    expect(shouldOpenProactivePullRequest("project:repo:42", "project:repo:42")).toBe(false);
    expect(shouldOpenProactivePullRequest("project:repo:42", null)).toBe(false);
  });

  it("opens a completed diff on entry or when the observed running turn settles", () => {
    const turnId = RunId.make("turn-1");
    expect(
      shouldOpenProactiveTurnDiff({
        previousRunningTurnId: undefined,
        runningTurnId: null,
        settledTurnId: turnId,
        turnCompleted: true,
      }),
    ).toBe(true);
    expect(
      shouldOpenProactiveTurnDiff({
        previousRunningTurnId: turnId,
        runningTurnId: null,
        settledTurnId: turnId,
        turnCompleted: true,
      }),
    ).toBe(true);
    expect(
      shouldOpenProactiveTurnDiff({
        previousRunningTurnId: turnId,
        runningTurnId: RunId.make("turn-2"),
        settledTurnId: turnId,
        turnCompleted: true,
      }),
    ).toBe(false);
    expect(
      shouldOpenProactiveTurnDiff({
        previousRunningTurnId: turnId,
        runningTurnId: null,
        settledTurnId: turnId,
        turnCompleted: false,
      }),
    ).toBe(false);
  });
});

describe("artifact template composer insertion", () => {
  it("does not insert an already-present prompt", () => {
    const prompt = "Create a document using this $artifact-template-hello-world about…";

    expect(codexArtifactTemplatePromptToAppend(prompt, helloWorldTemplate)).toBeNull();
  });
});

describe("draft hero submission transition", () => {
  it("does not dock the composer before a background submission", () => {
    expect(
      shouldDockDraftHeroForSubmission({
        isDraftHeroState: true,
        activeThreadKey: "environment-local:thread-1",
        submissionIntent: "background",
      }),
    ).toBe(false);
  });

  it("leaves the hero layout while a worktree setup card is on the timeline", () => {
    expect(
      resolveDraftHeroState({
        isLocalDraftThread: true,
        hasTimelineEntries: false,
        isWorking: false,
        draftHeroDockRequested: false,
        backgroundSubmissionPending: false,
        hasWorktreeSetupCard: true,
      }),
    ).toBe(false);
    expect(
      resolveDraftHeroState({
        isLocalDraftThread: true,
        hasTimelineEntries: false,
        isWorking: false,
        draftHeroDockRequested: false,
        backgroundSubmissionPending: true,
        hasWorktreeSetupCard: true,
      }),
    ).toBe(false);
  });

  it("keeps the composer in the hero layout until navigation after server promotion", () => {
    expect(
      resolveDraftHeroState({
        isLocalDraftThread: false,
        hasTimelineEntries: true,
        isWorking: true,
        draftHeroDockRequested: false,
        backgroundSubmissionPending: true,
      }),
    ).toBe(true);
  });

  it("does not auto-navigate a background submission after server promotion", () => {
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: { environmentId, threadId },
        serverThread: makeThread({ latestRun: completedTurn }),
        backgroundSubmissionPending: true,
      }),
    ).toBeNull();
  });
});

describe("hasCompactableConversation", () => {
  const at = DateTime.makeUnsafe("2026-10-26T08:00:00.000Z");
  const runId = RunId.make("run:thread:thread-1:ordinal:1");
  const itemBase = (id: string, ordinal: number) => ({
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  });
  const userMessage = (text: string): OrchestrationV2ProjectedTurnItem => ({
    position: 0,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: TurnItemId.make("turn-item:user"),
    item: {
      ...itemBase("turn-item:user", 1),
      createdBy: "user",
      creationSource: "web",
      type: "user_message",
      messageId: MessageId.make("message-user"),
      inputIntent: "turn_start",
      text,
      attachments: [],
    },
  });
  const assistantMessage: OrchestrationV2ProjectedTurnItem = {
    position: 1,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: TurnItemId.make("turn-item:assistant"),
    item: {
      ...itemBase("turn-item:assistant", 2),
      type: "assistant_message",
      messageId: MessageId.make("message-assistant"),
      text: "done",
      streaming: false,
    },
  };

  it("counts a user message beyond the loaded page", () => {
    expect(
      hasCompactableConversation({
        visibleTurnItems: [assistantMessage],
        hasMoreHistory: true,
        latestUserMessageAt: "2026-10-26T08:00:00.000Z",
      }),
    ).toBe(true);
  });

  it("stays unavailable when the thread never had a user message", () => {
    expect(
      hasCompactableConversation({
        visibleTurnItems: [assistantMessage],
        hasMoreHistory: true,
        latestUserMessageAt: null,
      }),
    ).toBe(false);
  });

  it("does not count a lone /compact on a fully loaded thread", () => {
    expect(
      hasCompactableConversation({
        visibleTurnItems: [userMessage("/compact"), assistantMessage],
        hasMoreHistory: false,
        latestUserMessageAt: "2026-10-26T08:00:00.000Z",
      }),
    ).toBe(false);
  });
});

describe("resolveThreadSwitchTimeline", () => {
  afterEach(() => {
    resetHeldThreadTimeline();
  });

  const held = { threadKey: "env-1:thread-a", entries: ["a1", "a2"] };

  it("keeps the previous thread's entries while the next thread is loading", () => {
    expect(
      resolveThreadSwitchTimeline({
        loading: true,
        activeThreadKey: "env-1:thread-b",
        nextEntries: [],
        lastReady: held,
      }),
    ).toEqual({ entries: ["a1", "a2"], displayThreadKey: "env-1:thread-a" });
  });

  it("shows the new thread once its detail is ready", () => {
    expect(
      resolveThreadSwitchTimeline({
        loading: false,
        activeThreadKey: "env-1:thread-b",
        nextEntries: ["b1"],
        lastReady: held,
      }),
    ).toEqual({ entries: ["b1"], displayThreadKey: "env-1:thread-b" });
  });

  it("does not invent a timeline on the first open of a thread", () => {
    expect(
      resolveThreadSwitchTimeline({
        loading: true,
        activeThreadKey: "env-1:thread-a",
        nextEntries: [],
        lastReady: null,
      }),
    ).toEqual({ entries: [], displayThreadKey: "env-1:thread-a" });
  });

  it("keeps the held thread workspace cwd with the snapshot", () => {
    rememberReadyThreadTimeline({
      ...held,
      markdownCwd: "/repo/a",
      workspaceRoot: "/repo/a",
    });
    expect(peekHeldThreadTimeline<string[]>()).toEqual({
      ...held,
      markdownCwd: "/repo/a",
      workspaceRoot: "/repo/a",
    });
  });

  it("survives a ChatView remount by remembering the last ready timeline", () => {
    rememberReadyThreadTimeline(held);
    expect(peekHeldThreadTimeline<string[]>()).toEqual(held);
    expect(
      resolveThreadSwitchTimeline({
        loading: true,
        activeThreadKey: "env-1:thread-b",
        nextEntries: [],
      }),
    ).toEqual({ entries: ["a1", "a2"], displayThreadKey: "env-1:thread-a" });
  });

  it("paints a remembered destination instead of the last-viewed thread", () => {
    rememberReadyThreadTimeline(held);
    rememberReadyThreadTimeline({ threadKey: "env-1:thread-b", entries: ["b1", "b2"] });
    expect(peekRememberedThreadTimeline<string[]>("env-1:thread-a")).toEqual(["a1", "a2"]);
    expect(
      resolveThreadSwitchTimeline({
        loading: true,
        activeThreadKey: "env-1:thread-a",
        nextEntries: [],
      }),
    ).toEqual({ entries: ["a1", "a2"], displayThreadKey: "env-1:thread-a" });
  });

  it("prefers live entries over a remembered snapshot", () => {
    rememberReadyThreadTimeline({ threadKey: "env-1:thread-b", entries: ["stale-b"] });
    expect(
      resolveThreadSwitchTimeline({
        loading: false,
        activeThreadKey: "env-1:thread-b",
        nextEntries: ["fresh-b"],
      }),
    ).toEqual({ entries: ["fresh-b"], displayThreadKey: "env-1:thread-b" });
  });

  it("does not keep a remembered snapshot on a resolved empty thread", () => {
    rememberReadyThreadTimeline(held);
    expect(
      resolveThreadSwitchTimeline({
        loading: false,
        activeThreadKey: "env-1:thread-a",
        nextEntries: [],
      }),
    ).toEqual({ entries: [], displayThreadKey: "env-1:thread-a" });
  });

  it("does not hold another environment's timeline across a jump", () => {
    expect(threadKeysShareEnvironment("env-1:thread-a", "env-2:thread-b")).toBe(false);
    expect(
      resolveThreadSwitchTimeline({
        loading: true,
        activeThreadKey: "env-2:thread-b",
        nextEntries: [],
        lastReady: held,
      }),
    ).toEqual({ entries: [], displayThreadKey: "env-2:thread-b" });
  });

  it("treats a foreign held timeline as paint-only", () => {
    expect(isPaintOnlyThreadTimeline("env-1:thread-a", "env-1:thread-b")).toBe(true);
    expect(isPaintOnlyThreadTimeline("env-1:thread-b", "env-1:thread-b")).toBe(false);
  });

  it("does not remember a timeline that still has handoff blob previews", () => {
    expect(
      timelineHasEphemeralPreviewUrls([
        {
          kind: "message",
          message: {
            id: MessageId.make("preview-message"),
            role: "user",
            text: "Preview",
            runId: null,
            streaming: false,
            createdAt: "2026-09-10T12:00:00.000Z",
            updatedAt: "2026-09-10T12:00:00.000Z",
            attachments: [
              {
                type: "image",
                id: "preview",
                name: "preview.png",
                mimeType: "image/png",
                sizeBytes: 1,
                previewUrl: "blob:handoff",
              },
            ],
          },
        },
      ]),
    ).toBe(true);
    expect(
      timelineHasEphemeralPreviewUrls([
        {
          kind: "message",
          message: {
            id: MessageId.make("preview-message"),
            role: "user",
            text: "Preview",
            runId: null,
            streaming: false,
            createdAt: "2026-09-10T12:00:00.000Z",
            updatedAt: "2026-09-10T12:00:00.000Z",
            attachments: [
              {
                type: "image",
                id: "preview",
                name: "preview.png",
                mimeType: "image/png",
                sizeBytes: 1,
                previewUrl: "https://cdn.example/a.png",
              },
            ],
          },
        },
      ]),
    ).toBe(false);
  });
});

describe("shouldReleaseTimelineAnchorForToolActivity", () => {
  const activeTurnId = RunId.make("active-turn");
  const anchorMessageId = MessageId.make("anchored-message");
  const activeToolEntry = {
    id: "tool-entry",
    kind: "work" as const,
    createdAt: now,
    entry: {
      id: "active-tool",
      createdAt: now,
      runId: activeTurnId,
      label: "Run command",
      tone: "tool" as const,
      command: "git status",
    },
  };

  it("releases the send anchor for tool activity in the active turn", () => {
    expect(
      shouldReleaseTimelineAnchorForToolActivity({
        anchorMessageId,
        liveFollowEnabled: true,
        runningTurnId: activeTurnId,
        timelineEntries: [activeToolEntry],
      }),
    ).toBe(true);
  });

  it("keeps the anchor while the user reads history", () => {
    expect(
      shouldReleaseTimelineAnchorForToolActivity({
        anchorMessageId,
        liveFollowEnabled: false,
        runningTurnId: activeTurnId,
        timelineEntries: [activeToolEntry],
      }),
    ).toBe(false);
  });

  it("ignores tool activity from earlier turns", () => {
    expect(
      shouldReleaseTimelineAnchorForToolActivity({
        anchorMessageId,
        liveFollowEnabled: true,
        runningTurnId: activeTurnId,
        timelineEntries: [
          {
            ...activeToolEntry,
            entry: {
              ...activeToolEntry.entry,
              runId: RunId.make("previous-turn"),
            },
          },
        ],
      }),
    ).toBe(false);
  });

  it("ignores thinking and error rows without tool activity", () => {
    expect(
      shouldReleaseTimelineAnchorForToolActivity({
        anchorMessageId,
        liveFollowEnabled: true,
        runningTurnId: activeTurnId,
        timelineEntries: [
          {
            ...activeToolEntry,
            entry: {
              id: "thinking-entry",
              createdAt: now,
              runId: activeTurnId,
              label: "Thinking",
              tone: "thinking",
            },
          },
          {
            ...activeToolEntry,
            id: "error-entry",
            entry: {
              id: "error-entry",
              createdAt: now,
              runId: activeTurnId,
              label: "Provider error",
              tone: "error",
            },
          },
        ],
      }),
    ).toBe(false);
  });

  it("does nothing without an anchor or running turn", () => {
    const input = {
      anchorMessageId,
      liveFollowEnabled: true,
      runningTurnId: activeTurnId,
      timelineEntries: [activeToolEntry],
    };

    expect(shouldReleaseTimelineAnchorForToolActivity({ ...input, anchorMessageId: null })).toBe(
      false,
    );
    expect(shouldReleaseTimelineAnchorForToolActivity({ ...input, runningTurnId: null })).toBe(
      false,
    );
  });
});

describe("environment reconnect warning grace", () => {
  afterEach(() => vi.useRealTimers());

  it("shows a persistent reconnect after the grace period", () => {
    vi.useFakeTimers();
    const showWarning = vi.fn();

    scheduleEnvironmentReconnectWarning(showWarning);
    vi.advanceTimersByTime(ENVIRONMENT_RECONNECT_WARNING_GRACE_MS - 1);
    expect(showWarning).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(showWarning).toHaveBeenCalledOnce();
  });

  it("cancels the warning when the connection recovers during the grace period", () => {
    vi.useFakeTimers();
    const showWarning = vi.fn();

    const cancel = scheduleEnvironmentReconnectWarning(showWarning);
    cancel();
    vi.advanceTimersByTime(ENVIRONMENT_RECONNECT_WARNING_GRACE_MS);

    expect(showWarning).not.toHaveBeenCalled();
  });

  it("does not reuse elapsed grace from another environment", () => {
    const anotherEnvironmentId = EnvironmentId.make("environment-remote");

    expect(hasEnvironmentReconnectWarningGraceElapsed(environmentId, environmentId)).toBe(true);
    expect(hasEnvironmentReconnectWarningGraceElapsed(anotherEnvironmentId, environmentId)).toBe(
      false,
    );
  });
});

describe("resolveComposerProviderSelection", () => {
  const catalogModels: ServerProvider["models"] = [
    { slug: "gemini-pro", name: "Gemini Pro", isCustom: false, capabilities: null },
  ];

  function entry(driver: string, instanceId = driver, overrides: Partial<ServerProvider> = {}) {
    return deriveProviderInstanceEntries([
      {
        driver: ProviderDriverKind.make(driver),
        instanceId: ProviderInstanceId.make(instanceId),
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: now,
        models: [{ slug: "test", name: "Test", isCustom: false, capabilities: null }],
        slashCommands: [],
        skills: [],
        ...overrides,
      },
    ])[0]!;
  }

  function importedThread(instanceId: ProviderInstanceId) {
    return makeThread({
      modelSelection: { instanceId, model: "default" },
      itemCount: 1,
    });
  }

  it.each([
    ["claudeAgent", "claude_work"],
    ["codex", "codex_work"],
    ["ollama", "local_models"],
  ])("keeps imported %s history selectable through its custom instance", (driver, instanceId) => {
    const importedEntry = entry(driver, instanceId);
    const entries = [entry(driver === "codex" ? "claudeAgent" : "codex"), importedEntry];
    const thread = importedThread(importedEntry.instanceId);
    const lockedProvider = deriveLockedProvider({
      thread,
      selectedProvider: entries[0]!.instanceId,
      threadProvider: thread.modelSelection.instanceId,
      providers: entries.map((entry) => entry.snapshot),
    });

    expect(thread.runtime).toBeNull();
    expect(lockedProvider).toBe(driver);
    expect(
      resolveComposerProviderSelection({
        entries,
        candidateInstanceIds: [thread.modelSelection.instanceId],
        lockedProvider,
        lockedInstanceId: thread.modelSelection.instanceId,
      }).selectedProviderEntry?.instanceId,
    ).toBe(importedEntry.instanceId);
  });

  it("keeps the session driver authoritative over instance and draft selections", () => {
    const selected = entry("claudeAgent", "claude_work");
    const sessionEntry = entry("ollama", "local_models");
    const thread = importedThread(selected.instanceId);

    expect(
      deriveLockedProvider({
        thread: {
          ...thread,
          runtime: {
            ...readySession,
            providerName: sessionEntry.driverKind,
            providerInstanceId: sessionEntry.instanceId,
          },
        },
        selectedProvider: selected.instanceId,
        threadProvider: thread.modelSelection.instanceId,
        providers: [selected.snapshot, sessionEntry.snapshot],
      }),
    ).toBe(sessionEntry.driverKind);
  });

  it.each(["missing", "disabled"] as const)(
    "does not move imported history to another driver when its instance is %s",
    (state) => {
      const imported = entry("claudeAgent", "claude_work", { enabled: false });
      const other = entry("codex");
      const entries = state === "missing" ? [other] : [other, imported];
      const thread = importedThread(imported.instanceId);
      const lockedProvider = deriveLockedProvider({
        thread,
        selectedProvider: other.instanceId,
        threadProvider: thread.modelSelection.instanceId,
        providers: entries.map((entry) => entry.snapshot),
      });

      expect(lockedProvider).not.toBeNull();
      expect(
        resolveComposerProviderSelection({
          entries,
          candidateInstanceIds: [other.instanceId, imported.instanceId],
          lockedProvider,
          lockedInstanceId: imported.instanceId,
        }).selectedProviderEntry,
      ).toBeUndefined();
    },
  );

  it("leaves a new draft free to select a different driver", () => {
    const original = entry("claudeAgent", "claude_work");
    const selected = entry("codex", "codex_work");
    expect(
      deriveLockedProvider({
        thread: makeThread({
          modelSelection: { instanceId: original.instanceId, model: "default" },
        }),
        selectedProvider: selected.instanceId,
        threadProvider: original.instanceId,
        providers: [original.snapshot, selected.snapshot],
      }),
    ).toBeNull();
  });

  it("uses the custom instance's capability instead of the default instance", () => {
    const defaultEntry = entry("antigravity", "antigravity", {
      showInteractionModeToggle: true,
    });
    const customEntry = entry("antigravity", "google_work", {
      showInteractionModeToggle: false,
    });
    const selection = resolveComposerProviderSelection({
      entries: [defaultEntry, customEntry],
      candidateInstanceIds: [customEntry.instanceId],
      lockedProvider: null,
      lockedInstanceId: null,
    });

    expect(selection.selectedProviderEntry?.instanceId).toBe(customEntry.instanceId);
    expect(
      resolveComposerInteractionMode({
        provider: selection.selectedProviderEntry?.snapshot,
        planModeEnabled: true,
        interactionMode: "plan",
      }),
    ).toEqual({ enabled: false, interactionMode: "default" });
  });

  it("uses the fallback provider's plan capability after the draft's instance is disabled", () => {
    const disabledEntry = entry("antigravity", "antigravity", {
      enabled: false,
      showInteractionModeToggle: false,
    });
    const fallbackEntry = entry("codex");
    const selection = resolveComposerProviderSelection({
      entries: [disabledEntry, fallbackEntry],
      candidateInstanceIds: [disabledEntry.instanceId],
      lockedProvider: null,
      lockedInstanceId: null,
    });

    expect(selection.selectedProviderEntry?.instanceId).toBe(fallbackEntry.instanceId);
    expect(
      resolveComposerInteractionMode({
        provider: selection.selectedProviderEntry?.snapshot,
        planModeEnabled: true,
        interactionMode: "plan",
      }),
    ).toEqual({ enabled: true, interactionMode: "plan" });
  });

  it("keeps a signed-out selection instead of silently switching providers", () => {
    const signedOutEntry = entry("antigravity", "google_work", {
      status: "error",
      auth: { status: "unauthenticated" },
      models: catalogModels,
    });
    const selection = resolveComposerProviderSelection({
      entries: [entry("codex"), signedOutEntry],
      candidateInstanceIds: [signedOutEntry.instanceId],
      lockedProvider: null,
      lockedInstanceId: null,
    });

    expect(selection.selectedProviderEntry?.instanceId).toBe(signedOutEntry.instanceId);
    expect(
      getAntigravitySendBlockReason(selection.selectedProviderEntry?.snapshot, "gemini-pro"),
    ).toBe("Sign in to Antigravity in provider settings before sending.");
  });

  it("blocks sends until the selected Antigravity profile is installed", () => {
    const provider = entry("antigravity", "google_work", {
      installed: false,
      models: catalogModels,
    }).snapshot;

    expect(getAntigravitySendBlockReason(provider, "gemini-pro")).toBe(
      "Install Antigravity in provider settings before sending.",
    );
  });

  it("lets Antigravity check saved credentials when resuming after a restart", () => {
    const provider = entry("antigravity", "google_work", {
      status: "warning",
      auth: { status: "unknown" },
      models: [],
    }).snapshot;

    expect(getAntigravitySendBlockReason(provider, "gemini-pro")).toBeNull();
    expect(getAntigravitySendBlockReason(provider, ANTIGRAVITY_DEFAULT_MODEL)).toBeNull();
    expect(
      getAntigravitySendBlockReason({ ...provider, models: catalogModels }, "gemini-pro"),
    ).toBeNull();
    expect(getAntigravitySendBlockReason(provider, "")).toBe(
      "Choose an Antigravity model before sending.",
    );
  });

  it("blocks saved model sends until Antigravity loads its account catalog", () => {
    expect(
      getAntigravitySendBlockReason(
        entry("antigravity", "antigravity", { models: [] }).snapshot,
        "gemini-pro",
      ),
    ).toBe("Refresh Antigravity models in provider settings before sending.");
  });

  it("blocks an empty Antigravity selection after the catalog has loaded", () => {
    const provider = entry("antigravity", "google_work", { models: catalogModels }).snapshot;

    expect(getAntigravitySendBlockReason(provider, "")).toBe(
      "Choose an Antigravity model before sending.",
    );
  });

  it("blocks a saved model that a ready catalog no longer lists", () => {
    const provider = entry("antigravity", "google_work", {
      status: "ready",
      models: catalogModels,
    }).snapshot;

    expect(getAntigravitySendBlockReason(provider, "saved-model-not-in-current-catalog")).toBe(
      "That Antigravity model is no longer available. Choose another model.",
    );
    expect(getAntigravitySendBlockReason(provider, "gemini-pro")).toBeNull();
  });

  it("allows a saved native model to retry after a provider error without changing it", () => {
    const provider = entry("antigravity", "google_work", {
      status: "error",
      models: catalogModels,
    }).snapshot;

    expect(
      getAntigravitySendBlockReason(provider, "saved-model-not-in-current-catalog"),
    ).toBeNull();
  });

  it("keeps existing send behavior for other providers", () => {
    const provider = entry("codex", "codex", {
      installed: false,
      auth: { status: "unknown" },
      models: [],
    }).snapshot;

    expect(getAntigravitySendBlockReason(provider, "gpt-model")).toBeNull();
  });

  it("does not continue an existing Antigravity thread in another profile after deletion", () => {
    const missingInstanceId = ProviderInstanceId.make("google_work");
    const selection = resolveComposerProviderSelection({
      entries: [entry("antigravity")],
      candidateInstanceIds: [missingInstanceId],
      lockedProvider: ProviderDriverKind.make("antigravity"),
      lockedInstanceId: missingInstanceId,
    });

    expect(selection.selectedProviderEntry).toBeUndefined();
    expect(selection.unavailableProviderInstanceId).toBe(missingInstanceId);
  });

  it("does not treat the empty draft placeholder as a provider setup target", () => {
    const selection = resolveComposerProviderSelection({
      entries: [entry("antigravity", "antigravity", { enabled: false })],
      candidateInstanceIds: [NO_PROVIDER_MODEL_SELECTION.instanceId],
      lockedProvider: null,
      lockedInstanceId: null,
    });

    expect(selection.selectedProviderEntry).toBeUndefined();
    expect(selection.unavailableProviderInstanceId).toBeUndefined();
  });

  it("keeps the session's continuation group when another instance was selected", () => {
    const sessionEntry = entry("antigravity", "google_work", {
      enabled: false,
      continuation: { groupKey: "work-profile" },
    });
    const anotherEntry = entry("antigravity", "google_personal", {
      continuation: { groupKey: "personal-profile" },
    });
    const selection = resolveComposerProviderSelection({
      entries: [sessionEntry, anotherEntry],
      candidateInstanceIds: [anotherEntry.instanceId, sessionEntry.instanceId],
      lockedProvider: ProviderDriverKind.make("antigravity"),
      lockedInstanceId: sessionEntry.instanceId,
    });

    expect(selection.selectedProviderEntry).toBeUndefined();
  });
});

describe("resolveComposerInteractionMode", () => {
  it("resets a restored plan draft when the selected instance does not support plan mode", () => {
    expect(
      resolveComposerInteractionMode({
        planModeEnabled: true,
        provider: { showInteractionModeToggle: false },
        interactionMode: "plan",
      }),
    ).toEqual({ enabled: false, interactionMode: "default" });
  });

  it("keeps legacy plan behavior for providers that omit the capability", () => {
    expect(
      resolveComposerInteractionMode({
        planModeEnabled: true,
        provider: {},
        interactionMode: "plan",
      }),
    ).toEqual({ enabled: true, interactionMode: "plan" });
  });

  it("resets a restored plan draft when the beta setting is off", () => {
    expect(
      resolveComposerInteractionMode({
        planModeEnabled: false,
        provider: { showInteractionModeToggle: true },
        interactionMode: "plan",
      }),
    ).toEqual({ enabled: false, interactionMode: "default" });
  });

  it("disables plan mode until the selected provider is available", () => {
    expect(
      resolveComposerInteractionMode({
        planModeEnabled: true,
        provider: null,
        interactionMode: "plan",
      }),
    ).toEqual({ enabled: false, interactionMode: "default" });
  });
});

describe("resolveBackgroundDraftWorkspaceOptions", () => {
  it("keeps New worktree selected without reusing the launched worktree", () => {
    expect(
      resolveBackgroundDraftWorkspaceOptions({
        envMode: "worktree",
        branch: "main",
        startFromOrigin: true,
      }),
    ).toEqual({
      envMode: "worktree",
      branch: "main",
      worktreePath: null,
      startFromOrigin: true,
    });
  });
});

describe("proactive completed diff guard", () => {
  it.each([
    { files: 0, additions: 0, deletions: 0, action: "ignore" },
    { files: 1, additions: 1, deletions: 0, action: "ignore" },
    { files: 2, additions: 12, deletions: 12, action: "ignore" },
    { files: 1, additions: 25, deletions: 24, action: "ignore" },
    { files: 1, additions: 25, deletions: 25, action: "open" },
    { files: 1, additions: 0, deletions: 50, action: "open" },
    { files: 3, additions: 1, deletions: 0, action: "open" },
  ])(
    "uses change size for automatic diffs: $files files, +$additions/-$deletions",
    ({ files, additions, deletions, action }) => {
      const changedCheckpoint = {
        status: "ready",
        files: Array.from({ length: files }, (_, index) => ({
          path: `src/app-${index}.ts`,
          kind: "modified" as const,
          additions,
          deletions,
        })),
      } satisfies Pick<TurnDiffSummary, "status" | "files">;

      expect(
        resolveProactiveTurnDiffAction({
          checkpoint: changedCheckpoint,
          isGitRepo: true,
          activeSurfaceKind: null,
        }),
      ).toBe(action);
    },
  );

  it("waits for definitive checkpoint and repository state", () => {
    const missingCheckpoint = {
      status: "missing",
      files: [],
    } satisfies Pick<TurnDiffSummary, "status" | "files">;
    const changedCheckpoint = {
      status: "ready",
      files: [{ path: "src/app.ts", kind: "modified", additions: 1, deletions: 0 }],
    } satisfies Pick<TurnDiffSummary, "status" | "files">;

    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: undefined,
        isGitRepo: true,
        activeSurfaceKind: null,
      }),
    ).toBe("defer");
    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: missingCheckpoint,
        isGitRepo: true,
        activeSurfaceKind: null,
      }),
    ).toBe("defer");
    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: changedCheckpoint,
        isGitRepo: undefined,
        activeSurfaceKind: null,
      }),
    ).toBe("defer");
  });

  it("keeps an active pull request above a completed turn diff", () => {
    const changedCheckpoint = {
      status: "ready",
      files: [{ path: "src/app.ts", kind: "modified", additions: 1, deletions: 0 }],
    } satisfies Pick<TurnDiffSummary, "status" | "files">;

    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: changedCheckpoint,
        isGitRepo: true,
        activeSurfaceKind: "pull-request",
      }),
    ).toBe("ignore");
  });

  it("leaves an already open diff and its chosen scope alone", () => {
    const largeCheckpoint = {
      status: "ready",
      files: Array.from({ length: 3 }, (_, index) => ({
        path: `src/app-${index}.ts`,
        kind: "modified" as const,
        additions: 20,
        deletions: 0,
      })),
    } satisfies Pick<TurnDiffSummary, "status" | "files">;

    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: largeCheckpoint,
        isGitRepo: true,
        activeSurfaceKind: "diff",
      }),
    ).toBe("ignore");
  });
});

describe("shouldRefocusComposerOnWindowFocus", () => {
  function element(
    tagName: string,
    options?: { editable?: boolean; role?: string; within?: string },
  ) {
    return {
      tagName,
      isContentEditable: options?.editable ?? false,
      getAttribute: (name: string) => (name === "role" ? (options?.role ?? null) : null),
      closest: (selector: string) =>
        options?.within !== undefined && selector.includes(options.within) ? ({} as Element) : null,
    };
  }

  it("refocuses when nothing or the body holds focus", () => {
    expect(shouldRefocusComposerOnWindowFocus(null, null)).toBe(true);
    expect(shouldRefocusComposerOnWindowFocus(element("BODY"), null)).toBe(true);
  });

  it("refocuses away from a plain button, such as a pull request tab", () => {
    expect(shouldRefocusComposerOnWindowFocus(element("BUTTON"), null)).toBe(true);
  });

  it("leaves other text fields alone", () => {
    expect(shouldRefocusComposerOnWindowFocus(element("INPUT"), null)).toBe(false);
    expect(shouldRefocusComposerOnWindowFocus(element("TEXTAREA"), null)).toBe(false);
    expect(shouldRefocusComposerOnWindowFocus(element("DIV", { editable: true }), null)).toBe(
      false,
    );
    expect(shouldRefocusComposerOnWindowFocus(element("DIV", { role: "textbox" }), null)).toBe(
      false,
    );
  });

  it.each(["IFRAME", "WEBVIEW"])("leaves a focused %s preview alone", (tagName) => {
    expect(shouldRefocusComposerOnWindowFocus(element(tagName), null)).toBe(false);
  });

  it("leaves a focused terminal alone in the drawer and the right panel", () => {
    expect(
      shouldRefocusComposerOnWindowFocus(
        element("BUTTON", { within: "data-terminal-owner" }),
        null,
      ),
    ).toBe(false);
  });

  it("leaves focus inside a dialog or popup alone", () => {
    expect(shouldRefocusComposerOnWindowFocus(element("BUTTON", { within: "dialog" }), null)).toBe(
      false,
    );
    expect(shouldRefocusComposerOnWindowFocus(element("BUTTON", { within: "-popup" }), null)).toBe(
      false,
    );
  });
});

describe("checkout Git memory", () => {
  it("answers from the last status seen for the same checkout", () => {
    rememberCheckoutIsRepo(environmentId, "/repo/plain-folder", false);
    expect(recallCheckoutIsRepo(environmentId, "/repo/plain-folder")).toBe(false);
    rememberCheckoutIsRepo(environmentId, "/repo/plain-folder", true);
    expect(recallCheckoutIsRepo(environmentId, "/repo/plain-folder")).toBe(true);
  });

  it("does not answer for a checkout it has not seen", () => {
    expect(recallCheckoutIsRepo(environmentId, "/repo/never-opened")).toBeUndefined();
    expect(recallCheckoutIsRepo(environmentId, null)).toBeUndefined();
  });

  it("keeps environments apart", () => {
    rememberCheckoutIsRepo(environmentId, "/repo/shared-path", false);
    expect(
      recallCheckoutIsRepo(EnvironmentId.make("env-other"), "/repo/shared-path"),
    ).toBeUndefined();
  });

  it("does not confuse an environment id containing the separator with a path", () => {
    rememberCheckoutIsRepo(EnvironmentId.make("env"), "a:b", false);
    expect(recallCheckoutIsRepo(EnvironmentId.make("env:a"), "b")).toBeUndefined();
  });
});

describe("threadShellHasStarted", () => {
  it("counts a thread that has a user message but no latest turn", () => {
    expect(
      threadShellHasStarted({ latestRun: null, latestUserMessageAt: now, runtime: null }),
    ).toBe(true);
  });

  it("counts a thread with a live runtime and nothing else", () => {
    expect(
      threadShellHasStarted({
        latestRun: null,
        latestUserMessageAt: null,
        runtime: {
          providerInstanceId: ProviderInstanceId.make("codex"),
          status: "starting",
          providerName: "codex",
          activeRunId: null,
          lastError: null,
          updatedAt: now,
        },
      }),
    ).toBe(true);
  });

  it("does not count a thread that never sent anything", () => {
    expect(
      threadShellHasStarted({ latestRun: null, latestUserMessageAt: null, runtime: null }),
    ).toBe(false);
    expect(threadShellHasStarted(null)).toBe(false);
  });
});

it("follows a changed server PR link without replacing an unrelated open panel", () => {
  const previous = {
    projectId: ProjectId.make("project-1"),
    repository: "pingdotgg/t3code",
    number: 42,
    url: "https://github.com/pingdotgg/t3code/pull/42",
  };
  const current = {
    ...previous,
    number: 43,
    url: "https://github.com/pingdotgg/t3code/pull/43",
  };
  const surface = {
    id: "pull-request:previous",
    kind: "pull-request",
    projectId: previous.projectId,
    repository: "PingDotGG/T3Code",
    number: previous.number,
  } satisfies RightPanelSurface;

  expect(shouldRetargetThreadPullRequestPanel(previous, current, surface)).toBe(true);
  expect(shouldRetargetThreadPullRequestPanel(previous, previous, surface)).toBe(false);
  expect(shouldRetargetThreadPullRequestPanel(previous, null, surface)).toBe(false);
  expect(shouldRetargetThreadPullRequestPanel(previous, current, { ...surface, number: 99 })).toBe(
    false,
  );
  expect(
    shouldRetargetThreadPullRequestPanel(previous, current, {
      ...surface,
      projectId: "another-project",
    }),
  ).toBe(false);
});

describe("worktree setup visibility", () => {
  const stage = (
    id: "fetch" | "checkout" | "submodules" | "setup-script" | "agent",
    status: "done" | "running" | "failed" | "pending",
  ) => ({
    id,
    status,
    startedAt: now,
    endedAt: status === "running" || status === "pending" ? null : now,
    percent: null,
    detail: null,
    tail: [],
  });
  const base = {
    threadId,
    phase: "running" as const,
    startedAt: now,
    endedAt: null,
    branch: "feature",
    baseRef: "main",
    worktreePath: null,
    setupScript: null,
    stages: [stage("checkout", "running"), stage("agent", "pending")],
    error: null,
    sequence: 1,
  };
  const settledDone = {
    ...base,
    phase: "done" as const,
    endedAt: now,
    stages: [stage("checkout", "done"), stage("setup-script", "done"), stage("agent", "done")],
  };
  const startedRun = {
    userMessageId: MessageId.make("user-1"),
    status: "running" as const,
    requestedAt: DateTime.makeUnsafe(now),
    startedAt: DateTime.makeUnsafe(now),
  };
  const firstMessage = { id: "user-1", createdAt: now };
  // Sent after every fixture snapshot settled, so it supersedes them.
  const followUp = { id: "user-2", createdAt: "2026-03-29T00:01:00.000Z" };

  it("keeps setup presentation continuous until the provider handoff", () => {
    const progress = (
      localPreparing: boolean,
      runStatus: NonNullable<Thread["latestRun"]>["status"] | undefined,
      latest: WorktreeSetupSnapshot | null,
      held: WorktreeSetupSnapshot | null = null,
    ) => resolveWorktreeSetupProgress({ threadId, localPreparing, runStatus, latest, held });

    expect(progress(true, undefined, null).isPreparingWorktree).toBe(true);
    expect(progress(false, "preparing", null).isPreparingWorktree).toBe(true);
    expect(progress(false, "preparing", base).snapshot).toBe(base);
    expect(progress(false, "starting", base).isPreparingWorktree).toBe(true);
    const handedOff = {
      ...base,
      sequence: 2,
      stages: [stage("setup-script", "running"), stage("agent", "done")],
    };
    expect(progress(false, "starting", handedOff, base)).toEqual({
      snapshot: handedOff,
      isPreparingWorktree: false,
    });
    expect(progress(false, "running", null, handedOff).snapshot).toBe(handedOff);
  });

  it("uses streamed setup progress immediately without reverting to an older held snapshot", () => {
    const newest = { ...settledDone, sequence: 9 };
    const resolve = (latest: WorktreeSetupSnapshot | null, held: WorktreeSetupSnapshot | null) =>
      resolveWorktreeSetupProgress({
        threadId,
        localPreparing: false,
        runStatus: "running",
        latest,
        held,
      });
    expect(resolve(newest, base)).toEqual({ snapshot: newest, isPreparingWorktree: false });
    expect(resolve(base, newest)).toEqual({ snapshot: newest, isPreparingWorktree: false });
    const other = { ...base, threadId: ThreadId.make("another-thread") };
    expect(resolve(other, other)).toEqual({ snapshot: null, isPreparingWorktree: false });
  });

  it.each(["failed", "cancelled"] as const)(
    "does not keep %s setup in the preparing state",
    (phase) => {
      const snapshot = { ...base, phase };
      expect(
        resolveWorktreeSetupProgress({
          threadId,
          localPreparing: false,
          runStatus: "failed",
          latest: snapshot,
          held: base,
        }),
      ).toEqual({ snapshot, isPreparingWorktree: false });
    },
  );

  it("shows a running setup and drops a clean one once the turn started", () => {
    const visible = (snapshot: WorktreeSetupSnapshot | null, turnStarted: boolean) =>
      resolveVisibleWorktreeSetup({
        live: null,
        recorded: snapshot,
        runs: turnStarted ? [startedRun] : [],
        userMessages: [firstMessage],
      });
    expect(
      resolveVisibleWorktreeSetup({
        live: base,
        recorded: null,
        runs: [],
        userMessages: [],
      }),
    ).toEqual(base);
    expect(visible(settledDone, false)).toEqual(settledDone);
    expect(visible(settledDone, true)).toBeNull();
    expect(visible(null, true)).toBeNull();
  });

  it("keeps a failed script, a failed setup, and a cancelled setup visible", () => {
    const scriptFailed = {
      ...settledDone,
      stages: [stage("checkout", "done"), stage("setup-script", "failed"), stage("agent", "done")],
    };
    const visible = (snapshot: WorktreeSetupSnapshot, followUpSent = false) =>
      resolveVisibleWorktreeSetup({
        live: null,
        recorded: snapshot,
        runs: [startedRun],
        userMessages: followUpSent ? [firstMessage, followUp] : [firstMessage],
      });
    expect(visible(scriptFailed)).toEqual(scriptFailed);
    const failed = { ...settledDone, phase: "failed" as const, error: "git exploded" };
    expect(visible(failed)).toEqual(failed);
    const cancelled = { ...settledDone, phase: "cancelled" as const };
    expect(visible(cancelled)).toEqual(cancelled);

    expect(visible(scriptFailed, true)).toBeNull();
    expect(visible(failed, true)).toBeNull();
    expect(visible(cancelled, true)).toBeNull();
    expect(visible(settledDone, true)).toBeNull();
    const stillRunning = {
      ...base,
      stages: [stage("checkout", "done"), stage("setup-script", "running"), stage("agent", "done")],
    };
    expect(visible(stillRunning, true)).toEqual(stillRunning);
  });

  it("prefers whichever snapshot is newer by sequence", () => {
    const pick = (live: WorktreeSetupSnapshot | null, recorded: WorktreeSetupSnapshot | null) =>
      resolveVisibleWorktreeSetup({ live, recorded, runs: [], userMessages: [] });
    expect(pick({ ...base, sequence: 3 }, { ...settledDone, sequence: 7 })).toEqual({
      ...settledDone,
      sequence: 7,
    });
    expect(pick({ ...settledDone, sequence: 9 }, { ...base, sequence: 1 })).toEqual({
      ...settledDone,
      sequence: 9,
    });
  });
});

describe("waitForRevertedMessage", () => {
  const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t") };
  const messageId = MessageId.make("message-2");
  const requestId = CommandId.make("rollback-1");

  function projectionAtom() {
    const base = makeThreadProjectionFixture();
    const providerThreadId = ProviderThreadId.make("provider-thread");
    const projection = {
      ...base,
      thread: { ...base.thread, activeProviderThreadId: providerThreadId },
      providerThreads: [
        {
          id: providerThreadId,
          driver: "codex",
          providerInstanceId: base.thread.providerInstanceId,
          providerSessionId: ProviderSessionId.make("provider-session"),
          appThreadId: base.thread.id,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: 1,
          lastRunOrdinal: 4,
          handoffIds: [],
          forkedFrom: null,
          createdAt: base.updatedAt,
          updatedAt: base.updatedAt,
        },
      ],
      runs: [1, 2, 3, 4].map((ordinal) => ({
        id: RunId.make(`run-${ordinal}`),
        threadId: base.thread.id,
        ordinal,
        providerInstanceId: base.thread.providerInstanceId,
        modelSelection: base.thread.modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`message-${ordinal}`),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        requestedAt: base.updatedAt,
        startedAt: base.updatedAt,
        completedAt: base.updatedAt,
        checkpointId: null,
        contextHandoffId: null,
      })),
      messages: [
        {
          id: messageId,
          threadId: base.thread.id,
          runId: RunId.make("run-2"),
          nodeId: null,
          role: "user",
          text: "second",
          attachments: [],
          streaming: false,
          createdAt: base.updatedAt,
          updatedAt: base.updatedAt,
        },
      ],
    } as unknown as ReturnType<typeof makeThreadProjectionFixture>;
    const state = Atom.make({ data: Option.some(projection) });
    vi.spyOn(environmentThreadDetails, "stateAtom").mockReturnValue(state as never);
    return { state, projection };
  }

  afterEach(() => vi.restoreAllMocks());

  it("restores the rewound message's mentions, terminal excerpts and review comments beside the existing draft", async () => {
    const { state, projection } = projectionAtom();
    vi.spyOn(session, "readPreparedConnection").mockReturnValue({
      httpBaseUrl: "http://localhost",
    } as never);
    useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
    const thread = (id: string, title: string) =>
      threadContextRecord(
        { environmentId: threadRef.environmentId, threadId: ThreadId.make(id) },
        title,
      );
    const drafted = thread("drafted-thread", "Drafted thread");
    const mentioned = thread("referenced-thread", "Other thread");
    const machine = environmentContextRecord(EnvironmentId.make("env-2"), "Build box");
    const excerpt = terminalContextRecord({
      id: "excerpt",
      threadId: threadRef.threadId,
      createdAt: "2026-03-29T00:00:00.000Z",
      terminalId: "default",
      terminalLabel: "Terminal 1",
      lineStart: 2,
      lineEnd: 3,
      text: "build failed\nmissing dependency",
    });
    const review = reviewCommentContextRecord({
      id: "review",
      sectionId: "working-tree",
      sectionTitle: "Working tree",
      filePath: "notes.txt",
      startIndex: 1,
      endIndex: 1,
      rangeLabel: "L2",
      text: "Verify the release date.",
      diff: "+New release note",
    });
    useComposerDraftStore.getState().addThreadContexts(threadRef, [drafted]);
    const draftPrompt = useComposerDraftStore.getState().getComposerDraft(threadRef)!.prompt;
    const sentPrompt = ensureInlineContextReferences("Review", [
      threadContextReference(mentioned),
      environmentContextReference(machine),
      { kind: "terminal", contextId: excerpt.contextId, label: excerpt.label },
      { kind: "review-comment", contextId: review.contextId, label: review.label },
    ]).trim();

    const result = await rewindToMessage({
      message: {
        id: messageId,
        role: "user",
        runId: projection.messages[0]!.runId,
        streaming: false,
        createdAt: "2026-03-29T00:00:10.000Z",
        updatedAt: "2026-03-29T00:00:10.000Z",
        text: sentPrompt,
        context: { version: 1, records: [mentioned, machine, excerpt, review] },
      },
      environmentId: threadRef.environmentId,
      routeThreadRef: threadRef,
      threadId: threadRef.threadId,
      turnCount: 1,
      restoreFiles: false,
      checkpoint: undefined,
      draftTarget: threadRef,
      composerHasPendingAttachments: false,
      createAssetUrl: async () => {
        throw new Error("No attachment expected");
      },
      revertThreadCheckpoint: async () => {
        appAtomRegistry.set(state, {
          data: Option.some({
            ...projection,
            providerThreads: projection.providerThreads.map((providerThread) => ({
              ...providerThread,
              lastRunOrdinal: 1,
            })),
            runs: projection.runs.map((run) =>
              run.ordinal > 1 ? { ...run, status: "rolled_back" as const } : run,
            ),
          }),
        });
        return AsyncResult.success(undefined);
      },
    });

    const prompt = `${draftPrompt}\n\n${sentPrompt}`;
    expect(result).toEqual({ error: null, prompt });
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)).toMatchObject({
      prompt,
      threadContexts: [drafted, mentioned],
      environmentContexts: [machine],
      terminalContexts: [{ id: "excerpt", terminalId: "default", text: excerpt.text }],
      reviewComments: [{ id: "review", filePath: "notes.txt", text: review.text }],
    });
  });

  it("rejects with the projected reason when the rollback fails for good", async () => {
    const { state, projection } = projectionAtom();
    const waiting = waitForRevertedMessage(threadRef, 1, requestId, async () => {});
    await Promise.resolve();
    appAtomRegistry.set(state, {
      data: Option.some({
        ...projection,
        thread: {
          ...projection.thread,
          rollbackFailure: { requestId, message: "The provider could not roll back." },
        },
      }),
    });

    await expect(waiting).rejects.toThrow("The provider could not roll back.");
  });

  it.each([
    ["same", "streamed", 0],
    ["replacement", "streamed", 0],
    ["replacement", "refetched", 0],
    ["replacement", "streamed", 1],
  ] as const)(
    "waits for the retained rollback suffix when the edited message and run are paged out (%s provider, %s, ordinal %d)",
    async (providerIdentity, projectionSource, turnCount) => {
      vi.useFakeTimers();
      const { state, projection } = projectionAtom();
      const latestRunId = RunId.make("latest-run-9");
      const latestRun = {
        ...projection.runs[3]!,
        id: latestRunId,
        ordinal: 9,
        userMessageId: MessageId.make("latest-message-9"),
        status: "cancelled" as const,
      };
      const bounded = {
        ...projection,
        messages: [],
        providerThreads: projection.providerThreads.map((thread) => ({
          ...thread,
          firstRunOrdinal: turnCount + 1,
          lastRunOrdinal: 9,
        })),
        runs: [
          {
            ...latestRun,
            id: RunId.make("old-rewound-run-3"),
            userMessageId: MessageId.make("old-rewound-message-3"),
            ordinal: 3,
            status: "rolled_back" as const,
          },
          latestRun,
        ],
      };
      const oldProviderThread = bounded.providerThreads[0]!;
      const completedProviderThread = {
        ...oldProviderThread,
        ...(providerIdentity === "replacement"
          ? { id: ProviderThreadId.make("replacement-provider-thread"), firstRunOrdinal: null }
          : {}),
        lastRunOrdinal: turnCount || null,
      };
      appAtomRegistry.set(state, { data: Option.some(bounded) });
      let outcome = "pending";
      const waiting = waitForRevertedMessage(threadRef, turnCount, requestId, async () => {}).then(
        () => {
          outcome = "reverted";
        },
        (error: Error) => {
          outcome = error.message;
        },
      );

      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBe("pending");

        appAtomRegistry.set(state, {
          data: Option.some({
            ...bounded,
            thread: {
              ...bounded.thread,
              activeProviderThreadId:
                projectionSource === "refetched"
                  ? completedProviderThread.id
                  : oldProviderThread.id,
            },
            providerThreads:
              providerIdentity === "replacement"
                ? [oldProviderThread, completedProviderThread]
                : [completedProviderThread],
            runs: bounded.runs.map((run) =>
              run.id === latestRunId ? { ...run, status: "rolled_back" as const } : run,
            ),
          }),
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome).toBe("reverted");
        await waiting;
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );
});

describe("mergeDirectPreviewAnnotation", () => {
  const annotation = (id: string) =>
    ({
      id,
      pageUrl: "http://localhost:5173/",
      pageTitle: null,
      comment: "tighten this",
      elements: [],
      regions: [],
      strokes: [],
      styleChanges: [],
      screenshot: {
        dataUrl: "data:image/png;base64,AAAA",
        width: 10,
        height: 10,
        cropRect: { x: 0, y: 0, width: 10, height: 10 },
      },
      createdAt: "2026-10-16T00:00:00.000Z",
    }) as const;
  const image = (id: string) =>
    ({ id, type: "image", name: `${id}.png`, mimeType: "image/png", sizeBytes: 1 }) as never;

  it("appends the screenshot and claims the crop when the turn has room", () => {
    const result = mergeDirectPreviewAnnotation({
      images: [],
      fileCount: 0,
      previewAnnotations: [],
      direct: { annotation: annotation("a"), image: image("crop") },
    });
    expect(result.images.map((entry) => entry.id)).toEqual(["crop"]);
    expect(result.previewAnnotations[0]?.screenshot?.dataUrl).toBe("");
  });

  it("drops the screenshot claim when the attachment cap is full", () => {
    const result = mergeDirectPreviewAnnotation({
      images: [],
      fileCount: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
      previewAnnotations: [],
      direct: { annotation: annotation("a"), image: image("crop") },
    });
    expect(result.images).toEqual([]);
    expect(result.previewAnnotations[0]?.screenshot).toBeNull();
  });

  it("keeps an annotation already in the draft as it is", () => {
    const existing = [annotation("a")];
    const result = mergeDirectPreviewAnnotation({
      images: [],
      fileCount: 0,
      previewAnnotations: existing,
      direct: { annotation: annotation("a"), image: null },
    });
    expect(result.previewAnnotations).toBe(existing);
  });
});

describe("isThreadWokeUnseen", () => {
  const base = {
    wokeAt: "2026-10-16T10:00:00.000Z",
    settled: false,
    lastVisitedAt: null,
    latestRunCompletedAt: null,
  };

  it("shows a wake the user has not seen", () => {
    expect(isThreadWokeUnseen({ ...base, lastVisitedAt: "2026-10-16T09:00:00.000Z" })).toBe(true);
    expect(isThreadWokeUnseen(base)).toBe(true);
  });

  it("hides a wake seen by a later visit or a later completed run", () => {
    expect(isThreadWokeUnseen({ ...base, lastVisitedAt: "2026-10-16T11:00:00.000Z" })).toBe(false);
    expect(isThreadWokeUnseen({ ...base, latestRunCompletedAt: "2026-10-16T11:00:00.000Z" })).toBe(
      false,
    );
  });

  it("hides settled threads and unparseable wake times", () => {
    expect(isThreadWokeUnseen({ ...base, settled: true })).toBe(false);
    expect(isThreadWokeUnseen({ ...base, wokeAt: "not a date" })).toBe(false);
  });
});

describe("snapshotComposerSend", () => {
  const contents = (prompt: string) => ({
    prompt,
    images: [],
    files: [],
    terminalContexts: [],
    sendableTerminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
  });

  it("keeps the first line's indentation when sending a multi-line message or restoring a reply", () => {
    const fragment = '    if ready:\n        print("go")';
    expect(snapshotComposerSend(contents(`\n  \n${fragment}\n\n`)).messageText).toBe(fragment);
    expect(snapshotComposerSend(contents("  one line  ")).messageText).toBe("one line");

    const responseText = "Show me the body of the function.";
    const replyTo = responseContextRecord({
      citation: {
        version: 1,
        environmentId: EnvironmentId.make("local"),
        threadId: ThreadId.make("thread:reply"),
        messageId: MessageId.make("message:response"),
        text: responseText,
        start: 0,
        end: responseText.length,
        prefix: "",
        suffix: "",
      },
      itemId: TurnItemId.make("item:response"),
      subagents: [],
    });
    const reference = formatInlineContextReference(responseContextReference(replyTo));
    const snapshot = snapshotComposerSend({ ...contents(`${reference} ${fragment}`), replyTo });
    expect(snapshot.draftText).toBe(fragment);
  });
});

describe("deriveTimelineWorking", () => {
  it.each(["preparing", "starting", "queued"] as const)(
    "restores activity from a persisted %s session without a local send",
    (status) => {
      const state = {
        phase: derivePhase({ ...readySession, status }),
        isSendBusy: false,
        isCompacting: false,
        runlessWorkStartedAt: null,
      };
      expect(deriveTimelineWorking(state)).toBe(true);
      expect(deriveTimelineWorking({ ...state, phase: "ready" })).toBe(false);
      expect(
        deriveTimelineWorking({
          ...state,
          phase: derivePhase({ ...readySession, status: "failed" }),
        }),
      ).toBe(false);
    },
  );
});

describe("planComposerTurn", () => {
  const base = {
    messageText: "hello",
    sendQueuesBehindSetup: false,
    isServerThread: false,
    activeMessageCount: 0,
    sendEnvMode: "worktree" as const,
    worktreePath: null,
    activeThreadBranch: "main",
    projectIsGitRepo: true,
    isScratchProject: false,
    resumeCompactionTokens: null,
    keepFullHistory: false,
    phase: "ready" as const,
    dispatchMode: "auto" as const,
    freshContext: false,
  };

  it("prepares a worktree from the selected branch on a new thread", () => {
    expect(planComposerTurn(base)).toMatchObject({
      missingWorktreeBaseBranch: false,
      baseBranchForWorktree: "main",
      shouldQueueBehindActiveRun: false,
    });
  });

  it("refuses a new worktree without a base branch", () => {
    expect(planComposerTurn({ ...base, activeThreadBranch: null })).toMatchObject({
      missingWorktreeBaseBranch: true,
      baseBranchForWorktree: null,
    });
    // A plain folder that tracks repositories has no branch of its own to start from.
    expect(
      planComposerTurn({ ...base, activeThreadBranch: null, projectIsGitRepo: false }),
    ).toMatchObject({ missingWorktreeBaseBranch: false, baseBranchForWorktree: "HEAD" });
    expect(
      planComposerTurn({ ...base, activeThreadBranch: null, isScratchProject: true }),
    ).toMatchObject({
      missingWorktreeBaseBranch: false,
      baseBranchForWorktree: null,
    });
  });

  it("queues behind a compaction of a stale session, except for /compact itself", () => {
    const stale = { ...base, resumeCompactionTokens: 120_000 };
    for (const messageText of ["hello", "/compactfoo"]) {
      expect(planComposerTurn({ ...stale, messageText })).toMatchObject({
        compactBeforeSend: true,
        turnDispatchMode: "queue",
        shouldQueueBehindActiveRun: true,
      });
    }
    for (const messageText of ["/COMPACT", "/compact keep the API notes", "/compact\n  tests"]) {
      expect(planComposerTurn({ ...stale, messageText })).toMatchObject({
        compactBeforeSend: false,
        turnDispatchMode: "auto",
        shouldQueueBehindActiveRun: false,
      });
    }
  });

  it("queues behind a running turn only when asked to", () => {
    const running = {
      ...base,
      isServerThread: true,
      activeMessageCount: 3,
      phase: "running" as const,
    };
    expect(planComposerTurn({ ...running, dispatchMode: "queue" }).shouldQueueBehindActiveRun).toBe(
      true,
    );
    expect(planComposerTurn({ ...running, dispatchMode: "steer" })).toMatchObject({
      shouldQueueBehindActiveRun: false,
      baseBranchForWorktree: null,
    });
    expect(
      planComposerTurn({ ...running, sendQueuesBehindSetup: true, dispatchMode: "steer" }),
    ).toMatchObject({
      turnDispatchMode: "steer",
      shouldQueueBehindActiveRun: true,
    });
    // A fresh session cannot join the running turn, and a stale one is not compacted first.
    expect(
      planComposerTurn({
        ...running,
        dispatchMode: "steer",
        freshContext: true,
        resumeCompactionTokens: 120_000,
      }),
    ).toMatchObject({
      compactBeforeSend: false,
      turnDispatchMode: "queue",
      shouldQueueBehindActiveRun: true,
    });
  });
});

describe("restorePlanFollowUpComposer", () => {
  // The draft is the failed follow-up's thread; the refs and cursor are whatever thread is on
  // screen.
  it.each([
    {
      name: "puts the follow-up back while its thread is open",
      before: { draft: "", refs: "", cursor: null },
      routeIsCurrent: true,
      after: { draft: "Tighten step 2", refs: "Tighten step 2", cursor: "Tighten step 2" },
    },
    {
      name: "keeps a draft typed while the follow-up was in flight",
      before: { draft: "Next idea", refs: "Next idea", cursor: null },
      routeIsCurrent: true,
      after: { draft: "Next idea", refs: "Next idea", cursor: null },
    },
    {
      name: "leaves another thread's composer alone after navigating away",
      before: { draft: "", refs: "Other thread", cursor: null },
      routeIsCurrent: false,
      after: { draft: "Tighten step 2", refs: "Other thread", cursor: null },
    },
  ])("$name", ({ before, routeIsCurrent, after }) => {
    const composer: { draft: string; refs: string; cursor: string | null } = { ...before };
    restorePlanFollowUpComposer({
      snapshot: {
        prompt: "Tighten step 2",
        environmentContexts: [],
        terminalContexts: [],
        reviewComments: [],
        previewAnnotations: [],
        threadContexts: [],
      },
      draftHasUserContent: composer.draft.trim().length > 0,
      routeIsCurrent,
      writeComposerRefs: (snapshot) => {
        composer.refs = snapshot.prompt;
      },
      writePrompt: (prompt) => {
        composer.draft = prompt;
      },
      writeTerminalContexts: () => undefined,
      writeReviewComments: () => undefined,
      writePreviewAnnotations: () => undefined,
      writeThreadContexts: () => undefined,
      writeEnvironmentContexts: () => undefined,
      resetCursor: ({ prompt }) => {
        composer.cursor = prompt;
      },
    });

    expect(composer).toEqual(after);
  });
});

describe("withMessageContext", () => {
  const context = { records: [] } as unknown as NonNullable<
    Parameters<typeof withMessageContext>[0]["context"]
  >;

  it("sends the context inline", () => {
    expect(withMessageContext({ text: "hi", context })).toEqual({ text: "hi", context });
  });

  it("sends the text alone without context", () => {
    expect(withMessageContext({ text: "hi", context: undefined })).toEqual({ text: "hi" });
  });
});

describe("boundAttachmentIds", () => {
  it("prefers the uploaded id and falls back to the local one", () => {
    expect(
      boundAttachmentIds([{ id: "upload-1" }, {}], [{ id: "local-1" }, { id: "local-2" }]),
    ).toEqual(["upload-1", "local-2"]);
  });
});

describe("resolveProactiveTurnDiffAction", () => {
  const file = { path: "src/a.ts", kind: "modified", additions: 60, deletions: 0 };
  const repository = (files: ReadonlyArray<typeof file>) => ({
    scopeId: CheckpointScopeId.make("scope-api"),
    name: "api",
    repositoryPath: "/work/api",
    cwd: "/work/api",
    files,
    baselineMissing: files.length === 0,
  });

  it("opens for repository changes in a folder that is not a Git repository", () => {
    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: { status: "missing", files: [], repositories: [repository([file])] },
        isGitRepo: false,
      }),
    ).toBe("open");
    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: { status: "missing", files: [], repositories: [repository([])] },
        isGitRepo: false,
      }),
    ).toBe("ignore");
  });

  it("keeps waiting on a missing checkpoint and ignores a folder without Git", () => {
    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: { status: "missing", files: [] },
        isGitRepo: true,
      }),
    ).toBe("defer");
    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: { status: "ready", files: [file] },
        isGitRepo: false,
      }),
    ).toBe("ignore");
    expect(
      resolveProactiveTurnDiffAction({
        checkpoint: { status: "ready", files: [file] },
        isGitRepo: true,
      }),
    ).toBe("open");
  });
});

describe("deriveAvailableRevertTurnCounts", () => {
  const providerThreadId = ProviderThreadId.make("provider-thread");
  const otherProviderThreadId = ProviderThreadId.make("other-provider-thread");

  function projection(input: { readonly providerSessionId: ProviderSessionId | null }) {
    const base = makeThreadProjectionFixture();
    const run = (ordinal: number) => ({
      id: RunId.make(`run-${ordinal}`),
      ordinal,
      activeAttemptId: `attempt-${ordinal}`,
    });
    const turn = (ordinal: number, attempt: number, threadId: ProviderThreadId) => ({
      id: `turn-${attempt}-${ordinal}`,
      runAttemptId: `attempt-${attempt}`,
      ordinal,
      providerThreadId: threadId,
    });
    return {
      ...base,
      thread: { ...base.thread, activeProviderThreadId: providerThreadId },
      providerThreads: [
        {
          id: providerThreadId,
          providerInstanceId: base.thread.modelSelection.instanceId,
          providerSessionId: input.providerSessionId,
        },
      ],
      runs: [run(1), run(2), run(3)],
      checkpoints: [1, 2, 3].map((ordinal) => ({
        runId: run(ordinal).id,
        appRunOrdinal: ordinal,
        status: "ready",
      })),
      attempts: [1, 2, 3].map((ordinal) => ({ id: `attempt-${ordinal}`, providerTurnId: null })),
      // Run 2's latest turn moved to another provider thread, so its checkpoint cannot restore
      // this conversation.
      providerTurns: [
        turn(1, 1, providerThreadId),
        turn(1, 2, providerThreadId),
        turn(2, 2, otherProviderThreadId),
        turn(1, 3, providerThreadId),
      ],
    } as unknown as ReturnType<typeof makeThreadProjectionFixture>;
  }

  it.each([
    [false, "inline"],
    [true, "inline"],
    [true, "injected"],
  ] as const)(
    "offers conversation-only edit after the failed source run (delivered=%s, handoff=%s)",
    (delivered, handoffDelivery) => {
      const base = projection({ providerSessionId: ProviderSessionId.make("session") });
      const [a, b, c] = [base.runs[0]!, base.runs[1]!, base.runs[2]!];
      const handoffId = ContextHandoffId.make("handoff");
      const state: typeof base = {
        ...base,
        providerThreads: base.providerThreads.map((pt) => ({ ...pt, firstRunOrdinal: 2 })),
        runs: [
          { ...a, status: "failed", checkpointId: null, providerThreadId: otherProviderThreadId },
          { ...b, status: "completed", contextHandoffId: handoffId },
          { ...c, status: "completed" },
        ],
        providerTurns: base.providerTurns
          .filter(
            (turn) =>
              turn.runAttemptId !== b.activeAttemptId || turn.providerThreadId === providerThreadId,
          )
          .flatMap((turn) =>
            turn.runAttemptId === a.activeAttemptId
              ? delivered
                ? [{ ...turn, providerThreadId: otherProviderThreadId }]
                : []
              : [turn],
          ),
        checkpoints: [
          {
            ...base.checkpoints[0]!,
            id: CheckpointId.make("before-b"),
            scopeId: CheckpointScopeId.make("root"),
            runId: null,
            ordinalWithinScope: 1,
            appRunOrdinal: null,
            status: "ready",
            conversationOnly: true,
          },
          ...base.checkpoints.slice(1),
        ],
        contextHandoffs: [
          {
            id: handoffId,
            threadId: base.thread.id,
            createdAt: base.updatedAt,
            updatedAt: base.updatedAt,
            createdByProviderInstanceId: null,
            summaryMessageId: null,
            summaryText: "",
            targetRunId: b.id,
            toProviderThreadId: providerThreadId,
            fromProviderThreadIds: [otherProviderThreadId],
            coveredRunOrdinals: { from: 1, to: 1 },
            strategy: "full_thread_summary",
            status: "ready",
            delivery: { nativeThreadId: "native", status: handoffDelivery, itemIds: [] },
          },
        ],
      };
      const targets = deriveRevertTurnCountByUserMessageId({
        timelineEntries: state.runs.map((run) => {
          const id = MessageId.make(run.id);
          return {
            kind: "message",
            id,
            createdAt: now,
            message: {
              id,
              role: "user",
              runId: run.id,
              inputIntent: "turn_start",
              text: run.id,
              streaming: false,
              createdAt: now,
              updatedAt: now,
            },
          };
        }),
        checkpoints: [],
        availableRevertTurnCounts: deriveAvailableRevertTurnCounts(state),
        threadStartCheckpointAvailable: true,
      });
      // Only an inline handoff can be resent after the server rewinds the provider conversation.
      expect(targets.get(MessageId.make(b.id))).toBe(handoffDelivery === "inline" ? 1 : undefined);
      expect(targets.get(MessageId.make(c.id))).toBe(2);
      const checkpoint = findRevertCheckpoint(state, 1);
      expect(checkpoint?.id).toBe("before-b");
      expect(
        rewindFileRestore({
          projection: state,
          checkpoint,
          taskFolder: { projectIsWorktree: false },
        }),
      ).toBeNull();
    },
  );

  it("offers the thread start and runs whose latest turn is on the active provider thread", () => {
    const available = deriveAvailableRevertTurnCounts(
      projection({ providerSessionId: ProviderSessionId.make("session") }),
    );
    expect([...available.values()].toSorted()).toEqual([0, 1, 3]);
  });
});

describe("prepareRevertedMessageAttachments", () => {
  it("suppresses a repeated image after restoring a rewound message", async () => {
    using _fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const [file] = await prepareRevertedMessageAttachments({
      message: {
        id: MessageId.make("rewound"),
        role: "user",
        text: "",
        runId: null,
        streaming: false,
        createdAt: now,
        updatedAt: now,
        attachments: [
          { type: "image", id: "restored", name: "image.png", mimeType: "image/png", sizeBytes: 3 },
        ],
      },
      environmentId: EnvironmentId.make("rewind-images"),
      httpBaseUrl: "http://localhost",
      createAssetUrl: async () =>
        AsyncResult.success({ relativeUrl: "/attachment/image.png", expiresAt: 0 }),
    });
    const target = DraftId.make("rewind-image-repeat");
    const store = useComposerDraftStore.getState();
    using _draft = { [Symbol.dispose]: () => store.clearComposerContent(target) };
    store.addImages(
      target,
      [
        {
          type: "image",
          id: "restored",
          name: file!.name,
          mimeType: file!.type,
          sizeBytes: file!.size,
          file: file!,
          previewUrl: "data:image/png;base64,AQID",
        },
      ],
      { allowDuplicates: true },
    );
    const repeat = hydrateImagesFromPersisted([
      {
        id: "repeat",
        name: "image.png",
        mimeType: "image/png",
        sizeBytes: 3,
        dataUrl: "data:image/png;base64,AQID",
      },
    ]);
    expect(store.addImages(target, repeat)).toEqual([]);
    expect(store.getComposerDraft(target)?.images.map(({ id }) => id)).toEqual(["restored"]);
  });
});

describe("resolveThreadErrorBanner", () => {
  const base = {
    isServerThread: true,
    localServerError: null,
    localDraftError: null,
    runtimeError: null,
    runtimeErrorSource: null,
  };

  it.each([
    {
      name: "server runtime error",
      input: { ...base, runtimeError: "Turn failed", runtimeErrorSource: "item-1" },
      expected: {
        threadError: "Turn failed",
        sessionDismissal: { error: "Turn failed", source: "item-1" },
      },
    },
    {
      name: "local copy of the runtime error",
      input: {
        ...base,
        localServerError: "Turn failed",
        runtimeError: "Turn failed",
        runtimeErrorSource: "item-1",
      },
      expected: {
        threadError: "Turn failed",
        sessionDismissal: { error: "Turn failed", source: "item-1" },
      },
    },
    {
      name: "local server error over a different runtime error",
      input: {
        ...base,
        localServerError: "Upload failed",
        runtimeError: "Turn failed",
        runtimeErrorSource: "item-1",
      },
      expected: { threadError: "Upload failed", sessionDismissal: null },
    },
    {
      name: "draft error",
      input: {
        ...base,
        isServerThread: false,
        localDraftError: "Worktree failed",
        runtimeError: "Turn failed",
      },
      expected: { threadError: "Worktree failed", sessionDismissal: null },
    },
  ])("$name", ({ input, expected }) => {
    expect(resolveThreadErrorBanner(input)).toEqual(expected);
  });
});

describe("hasThreadStartCheckpoint", () => {
  function projection(forkTargetThreadId: ThreadId | null) {
    const base = makeThreadProjectionFixture();
    const marker = (targetThreadId: ThreadId) => ({
      visibility: "synthetic",
      sourceThreadId: ThreadId.make("parent"),
      sourceItemId: TurnItemId.make(`turn-item:fork:${targetThreadId}`),
      item: { type: "fork", targetThreadId },
    });
    return {
      ...base,
      checkpoints: [
        {
          id: CheckpointId.make("start"),
          scopeId: CheckpointScopeId.make("root"),
          runId: null,
          ordinalWithinScope: 0,
          appRunOrdinal: null,
          status: "ready",
        },
      ],
      visibleTurnItems: forkTargetThreadId === null ? [] : [marker(forkTargetThreadId)],
    } as unknown as ReturnType<typeof makeThreadProjectionFixture>;
  }

  it("treats the first local run as the thread start once this thread's fork marker is loaded", () => {
    const threadId = makeThreadProjectionFixture().thread.id;
    expect(hasThreadStartCheckpoint(projection(null), false)).toBe(true);
    expect(hasThreadStartCheckpoint(projection(threadId), true)).toBe(true);
    // Without our marker, or with only a parent's inherited marker, older local runs may be paged out.
    expect(hasThreadStartCheckpoint(projection(null), true)).toBe(false);
    expect(hasThreadStartCheckpoint(projection(ThreadId.make("parent")), true)).toBe(false);
    expect(hasThreadStartCheckpoint({ ...projection(threadId), checkpoints: [] }, true)).toBe(
      false,
    );
  });
});

describe("resolveProactiveSubagentsOfferRevision", () => {
  it("refreshes revision only when a new active subagent spawns while closed", () => {
    const base = {
      panelIsOpen: false,
      observedUserActionRevision: 1,
      currentUserActionRevision: 2,
    };
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        previousSubagentsKey: undefined,
        nextSubagentsKey: "a1",
        activeSubagentsKey: "a1",
      }),
    ).toBe(1);
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        previousSubagentsKey: "a1,a2",
        nextSubagentsKey: "a1,a2,thread:g1",
        activeSubagentsKey: "a1",
      }),
    ).toBe(1);
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        panelIsOpen: true,
        previousSubagentsKey: "a1",
        nextSubagentsKey: "a1,a2",
        activeSubagentsKey: "a1,a2",
      }),
    ).toBe(1);
    expect(
      resolveProactiveSubagentsOfferRevision({
        ...base,
        previousSubagentsKey: "a1",
        nextSubagentsKey: "a1,a2",
        activeSubagentsKey: "a1,a2",
      }),
    ).toBe(2);
  });
});

describe("resolveProactiveTurnDiffRevision", () => {
  const turn = RunId.make("turn-1");

  it.each([
    {
      name: "opens with the deferred revision once the checkpoint lands",
      deferral: { turnId: turn, revision: 1 },
      completedTurnId: turn,
      diffAction: "open",
      expected: { revision: 1, deferral: undefined },
    },
    {
      name: "starts the next turn from the current revision",
      deferral: { turnId: turn, revision: 1 },
      completedTurnId: RunId.make("turn-2"),
      diffAction: "open",
      expected: { revision: 2, deferral: undefined },
    },
  ] as const)("$name", ({ deferral, completedTurnId, diffAction, expected }) => {
    expect(
      resolveProactiveTurnDiffRevision({
        deferral,
        completedTurnId,
        diffAction,
        userActionRevision: 2,
      }),
    ).toEqual(expected);
  });
});

describe("deriveProactiveSubagentsKey", () => {
  it("excludes workflow member threads and idle descendants while tracking active nested children", () => {
    const workflowId = NodeId.make("wf-1");
    const memberId = ThreadId.make("member-1");
    expect(
      deriveProactiveSubagentsKey({
        subagents: [
          {
            id: workflowId,
            childThreadId: null,
            status: "running",
            workflow: {
              name: "Review",
              phases: [],
              agents: [{ index: 0, label: "Auditor", state: "running", childThreadId: memberId }],
            },
          },
        ],
        childSubagentShells: [
          { id: memberId, status: "running", activityRunStatus: "running" },
          { id: ThreadId.make("grandchild-idle"), status: "completed", activityRunStatus: null },
        ],
      }),
    ).toEqual({ key: "wf-1", activeKey: "wf-1" });
    expect(
      deriveProactiveSubagentsKey({
        subagents: [
          { id: workflowId, childThreadId: null, status: "running", workflow: undefined },
        ],
        childSubagentShells: [
          {
            id: ThreadId.make("grandchild-active"),
            status: "running",
            activityRunStatus: "running",
          },
        ],
      }),
    ).toEqual({ key: "thread:grandchild-active,wf-1", activeKey: "thread:grandchild-active,wf-1" });
  });

  it("groups follow-ups with their child's spawn record so they do not look like new subagents", () => {
    const childThreadId = ThreadId.make("child-1");
    const remoteChild = {
      environmentId: EnvironmentId.make("env-remote"),
      threadId: ThreadId.make("remote-thread"),
      label: "Remote",
    };
    const spawned = deriveProactiveSubagentsKey({
      subagents: [
        { id: NodeId.make("task-1"), childThreadId, status: "completed", workflow: undefined },
        {
          id: NodeId.make("remote-1"),
          childThreadId: null,
          remoteChild,
          status: "completed",
          workflow: undefined,
        },
      ],
      childSubagentShells: [],
    });
    const followedUp = deriveProactiveSubagentsKey({
      subagents: [
        { id: NodeId.make("task-1"), childThreadId, status: "completed", workflow: undefined },
        { id: NodeId.make("task-2"), childThreadId, status: "running", workflow: undefined },
        {
          id: NodeId.make("remote-1"),
          childThreadId: null,
          remoteChild,
          status: "completed",
          workflow: undefined,
        },
        {
          id: NodeId.make("remote-2"),
          childThreadId: null,
          remoteChild,
          status: "completed",
          workflow: undefined,
        },
      ],
      childSubagentShells: [],
    });
    expect(spawned.key).toBe("remote-1|remote:env-remote:remote-thread,task-1|thread:child-1");
    expect(followedUp).toEqual({
      key: "remote-1|remote-2|remote:env-remote:remote-thread,task-1|task-2|thread:child-1",
      activeKey: "task-1|task-2|thread:child-1",
    });
  });
});

describe("reconcileProjectedSubagent", () => {
  const settledAgent = {
    id: "agent-1",
    title: "Metrics Reviewer",
    model: "gemini-4-neon",
    status: "completed" as const,
    progress: null,
    result: "All metrics verified",
    error: null,
    startedAt: "2026-03-29T00:00:01.000Z",
    completedAt: "2026-03-29T00:00:10.000Z",
    updatedAt: "2026-03-29T00:00:10.000Z",
  };
  it("keeps same-run results and reconciles queued follow-up runs", () => {
    expect(
      reconcileProjectedSubagent(settledAgent, {
        status: "completed",
        latestRunRequestedAt: DateTime.makeUnsafe("2026-03-29T00:00:00.000Z"),
        latestRunStartedAt: DateTime.makeUnsafe("2026-03-29T00:00:01.000Z"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-03-29T00:00:10.500Z"),
      }),
    ).toBe(settledAgent);
    const reconciled = reconcileProjectedSubagent(settledAgent, {
      status: "completed",
      latestRunRequestedAt: DateTime.makeUnsafe("2026-03-29T00:00:09.000Z"),
      latestRunStartedAt: DateTime.makeUnsafe("2026-03-29T00:00:12.000Z"),
      latestRunCompletedAt: DateTime.makeUnsafe("2026-03-29T00:00:20.000Z"),
    });
    expect(reconciled?.startedAt).toBe("2026-03-29T00:00:12.000Z");
    expect(reconciled?.completedAt).toBe("2026-03-29T00:00:20.000Z");
    expect(reconciled?.result).toBeNull();
  });
});
