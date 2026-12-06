import {
  prependNiaEarlierSessions,
  withoutHeartbeatTrace,
} from "@d4research/client-runtime/d4-agent-timeline";
import { exhaustedUsageWindow } from "@d4research/shared/usageLimits";
import { AuthOrchestrationOperateScope } from "@d4research/contracts";
import { useEnvironmentScope } from "../../state/session";
import { useThreadRequests } from "../../state/use-selected-thread-requests";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import { PendingUserInputCard } from "../threads/PendingUserInputCard";
import type { LegendListRef } from "@legendapp/list/react-native";
import { useSharedValue, useDerivedValue } from "react-native-reanimated";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { deriveThreadCheckpointSummaries } from "@d4research/client-runtime/state/thread-checkpoints";
import {
  deriveThreadActivityRun,
  deriveThreadRuntime,
  deriveRunlessWorkStartedAt,
} from "@d4research/client-runtime/state/thread-execution";
import { resolveThreadWorkingStartedAt } from "@d4research/client-runtime/state/models";
import {
  buildThreadFeed,
  createThreadFeedCache,
} from "@d4research/client-runtime/work-log/thread-feed";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { AsyncResult } from "effect/reactivity";
import { useEnvironmentThread, threadEnvironment } from "../../state/threads";
import { ThreadFeed } from "../threads/ThreadFeed";
import { WorkspaceMutationIdProvider } from "../threads/WorkspaceMutationIdProvider";
import { projectThreadContentPresentation } from "../threads/threadContentPresentation";
import {
  agentDraftMovedNotice,
  agentDraftOrigin,
  agentMentionOptions,
  agentMentionQuery,
  insertAgentMention,
  type AgentDraftOrigin,
} from "@d4research/client-runtime/d4-agent-references";
import { useEnvironmentQuery } from "../../state/query";
import {
  D4AgentError,
  resolveD4AgentTaskModelSelection,
  supportsD4AgentDriver,
  type D4AgentSettings,
  type D4AgentState,
  type EnvironmentId,
  type ModelSelection,
  type ThreadId,
} from "@d4research/contracts";
import { squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useRef, useState, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { AppText as Text } from "../../components/ui/AppText";
import {
  useEnvironmentServerConfig,
  useProjects,
  useThreadShells,
  useThreadShell,
} from "../../state/entities";
import { scopeThreadRef } from "@d4research/client-runtime/environment";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { D4AgentPanel } from "./D4Agent";
import { isNiaSystemRow, niaTrackingNotices } from "./d4AgentPresentation";
import { useD4AgentState } from "./useD4AgentState";
import { formatModelSelectionLabel } from "@d4research/client-runtime/state/provider-instance-display";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { ModelPickerSheet } from "../settings/PickerSheet";
import { AppBar } from "../../components/ui/AppBar";
import { ComposerEditor, type ComposerEditorSelection } from "../../components/ComposerEditor";
import {
  ComposerActionButton,
  ComposerInlineControl,
  ComposerToolbarRow,
  ComposerToolbarScroller,
} from "../../components/ComposerToolbar";
import { ComposerSurface, useComposerSurfaceShape } from "../threads/ThreadComposer";
import {
  ComposerDictationCancelAction,
  ComposerDictationPrimaryAction,
  ComposerDictationStartAction,
  ComposerDictationStatus,
  ComposerDictationToolbar,
} from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";

const isD4AgentError = Schema.is(D4AgentError);

function taskFailureMessage(
  failure: unknown,
  providers: NonNullable<ReturnType<typeof useEnvironmentServerConfig>>["providers"],
  selection: ModelSelection,
) {
  if (!isD4AgentError(failure)) return "Could not send this message. Your draft is preserved.";
  if (failure.reason === "provider-unavailable") {
    const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
    // Model-scoped: an exhausted OpenCode Go window does not make a local model out of quota.
    const quotaExhausted =
      provider !== undefined &&
      exhaustedUsageWindow(provider, Date.now(), selection.model) !== undefined;
    return quotaExhausted
      ? "The selected task provider is out of quota. Choose another task model or try again after the quota resets. Your draft is preserved."
      : "The selected task provider is unavailable or not authenticated. Check the provider connection or choose another task model. Your draft is preserved.";
  }
  if (failure.reason === "model-mismatch") return `${failure.message} Your draft is preserved.`;
  if (failure.detail) return `${failure.detail} Your draft is preserved.`;
  if (failure.reason === "model-unavailable")
    return "The selected task model is unavailable. Choose another task model. Your draft is preserved.";
  if (failure.reason === "option-unavailable")
    return "The selected task model options are unavailable. Choose valid options or another task model. Your draft is preserved.";
  return "Could not send this message. Your draft is preserved.";
}

export function D4AgentRoute({
  environmentId,
  threadId,
  children,
}: {
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  children: ReactNode;
}) {
  const identity = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.d4AgentIdentity({ environmentId, input: {} }),
  );
  const shell = useThreadShell(
    environmentId !== null && threadId !== null ? { environmentId, threadId } : null,
  );
  const isAgentProject =
    environmentId !== null &&
    threadId !== null &&
    identity.data !== null &&
    (identity.data.threadId === threadId || shell?.projectId === identity.data.projectId);
  const resolveArchivedRoute = environmentId !== null && threadId !== null && shell === null;
  const query = useD4AgentState(environmentId, isAgentProject || resolveArchivedRoute);
  const state = query.data;
  const [viewed, setViewed] = useState({
    environmentId,
    routeThreadId: threadId,
    activeThreadId: state?.threadId ?? null,
    context: state?.brainContext ?? null,
    threadId,
  });
  if (viewed.environmentId !== environmentId || viewed.routeThreadId !== threadId) {
    setViewed({
      environmentId,
      routeThreadId: threadId,
      activeThreadId: state?.threadId ?? null,
      context: state?.brainContext ?? null,
      threadId,
    });
  } else if (
    state &&
    (viewed.activeThreadId !== state.threadId || viewed.context !== state.brainContext)
  ) {
    const followActive =
      viewed.activeThreadId === viewed.threadId ||
      (viewed.context !== null && viewed.context !== state.brainContext);
    setViewed({
      ...viewed,
      activeThreadId: state.threadId,
      context: state.brainContext,
      threadId: followActive && state.threadId !== null ? state.threadId : viewed.threadId,
    });
  }
  const isAgentRoute =
    isAgentProject || (threadId !== null && state?.chatThreadIds?.includes(threadId) === true);
  if (
    (environmentId !== null && identity.isPending && identity.data === null) ||
    (isAgentProject && !state) ||
    (resolveArchivedRoute && !state && query.error === null)
  )
    return (
      <View className="flex-1 justify-center bg-screen p-4">
        <Text className="text-sm text-foreground-muted">Loading Nia…</Text>
      </View>
    );
  return isAgentRoute && state && environmentId !== null ? (
    <D4AgentChat
      environmentId={environmentId}
      state={state}
      refresh={query.refresh}
      threadId={viewed.threadId}
      onSent={(threadId) => setViewed((current) => ({ ...current, threadId }))}
    />
  ) : (
    children
  );
}

