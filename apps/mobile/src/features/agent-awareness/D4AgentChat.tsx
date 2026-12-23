import { niaChatItems } from "@d4research/client-runtime/d4-agent-timeline";
import { exhaustedUsageWindow } from "@d4research/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import {
  environmentThreadDetails,
  threadEnvironment,
  useEnvironmentThread,
} from "../../state/threads";
import { useThreadOutline } from "../../state/use-thread-detail";
import { useFocusEffect } from "@react-navigation/native";
import { formatRelativeTimeLabel } from "@d4research/client-runtime/relative-time";
import { isAppActive, subscribeAppActive } from "../../lib/appState";
import {
  agentDraftMovedNotice,
  agentDraftOrigin,
  agentMentionOptions,
  agentMentionQuery,
  insertAgentMention,
  type AgentDraftOrigin,
} from "@d4research/client-runtime/d4-agent-references";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import {
  D4AgentError,
  resolveD4AgentTaskModelSelection,
  supportsD4AgentDriver,
  type D4AgentSettings,
  type D4AgentState,
} from "@d4research/contracts/d4Agent";
import type { EnvironmentId, RunId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { ModelSelection } from "@d4research/contracts/modelSelection";
import type { OrchestrationV2ProjectedTurnItem } from "@d4research/contracts/orchestrationV2";
import { squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import {
  createContext,
  use,
  useCallback,
  useImperativeHandle,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Animated from "react-native-reanimated";
import { useGT, useMessages } from "gt-react-native";
import { resolveComposerSendPresentation } from "../threads/composerSendPresentation";
import { quoteAssistantCitations } from "@d4research/shared/assistantCitations";
import { ComposerModelControl } from "../../components/ComposerModelControl";
import { LoadingScreen } from "../../components/LoadingScreen";
import { EmptyState } from "../../components/ui/EmptyState";
import {
  INLINE_EDITOR_MIN_WIDTH,
  useCompactComposerEditor,
} from "../../components/ComposerSurface";
import { useComposerTextRole } from "../settings/appearance/useScaledTextRole";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { ComposerPopoverAnchor } from "../threads/ComposerPopoverAnchor";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { ComposerAttachmentButton } from "../threads/ComposerAttachmentButton";
import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import {
  pickComposerFiles,
  pickComposerMedia,
  type ComposerMediaSource,
  type DraftComposerAttachment,
} from "../../lib/composerImages";
import { loadResizeImageAttachments } from "../../state/preferences";
import { scheduleUnusedComposerAttachmentCleanup } from "../../state/use-composer-drafts";
import { uploadComposerAttachment, uploadedReference } from "../../lib/attachmentUpload";
import * as Effect from "effect/Effect";
import { AppText as Text } from "../../components/ui/AppText";
import {
  useEnvironmentServerConfig,
  useProjects,
  useThreadShells,
  useQuietThreadShell,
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
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import {
  ComposerEditor,
  type ComposerEditorHandle,
  type ComposerEditorSelection,
} from "../../components/ComposerEditor";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import {
  ComposerSurface,
  SendActionButton,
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
  ComposerDictationButton,
  ComposerDictationError,
  ComposerDictationLevelPill,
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
  readonly onOpenApprovals?: () => void;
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
  const gt = useGT();
  const { isReady: connectionsReady, presentation } = useEnvironmentPresentation(environmentId);
  const environmentUnreachable = connectionsReady && presentation?.entry.enabled !== true;
  const identity = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.d4AgentIdentity({ environmentId, input: {} }),
  );
  const shell = useQuietThreadShell(
    environmentId !== null && threadId !== null ? { environmentId, threadId } : null,
  );
  // Read while the shell has no row, so the thread loads alongside the shell instead of after it.
  const unlistedDetail = useEnvironmentThread(
    shell === null ? environmentId : null,
    shell === null ? threadId : null,
  );
  const projectId =
    shell === null
      ? (Option.getOrNull(unlistedDetail.data)?.thread.projectId ?? null)
      : shell.projectId;
  const isAgentProject =
    environmentId !== null &&
    threadId !== null &&
    identity.data !== null &&
    (identity.data.threadId === threadId || projectId === identity.data.projectId);
  // Without an identity, only Nia's state still lists the chats she closed.
  const resolveArchivedRoute =
    environmentId !== null &&
    threadId !== null &&
    shell === null &&
    (identity.data === null || projectId === null);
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
  if (isAgentProject && !state && query.error === null)
    return (
      <View className="flex-1 justify-center bg-screen p-4">
        <Text className="text-sm text-foreground-muted">Loading Nia…</Text>
      </View>
    );
  // The ordinary composer would send Nia's thread a plain turn, so a connected machine keeps the
  // error here. While it is offline, the ordinary chat shows the cached messages.
  if (isAgentProject && !state && presentation?.connection.phase === "connected")
    return (
      <View className="flex-1 justify-center bg-screen">
        <EmptyState
          variant="plain"
          title={gt`Could not open Nia`}
          detail={query.error ?? ""}
          actionLabel={gt`Try again`}
          onAction={query.refresh}
        />
      </View>
    );
  if (resolveArchivedRoute && !state && query.error === null && !environmentUnreachable)
    return <LoadingScreen message={gt`Opening thread…`} messagePlacement="above-spinner" />;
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
  const gt = useGT();
  const m = useMessages();
  const [activityOpen, setActivityOpen] = useState(false);
  const [toolCallsShown, setToolCallsShown] = useState(false);
  // The whole thread would redraw the screen with every streamed word.
  const thread = useThreadOutline({ environmentId, threadId })?.projection.thread;
  const history = useAtomValue(environmentThreadDetails.historyAtom({ environmentId, threadId }));
  const shell = useQuietThreadShell({ environmentId, threadId });
  const notice = threadId === state.threadId ? latestNiaNotice(state) : null;
  const unreadNotice =
    notice && Date.parse(notice) > (Date.parse(shell?.lastVisitedAt ?? "") || 0) ? notice : null;
  const pending = state.actionLog.some((record) => record.status === "pending");
  const current = threadId === state.threadId;
  const slots: ThreadScreenSlots = {
    title: "Nia",
    Composer: NiaComposerSlot,
    ...(toolCallsShown ? {} : { toolCallVisibility: "zen" }),
    ...(current
      ? {
          actions: [
            {
              icon: pending ? "bell.badge" : "clock",
              accessibilityLabel: pending ? gt`Updates` : gt`Activity`,
              onPress: () => setActivityOpen(true),
            },
          ],
        }
      : {}),
  };
  const visit = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  useFocusEffect(
    useCallback(() => {
      if (!thread || !unreadNotice) return;
      const acknowledge = () => {
        void visit({ environmentId, input: { threadId, visitedAt: unreadNotice } });
      };
      if (isAppActive()) acknowledge();
      return subscribeAppActive(acknowledge);
    }, [environmentId, threadId, thread, unreadNotice, visit]),
  );
  // Earlier sessions sit above the thread's first item, so they wait until it is loaded. An
  // archived session opened by route is not the current context's, so it shows only itself.
  const earlierSessionsEnd =
    current && !history.hasMoreHistory && thread
      ? DateTime.toEpochMillis(thread.createdAt)
      : undefined;
  const context = current
    ? state.brainContext
    : state.openSessions?.find((session) => session.threadId === threadId)?.context;
  const mapFeedItems = (
    items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
    activeRunId: RunId | null,
  ) =>
    niaChatItems(
      items,
      state.transcript ?? [],
      environmentId,
      threadId,
      context,
      earlierSessionsEnd,
      activeRunId,
      current && state.waitingThreads?.length
        ? {
            threads: state.waitingThreads,
            title: gt`Waiting on you`,
            relativeTime: (at) => formatRelativeTimeLabel(at, m),
          }
        : undefined,
    );
  return (
    <ThreadSelectionParamsContext value={{ environmentId, threadId }}>
      <ThreadFeedItemsMapContext value={mapFeedItems}>
        <ThreadScreenSlotsContext value={slots}>
          <NiaComposerContext
            value={{
              environmentId,
              state,
              refresh,
              onSessionSent,
              ...(current ? { onOpenApprovals: () => setActivityOpen(true) } : {}),
            }}
          >
            {children(threadId)}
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
                  onNavigate={() => setActivityOpen(false)}
                />
                <SettingsSection>
                  <SettingsSwitchRow
                    icon="hammer"
                    label={gt`Tool calls in chat`}
                    value={toolCallsShown}
                    onValueChange={setToolCallsShown}
                  />
                </SettingsSection>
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
async function pickAttachments(
  source: ComposerMediaSource | "files",
  existingCount: number,
  maxBytes: number | undefined,
) {
  const options = { existingCount, resizeImages: await loadResizeImageAttachments() };
  if (source !== "files") return pickComposerMedia({ ...options, source, maxVideoBytes: maxBytes });
  const { files, error } = await pickComposerFiles({ ...options, maxBytes });
  return { attachments: files, error };
}

export function D4AgentComposer({
  environmentId,
  state,
  refresh,
  onSessionSent,
  onOpenApprovals,
  bottomInset,
  contentMaxWidth,
  onHeightChange,
  onEditorFocusChange,
  onSent,
  insertQuoteRef,
  onStopThread,
  running = false,
  canSteer = false,
}: NiaComposerContextValue & ThreadComposerSlotProps) {
  const editor = useRef<ComposerEditorHandle>(null);
  const m = useMessages();
  const presentation = resolveComposerSendPresentation(
    {
      editingQueuedMessage: false,
      running,
      canSteer,
      followUpBehavior: "queue",
      deliveryDeferred: false,
    },
    m,
  );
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
  const [rowWidth, setRowWidth] = useState(0);
  const [attachments, setAttachments] = useState<readonly DraftComposerAttachment[]>([]);
  const files = useRef<readonly DraftComposerAttachment[]>([]);
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release temporary picker files when Nia's composer unmounts, including late selections.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      scheduleUnusedComposerAttachmentCleanup(files.current);
    };
  }, []);
  const replaceAttachments = (next: readonly DraftComposerAttachment[]) => {
    const removed = files.current.filter((file) => !next.includes(file));
    files.current = next;
    setAttachments(next);
    if (removed.length) scheduleUnusedComposerAttachmentCleanup(removed);
  };
  const [picking, setPicking] = useState(false);
  const capabilities = config?.environment.capabilities;
  const maxBytes = capabilities?.fileAttachments?.maxUploadBytes;
  const empty = !text.trim() && !attachments.length;
  const compact = useCompactComposerEditor(
    useComposerTextRole(),
    text.length > 0,
    Platform.OS === "ios" && focused,
    attachments.length > 0,
  );
  const [picker, setPicker] = useState<"chat" | "task" | null>(null);
  const [saving, setSaving] = useState(false);
  const [origin, setOrigin] = useState<AgentDraftOrigin | null>(null);
  if (empty && !picking && origin !== null) setOrigin(null);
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
  const voicePresentation = resolveVoiceComposerPresentation(voiceInput.state);
  const showsDictationLevel =
    voiceInput.state.phase === "recording" ||
    voiceInput.state.phase === "transcribing" ||
    voiceInput.state.phase === "post-processing";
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
  useImperativeHandle(insertQuoteRef, () => (quote: string) => {
    const next = (textRef.current.trimEnd() + quoteAssistantCitations(quote)).trimStart();
    if (sending || moved || !enabled || !allowed || voiceInput.freezesEditor || next.length > 16000)
      return false;
    bindDraft();
    setText(next);
    setSelection({ start: next.length, end: next.length });
    editor.current?.focus();
    return true;
  });
  const pick = async (source: ComposerMediaSource | "files") => {
    if (picking || sending || moved || !enabled || !allowed || !capabilities?.attachmentUploads)
      return;
    setPicking(true);
    setError(null);
    bindDraft();
    try {
      const result = await pickAttachments(source, attachments.length, maxBytes);
      const added = result.attachments;
      if (mounted.current) {
        replaceAttachments([...attachments, ...added]);
        setError(result.error);
      } else {
        scheduleUnusedComposerAttachmentCleanup(added);
      }
    } catch {
      setError(gt`Could not attach file`);
    }
    setPicking(false);
  };
  const submit = async (followUp: "queue" | "steer" = "queue") => {
    if (sending || picking || !enabled || !allowed || empty || moved || voiceInput.blocksSubmission)
      return;
    const submitted = text;
    const target = origin ?? agentDraftOrigin(state);
    setSending(true);
    setError(null);
    const uploaded = await Effect.runPromise(
      Effect.forEach(attachments, (file) =>
        uploadComposerAttachment(environmentId, file).pipe(
          Effect.map((id) => uploadedReference(file, id)),
        ),
      ),
    ).catch(() => null);
    if (!uploaded || !mounted.current) {
      setError(gt`Could not attach file`);
      setSending(false);
      return;
    }
    const result = await send({
      environmentId,
      input: {
        text: submitted.trim(),
        ...(uploaded.length ? { attachments: uploaded } : {}),
        ...(running ? { followUpBehavior: followUp } : {}),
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
      replaceAttachments([]);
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
        {showsDictationLevel ? (
          <ComposerDictationLevelPill audioLevels={voiceInput.audioLevels} />
        ) : null}
        {onOpenApprovals && state.actionLog.some((record) => record.status === "pending")
          ? (() => {
              const pendingCount = state.actionLog.filter(
                (record) => record.status === "pending",
              ).length;
              const label =
                pendingCount === 1
                  ? "1 approval waiting for you"
                  : `${pendingCount} approvals waiting for you`;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  className="flex-row items-center justify-between gap-2 rounded-2xl border border-border bg-panel px-3.5 py-2.5 active:opacity-80"
                  onPress={onOpenApprovals}
                >
                  <Text className="flex-1 text-sm font-medium text-foreground" numberOfLines={1}>
                    {label}
                  </Text>
                  <Text className="text-sm font-medium text-primary-text">Review</Text>
                </Pressable>
              );
            })()
          : null}
        <ComposerSurface animateLayout={false} style={{ ...surfaceShape, overflow: "hidden" }}>
          {attachments.length ? (
            <View className="px-[14px] pb-2.5 pt-2">
              <ComposerAttachmentStrip
                environmentId={environmentId}
                attachments={attachments}
                onRemove={(id) => {
                  if (!sending && !picking)
                    replaceAttachments(attachments.filter((file) => file.id !== id));
                }}
              />
            </View>
          ) : null}
          <View
            onLayout={(event) => {
              compact.onRowLayout(event);
              setRowWidth(event.nativeEvent.layout.width);
            }}
          >
            <View className="flex-row items-end">
              <ComposerAttachmentButton
                size={usesLargeControls ? "large" : "regular"}
                disabled={
                  !enabled ||
                  !allowed ||
                  !capabilities?.attachmentUploads ||
                  sending ||
                  picking ||
                  !!moved ||
                  voiceInput.freezesEditor
                }
                supportsFiles={maxBytes !== undefined}
                onPickMedia={pick}
                onPickFiles={() => pick("files")}
              />
              <Animated.View
                className="min-w-0 flex-1"
                onLayout={compact.onEditorLayout}
                style={[
                  { minWidth: compact.isExpanded ? 0 : INLINE_EDITOR_MIN_WIDTH },
                  compact.containerStyle,
                  compact.isExpanded ? { flex: 0, width: 0 } : undefined,
                ]}
              />
              <Animated.View style={compact.editorStyle}>
                <ComposerEditor
                  ref={editor}
                  dictationEdit={voiceInput.dictationEdit}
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
                <View className={compact.isExpanded ? "min-w-0 shrink" : "shrink-0"}>
                  <ComposerModelControl
                    size={usesLargeControls ? "large" : "regular"}
                    disabled={!canConfigure || saving || sending}
                    iconOnly={!compact.isExpanded}
                    modelNameOnly={rowWidth < 460}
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
                </View>
              </View>
              <ComposerDictationButton
                size={usesLargeControls ? "large" : "regular"}
                state={voiceInput.state}
                statusLabel={voicePresentation.statusLabel}
                isAvailable={voiceInput.isAvailable}
                disabled={!enabled || !allowed || sending}
                onStart={voiceInput.start}
                onStop={voiceInput.stop}
                onCancel={voiceInput.cancel}
              />
              {onStopThread &&
              empty &&
              voiceInput.state.phase !== "recording" &&
              !voiceInput.sendPending ? (
                <ComposerActionButton
                  size={usesLargeControls ? "large" : "regular"}
                  accessibilityLabel={gt`Stop agent`}
                  icon="stop.fill"
                  variant="danger"
                  disabled={sending}
                  onPress={onStopThread}
                />
              ) : (
                <SendActionButton
                  size={usesLargeControls ? "large" : "regular"}
                  presentation={presentation}
                  accessibilityLabel={sending ? "Sending" : presentation.label}
                  disabled={
                    !enabled ||
                    !allowed ||
                    sending ||
                    picking ||
                    empty ||
                    moved !== null ||
                    voiceInput.blocksSubmission
                  }
                  onSend={(action) => void submit(action === "steer" ? "steer" : "queue")}
                />
              )}
            </View>
          </View>

          {voiceInput.state.phase === "error" ? (
            <ComposerDictationError
              error={voiceInput.state.error}
              code={voiceInput.state.errorCode}
              onDismiss={voiceInput.cancel}
            />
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
      >
        {picker === "chat" ? (
          <Pressable
            accessibilityRole="button"
            className="mx-5 min-h-[44px] flex-row items-center border-b border-border-subtle active:opacity-70"
            onPress={() => setPicker("task")}
          >
            <Text
              className="flex-1 text-base text-primary-text"
              numberOfLines={1}
            >{`${gt({ context: "section heading for a scheduled task" })`Task`} · ${formatModelSelectionLabel(config?.providers, taskSelection)}`}</Text>
          </Pressable>
        ) : null}
      </ModelPickerSheet>
    </View>
  );
}
