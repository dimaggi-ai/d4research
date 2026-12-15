import {
  appendNiaSystemNotices,
  withoutHeartbeatTrace,
  prependNiaEarlierSessions,
} from "@d4research/client-runtime/d4-agent-timeline";
import { exhaustedUsageWindow } from "@d4research/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useFocusEffect } from "@react-navigation/native";
import { isAppActive, subscribeAppActive } from "../../lib/appState";
import { ScheduledTasksButton } from "../threads/ScheduledTasksButton";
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
  MessageId,
  resolveD4AgentTaskModelSelection,
  supportsD4AgentDriver,
  type D4AgentSettings,
  type D4AgentState,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2ProjectedTurnItem,
  type ThreadId,
} from "@d4research/contracts";
import { squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { createContext, use, useCallback, useRef, useState, type ReactNode } from "react";
import Animated from "react-native-reanimated";
import { useGT } from "gt-react-native";
import { ComposerModelControl } from "../../components/ComposerModelControl";
import { useCompactComposerEditor } from "../../components/ComposerSurface";
import { useComposerTextRole } from "../settings/appearance/useScaledTextRole";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { ComposerPopoverAnchor } from "../threads/ComposerPopoverAnchor";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import {
  useEnvironmentServerConfig,
  useProjects,
  useThreadShells,
  useThreadShell,
} from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { ThreadSelectionParamsContext } from "../../state/use-thread-selection";
import { useAtomCommand } from "../../state/use-atom-command";
import { latestNiaNotice } from "./d4AgentPresentation";
import { useD4AgentState } from "./useD4AgentState";
import { formatModelSelectionLabel } from "@d4research/client-runtime/state/provider-instance-display";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { D4AgentPanel } from "./D4Agent";
import { ModelPickerSheet, PickerSheet } from "../settings/PickerSheet";
import { ComposerEditor, type ComposerEditorSelection } from "../../components/ComposerEditor";
import { ComposerActionButton, ComposerInlineControl } from "../../components/ComposerToolbar";
import {
  ComposerSurface,
  THREAD_COMPOSER_BOTTOM_GUTTER,
  useComposerSurfaceShape,
} from "../threads/ThreadComposer";
import {
  ThreadFeedItemsMapContext,
  ThreadScreenSlotsContext,
  type ThreadComposerSlotProps,
  type ThreadScreenSlots,
} from "../threads/threadScreenSlots";
import {
  ComposerDictationDraftContent,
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

interface NiaComposerContextValue {
  readonly environmentId: EnvironmentId;
  readonly state: D4AgentState;
  readonly refresh: () => void;
  readonly onSessionSent: (threadId: ThreadId) => void;
}

const NiaComposerContext = createContext<NiaComposerContextValue | null>(null);

/**
 * Renders the ordinary thread screen through `children`. On Nia's route it names the session to
 * show and supplies Nia's composer and feed rules; on any other route it clears them, so a thread
 * opened inside Nia's screen (an inspector preview) is an ordinary thread again.
 */
export function D4AgentRoute({
  environmentId,
  threadId,
  children,
}: {
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  children: (shownThreadId: ThreadId | null) => ReactNode;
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
  return isAgentRoute && state && environmentId !== null && viewed.threadId !== null ? (
    <NiaThreadRoute
      environmentId={environmentId}
      state={state}
      refresh={query.refresh}
      threadId={viewed.threadId}
      onSessionSent={(sentThreadId) =>
        setViewed((current) => ({ ...current, threadId: sentThreadId }))
      }
    >
      {children}
    </NiaThreadRoute>
  ) : (
    <ThreadSelectionParamsContext value={null}>
      <ThreadFeedItemsMapContext value={null}>
        <ThreadScreenSlotsContext value={null}>
          <NiaComposerContext value={null}>{children(null)}</NiaComposerContext>
        </ThreadScreenSlotsContext>
      </ThreadFeedItemsMapContext>
    </ThreadSelectionParamsContext>
  );
}

// The standard feed intentionally drops runless notifications. Present Nia's visible
// notices as synthetic messages here only, keeping the original rows for Activity.
const noticeMessages = new WeakMap<
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProjectedTurnItem
>();
function niaMessage(row: OrchestrationV2ProjectedTurnItem): OrchestrationV2ProjectedTurnItem {
  const { item } = row;
  if (item.type !== "notification" || item.source.kind !== "system" || item.runId !== null)
    return row;
  const cached = noticeMessages.get(row);
  if (cached) return cached;
  const message: OrchestrationV2ProjectedTurnItem = {
    ...row,
    visibility: "synthetic",
    item: {
      ...item,
      type: "assistant_message",
      messageId: MessageId.make(item.id),
      text: item.detail || item.summary,
      streaming: false,
    },
  };
  noticeMessages.set(row, message);
  return message;
}

const NIA_SLOTS: ThreadScreenSlots = { title: "Nia", Composer: NiaComposerSlot };

function NiaThreadRoute({
  environmentId,
  state,
  refresh,
  threadId,
  onSessionSent,
  children,
}: NiaComposerContextValue & {
  readonly threadId: ThreadId;
  readonly children: (shownThreadId: ThreadId) => ReactNode;
}) {
  // A session that closed while the user was away is replaced by a new, empty thread. The chat
  // keeps showing the previous conversation until the new session has something of its own.
  const gt = useGT();
  const [activityOpen, setActivityOpen] = useState(false);
  const projection = Option.getOrNull(useEnvironmentThread(environmentId, threadId).data);
  const chats = state.chatThreadIds ?? [];
  const previous = threadId === state.threadId ? chats[chats.indexOf(threadId) - 1] : undefined;
  const shell = useThreadShell({ environmentId, threadId });
  const notice = threadId === state.threadId ? latestNiaNotice(state) : null;
  const unreadNotice =
    notice && Date.parse(notice) > (Date.parse(shell?.lastVisitedAt ?? "") || 0) ? notice : null;
  const shown =
    previous !== undefined &&
    projection !== null &&
    projection.visibleTurnItems.length === 0 &&
    (!notice || Date.parse(notice) < DateTime.toEpochMillis(projection.thread.createdAt))
      ? previous
      : threadId;
  const detail = useEnvironmentThread(environmentId, shown);
  const thread = Option.getOrNull(detail.data)?.thread;
  const pending = state.actionLog.some((record) => record.status === "pending");
  const current = threadId === state.threadId;
  const showActivity =
    current &&
    (pending ||
      state.actionLog.length > 0 ||
      !!state.reminders?.length ||
      !!notice ||
      !state.modelAvailable ||
      projection?.visibleTurnItems.some(
        ({ item }) => item.type === "notification" && item.source.kind === "system",
      ));
  const slots: ThreadScreenSlots = showActivity
    ? {
        ...NIA_SLOTS,
        actions: [
          {
            icon: pending ? "bell.badge" : "clock",
            accessibilityLabel: pending ? gt`Updates` : gt`Activity`,
            onPress: () => setActivityOpen(true),
          },
        ],
      }
    : NIA_SLOTS;
  const visit = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  useFocusEffect(
    useCallback(() => {
      if (!thread || !unreadNotice || shown !== threadId) return;
      const acknowledge = () => {
        void visit({ environmentId, input: { threadId, visitedAt: unreadNotice } });
      };
      if (isAppActive()) acknowledge();
      return subscribeAppActive(acknowledge);
    }, [environmentId, threadId, shown, thread, unreadNotice, visit]),
  );
  // Earlier sessions sit above the thread's first item, so they wait until it is loaded. An
  // archived session opened by route is not the current context's, so it shows only itself.
  const earlierSessionsEnd =
    shown === state.threadId && !detail.history.hasMoreHistory && thread
      ? DateTime.toEpochMillis(thread.createdAt)
      : undefined;
  const context =
    shown === state.threadId
      ? state.brainContext
      : state.openSessions?.find((session) => session.threadId === shown)?.context;
  // The same rows as the web chat: earlier sessions above, transcript-only notices merged in.
  const mapFeedItems = (items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) => {
    if (context === undefined) return withoutHeartbeatTrace(items).map(niaMessage);
    const transcript = state.transcript ?? [];
    return appendNiaSystemNotices(
      earlierSessionsEnd === undefined
        ? items
        : prependNiaEarlierSessions(
            items,
            transcript,
            environmentId,
            shown,
            context,
            earlierSessionsEnd,
          ),
      transcript,
      environmentId,
      shown,
      context,
    ).map(niaMessage);
  };
  return (
    <ThreadSelectionParamsContext value={{ environmentId, threadId: shown }}>
      <ThreadFeedItemsMapContext value={mapFeedItems}>
        <ThreadScreenSlotsContext value={slots}>
          <NiaComposerContext value={{ environmentId, state, refresh, onSessionSent }}>
            {children(shown)}
            {activityOpen && current ? (
              <PickerSheet
                title={gt`Activity`}
                visible
                onClose={() => setActivityOpen(false)}
                contentContainerClassName="pb-10"
              >
                <D4AgentPanel
                  environmentId={environmentId}
                  threadId={threadId}
                  showHistory
                  onNavigate={() => setActivityOpen(false)}
                />
              </PickerSheet>
            ) : null}
          </NiaComposerContext>
        </ThreadScreenSlotsContext>
      </ThreadFeedItemsMapContext>
    </ThreadSelectionParamsContext>
  );
}

function NiaComposerSlot(props: ThreadComposerSlotProps) {
  const nia = use(NiaComposerContext);
  return nia === null ? null : <D4AgentComposer {...nia} {...props} />;
}

/** Nia's composer: sends through the d4 agent, and owns her chat and task model choices. */
export function D4AgentComposer({
  environmentId,
  state,
  refresh,
  onSessionSent,
  bottomInset,
  contentMaxWidth,
  onHeightChange,
  onEditorFocusChange,
  onSent,
}: NiaComposerContextValue & ThreadComposerSlotProps) {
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
  const gt = useGT();
  const theme = useUniwindTheme();
  const [focused, setFocused] = useState(false);
  const compact = useCompactComposerEditor(
    useComposerTextRole(),
    text,
    Platform.OS === "ios" && focused,
  );
  const [picker, setPicker] = useState<"chat" | "task" | null>(null);
  const [saving, setSaving] = useState(false);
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
  const chatOptions = buildModelOptions(config, chatSelection, undefined, null).filter((option) =>
    supportsD4AgentDriver(option.providerDriver),
  );
  const chatGroups = groupByProvider(chatOptions);
  const chatOption =
    chatOptions.find(
      (option) =>
        option.selection.instanceId === chatSelection?.instanceId &&
        option.selection.model === chatSelection?.model,
    ) ?? null;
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
      onSessionSent(result.value.threadId);
      onSent();
      refresh();
    }
    setSending(false);
  };
  return (
    <View
      onLayout={(event) => onHeightChange(event.nativeEvent.layout.height)}
      // Android draws no gradient behind the composer, so the feed would show through it.
      className={Platform.OS === "android" ? "bg-screen px-[12px]" : "px-[12px]"}
      style={{ paddingTop: 6, paddingBottom: bottomInset + THREAD_COMPOSER_BOTTOM_GUTTER }}
    >
      <View
        className={
          Platform.OS === "android"
            ? "hidden"
            : "absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
        }
        pointerEvents="none"
      />
      <View className="w-full gap-2 self-center" style={{ maxWidth: contentMaxWidth }}>
        {agentMentionQuery(text) !== null && enabled && allowed ? (
          <ComposerPopoverAnchor>
            <GlassSurface
              glassEffectStyle="clear"
              tintColorClassName="accent-glass-surface"
              style={{ borderRadius: 16, overflow: "hidden" }}
            >
              <ScrollView
                keyboardShouldPersistTaps="always"
                accessibilityLabel="Mention a thread, project, or pipeline"
                className="max-h-[180px]"
              >
                {mentions.map((mention) => (
                  <Pressable
                    key={`${mention.kind}:${mention.id}`}
                    accessibilityRole="button"
                    className="flex-row items-center gap-2 px-3 py-3 active:bg-subtle"
                    onPress={() => {
                      setText((current) => insertAgentMention(current, mention));
                      bindDraft();
                    }}
                  >
                    <Text className="flex-1 text-foreground" numberOfLines={1}>
                      {mention.title}
                    </Text>
                    <Text className="text-xs text-foreground-muted">{mention.kind}</Text>
                  </Pressable>
                ))}
                {mentions.length === 0 ? (
                  <Text className="px-3 py-3 text-sm text-foreground-muted">{gt`No results`}</Text>
                ) : null}
              </ScrollView>
            </GlassSurface>
          </ComposerPopoverAnchor>
        ) : null}
        <ComposerSurface animateLayout={false} style={{ ...surfaceShape, overflow: "hidden" }}>
          <View onLayout={compact.onRowLayout}>
            <ComposerDictationDraftContent
              compact
              hidden={showsDictation}
              className="flex-row items-end"
            >
              <ScheduledTasksButton large={usesLargeControls} />
              <Animated.View
                className="min-w-0 flex-1"
                onLayout={compact.onEditorLayout}
                style={[
                  compact.containerStyle,
                  compact.isExpanded ? { flex: 0, width: 0 } : undefined,
                ]}
              />
              <Animated.View style={compact.editorStyle}>
                <ComposerEditor
                  placeholder="Message Nia"
                  multiline
                  {...compact.editorProps}
                  value={text}
                  selection={selection}
                  onSelectionChange={setSelection}
                  editable={enabled && allowed && !sending}
                  readOnly={voiceInput.freezesEditor}
                  onFocus={() => {
                    setFocused(true);
                    onEditorFocusChange(true);
                  }}
                  onBlur={() => {
                    setFocused(false);
                    onEditorFocusChange(false);
                  }}
                  onChangeText={(value) => {
                    const bounded = value.slice(0, 16000);
                    setText(bounded);
                    if (bounded.trim()) bindDraft();
                  }}
                  onSubmit={() => void submit()}
                />
              </Animated.View>
              <View
                className="min-w-0 shrink flex-row items-center"
                style={compact.isExpanded ? { flex: 1, justifyContent: "flex-end" } : undefined}
              >
                <ComposerModelControl
                  size={usesLargeControls ? "large" : "regular"}
                  disabled={!canConfigure || saving || sending}
                  iconOnly={!compact.isExpanded}
                  modelOption={chatOption}
                  selection={chatSelection}
                  provider={
                    config?.providers.find((p) => p.instanceId === chatSelection?.instanceId)
                      ?.driver
                  }
                  prompt={text}
                  surfaceColor={theme["--color-composer-panel"]}
                  onPress={() => setPicker("chat")}
                />
                <ComposerInlineControl
                  size={usesLargeControls ? "large" : "regular"}
                  accessibilityLabel={`${gt({ context: "section heading for a scheduled task" })`Task`} · ${formatModelSelectionLabel(config?.providers, taskSelection)}`}
                  disabled={!canConfigure || saving || sending}
                  emphasized
                  iconOnly={!compact.isExpanded}
                  icon="brain"
                  label={gt({ context: "section heading for a scheduled task" })`Task`}
                  onPress={() => setPicker("task")}
                />
              </View>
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
                accessibilityLabel={sending ? "Sending" : gt`Send`}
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
            </ComposerDictationDraftContent>
          </View>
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
        title={picker === "chat" ? "Chat model" : "Task model"}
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
    </View>
  );
}