export function D4AgentChat({
  environmentId,
  state,
  refresh,
  threadId: requestedThreadId,
  onSent,
}: {
  environmentId: EnvironmentId;
  state: D4AgentState;
  refresh: () => void;
  threadId?: ThreadId | null;
  onSent?: (threadId: ThreadId) => void;
}) {
  const threadId = requestedThreadId === undefined ? state.threadId : requestedThreadId;
  const insets = useSafeAreaInsets();
  const { usesLargeControls, ...surfaceShape } = useComposerSurfaceShape();
  const config = useEnvironmentServerConfig(environmentId);
  const projects = useProjects();
  const threads = useThreadShells();
  const enabled = config?.settings.d4Agent.enabled === true;
  const send = useAtomCommand(serverEnvironment.sendD4AgentMessage);
  const allowed = useAtomValue(serverEnvironment.sendD4AgentMessage.permissionAtom(environmentId));
  const canConfigure = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const [text, setTextState] = useState("");
  // Dictation reads the draft outside render, so it mirrors the text in a ref.
  const textRef = useRef("");
  const setText = (next: string | ((current: string) => string)) => {
    const value = typeof next === "function" ? next(textRef.current) : next;
    textRef.current = value;
    setTextState(value);
  };
  const [selection, setSelection] = useState<ComposerEditorSelection>({ start: 0, end: 0 });
  const [picker, setPicker] = useState<"chat" | "task" | null>(null);
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const overviewPosted = (
    Option.getOrNull(useEnvironmentThread(environmentId, state.threadId).data)?.visibleTurnItems ??
    []
  ).some(isNiaSystemRow);
  const [origin, setOrigin] = useState<AgentDraftOrigin | null>(null);
  if (!text.trim() && origin !== null) setOrigin(null);
  const bindDraft = () => setOrigin((current) => current ?? agentDraftOrigin(state));
  const moved = agentDraftMovedNotice(origin, state);
  const mentions = agentMentionOptions({
    environmentId,
    context: state.brainContext,
    agentProjectId: state.projectId,
    settings: config?.settings,
    projects,
    threads,
    query: agentMentionQuery(text),
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Both models are server settings, so every client shows and changes the same ones.
  const agentSettings = config?.settings.d4Agent;
  const chatSelection = agentSettings?.modelSelection ?? null;
  const taskSelection = resolveD4AgentTaskModelSelection(
    agentSettings ?? { taskModelSelection: null },
  );
  const saveModel = async (
    patch: Pick<Partial<D4AgentSettings>, "modelSelection" | "taskModelSelection">,
  ) => {
    if (!agentSettings || !canConfigure || saving) return;
    setSaving(true);
    setError(null);
    await updateSettings({
      environmentId,
      input: { patch: { d4Agent: { ...agentSettings, ...patch } } },
    })
      .then((result) => {
        if (result._tag === "Failure") setError("Could not save Nia settings.");
      })
      .catch(() => setError("Could not save Nia settings."))
      .finally(() => setSaving(false));
  };
  const voiceInput = useVoiceInputController({
    ownerKey: state.threadId === null ? "nia" : `nia:${state.threadId}`,
    label: "Nia",
    readDraftMessage: () => textRef.current,
    selection,
    disabled: !enabled || !allowed || sending,
    onChangeDraftMessage: (value) => {
      setText(value.slice(0, 16000));
      if (value.trim()) bindDraft();
    },
    onChangeSelection: setSelection,
  });
  const voicePresentation = resolveVoiceComposerPresentation(
    voiceInput.state,
    voiceInput.elapsedSeconds,
  );
  const showsDictation = voicePresentation.statusLabel !== null;
  const taskGroups = groupByProvider(buildModelOptions(config, taskSelection, undefined, null));
  // Text-only providers cannot enforce Nia's tool allowlist, so they are not offered for chat.
  const chatGroups = groupByProvider(
    buildModelOptions(config, chatSelection, undefined, null).filter((option) =>
      supportsD4AgentDriver(option.providerDriver),
    ),
  );
  const submit = async () => {
    if (sending || !enabled || !allowed || !text.trim() || moved || voiceInput.blocksSubmission)
      return;
    const submitted = text;
    const target = origin ?? agentDraftOrigin(state);
    setSending(true);
    setError(null);
    // A rejected command reads as null; the React Compiler cannot compile a conditional in try.
    const result = await send({
      environmentId,
      input: {
        text: submitted.trim(),
        taskModelSelection: taskSelection,
        expectedContext: target.context,
        expectedThreadId: target.threadId,
      },
    }).catch(() => null);
    if (result === null) {
      setError("Could not send this message. Your draft is preserved.");
    } else if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      const stale = isD4AgentError(failure) && failure.reason === "stale";
      setError(
        stale
          ? "Not sent: Nia's context or session changed after you wrote this. Your draft is preserved. Check it, then send again."
          : taskFailureMessage(failure, config?.providers ?? [], taskSelection),
      );
      // The resend must carry the current context and session, not the ones that went stale.
      if (stale) refresh();
    } else {
      setText((current) => (current === submitted ? "" : current));
      onSent?.(result.value.threadId);
      refresh();
    }
    setSending(false);
  };
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      className="flex-1 bg-screen"
    >
      <AppBar
        title="Nia"
        actions={
          overviewPosted ||
          niaTrackingNotices(state).length > 0 ||
          state.actionLog.some((record) => record.status !== "pending")
            ? [
                {
                  accessibilityLabel: showHistory ? "Hide history" : "History",
                  icon: "clock",
                  selected: showHistory,
                  onPress: () => setShowHistory(!showHistory),
                },
              ]
            : undefined
        }
      />
      <View style={{ paddingTop: NATIVE_LIQUID_GLASS_SUPPORTED ? insets.top : 0 }}>
        {state.threadId ? (
          <D4AgentPanel
            environmentId={environmentId}
            threadId={state.threadId}
            showHistory={showHistory}
          />
        ) : null}
      </View>
      {threadId ? (
        <NiaChatFeed environmentId={environmentId} threadId={threadId} state={state} />
      ) : (
        <View className="flex-1 px-4 py-6">
          <Text className="text-sm text-foreground-muted">
            Ask what needs attention, send a message to a thread, or start research.
          </Text>
        </View>
      )}
      {threadId ? (
        <NiaThreadRequests
          key={`${environmentId}:${threadId}`}
          environmentId={environmentId}
          threadId={threadId}
        />
      ) : null}
      <View className="gap-2 px-4 pb-4 pt-2">
        {agentMentionQuery(text) !== null && enabled && allowed ? (
          <ScrollView
            accessibilityLabel="Mention a thread, project, or pipeline"
            className="max-h-48"
          >
            {mentions.map((mention) => (
              <Pressable
                key={`${mention.kind}:${mention.id}`}
                accessibilityRole="button"
                className="px-3 py-3"
                onPress={() => {
                  setText((current) => insertAgentMention(current, mention));
                  bindDraft();
                }}
              >
                <Text className="text-primary-text">
                  {mention.kind} · {mention.title}
                </Text>
              </Pressable>
            ))}
            {mentions.length === 0 ? (
              <Text className="text-sm text-foreground-muted">No matching references.</Text>
            ) : null}
          </ScrollView>
        ) : null}
        <ComposerSurface animateLayout={false} style={{ ...surfaceShape, overflow: "hidden" }}>
          <View className="min-h-16 px-3">
            <ComposerEditor
              placeholder="Message Nia"
              multiline
              // The native iOS editor has no intrinsic height; unsized it collapses to zero and cannot be tapped.
              style={{ minHeight: 64 }}
              value={text}
              selection={selection}
              onSelectionChange={setSelection}
              editable={enabled && allowed && !sending}
              readOnly={voiceInput.freezesEditor}
              onChangeText={(value) => {
                const bounded = value.slice(0, 16000);
                setText(bounded);
                if (bounded.trim()) bindDraft();
              }}
              onSubmit={() => void submit()}
            />
          </View>
          <ComposerToolbarRow paddingBottom={4} paddingTop={2}>
            <ComposerToolbarScroller>
              <ComposerInlineControl
                size={usesLargeControls ? "large" : "regular"}
                accessibilityLabel="Nia chat model"
                disabled={!canConfigure || saving || sending}
                icon="bubble.left"
                label={`Chat · ${
                  chatSelection
                    ? formatModelSelectionLabel(config?.providers, chatSelection)
                    : "Choose model"
                }`}
                onPress={() => setPicker("chat")}
              />
              <ComposerInlineControl
                size={usesLargeControls ? "large" : "regular"}
                accessibilityLabel="Nia task model"
                disabled={!canConfigure || saving || sending}
                emphasized
                icon="brain"
                label={`Tasks · ${formatModelSelectionLabel(config?.providers, taskSelection)}`}
                onPress={() => setPicker("task")}
              />
            </ComposerToolbarScroller>
            {showsDictation ? null : (
              <ComposerDictationStartAction
                size={usesLargeControls ? "large" : "regular"}
                state={voiceInput.state}
                isAvailable={voiceInput.isAvailable}
                disabled={!enabled || !allowed || sending}
                onStart={voiceInput.start}
                onCancel={voiceInput.cancel}
              />
            )}
            <ComposerActionButton
              size={usesLargeControls ? "large" : "regular"}
              accessibilityLabel={sending ? "Sending" : "Send"}
              disabled={
                !enabled ||
                !allowed ||
                sending ||
                !text.trim() ||
                moved !== null ||
                voiceInput.blocksSubmission
              }
              icon="arrow.up"
              onPress={() => void submit()}
              variant="primary"
            />
          </ComposerToolbarRow>
          {showsDictation ? (
            <ComposerDictationToolbar showsDictation>
              <View className="h-11 flex-row items-center px-2">
                <ComposerDictationCancelAction
                  size={usesLargeControls ? "large" : "regular"}
                  presentation={voicePresentation}
                  onCancel={voiceInput.cancel}
                />
                <ComposerDictationStatus
                  audioLevels={voiceInput.audioLevels}
                  elapsedSeconds={voiceInput.elapsedSeconds}
                  phase={voiceInput.state.phase}
                  presentation={voicePresentation}
                />
                <ComposerDictationPrimaryAction
                  size={usesLargeControls ? "large" : "regular"}
                  state={voiceInput.state}
                  presentation={voicePresentation}
                  isAvailable={voiceInput.isAvailable}
                  disabled={!enabled || !allowed || sending}
                  onStart={voiceInput.start}
                  onConfirm={voiceInput.stop}
                  onCancel={voiceInput.cancel}
                />
              </View>
            </ComposerDictationToolbar>
          ) : null}
        </ComposerSurface>
        {moved ? (
          <View className="gap-2">
            <Text accessibilityRole="alert" className="text-sm text-foreground">
              {moved.message}
            </Text>
            <Pressable
              accessibilityRole="button"
              className="self-start px-4 py-3"
              onPress={() => {
                setOrigin(agentDraftOrigin(state));
                setError(null);
              }}
            >
              <Text className="text-primary-text">{moved.reassignLabel}</Text>
            </Pressable>
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" className="text-sm text-foreground-muted">
            {error}
          </Text>
        ) : null}
      </View>
      <ModelPickerSheet
        title={picker === "chat" ? "Chat model" : "Task model (used for new threads and tasks)"}
        visible={picker !== null}
        groups={picker === "chat" ? chatGroups : taskGroups}
        selected={picker === "chat" ? chatSelection : taskSelection}
        onSelect={(option) => {
          setPicker(null);
          void saveModel(
            picker === "chat"
              ? { modelSelection: option.selection }
              : { taskModelSelection: option.selection },
          );
        }}
        onClose={() => setPicker(null)}
      />
    </KeyboardAvoidingView>
  );
}

// A session that closed while the user was away is replaced by a new, empty thread. The chat keeps
// showing the previous conversation until the new session has something to show.
function NiaChatFeed({
  environmentId,
  threadId,
  state,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  state: D4AgentState;
}) {
  const projection = Option.getOrNull(useEnvironmentThread(environmentId, threadId).data);
  const chats = state.chatThreadIds ?? [];
  const previous = threadId === state.threadId ? chats[chats.indexOf(threadId) - 1] : undefined;
  const shown =
    previous !== undefined &&
    projection !== null &&
    projection.visibleTurnItems.every(isNiaSystemRow)
      ? previous
      : threadId;
  return (
    <NiaThreadFeed
      key={`${environmentId}:${shown}`}
      environmentId={environmentId}
      threadId={shown}
      state={state}
      live={shown === state.threadId}
    />
  );
}

function NiaThreadFeed({
  environmentId,
  threadId,
  state,
  live,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  state: D4AgentState;
  // The current context's session, as opposed to an archived session opened by route.
  live: boolean;
}) {
  const detail = useEnvironmentThread(environmentId, threadId);
  const projection = Option.getOrNull(detail.data);
  const thread = projection?.thread;
  const connection = useRemoteEnvironmentRuntime(environmentId);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const projects = useProjects();
  const [cache] = useState(createThreadFeedCache);
  const listRef = useRef<LegendListRef | null>(null);
  const freeze = useSharedValue(false);
  const contentInsetEndAdjustment = useSharedValue(0);
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const items = withoutHeartbeatTrace(
    (projection?.visibleTurnItems ?? []).filter((row) => !isNiaSystemRow(row)),
  );
  // Earlier sessions sit above the thread's first item, so they wait until it is loaded.
  const earlierSessionsEnd =
    live && !detail.history.hasMoreHistory && thread
      ? DateTime.toEpochMillis(thread.createdAt)
      : undefined;
  // System notices stay out of the chat; History lists them.
  const feed = buildThreadFeed(
    earlierSessionsEnd === undefined
      ? items
      : prependNiaEarlierSessions(
          items,
          (state.transcript ?? []).filter((entry) => entry.role !== "system"),
          environmentId,
          threadId,
          state.brainContext,
          earlierSessionsEnd,
        ),
    {
      attempts: projection?.attempts,
      nodes: projection?.nodes,
      checkpointSummaries: projection ? deriveThreadCheckpointSummaries(projection) : [],
      cache,
    },
  );
  const latestRun = projection ? deriveThreadActivityRun(projection) : null;
  const runtime = projection ? deriveThreadRuntime(projection) : null;
  const runlessWorkStartedAt = projection ? deriveRunlessWorkStartedAt(projection) : null;
  const detailRef = scopeThreadRef(environmentId, threadId);
  return (
    <WorkspaceMutationIdProvider threadRef={detailRef}>
      <ThreadFeed
        environmentId={environmentId}
        threadId={threadId}
        detailRef={detailRef}
        threadTitle={thread?.title ?? "Nia"}
        workspaceRoot={
          thread?.worktreePath ??
          projects.find(
            (project) =>
              project.environmentId === environmentId && project.id === thread?.projectId,
          )?.workspaceRoot
        }
        feed={feed}
        toolCallVisibility={
          AsyncResult.isSuccess(preferences)
            ? (preferences.value.toolCallVisibility ?? "showAll")
            : "showAll"
        }
        queuedMessages={[]}
        dispatchingMessageId={null}
        onEditPendingMessage={null}
        contentPresentation={projectThreadContentPresentation({
          hasDetail: projection !== null,
          detailError: Option.getOrNull(detail.error),
          detailDeleted: detail.status === "deleted",
          connectionState: connection?.connectionState ?? "available",
        })}
        latestRun={latestRun}
        activeWorkStartedAt={
          resolveThreadWorkingStartedAt({ latestRun, runtime }) ?? runlessWorkStartedAt
        }
        runlessWorkActive={runlessWorkStartedAt !== null}
        listRef={listRef}
        freeze={freeze}
        anchorMessageId={null}
        contentInsetEndAdjustment={contentInsetEndAdjustment}
        keyboardOffset={0}
        historyControls={
          detail.history.hasMoreHistory ||
          detail.history.error !== null ||
          (detail.history.gaps ?? []).length > 0
            ? {
                hasMoreHistory: detail.history.hasMoreHistory,
                loading: detail.history.loading,
                error: detail.history.error,
                gaps: detail.history.gaps ?? [],
                onLoadGap: (gapSeamItemId) =>
                  loadEarlierHistory({ environmentId, input: { threadId, gapSeamItemId } }),
                onLoadEarlier: () => {
                  void loadEarlierHistory({ environmentId, input: { threadId } });
                },
                onLoadThrough: (throughEntryId) => {
                  void loadEarlierHistory({
                    environmentId,
                    // The feed draws gaps, so a message far back loads as the page around it.
                    input: { threadId, throughEntryId, detach: true },
                  });
                },
              }
            : undefined
        }
      />
    </WorkspaceMutationIdProvider>
  );
}

function NiaThreadRequests({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const requests = useThreadRequests(scopeThreadRef(environmentId, threadId));
  const thread = useThreadShell(scopeThreadRef(environmentId, threadId));
  const projects = useProjects();
  const workspaceRoot =
    thread?.worktreePath ??
    projects.find(
      (project) => project.environmentId === environmentId && project.id === thread?.projectId,
    )?.workspaceRoot ??
    null;
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { height } = useWindowDimensions();
  const maxHeight = useDerivedValue(() => height * 0.5);
  const [collapsed, setCollapsed] = useState(false);
  const cardProgress = useDerivedValue<number>(() => (collapsed ? 0 : 1));
  const cardCoverage = useSharedValue(0);
  return (
    <View className="gap-3 px-4">
      {requests.activePendingApproval ? (
        <PendingApprovalCard
          canOperateThread={canOperateThread}
          approval={requests.activePendingApproval}
          respondingApprovalId={requests.respondingApprovalId}
          onRespond={requests.onRespondToApproval}
        />
      ) : null}
      {requests.activePendingUserInput ? (
        <PendingUserInputCard
          key={requests.activePendingUserInput.requestId}
          environmentId={environmentId}
          threadId={threadId}
          workspaceRoot={workspaceRoot}
          canOperateThread={canOperateThread}
          pendingUserInput={requests.activePendingUserInput}
          maxHeight={maxHeight}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed(!collapsed)}
          cardProgress={cardProgress}
          cardCoverage={cardCoverage}
          drafts={requests.activePendingUserInputDrafts}
          answers={requests.activePendingUserInputAnswers}
          respondingUserInputId={requests.respondingUserInputId}
          onSelectOption={requests.onSelectUserInputOption}
          onChangeCustomAnswer={requests.onChangeUserInputCustomAnswer}
          onSubmit={requests.onSubmitUserInput}
          onDismiss={requests.onDismissUserInput}
        />
      ) : null}
    </View>
  );
}
