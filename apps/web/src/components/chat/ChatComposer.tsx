import { copySnapshot } from "./copySnapshot";
import { composerRequiresModifier } from "@d4research/client-runtime/composer-shortcut-context";
import { voiceMessageDuration } from "@d4research/shared/speech";
import { readVoiceRecording, saveVoiceRecording } from "../../lib/voiceRecordingStore";
import { VoiceInputSetup } from "./VoiceInputSetup";
import { useComposerTypingGuard } from "./useComposerTypingGuard";
import { insertAttachmentReferencesForDraft } from "./composerAttachmentReferences";
import type { ComposerAttachmentInsertion } from "@d4research/client-runtime/composer-editor/attachment-insertion";
import { DESKTOP_PASTE_AS_TEXT_EVENT } from "../../lib/desktopPasteAsText";
import { isPreviewFocused } from "../../lib/previewFocus";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";
import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
  runtimeModeConfig,
  resolveRuntimeModeOptions,
  runtimeModeDenial,
} from "./runtimeModeConfig";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import {
  usePrimaryEnvironmentId,
  useEnvironmentIdentities,
  useEnvironmentMachines,
} from "../../state/environments";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  importPastedComposerText,
  type PastedComposerClipboard,
  readPastedComposerClipboard,
  readPastedPlainText,
} from "../composerInlineTokenPaste";
import {
  createPendingUserInputVoicePersistentDraft,
  hasActiveVoiceInputForQuestionRequest,
  questionAttachmentDraftId,
  trackOpenQuestionAttachmentDraft,
  trackPendingUserInputRequest,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import type { AssistantCitation } from "@d4research/contracts/assistantCitations";
import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
} from "@d4research/contracts/auth";
import type {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@d4research/contracts/baseSchemas";
import {
  type ChatAttachment as ContractChatAttachment,
  type ChatFileAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@d4research/contracts/chatAttachment";
import type {
  ComposerContextId,
  ResponseContextRecord,
  ThreadContextRecord,
  EnvironmentContextRecord,
  ComposerContextRecord,
} from "@d4research/contracts/composerContext";
import type { ScopedThreadRef } from "@d4research/contracts/environment";
import { EnvironmentRequestInvalidError } from "@d4research/contracts/environmentHttp";
import {
  type PreviewAnnotationPayload,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
} from "@d4research/contracts/ipc";
import type {
  KeybindingCommand,
  ResolvedKeybindingsConfig,
} from "@d4research/contracts/keybindings";
import { clampManagedRuntimeMode } from "@d4research/contracts/managedPolicy";
import type { ModelSelection } from "@d4research/contracts/modelSelection";
import type { OrchestrationV2Run } from "@d4research/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { RuntimeMode, ProviderInteractionMode } from "@d4research/contracts/providerPolicy";
import type { ServerProvider } from "@d4research/contracts/server";
import type { ThreadPullRequestLink } from "@d4research/contracts/threadPullRequest";
import type {
  EnvironmentConnectionPresentation,
  IndirectUploadRoute,
  PreparedConnection,
} from "@d4research/client-runtime/connection";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@d4research/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { formatComposerModelMention } from "@d4research/client-runtime/composer-model-mentions";
import { isPasteAsTextShortcut } from "@d4research/client-runtime/text-paste";
import {
  detectPastedSecrets,
  pastedSecretReference,
  pastedSecretReferenceFiles,
  secretRequestFailureMessage,
  type PastedSecretSource,
} from "@d4research/client-runtime/secret-request";
import { scopedThreadKey, scopeThreadRef } from "@d4research/client-runtime/environment";
import { parseCodexFeedbackCommand } from "@d4research/client-runtime/state/threads";
import { readHostEnvironmentId } from "../../state/primaryEnvironment";
import { closeOpenPopups } from "../ui/open-popups";
import {
  isTriggerAtPromptStart,
  serializeComposerFileLink,
} from "@d4research/shared/composerTrigger";
import {
  canFallbackLocalFileToPath,
  type FolderDropTarget,
  folderDropTarget,
  resolveLocalFilePath,
} from "./folderDrop";
import { wslImagePasteReader } from "./composerFocusRedirect";
import { splitTransferredFiles } from "./workspaceFileDrop";
import { createModelSelection, normalizeModelSlug } from "@d4research/shared/model";
import { USAGE_LIMITS_COMMAND } from "@d4research/shared/usageLimits";
import {
  lazy,
  memo,
  Suspense,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
  useSyncExternalStore,
} from "react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { createPortal, flushSync } from "react-dom";
import {
  clampCollapsedComposerCursor,
  type ComposerTrigger,
  type ComposerSubmissionIntent,
  collapseExpandedComposerCursor,
  composerSubmissionIntentForKey,
  sendAndNextChordMeanings,
  composerStateAtPromptEnd,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  formatAssistantCitationForComposer,
  isPathSuggestionCurrent,
  extendReplacementRangeForTrailingSpace,
  replaceTextRange,
} from "../../composer-logic";
import {
  deriveComposerSendState,
  getAntigravitySendBlockReason,
  resolveComposerInteractionMode,
  resolveComposerProviderSelection,
  threadShellHasStarted,
} from "../ChatView.logic";
import { threadHasStarted, draftModelSelectionApplies } from "../../lib/chatThreadActions";
import {
  dataTransferHasComposerMention,
  makeComposerMentionDragHandlers,
} from "./composerMentionDrag";
import { serializeComposerImages } from "./composerImagePersistence";
import {
  isInsideCollapsedComposerControls,
  isInsideRestingComposerControlScope,
  markOpenToEffort,
  markOpenToPermissions,
} from "./composerEventScope";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
  composerFileNeedsReattach,
  composerDraftHasNonPromptContent,
  composerDraftHasUserContent,
  composerTargetKey,
  readComposerDraftPrompt,
  resolveLiveComposerDraftTarget,
  useComposerDraftStore,
  useComposerThreadDraft,
  deriveEffectiveComposerModelState,
  useComposerDraftModelState,
} from "../../composerDraftStore";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../../threadRoutes";
import { ComposerStashBadge } from "./ComposerStashBadge";
import { ComposerStashMenu } from "./ComposerStashMenu";
import { useComposerTriggerState } from "./useComposerTriggerState";
import { composerMainSurfaceClassName } from "./ComposerSurface";
import { useComposerMultilinePrompt } from "./useComposerMultilinePrompt";
import {
  type QueuedAttachmentContextBinding,
  reconcileAttachmentContextReferences,
  useRetainedContextPayloads,
} from "./composerContextUndo";
import { ComposerBanner } from "./ComposerBanner";
import { ReadAloudBar } from "./ReadAloudBar";
import { CollapsedComposerPromptPreview } from "./CollapsedComposerPromptPreview";
import {
  ComposerBannerStack,
  type ComposerBannerStackItem,
  type ComposerBannerStackContent,
} from "./ComposerBannerStack";
import {
  attachmentsToReleaseOnUploadCapabilityLoss,
  classifyComposerAttachmentFile,
  composerOtherFilesForPresentation,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  fileFitsUploadLimit,
  isPreviewableComposerVideo,
  clipboardHtmlImageContent,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
  readComposerImageBytes,
  clipboardImageNotReady,
} from "./composerAttachmentFiles";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import { prepareImageForAttachment } from "../../lib/imageCompression";
import {
  releaseAttachmentUpload,
  releaseDraftAttachment,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { attachmentUploadBlockReason } from "../../lib/attachmentUploadState";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { useDictationSubmissionShortcut } from "../../speech/useDictationSubmissionShortcut";
import {
  useEnvironmentSpeechInput,
  type VoiceInputPersistentDraft,
} from "../../speech/useEnvironmentSpeechInput";
import { ComposerDictationLevelPill, ComposerSpeechControls } from "./ComposerSpeechButton";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { shortcutLabelForCommand, type ShortcutMatchContext } from "../../keybindings";
import type { TerminalContextDraft, TerminalContextSelection } from "../../lib/terminalContext";
import {
  environmentContextRecord,
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@d4research/shared/composerContextReferences";
import {
  shouldUseCompactComposerPrimaryActions,
  shouldUseCompactComposerFooter,
  resolveRestingComposerControlsLayout,
  shouldAnimateComposerRestingTransition,
} from "../composerFooterLayout";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
} from "../composerContextPresentation";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import {
  collectInlineContextIds,
  type ComposerContextReference,
  ensureInlineContextReferences,
  formatInlineContextReference,
  insertInlineContextReference,
  inlineContextReferenceReplacement,
  leadingBoundary,
} from "@d4research/client-runtime/composer-editor/inline-context-references";
import {
  attachmentContextRecord,
  copyableAttachmentContextRecord,
  previewAnnotationContextId,
  previewAnnotationContextRecord,
  reviewCommentContextId,
  reviewCommentContextReference,
  reviewCommentContextRecord,
  terminalContextReference,
  terminalContextRecord,
  threadContextReference,
  environmentContextReference,
  threadContextRecord,
} from "~/lib/composerContextRecords";
import { rememberCopiedComposerAttachments } from "~/lib/copiedComposerAttachments";
import { useThreadContextDrop, threadContextDropTargetProps } from "./threadContextDrag";
import { droppedThreadContextRecord } from "./threadContextDrop.logic";
import { readThreadShell, useProjects, useVisibleThreadShells } from "~/state/entities";
import { useLinkedEnvironments, offersLinkedEnvironmentsAtom } from "~/state/peerLinks";
import { encodeComposerContextFragment } from "@d4research/shared/composerContextClipboard";
import { threadContextAttachment } from "~/lib/threadContextAttachment";
import {
  type ComposerCommandItem,
  ComposerCommandMenu,
  composerSuggestionOptionId,
} from "./ComposerCommandMenu";
import {
  ComposerAttachButton,
  ComposerAttachInput,
  ComposerAttachmentFileList,
  ComposerAttachmentMediaRow,
  ComposerFilePreviewDialog,
  ComposerQueuedAttachmentRow,
  ComposerRestingImagePreviews,
} from "./ComposerAttachmentStrip";
import {
  CollapsedComposerStopAction,
  ComposerPrimaryActions,
  type ComposerStopHandle,
} from "./ComposerPrimaryActions";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { resolveComposerMenuActiveItemId } from "./composerMenuHighlight";
import { buildPullRequestReferenceContext } from "../pullRequest/pullRequestDetail.logic";
import {
  getComposerPromptInjectionState,
  getComposerReasoningStep,
  getComposerProviderState,
  renderProviderTraitsMenuContent,
  renderProviderTraitsPicker,
} from "./composerProviderState";
import { readPromptUltrathink } from "./TraitsPicker";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "./ExpandedImagePreview";
import { cn, isMacPlatform, randomUUID } from "~/lib/utils";
import {
  getComposerPromptLengthValidationMessage,
  getComposerSubmissionValidationMessage,
  isComposerSubmissionBlocked,
  submitComposerDraft,
} from "./composerSubmission";
import { ComposerPromptLengthValidation } from "./ComposerPromptLengthValidation";
import { notifyIfDraftWorkPending, pendingDraftWork } from "./pendingDraftWork";
import { importComposerThreadAttachment } from "./composerThreadImport";
import { observeResize } from "~/lib/observeResize";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "@d4research/client-runtime/thread-pull-requests";
import { formatProviderSkillDisplayName } from "@d4research/shared/inlineSkills";
import { threadOpens } from "~/state/threadOpens";
import {
  RuntimeModeLimitsTargetContext,
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import {
  useEnvironmentScope,
  usePreparedConnection,
  readEnvironmentScope,
} from "../../state/session";
import {
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "@d4research/shared/composerPullRequestMatches";
import type { ElementContextDraft } from "../../lib/elementContext";
import type { PullRequestListInput } from "@d4research/contracts/pullRequest";
import { useDebouncedValue, useThreadSearch } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { promptSuggestionToAccept, usePromptSuggestion } from "./usePromptSuggestion";
import { useFreshSessionArmed } from "./freshSessionArms";
import { matchComposerModelItems } from "./composerModelMentions";
import { Kbd } from "../ui/kbd";
import { DISCONNECTED_COMPOSER_PLACEHOLDER } from "../../composerPlaceholder";
import {
  ComposerCommandMenuLayer,
  DeferredComposerCommandMenuLayer,
} from "./ComposerCommandMenuLayer";
import { type QueuedMessageStashMove, useComposerStash } from "./useComposerStash";
import {
  ComposerTasksBadge,
  ComposerTasksContent,
  ComposerTasksDrawer,
  type ComposerTaskStep,
  type ComposerTasksProgress,
} from "./ComposerTasksBadge";
import type { ThreadSyncPhase } from "@d4research/client-runtime/state/threads";
import { ComposerFooter } from "./ComposerFooter";
import {
  isTextLikeFile,
  makePastedContext,
  PASTED_CONTEXT_MAX_CHARS,
  PASTED_CONTEXT_MAX_COUNT,
  type PastedContextDraft,
  pastedTextLabel,
  readableTextFile,
  readPastedContextFiles,
  shouldConvertPasteToContext,
} from "../../lib/pastedContext";
import {
  getPendingSnapShotAnimations,
  pendingSnapShotAnimationIdsForTarget,
  subscribeToPendingSnapShotAnimations,
} from "../../lib/snapShotAnimation";
import { useComposerPathSearch } from "../../lib/composerPathSearchState";
import { measureRestingComposerControls } from "./restingComposerControlsMeasurement";
import {
  type ComposerCitationCommentRequest,
  type ComposerPromptEditorHandle,
  ComposerPromptEditor,
} from "../ComposerPromptEditor";
import {
  matchComposerEnvironmentItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
} from "@d4research/client-runtime/composerThreadItems";
import { useComposerContextImport } from "./useComposerContextImport";
import { readPreparedConnection } from "~/state/session";
import {
  pullRequestEnvironment,
  usePullRequestList,
  type EnvironmentQueryTarget,
} from "~/state/pullRequests";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ComposerControl, ComposerControlSeparator } from "./ComposerControl";
import { ComposerPendingPastedContexts } from "./ComposerPendingPastedContexts";
import { ComposerPlanFollowUpBanner } from "./ComposerPlanFollowUpBanner";
import { ComposerSessionSkillsControl } from "./ComposerSessionSkillsControl";
import {
  matchesPullRequestQuery,
  rankPullRequestMatches,
} from "../pullRequest/pullRequestList.logic";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";
import { ContextWindowMeter, ContextWindowMeterPlaceholder } from "./ContextWindowMeter";
import {
  providerSupportsManualCompaction,
  resolveContextWindowModelDisplayName,
  shouldReserveContextWindowMeter,
} from "./ContextWindowMeter.logic";
import { VoiceConversationBanner } from "./VoiceConversationControl";
import { composerDraftOperationKey } from "./composerDraftOperationKey";
import {
  providerSkillsToInventoryEntries,
  toComposerFallbackSkills,
} from "../../composerSkillFallback";
import { activeDevScenarioName, applyDevTrigger } from "../../devPipeline";
import { useSkillsInventory } from "../../hooks/useSkillsInventory";
import { useVoiceConversation } from "../../hooks/useVoiceConversation";
import { usePanelAnimationSettings } from "../../panelAnimations";
import { basenameOfPath } from "../../pierre-icons";
import {
  deriveDirectiveSuggestions,
  deriveResearchProviderCandidatesFromProviders,
  parseInlineDelegateTrigger,
  parseResearchTrigger,
  resolveResearchDirective,
  stripResearchTrigger,
} from "../../researchPipeline";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useNavigate } from "@tanstack/react-router";
import { assistantCitationLabel } from "@d4research/shared/assistantCitations";
import { openAssistantCitation, sideChatParentId } from "../../lib/assistantCitationNavigation";
import { Button } from "../ui/button";
import { ArrowRightIcon, CircleAlertIcon, PlayIcon, BuildingIcon, ReplyIcon } from "lucide-react";
import { useManagedPolicy } from "../../state/managedPolicy";
import { proposedPlanTitle } from "@d4research/shared/proposedPlanText";
import { hasProviderSetup } from "./ProviderStatusBanner";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  NO_PROVIDER_MODEL_SELECTION,
  sortProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { type AppModelOption, getAppModelOptionsForInstance } from "../../modelSelection";
import type { UnifiedSettings } from "@d4research/contracts/settings";
import { isVideoAttachment, type SessionPhase, type Thread, type ThreadShell } from "../../types";
import { Spinner } from "../ui/spinner";
import { composerCommandKeyHandler } from "./composerCommandKey";
import { HELD_COMPOSER_SEND_BANNER_ID } from "./ComposerHeldSendBanner";
import type { ComposerPromptHistory, ComposerPromptHistoryPosition } from "./composerPromptHistory";
import type {
  LatestProposedPlanState,
  PendingApproval,
  PendingUserInput,
} from "../../session-logic";
import { usePendingUserInputDraft } from "./usePendingThreadRequests";
import {
  composerRunsDraftLocally,
  resolveComposerDispatchMode,
  type ComposerDispatchMode,
  type ForkLatest,
} from "@d4research/client-runtime/state/composer-dispatch";
import type { ContextWindowSnapshot } from "@d4research/client-runtime/state/context-window";
import {
  dedupeSlashMenuItems,
  getProviderSlashCommandsForSlashMenu,
  getProviderSkillsForSlashMenu,
  providerSkillHasFile,
  providerSkillInstructions,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@d4research/client-runtime/providerSkills";
import { searchProviderSkills } from "../../providerSkillSearch";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import {
  useHasSoftwareKeyboard,
  useSoftwareKeyboardOpen,
} from "../../hooks/useSoftwareKeyboardOpen";
import { fillPendingSecretRequest } from "./SecretRequestCard";
import {
  appendPendingKeys,
  getPendingKeys,
  hasPendingKeys,
  isPendingKey,
  usePendingKeys,
} from "./pendingKeys";
import { PastedSecretChips } from "./PastedSecretChips";
import { AddSecretDialog } from "./AddSecretDialog";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { useStableCallback } from "../../hooks/useStableCallback";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import {
  cancelHeldComposerSend,
  composerAttachmentCancelGeneration,
  countPreparingComposerImages,
  invalidatePendingSubmit,
  useComposerSendHeld,
  usePreparingComposerImages,
  useSubmitAfterPreparingImages,
} from "./preparingComposerImages";
import { isQueuedFileAttachment, isQueuedImageAttachment } from "./queuedMessageEdit";
import {
  type LocalFilePathFallbackEntry,
  useComposerAttachmentIntake,
} from "./useComposerAttachmentIntake";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import type { TimelineScrollKey } from "./pageScrollController";

const COMPOSER_PULL_REQUEST_LIST_LIMIT = 99;
const isEnvironmentRequestInvalidError = Schema.is(EnvironmentRequestInvalidError);
const COMPOSER_PULL_REQUEST_RESULT_LIMIT = 12;

const EMPTY_PULL_REQUEST_LIST_TARGETS: ReadonlyArray<EnvironmentQueryTarget<PullRequestListInput>> =
  [];

const COMPOSER_RESTING_TRANSITION_CLEANUP_BUFFER_MS = 50;

const COMPOSER_RESTING_TRANSITION_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

const COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX = 4;

function useComposerRestingTransition(
  isCollapsed: boolean,
  restingControlsRef: React.RefObject<HTMLDivElement | null>,
  onOverlayHeightChange: (height: number) => void,
  animationsActive: boolean,
  animationDurationMs: number,
) {
  const elementRef = useRef<HTMLDivElement>(null);
  const isCollapsedRef = useRef(isCollapsed);
  const previousCollapsedRef = useRef(isCollapsed);
  const previousHeightRef = useRef<number | null>(null);
  const previousModelStripHeightRef = useRef<number | null>(null);
  const previousContentOffsetsRef = useRef<{
    promptFromTop: number | null;
    promptHeight: number | null;
    actionFromBottom: number | null;
    controlsFromBottom: number | null;
    controlsFromLeft: number | null;
    surfaceBottomInset: number | null;
  }>({
    promptFromTop: null,
    promptHeight: null,
    actionFromBottom: null,
    controlsFromBottom: null,
    controlsFromLeft: null,
    surfaceBottomInset: null,
  });
  const animationRef = useRef<Animation | null>(null);
  const animationTargetHeightRef = useRef<number | null>(null);
  const contentAnimationsRef = useRef<Animation[]>([]);
  const stateChangeAnimationsRef = useRef<Animation[]>([]);
  const pinnedOverlayRef = useRef<HTMLElement | null>(null);
  const transitionCleanupTimeoutRef = useRef<number | null>(null);
  const transitionLayoutRequestRef = useRef(0);
  const hasCompletedInitialLayoutRef = useRef(false);

  const clearOverlayPin = () => {
    // The overlay belongs to the chat view and outlives this composer, so it
    // is remembered from pin time rather than re-resolved through a ref that
    // React may already have detached during unmount.
    const overlay = pinnedOverlayRef.current;
    pinnedOverlayRef.current = null;
    overlay?.style.removeProperty("height");
    overlay?.style.removeProperty("display");
    overlay?.style.removeProperty("flex-direction");
    overlay?.style.removeProperty("justify-content");
  };

  const clearTransitionStyles = () => {
    const element = elementRef.current;
    const footer = element?.querySelector<HTMLElement>('[data-chat-composer-footer="true"]');
    element?.style.removeProperty("overflow");
    element?.style.removeProperty("clip-path");
    element?.style.removeProperty("overflow-clip-margin");
    element
      ?.querySelector<HTMLElement>('[data-chat-composer-surface="true"]')
      ?.style.removeProperty("height");
    footer?.style.removeProperty("position");
    footer?.style.removeProperty("top");
    footer?.style.removeProperty("bottom");
    footer?.style.removeProperty("left");
    footer?.style.removeProperty("right");
    footer?.style.removeProperty("height");
    const shell = element?.closest<HTMLElement>('[data-slot="composer-shell"]');
    shell?.removeAttribute("data-model-strip-transition");
    const modelStrip = shell?.querySelector<HTMLElement>('[data-composer-model-strip="true"]');
    for (const property of [
      "position",
      "top",
      "visibility",
      "height",
      "min-height",
      "padding-top",
      "align-items",
      "z-index",
      "pointer-events",
    ]) {
      modelStrip?.style.removeProperty(property);
    }
    clearOverlayPin();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the ResizeObserver callback current with the committed composer collapse state.
  useLayoutEffect(() => {
    isCollapsedRef.current = isCollapsed;
  });

  const transitionToCurrentGeometry = (stateChanged: boolean) => {
    const element = elementRef.current;
    const surface = element?.querySelector<HTMLElement>('[data-chat-composer-surface="true"]');
    if (!element || !surface) return;

    const nextIsCollapsed = isCollapsedRef.current;

    const visibleTransitionElement = (selector: string) =>
      Array.from(element.querySelectorAll<HTMLElement>(selector)).find(
        (candidate) => candidate.getClientRects().length > 0,
      ) ?? null;
    const prompt = visibleTransitionElement(
      '[data-composer-prompt-surface="true"], [data-chat-composer-transition-prompt="true"]',
    );
    const action = visibleTransitionElement('[data-chat-composer-transition-actions="true"]');
    const footer = element.querySelector<HTMLElement>('[data-chat-composer-footer="true"]');
    const continuousControls =
      element.dataset.inlineRestingControls === "true" || element.dataset.modelOnlyStrip === "true";
    const controls = nextIsCollapsed
      ? restingControlsRef.current
      : element.querySelector<HTMLElement>('[data-chat-composer-controls="left"]');

    const shell = element.closest<HTMLElement>('[data-slot="composer-shell"]');
    const modelStrip = shell?.querySelector<HTMLElement>('[data-composer-model-strip="true"]');
    const interruptedStripHeight =
      animationRef.current && modelStrip ? modelStrip.getBoundingClientRect().height : null;
    const interruptedAnimation = animationRef.current;
    const interruptedPromptTop = interruptedAnimation
      ? (prompt?.getBoundingClientRect().top ?? null)
      : null;
    const interruptedActionTop = interruptedAnimation
      ? (action?.getBoundingClientRect().top ?? null)
      : null;
    const interruptedControlsLeft = interruptedAnimation
      ? (controls?.getBoundingClientRect().left ?? null)
      : null;
    const interruptedControlsTop = interruptedAnimation
      ? (controls?.getBoundingClientRect().top ?? null)
      : null;
    const interruptedHeight = interruptedAnimation ? element.getBoundingClientRect().height : null;
    const interruptedTargetHeight = animationTargetHeightRef.current;
    const interruptedCurrentTime =
      typeof interruptedAnimation?.currentTime === "number"
        ? interruptedAnimation.currentTime
        : null;
    const interruptedDuration = interruptedAnimation?.effect?.getComputedTiming().duration;
    if (transitionCleanupTimeoutRef.current !== null) {
      window.clearTimeout(transitionCleanupTimeoutRef.current);
      transitionCleanupTimeoutRef.current = null;
    }
    interruptedAnimation?.cancel();
    animationRef.current = null;
    for (const animation of contentAnimationsRef.current) animation.cancel();
    contentAnimationsRef.current = [];
    if (stateChanged) {
      for (const animation of stateChangeAnimationsRef.current) animation.cancel();
      stateChangeAnimationsRef.current = [];
    }
    clearTransitionStyles();

    const nextRect = element.getBoundingClientRect();
    const nextHeight = nextRect.height;
    const nextModelStripHeight = modelStrip?.getBoundingClientRect().height ?? null;
    // The chat view resize-observes the overlay to place the timeline
    // inset, the scroll-to-end pill, and the mini player. Publishing the
    // destination height here turns that feedback into one update instead
    // of a ChatView re-render on every animation frame.
    const overlay = element.closest<HTMLElement>('[data-chat-composer-overlay="true"]');
    const overlayRect = overlay?.getBoundingClientRect();
    const overlayHeight = overlayRect?.height ?? null;
    if (overlayHeight !== null) {
      onOverlayHeightChange(overlayHeight);
    }
    const nextPromptRect = prompt?.getBoundingClientRect() ?? null;
    const nextPromptTop = nextPromptRect?.top ?? null;
    const nextActionTop = action?.getBoundingClientRect().top ?? null;
    const nextControlsRect = controls?.getBoundingClientRect() ?? null;
    const nextControlsTop = nextControlsRect?.top ?? null;
    const footerBottom = footer ? nextRect.bottom - footer.getBoundingClientRect().bottom : 1;
    const previousHeight = interruptedHeight ?? previousHeightRef.current;
    const targetChanged =
      interruptedTargetHeight === null || Math.abs(interruptedTargetHeight - nextHeight) >= 0.5;
    const shouldAnimate = shouldAnimateComposerRestingTransition({
      hasCompletedInitialLayout: hasCompletedInitialLayoutRef.current,
      stateChanged,
      hasInterruptedAnimation: interruptedHeight !== null,
    });

    if (
      shouldAnimate &&
      animationsActive &&
      previousHeight !== null &&
      Math.abs(previousHeight - nextHeight) >= 0.5
    ) {
      const remainingDuration =
        typeof interruptedDuration === "number" && interruptedCurrentTime !== null
          ? Math.max(1, interruptedDuration - interruptedCurrentTime)
          : animationDurationMs;
      const duration =
        interruptedHeight !== null && !targetChanged ? remainingDuration : animationDurationMs;
      element.style.overflow = "clip";
      if (modelStrip) {
        const controlsClearance = Math.max(
          nextModelStripHeight ?? 0,
          previousModelStripHeightRef.current ?? 0,
        );
        element.style.overflowClipMargin = `${controlsClearance}px`;
        element.style.clipPath = `inset(0 0 -${controlsClearance}px 0)`;
      }
      surface.style.height = "100%";

      if (overlay && overlayHeight !== null) {
        overlay.style.height = `${String(overlayHeight)}px`;
        overlay.style.display = "flex";
        overlay.style.flexDirection = "column";
        overlay.style.justifyContent = "flex-end";
        pinnedOverlayRef.current = overlay;
      }

      if (footer) {
        footer.style.position = "absolute";
        footer.style.top = "auto";
        footer.style.bottom = `${String(footerBottom)}px`;
        footer.style.height = "3rem";
        if (nextIsCollapsed) {
          footer.style.left = "auto";
          footer.style.right = "1px";
        } else {
          footer.style.left = "1px";
          footer.style.right = "1px";
        }
      }

      let stripAnimation: Animation | null = null;
      if (modelStrip) {
        const stripHeight = modelStrip.getBoundingClientRect().height;
        const stripOverlap = -Number.parseFloat(getComputedStyle(modelStrip).marginTop);
        const fromHeight =
          interruptedStripHeight ??
          (previousCollapsedRef.current
            ? (previousModelStripHeightRef.current ?? stripHeight)
            : stripOverlap);
        const toHeight = nextIsCollapsed ? stripHeight : stripOverlap;
        modelStrip.style.position = "relative";
        modelStrip.style.top = "auto";
        modelStrip.style.visibility = "visible";
        modelStrip.style.minHeight = "0";
        modelStrip.style.paddingTop = "0";
        modelStrip.style.alignItems = "flex-end";
        modelStrip.style.pointerEvents = "none";
        modelStrip.style.zIndex = "20";
        shell?.setAttribute("data-model-strip-transition", "true");
        stripAnimation = modelStrip.animate(
          [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }],
          { duration, easing: COMPOSER_RESTING_TRANSITION_EASING, fill: "both" },
        );
      }

      const animation = element.animate(
        [{ height: `${previousHeight}px` }, { height: `${nextHeight}px` }],
        {
          duration,
          easing: COMPOSER_RESTING_TRANSITION_EASING,
          fill: "both",
        },
      );
      animationRef.current = animation;
      animationTargetHeightRef.current = nextHeight;

      const animatedRect = element.getBoundingClientRect();
      const previousBottom =
        overlayRect && previousContentOffsetsRef.current.surfaceBottomInset !== null
          ? overlayRect.bottom - previousContentOffsetsRef.current.surfaceBottomInset
          : animatedRect.bottom;
      const bottomShift = previousBottom - animatedRect.bottom;
      const previousPromptTop =
        interruptedPromptTop ??
        (previousContentOffsetsRef.current.promptFromTop === null
          ? null
          : animatedRect.top + bottomShift + previousContentOffsetsRef.current.promptFromTop);
      const previousActionTop =
        interruptedActionTop ??
        (previousContentOffsetsRef.current.actionFromBottom === null
          ? null
          : previousBottom - previousContentOffsetsRef.current.actionFromBottom);
      const contentAnimations: Animation[] = stripAnimation ? [stripAnimation] : [];
      const animateContentPosition = (
        content: HTMLElement | null,
        previousTop: number | null,
        previousLeft: number | null = null,
      ) => {
        if (!content || previousTop === null) return;
        const rect = content.getBoundingClientRect();
        const offset = previousTop - rect.top;
        const offsetX = previousLeft === null ? 0 : previousLeft - rect.left;
        if (Math.abs(offset) < 0.5 && Math.abs(offsetX) < 0.5) return;
        contentAnimations.push(
          content.animate(
            [{ transform: `translate(${offsetX}px, ${offset}px)` }, { transform: "none" }],
            {
              duration,
              easing: COMPOSER_RESTING_TRANSITION_EASING,
            },
          ),
        );
      };
      animateContentPosition(prompt, previousPromptTop);
      animateContentPosition(action, previousActionTop);
      if (continuousControls) {
        const previousControlsTop =
          interruptedControlsTop ??
          (previousContentOffsetsRef.current.controlsFromBottom === null
            ? null
            : previousBottom - previousContentOffsetsRef.current.controlsFromBottom);
        const previousControlsLeft =
          interruptedControlsLeft ??
          (previousContentOffsetsRef.current.controlsFromLeft === null
            ? null
            : animatedRect.left + previousContentOffsetsRef.current.controlsFromLeft);
        animateContentPosition(controls, previousControlsTop, previousControlsLeft);
      }
      contentAnimationsRef.current = contentAnimations;

      if (stateChanged) {
        const stateChangeAnimations: Animation[] = [];

        const previousPromptHeight = previousContentOffsetsRef.current.promptHeight;
        if (
          !nextIsCollapsed &&
          prompt &&
          nextPromptRect &&
          previousPromptHeight !== null &&
          nextPromptRect.height - previousPromptHeight >= 0.5
        ) {
          const hiddenHeight = nextPromptRect.height - previousPromptHeight;
          stateChangeAnimations.push(
            prompt.animate(
              [
                { clipPath: `inset(0 0 ${String(hiddenHeight)}px 0)` },
                { clipPath: "inset(0 0 0 0)" },
              ],
              {
                duration,
                easing: COMPOSER_RESTING_TRANSITION_EASING,
              },
            ),
          );
        }

        const arrivingControls = nextIsCollapsed
          ? restingControlsRef.current
          : element.querySelector<HTMLElement>('[data-chat-composer-controls="left"]');
        if (arrivingControls && !continuousControls) {
          const drift = nextIsCollapsed
            ? -COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX
            : COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX;
          stateChangeAnimations.push(
            arrivingControls.animate(
              [
                { opacity: 0, transform: `translateY(${String(drift)}px)` },
                { opacity: 1, transform: "none" },
              ],
              {
                duration: nextIsCollapsed ? duration : duration / 2,
                delay: nextIsCollapsed ? 0 : duration / 2,
                fill: "backwards",
                easing: COMPOSER_RESTING_TRANSITION_EASING,
              },
            ),
          );
        }

        const arrivingImagePreviews = nextIsCollapsed
          ? Array.from(
              element.querySelectorAll<HTMLElement>('[data-chat-composer-resting-images="true"]'),
            )
          : Array.from(
              element.querySelectorAll<HTMLElement>('[data-chat-composer-expanded-image="true"]'),
            );
        for (const imagePreview of arrivingImagePreviews) {
          stateChangeAnimations.push(
            imagePreview.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: nextIsCollapsed ? duration : duration / 2,
              delay: nextIsCollapsed ? 0 : duration / 2,
              fill: "backwards",
              easing: COMPOSER_RESTING_TRANSITION_EASING,
            }),
          );
        }
        stateChangeAnimationsRef.current = stateChangeAnimations;
      }

      const finishTransition = (cancelAnimations: boolean) => {
        if (animationRef.current !== animation) return;
        if (transitionCleanupTimeoutRef.current !== null) {
          window.clearTimeout(transitionCleanupTimeoutRef.current);
          transitionCleanupTimeoutRef.current = null;
        }
        if (cancelAnimations) {
          animation.cancel();
          for (const contentAnimation of contentAnimationsRef.current) {
            contentAnimation.cancel();
          }
          for (const stateChangeAnimation of stateChangeAnimationsRef.current) {
            stateChangeAnimation.cancel();
          }
        }
        animationRef.current = null;
        animationTargetHeightRef.current = null;
        contentAnimationsRef.current = [];
        stateChangeAnimationsRef.current = [];
        animation.cancel();
        stripAnimation?.cancel();
        clearTransitionStyles();
      };
      void animation.finished.catch(() => undefined).then(() => finishTransition(false));
      // A suspended document timeline can leave `finished` pending while
      // these measurement styles remain active. Wall-clock cleanup makes
      // the natural layout the eventual source of truth in that case.
      transitionCleanupTimeoutRef.current = window.setTimeout(
        () => finishTransition(true),
        duration + COMPOSER_RESTING_TRANSITION_CLEANUP_BUFFER_MS,
      );
    } else {
      animationTargetHeightRef.current = null;
    }

    previousCollapsedRef.current = nextIsCollapsed;
    previousHeightRef.current = nextHeight;
    previousModelStripHeightRef.current = nextModelStripHeight;
    previousContentOffsetsRef.current = {
      promptFromTop: nextPromptTop === null ? null : nextPromptTop - nextRect.top,
      promptHeight: nextPromptRect?.height ?? null,
      actionFromBottom: nextActionTop === null ? null : nextRect.bottom - nextActionTop,
      controlsFromBottom: nextControlsTop === null ? null : nextRect.bottom - nextControlsTop,
      controlsFromLeft: nextControlsRect === null ? null : nextControlsRect.left - nextRect.left,
      surfaceBottomInset: overlayRect ? overlayRect.bottom - nextRect.bottom : null,
    };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measures and animates composer DOM geometry after parent layout updates settle.
  useLayoutEffect(() => {
    const requestId = transitionLayoutRequestRef.current + 1;
    transitionLayoutRequestRef.current = requestId;
    const stateChanged = previousCollapsedRef.current !== isCollapsed;
    // A non-Git context strip enters or leaves flow through ChatView state in
    // an earlier layout effect. Let React flush that parent update before the
    // FLIP reads its destination geometry, while still running before paint.
    queueMicrotask(() => {
      if (transitionLayoutRequestRef.current !== requestId) return;
      transitionToCurrentGeometry(stateChanged);
    });
    return () => {
      if (transitionLayoutRequestRef.current === requestId) {
        transitionLayoutRequestRef.current += 1;
      }
    };
  }, [isCollapsed, transitionToCurrentGeometry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observes composer DOM size to update transition geometry without rerendering every animation frame.
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    const body = element.querySelector<HTMLElement>('[data-chat-composer-body="true"]');
    return observeResize(body ? [element, body] : element, (entries) => {
      if (animationRef.current) {
        if (body && entries.some((entry) => entry.target === body)) {
          transitionToCurrentGeometry(false);
        }
        return;
      }
      const elementRect = element.getBoundingClientRect();
      const visibleTransitionElement = (selector: string) =>
        Array.from(element.querySelectorAll<HTMLElement>(selector)).find(
          (candidate) => candidate.getClientRects().length > 0,
        ) ?? null;
      const promptRect = visibleTransitionElement(
        '[data-composer-prompt-surface="true"], [data-chat-composer-transition-prompt="true"]',
      )?.getBoundingClientRect();
      const actionTop = visibleTransitionElement(
        '[data-chat-composer-transition-actions="true"]',
      )?.getBoundingClientRect().top;
      const controlsRect = (
        isCollapsedRef.current
          ? restingControlsRef.current
          : visibleTransitionElement('[data-chat-composer-controls="left"]')
      )?.getBoundingClientRect();
      previousHeightRef.current = elementRect.height;
      previousContentOffsetsRef.current = {
        promptFromTop: promptRect === undefined ? null : promptRect.top - elementRect.top,
        promptHeight: promptRect?.height ?? null,
        actionFromBottom: actionTop === undefined ? null : elementRect.bottom - actionTop,
        controlsFromBottom:
          controlsRect === undefined ? null : elementRect.bottom - controlsRect.top,
        controlsFromLeft: controlsRect === undefined ? null : controlsRect.left - elementRect.left,
        surfaceBottomInset:
          (element
            .closest<HTMLElement>('[data-chat-composer-overlay="true"]')
            ?.getBoundingClientRect().bottom ?? elementRect.bottom) - elementRect.bottom,
      };
    });
  }, [restingControlsRef, transitionToCurrentGeometry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Releases composer animations, transition timers and temporary DOM styles on unmount.
  useEffect(() => {
    hasCompletedInitialLayoutRef.current = true;
    return () => {
      if (transitionCleanupTimeoutRef.current !== null) {
        window.clearTimeout(transitionCleanupTimeoutRef.current);
        transitionCleanupTimeoutRef.current = null;
      }
      animationRef.current?.cancel();
      animationRef.current = null;
      animationTargetHeightRef.current = null;
      for (const animation of contentAnimationsRef.current) animation.cancel();
      contentAnimationsRef.current = [];
      for (const animation of stateChangeAnimationsRef.current) animation.cancel();
      stateChangeAnimationsRef.current = [];
      clearTransitionStyles();
    };
  }, [clearTransitionStyles]);

  return elementRef;
}

// React Compiler will not cache the menu items around inline gt`` calls, which re-rendered every row per keypress.
const MODEL_COMMAND_DESCRIPTION = msg("Switch response model for this thread");
const SIDE_COMMAND_DESCRIPTION = msg("Ask a side question in a new side chat");
const BTW_COMMAND_DESCRIPTION = msg("Same as /side");
const CLEAR_COMMAND_DESCRIPTION = msg("Start a fresh session; earlier messages stay visible");
const SECRET_COMMAND_DESCRIPTION = msg("Add a key or password, kept out of chat");
const FORK_COMMAND_DESCRIPTION = msg("Fork from the last response");

/** Reads and disarms a paste-as-text deadline: the shortcut applies to one paste only. */
function consumePasteAsTextShortcut(deadline: { current: number }): boolean {
  const armed = Date.now() <= deadline.current;
  deadline.current = 0;
  return armed;
}

function useRestingComposerControlsLayout(host: HTMLDivElement | null, useControlsAsHost = false) {
  const [controls, setControls] = useState<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const attachControls = (element: HTMLDivElement | null) => {
    controlsRef.current = element;
    setControls(element);
  };
  const [layout, setLayout] = useState<{
    hiddenCount: number;
    iconOnlyCount?: number;
    visible: boolean;
  }>({ hiddenCount: 0, visible: true });

  const measure = () => {
    const currentHost = useControlsAsHost ? controls : host;
    if (currentHost === null || !controls) return;

    const measurement = measureRestingComposerControls(controls);
    if (!measurement) return;
    const style = getComputedStyle(currentHost);
    const hostWidth =
      currentHost.clientWidth -
      (Number.parseFloat(style.paddingInlineStart) || 0) -
      (Number.parseFloat(style.paddingInlineEnd) || 0);

    setLayout((current) => {
      const next = resolveRestingComposerControlsLayout({
        ...measurement,
        hostWidth,
        previous: current,
      });
      return next.hiddenCount === current.hiddenCount &&
        next.iconOnlyCount === current.iconOnlyCount &&
        next.visible === current.visible
        ? current
        : next;
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observes control DOM size, mutations and font loading to measure the resting controls.
  useLayoutEffect(() => {
    const currentHost = useControlsAsHost ? controls : host;
    if (!currentHost || !controls) return;
    let stopObserving = () => {};
    const observeControls = () => {
      stopObserving();
      stopObserving = observeResize(
        [
          currentHost,
          controls,
          ...controls.querySelectorAll<HTMLElement>(
            "[data-resting-block], [data-composer-control-label], [data-chat-provider-model-picker-label]",
          ),
        ],
        measure,
      );
      measure();
    };
    observeControls();
    const mutations = new MutationObserver(observeControls);
    mutations.observe(controls, { childList: true, subtree: true, characterData: true });
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      stopObserving();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [host, controls, useControlsAsHost, measure]);

  return {
    controlsRef,
    attachControls,
    hiddenBlockCount: layout.hiddenCount,
    iconOnlyBlockCount: layout.iconOnlyCount ?? 0,
    controlsVisible: layout.visible,
  };
}

const ComposerFooterPrimaryActions = memo(function ComposerFooterPrimaryActions(props: {
  compact: boolean;
  runId: ComponentProps<typeof ComposerPrimaryActions>["runId"];
  hideCompactToggle?: boolean;
  canOperateThread: boolean;
  activeContextWindow: ContextWindowSnapshot | null;
  reserveContextWindowMeter: boolean;
  voiceInputActive?: boolean;
  children?: ReactNode;
  activeThreadModelDisplayName: string | null;
  isPreparingWorktree: boolean;
  pendingAction: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    isResponding: boolean;
    isComplete: boolean;
  } | null;
  isRunning: boolean;
  canInterrupt: boolean;
  followUpBehavior: "queue" | "steer";
  canSteer: boolean;
  alternateShortcutLabel: string | null;
  showPlanFollowUpPrompt: boolean;
  promptHasText: boolean;
  isSendBusy: boolean;
  isSendHeld: boolean;
  sendDisabledReason: string | null;
  isConnecting: boolean;
  isEnvironmentUnavailable: boolean;
  unavailableStatus: string | null;
  hasSendableContent: boolean;
  canResume: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  isEditingQueuedMessage: boolean;
  onSubmitMessage: React.MouseEventHandler<HTMLButtonElement>;
  onResume: () => void;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  stopShortcutLabel: string | null;
  stopRef: Ref<ComposerStopHandle | null>;
  onImplementPlanInNewThread: () => void;
  onCompactContext?: (() => void) | undefined;
  compactDisabled: boolean;
  compactDisabledReason: string | null;
  compactBeforeSendTokens: number | null;
  keepFullHistory: boolean;
  onToggleKeepFullHistory: () => void;
}) {
  return (
    <>
      {props.activeContextWindow ? (
        <ContextWindowMeter
          usage={props.activeContextWindow}
          modelDisplayName={props.activeThreadModelDisplayName}
          onCompact={props.onCompactContext}
          compactDisabled={props.compactDisabled}
          compactDisabledReason={props.compactDisabledReason}
        />
      ) : props.reserveContextWindowMeter ? (
        <ContextWindowMeterPlaceholder />
      ) : null}
      <ComposerPrimaryActions
        voiceInputActive={props.voiceInputActive ?? false}
        compact={props.compact}
        runId={props.runId}
        hideCompactToggle={props.hideCompactToggle}
        canOperateThread={props.canOperateThread}
        pendingAction={props.pendingAction}
        isRunning={props.isRunning}
        canInterrupt={props.canInterrupt}
        followUpBehavior={props.followUpBehavior}
        canSteer={props.canSteer}
        alternateShortcutLabel={props.alternateShortcutLabel}
        showPlanFollowUpPrompt={props.showPlanFollowUpPrompt}
        promptHasText={props.promptHasText}
        isSendBusy={props.isSendBusy}
        isSendHeld={props.isSendHeld}
        sendDisabledReason={props.sendDisabledReason}
        isConnecting={props.isConnecting}
        isEnvironmentUnavailable={props.isEnvironmentUnavailable}
        unavailableStatus={props.unavailableStatus}
        isPreparingWorktree={props.isPreparingWorktree}
        hasSendableContent={props.hasSendableContent}
        canResume={props.canResume}
        preserveComposerFocusOnPointerDown={props.preserveComposerFocusOnPointerDown ?? false}
        isEditingQueuedMessage={props.isEditingQueuedMessage}
        onSubmitMessage={props.onSubmitMessage}
        onResume={props.onResume}
        onPreviousPendingQuestion={props.onPreviousPendingQuestion}
        onInterrupt={props.onInterrupt}
        stopShortcutLabel={props.stopShortcutLabel}
        stopRef={props.stopRef}
        onImplementPlanInNewThread={props.onImplementPlanInNewThread}
        compactBeforeSendTokens={props.compactBeforeSendTokens}
        keepFullHistory={props.keepFullHistory}
        onToggleKeepFullHistory={props.onToggleKeepFullHistory}
      >
        {props.children}
      </ComposerPrimaryActions>
    </>
  );
});

export interface ChatComposerHandle {
  replacePrompt: (text: string) => boolean;
  focusAtEnd: () => void;
  focusAt: (cursor: number) => void;
  addDroppedFiles: (files: File[]) => void;
  /**
   * Stages files only when this composer belongs to `threadRef`: null for another thread, else
   * whether intake staged any of them (it reports its own rejections).
   */
  attachFilesToThread: (
    threadRef: ScopedThreadRef,
    files: File[],
    options?: { readonly focus?: boolean; readonly reservedDraftKey?: string },
  ) => Promise<boolean> | null;
  getAttachmentTargetKey: () => string;
  readonly acceptsNewAttachments: boolean;
  /** The largest such file `threadRef`'s composer stages, or why it can't; null for another thread. */
  attachmentLimitFor: (
    threadRef: ScopedThreadRef,
    file: Pick<File, "name" | "type">,
  ) =>
    | { readonly maxBytes: number; readonly indirectRoute: IndirectUploadRoute | null }
    | { readonly error: string }
    | null;
  /**
   * Adds a file on this machine by its path, only where the agent may read this machine's files
   * and its backend is known to share this disk. Null for another thread.
   */
  attachLocalFilePathToThread: (
    threadRef: ScopedThreadRef,
    path: string,
  ) => Promise<boolean> | null;
  addDroppedFolders: (folders: File[]) => void;
  hasPendingAttachments: () => boolean;
  insertTextAtEnd: (text: string, options?: { ensureLeadingBoundary?: boolean }) => boolean;
  /** Routes a paste made outside the composer the same way as a paste into it. */
  pasteTextAtEnd: (
    clipboardData: DataTransfer,
    options: { bypassAutoAttachment: boolean; trusted: boolean },
  ) => boolean;
  citeAssistantText: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
  replyToResponse: (response: ResponseContextRecord) => boolean;
  openModelPicker: () => void;
  stepReasoningEffort: (direction: 1 | -1) => void;
  toggleModelPicker: () => void;
  openControl: (command: KeybindingCommand) => void;
  isModelPickerOpen: () => boolean;
  isVoiceInputActive: () => boolean;
  /** Stops the running turn through the visible Stop button; false when none is mounted. */
  requestStop: () => boolean;
  isCaretAtStart: () => boolean;
  compactContext: () => void;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  };
  resetCursorState: (options?: {
    cursor?: number;
    prompt?: string;
    detectTrigger?: boolean;
  }) => void;
  addTerminalContext: (selection: TerminalContextSelection) => void;
  getSendContext: () => {
    answeringPendingUserInput: boolean;
    shownPendingApprovalIds: ReadonlyArray<RuntimeRequestId>;
    prompt: string;
    images: ComposerImageAttachment[];
    files: ComposerFileAttachment[];
    terminalContexts: TerminalContextDraft[];
    elementContexts: ElementContextDraft[];
    pastedContexts: PastedContextDraft[];
    previewAnnotations: PreviewAnnotationPayload[];
    reviewComments: ReviewCommentContext[];
    threadContexts: ThreadContextRecord[];
    environmentContexts: EnvironmentContextRecord[];
    selectedPromptEffort: string | null;
    selectedModelSelection: ModelSelection;
    multipleModelSelections: ReadonlyArray<ModelSelection> | null;
    providerAvailable: boolean;
    selectedProvider: ProviderDriverKind;
    selectedModel: string;
    selectedProviderModels: ReadonlyArray<ServerProvider["models"][number]>;
    interactionMode: ProviderInteractionMode;
    interactionModeEnabled: boolean;
  };
  validateProviderInput: (providerInput: string) => boolean;
  setMultipleModelSelections: (selections: ReadonlyArray<ModelSelection>) => void;
}

export interface ChatComposerProps {
  activeProjectCwd: string | null;
  composerPastedContextsRef: React.RefObject<PastedContextDraft[]>;
  composerElementContextsRef: React.RefObject<ElementContextDraft[]>;
  onPipelineTargetPolicyChange: (policy: UnifiedSettings["pipelineTargetPolicy"]) => void;
  onStartDeepResearch: (scenarioName?: string) => void;
  canStartResearch: boolean;
  researchScenarios: ReadonlyArray<string>;
  devPipelines: ReadonlyArray<string>;
  composerDraftTarget: ScopedThreadRef | DraftId;
  environmentId: EnvironmentId;
  canOperateThread: boolean;
  attachmentUploadsCapabilityKnown: boolean;
  supportsAttachmentUploads: boolean;
  supportsQuestionAttachments: boolean;
  maxFileAttachmentBytes: number | null;
  indirectUploadRoute: IndirectUploadRoute | null;
  routeKind: "server" | "draft";
  routeThreadRef: ScopedThreadRef;
  draftId: DraftId | null;
  multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  supportsMultipleModels: boolean;
  onMultipleModelSelectionsChange: React.Dispatch<
    React.SetStateAction<ReadonlyArray<ModelSelection> | null>
  >;

  activeThreadId: ThreadId | null;
  activeThread: Thread | undefined;
  activeThreadShell: ThreadShell | null;
  /** Reads the thread's messages when recall needs them; the timeline changes with every update. */
  readPromptHistory: () => ComposerPromptHistory;
  onSteerNextQueuedMessage: () => boolean;
  /** Queued messages, or background work the thread waits on. */
  threadOwesWork: () => boolean;
  activeThreadRuns: ReadonlyArray<OrchestrationV2Run>;
  forceExpandedOnMobile: boolean;
  projectSelectionRequired: boolean;

  phase: SessionPhase;
  canInterrupt: boolean;
  isConnecting: boolean;
  isSendBusy: boolean;
  canResume: boolean;
  isRevertingCheckpoint?: boolean;
  sendDisabledReason: string | null;
  isPreparingWorktree: boolean;
  canSteer: boolean;
  bannerItems: readonly ComposerBannerStackItem[];
  resumeCompactionTokens: number | null;
  keepFullHistory: boolean;
  onToggleKeepFullHistory: () => void;
  onUsageLimitsCommand?: (() => void) | undefined;
  /** The Scroll to end button is showing just above the composer, where the level pill floats. */
  scrollToEndShown?: boolean;
  sideChatAvailable?: boolean;
  sideChatDisabledReason?: string | null;
  onForkLatest?: ForkLatest | undefined;
  /** Arms a fresh session for the next message; absent where `/clear` is unavailable. */
  onFreshSession?: (() => void) | undefined;
  environmentUnavailable: {
    readonly label: string;
    readonly connection: EnvironmentConnectionPresentation;
  } | null;

  activePendingApproval: PendingApproval | null;
  pendingApprovals: PendingApproval[];
  onHeldRequestIdsChange?: (requestIds: ReadonlySet<string>) => void;
  pendingUserInputs: PendingUserInput[];
  activePendingIsResponding: boolean;
  respondingRequestIds: RuntimeRequestId[];

  showPlanFollowUpPrompt: boolean;
  activeProposedPlan: LatestProposedPlanState | null;
  activeTasksProgress: ComposerTasksProgress | null;
  activeTaskSteps: readonly ComposerTaskStep[] | null;
  threadSyncPhase: ThreadSyncPhase | null;

  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;

  lockedProvider: ProviderDriverKind | null;
  providerStatuses: ServerProvider[];
  providerCatalogKnown: boolean;
  activeProjectDefaultModelSelection: ModelSelection | null | undefined;
  activeThreadModelSelection: ModelSelection | null | undefined;
  reportedModelSelection?: ModelSelection | null;
  activeProjectId: ProjectId | null;
  projectName?: string | undefined;

  activeContextWindow: ContextWindowSnapshot | null;
  compactThreadUnavailable: boolean;
  compactDisabled: boolean;
  compactDisabledReason: string | null;

  resolvedTheme: "light" | "dark";
  settings: UnifiedSettings;
  keybindings: ResolvedKeybindingsConfig;
  getShortcutContext: (eventTarget: EventTarget | null) => ShortcutMatchContext;
  terminalOpen: boolean;
  gitCwd: string | null;
  pullRequestProjectId: ProjectId | null;
  pullRequestRepository: string | null;
  threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  restingControlsHost: HTMLDivElement | null;
  restingControlsHaveLeadingContext: boolean;
  onRestingControlsVisibilityChange: (visible: boolean) => void;
  onComposerOverlayHeightChange: (height: number) => void;

  promptRef: React.RefObject<string>;
  composerImagesRef: React.RefObject<ComposerImageAttachment[]>;
  composerFilesRef: React.RefObject<ComposerFileAttachment[]>;
  composerTerminalContextsRef: React.RefObject<TerminalContextDraft[]>;
  composerRef: React.RefObject<ChatComposerHandle | null>;
  onPageScrollKeyDown: (key: TimelineScrollKey, repeat: boolean) => boolean;
  onPageScrollKeyUp: (key: string) => void;
  onPageScrollRelease: () => void;

  editingQueuedAttachments: ReadonlyArray<{
    readonly attachment: ContractChatAttachment;
    readonly url: string | null;
    readonly contextIds?: ReadonlyArray<ComposerContextId> | undefined;
  }> | null;
  removedEditingQueuedAttachments?: ReadonlyArray<QueuedAttachmentContextBinding> | undefined;
  onRemoveEditingQueuedAttachment: (attachmentId: string) => void;
  onRestoreEditingQueuedAttachment?: ((attachment: ContractChatAttachment) => void) | undefined;
  /** Set when the stash can hold everything the edited queued message carries. */
  canMoveEditingQueuedMessageToStash?: boolean;
  /** Takes the edited message out of the queue; resolves false when it stays queued. */
  onMoveEditingQueuedMessageToStash?: (move: QueuedMessageStashMove) => Promise<boolean>;

  onCompactContext: () => void;
  onSend: (
    e?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
  ) => void;
  captureDetachedSend?: () => (
    e?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
    directAnnotation?: {
      annotation: PreviewAnnotationPayload;
      image: ComposerImageAttachment | null;
    },
    detachedOverride?: {
      readonly prompt: string;
      readonly sendContext: ReturnType<ChatComposerHandle["getSendContext"]>;
    },
  ) => void;
  onResume: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
  onSelectActivePendingUserInputOption: (questionId: string, optionValue: string) => boolean;
  onAdvanceActivePendingUserInput: () => void;
  onDismissActivePendingUserInput: (requestId: RuntimeRequestId) => void;
  onPreviousActivePendingUserInputQuestion: () => void;
  onChangeActivePendingUserInputCustomAnswer: (
    questionId: string,
    value: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
  ) => void;

  onProviderModelSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: { focusComposer?: boolean },
  ) => void;
  onOpenProviderSetup: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  toggleInteractionMode: () => void;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  handleInteractionModeChange: (mode: ProviderInteractionMode) => void;

  focusComposer: () => void;
  scheduleComposerFocus: () => void;
  setThreadError: (threadId: ThreadId | null, error: string | null) => void;
  onExpandImage: (preview: ExpandedImagePreview) => void;
  onFileOpen: (attachment: ChatFileAttachment) => void;
}

// A hook, so React Compiler caches both lists; derived in the composer they are rebuilt per keystroke.
function useComposerSkills(
  providerStatuses: ReadonlyArray<ServerProvider>,
  cwd: string | null,
  preparedConnection: PreparedConnection | null,
) {
  const inventory = useSkillsInventory(cwd ?? undefined, {
    enabled: Boolean(cwd),
    preparedConnection,
  });
  const entries = [...providerSkillsToInventoryEntries(providerStatuses), ...inventory.entries];
  return { entries, skills: toComposerFallbackSkills(entries) };
}

const NO_PROVIDER_MODELS: ServerProvider["models"] = [];

/**
 * The provider instances the composer offers, which one is selected, and the model and options
 * the draft resolves to on it. The draft store is read first so every derivation follows the only
 * hook here; in the composer body they would straddle its later hooks and lose their cache.
 */
function useComposerProviderModel(
  input: Omit<Parameters<typeof resolveComposerProviderSelection>[0], "entries"> & {
    readonly providerStatuses: ReadonlyArray<ServerProvider>;
    readonly settings: UnifiedSettings;
    readonly activeProjectId: ProjectId | null;
    readonly threadRef: ScopedThreadRef | DraftId;
    readonly threadStarted: boolean;
    readonly threadModelSelection: ModelSelection | null | undefined;
    readonly projectModelSelection: ModelSelection | null | undefined;
    readonly promptInjectionState: ReturnType<typeof getComposerPromptInjectionState>;
  },
) {
  const {
    providerStatuses,
    settings,
    activeProjectId,
    threadRef,
    threadModelSelection,
    projectModelSelection,
    promptInjectionState,
    candidateInstanceIds,
    lockedProvider,
    lockedInstanceId,
  } = input;
  const draftModelState = useComposerDraftModelState(threadRef);
  const providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry> = sortProviderInstanceEntries(
    applyProviderInstanceSettings(
      deriveProviderInstanceEntries(providerStatuses),
      settings,
      activeProjectId,
    ),
  );
  const selection = resolveComposerProviderSelection({
    entries: providerInstanceEntries,
    candidateInstanceIds: [
      draftModelSelectionApplies(draftModelState, input.threadStarted)
        ? draftModelState.activeProvider
        : null,
      ...candidateInstanceIds,
    ],
    lockedProvider,
    lockedInstanceId,
  });
  const selectedInstanceId =
    selection.selectedProviderEntry?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId;
  const selectedProvider: ProviderDriverKind =
    selection.selectedProviderEntry?.driverKind ?? selection.requestedDriverKind;
  const modelState = deriveEffectiveComposerModelState({
    threadStarted: input.threadStarted,
    draft: draftModelState,
    providers: providerStatuses,
    selectedProvider,
    selectedInstanceId,
    requestedInstanceId: selection.requestedInstanceId,
    threadModelSelection,
    projectModelSelection,
    settings,
  });
  const selectedProviderModels = selection.selectedProviderEntry?.models ?? NO_PROVIDER_MODELS;
  const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<AppModelOption>>(
    providerInstanceEntries.map((entry) => [
      entry.instanceId,
      getAppModelOptionsForInstance(
        settings,
        entry,
        entry.instanceId === selectedInstanceId ? modelState.selectedModel : null,
        // The composer only resolves to a hidden model when a started thread keeps its own.
        { keepHiddenSelection: true },
      ),
    ]),
  );
  const composerProviderState = getComposerProviderState({
    provider: selectedProvider,
    model: modelState.selectedModel,
    models: selectedProviderModels,
    promptInjectionState,
    modelOptions: modelState.modelOptions?.[selectedInstanceId],
    planModeEnabled: settings.planModeEnabled,
  });
  return {
    providerInstanceEntries,
    ...selection,
    selectedInstanceId,
    selectedProvider,
    selectedProviderModels,
    composerModelOptions: modelState.modelOptions,
    selectedModel: modelState.selectedModel,
    modelOptionsByInstance,
    composerProviderState,
  };
}

/**
 * Follows the SnapShots still animating into this draft and splits the draft's images into
 * pending SnapShots and standalone images.
 */
function useComposerImageGroups(
  composerDraftTarget: ScopedThreadRef | DraftId,
  composerImages: ReadonlyArray<ComposerImageAttachment>,
  composerPreviewAnnotations: ReadonlyArray<{ readonly id: string }>,
) {
  const pendingSnapShotAnimations = useSyncExternalStore(
    subscribeToPendingSnapShotAnimations,
    getPendingSnapShotAnimations,
    getPendingSnapShotAnimations,
  );
  const pendingSnapShotIds = pendingSnapShotAnimationIdsForTarget(
    pendingSnapShotAnimations,
    composerDraftTarget,
  );
  const previewAnnotationIds = new Set(
    composerPreviewAnnotations.map((annotation) => annotation.id),
  );
  return {
    pendingSnapShotAnimations,
    pendingSnapShotIds,
    uncommittedSnapShotIds: pendingSnapShotIds.filter(
      (id) => !composerImages.some((image) => image.id === id),
    ),
    standaloneComposerImages: composerImages.filter((image) => !previewAnnotationIds.has(image.id)),
  };
}

const LazyComposerAddProviderDialog = lazy(() =>
  import("./ComposerAddProviderDialog").then((module) => ({
    default: module.ComposerAddProviderDialog,
  })),
);

const NO_PROVIDER_SKILLS: ServerProvider["skills"] = [];
const NO_PROVIDER_SLASH_COMMANDS: ServerProvider["slashCommands"] = [];

// Component-local cursor clamp cache: avoids re-tokenizing unchanged prompts on caret moves
// and reuses already-bounded selections emitted by the Tiptap editor on edits.
function createPromptCursorClamper() {
  let cachedPrompt: string | undefined;
  let cachedCollapsedLength = 0;
  let boundedEditorPrompt: string | undefined;
  let boundedEditorCursor = -1;
  return {
    markEditorCursor(prompt: string, cursor: number) {
      boundedEditorPrompt = prompt;
      boundedEditorCursor = cursor;
    },
    clamp(prompt: string, cursor: number): number {
      if (prompt === boundedEditorPrompt && cursor === boundedEditorCursor) {
        return cursor;
      }
      if (prompt !== cachedPrompt) {
        cachedCollapsedLength = clampCollapsedComposerCursor(prompt, Number.POSITIVE_INFINITY);
        cachedPrompt = prompt;
      }
      if (!Number.isFinite(cursor)) return cachedCollapsedLength;
      return Math.max(0, Math.min(cachedCollapsedLength, Math.floor(cursor)));
    },
  };
}

const recordingFile = (wav: BlobPart) =>
  new File([wav], `recording-${Date.now()}.wav`, { type: "audio/wav" });

function createComposerCitationVoiceDraft(input: {
  readonly label: string | null;
  readonly composerDraftTarget: Parameters<typeof readComposerDraftPrompt>[0];
  readonly composerDraftTargetKey: string;
  readonly questionAttachmentTarget: string | null;
  readonly questionVoicePersistentDraft: VoiceInputPersistentDraft | undefined;
  readonly openDraftRoute: () => void;
}) {
  const {
    label,
    composerDraftTarget,
    composerDraftTargetKey,
    questionAttachmentTarget,
    questionVoicePersistentDraft,
    openDraftRoute,
  } = input;
  if (questionAttachmentTarget) {
    if (!questionVoicePersistentDraft) return undefined;
    return {
      ownerScope: questionAttachmentTarget,
      label,
      readPrompt: questionVoicePersistentDraft.readStoredText,
      commitPrompt: questionVoicePersistentDraft.commitStoredText,
      open: questionVoicePersistentDraft.open,
    };
  }
  return {
    ownerScope: composerDraftTargetKey,
    label,
    readPrompt: () => readComposerDraftPrompt(composerDraftTarget),
    commitPrompt: (nextPrompt: string) => {
      const live = resolveLiveComposerDraftTarget(composerDraftTarget);
      if (live !== null) useComposerDraftStore.getState().setPrompt(live, nextPrompt);
    },
    open: openDraftRoute,
  };
}

export const ChatComposer = memo(function ChatComposer(props: ChatComposerProps) {
  const gt = useGT();
  const m = useMessages();
  const {
    activeProjectCwd,
    composerPastedContextsRef,
    composerElementContextsRef,
    onStartDeepResearch,
    canStartResearch,
    researchScenarios,
    onPipelineTargetPolicyChange,
    devPipelines,
    composerDraftTarget,
    environmentId,
    canOperateThread,
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    supportsQuestionAttachments,
    maxFileAttachmentBytes,
    indirectUploadRoute,
    routeKind,
    routeThreadRef,
    draftId,
    multipleModelSelections,
    supportsMultipleModels,
    onMultipleModelSelectionsChange: setMultipleModelSelections,
    activeThreadId,
    activeThread,
    readPromptHistory,
    onSteerNextQueuedMessage,
    threadOwesWork,
    activeThreadRuns,
    forceExpandedOnMobile,
    projectSelectionRequired,
    phase,
    canInterrupt,
    isConnecting,
    isSendBusy,
    canResume,
    isRevertingCheckpoint = false,
    sendDisabledReason: externalSendDisabledReason,
    isPreparingWorktree,
    canSteer,
    environmentUnavailable,
    activePendingApproval: incomingPendingApproval,
    pendingApprovals,
    pendingUserInputs: incomingPendingUserInputs,
    activePendingIsResponding: incomingPendingIsResponding,
    respondingRequestIds,
    showPlanFollowUpPrompt,
    activeProposedPlan,
    runtimeMode,
    interactionMode: requestedInteractionMode,
    lockedProvider,
    providerStatuses,
    providerCatalogKnown,
    activeProjectDefaultModelSelection,
    activeThreadModelSelection,
    reportedModelSelection,
    activeProjectId,
    projectName,
    activeContextWindow,
    compactThreadUnavailable,
    compactDisabled,
    compactDisabledReason,
    resolvedTheme,
    settings,
    keybindings,
    getShortcutContext,
    terminalOpen,
    gitCwd,
    pullRequestProjectId,
    pullRequestRepository,
    threadPullRequests,
    restingControlsHost,
    restingControlsHaveLeadingContext,
    onRestingControlsVisibilityChange,
    onComposerOverlayHeightChange,
    promptRef,
    composerRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    onPageScrollKeyDown,
    onPageScrollKeyUp,
    onPageScrollRelease,
    onCompactContext,
    onSend,
    captureDetachedSend,
    onResume,
    onInterrupt,
    onImplementPlanInNewThread,
    onSelectActivePendingUserInputOption,
    onAdvanceActivePendingUserInput,
    onDismissActivePendingUserInput,
    onPreviousActivePendingUserInputQuestion,
    onChangeActivePendingUserInputCustomAnswer,
    onProviderModelSelect,
    onOpenProviderSetup,
    getModelDisabledReason,
    toggleInteractionMode,
    handleRuntimeModeChange,
    handleInteractionModeChange,
    focusComposer,
    scheduleComposerFocus,
    setThreadError,
    onExpandImage,
    onFileOpen,
    editingQueuedAttachments,
    removedEditingQueuedAttachments,
    onRemoveEditingQueuedAttachment,
    onRestoreEditingQueuedAttachment,
    canMoveEditingQueuedMessageToStash,
    onMoveEditingQueuedMessageToStash,
  } = props;
  const {
    activePendingProgress: incomingPendingProgress,
    activePendingResolvedAnswers,
    activePendingDraftAnswers,
    activePendingQuestionIndex,
  } = usePendingUserInputDraft({
    environmentId,
    activeThreadId,
    activePendingUserInput: incomingPendingUserInputs[0] ?? null,
    supportsQuestionAttachments,
  });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const {
    heldRequestIds,
    onDraftChange: onTypingGuardDraftChange,
    onFocus: onTypingGuardFocus,
    onBlur: onTypingGuardBlur,
    onSend: onTypingGuardSend,
  } = useComposerTypingGuard(composerDraftTargetKey, [
    ...pendingApprovals.map((request) => request.requestId),
    ...incomingPendingUserInputs.map((request) => request.requestId),
  ]);
  const onHeldRequestIdsChange = props.onHeldRequestIdsChange;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retained held-request publication to the parent; moving it requires coordinating typing-idle releases and server arrivals.
  useLayoutEffect(() => {
    onHeldRequestIdsChange?.(heldRequestIds);
  }, [heldRequestIds, onHeldRequestIdsChange]);
  const activePendingApproval =
    incomingPendingApproval && !heldRequestIds.has(incomingPendingApproval.requestId)
      ? incomingPendingApproval
      : null;
  const holdingUserInput = incomingPendingUserInputs[0]
    ? heldRequestIds.has(incomingPendingUserInputs[0].requestId)
    : false;
  const pendingUserInputs = holdingUserInput ? [] : incomingPendingUserInputs;
  const activePendingProgress = holdingUserInput ? null : incomingPendingProgress;
  const activePendingIsResponding = !holdingUserInput && incomingPendingIsResponding;
  const isLiteralPendingAnswer = activePendingProgress?.activeQuestion?.initialAnswer !== undefined;
  const { activeTasksProgress, activeTaskSteps } = props;
  const isEditingQueuedMessage = editingQueuedAttachments !== null;
  const applyThreadModelPick = useApplyThreadModelPick();
  const composerDraft = useComposerThreadDraft(composerDraftTarget);
  const composerDraftTargetKeyRef = useRef("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps async draft completion guards aligned with the committed composer target.
  useLayoutEffect(() => {
    composerDraftTargetKeyRef.current = composerDraftTargetKey;
  });
  const questionAttachmentTarget =
    pendingUserInputs[0] && activePendingProgress?.activeQuestion
      ? questionAttachmentDraftId(
          environmentId,
          activeThreadId!,
          pendingUserInputs[0].requestId,
          activePendingProgress.activeQuestion.id,
        )
      : null;
  const attachmentDraftTarget = questionAttachmentTarget ?? composerDraftTarget;
  const attachmentDraft = useComposerThreadDraft(attachmentDraftTarget);
  const questionTakesSnapShots =
    supportsQuestionAttachments &&
    activePendingProgress?.activeQuestion?.allowCustomAnswer !== false &&
    !activePendingIsResponding;
  const questionRequest = pendingUserInputs[0];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the open question request so off-screen voice commits ignore requests resolved afterward
  useLayoutEffect(() => {
    if (!activeThreadId || !questionRequest) return;
    trackPendingUserInputRequest(environmentId, activeThreadId, questionRequest.requestId);
  }, [activeThreadId, environmentId, questionRequest]);
  // Publish eligibility before async captures can observe a question the UI has already closed.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the open question's attachment draft in the module tracker before async captures read it
  useLayoutEffect(() => {
    if (!questionAttachmentTarget || !questionRequest || !questionTakesSnapShots) return;
    return trackOpenQuestionAttachmentDraft(routeThreadRef, {
      draftId: questionAttachmentTarget,
      requestKeys: questionRequest.questions.map((question) =>
        questionAttachmentDraftId(
          environmentId,
          activeThreadId!,
          questionRequest.requestId,
          question.id,
        ),
      ),
    });
  }, [
    activeThreadId,
    environmentId,
    questionAttachmentTarget,
    questionRequest,
    questionTakesSnapShots,
    routeThreadRef,
  ]);
  const queuedEditOwnsComposer =
    questionAttachmentTarget === null && pendingUserInputs.length === 0;
  const activeEditingQueuedAttachments = queuedEditOwnsComposer ? editingQueuedAttachments : null;
  const queuedTiles = activeEditingQueuedAttachments?.filter(
    ({ attachment, contextIds }) =>
      !contextIds?.length ||
      !isQueuedFileAttachment(attachment) ||
      voiceMessageDuration(attachment) === null,
  );
  const activeRemovedEditingQueuedAttachments = queuedEditOwnsComposer
    ? removedEditingQueuedAttachments
    : undefined;
  const attachmentTargetKey = composerTargetKey(attachmentDraftTarget);
  // An import that finishes after a draft change must compare against the draft open *now*, not
  // the one captured in the closure that started it.
  const attachmentTargetKeyRef = useRef(attachmentTargetKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps async attachment upload guards aligned with the committed attachment target.
  useLayoutEffect(() => {
    attachmentTargetKeyRef.current = attachmentTargetKey;
  });
  const composerMountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks unmount so an awaited folder conversion cannot write into ChatView's reused promptRef
  useLayoutEffect(() => {
    composerMountedRef.current = true;
    return () => {
      composerMountedRef.current = false;
    };
  }, []);
  const questionPreparations = useQuestionAttachmentPreparation((state) => state.counts);
  const prompt = composerDraft.prompt;
  const researchTrigger = parseResearchTrigger(prompt);
  const isResearchMode = researchTrigger !== null;
  const activeResearchScenario = researchTrigger?.scenarioName ?? null;
  const selectResearchScenario = (scenarioName: string | null) => {
    if (scenarioName === null) {
      composerRef.current?.replacePrompt(stripResearchTrigger(prompt));
      return;
    }
    onStartDeepResearch(scenarioName);
  };
  const selectResearchScenarioStable = useStableCallback(selectResearchScenario);
  const activeDevPipeline = activeDevScenarioName(prompt);
  const selectDevPipeline = (scenarioName: string | null) => {
    composerRef.current?.replacePrompt(applyDevTrigger(stripResearchTrigger(prompt), scenarioName));
  };
  const selectDevPipelineStable = useStableCallback(selectDevPipeline);
  const composerPastedContexts = composerDraft.pastedContexts;
  const addComposerDraftPastedContexts = useComposerDraftStore((store) => store.addPastedContexts);
  const removeComposerDraftPastedContext = useComposerDraftStore(
    (store) => store.removePastedContext,
  );
  const pendingPastedContextReadsRef = useRef<Map<string, number>>(new Map());
  const composerImages = attachmentDraft.images;
  const composerFiles = attachmentDraft.files;
  const inlineFileIdSet = (() => {
    if (questionAttachmentTarget) return new Set<string>();
    const contextIds = new Set(collectInlineContextIds(prompt));
    return new Set(
      composerFiles
        .filter((file) => contextIds.has(toKindScopedComposerContextId("file", file.id)))
        .map((file) => file.id),
    );
  })();
  const composerVideos = composerFiles.filter((file) =>
    isPreviewableComposerVideo(file, environmentId),
  );
  const composerOtherFiles = composerOtherFilesForPresentation(
    composerFiles,
    environmentId,
    inlineFileIdSet,
  );
  const composerTerminalContexts = composerDraft.terminalContexts;
  const composerPreviewAnnotations = composerDraft.previewAnnotations;
  const composerReviewComments = composerDraft.reviewComments;
  const composerThreadContexts = attachmentDraft.threadContexts;
  const composerEnvironmentContexts = attachmentDraft.environmentContexts;
  const {
    pendingSnapShotAnimations,
    pendingSnapShotIds,
    uncommittedSnapShotIds,
    standaloneComposerImages,
  } = useComposerImageGroups(composerDraftTarget, composerImages, composerPreviewAnnotations);
  const allPreparingComposerImages = usePreparingComposerImages(attachmentTargetKey);
  const preparingComposerImages = allPreparingComposerImages.filter((image) => !image.hidden);
  // A message send waits for these itself; an answer waits in the composer below.
  const messageHasPreparingImages =
    questionAttachmentTarget === null && allPreparingComposerImages.length > 0;
  const composerSendHeld = useComposerSendHeld(composerDraftTargetKey);
  const cancelHeldSend = () => cancelHeldComposerSend(composerDraftTargetKey);
  const changeMultipleModelSelections = (next: ReadonlyArray<ModelSelection> | null) => {
    cancelHeldSend();
    setMultipleModelSelections(next);
  };
  const nonPersistedComposerImageIds = attachmentDraft.nonPersistedImageIds;
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);
  const openPrLink = useOpenPrLink(routeThreadRef);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const previewFile = composerFiles.find((file) => file.id === previewFileId);
  const composerContextActions = {
    environmentId,
    cwd: gitCwd ?? undefined,
    projectId: activeProjectId ?? undefined,
    expandImage: (imageId: string) => {
      const preview =
        buildExpandedImagePreview(
          composerImages,
          imageId,
          copyComposerSnapshotStable,
          saveComposerImageEditStable,
        ) ??
        buildExpandedImagePreview(
          (activeEditingQueuedAttachments ?? []).flatMap(({ attachment, url }) =>
            isQueuedImageAttachment(attachment) && url ? [{ ...attachment, previewUrl: url }] : [],
          ),
          imageId,
        );
      if (preview) onExpandImage(preview);
    },
    openFile: (fileId: string) => {
      if (composerFiles.some((file) => file.id === fileId)) {
        setPreviewFileId(fileId);
        return;
      }
      const queuedFile = activeEditingQueuedAttachments?.find(
        ({ attachment }) => isQueuedFileAttachment(attachment) && attachment.id === fileId,
      )?.attachment;
      if (queuedFile && isQueuedFileAttachment(queuedFile)) onFileOpen(queuedFile);
    },
    // Without it a failed file's name keeps opening its preview, as it did before the retry.
    ...(canOperateThread
      ? {
          retryFileUpload: (fileId: string) => {
            const file = composerFiles.find((candidate) => candidate.id === fileId);
            if (!file) return;
            retryAttachmentUpload({
              environmentId,
              image: file,
              draftTarget: attachmentDraftTarget,
            });
          },
        }
      : {}),
    openMention: (path: string) => useRightPanelStore.getState().openFile(routeThreadRef, path),
    expandVideo: (fileId: string) => {
      const file = composerFiles.find((candidate) => candidate.id === fileId);
      if (file) {
        if (!isVideoAttachment(file)) return;
        const localPreview = buildExpandedImagePreview([file], file.id);
        if (localPreview) {
          onExpandImage(localPreview);
          return;
        }
        if (file.uploadedAttachmentId === undefined || file.uploadEnvironmentId !== environmentId) {
          return;
        }
        const persistedPreview = buildAttachmentVideoPreview(environmentId, {
          type: "file",
          id: file.uploadedAttachmentId,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
        });
        if (persistedPreview) onExpandImage(persistedPreview);
        return;
      }
      const queuedFile = activeEditingQueuedAttachments?.find(
        ({ attachment }) => isQueuedFileAttachment(attachment) && attachment.id === fileId,
      )?.attachment;
      if (!queuedFile || !isQueuedFileAttachment(queuedFile) || !isVideoAttachment(queuedFile)) {
        return;
      }
      const persistedPreview = buildAttachmentVideoPreview(environmentId, queuedFile);
      if (persistedPreview) onExpandImage(persistedPreview);
    },
    openPullRequest: (event: React.MouseEvent<HTMLElement>, url: string) => {
      openPrLink(event, url);
    },
  };
  const composerContextRecords = composerContextRecordsFromDraft({
    terminalContexts: composerTerminalContexts,
    reviewComments: composerReviewComments,
    previewAnnotations: composerPreviewAnnotations,
    threadContexts: composerThreadContexts,
    environmentContexts: composerEnvironmentContexts,
    images: composerImages,
    files: composerFiles,
    existingAttachments: activeEditingQueuedAttachments ?? undefined,
    environmentId,
    uploadsByImageId,
  });
  const needsReattachFileCount = composerFiles.filter(composerFileNeedsReattach).length;
  const fileStagingLimit = fileAttachmentStagingLimit({
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    maxFileAttachmentBytes,
  });
  const fileCapabilityBlockReason = fileAttachmentCapabilityBlockReason(
    {
      files: composerFiles,
      environmentId,
      attachmentUploadsCapabilityKnown,
      supportsAttachmentUploads,
      maxFileAttachmentBytes,
      indirectRoute: indirectUploadRoute,
    },
    m,
  );
  const [keys, setPendingKeys] = usePendingKeys(composerDraftTargetKey, attachmentTargetKey);
  const [addingSecret, setAddingSecret] = useState<{
    readonly targetKey: string;
    readonly takenNames: readonly string[];
    readonly insertAt: { readonly prompt: string; readonly at: number };
  } | null>(null);
  // The dialog belongs to the draft it opened for; switching threads or to a question's draft closes it.
  if (addingSecret !== null && addingSecret.targetKey !== attachmentTargetKey) {
    setAddingSecret(null);
  }
  /** `at` is where the key goes: the caret, or where `/secret` was typed. */
  const startAddingSecret = (at: number) =>
    setAddingSecret({
      targetKey: attachmentTargetKey,
      takenNames: [
        ...pastedSecretReferenceFiles(promptRef.current).map((ref) => ref.name),
        ...keys.map((key) => key.name),
      ],
      insertAt: { prompt: promptRef.current, at },
    });
  const savedNames = keys.length
    ? pastedSecretReferenceFiles(activePendingProgress?.customAnswer ?? prompt).map(
        (ref) => ref.name,
      )
    : [];
  const names = new Set(savedNames);
  const duplicateNames = keys.some((key) => {
    if (names.has(key.name)) return true;
    names.add(key.name);
    return false;
  });
  const supportsPastedSecretFiles = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.pastedSecretFiles === true,
  );
  const permitted = useAtomValue(serverEnvironment.storePastedSecret.permissionAtom(environmentId));
  const canStorePastedSecrets = canOperateThread && permitted && supportsPastedSecretFiles;
  const requiresSelections =
    activePendingProgress?.activeQuestion?.multiSelect === true &&
    activePendingProgress.activeQuestion.required === true &&
    activePendingProgress.activeQuestion.minSelections !== undefined;
  const storeKey = useAtomCommand(serverEnvironment.storePastedSecret, {
    label: "store pasted secret",
    // Failure causes can contain the key.
    reportFailure: false,
    reportDefect: false,
  });
  const [savingKeys, setSavingKeys] = useState(false);
  const savingRef = useRef(false);
  const attachmentBlockReason =
    (keys.length
      ? duplicateNames
        ? gt`Resolve duplicate key names before sending.`
        : gt`Secure or remove pending keys before sending.`
      : null) ??
    (questionAttachmentTarget &&
    !supportsQuestionAttachments &&
    (composerImages.length > 0 || composerFiles.length > 0)
      ? gt`Update this server to send files with question answers`
      : null) ??
    fileCapabilityBlockReason ??
    (supportsAttachmentUploads
      ? needsReattachFileCount > 0
        ? needsReattachFileCount === 1
          ? gt`Attach the interrupted file again or remove it`
          : gt`Attach the interrupted files again or remove them`
        : // A plain send waits for its uploads. Answers and approval redirects need them first.
          questionAttachmentTarget ||
            pendingApprovals.some((approval) => !heldRequestIds.has(approval.requestId))
          ? attachmentUploadBlockReason(
              {
                imageIds: [...composerImages, ...composerFiles].map((attachment) => attachment.id),
                uploadsByImageId,
                environmentId,
              },
              m,
            )
          : null
      : null);
  const setComposerDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const addComposerDraftImages = useComposerDraftStore((store) => store.addImages);
  const replaceComposerDraftImageFile = useComposerDraftStore((store) => store.replaceImageFile);
  const removeComposerDraftImage = useComposerDraftStore((store) => store.removeImage);
  const addComposerDraftFiles = useComposerDraftStore((store) => store.addFiles);
  const removeComposerDraftFile = useComposerDraftStore((store) => store.removeFile);
  const insertComposerDraftTerminalContext = useComposerDraftStore(
    (store) => store.insertTerminalContext,
  );
  const setComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.setTerminalContexts,
  );
  const removeComposerDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.removePreviewAnnotation,
  );
  const removeComposerDraftReviewComment = useComposerDraftStore(
    (store) => store.removeReviewComment,
  );
  const clearComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.clearPersistedAttachments,
  );
  const syncComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.syncPersistedAttachments,
  );
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
  const setComposerDraftReplyTo = useComposerDraftStore((store) => store.setReplyTo);
  const restoreComposerDraftFileBytes = useComposerDraftStore((store) => store.restoreFileBytes);
  const navigate = useNavigate();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restores saved voice recordings and starts or releases attachment uploads as server capabilities and draft files change.
  useEffect(() => {
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    // In-app recordings keep their bytes in IndexedDB, so a reload restores them instead of asking to reattach.
    for (const file of composerFiles.filter(composerFileNeedsReattach)) {
      void readVoiceRecording(file).then((recovered) => {
        if (!cancelled && recovered) {
          restoreComposerDraftFileBytes(attachmentDraftTarget, file.id, recovered);
        }
      });
    }
    if (!attachmentUploadsCapabilityKnown) {
      return cancel;
    }
    if (!supportsAttachmentUploads) {
      // The capability can flap on reconnect or version skew. Deleting a
      // persisted hydrated upload here would make the next send fail
      // verification while the file still sits in the draft.
      for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss([
        ...composerImages,
        ...composerFiles,
      ])) {
        releaseAttachmentUpload(attachment.id);
      }
      return cancel;
    }
    if (!canOperateThread) return cancel;
    const fitsLimit = (file: ComposerFileAttachment) =>
      fileFitsUploadLimit(file, maxFileAttachmentBytes, environmentId);
    const invalidFiles = composerFiles.filter((file) => !fitsLimit(file));
    for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss(invalidFiles)) {
      releaseAttachmentUpload(attachment.id);
    }
    const uploadableFiles = composerFiles.filter(fitsLimit);
    const uploadableAttachments = [...composerImages, ...uploadableFiles];
    for (const attachment of uploadableAttachments) {
      if (attachment.type === "file" && composerFileNeedsReattach(attachment)) {
        continue;
      }
      startAttachmentUpload({
        environmentId,
        image: attachment,
        draftTarget: attachmentDraftTarget,
      });
    }
    return cancel;
  }, [
    attachmentUploadsCapabilityKnown,
    attachmentDraftTarget,
    canOperateThread,
    composerFiles,
    composerImages,
    environmentId,
    maxFileAttachmentBytes,
    restoreComposerDraftFileBytes,
    supportsAttachmentUploads,
  ]);

  const {
    providerInstanceEntries,
    selectedProviderEntry,
    lockedContinuationGroupKey,
    unavailableProviderInstanceId,
    selectedInstanceId,
    selectedProvider,
    selectedProviderModels,
    composerModelOptions,
    selectedModel,
    modelOptionsByInstance,
    composerProviderState,
  } = useComposerProviderModel({
    providerStatuses,
    settings,
    activeProjectId,
    threadRef: composerDraftTarget,
    threadModelSelection: activeThreadModelSelection,
    projectModelSelection: activeProjectDefaultModelSelection,
    promptInjectionState: getComposerPromptInjectionState(prompt),
    threadStarted: threadHasStarted(activeThread),
    candidateInstanceIds: [
      activeThread?.runtime?.providerInstanceId,
      activeThreadModelSelection?.instanceId,
      activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider,
    lockedInstanceId:
      activeThread?.runtime?.providerInstanceId ?? activeThreadModelSelection?.instanceId,
  });
  const noProviderAvailable =
    selectedProviderEntry === undefined && multipleModelSelections === null;
  const providerCatalogPending = noProviderAvailable && !providerCatalogKnown;
  const showProviderUnavailable = noProviderAvailable && !providerCatalogPending;
  const providerSetupInstanceId = noProviderAvailable
    ? (unavailableProviderInstanceId ??
      (lockedProvider === null
        ? providerInstanceEntries.find((entry) => hasProviderSetup(entry.snapshot))?.instanceId
        : undefined))
    : undefined;
  const resolvedCompactDisabledReason =
    compactDisabledReason ?? (noProviderAvailable ? "Compacting is unavailable right now" : null);
  // Called before the derivation below: a hook between it and its uses stops React Compiler
  // from caching the mode options, and the footer then re-renders on every keystroke.
  const managedPolicy = useManagedPolicy(environmentId);
  const runtimeModeLimitsFor = runtimeModeLimitsTarget(
    environmentId,
    draftRuntimeModeLimitsInstance(selectedProviderEntry?.instanceId, multipleModelSelections),
    gitCwd,
  );
  const runtimeModeLimits = useProviderRuntimeModeLimits(runtimeModeLimitsFor);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  // One object per open, so a late close from an earlier wizard cannot clear a newer one.
  const [addProviderRequest, setAddProviderRequest] = useState<{
    environmentId: EnvironmentId;
  } | null>(null);
  const openAddProvider = useStableCallback(() => setAddProviderRequest({ environmentId }));
  // Same gate as Settings: a policy that allows no provider leaves nothing to add.
  const canAddProvider =
    canManageProviders && managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
  const { modes: compatibleRuntimeModes, mode: compatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      runtimeMode,
      draftSupportedRuntimeModes(
        selectedProviderEntry?.snapshot.supportedRuntimeModes,
        multipleModelSelections,
        providerStatuses,
      ),
    );
  // Modes above an administrator's ceiling stay listed, disabled with the reason.
  const compatibleRuntimeModeOptions = resolveRuntimeModeOptions(
    compatibleRuntimeModes,
    managedPolicy,
    m,
    runtimeModeLimits,
  );
  // A thread or draft already above the ceiling would be refused; offer the broadest mode left.
  const runtimeModeCeilingDenial = runtimeModeDenial(managedPolicy, compatibleRuntimeMode, m);
  const runtimeModeCeilingFallback =
    runtimeModeCeilingDenial === undefined
      ? undefined
      : clampManagedRuntimeMode(managedPolicy, compatibleRuntimeMode, compatibleRuntimeModes);

  const providerSendBlockReason = getAntigravitySendBlockReason(
    selectedProviderEntry?.snapshot,
    selectedModel,
    m,
  );
  const sendDisabledReason =
    externalSendDisabledReason ??
    (multipleModelSelections?.length === 0 ? gt`Select at least one model.` : null) ??
    (activePendingProgress
      ? attachmentBlockReason
      : (attachmentBlockReason ??
        runtimeModeCeilingDenial ??
        (multipleModelSelections === null ? providerSendBlockReason : null)));
  const isSendDisabled = sendDisabledReason !== null;
  const composerUnavailableStatus =
    environmentUnavailable !== null
      ? "Environment disconnected"
      : projectSelectionRequired
        ? "Choose a project"
        : providerCatalogPending
          ? "Loading providers"
          : noProviderAvailable
            ? "Enable a provider in Settings"
            : null;
  const selectedProviderStatus = selectedProviderEntry?.snapshot ?? null;
  const compactCommandAvailable = providerSupportsManualCompaction(selectedProviderEntry);
  const selectedProviderSkills = selectedProviderStatus
    ? resolveProviderSkillsForCwd(selectedProviderStatus, gitCwd)
    : NO_PROVIDER_SKILLS;
  const selectedProviderSlashCommands = selectedProviderStatus
    ? resolveProviderSlashCommandsForCwd(selectedProviderStatus, gitCwd)
    : NO_PROVIDER_SLASH_COMMANDS;
  const { refresh: refreshWorkspaceSnapshotOnTyping, scanning: workspaceSkillsScanning } =
    useProviderWorkspaceSnapshotRefresh({
      environmentId,
      gitCwd,
      instanceId: selectedProviderEntry?.instanceId,
    });

  const selectedPromptEffort = composerProviderState.promptEffort;
  const { enabled: planModeUiEnabled, interactionMode } = resolveComposerInteractionMode({
    planModeEnabled: settings.planModeEnabled,
    provider: selectedProviderStatus,
    interactionMode: requestedInteractionMode,
  });
  const selectedModelSelection: ModelSelection = createModelSelection(
    selectedInstanceId,
    selectedModel,
    composerProviderState.modelOptionsForDispatch,
  );
  const selectedModelForPicker = selectedModel;

  const selectedModelForPickerWithCustomFallback = (() => {
    const currentOptions = modelOptionsByInstance.get(selectedInstanceId) ?? [];
    return currentOptions.some((option) => option.slug === selectedModelForPicker)
      ? selectedModelForPicker
      : (normalizeModelSlug(selectedModelForPicker, selectedProvider) ?? selectedModelForPicker);
  })();

  const activeThreadModelDisplayName = resolveContextWindowModelDisplayName(
    activeThreadModelSelection,
    modelOptionsByInstance,
  );
  const reserveContextWindowMeter = shouldReserveContextWindowMeter({
    meterEnabled: settings.contextWindowMeterEnabled,
    detailLoading: props.threadSyncPhase === "loading",
    threadStarted: threadShellHasStarted(props.activeThreadShell),
    providerReportsContextWindow: selectedProviderStatus
      ? selectedProviderStatus.reportsContextWindow === true
      : null,
  });

  const [promptCursorClamper] = useState(createPromptCursorClamper);
  const [composerCursor, setComposerCursor] = useState(() => {
    const value = isLiteralPendingAnswer ? (activePendingProgress?.customAnswer ?? prompt) : prompt;
    return collapseExpandedComposerCursor(value, value.length, isLiteralPendingAnswer);
  });
  const {
    trigger: composerTrigger,
    setTrigger: setComposerTrigger,
    followCaret: followComposerCaret,
    resolveTrigger: resolveComposerTrigger,
    dismissTrigger: dismissComposerTrigger,
    resetTrigger: resetComposerTrigger,
  } = useComposerTriggerState(() =>
    isLiteralPendingAnswer ? null : detectComposerTrigger(prompt, prompt.length),
  );
  const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);
  const composerSuggestionId = useId();
  const composerSuggestionListId = `${composerSuggestionId}-${encodeURIComponent(draftId ?? activeThreadId ?? "new")}-suggestions`;
  const promptHistoryPositionRef = useRef<{
    targetKey: string;
    position: ComposerPromptHistoryPosition;
  } | null>(null);
  const pendingPromptHistoryRef = useRef<{ targetKey: string } | null>(null);
  const [composerHighlightedSearchKey, setComposerHighlightedSearchKey] = useState<string | null>(
    null,
  );
  const [isDragOverComposer, setIsDragOverComposer] = useState(false);
  const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
  const [isComposerPrimaryActionsCompact, setIsComposerPrimaryActionsCompact] = useState(false);
  const [isComposerModelPickerOpen, setIsComposerModelPickerOpen] = useState(false);
  const isMobileViewport = useMediaQuery("max-sm");
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const hasSoftwareKeyboard = useHasSoftwareKeyboard();
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [composerSubmissionError, setComposerSubmissionError] = useState<string | null>(null);
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [hasWrappedPrompt, observeWrappedPrompt] = useComposerMultilinePrompt();
  const hasMultilinePrompt = prompt.includes("\n") || hasWrappedPrompt;
  const [isTasksDrawerOpen, setIsTasksDrawerOpen] = useState(false);
  const isComposerCollapsedMobile =
    isMobileViewport &&
    keys.length === 0 &&
    !forceExpandedOnMobile &&
    !isComposerFocused &&
    !hasMultilinePrompt &&
    pendingUserInputs.length === 0;

  const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
  const footerStopRef = useRef<ComposerStopHandle>(null);
  const collapsedStopRef = useRef<ComposerStopHandle>(null);
  const pasteAsTextShortcutUntilRef = useRef(0);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const composerSurfaceRef = useRef<HTMLDivElement>(null);
  const providerInputRejectedRef = useRef(false);
  const composerSelectLockRef = useRef(false);
  const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);
  const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
  const composerBlurFrameRef = useRef<number | null>(null);
  const mobileComposerExpandFrameRef = useRef<number | null>(null);
  const mobileComposerExpandReleaseFrameRef = useRef<number | null>(null);
  const mobileComposerExpandInFlightRef = useRef(false);
  const pendingThreadImportsRef = useRef<Map<string, number>>(new Map());
  const isRevertingCheckpointRef = useRef(isRevertingCheckpoint);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps asynchronous import handlers aware of checkpoint reverts before applying results.
  useLayoutEffect(() => {
    isRevertingCheckpointRef.current = isRevertingCheckpoint;
  });

  const backgroundThread = use(BackgroundThreadContext);
  const hiddenThread = use(HiddenThreadContext);
  // The window that shows this composer: a thread pop-out's keys and focus are its own.
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to keydown, window blur and the desktop paste-as-text event to arm plain-text paste
  useEffect(() => {
    // A background composer listens on its own form, so it never hears the main composer's keys.
    const target: EventTarget | null = backgroundThread ? composerFormRef.current : view;
    if (target === null) return;
    const armPasteAsTextShortcut = () => {
      // Electron can deliver its native menu action just before the paste
      // event, while browsers normally deliver keydown first. A short deadline
      // bridges both event paths without leaving later pastes in bypass mode.
      pasteAsTextShortcutUntilRef.current = Date.now() + 1_000;
    };
    const onKeyDown = (event: Event) => {
      // A thread pop-out's keys are `KeyboardEvent`s of its own window.
      const formWindow = composerFormRef.current?.ownerDocument.defaultView ?? window;
      if (
        event instanceof formWindow.KeyboardEvent &&
        event.target instanceof Node &&
        composerFormRef.current?.contains(event.target) &&
        isPasteAsTextShortcut(event, isMacPlatform(navigator.platform))
      ) {
        armPasteAsTextShortcut();
      }
    };
    const onBlur = () => {
      pasteAsTextShortcutUntilRef.current = 0;
    };
    const onDesktopPasteAsText = () => {
      const activeElement = view.document.activeElement;
      const blocksPasteToFocus =
        activeElement instanceof Element &&
        activeElement.closest(
          'input, textarea, select, button, a[href], summary, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="button"], [role="menuitem"], [role="option"]',
        ) !== null;
      // A background composer takes no paste-to-focus, so it arms only for its own focus.
      if (
        (activeElement instanceof Node && composerFormRef.current?.contains(activeElement)) ||
        (!blocksPasteToFocus && !backgroundThread && !isPreviewFocused(view.document))
      ) {
        armPasteAsTextShortcut();
      }
    };
    target.addEventListener(DESKTOP_PASTE_AS_TEXT_EVENT, onDesktopPasteAsText);
    target.addEventListener("keydown", onKeyDown, true);
    // An arm lasts a second, so a background composer can skip the window blur reset.
    if (!backgroundThread) view.addEventListener("blur", onBlur);
    return () => {
      target.removeEventListener(DESKTOP_PASTE_AS_TEXT_EVENT, onDesktopPasteAsText);
      target.removeEventListener("keydown", onKeyDown, true);
      view.removeEventListener("blur", onBlur);
    };
  }, [backgroundThread, view]);

  const composerSendState = deriveComposerSendState({
    prompt,
    pastedContextCount: composerPastedContexts.length,
    imageCount: composerImages.length + composerFiles.length,
    existingAttachmentCount: editingQueuedAttachments?.length ?? 0,
    terminalContexts: composerTerminalContexts,
    elementContextCount:
      composerPreviewAnnotations.length +
      composerReviewComments.length +
      composerThreadContexts.length +
      composerEnvironmentContexts.length,
  });
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const slashCommandAtPromptStart =
    composerTrigger?.kind === "slash-command" &&
    isTriggerAtPromptStart(
      activePendingProgress ? activePendingProgress.customAnswer : prompt,
      composerTrigger,
    );
  const pathTriggerQuery = composerTrigger?.kind === "path" ? composerTrigger.query : "";
  const pullRequestTriggerQuery =
    composerTrigger?.kind === "pull-request" ? composerTrigger.query : "";
  const pullRequestTextQuery =
    composerTriggerKind === "pull-request" &&
    pullRequestTriggerQuery.length > 0 &&
    !/^\d+$/u.test(pullRequestTriggerQuery)
      ? pullRequestTriggerQuery
      : null;
  const debouncedPullRequestTextQuery = useDebouncedValue(pullRequestTextQuery, 180);
  const settledPullRequestTextQuery =
    pullRequestTextQuery === debouncedPullRequestTextQuery ? pullRequestTextQuery : null;
  const isPathTrigger = composerTriggerKind === "path";
  const environmentThreadShells = useVisibleThreadShells(isPathTrigger);
  const linkedEnvironments = useLinkedEnvironments(environmentId);
  const mentionableProjects = useProjects();
  // Mounts older settled threads matching the mention, here and on linked machines, which shells
  // may leave out.
  useThreadSearch(
    isPathTrigger ? [environmentId, ...linkedEnvironments.keys()] : [],
    pathTriggerQuery,
    { titlesOnly: true },
  );
  const environmentIdentities = useEnvironmentIdentities();
  const environmentMachines = useEnvironmentMachines();
  const offersMachines = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  const mentionableEnvironments = environmentIdentities.map((identity) => ({
    ...identity,
    machine: environmentMachines.get(identity.environmentId) ?? ("server" as const),
  }));
  // Recency is relative to when the composer opened; a stale clock only shifts ranking slightly.
  const [threadSearchNow] = useState(() => Date.now());
  const workspaceEntries = useComposerPathSearch({
    environmentId,
    cwd: isPathTrigger ? gitCwd : null,
    query: isPathTrigger ? pathTriggerQuery : null,
  });
  const compactSlashCommandAvailable =
    composerTrigger?.kind === "slash-command" &&
    !compactThreadUnavailable &&
    prompt.slice(composerTrigger.rangeEnd).trim() === "" &&
    composerImages.length + composerFiles.length === 0 &&
    composerDraft.persistedAttachments.length === 0 &&
    composerTerminalContexts.length === 0 &&
    composerPreviewAnnotations.length === 0 &&
    composerReviewComments.length === 0;

  const preparedConnectionOption = usePreparedConnection(environmentId);
  const preparedConnection =
    preparedConnectionOption._tag === "Some" ? preparedConnectionOption.value : null;
  const { entries: environmentSkillEntries, skills: composerSkills } = useComposerSkills(
    providerStatuses,
    activeProjectCwd,
    preparedConnection,
  );
  const [isSessionSkillsOpen, setIsSessionSkillsOpen] = useState(false);
  const delegateCandidates = deriveResearchProviderCandidatesFromProviders(providerStatuses);
  const pullRequestListTargets =
    composerTriggerKind !== "pull-request" ||
    pullRequestProjectId === null ||
    (pullRequestTextQuery !== null && settledPullRequestTextQuery === null)
      ? EMPTY_PULL_REQUEST_LIST_TARGETS
      : [
          {
            environmentId,
            input: {
              state: "all" as const,
              projectId: pullRequestProjectId,
              limit: COMPOSER_PULL_REQUEST_LIST_LIMIT,
              ...(settledPullRequestTextQuery === null
                ? {}
                : { query: settledPullRequestTextQuery }),
            },
          },
        ];
  const pullRequestLookup = usePullRequestList(pullRequestListTargets);
  const pullRequestTriggerNumber = (() => {
    if (composerTrigger?.kind !== "pull-request" || composerTrigger.query.length === 0) {
      return null;
    }
    const number = Number(composerTrigger.query);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  })();
  const debouncedPullRequestNumber = useDebouncedValue(pullRequestTriggerNumber, 180);
  const settledPullRequestNumber =
    pullRequestTriggerNumber === debouncedPullRequestNumber ? pullRequestTriggerNumber : null;
  const recentHasExactPullRequest =
    settledPullRequestNumber !== null &&
    pullRequestLookup.data?.entries.some(
      (entry) =>
        entry.projectId === pullRequestProjectId &&
        entry.repository.trim().toLowerCase() === pullRequestRepository?.trim().toLowerCase() &&
        entry.number === settledPullRequestNumber,
    ) === true;
  const exactPullRequestLookup = useEnvironmentQuery(
    settledPullRequestNumber === null ||
      pullRequestProjectId === null ||
      pullRequestRepository === null ||
      recentHasExactPullRequest
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: {
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            number: settledPullRequestNumber,
          },
        }),
  );

  const linkedPullRequests =
    pullRequestProjectId === null
      ? []
      : composerPullRequestsFromLinks(threadPullRequests ?? [], pullRequestProjectId);

  const composerMenuItems = ((): ComposerCommandItem[] => {
    if (!composerTrigger) return [];
    if (composerTrigger.kind === "path") {
      return [
        ...matchComposerModelItems({
          instanceEntries: providerInstanceEntries,
          modelOptionsByInstance,
          query: composerTrigger.query,
        }),
        ...matchComposerThreadItems({
          shells: environmentThreadShells,
          environmentId,
          linkedEnvironments,
          excludeThreadId: activeThreadId,
          query: composerTrigger.query,
          now: threadSearchNow,
          threadOpens,
        }),
        // An answer to an agent's question carries thread links, not machines.
        ...(questionAttachmentTarget === null && offersMachines
          ? matchComposerEnvironmentItems({
              environments: mentionableEnvironments,
              linkedEnvironments,
              environmentId,
              query: composerTrigger.query,
            })
          : []),
        ...matchComposerProjectItems({
          projects: mentionableProjects,
          environmentId,
          query: composerTrigger.query,
        }).map((item) => ({
          ...item,
          pathKind: "directory" as const,
          searchTarget: { environmentId, cwd: gitCwd, query: composerTrigger.query.trim() },
        })),
        ...workspaceEntries.entries.map((entry) => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path" as const,
          path: entry.path,
          pathKind: entry.kind,
          searchTarget: workspaceEntries.searchedTarget,
          label: basenameOfPath(entry.path).normalize("NFC"),
          description: entry.path
            .slice(0, Math.max(0, entry.path.lastIndexOf("/")))
            .normalize("NFC"),
        })),
      ];
    }
    if (composerTrigger.kind === "slash-command") {
      const builtInSlashCommandItems = [
        {
          id: "slash:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: m(MODEL_COMMAND_DESCRIPTION),
        },
        ...(canStorePastedSecrets && !requiresSelections
          ? ([
              {
                id: "slash:secret",
                type: "slash-command",
                command: "secret",
                label: "/secret",
                description: m(SECRET_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
        ...(planModeUiEnabled
          ? ([
              {
                id: "slash:plan",
                type: "slash-command",
                command: "plan",
                label: "/plan",
                description: "Switch this thread into plan mode",
              },
              {
                id: "slash:default",
                type: "slash-command",
                command: "default",
                label: "/default",
                description: "Switch this thread back to normal build mode",
              },
            ] as const)
          : []),
        ...(props.onFreshSession
          ? [
              {
                id: "slash:clear",
                type: "slash-command" as const,
                command: "clear" as const,
                label: "/clear",
                description: m(CLEAR_COMMAND_DESCRIPTION),
              },
            ]
          : []),
        ...(props.sideChatAvailable
          ? ([
              {
                id: "slash:side",
                type: "slash-command",
                command: "side",
                label: "/side",
                description: props.sideChatDisabledReason ?? m(SIDE_COMMAND_DESCRIPTION),
              },
              {
                id: "slash:btw",
                type: "slash-command",
                command: "btw",
                label: "/btw",
                description: props.sideChatDisabledReason ?? m(BTW_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
        ...(props.onForkLatest !== undefined
          ? ([
              {
                id: "slash:fork",
                type: "slash-command",
                command: "fork",
                label: "/fork",
                description: m(FORK_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
      ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;
      const slashMenuSkills = getProviderSkillsForSlashMenu(
        selectedProviderSkills,
        settings.showSkillsInSlashMenu,
      );
      const providerSlashCommandItems = getProviderSlashCommandsForSlashMenu(
        selectedProviderSlashCommands,
        selectedProviderSkills,
        selectedProvider,
        settings.showSkillsInSlashMenu,
      ).map((command) => ({
        id: `provider-slash-command:${selectedProvider}:${command.name}`,
        type: "provider-slash-command" as const,
        provider: selectedProvider,
        command,
        label: `/${command.name}`,
        description: command.description ?? command.input?.hint ?? "Run provider command",
      }));
      const query = composerTrigger.query.trim().toLowerCase();
      const skillItems = slashMenuSkills.map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: `/skill:${skill.name}`,
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? `${skill.scope} skill` : ""),
      }));
      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>
          (item.command.name !== "compact" || compactSlashCommandAvailable) &&
          item.command.name !== "fork" &&
          (item.command.name !== "clear" || props.onFreshSession === undefined),
      );
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [...builtInSlashCommandItems, ...visibleProviderSlashCommandItems, ...skillItems],
        slashCommandAtPromptStart,
      );
      return dedupeSlashMenuItems(searchSlashCommandItems(slashCommandItems, query));
    }
    if (composerTrigger.kind === "directive") {
      // Two stages only — provider, then model. Inline delegation authors no
      // scenario, so there are no prompt files to offer as a third stage.
      return deriveDirectiveSuggestions(`!${composerTrigger.query}`, delegateCandidates, []).map(
        (suggestion) => ({
          id: `directive:${suggestion.insert}`,
          type: "directive" as const,
          insert: suggestion.insert,
          complete: !suggestion.insert.endsWith(":"),
          label: suggestion.insert,
          description: suggestion.label,
        }),
      );
    }

    if (composerTrigger.kind === "skill") {
      const expandsIntoPrompt =
        (activePendingProgress?.customAnswer ?? prompt)[composerTrigger.rangeStart] === ":";
      const insertableSkills = expandsIntoPrompt
        ? composerSkills.filter(providerSkillHasFile)
        : composerSkills;
      return searchProviderSkills(insertableSkills, composerTrigger.query).map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: formatProviderSkillDisplayName(skill),
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? `${skill.scope} skill` : "Run provider skill"),
      }));
    }
    if (
      composerTrigger.kind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null
    ) {
      const exactPullRequest =
        exactPullRequestLookup.data?.number === pullRequestTriggerNumber
          ? [
              {
                ...exactPullRequestLookup.data,
                // Only the host: the URL's full repository path would not match the project's selector.
                host: legacyThreadPullRequestKey(exactPullRequestLookup.data).host,
              },
            ]
          : [];
      const matches = /^\d*$/u.test(composerTrigger.query)
        ? filterComposerPullRequestMatches({
            keyOf: threadPullRequestKeyOf,
            entries: [...exactPullRequest, ...(pullRequestLookup.data?.entries ?? [])],
            linked: linkedPullRequests,
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          })
        : withLinkedComposerPullRequestsFirst({
            keyOf: threadPullRequestKeyOf,
            matches: rankPullRequestMatches(
              (pullRequestLookup.data?.entries ?? []).filter((entry) => {
                if (
                  entry.projectId !== pullRequestProjectId ||
                  entry.repository.trim().toLowerCase() !==
                    pullRequestRepository.trim().toLowerCase()
                ) {
                  return false;
                }
                const provider = pullRequestLookup.data?.providers.find(
                  (candidate) => candidate.host === entry.host,
                );
                return (
                  provider?.searchesOnHost === true ||
                  matchesPullRequestQuery(entry, composerTrigger.query)
                );
              }),
              composerTrigger.query,
            ),
            linked: linkedPullRequests,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          });
      return matches.map((pullRequest) => ({
        id: `pull-request:${pullRequest.projectId}:${threadPullRequestKeyOf(pullRequest)}`,
        type: "pull-request",
        pullRequest: {
          number: pullRequest.number,
          title: pullRequest.title,
          url: pullRequest.url,
          headBranch: pullRequest.headBranch,
          baseBranch: pullRequest.baseBranch,
          state: pullRequest.state,
          isDraft: pullRequest.isDraft,
        },
        label: `#${pullRequest.number}`,
        description:
          pullRequest.repository.trim().toLowerCase() === pullRequestRepository.trim().toLowerCase()
            ? pullRequest.title
            : `${pullRequest.repository} · ${pullRequest.title}`,
      }));
    }
    return [];
  })();

  const composerMenuOpen = Boolean(composerTrigger);
  const composerMenuSearchKey = composerTrigger
    ? `${composerSuggestionListId}:${composerTrigger.kind}:${composerTrigger.query.trim().toLowerCase()}`
    : null;
  const activeComposerMenuItemId = resolveComposerMenuActiveItemId({
    items: composerMenuItems,
    highlightedItemId: composerHighlightedItemId,
    currentSearchKey: composerMenuSearchKey,
    highlightedSearchKey: composerHighlightedSearchKey,
  });
  const activeComposerMenuItem =
    composerMenuItems.find((item) => item.id === activeComposerMenuItemId) ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps imperative composer keyboard handlers aligned with the committed menu selection.
  useLayoutEffect(() => {
    composerMenuItemsRef.current = composerMenuItems;
    activeComposerMenuItemRef.current = activeComposerMenuItem;
  });

  const isComposerApprovalState = activePendingApproval !== null;
  // A send declines the approvals shown here to redirect the agent, so it steers the waiting
  // turn instead of queueing behind it. Approvals the typing guard holds stay unseen and pending.
  const followUpBehavior =
    settings.followUpBehavior === "steer" ||
    pendingApprovals.some((approval) => !heldRequestIds.has(approval.requestId))
      ? "steer"
      : "queue";
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const isChoiceOnlyPendingQuestion =
    activePendingProgress?.activeQuestion?.allowCustomAnswer === false;
  const showComposerTopDrawer =
    pendingUserInputs.length > 0 ||
    (!isComposerCollapsedMobile && showPlanFollowUpPrompt && activeProposedPlan !== null);
  const showCollapsedMobilePromptRow = isComposerCollapsedMobile && pendingUserInputs.length === 0;
  const showComposerAttachAction =
    fileStagingLimit !== null &&
    (!activePendingProgress ||
      (supportsQuestionAttachments &&
        activePendingProgress.activeQuestion?.allowCustomAnswer !== false));
  const composerFooterHasWideActions = showPlanFollowUpPrompt || activePendingProgress !== null;

  const isComposerMenuLoading =
    (composerTriggerKind === "path" && workspaceEntries.isPending) ||
    ((composerTriggerKind === "skill" || composerTriggerKind === "slash-command") &&
      workspaceSkillsScanning) ||
    (composerTriggerKind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null &&
      (pullRequestLookup.isPending ||
        pullRequestTextQuery !== debouncedPullRequestTextQuery ||
        pullRequestTriggerNumber !== debouncedPullRequestNumber ||
        exactPullRequestLookup.isPending));
  const composerMenuEmptyState = (() => {
    if (composerTriggerKind === "skill") {
      return "No skills found. Try / to browse provider commands.";
    }
    if (composerTriggerKind === "pull-request") {
      if (pullRequestProjectId === null || pullRequestRepository === null) {
        return "Pull requests are not available for this project.";
      }
      if (
        pullRequestLookup.error !== null ||
        pullRequestLookup.data?.errors.some((error) => error.projectId === pullRequestProjectId)
      ) {
        return "Pull requests could not be read for this project.";
      }
      return composerTrigger?.query
        ? `No pull request matches ${composerTrigger.query}.`
        : "No pull requests found in this repository.";
    }
    return composerTriggerKind === "path"
      ? "No matching files or folders."
      : "No matching command.";
  })();

  const setPromptFromTraits = (nextPrompt: string) => {
    if (nextPrompt === promptRef.current) {
      scheduleComposerFocus();
      return;
    }
    promptRef.current = nextPrompt;
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
    const nextCursor = collapseExpandedComposerCursor(nextPrompt, nextPrompt.length);
    setComposerCursor(nextCursor);
    setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
    scheduleComposerFocus();
  };
  const editPromptFromTraitsStable = useStableCallback((edit: (prompt: string) => string) =>
    setPromptFromTraits(edit(promptRef.current)),
  );
  const promptUltrathink = readPromptUltrathink(prompt);

  const persistComposerModelOptions = () => {
    // A staged model switch may need a handoff even within the same provider instance.
    if (
      activeThread?.runtime &&
      (activeThread.modelSelection.instanceId !== selectedInstanceId ||
        activeThread.modelSelection.model !== selectedModel)
    )
      return;
    void applyThreadModelPick(composerDraftTarget);
  };
  const providerTraitsMenuContent = renderProviderTraitsMenuContent({
    provider: selectedProvider,
    instanceId: selectedInstanceId,
    ...(routeKind === "server" ? { threadRef: routeThreadRef } : {}),
    ...(routeKind === "draft" && draftId ? { draftId } : {}),
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedInstanceId],
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit: editPromptFromTraitsStable,
    planModeEnabled: settings.planModeEnabled,
    onDraftModelOptionsChange: persistComposerModelOptions,
  });
  const providerTraitsPickerInput = {
    provider: selectedProvider,
    instanceId: selectedInstanceId,
    ...(routeKind === "server" ? { threadRef: routeThreadRef } : {}),
    ...(routeKind === "draft" && draftId ? { draftId } : {}),
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedInstanceId],
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit: editPromptFromTraitsStable,
    planModeEnabled: settings.planModeEnabled,
    isComposerOwned: true,
    effortDisplay: settings.effortDisplay,
    onDraftModelOptionsChange: persistComposerModelOptions,
  } satisfies Parameters<typeof renderProviderTraitsPicker>[0];
  const providerTraitsPicker = renderProviderTraitsPicker(providerTraitsPickerInput);
  const [inlineRestingControlsHost, setInlineRestingControlsHost] = useState<HTMLDivElement | null>(
    null,
  );
  const {
    controlsRef: restingComposerControlsRef,
    attachControls: attachRestingComposerControls,
    controlsVisible: restingControlsVisible,
  } = useRestingComposerControlsLayout(restingControlsHost ?? inlineRestingControlsHost);
  const { attachControls: attachExpandedComposerControls } = useRestingComposerControlsLayout(
    null,
    true,
  );
  const hasMessageToSend = composerSendState.hasSendableContent || messageHasPreparingImages;
  const showResumeAction =
    canResume &&
    !composerDraftHasUserContent(composerDraft) &&
    !messageHasPreparingImages &&
    !isEditingQueuedMessage;
  const collapsedComposerPrimaryActionDisabled =
    phase === "running" ||
    isSendBusy ||
    composerSendHeld ||
    isSendDisabled ||
    isConnecting ||
    noProviderAvailable ||
    projectSelectionRequired ||
    environmentUnavailable !== null ||
    (!hasMessageToSend && !showResumeAction);
  const collapsedComposerPrimaryActionLabel = composerSendHeld
    ? gt`Sending when ready`
    : showResumeAction
      ? gt`Resume thread`
      : props.resumeCompactionTokens !== null && !props.keepFullHistory
        ? gt`Open composer to compact and send`
        : gt`Send message`;
  const showMobilePendingAnswerActions =
    isMobileViewport && !isComposerCollapsedMobile && activePendingProgress !== null;

  const setPrompt = (nextPrompt: string) => {
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
  };

  const addComposerImage = (image: ComposerImageAttachment) =>
    addComposerDraftImages(attachmentDraftTarget, [image]);

  const addComposerImagesToDraft = (images: ComposerImageAttachment[]) =>
    addComposerDraftImages(attachmentDraftTarget, images);

  const addComposerFilesToDraft = (
    files: ComposerFileAttachment[],
    options?: { readonly allowDuplicates?: boolean },
  ) =>
    addComposerDraftFiles(attachmentDraftTarget, files, {
      ...options,
      appendReference: questionAttachmentTarget === null,
    });

  const removeComposerImageFromDraft = (imageId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    releaseAttachmentUpload(imageId);
    removeComposerDraftImage(attachmentDraftTarget, imageId);
  };

  const removeComposerFileFromDraft = (fileId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    // Release by the draft attachment, not the bare queue key: a hydrated
    // file's upload lives server-side under its persisted attachment id.
    const file = composerFilesRef.current.find((candidate) => candidate.id === fileId);
    if (file) {
      releaseDraftAttachment(file);
    } else {
      releaseAttachmentUpload(fileId);
    }
    removeComposerDraftFile(attachmentDraftTarget, fileId);
  };

  const addComposerDraftReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const addComposerDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.addPreviewAnnotation,
  );
  const addComposerDraftThreadContexts = useComposerDraftStore((store) => store.addThreadContexts);
  const setComposerDraftThreadContexts = useComposerDraftStore((store) => store.setThreadContexts);
  const addComposerDraftEnvironmentContexts = useComposerDraftStore(
    (store) => store.addEnvironmentContexts,
  );
  const setComposerDraftEnvironmentContexts = useComposerDraftStore(
    (store) => store.setEnvironmentContexts,
  );
  const buildContextClipboardFragment = (contextIds: ReadonlyArray<string>): string | null => {
    const wanted = new Set(contextIds);
    const copiedFiles = new Map<string, File>();
    for (const annotation of composerPreviewAnnotations) {
      if (
        wanted.has(previewAnnotationContextId(annotation.id)) &&
        composerImages.some((image) => image.id === annotation.id)
      ) {
        wanted.add(toKindScopedComposerContextId("image", annotation.id));
      }
    }
    const records: ComposerContextRecord[] = [
      ...composerTerminalContexts
        .filter((c) => wanted.has(terminalContextReference(c).contextId))
        .map(terminalContextRecord),
      ...composerThreadContexts.filter((record) => wanted.has(record.contextId)),
      ...composerEnvironmentContexts.filter((record) => wanted.has(record.contextId)),
      ...composerReviewComments
        .filter((c) => wanted.has(reviewCommentContextId(c.id)))
        .map(reviewCommentContextRecord),
      ...composerPreviewAnnotations
        .filter((a) => wanted.has(previewAnnotationContextId(a.id)))
        .map((annotation) =>
          previewAnnotationContextRecord(annotation, {
            screenshotContextId: composerImages.some((image) => image.id === annotation.id)
              ? annotation.id
              : undefined,
          }),
        ),
      ...[...composerImages, ...composerFiles]
        .filter((attachment) =>
          wanted.has(toKindScopedComposerContextId(attachment.type, attachment.id)),
        )
        .flatMap((attachment) => {
          const record = copyableAttachmentContextRecord(
            attachment,
            uploadsByImageId[attachment.id],
          );
          if (!record) return [];
          if (attachment.file) copiedFiles.set(record.attachmentId, attachment.file);
          return [
            record.kind === "image" && attachment.type === "image" && attachment.source
              ? { ...record, source: attachment.source }
              : record,
          ];
        }),
      ...(activeEditingQueuedAttachments ?? []).flatMap(({ attachment, contextIds }) => {
        if (!isQueuedImageAttachment(attachment) && !isQueuedFileAttachment(attachment)) return [];
        return (contextIds ?? [])
          .filter((contextId) => wanted.has(contextId))
          .map((contextId) =>
            attachmentContextRecord({ attachment, attachmentId: attachment.id, contextId }),
          );
      }),
    ];
    if (records.length === 0) return null;
    const fragment = encodeComposerContextFragment({
      version: 1,
      source: { environmentId, ...(activeThread ? { threadId: activeThread.id } : {}) },
      records,
    });
    if (fragment) rememberCopiedComposerAttachments(environmentId, copiedFiles);
    return fragment;
  };
  const copyComposerSnapshot = async (imageId: string) => {
    const image = composerImages.find((candidate) => candidate.id === imageId);
    if (!image) throw new Error(gt`Snapshot is no longer available.`);
    const contextId = toKindScopedComposerContextId("image", image.id);
    const fragment = buildContextClipboardFragment([contextId]);
    if (!fragment || !image.previewUrl) throw new Error(gt`The snapshot is not ready to copy.`);
    await copySnapshot(
      image.previewUrl,
      formatComposerContextReference({ kind: "image", contextId, label: image.name }),
      fragment,
    );
  };
  const copyComposerSnapshotStable = useStableCallback(copyComposerSnapshot);
  const saveComposerImageEdit = async (imageId: string, file: File) => {
    if (questionAttachmentTarget && activePendingIsResponding) return null;
    const prepared = await prepareImageForAttachment(file, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, {
      resize: readResizeImageAttachments(),
    }).catch(() => null);
    if (!prepared?.ok) return null;
    await readComposerImageBytes(prepared.file);
    // The edited bytes replace the old ones under the same id, so its finished upload is stale.
    releaseAttachmentUpload(imageId);
    if (!replaceComposerDraftImageFile(attachmentDraftTarget, imageId, prepared.file)) return null;
    const stored = getComposerDraft(attachmentDraftTarget)?.images.find(
      (image) => image.id === imageId,
    );
    return stored ? { src: stored.previewUrl, file: stored.file } : null;
  };
  const saveComposerImageEditStable = useStableCallback(saveComposerImageEdit);
  const buildContextClipboardFragmentStable = useStableCallback(buildContextClipboardFragment);
  const {
    loadThreadTranscript,
    countReservedAttachments,
    countReservedAttachmentsStable,
    importContextRecords,
    importContextFragment,
    importContextFragmentStable,
  } = useComposerContextImport({
    environmentId,
    linkedEnvironments,
    activeThread,
    activeThreadId,
    composerDraftTarget,
    attachmentDraftTarget,
    attachmentTargetKey,
    questionAttachmentTarget,
    pendingUserInputs,
    composerContextRecords,
    composerImages,
    pendingThreadImportsRef,
    addComposerFilesToDraft,
    removedQueuedAttachments: activeRemovedEditingQueuedAttachments,
    onRestoreQueuedAttachment: onRestoreEditingQueuedAttachment,
  });

  const answeringPendingQuestion = activePendingProgress !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the imperative composer send handle current with the committed non-answer prompt.
  useEffect(() => {
    if (isLiteralPendingAnswer) return;
    // A handoff can fill an empty draft after the composer mounted and took focus; its caret
    // belongs after that text, not at the start where the empty draft left it.
    if (!answeringPendingQuestion && promptRef.current === "" && prompt !== "") {
      const { cursor, trigger } = composerStateAtPromptEnd(prompt);
      setComposerCursor(cursor);
      resetComposerTrigger(trigger);
    }
    promptRef.current = prompt;
  }, [answeringPendingQuestion, isLiteralPendingAnswer, prompt, promptRef, resetComposerTrigger]);
  if (!activePendingProgress) {
    const boundedCursor = promptCursorClamper.clamp(prompt, composerCursor);
    if (boundedCursor !== composerCursor) setComposerCursor(boundedCursor);
  }

  // A shown length error follows the prompt so it clears once the prompt fits.
  if (composerSubmissionError !== null) {
    const nextError = getComposerPromptLengthValidationMessage(prompt, m);
    if (nextError !== composerSubmissionError) {
      setComposerSubmissionError(nextError);
    }
  }

  const providerInputSignature = (promptValue: string) =>
    [
      composerPreviewAnnotations,
      composerReviewComments,
      composerTerminalContexts,
      promptValue,
      selectedModel,
      selectedPromptEffort,
      selectedProvider,
    ] as const;
  const [providerInputSubmissionError, setProviderInputSubmissionError] = useState<{
    readonly message: string;
    readonly inputs: ReturnType<typeof providerInputSignature>;
  } | null>(null);
  if (
    providerInputSubmissionError !== null &&
    providerInputSignature(prompt).some(
      (value, index) => value !== providerInputSubmissionError.inputs[index],
    )
  ) {
    setProviderInputSubmissionError(null);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the imperative composer send handle current with committed image attachments.
  useEffect(() => {
    composerImagesRef.current = composerImages;
  }, [composerImages, composerImagesRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the imperative composer send handle current with committed file attachments.
  useEffect(() => {
    composerFilesRef.current = composerFiles;
  }, [composerFiles, composerFilesRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the imperative composer send handle current with committed terminal context.
  useEffect(() => {
    composerTerminalContextsRef.current = composerTerminalContexts;
  }, [composerTerminalContexts, composerTerminalContextsRef]);

  // Never stamp the default top-row fallback into state, or stale kept results stick after a new search resolves.
  const keepComposerHighlight =
    composerHighlightedItemId !== null &&
    composerHighlightedSearchKey === composerMenuSearchKey &&
    activeComposerMenuItemId === composerHighlightedItemId;
  if (
    !keepComposerHighlight &&
    (composerHighlightedItemId !== null || composerHighlightedSearchKey !== null)
  ) {
    setComposerHighlightedItemId(null);
    setComposerHighlightedSearchKey(null);
  }

  const lastSyncedPendingInputRef = useRef<{
    requestId: string | null;
    questionId: string | null;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retained pending-answer cursor reconciliation with external answer drafts; changing it risks overwriting in-progress input.
  useEffect(() => {
    const nextCustomAnswer = activePendingProgress?.customAnswer;
    if (typeof nextCustomAnswer !== "string") {
      if (lastSyncedPendingInputRef.current !== null) {
        promptRef.current = prompt;
        const { cursor, trigger } = composerStateAtPromptEnd(prompt);
        setComposerCursor(cursor);
        resetComposerTrigger(trigger);
      }
      lastSyncedPendingInputRef.current = null;
      return;
    }

    const nextRequestId = activePendingUserInput?.requestId ?? null;
    const nextQuestionId = activePendingProgress?.activeQuestion?.id ?? null;
    const questionChanged =
      lastSyncedPendingInputRef.current?.requestId !== nextRequestId ||
      lastSyncedPendingInputRef.current?.questionId !== nextQuestionId;
    const textChangedExternally = promptRef.current !== nextCustomAnswer;

    lastSyncedPendingInputRef.current = {
      requestId: nextRequestId,
      questionId: nextQuestionId,
    };

    if (!questionChanged && !textChangedExternally) {
      return;
    }

    promptRef.current = nextCustomAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(nextCustomAnswer, isLiteralPendingAnswer);
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setComposerHighlightedItemId(null);
  }, [
    activePendingProgress?.customAnswer,
    activePendingProgress?.activeQuestion?.id,
    isLiteralPendingAnswer,
    activePendingUserInput?.requestId,
    prompt,
    promptRef,
    resetComposerTrigger,
  ]);

  const composerSessionKey = `${draftId ?? ""}:${activeThreadId ?? ""}:${isLiteralPendingAnswer}`;
  const [shownComposerSessionKey, setShownComposerSessionKey] = useState(composerSessionKey);
  if (shownComposerSessionKey !== composerSessionKey) {
    setShownComposerSessionKey(composerSessionKey);
    setComposerHighlightedItemId(null);
    setComposerHighlightedSearchKey(null);
    setComposerSubmissionError(null);
    setProviderInputSubmissionError(null);
    const pendingAnswer = activePendingProgress?.customAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(
      typeof pendingAnswer === "string" ? pendingAnswer : prompt,
      isLiteralPendingAnswer,
    );
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setIsDragOverComposer(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observes composer form DOM width to select controls that fit the available space.
  useLayoutEffect(() => {
    const composerForm = composerFormRef.current;
    if (!composerForm) return;
    const measureComposerFormWidth = () => composerForm.clientWidth;
    const measureFooterCompactness = () => {
      const composerFormWidth = measureComposerFormWidth();
      const footerCompact = shouldUseCompactComposerFooter(composerFormWidth, {
        hasWideActions: composerFooterHasWideActions,
      });
      const primaryActionsCompact =
        footerCompact &&
        shouldUseCompactComposerPrimaryActions(composerFormWidth, {
          hasWideActions: composerFooterHasWideActions,
        });
      return {
        primaryActionsCompact,
        footerCompact,
      };
    };

    const initialCompactness = measureFooterCompactness();
    setIsComposerPrimaryActionsCompact(initialCompactness.primaryActionsCompact);
    setIsComposerFooterCompact(initialCompactness.footerCompact);
    return observeResize(composerForm, () => {
      const nextCompactness = measureFooterCompactness();
      setIsComposerPrimaryActionsCompact((previous) =>
        previous === nextCompactness.primaryActionsCompact
          ? previous
          : nextCompactness.primaryActionsCompact,
      );
      setIsComposerFooterCompact((previous) =>
        previous === nextCompactness.footerCompact ? previous : nextCompactness.footerCompact,
      );
    });
  }, [composerFooterHasWideActions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Serializes image blob resources into persistent draft attachments and cancels obsolete completions.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (composerImages.length === 0) {
        clearComposerDraftPersistedAttachments(attachmentDraftTarget);
        return;
      }
      const getPersistedAttachmentsForThread = () =>
        getComposerDraft(attachmentDraftTarget)?.persistedAttachments ?? [];
      try {
        const currentPersistedAttachments = getPersistedAttachmentsForThread();
        const serialized = await serializeComposerImages(
          composerImages,
          currentPersistedAttachments,
        );
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(attachmentDraftTarget, serialized);
      } catch {
        const currentImageIds = new Set(composerImages.map((image) => image.id));
        const fallbackPersistedAttachments = getPersistedAttachmentsForThread();
        const fallbackPersistedIds: Array<string> = [];
        for (const attachment of fallbackPersistedAttachments) {
          if (currentImageIds.has(attachment.id)) {
            fallbackPersistedIds.push(attachment.id);
          }
        }
        const fallbackPersistedIdSet = new Set(fallbackPersistedIds);
        const fallbackAttachments = fallbackPersistedAttachments.filter((attachment) =>
          fallbackPersistedIdSet.has(attachment.id),
        );
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(attachmentDraftTarget, fallbackAttachments);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    attachmentDraftTarget,
    clearComposerDraftPersistedAttachments,
    composerImages,
    getComposerDraft,
    syncComposerDraftPersistedAttachments,
  ]);

  const retainedContextPayloads = useRetainedContextPayloads(composerDraftTargetKey);

  const onPromptChange = (
    nextPrompt: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    contextIds: string[],
    textChanged: boolean,
    fromHistory = false,
  ) => {
    // Typing is when the menu is about to need skills, so it re-checks a
    // snapshot that has aged past its TTL.
    refreshWorkspaceSnapshotOnTyping();
    const trigger = cursorAdjacentToMention
      ? null
      : detectComposerTrigger(nextPrompt, expandedCursor);
    const updateTrigger = textChanged ? setComposerTrigger : followComposerCaret;
    if (activePendingProgress?.activeQuestion && pendingUserInputs.length > 0) {
      if (activePendingProgress.activeQuestion.allowCustomAnswer === false) return;
      setComposerCursor(nextCursor);
      updateTrigger(trigger);
      onChangeActivePendingUserInputCustomAnswer(
        activePendingProgress.activeQuestion.id,
        nextPrompt,
        nextCursor,
        expandedCursor,
        cursorAdjacentToMention,
      );
      return;
    }
    onTypingGuardDraftChange();
    if (textChanged) pendingPromptHistoryRef.current = null;
    promptRef.current = nextPrompt;
    setPrompt(nextPrompt);
    if (promptHistoryPositionRef.current?.position.recalled !== nextPrompt) {
      promptHistoryPositionRef.current = null;
    }
    if (!isLiteralPendingAnswer) {
      promptCursorClamper.markEditorCursor(nextPrompt, nextCursor);
    }
    setComposerCursor(nextCursor);
    updateTrigger(trigger);
    if (contextIds.length === 0 && composerContextRecords.size === 0) return;
    const referenced = new Set(contextIds);
    const retained = retainedContextPayloads;

    const liveTerminalIds = new Set<string>(
      composerTerminalContexts.map((context) => terminalContextReference(context).contextId),
    );
    const restoredTerminals = [...referenced].flatMap((contextId) => {
      if (liveTerminalIds.has(contextId)) return [];
      const context = retained.terminals.get(contextId);
      return context ? [context] : [];
    });
    const nextTerminals = [
      ...composerTerminalContexts.filter((context) =>
        referenced.has(terminalContextReference(context).contextId),
      ),
      ...restoredTerminals,
    ];
    for (const context of composerTerminalContexts) {
      const contextId = terminalContextReference(context).contextId;
      if (!referenced.has(contextId)) retained.terminals.set(contextId, context);
    }
    if (nextTerminals.length !== composerTerminalContexts.length || restoredTerminals.length > 0) {
      setComposerDraftTerminalContexts(composerDraftTarget, nextTerminals);
    }

    const liveThreadIds = new Set<string>(composerThreadContexts.map((record) => record.contextId));
    const restoredThreads = [...referenced].flatMap((contextId) => {
      if (liveThreadIds.has(contextId)) return [];
      const record = retained.threads.get(contextId);
      return record ? [record] : [];
    });
    const nextThreads = [
      ...composerThreadContexts.filter((record) => referenced.has(record.contextId)),
      ...restoredThreads,
    ];
    for (const record of composerThreadContexts) {
      if (!referenced.has(record.contextId)) retained.threads.set(record.contextId, record);
    }
    if (nextThreads.length !== composerThreadContexts.length || restoredThreads.length > 0) {
      setComposerDraftThreadContexts(composerDraftTarget, nextThreads);
    }

    const liveEnvironmentIds = new Set<string>(
      composerEnvironmentContexts.map((record) => record.contextId),
    );
    const restoredEnvironments = [...referenced].flatMap((contextId) => {
      if (liveEnvironmentIds.has(contextId)) return [];
      const record = retained.environments.get(contextId);
      return record ? [record] : [];
    });
    const nextEnvironments = [
      ...composerEnvironmentContexts.filter((record) => referenced.has(record.contextId)),
      ...restoredEnvironments,
    ];
    for (const record of composerEnvironmentContexts) {
      if (!referenced.has(record.contextId)) retained.environments.set(record.contextId, record);
    }
    if (
      nextEnvironments.length !== composerEnvironmentContexts.length ||
      restoredEnvironments.length > 0
    ) {
      setComposerDraftEnvironmentContexts(composerDraftTarget, nextEnvironments);
    }

    for (const comment of composerReviewComments) {
      const contextId = reviewCommentContextId(comment.id);
      if (!referenced.has(contextId)) {
        retained.reviewComments.set(contextId, comment);
        removeComposerDraftReviewComment(composerDraftTarget, comment.id);
      }
    }
    const liveReviewIds = new Set<string>(
      composerReviewComments.map((comment) => reviewCommentContextId(comment.id)),
    );
    for (const contextId of referenced) {
      if (liveReviewIds.has(contextId)) continue;
      const comment = retained.reviewComments.get(contextId);
      if (comment) {
        addComposerDraftReviewComment(composerDraftTarget, comment, { appendReference: false });
      }
    }

    const attachmentChanges = reconcileAttachmentContextReferences({
      referencedContextIds: referenced,
      files: composerFiles,
      images: composerImages,
      previewAnnotations: composerPreviewAnnotations,
      queuedAttachments: (activeEditingQueuedAttachments ?? []).map(
        ({ attachment, contextIds }) => ({ attachment, contextIds: contextIds ?? [] }),
      ),
      removedQueuedAttachments: activeRemovedEditingQueuedAttachments ?? [],
      fromHistory,
      retained: retainedContextPayloads,
    });
    for (const annotationId of attachmentChanges.annotationIdsToRemove) {
      removeComposerDraftPreviewAnnotation(composerDraftTarget, annotationId);
    }
    for (const restored of attachmentChanges.annotationsToRestore) {
      if (restored.image) addComposerDraftImages(attachmentDraftTarget, [restored.image]);
      addComposerDraftPreviewAnnotation(composerDraftTarget, restored.annotation, {
        appendReference: false,
      });
    }
    for (const fileId of attachmentChanges.filesToRemove) {
      removeComposerDraftFile(attachmentDraftTarget, fileId);
    }
    if (attachmentChanges.filesToRestore.length > 0) {
      addComposerDraftFiles(attachmentDraftTarget, attachmentChanges.filesToRestore);
    }
    for (const attachmentId of attachmentChanges.queuedAttachmentIdsToRemove) {
      onRemoveEditingQueuedAttachment(attachmentId);
    }
    for (const attachment of attachmentChanges.queuedAttachmentsToRestore) {
      onRestoreEditingQueuedAttachment?.(attachment);
    }
  };
  const onPromptChangeStable = useStableCallback(onPromptChange);

  const pendingPromptCursorRef = useRef<{
    targetKey: string;
    prompt: string;
    expandedCursor: number;
  } | null>(null);

  const applyPromptReplacement = (
    rangeStart: number,
    rangeEnd: number,
    replacement: string,
    options?: {
      expectedText?: string;
      expandedCursorAfterReplace?: number;
      selectionAfterReplace?: { start: number; end: number };
      focusEditorAfterReplace?: boolean;
      citationComment?: {
        start: number;
        sourceAnchor: AssistantCitationSourceAnchor;
        insertedSpaces: ComposerCitationCommentRequest["insertedSpaces"];
      };
    },
  ): boolean => {
    if (
      activePendingUserInput &&
      activePendingProgress?.activeQuestion?.allowCustomAnswer === false
    ) {
      return false;
    }
    const currentText = promptRef.current;
    const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
    const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
    if (
      options?.expectedText !== undefined &&
      currentText.slice(safeStart, safeEnd) !== options.expectedText
    ) {
      return false;
    }
    const next = replaceTextRange(promptRef.current, rangeStart, rangeEnd, replacement);
    const selection = options?.selectionAfterReplace;
    const nextCursor = collapseExpandedComposerCursor(
      next.text,
      selection?.start ?? options?.expandedCursorAfterReplace ?? next.cursor,
      isLiteralPendingAnswer,
    );
    const nextExpandedCursor =
      selection?.start ??
      expandCollapsedComposerCursor(next.text, nextCursor, isLiteralPendingAnswer);
    if (selection) composerEditorRef.current?.requestSelectionRange(next.text, selection);
    if (options?.citationComment) {
      composerEditorRef.current?.requestCitationComment({
        previousValue: currentText,
        value: next.text,
        citationStart: options.citationComment.start,
        sourceAnchor: options.citationComment.sourceAnchor,
        insertedSpaces: options.citationComment.insertedSpaces,
      });
    }
    promptRef.current = next.text;
    pendingPromptCursorRef.current = {
      targetKey: attachmentTargetKeyRef.current,
      prompt: next.text,
      expandedCursor: nextExpandedCursor,
    };
    const activePendingQuestion = activePendingProgress?.activeQuestion;
    if (activePendingQuestion && activePendingUserInput) {
      onChangeActivePendingUserInputCustomAnswer(
        activePendingQuestion.id,
        next.text,
        nextCursor,
        nextExpandedCursor,
        isLiteralPendingAnswer,
      );
    } else {
      setPrompt(next.text);
      onTypingGuardDraftChange();
    }
    setComposerCursor(nextCursor);
    setComposerTrigger(
      isLiteralPendingAnswer ? null : detectComposerTrigger(next.text, nextExpandedCursor),
    );
    if (options?.focusEditorAfterReplace !== false) {
      window.requestAnimationFrame(() => {
        if (promptRef.current !== next.text) return;
        composerEditorRef.current?.focusAt(nextCursor);
      });
    }
    return true;
  };
  const applyPromptReplacementStable = useStableCallback(applyPromptReplacement);

  const readComposerSnapshot = (): {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  } => {
    const editorSnapshot = composerEditorRef.current?.readSnapshot();
    if (editorSnapshot) {
      return editorSnapshot;
    }
    return {
      value: promptRef.current,
      cursor: composerCursor,
      expandedCursor: expandCollapsedComposerCursor(
        promptRef.current,
        composerCursor,
        isLiteralPendingAnswer,
      ),
      contextIds: isLiteralPendingAnswer ? [] : collectInlineContextIds(promptRef.current),
    };
  };
  const readComposerSnapshotStable = useStableCallback(readComposerSnapshot);

  const dictationDisabled =
    !canOperateThread ||
    environmentUnavailable !== null ||
    projectSelectionRequired ||
    isComposerApprovalState ||
    activePendingIsResponding ||
    activePendingProgress?.activeQuestion?.allowCustomAnswer === false;
  const acceptsAudio =
    !activePendingProgress &&
    fileStagingLimit !== null &&
    multipleModelSelections === null &&
    selectedProviderStatus !== null &&
    selectedProviderStatus.models.some(
      (model) => model.slug === selectedModel && model.supportsAudioInput === true,
    );
  const activeQuestionForSpeech = activePendingProgress?.activeQuestion ?? null;
  const questionVoicePersistentDraft =
    questionAttachmentTarget &&
    activeThreadId &&
    questionRequest &&
    activePendingProgress &&
    activeQuestionForSpeech
      ? createPendingUserInputVoicePersistentDraft({
          environmentId,
          threadId: activeThreadId,
          requestId: questionRequest.requestId,
          question: activeQuestionForSpeech,
          questionIndex: activePendingProgress.questionIndex,
          onOpen: () =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(routeThreadRef),
            }),
        })
      : undefined;
  // The route, not the draft target: a queued-message edit has a draft id but no route.
  const openDraftRoute = () =>
    void (routeKind === "draft" && typeof composerDraftTarget === "string"
      ? navigate({
          to: "/draft/$draftId",
          params: buildDraftThreadRouteParams(composerDraftTarget),
        })
      : navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(routeThreadRef),
        }));
  const citationVoiceDraft = createComposerCitationVoiceDraft({
    label: activeThread?.title ?? null,
    composerDraftTarget,
    composerDraftTargetKey,
    questionAttachmentTarget,
    questionVoicePersistentDraft,
    openDraftRoute,
  });
  const committedComposerDraftTargetRef = useRef(composerDraftTarget);
  const committedQuestionVoiceDraftRef = useRef<{
    readonly draftKey: string;
    readonly draft: VoiceInputPersistentDraft;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the draft being left for citation saves that run during thread switches
  useLayoutEffect(() => {
    committedComposerDraftTargetRef.current = composerDraftTarget;
    committedQuestionVoiceDraftRef.current =
      questionAttachmentTarget && questionVoicePersistentDraft
        ? { draftKey: `${composerDraftTargetKey}\u0000answer`, draft: questionVoicePersistentDraft }
        : null;
  });
  const speechInput = useEnvironmentSpeechInput({
    acceptsAudio,
    attachAudio: async (wav) => {
      const file = recordingFile(wav);
      const { staged } = await intake.stageComposerAttachments([file]);
      if (!staged) throw new Error(gt`Could not finish voice recording.`);
      saveVoiceRecording(file);
    },
    environmentId,
    projectId: activeProjectId,
    projectName,
    ownerKey: questionAttachmentTarget ?? composerDraftTargetKey,
    disabled: dictationDisabled,
    label: activeThread?.title ?? null,
    presented: !hiddenThread,
    allowDraftEdits: true,
    persistentDraft: questionAttachmentTarget
      ? questionVoicePersistentDraft
      : {
          readStoredText: () => readComposerDraftPrompt(composerDraftTarget),
          commitStoredText: (text) => {
            const live = resolveLiveComposerDraftTarget(composerDraftTarget);
            if (live !== null) setComposerDraftPrompt(live, text);
          },
          open: openDraftRoute,
        },
    waitForSubmission: (signal) => pendingDraftWork.wait(attachmentTargetKey, signal),
    waitForDraft: (signal) => composerEditorRef.current?.waitForComposition(signal),
    readDraft: () => {
      const snapshot = readComposerSnapshot();
      return {
        text: snapshot.value,
        selection: composerEditorRef.current?.readSelectionRange() ?? {
          start: snapshot.expandedCursor,
          end: snapshot.expandedCursor,
        },
      };
    },
    commitDraft: (text, selection) => {
      const snapshot = readComposerSnapshot();
      applyPromptReplacement(0, snapshot.value.length, text, {
        expectedText: snapshot.value,
        selectionAfterReplace: selection,
        focusEditorAfterReplace: false,
      });
    },
  });
  const { blocksSubmission: voiceInputActive, submitAfterDictation } = speechInput;
  // Another question in the same card may still be recording or transcribing while on the last question.
  const otherQuestionVoiceActive =
    speechInput.busyElsewhere &&
    activeThreadId !== null &&
    activePendingUserInput !== null &&
    hasActiveVoiceInputForQuestionRequest(
      environmentId,
      activeThreadId,
      activePendingUserInput.requestId,
      activePendingUserInput.questions,
    );
  const pendingPrimaryAction = activePendingProgress
    ? {
        questionIndex: activePendingProgress.questionIndex,
        isLastQuestion: activePendingProgress.isLastQuestion,
        canAdvance:
          activePendingProgress.canAdvance &&
          !attachmentBlockReason &&
          !(questionPreparations[attachmentTargetKey] ?? 0) &&
          !(activePendingProgress.isLastQuestion && otherQuestionVoiceActive),
        isResponding: activePendingIsResponding,
        isComplete: Boolean(activePendingResolvedAnswers),
      }
    : null;
  const downloadSpeechModel = useStableCallback(() => void speechInput.setup.download());
  const cancelSpeechModelDownload = useStableCallback(
    () => void speechInput.setup.cancelDownload(),
  );
  const startSetupRecording = useStableCallback(() => void speechInput.setup.startRecording());
  const startDictation = useStableCallback(() => void speechInput.start());
  const stopDictation = useStableCallback(() => void speechInput.stop());
  const cancelDictation = useStableCallback(() => speechInput.cancel());
  const skipDictationPostProcessing = useStableCallback(() => speechInput.skipPostProcessing());
  const openAttachmentPicker = useStableCallback(() => attachmentInputRef.current?.click());
  const selectInstanceModel = useStableCallback((instanceId: ProviderInstanceId, model: string) => {
    changeMultipleModelSelections(null);
    onProviderModelSelect(instanceId, model);
  });
  // A compact footer gives a failed dictation or Skip the whole row beside the send button.
  const dictationTakesFooter =
    isComposerFooterCompact &&
    (speechInput.state.phase === "error" || speechInput.state.phase === "post-processing");
  const submissionTarget = activePendingProgress ? "pending-user-input" : "provider-turn";
  const submissionBlocked = isComposerSubmissionBlocked({
    submissionTarget,
    noProviderAvailable,
    sendDisabledReason,
    attachmentBlockReason,
    environmentUnavailable: environmentUnavailable !== null,
  });
  const submitAfterPreparingImages = useSubmitAfterPreparingImages(
    attachmentTargetKey,
    submissionBlocked,
    JSON.stringify([
      activePendingProgress?.customAnswer ?? "",
      activePendingProgress?.selectedOptionValues ?? [],
    ]),
    [...composerImages, ...composerFiles].map((attachment) => attachment.id),
  );
  // The pending Submit button follows the answer's own blockers, matching submitComposer.
  const primaryActionSendDisabledReason =
    (activePendingProgress ? attachmentBlockReason : sendDisabledReason) ??
    (speechInput.preparing ? gt`Preparing voice input` : null);
  const primaryActionEnvironmentUnavailable =
    environmentUnavailable !== null ||
    (!activePendingProgress && (noProviderAvailable || projectSelectionRequired));
  const composerSuggestionsVisible =
    composerMenuOpen && !hiddenThread && !speechInput.freezesEditor;
  const composerSuggestionListVisible = composerSuggestionsVisible && composerMenuItems.length > 0;
  const dictationShortcutLabel = useDictationShortcut({
    keybindings,
    speech: speechInput,
    menuOpen: composerSuggestionsVisible,
    disabled: dictationDisabled,
    terminalOpen,
    modelPickerOpen: isComposerModelPickerOpen,
    ...(backgroundThread ? { targetRef: composerFormRef } : {}),
  });
  const dictationLevelFloats =
    speechInput.state.phase === "recording" || speechInput.state.phase === "transcribing";
  // The stack holds this form and the cards a parent renders above it, so the meter clears them all.
  const [dictationPillHost, setDictationPillHost] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finds the composer stack a parent renders, in the DOM
  useLayoutEffect(() => {
    setDictationPillHost(
      dictationLevelFloats
        ? (composerFormRef.current?.closest<HTMLElement>('[data-chat-composer-stack="true"]') ??
            null)
        : null,
    );
  }, [dictationLevelFloats]);
  const dictationPill = dictationLevelFloats ? (
    <div
      data-chat-composer-dictation-pill="true"
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-full z-20 flex justify-center",
        // Both sit centered above the composer, so the pill moves above the button.
        props.scrollToEndShown && !composerSuggestionsVisible ? "mb-12" : "mb-2",
      )}
    >
      <ComposerDictationLevelPill
        ownerKey={questionAttachmentTarget ?? composerDraftTargetKey}
        live={speechInput.state.phase === "recording"}
      />
    </div>
  ) : null;

  const resolveActiveComposerTrigger = (): {
    snapshot: { value: string; cursor: number; expandedCursor: number };
    trigger: ComposerTrigger | null;
  } => {
    const snapshot = readComposerSnapshot();
    return {
      snapshot,
      trigger: isLiteralPendingAnswer
        ? null
        : resolveComposerTrigger(detectComposerTrigger(snapshot.value, snapshot.expandedCursor)),
    };
  };

  const { onUsageLimitsCommand } = props;
  const insertSkillText = useStableCallback(
    (input: {
      sessionKey: string;
      targetKey: string;
      prompt: string;
      trigger: ComposerTrigger;
      instructions: string | null;
    }) => {
      if (
        !composerEditorRef.current ||
        input.sessionKey !== `${environmentId}:${gitCwd}:${composerSessionKey}` ||
        input.targetKey !== attachmentTargetKey ||
        promptRef.current !== input.prompt
      )
        return;
      const selection = composerEditorRef.current.readSelectionRange();
      if (selection.start !== input.trigger.rangeEnd || selection.end !== input.trigger.rangeEnd)
        return;
      if (input.instructions === null) {
        toastManager.add({
          type: "error",
          title: gt`Couldn't insert skill instructions. Choose a complete, readable local skill file.`,
        });
        return;
      }
      const lengthError = answeringPendingQuestion
        ? null
        : getComposerPromptLengthValidationMessage(
            `${input.prompt.slice(0, input.trigger.rangeStart)}${input.instructions}\n${input.prompt.slice(input.trigger.rangeEnd)}`,
            m,
          );
      if (lengthError !== null) {
        toastManager.add({ type: "error", title: lengthError });
        return;
      }
      if (
        applyPromptReplacement(
          input.trigger.rangeStart,
          input.trigger.rangeEnd,
          `${input.instructions}\n`,
          {
            expectedText: input.prompt.slice(input.trigger.rangeStart, input.trigger.rangeEnd),
          },
        )
      )
        setComposerHighlightedItemId(null);
    },
  );
  const onSelectComposerItem = (item: ComposerCommandItem) => {
    if (speechInput.freezesEditor || composerSelectLockRef.current) return;
    composerSelectLockRef.current = true;
    window.requestAnimationFrame(() => {
      composerSelectLockRef.current = false;
    });
    const { snapshot, trigger } = resolveActiveComposerTrigger();
    if (!trigger) return;
    if (item.type === "path") {
      if (!isPathSuggestionCurrent(item.searchTarget, trigger, environmentId, gitCwd)) return;
      const replacement = `${serializeComposerFileLink(item.path)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "directive") {
      // A provider-stage pick leaves the caret right after the colon so the
      // model list opens immediately; a complete target gets the space that
      // separates it from the task.
      const replacement = item.complete ? `${item.insert} ` : item.insert;
      const replacementRangeEnd = item.complete
        ? extendReplacementRangeForTrailingSpace(snapshot.value, trigger.rangeEnd, replacement)
        : trigger.rangeEnd;
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "slash-command") {
      if (item.command === "model") {
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          focusEditorAfterReplace: false,
        });
        if (applied) {
          setComposerHighlightedItemId(null);
          setIsComposerModelPickerOpen(true);
        }
        return;
      }
      if (item.command === "secret") {
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          focusEditorAfterReplace: false,
        });
        if (applied) {
          setComposerHighlightedItemId(null);
          startAddingSecret(trigger.rangeStart);
        }
        return;
      }
      if (item.command === "clear" || item.command === "fork") {
        const clearCommand = () => {
          if (
            !composerMountedRef.current ||
            composerDraftTargetKeyRef.current !== composerDraftTargetKey ||
            promptRef.current !== snapshot.value
          )
            return false;
          // Sending /fork refuses a draft with attachments or context; the menu matches it.
          if (item.command === "fork") {
            const draft = getComposerDraft(composerDraftTarget);
            if (
              (draft && composerDraftHasUserContent({ ...draft, prompt: "" })) ||
              countPreparingComposerImages(composerDraftTargetKey) > 0
            )
              return false;
          }
          const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "");
          if (applied) setComposerHighlightedItemId(null);
          return applied;
        };
        if (item.command === "fork") void props.onForkLatest?.(clearCommand);
        else if (clearCommand()) props.onFreshSession?.();
        return;
      }
      if (item.command === "side" || item.command === "btw") {
        if (props.sideChatDisabledReason) return;
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          trigger.rangeEnd,
          `/${item.command} `,
          { expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd) },
        );
        if (applied) setComposerHighlightedItemId(null);
        return;
      }
      if (!planModeUiEnabled) return;
      void handleInteractionModeChange(item.command === "plan" ? "plan" : "default");
      const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
        expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "provider-slash-command") {
      if (
        item.command.name === USAGE_LIMITS_COMMAND.name &&
        onUsageLimitsCommand &&
        !composerDraftHasNonPromptContent(getComposerDraft(composerDraftTarget))
      ) {
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
          focusEditorAfterReplace: false,
        });
        if (applied) {
          setComposerHighlightedItemId(null);
          onUsageLimitsCommand();
        }
        return;
      }
      const replacement = `/${item.command.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "skill") {
      if (snapshot.value[trigger.rangeStart] === ":") {
        if (!environmentId || !gitCwd) return;
        const workKey = attachmentTargetKey;
        if (pendingDraftWork.has(workKey)) return;
        void pendingDraftWork.readSkillText(workKey, async () => {
          const result = await executeAtomQuery(
            appAtomRegistry,
            projectEnvironment.readFile({
              environmentId,
              input: { cwd: gitCwd, relativePath: item.skill.path },
            }),
            { refresh: true, signal: AbortSignal.timeout(15_000) },
          );
          insertSkillText({
            sessionKey: `${environmentId}:${gitCwd}:${composerSessionKey}`,
            targetKey: workKey,
            prompt: snapshot.value,
            trigger,
            instructions:
              result._tag === "Success" ? providerSkillInstructions(result.value) : null,
          });
        });
        return;
      }
      const replacement = `$${item.skill.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "pull-request") {
      if (
        trigger.kind !== "pull-request" ||
        !composerMenuItemsRef.current.some((candidate) => candidate.id === item.id)
      ) {
        return;
      }
      const comment = buildPullRequestReferenceContext(item.pullRequest);
      const replacement = `${formatInlineContextReference(
        reviewCommentContextReference(comment),
      )} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftReviewComment(composerDraftTarget, comment, {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "model") {
      if (trigger.kind !== "path") return;
      const replacement = `${formatComposerModelMention(item.instanceId, item.model)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) setComposerHighlightedItemId(null);
      return;
    }
    if (item.type === "thread") {
      if (trigger.kind !== "path") return;
      const shell = readThreadShell(item.thread);
      if (!shell) return;
      const record = threadContextRecord(item.thread, shell.title);
      const replacement = `${formatInlineContextReference(threadContextReference(record))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftThreadContexts(attachmentDraftTarget, [record], {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "environment") {
      if (trigger.kind !== "path") return;
      const record = environmentContextRecord(item.environmentId, item.label);
      const replacement = `${formatInlineContextReference(environmentContextReference(record))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
        expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
      });
      if (applied) {
        addComposerDraftEnvironmentContexts(composerDraftTarget, [record], {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
  };
  const onSelectComposerItemStable = useStableCallback(onSelectComposerItem);

  const onComposerMenuItemHighlighted = (itemId: string | null) => {
    setComposerHighlightedItemId(itemId);
    setComposerHighlightedSearchKey(composerMenuSearchKey);
  };
  const onComposerMenuItemHighlightedStable = useStableCallback(onComposerMenuItemHighlighted);
  const onDismissComposerMenuStable = useStableCallback(() => {
    dismissComposerTrigger(composerTrigger);
  });

  const nudgeComposerMenuHighlight = (key: "ArrowDown" | "ArrowUp") => {
    if (composerMenuItems.length === 0) return;
    const highlightedIndex = composerMenuItems.findIndex(
      (item) => item.id === activeComposerMenuItemId,
    );
    const normalizedIndex = highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
    const offset = key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      (normalizedIndex + offset + composerMenuItems.length) % composerMenuItems.length;
    const nextItem = composerMenuItems[nextIndex];
    setComposerHighlightedItemId(nextItem?.id ?? null);
    setComposerHighlightedSearchKey(composerMenuSearchKey);
  };

  const blurMobileComposerAfterSend = () => {
    if (!isSoftwareKeyboardOpen) return;
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) {
      activeElement.blur();
    }
    setIsComposerFocused(false);
  };

  const shouldBlurMobileComposerOnSubmit = () => {
    if (!isSoftwareKeyboardOpen) return false;
    if (
      isSendBusy ||
      submissionBlocked ||
      isConnecting ||
      noProviderAvailable ||
      environmentUnavailable !== null ||
      phase === "running"
    ) {
      return false;
    }
    if (activePendingProgress) {
      return activePendingProgress.isLastQuestion && Boolean(activePendingResolvedAnswers);
    }
    return showPlanFollowUpPrompt || hasMessageToSend;
  };

  const submitComposerRef = useRef<
    (
      dispatchMode?: ComposerDispatchMode,
      submissionIntent?: ComposerSubmissionIntent,
      options?: {
        readonly afterDictation?: boolean;
        readonly fromShortcut?: boolean;
        readonly ctrlEnter?: boolean;
      },
    ) => void
  >(() => {});
  const turnActive = phase === "running" || phase === "connecting";
  const draftHasContent = composerDraftHasUserContent(composerDraft);
  const followUpDraftKeyRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server ends the turn, so the draft written during it is marked while both are there
  useLayoutEffect(() => {
    if (!draftHasContent) followUpDraftKeyRef.current = null;
    else if (turnActive) followUpDraftKeyRef.current = composerDraftTargetKey;
  }, [turnActive, draftHasContent, composerDraftTargetKey]);
  // Send-and-next shares its default chord with steer/queue and Send now. While the thread still
  // looks like it means those, the chord must not leave it.
  const readSendAndNextChord = (event: KeyboardEvent) => {
    const { sendsQueuedMessage, followsUp } = sendAndNextChordMeanings({
      event,
      keybindings,
      context: () => getShortcutContext(event.target),
      isSoftwareKeyboardOpen,
      hasSoftwareKeyboard,
      isDraftThread: routeKind === "draft",
      sendShortcut: settings.sendShortcut,
      prompt: promptRef.current,
    });
    return {
      sendsQueuedMessage,
      staysInThread:
        followsUp && (followUpDraftKeyRef.current === composerDraftTargetKey || threadOwesWork()),
    };
  };
  const submitComposer = (
    event?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
    options?: {
      readonly afterDictation?: boolean;
      readonly fromShortcut?: boolean;
      readonly ctrlEnter?: boolean;
      readonly sendsQueuedMessage?: boolean;
      readonly staysInThread?: boolean;
    },
  ) => {
    if (voiceInputActive && !options?.afterDictation) {
      event?.preventDefault();
      const queuedOwnerKey = attachmentTargetKey;
      const cancelGeneration = composerAttachmentCancelGeneration(queuedOwnerKey);
      const capturedDraftTarget = composerDraftTarget;
      const resolvedDispatchMode =
        dispatchMode ??
        resolveComposerDispatchMode({
          running: phase === "running" || phase === "connecting",
          alternateModifier: false,
          activeTurnDefault: followUpBehavior,
          canSteer,
        });
      const capturedDetachedSend =
        questionAttachmentTarget === null ? (captureDetachedSend?.() ?? null) : null;
      const capturedSendContext =
        capturedDetachedSend !== null ? (composerRef.current?.getSendContext() ?? null) : null;
      const capturedSubmissionTarget = submissionTarget;
      submitAfterDictation((transcribedText) => {
        if (composerAttachmentCancelGeneration(queuedOwnerKey) !== cancelGeneration) return;
        const stillLive =
          composerMountedRef.current && attachmentTargetKeyRef.current === queuedOwnerKey;
        if (stillLive) {
          submitComposerRef.current(dispatchMode, submissionIntent, { afterDictation: true });
          return;
        }
        if (!capturedDetachedSend || !capturedSendContext) return;
        if (hasPendingKeys(queuedOwnerKey)) {
          toastManager.add({
            type: "info",
            title: gt`Dictation wasn’t sent. Secure or remove the keys in the original draft, then send again.`,
          });
          return;
        }
        if (
          pendingDraftWork.has(queuedOwnerKey) ||
          countPreparingComposerImages(queuedOwnerKey) > 0
        ) {
          return;
        }
        const liveTarget = resolveLiveComposerDraftTarget(capturedDraftTarget);
        const latestDraft =
          liveTarget !== null
            ? useComposerDraftStore.getState().getComposerDraft(liveTarget)
            : null;
        submitComposerDraft({
          resolve: m,
          prompt: transcribedText,
          submissionTarget: capturedSubmissionTarget,
          event: undefined,
          onSend: (sendEvent) => {
            capturedDetachedSend(sendEvent, resolvedDispatchMode, submissionIntent, undefined, {
              prompt: transcribedText,
              sendContext: {
                ...capturedSendContext,
                ...(latestDraft
                  ? {
                      images: latestDraft.images,
                      files: latestDraft.files,
                      terminalContexts: latestDraft.terminalContexts,
                      previewAnnotations: latestDraft.previewAnnotations,
                      reviewComments: latestDraft.reviewComments,
                      threadContexts: latestDraft.threadContexts,
                      environmentContexts: latestDraft.environmentContexts,
                    }
                  : {}),
                prompt: transcribedText,
              },
            });
            return true;
          },
        });
      });
      return false;
    }
    if (
      (activePendingProgress?.isLastQuestion && otherQuestionVoiceActive) ||
      submissionBlocked ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      event?.preventDefault();
      return false;
    }
    if (composerSendHeld) {
      event?.preventDefault();
      return false;
    }
    // Sending now would leave a still-compressing image out of the answer, so wait for it.
    if (
      activeThreadId &&
      questionAttachmentTarget &&
      submitAfterPreparingImages(() => submitComposerRef.current(dispatchMode, submissionIntent))
    ) {
      event?.preventDefault();
      return false;
    }
    if (notifyIfDraftWorkPending(attachmentTargetKey, m)) {
      event?.preventDefault();
      return false;
    }
    if (
      options?.sendsQueuedMessage &&
      !activePendingProgress &&
      !isEditingQueuedMessage &&
      onSteerNextQueuedMessage()
    ) {
      return true;
    }
    if (
      options?.fromShortcut &&
      // Send-and-next shares Mod+Shift+Enter with the queue shortcut when sending needs a modifier,
      // and migrated non-Mac configs keep composer Mod+Enter after prepended Ctrl+Enter.
      ((submissionIntent === "next" &&
        (composerRequiresModifier(settings.sendShortcut, promptRef.current) ||
          (options.ctrlEnter === true && !isMacPlatform(navigator.platform)))) ||
        (submissionIntent === "alternate" &&
          (dispatchMode === "steer" ||
            (options.ctrlEnter === true && !isMacPlatform(navigator.platform))))) &&
      !activePendingProgress &&
      !isEditingQueuedMessage &&
      promptRef.current.trim().length === 0 &&
      !composerDraftHasUserContent(getComposerDraft(composerDraftTarget)) &&
      countPreparingComposerImages(attachmentTargetKey) === 0 &&
      onSteerNextQueuedMessage()
    ) {
      return true;
    }
    // An empty draft has nothing to send; Enter does what the Resume thread button does.
    if (showResumeAction && !activePendingProgress && promptRef.current.trim().length === 0) {
      event?.preventDefault();
      if (isSendBusy || environmentUnavailable !== null) return false;
      onResume();
      return true;
    }
    if (
      (pendingPastedContextReadsRef.current.get(composerDraftOperationKey(composerDraftTarget)) ??
        0) > 0
    ) {
      event?.preventDefault();
      toastManager.add({
        type: "info",
        title: "Still reading an attached text file.",
        description: "Send again once its attachment chip appears.",
      });
      return;
    }
    // An inline delegation is answered by the named target, so an
    // unresolvable one would fail the whole turn on the server. Say so here
    // and keep the draft editable instead of spending a turn to find out.
    const inlineDelegate = parseInlineDelegateTrigger(promptRef.current);
    if (inlineDelegate !== null) {
      const resolution = resolveResearchDirective(inlineDelegate.directive, delegateCandidates, []);
      if (!resolution.ok) {
        event?.preventDefault();
        toastManager.add({
          type: "error",
          title: `Cannot delegate to ${inlineDelegate.directive.raw}`,
          description: resolution.error,
        });
        return;
      }
    }

    const submission = submitComposerDraft({
      resolve: m,
      prompt: promptRef.current,
      submissionTarget,
      event,
      onSend: (sendEvent) => {
        providerInputRejectedRef.current = false;
        onSend(
          sendEvent,
          dispatchMode ??
            resolveComposerDispatchMode({
              running: phase === "running" || phase === "connecting",
              alternateModifier: false,
              activeTurnDefault: followUpBehavior,
              canSteer,
            }),
          options?.staysInThread ? "foreground" : submissionIntent,
        );
        return !providerInputRejectedRef.current;
      },
    });
    setComposerSubmissionError(submission.validationMessage);
    if (!submission.didDispatch) return false;
    onTypingGuardSend();
    if (shouldBlurMobileComposerOnSubmit()) {
      blurMobileComposerAfterSend();
    }
    return true;
  };
  const submitComposerStable = useStableCallback(submitComposer);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed submission handler to the asynchronous dictation completion
  useLayoutEffect(() => {
    submitComposerRef.current = (mode, intent, options) =>
      submitComposerStable(undefined, mode, intent, options);
  }, [submitComposerRef, submitComposerStable]);
  useDictationSubmissionShortcut({
    enabled: voiceInputActive && !speechInput.preparing,
    onKeyDown: (event) => {
      const intent = composerSubmissionIntentForKey({
        event,
        keybindings,
        context: getShortcutContext(event.target),
        isSoftwareKeyboardOpen,
        hasSoftwareKeyboard,
        isDraftThread: routeKind === "draft",
        isRunning: phase === "running" || phase === "connecting",
        sendShortcut: settings.sendShortcut,
        prompt: promptRef.current,
      });
      if (!intent) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      submitComposer(
        undefined,
        resolveComposerDispatchMode({
          running: phase === "running" || phase === "connecting",
          alternateModifier: intent === "alternate",
          canSteer,
          activeTurnDefault: followUpBehavior,
        }),
        intent === "next" && readSendAndNextChord(event).staysInThread ? "foreground" : intent,
      );
    },
  });
  const handleSubmitMessage = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const running = phase === "running" || phase === "connecting";
    const alternateModifier = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
    submitComposer(
      event,
      resolveComposerDispatchMode({
        running,
        alternateModifier,
        activeTurnDefault: followUpBehavior,
        canSteer,
      }),
      running && alternateModifier ? "alternate" : undefined,
    );
  };
  const handleSubmitMessageStable = useStableCallback(handleSubmitMessage);
  const submitCitationAndSend = () => {
    return (
      submitComposer(
        undefined,
        resolveComposerDispatchMode({
          running: phase === "running" || phase === "connecting",
          alternateModifier: false,
          activeTurnDefault: followUpBehavior,
          canSteer,
        }),
      ) === true
    );
  };
  const submitCitationAndSendStable = useStableCallback(submitCitationAndSend);
  // A question or approval took the editor while a citation comment was
  // unsaved. Keep the comment in the prompt that comes back afterward.
  const saveCitationDraftToPrompt = (
    replacedValue: string,
    savedValue: string,
    draftKey: string,
  ) => {
    const previousQuestion = committedQuestionVoiceDraftRef.current;
    if (previousQuestion && previousQuestion.draftKey === draftKey) {
      if (previousQuestion.draft.readStoredText() !== replacedValue) return;
      previousQuestion.draft.commitStoredText(savedValue);
      return;
    }
    if (draftKey !== composerDraftTargetKey) {
      // The editor's layout effect runs before this component's, so the ref still holds the thread being left.
      const previousTarget = committedComposerDraftTargetRef.current;
      if (composerTargetKey(previousTarget) !== draftKey) return;
      const live = resolveLiveComposerDraftTarget(previousTarget);
      if (live === null || readComposerDraftPrompt(live) !== replacedValue) return;
      setComposerDraftPrompt(live, savedValue);
      return;
    }
    if (replacedValue !== prompt) return;
    if (promptRef.current === replacedValue) promptRef.current = savedValue;
    setPrompt(savedValue);
  };
  const saveCitationDraftToPromptStable = useStableCallback(saveCitationDraftToPrompt);
  const compactThreadContext = () => {
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      compactDisabled ||
      noProviderAvailable ||
      activePendingApproval !== null ||
      pendingUserInputs.length > 0 ||
      phase === "running" ||
      isSendBusy ||
      isConnecting ||
      !activeThreadId
    ) {
      return;
    }
    onCompactContext();
  };
  const compactThreadContextStable = useStableCallback(compactThreadContext);
  const expandMobileComposer = () => {
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    if (mobileComposerExpandFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
    }
    if (mobileComposerExpandReleaseFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
    }
    mobileComposerExpandInFlightRef.current = true;
    setIsComposerFocused(true);
    mobileComposerExpandFrameRef.current = window.requestAnimationFrame(() => {
      mobileComposerExpandFrameRef.current = null;
      composerEditorRef.current?.focusAtEnd();
      mobileComposerExpandReleaseFrameRef.current = window.requestAnimationFrame(() => {
        mobileComposerExpandReleaseFrameRef.current = null;
        mobileComposerExpandInFlightRef.current = false;
      });
    });
  };
  const expandMobileComposerStable = useStableCallback(expandMobileComposer);

  const { suggestion: promptSuggestion, dismiss: dismissPromptSuggestion } = usePromptSuggestion(
    environmentId,
    activeThread,
    activeThreadRuns,
  );
  const freshSessionArmed = useFreshSessionArmed(scopedThreadKey(routeThreadRef));
  const offeredPromptSuggestion =
    phase !== "running" &&
    phase !== "disconnected" &&
    !isSendBusy &&
    !freshSessionArmed &&
    !voiceInputActive &&
    composerContextRecords.size === 0 &&
    !isComposerApprovalState &&
    !activePendingProgress &&
    !showPlanFollowUpPrompt &&
    !projectSelectionRequired &&
    !showProviderUnavailable
      ? promptSuggestion
      : null;

  const canRecallPromptHistory = useStableCallback(
    (targetKey: string, edge: "start" | "end") =>
      composerDraftTargetKey === targetKey &&
      pendingUserInputs.length === 0 &&
      composerImagesRef.current.length === 0 &&
      composerFilesRef.current.length === 0 &&
      composerTerminalContextsRef.current.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0 &&
      composerEditorRef.current?.isCaretOnVisualEdge(edge) === true,
  );

  const onComposerCommandKey = (key: string, event: KeyboardEvent, isTaskItem?: boolean) => {
    if (key === "Escape" && composerSendHeld && !event.isComposing) {
      cancelHeldSend();
      return true;
    }
    return composerCommandKeyHandler({
      keybindings,
      getShortcutContext,
      sendShortcut: settings.sendShortcut,
      composerRichTextEnabled: settings.composerRichTextEnabled,
      routeKind,
      phase,
      canSteer,
      followUpBehavior,
      isSoftwareKeyboardOpen,
      hasSoftwareKeyboard,
      isLiteralPendingAnswer,
      readPromptHistory,
      canRecallPromptHistory,
      pendingPromptHistoryRef,
      promptHistoryPositionRef,
      composerDraftTarget,
      promptRef,
      composerEditorRef,
      composerMenuItemsRef,
      activeComposerMenuItemRef,
      setComposerDraftPrompt,
      setComposerDraftThreadContexts,
      setComposerDraftEnvironmentContexts,
      setComposerCursor,
      setComposerTrigger,
      setComposerHighlightedItemId,
      dismissComposerTrigger,
      nudgeComposerMenuHighlight,
      onSelectComposerItem,
      resolveActiveComposerTrigger,
      readComposerSnapshot,
      applyPromptReplacement,
      submitComposer: (submitEvent, mode, intent) =>
        submitComposer(submitEvent, mode, intent, {
          fromShortcut: true,
          ctrlEnter:
            event.key === "Enter" &&
            event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            !event.altKey,
          ...(intent === "next" ? readSendAndNextChord(event) : {}),
        }),
      promptSuggestion: offeredPromptSuggestion,
      dismissPromptSuggestion,
      toggleInteractionMode: planModeUiEnabled ? toggleInteractionMode : null,
    })(key, event, isTaskItem);
  };

  const {
    stashQueue,
    isStashMenuOpen,
    closeStashMenu,
    stashPulseKey,
    restoreStashEntryStable,
    deleteStashEntryStable,
    toggleStashMenuStable,
  } = useComposerStash({
    environmentId,
    linkedEnvironments,
    composerDraftTarget,
    promptRef,
    readAttachmentDraft: () => ({
      images: composerImagesRef.current,
      files: composerFilesRef.current,
    }),
    readTerminalContexts: () => composerTerminalContextsRef.current,
    routeThreadRef,
    projectSelectionRequired,
    pendingUserInputs,
    activePendingProgress,
    prompt,
    composerMenuOpen,
    isComposerCollapsedMobile,
    composerPreviewAnnotations,
    composerReviewComments,
    composerThreadContexts,
    attachmentTargetKey,
    hasPendingKeys: keys.length > 0,
    isComposerDraftTargetOpen: (key) =>
      composerMountedRef.current && composerDraftTargetKeyRef.current === key,
    composerEditorRef,
    isRevertingCheckpoint: () => isRevertingCheckpointRef.current,
    pendingThreadImportsRef,
    setComposerCursor,
    setComposerTrigger,
    importContextRecords,
    expandMobileComposer: expandMobileComposerStable,
    editingQueuedMessage:
      activeEditingQueuedAttachments !== null && onMoveEditingQueuedMessageToStash
        ? {
            canMoveToStash: canMoveEditingQueuedMessageToStash === true,
            onMovedToStash: onMoveEditingQueuedMessageToStash,
          }
        : null,
  });
  const toggleTasksDrawer = () => {
    setIsTasksDrawerOpen((open) => !open);
  };
  const toggleTasksDrawerStable = useStableCallback(toggleTasksDrawer);
  const hasBlockingComposerTopDrawer = pendingUserInputs.length > 0;
  // An open question owns the space above the composer. Only a machine problem,
  // which is why an answer could not go through, stays beside it.
  const replyTo = composerDraft?.replyTo ?? null;
  // A send waits for compressing images, so they count as attached.
  const holdsNoAttachedContext =
    composerImages.length + composerFiles.length + allPreparingComposerImages.length === 0 &&
    composerSendState.sendableTerminalContexts.length === 0 &&
    composerPreviewAnnotations.length === 0 &&
    composerReviewComments.length === 0 &&
    composerThreadContexts.length === 0 &&
    composerEnvironmentContexts.length === 0;
  const codexFeedbackOffered = selectedProvider === "codex" && multipleModelSelections === null;
  const commandRunsLocally = composerRunsDraftLocally({
    text: prompt,
    commandText: composerSendState.trimmedPrompt,
    holdsOnlyText: holdsNoAttachedContext && replyTo === null,
    sideChat: props.sideChatAvailable === true || (props.sideChatDisabledReason ?? null) !== null,
    usageLimits:
      props.onUsageLimitsCommand !== undefined && !composerDraftHasNonPromptContent(composerDraft),
    codexFeedback: codexFeedbackOffered,
    fork:
      !isEditingQueuedMessage &&
      pendingApprovals.length === 0 &&
      incomingPendingUserInputs.length === 0 &&
      !composerDraftHasNonPromptContent(composerDraft),
    freshSession: props.onFreshSession !== undefined,
  });
  // `/feedback` runs with a pending reply too, which then stays in the bar.
  const feedbackRunsLocally =
    codexFeedbackOffered &&
    holdsNoAttachedContext &&
    parseCodexFeedbackCommand(composerSendState.trimmedPrompt) !== null;
  const draftRunsLocally = commandRunsLocally || feedbackRunsLocally;
  const replyBannerItems: readonly ComposerBannerStackItem[] = replyTo
    ? [
        {
          id: "reply-to",
          variant: "default",
          icon: <ReplyIcon />,
          title: replyTo.subagents
            ? gt`Replying to ${{ titles: replyTo.subagents.map((subagent) => subagent.title).join(", ") }}`
            : gt({ context: "banner title; the message being replied to follows" })`Replying to`,
          description: (
            <button
              type="button"
              className="cursor-pointer hover:text-foreground"
              onClick={() => {
                const { citation } = replyTo;
                const source = readThreadShell(
                  scopeThreadRef(citation.environmentId, citation.threadId),
                );
                openAssistantCitation(navigate, citation, sideChatParentId(source));
              }}
            >
              {assistantCitationLabel(replyTo.citation)}
            </button>
          ),
          dismissLabel: gt`Cancel reply`,
          ...(!speechInput.freezesEditor && {
            onDismiss: () => setComposerDraftReplyTo(composerDraftTarget, null),
          }),
        },
      ]
    : [];
  const bannerItems: readonly ComposerBannerStackItem[] =
    runtimeModeCeilingDenial === undefined || activePendingProgress
      ? [...props.bannerItems, ...replyBannerItems]
      : [
          ...props.bannerItems,
          ...replyBannerItems,
          {
            id: "managed-runtime-mode",
            variant: "warning",
            icon: <BuildingIcon />,
            title: runtimeModeCeilingDenial,
            ...(runtimeModeCeilingFallback === undefined
              ? {}
              : {
                  actions: (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => handleRuntimeModeChange(runtimeModeCeilingFallback)}
                    >
                      <T>
                        Switch to{" "}
                        <Var>{m(runtimeModeConfig[runtimeModeCeilingFallback].label)}</Var>
                      </T>
                    </Button>
                  ),
                }),
          },
        ];
  const shelfItems = hasBlockingComposerTopDrawer
    ? bannerItems.filter(
        (item) =>
          item.id === HELD_COMPOSER_SEND_BANNER_ID ||
          ((item.group === "environment" || item.group === undefined) &&
            (item.variant === "error" || item.variant === "warning")),
      )
    : bannerItems;

  const hasBannerItems = shelfItems.length > 0;
  const showInlineTasksBadge =
    activeTasksProgress !== null &&
    activeTaskSteps !== null &&
    !isTasksDrawerOpen &&
    !hasBlockingComposerTopDrawer &&
    (hasBannerItems || showComposerTopDrawer || isComposerCollapsedMobile);
  const inlineTasksBadge = showInlineTasksBadge ? (
    <ComposerTasksBadge
      expanded={false}
      onToggle={toggleTasksDrawerStable}
      placement="inline"
      progress={activeTasksProgress}
      steps={activeTaskSteps}
    />
  ) : null;
  const composerControlsCollapsed = isComposerCollapsedMobile;
  const showInlineRestingControls = composerControlsCollapsed && restingControlsHost === null;
  const composerControlsVisibleInStrip =
    composerControlsCollapsed && restingControlsHost !== null && restingControlsVisible;
  const composerControlsHidden = composerControlsCollapsed && !restingControlsVisible;
  // Popovers and menus stack above app modals, so one left open would cover Settings or Usage.
  const composerMenusClosed = composerControlsHidden || hiddenThread || speechInput.freezesEditor;
  if (composerMenusClosed && isComposerModelPickerOpen) {
    setIsComposerModelPickerOpen(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retained resting-control visibility publication to the parent layout; moving it requires shared layout ownership.
  useLayoutEffect(() => {
    onRestingControlsVisibilityChange(composerControlsVisibleInStrip);
  }, [composerControlsVisibleInStrip, onRestingControlsVisibilityChange]);
  const collapsedComposerImagePreviews =
    standaloneComposerImages.length > 0 ? (
      <ComposerRestingImagePreviews
        images={standaloneComposerImages}
        allImages={composerImages}
        resolvedTheme={resolvedTheme}
        onExpandImage={onExpandImage}
        onCopySnapshot={copyComposerSnapshotStable}
        onSaveImageEdit={saveComposerImageEditStable}
        onShowMore={expandMobileComposer}
      />
    ) : null;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const composerMainSurfaceRef = useComposerRestingTransition(
    composerControlsCollapsed,
    restingComposerControlsRef,
    onComposerOverlayHeightChange,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const composerControls = showProviderUnavailable ? (
    <ComposerControl
      type="button"
      disabled={!providerSetupInstanceId}
      onClick={() => {
        if (providerSetupInstanceId) {
          onOpenProviderSetup(providerSetupInstanceId);
        }
      }}
      data-chat-provider-unavailable="true"
      className="shrink-0"
    >
      <CircleAlertIcon className="size-4" />
      {providerSetupInstanceId ? "Open provider settings" : "No provider available"}
    </ComposerControl>
  ) : (
    <>
      {composerControlsCollapsed &&
      restingControlsHost !== null &&
      restingControlsHaveLeadingContext ? (
        <ComposerControlSeparator
          size="xs"
          className="@max-[400px]/composer-surface:hidden"
          data-resting-controls-separator="true"
        />
      ) : null}
      <ProviderModelPicker
        environmentId={environmentId}
        compact={false}
        isComposerOwned
        disabled={providerCatalogPending || isSendBusy}
        {...(canAddProvider ? { onAddProvider: openAddProvider } : {})}
        {...(routeKind === "draft" && supportsMultipleModels
          ? {
              ...(multipleModelSelections !== null
                ? { selectedModels: multipleModelSelections }
                : {}),
              onToggleModel: (instanceId: ProviderInstanceId, model: string) => {
                const current = multipleModelSelections ?? [selectedModelSelection];
                const matchesModel = (selection: ModelSelection) => {
                  if (selection.instanceId !== instanceId) return false;
                  const entry = providerInstanceEntries.find(
                    (entry) => entry.instanceId === selection.instanceId,
                  );
                  const resolvedModel = resolveModelPickerSelectedModel({
                    driverKind: entry?.driverKind,
                    model: selection.model,
                    options: modelOptionsByInstance.get(selection.instanceId) ?? [],
                  });
                  return (resolvedModel?.slug ?? selection.model) === model;
                };
                const exists = current.some(matchesModel);
                const next = exists
                  ? current.filter((selection) => !matchesModel(selection))
                  : [...current, createModelSelection(instanceId, model)];
                if (next.length > 1) {
                  changeMultipleModelSelections(next);
                } else {
                  changeMultipleModelSelections(null);
                  const remaining = next[0] ?? selectedModelSelection;
                  onProviderModelSelect(remaining.instanceId, remaining.model, {
                    focusComposer: false,
                  });
                }
              },
            }
          : {})}
        activeInstanceId={
          providerCatalogPending
            ? (activeThreadModelSelection?.instanceId ?? selectedInstanceId)
            : selectedInstanceId
        }
        model={
          providerCatalogPending
            ? (activeThreadModelSelection?.model ?? selectedModelForPickerWithCustomFallback)
            : selectedModelForPickerWithCustomFallback
        }
        lockedProvider={lockedProvider}
        lockedContinuationGroupKey={lockedContinuationGroupKey}
        instanceEntries={providerInstanceEntries}
        keybindings={keybindings}
        modelOptionsByInstance={modelOptionsByInstance}
        size={composerControlsCollapsed ? "xs" : "sm"}
        triggerClassName={
          composerControlsCollapsed
            ? cn(
                "min-w-13 shrink text-xs!",
                !showInlineRestingControls &&
                  "@max-[640px]/composer-surface:[&_[data-chat-provider-model-picker-label]]:w-0 @max-[640px]/composer-surface:[&_[data-chat-provider-model-picker-label]]:flex-none",
              )
            : "-ms-2.5 min-w-13"
        }
        terminalOpen={terminalOpen}
        open={isComposerModelPickerOpen}
        instanceIndicatorBackground={
          composerControlsCollapsed
            ? "color-mix(in srgb, var(--chat-composer-glass-surface) var(--glass-opacity), transparent)"
            : "var(--contrast-input)"
        }
        {...(composerProviderState.modelPickerIconClassName || composerControlsCollapsed
          ? {
              activeProviderIconClassName: cn(
                composerProviderState.modelPickerIconClassName,
                composerControlsCollapsed &&
                  "fill-muted-foreground/70! text-muted-foreground/70! [&_path]:fill-muted-foreground/70! [&_rect]:fill-muted-foreground/70! [&_[data-icon-detail]]:fill-transparent! [&[data-provider-package-icon]]:opacity-70 [&[data-provider-package-icon]_path:not([data-icon-detail])]:fill-muted-foreground!",
              ),
            }
          : {})}
        onOpenChange={setIsComposerModelPickerOpen}
        getModelDisabledReason={getModelDisabledReason}
        allowCrossProviderSelection={routeKind === "server"}
        onInstanceModelChange={selectInstanceModel}
        onOpenProviderSetup={onOpenProviderSetup}
      />

      <span className="inline-flex shrink-0 items-center gap-1" data-resting-fixed-control="true">
        <ComposerSessionSkillsControl
          environmentId={environmentId}
          threadId={routeThreadRef.threadId}
          globalNames={settings.skills.enabledByDefault}
          enabledByThread={settings.skills.enabledByThread}
          inventoryEntries={environmentSkillEntries}
          inventoryState="ready"
          open={isSessionSkillsOpen}
          onOpenChange={setIsSessionSkillsOpen}
        />

        <RuntimeModeLimitsTargetContext value={runtimeModeLimitsFor}>
          <CompactComposerControlsMenu
            compact
            interactionMode={interactionMode}
            runtimeMode={compatibleRuntimeMode}
            runtimeModeOptions={compatibleRuntimeModeOptions}
            pipelineTargetPolicy={settings.pipelineTargetPolicy}
            isResearchMode={isResearchMode}
            canStartResearch={canStartResearch}
            researchScenarios={researchScenarios}
            activeResearchScenario={activeResearchScenario}
            showInteractionModeToggle={planModeUiEnabled}
            traitsMenuContent={providerTraitsMenuContent}
            onToggleInteractionMode={toggleInteractionMode}
            onRuntimeModeChange={handleRuntimeModeChange}
            onPipelineTargetPolicyChange={onPipelineTargetPolicyChange}
            onSelectResearchScenario={selectResearchScenarioStable}
            devPipelines={devPipelines}
            activeDevPipeline={activeDevPipeline}
            onSelectDevPipeline={selectDevPipelineStable}
          />
        </RuntimeModeLimitsTargetContext>

        {providerTraitsPicker}
      </span>
    </>
  );
  const showTasksTab =
    !hasBannerItems &&
    !showComposerTopDrawer &&
    !isTasksDrawerOpen &&
    !isComposerCollapsedMobile &&
    activeTasksProgress !== null &&
    activeTaskSteps !== null &&
    activeTasksProgress.totalSteps > 0;
  const activityStackContent = hasBannerItems ? (
    !hasBlockingComposerTopDrawer && activeTasksProgress && activeTaskSteps ? (
      <ComposerTasksContent
        expanded={isTasksDrawerOpen}
        onToggle={toggleTasksDrawerStable}
        progress={activeTasksProgress}
        steps={activeTaskSteps}
      />
    ) : null
  ) : null;
  const activityStackItem: ComposerBannerStackContent | null = activityStackContent
    ? {
        id: "composer-activity",
        variant: "default",
        priority: "activity",
        content: activityStackContent,
      }
    : null;
  const bannerStackItems = activityStackItem ? [activityStackItem, ...shelfItems] : shelfItems;
  const [tasksDrawerThreadId, setTasksDrawerThreadId] = useState(activeThreadId);
  if (
    isTasksDrawerOpen &&
    (activeTasksProgress === null ||
      activeTaskSteps === null ||
      hasBlockingComposerTopDrawer ||
      tasksDrawerThreadId !== activeThreadId)
  ) {
    setIsTasksDrawerOpen(false);
  }
  if (tasksDrawerThreadId !== activeThreadId) setTasksDrawerThreadId(activeThreadId);

  const insertAttachmentReferences = (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: { start: number; end: number },
    pendingInsertion?: ComposerAttachmentInsertion,
    focus = true,
  ): boolean => {
    if (references.length === 0) return false;
    // Question answers carry attachments beside the answer, never as chips. Falling back to
    // the thread prompt here would hide the file behind a reference the question never shows.
    if (questionAttachmentTarget) return false;
    return insertAttachmentReferencesForDraft({
      target: composerDraftTarget,
      liveAttachmentTargetKey: attachmentTargetKeyRef.current,
      references,
      insertReferences: () => {
        if (pendingInsertion?.insert(references)) return true;
        if (selection) {
          const edit = inlineContextReferenceReplacement(promptRef.current, selection, references);
          return applyPromptReplacementStable(edit.start, edit.end, edit.text, {
            focusEditorAfterReplace: focus,
          });
        }
        const text = references.map(formatInlineContextReference).join(" ");
        const inserted = insertComposerTextStable(`${text} `, "cursor", {
          ensureLeadingBoundary: true,
          focus,
        });
        if (!inserted) {
          setPrompt(ensureInlineContextReferences(promptRef.current, references));
        }
        return true;
      },
    });
  };

  const acceptsComposerText =
    !activePendingIsResponding &&
    !isChoiceOnlyPendingQuestion &&
    (pendingUserInputs.length === 0 || Boolean(activePendingProgress?.activeQuestion)) &&
    !projectSelectionRequired;
  const canInsertComposerText = acceptsComposerText && !speechInput.freezesEditor;

  const readLiveComposerSelection = (): { start: number; end: number } => {
    const prompt = promptRef.current;
    const editorSnapshot = composerEditorRef.current?.readSnapshot();
    if (editorSnapshot) {
      if (editorSnapshot.value === prompt) {
        return (
          composerEditorRef.current?.readSelectionRange() ?? {
            start: editorSnapshot.expandedCursor,
            end: editorSnapshot.expandedCursor,
          }
        );
      }
      const pending = pendingPromptCursorRef.current;
      const cursor =
        pending?.targetKey === attachmentTargetKeyRef.current && pending.prompt === prompt
          ? pending.expandedCursor
          : prompt.length;
      return { start: cursor, end: cursor };
    }
    const cursor = readComposerSnapshot().expandedCursor;
    return { start: cursor, end: cursor };
  };

  const insertComposerText = (
    text: string,
    /** A number is an expanded prompt offset. */
    position: "cursor" | "end" | number,
    options?: {
      ensureLeadingBoundary?: boolean;
      citationCommentAnchor?: AssistantCitationSourceAnchor;
      reservedDraftKey?: string;
      clipboardPaste?: PastedComposerClipboard;
      focus?: boolean;
    },
  ): boolean => {
    if (
      text.length === 0 ||
      !acceptsComposerText ||
      (speechInput.freezesEditor && options?.reservedDraftKey !== attachmentTargetKey) ||
      (options?.citationCommentAnchor && !composerEditorRef.current)
    ) {
      return false;
    }
    if (options?.clipboardPaste) {
      text = importPastedComposerText(options.clipboardPaste, importContextFragment);
    }
    const prompt = promptRef.current;
    const cursor =
      position === "cursor"
        ? readLiveComposerSelection().start
        : position === "end"
          ? prompt.length
          : position;
    const boundary = options?.ensureLeadingBoundary ? leadingBoundary(prompt, cursor) : "";
    const rangeEnd = extendReplacementRangeForTrailingSpace(prompt, cursor, text);
    return applyPromptReplacement(
      cursor,
      rangeEnd,
      `${boundary}${text}`,
      options?.citationCommentAnchor
        ? {
            citationComment: {
              start: cursor + boundary.length,
              sourceAnchor: options.citationCommentAnchor,
              insertedSpaces: { before: boundary !== "", after: rangeEnd === cursor },
            },
            focusEditorAfterReplace: false,
          }
        : options?.focus === false
          ? { focusEditorAfterReplace: false }
          : undefined,
    );
  };
  const insertComposerTextStable = useStableCallback(insertComposerText);

  const insertComposerTextAtEnd = (
    text: string,
    options?: Parameters<typeof insertComposerText>[2],
  ): boolean => {
    const inserted = insertComposerText(text, "end", options);
    if (inserted && isComposerCollapsedMobile) {
      // The expanded editor is hidden at phone widths, so its scheduled
      // focus cannot expand the composer by itself. Reveal it before the
      // focus frame runs to preserve type-to-focus and external inserts.
      expandMobileComposer();
    }
    return inserted;
  };
  const insertComposerTextAtEndStable = useStableCallback(insertComposerTextAtEnd);

  const resolveFolderTarget = (trustSavedLoopback = true) =>
    folderDropTarget({
      trustSavedLoopback,
      localEnvironmentDisabled: isLocalEnvironmentDisabled(),
      environmentId,
      primaryEnvironmentId,
      hostEnvironmentId: readHostEnvironmentId(),
      connection: readPreparedConnection(environmentId),
      isDesktopRenderer: window.desktopBridge !== undefined,
      primaryRunsInWsl:
        window.desktopBridge
          ?.getLocalEnvironmentBootstraps()
          .some(
            (bootstrap) =>
              bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID &&
              typeof bootstrap.runningDistro === "string",
          ) === true,
    });

  const resolveBackendPath = async (
    path: string,
    target: FolderDropTarget,
  ): Promise<string | null> => {
    if (typeof target === "string") return path;
    const converted = await window.desktopBridge
      ?.toLocalBackendPath(target.wslBackendId, path)
      .catch(() => null);
    return typeof converted === "string" && converted.length > 0 ? converted : null;
  };

  const canUseLocalFileFallback = (target: FolderDropTarget = resolveFolderTarget()) =>
    canFallbackLocalFileToPath({
      runtimeMode: compatibleRuntimeMode,
      runtimeModeCeilingDenial,
      runtimeModeLimits,
      // Writing to customAnswer clears selected options and is ignored when selections are required.
      canInsertComposerText:
        acceptsComposerText &&
        (activePendingProgress?.selectedOptionValues.length ?? 0) === 0 &&
        !requiresSelections,
      target,
    });

  const createLocalFileFallbackPathResolver = () => {
    if (!canUseLocalFileFallback()) return null;
    const sharesDisk = resolveFolderTarget(false) !== "remote";
    return (file: File, replacesUpload: boolean) =>
      replacesUpload && !sharesDisk
        ? null
        : resolveLocalFilePath(file, window.desktopBridge?.getPathForFile);
  };

  const commitLocalFileFallbackPaths = (
    paths: ReadonlyArray<string>,
    options: {
      readonly originTargetKey: string;
      readonly selection?: { start: number; end: number };
      readonly focus?: boolean;
    },
    verifiedTarget?: FolderDropTarget,
  ): boolean => {
    if (
      paths.length === 0 ||
      !composerMountedRef.current ||
      attachmentTargetKeyRef.current !== options.originTargetKey ||
      !canUseLocalFileFallback(verifiedTarget)
    ) {
      return false;
    }
    const text = `${paths
      .map((path) => (isLiteralPendingAnswer ? path : serializeComposerFileLink(path)))
      .join(" ")} `;
    const prompt = promptRef.current;
    const selection = options.selection ?? readLiveComposerSelection();
    const inserted = applyPromptReplacementStable(
      selection.start,
      extendReplacementRangeForTrailingSpace(prompt, selection.end, text),
      `${leadingBoundary(prompt, selection.start)}${text}`,
      options.focus === false ? { focusEditorAfterReplace: false } : undefined,
    );
    if (inserted && isComposerCollapsedMobile) expandMobileComposer();
    return inserted;
  };
  const commitLocalFileFallbackPathsStable = useStableCallback(commitLocalFileFallbackPaths);

  const insertLocalFileFallbackPaths = async (
    entries: ReadonlyArray<LocalFilePathFallbackEntry>,
    options: {
      readonly originTargetKey: string;
      readonly selection?: { start: number; end: number };
      readonly focus?: boolean;
    },
  ) => {
    // The editor now shows another draft, so no path goes in. A file that can upload still
    // belongs to the draft it was added to.
    const draftLeft = {
      insertedCount: 0,
      failedEntries: entries.filter((entry) => entry.file !== undefined),
      draftLeft: true,
    };
    if (!composerMountedRef.current || attachmentTargetKeyRef.current !== options.originTargetKey) {
      return draftLeft;
    }
    if (entries.length === 0) return { insertedCount: 0, failedEntries: [] };
    const target = resolveFolderTarget();
    if (!canUseLocalFileFallback(target)) {
      return { insertedCount: 0, failedEntries: entries };
    }
    const promptBeforeConvert = promptRef.current;
    const initialSelection = options.selection ?? readLiveComposerSelection();
    if (typeof target === "string") {
      const inserted = commitLocalFileFallbackPaths(
        entries.map((entry) => entry.path),
        {
          originTargetKey: options.originTargetKey,
          selection: initialSelection,
          ...(options.focus === undefined ? {} : { focus: options.focus }),
        },
        target,
      );
      return inserted
        ? { insertedCount: entries.length, failedEntries: [] }
        : { insertedCount: 0, failedEntries: entries };
    }
    cancelHeldComposerSend(options.originTargetKey);
    const converted = await Promise.all(
      entries.map((entry) => resolveBackendPath(entry.path, target)),
    );
    if (!composerMountedRef.current || attachmentTargetKeyRef.current !== options.originTargetKey) {
      return draftLeft;
    }
    const paths = converted.filter((path): path is string => path !== null);
    const failedEntries = entries.filter((_, index) => converted[index] === null);
    if (paths.length === 0) return { insertedCount: 0, failedEntries };
    const selection = promptRef.current === promptBeforeConvert ? initialSelection : undefined;
    const inserted = commitLocalFileFallbackPathsStable(paths, {
      originTargetKey: options.originTargetKey,
      ...(selection === undefined ? {} : { selection }),
      ...(options.focus === undefined ? {} : { focus: options.focus }),
    });
    return inserted
      ? { insertedCount: paths.length, failedEntries }
      : { insertedCount: 0, failedEntries: entries };
  };
  const insertLocalFileFallbackPathsStable = useStableCallback(insertLocalFileFallbackPaths);

  const addComposerTextFiles = async (files: File[]): Promise<number> => {
    if (files.length === 0) return 0;
    const targetKey = composerDraftOperationKey(composerDraftTarget);
    const pending = pendingPastedContextReadsRef.current.get(targetKey) ?? 0;
    const available = Math.max(
      0,
      PASTED_CONTEXT_MAX_COUNT - composerPastedContextsRef.current.length - pending,
    );
    const reserved = Math.min(files.length, available);
    if (reserved > 0) {
      pendingPastedContextReadsRef.current.set(targetKey, pending + reserved);
    }
    const completeOperation = async () => {
      const result = await readPastedContextFiles(files.map(readableTextFile), available);
      if (result.contexts.length > 0) {
        addComposerDraftPastedContexts(composerDraftTarget, result.contexts);
      }
      if (result.rejectedNames.length > 0 || result.skippedCount > 0) {
        const reasons = [
          ...(result.rejectedNames.length > 0
            ? [`Could not read: ${result.rejectedNames.join(", ")}.`]
            : []),
          ...(result.skippedCount > 0
            ? [
                `${result.skippedCount} file${result.skippedCount === 1 ? " was" : "s were"} skipped at the ${PASTED_CONTEXT_MAX_COUNT}-attachment limit.`,
              ]
            : []),
        ];
        setThreadError(activeThreadId, reasons.join(" "));
      }
      return result.contexts.length;
    };
    return await completeOperation().finally(() => {
      const remaining = (pendingPastedContextReadsRef.current.get(targetKey) ?? 0) - reserved;
      if (remaining > 0) pendingPastedContextReadsRef.current.set(targetKey, remaining);
      else pendingPastedContextReadsRef.current.delete(targetKey);
    });
  };

  const intake = useComposerAttachmentIntake({
    activeThreadId,
    activePendingProgress,
    activePendingIsResponding,
    pendingUserInputs,
    supportsQuestionAttachments,
    isLiteralPendingAnswer,
    projectSelectionRequired,
    questionAttachmentTarget,
    attachmentTargetKey,
    attachmentDraftTarget,
    fileStagingLimit,
    indirectUploadRoute,
    existingAttachmentNames: activeEditingQueuedAttachments?.map(
      ({ attachment }) => attachment.name,
    ),
    promptRef,
    composerImagesRef,
    composerFilesRef,
    composerEditorRef,
    isRevertingCheckpointRef,
    setThreadError,
    countReservedAttachments,
    addComposerImage,
    addComposerImagesToDraft,
    addComposerFilesToDraft,
    removeComposerImageFromDraft,
    insertAttachmentReferences,
    createLocalFileFallbackPathResolver,
    insertLocalFileFallbackPaths: insertLocalFileFallbackPathsStable,
  });
  const { removeComposerImage } = intake;

  const stageComposerAttachments: typeof intake.stageComposerAttachments = async (
    files,
    options,
  ) => {
    if (!activeThreadId || files.length === 0 || isRevertingCheckpointRef.current)
      return { inserted: false, staged: 0 };
    let readingTexts: Promise<number> | null = null;
    // Text documents that fit a pasted context become one; larger ones and native
    // question attachments stay on the file-attachment path. A file's byte size is
    // never below its character count, so the size check never admits too much text.
    if (pendingUserInputs.length === 0) {
      const fitsPastedContext = (file: File) =>
        isTextLikeFile(file) && file.size <= PASTED_CONTEXT_MAX_CHARS;
      const textFiles = files.filter(fitsPastedContext);
      if (textFiles.length > 0) {
        readingTexts = addComposerTextFiles(textFiles);
        files = files.filter((file) => !fitsPastedContext(file));
        if (files.length === 0) return { inserted: true, staged: await readingTexts };
      }
    }
    const result = await intake.stageComposerAttachments(files, options);
    return { inserted: result.inserted, staged: result.staged + ((await readingTexts) ?? 0) };
  };
  const addComposerAttachments: typeof intake.addComposerAttachments = async (files, options) =>
    (await stageComposerAttachments(files, options)).inserted;

  const reportVoiceError = (description: string) => {
    toastManager.add(
      stackedThreadToast({ type: "error", title: "Voice conversation", description }),
    );
  };
  const reportVoiceErrorStable = useStableCallback(reportVoiceError);
  const submitVoiceTranscript = (transcript: string) => {
    if (promptRef.current.trim()) {
      reportVoiceError("Send or clear the current draft before starting a voice turn.");
      return false;
    }
    promptRef.current = transcript;
    setComposerDraftPrompt(composerDraftTarget, transcript);
    composerRef.current?.resetCursorState({ prompt: transcript, cursor: transcript.length });
    onSend();
    return true;
  };
  const submitVoiceTranscriptStable = useStableCallback(submitVoiceTranscript);
  const voiceConversation = useVoiceConversation({
    threadRef: routeKind === "server" ? routeThreadRef : null,
    onTranscript: submitVoiceTranscriptStable,
    onError: reportVoiceErrorStable,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the imperative composer send handle current with committed pasted context.
  useEffect(() => {
    composerPastedContextsRef.current = composerPastedContexts;
  }, [composerPastedContexts, composerPastedContextsRef]);
  const foldPastedText: typeof intake.foldPastedText = (
    plainText,
    bypassAutoAttachment,
    selectionOverride,
  ) => {
    if (isLiteralPendingAnswer) return false;
    const targetKey = composerDraftOperationKey(composerDraftTarget);
    if (
      !bypassAutoAttachment &&
      pendingUserInputs.length === 0 &&
      !isRevertingCheckpointRef.current &&
      shouldConvertPasteToContext({
        textLength: plainText.length,
        existingContextCount: composerPastedContextsRef.current.length,
        pendingContextCount: pendingPastedContextReadsRef.current.get(targetKey) ?? 0,
      })
    ) {
      addComposerDraftPastedContexts(composerDraftTarget, [
        makePastedContext({
          name: pastedTextLabel(plainText),
          content: plainText,
          fromFile: false,
        }),
      ]);
      return true;
    }
    return intake.foldPastedText(plainText, bypassAutoAttachment, selectionOverride);
  };

  const insertComposerFolders = async (
    folders: readonly { readonly name: string; readonly path: string | null }[],
    target: FolderDropTarget,
    draftKey: string,
  ) => {
    let insertedCount = 0;
    cancelHeldComposerSend(draftKey);
    for (const folder of folders) {
      const path = folder.path === null ? null : await resolveBackendPath(folder.path, target);
      // ChatView is reused across threads, so a slow conversion must not land in the next draft.
      if (!composerMountedRef.current || attachmentTargetKeyRef.current !== draftKey) return false;
      if (path === null) {
        toastManager.add({
          type: "error",
          title: gt`Couldn't get the path of "${{ name: folder.name }}"`,
          description: gt`Type the folder path with @ instead.`,
        });
        continue;
      }
      const inserted = insertComposerTextAtEndStable(`${serializeComposerFileLink(path)} `, {
        ensureLeadingBoundary: true,
        reservedDraftKey: draftKey,
      });
      if (!inserted) {
        toastManager.add({
          type: "error",
          title: gt`Unable to add folder`,
          description: gt`The composer is busy; try again once it is ready.`,
        });
        break;
      }
      insertedCount += 1;
    }
    // An insert focuses the editor next frame; focusing now would write the old prompt back.
    if (insertedCount === 0) focusComposer();
    return insertedCount === folders.length;
  };

  const addFolderPaths = useStableCallback(
    (
      folders: readonly { readonly name: string; readonly path: string | null }[],
      target: FolderDropTarget,
      draftKey: string,
    ) => {
      if (speechInput.freezesEditor || attachmentTargetKeyRef.current !== draftKey) return;
      // Hold send until every conversion lands, or the folder misses the message.
      void pendingDraftWork.stageAttachment(draftKey, () =>
        insertComposerFolders(folders, target, draftKey).catch(() => false),
      );
    },
  );

  const addComposerFolders = (folders: File[]) => {
    if (speechInput.freezesEditor) return;
    const target = resolveFolderTarget();
    if (target === "remote") {
      toastManager.add({
        type: "error",
        title: gt`Folders can only be referenced on a server running on this computer`,
      });
      return;
    }
    const getPathForFile = window.desktopBridge?.getPathForFile;
    addFolderPaths(
      folders.map((folder) => ({
        name: folder.name,
        path: resolveLocalFilePath(folder, getPathForFile),
      })),
      target,
      attachmentTargetKeyRef.current,
    );
  };
  const addComposerFoldersStable = useStableCallback(addComposerFolders);

  // A synchronous IPC read on desktop; the setting only changes with a restart, so read it once.
  const [localEnvironmentDisabledAtMount] = useState(isLocalEnvironmentDisabled);
  const pickFolder = window.desktopBridge?.pickFolder;
  // The picker returns a path on this computer, so it is offered under the same rule as dropped
  // folders. It refuses to open while the local environment is off, even for a loopback server.
  const canPickLocalFolder =
    pickFolder !== undefined &&
    !localEnvironmentDisabledAtMount &&
    folderDropTarget({
      localEnvironmentDisabled: localEnvironmentDisabledAtMount,
      environmentId,
      primaryEnvironmentId,
      connection: preparedConnection,
      isDesktopRenderer: true,
      // Only "remote" or not matters here; WSL conversion is decided when a folder is picked.
      primaryRunsInWsl: false,
    }) !== "remote";
  const pickComposerFolder = async () => {
    const target = resolveFolderTarget();
    if (!pickFolder || target === "remote") return;
    const draftKey = attachmentTargetKeyRef.current;
    // gitCwd is a path on the backend; it only names a folder here when no WSL conversion applies.
    const initialPath = target === "local" ? gitCwd : null;
    const path = await pickFolder(initialPath ? { initialPath } : undefined).catch(() => {
      toastManager.add({ type: "error", title: gt`Couldn't open the folder picker` });
      return null;
    });
    if (path === null) return;
    addFolderPaths([{ name: path, path }], target, draftKey);
  };
  const pickComposerFolderStable = useStableCallback(pickComposerFolder);

  const offerToStorePastedSecret = (
    clipboard: PastedComposerClipboard,
    data: DataTransfer,
    selection: { readonly start: number; readonly end: number } | null,
  ): boolean => {
    const paste = detectPastedSecrets(readPastedPlainText(data), clipboard.text);
    if (!paste) return false;
    const [first] = paste.secrets;
    if (
      canOperateThread &&
      first &&
      paste.secrets.length === 1 &&
      !paste.text &&
      fillPendingSecretRequest(
        environmentId,
        activeThreadId ?? routeThreadRef.threadId,
        first.value,
      )
    ) {
      return true;
    }
    if (!canStorePastedSecrets) return false;
    setPendingKeys(
      (current) => appendPendingKeys(current, paste.secrets),
      requiresSelections ? composerDraftTargetKey : attachmentTargetKey,
    );
    if (requiresSelections) {
      toastManager.add({
        type: "info",
        title: gt`This answer requires a selection. Review the pasted keys in your draft after answering.`,
      });
      if (!paste.text) return true;
    }
    const remaining = importPastedComposerText(
      { ...clipboard, text: paste.text },
      importContextFragment,
    );
    if (selection && (remaining || selection.start !== selection.end)) {
      applyPromptReplacement(selection.start, selection.end, remaining);
    } else if (remaining) {
      if (!composerEditorRef.current?.pasteAtCodeBlockEnd(remaining))
        insertComposerTextAtEnd(remaining);
    } else {
      focusComposer();
    }
    return true;
  };
  const removeKey = useStableCallback((id: number) =>
    setPendingKeys((current) => current.filter((key) => key.id !== id)),
  );
  const pastePlainKey = useStableCallback((id: number) => {
    const item = keys.find((key) => key.id === id);
    if (item && insertComposerTextAtEnd(item.text, { ensureLeadingBoundary: true })) removeKey(id);
  });
  const renameKey = useStableCallback((id: number, name: string) => {
    setPendingKeys((current) => current.map((key) => (key.id === id ? { ...key, name } : key)));
  });
  const replaceKey = useStableCallback((id: number) => {
    const item = keys.find((key) => key.id === id);
    if (!item) return;
    const saved = pastedSecretReferenceFiles(promptRef.current).find(
      (ref) => ref.name === item.name,
    );
    if (saved) applyPromptReplacement(saved.start, saved.end, "");
    else {
      const original = keys.find((key) => key.name === item.name);
      if (original && original.id !== id) removeKey(original.id);
    }
  });
  /** `insertAt` places the references where the dialog opened, while the draft is unchanged. */
  const saveKeys = async (
    pending: typeof keys,
    insertAt?: { readonly prompt: string; readonly at: number },
  ) => {
    try {
      const saved = [];
      for (const key of pending) {
        const threadId = activeThreadId ?? routeThreadRef.threadId;
        const result = await storeKey({
          environmentId,
          input:
            key.reference === undefined
              ? { threadId, value: key.value }
              : { threadId, reference: key.reference },
        });
        if (
          !composerMountedRef.current ||
          attachmentTargetKey !== attachmentTargetKeyRef.current ||
          !isPendingKey(attachmentTargetKey, key) ||
          (draftId &&
            useComposerDraftStore.getState().getDraftSession(draftId)?.environmentId !==
              environmentId)
        )
          return;
        if (result._tag !== "Success") {
          toastManager.add({
            type: "error",
            title: gt`Could not secure all keys. Try again.`,
            // A provider read can fail for a reason the user can fix, like a locked vault.
            ...(key.reference !== undefined && !isAtomCommandInterrupted(result)
              ? { description: secretRequestFailureMessage(squashAtomCommandFailure(result), m) }
              : {}),
          });
          break;
        }
        saved.push({ key, file: result.value.file });
      }
      const liveNames = new Set(
        pastedSecretReferenceFiles(promptRef.current).map((ref) => ref.name),
      );
      const ready = saved.filter(({ key }) => !liveNames.has(key.name));
      const references = ready.map(({ key, file }) => pastedSecretReference(key.name, file));
      const insertOptions = { ensureLeadingBoundary: true, reservedDraftKey: attachmentTargetKey };
      const text = references.join(" ") + " ";
      if (
        references.length &&
        (insertAt?.prompt === promptRef.current
          ? insertComposerTextStable(text, insertAt.at, insertOptions)
          : insertComposerTextAtEndStable(text, insertOptions))
      ) {
        const inserted = new Set(ready.map(({ key }) => key));
        setPendingKeys((current) => current.filter((key) => !inserted.has(key)));
      }
    } catch {
      toastManager.add({ type: "error", title: gt`Could not secure all keys. Try again.` });
    }
  };
  // A key added while another save runs is saved right after it instead of being left pending.
  const queuedSave = useRef<{ readonly insertAt?: Parameters<typeof saveKeys>[1] } | null>(null);
  const secureKeys = function secure(
    pending: typeof keys = keys,
    insertAt?: Parameters<typeof saveKeys>[1],
  ) {
    if (!canStorePastedSecrets || duplicateNames) return;
    if (savingRef.current) {
      queuedSave.current = insertAt === undefined ? {} : { insertAt };
      return;
    }
    savingRef.current = true;
    setSavingKeys(true);
    const draftKey = attachmentTargetKey;
    pendingDraftWork.begin(draftKey);
    void saveKeys(pending, insertAt).finally(() => {
      pendingDraftWork.end(draftKey);
      savingRef.current = false;
      setSavingKeys(false);
      const queued = queuedSave.current;
      queuedSave.current = null;
      if (queued !== null) secure(getPendingKeys(draftKey), queued.insertAt);
    });
  };
  const secureKeysStable = useStableCallback(secureKeys);
  const openAddSecret = useStableCallback(() =>
    startAddingSecret(readLiveComposerSelection().start),
  );
  // An explicitly added key is secured right away, with any keys already waiting beside it.
  const addSecret = (name: string, secret: PastedSecretSource) => {
    const insertAt = addingSecret?.insertAt;
    const key =
      "value" in secret
        ? { name, value: secret.value, text: secret.value }
        : {
            name,
            value: secret.reference.reference,
            text: secret.reference.reference,
            reference: secret.reference,
          };
    setPendingKeys((current) => appendPendingKeys(current, [key]));
    secureKeys(getPendingKeys(attachmentTargetKey), insertAt);
  };

  /** Handles files and keys for focused and unfocused pastes; `handled` means nothing is left to insert as text. */
  const routeComposerPaste = (
    clipboardData: DataTransfer,
    bypassAutoAttachment: boolean,
    readClipboard: (plainTextOnly: boolean) => PastedComposerClipboard,
    options: { readonly appendAtEnd?: boolean; readonly trusted: boolean },
  ): { handled: true } | { handled: false; paste: PastedComposerClipboard } => {
    const appendAtEnd = options.appendAtEnd ?? false;
    const attachFiles = async (files: File[]) => {
      const draftKey = attachmentTargetKeyRef.current;
      if (appendAtEnd) composerEditorRef.current?.focusAtEnd();
      const inserted = await addComposerAttachments(files, {
        skipImageInlineChip: bypassAutoAttachment,
      });
      const sameDraft = composerMountedRef.current && attachmentTargetKeyRef.current === draftKey;
      if (appendAtEnd && !inserted && sameDraft) focusComposer();
    };
    const takeImage = !bypassAutoAttachment && wslImagePasteReader(clipboardData, options.trusted);
    if (takeImage) {
      const draftKey = attachmentTargetKeyRef.current;
      void pendingDraftWork.stageAttachment(draftKey, async () => {
        const png = await takeImage().catch(() => null);
        // An empty clipboard is a no-op and must not invalidate an already queued send.
        if (!png) return true;
        if (!composerMountedRef.current || attachmentTargetKeyRef.current !== draftKey)
          return false;
        if (appendAtEnd) composerEditorRef.current?.focusAtEnd();
        const file = new File([Uint8Array.from(png)], "image.png", { type: "image/png" });
        const result = await stageComposerAttachments([file]);
        return result.staged > 0;
      });
      return { handled: true };
    }
    const { files, folders, unreadyImages } = splitTransferredFiles(clipboardData);
    if (clipboardImageNotReady({ types: clipboardData.types, files, folders, unreadyImages })) {
      setThreadError(
        activeThreadId,
        gt`The pasted image has not finished copying. Paste again in a moment.`,
      );
      if (appendAtEnd) focusComposer();
      return { handled: true };
    }
    const plainText = clipboardData.getData("text/plain");
    const paste = readClipboard(bypassAutoAttachment);
    const pastedContext = Boolean(paste.context?.records.length);
    // A copied draft brings its pictures and files as records; the clipboard's copies would repeat them.
    const pastedContextHasFiles = Boolean(
      paste.context?.records.some((record) => record.kind === "image" || record.kind === "file"),
    );
    const canAttachFiles = !pastedContextHasFiles && activeThreadId !== null && files.length > 0;
    const htmlImageContent =
      canAttachFiles && plainText.length > 0
        ? clipboardHtmlImageContent(clipboardData.getData("text/html"))
        : "none";
    if (
      folders.length > 0 ||
      (canAttachFiles &&
        !pastedContext &&
        shouldHandleComposerAttachmentPaste({
          files,
          plainText,
          bypassAutoAttachment,
          htmlIsOnlyImage: htmlImageContent === "only-image",
        }))
    ) {
      if (folders.length > 0) addComposerFoldersStable(folders);
      if (files.length > 0) void attachFiles(files);
      return { handled: true };
    }
    const handledKeys =
      !bypassAutoAttachment &&
      offerToStorePastedSecret(
        paste,
        clipboardData,
        appendAtEnd ? null : readLiveComposerSelection(),
      );
    if (!pastedContextHasFiles) {
      const imagesBesideText = imagesToAttachBesidePastedText({
        files,
        plainText,
        bypassAutoAttachment,
        // Text that resolved to chips is the message, not the URL a Copy Image puts beside its <img>.
        htmlHasImageAndText:
          htmlImageContent === "image-and-text" ||
          (pastedContext && htmlImageContent === "only-image"),
      });
      if (imagesBesideText.length > 0) void attachFiles(imagesBesideText);
    }
    return handledKeys ? { handled: true } : { handled: false, paste };
  };
  const routeComposerPasteStable = useStableCallback(routeComposerPaste);

  const onComposerPaste = (
    event: React.ClipboardEvent<HTMLElement>,
    readClipboard: (plainTextOnly: boolean) => PastedComposerClipboard,
  ) => {
    if (speechInput.freezesEditor) {
      event.preventDefault();
      return;
    }
    const bypassAutoAttachment = consumePasteAsTextShortcut(pasteAsTextShortcutUntilRef);
    const routed = routeComposerPaste(event.clipboardData, bypassAutoAttachment, readClipboard, {
      trusted: event.isTrusted,
    });
    if (!routed.handled) {
      if (routed.paste.hasCopiedContext) return;
      if (!foldPastedText(routed.paste.text, bypassAutoAttachment)) return;
    }

    event.preventDefault();
    event.stopPropagation();
  };
  // The editor is memoized; fresh closures here re-render it on every parent
  // render, which during a stream is every delta.
  const onComposerPasteStable = useStableCallback(onComposerPaste);
  const onComposerCommandKeyStable = useStableCallback(onComposerCommandKey);
  const isPathQueryActiveStable = useStableCallback(
    () => resolveActiveComposerTrigger().trigger?.kind === "path",
  );

  const insertContextReferencesAtCaret = (
    references: ReadonlyArray<ComposerContextReference>,
  ): boolean =>
    insertComposerText(`${references.map(formatInlineContextReference).join(" ")} `, "cursor", {
      ensureLeadingBoundary: true,
    });
  const insertContextReferencesAtCaretStable = useStableCallback(insertContextReferencesAtCaret);
  const setContextInsertionHandler = useComposerDraftStore(
    (store) => store.setContextInsertionHandler,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers the mounted composer insertion handler and releases it when the draft target changes.
  useEffect(() => {
    return setContextInsertionHandler(composerDraftTarget, insertContextReferencesAtCaretStable);
  }, [composerDraftTarget, insertContextReferencesAtCaretStable, setContextInsertionHandler]);

  // File-tree drags land as mentions, pull request rows as their context chip. Handled in the capture phase so the
  // editor never sees the drop; the load-bearing rules (native stop, "move"
  // effect, no eager focus) live in makeComposerMentionDragHandlers.
  const composerMentionDragHandlers = makeComposerMentionDragHandlers({
    insertMentionAtEnd: (text) =>
      insertComposerTextAtEndStable(text, { ensureLeadingBoundary: true }),
    insertPullRequestAtEnd: (pullRequest) => {
      const comment = buildPullRequestReferenceContext(pullRequest);
      const inserted = insertComposerTextAtEndStable(
        `${formatInlineContextReference(reviewCommentContextReference(comment))} `,
        { ensureLeadingBoundary: true },
      );
      if (inserted) {
        addComposerDraftReviewComment(composerDraftTarget, comment, { appendReference: false });
      }
      return inserted;
    },
    setDragActive: setIsDragOverComposer,
    onInsertRejected: () => {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
    },
  });

  const attachDroppedThreadFile = useEffectEvent(
    async (file: File) => (await stageComposerAttachments([file])).staged > 0,
  );
  const importDroppedThread = useEffectEvent(
    async (ref: ScopedThreadRef, isActive: () => boolean) => {
      const targetKey = attachmentTargetKey;
      pendingDraftWork.begin(targetKey);
      const loadingToast = toastManager.add({
        type: "loading",
        title: gt`Loading thread context…`,
        timeout: 0,
        data: { threadRef: routeThreadRef, hideCopyButton: true },
      });
      const importResult = await settlePromise(() =>
        importComposerThreadAttachment({
          targetKey,
          pendingImports: pendingThreadImportsRef.current,
          countReservedAttachments: countReservedAttachmentsStable,
          load: async () => {
            const result = await loadThreadTranscript({
              environmentId: ref.environmentId,
              input: { threadId: ref.threadId },
            });
            if (result._tag !== "Success") {
              throw squashAtomCommandFailure(result);
            }
            return threadContextAttachment(ref.environmentId, result.value);
          },
          isActive,
          attach: attachDroppedThreadFile,
          onLimitReached: () => {
            if (activeThreadId) {
              setThreadError(
                activeThreadId,
                gt`You can attach up to ${{ count: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
              );
            }
          },
        }),
      );
      if (importResult._tag === "Failure" || !importResult.value)
        invalidatePendingSubmit(targetKey);
      if (importResult._tag === "Failure" && isActive()) {
        const error = squashAtomCommandFailure(importResult);
        toastManager.add({
          type: "error",
          title: gt`Unable to read the dropped thread`,
          description:
            isEnvironmentRequestInvalidError(error) &&
            error.reason === "thread_transcript_too_large"
              ? gt`This thread exceeds the attachment size limit. Try a shorter thread.`
              : gt`Check that its environment is connected and up to date, then try again.`,
        });
      }
      toastManager.close(loadingToast);
      pendingDraftWork.end(targetKey);
    },
  );

  useThreadContextDrop(composerFormRef, environmentId, attachmentTargetKey, (refs, isActive) => {
    if (speechInput.freezesEditor) return;
    const records = refs.flatMap((ref) => {
      // The agent reads a linked machine's thread itself, like the `@` picker's; any other
      // machine's comes in as its transcript.
      if (ref.environmentId !== environmentId && !linkedEnvironments.has(ref.environmentId)) {
        void importDroppedThread(
          ref,
          () => isActive() && attachmentTargetKeyRef.current === attachmentTargetKey,
        );
        return [];
      }
      const record = droppedThreadContextRecord(ref, readThreadShell(ref));
      return record ? [record] : [];
    });
    if (records.length === 0) return;
    if (questionAttachmentTarget !== null) {
      const canAnswer =
        canOperateThread &&
        !isConnecting &&
        !activePendingIsResponding &&
        activePendingProgress?.activeQuestion?.allowCustomAnswer !== false;
      const text = `${records
        .map((record) => formatInlineContextReference(threadContextReference(record)))
        .join(" ")} `;
      const snapshot = readComposerSnapshotStable();
      const cursor = snapshot.expandedCursor;
      const inserted =
        canAnswer &&
        applyPromptReplacementStable(
          cursor,
          extendReplacementRangeForTrailingSpace(snapshot.value, cursor, text),
          `${leadingBoundary(snapshot.value, cursor)}${text}`,
        );
      if (!inserted) {
        toastManager.add({
          type: "error",
          title: gt`Unable to add thread`,
          description: gt`The composer is busy; try again once it is ready.`,
        });
        return;
      }
      addComposerDraftThreadContexts(questionAttachmentTarget, records, {
        appendReference: false,
      });
      if (isComposerCollapsedMobile) expandMobileComposerStable();
    } else {
      addComposerDraftThreadContexts(composerDraftTarget, records);
    }
  });

  const onComposerMentionDragLeaveCapture = (event: React.DragEvent<HTMLFormElement>) => {
    if (!dataTransferHasComposerMention(event.dataTransfer.types)) return;
    event.stopPropagation();
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setIsDragOverComposer(false);
  };

  // A cancelled drag (Escape) can end without a dragleave on the hovered
  // target, which would leave the drop highlight stuck. dragend always fires
  // on the in-page drag source and bubbles to window, so it is the reset of
  // last resort while the highlight is up.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears the composer highlight when the native drag session ends outside its DOM.
  useEffect(() => {
    if (!isDragOverComposer) return;
    const onWindowDragEnd = () => {
      setIsDragOverComposer(false);
    };
    window.addEventListener("dragend", onWindowDragEnd);
    return () => window.removeEventListener("dragend", onWindowDragEnd);
  }, [isDragOverComposer]);
  const handleInterruptPrimaryAction = () => {
    void onInterrupt();
  };
  const handleInterruptPrimaryActionStable = useStableCallback(handleInterruptPrimaryAction);
  const handleImplementPlanInNewThreadPrimaryAction = () => {
    void onImplementPlanInNewThread();
  };
  const handleImplementPlanInNewThreadPrimaryActionStable = useStableCallback(
    handleImplementPlanInNewThreadPrimaryAction,
  );
  const scheduleComposerCollapseCheck = () => {
    if (!isMobileViewport || mobileComposerExpandInFlightRef.current) {
      return;
    }
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
    }
    composerBlurFrameRef.current = window.requestAnimationFrame(() => {
      composerBlurFrameRef.current = null;
      if (mobileComposerExpandInFlightRef.current) {
        return;
      }
      const composerSurface = composerSurfaceRef.current;
      const composerForm = composerFormRef.current;
      const activeElement = document.activeElement;
      if (isInsideRestingComposerControlScope(activeElement)) {
        return;
      }
      if (
        activeElement instanceof Node &&
        ((composerSurface && composerSurface.contains(activeElement)) ||
          (composerForm && composerForm.contains(activeElement)))
      ) {
        return;
      }
      setIsComposerFocused(false);
    });
  };
  const scheduleComposerCollapseCheckStable = useStableCallback(scheduleComposerCollapseCheck);

  // Question dismissal unmounts focused controls without firing blur.
  const activePendingUserInputRequestId = activePendingUserInput?.requestId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules the collapse check after a dismissed question unmounts focused controls without a blur
  useEffect(() => {
    if (activePendingUserInputRequestId !== null) return;
    scheduleComposerCollapseCheckStable();
  }, [activePendingUserInputRequestId, scheduleComposerCollapseCheckStable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancels pending blur and mobile expansion animation frames on unmount.
  useEffect(() => {
    return () => {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
      }
      if (mobileComposerExpandFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
      }
      if (mobileComposerExpandReleaseFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
      }
    };
  }, []);

  const openModelPicker = () => {
    if (composerControlsHidden) {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
        composerBlurFrameRef.current = null;
      }
      setIsComposerFocused(true);
    }
    setIsComposerModelPickerOpen(true);
  };
  const openModelPickerStable = useStableCallback(openModelPicker);

  const addComposerAttachmentsAndFocus = (files: File[]) => {
    if (speechInput.freezesEditor) return;
    const draftKey = attachmentTargetKeyRef.current;
    // Inserting a chip refocuses the editor after the draft renders. Intake can finish after a
    // switch to another chat; leave that chat's focus alone.
    void addComposerAttachments(files).then((inserted) => {
      const sameDraft = composerMountedRef.current && attachmentTargetKeyRef.current === draftKey;
      if (!inserted && sameDraft) focusComposer();
    });
  };

  const composerBelongsToThread = (threadRef: ScopedThreadRef) =>
    threadRef.environmentId === environmentId && threadRef.threadId === activeThreadId;

  useImperativeHandle(
    composerRef,
    () => ({
      focusAtEnd: () => {
        composerEditorRef.current?.focusAtEnd();
      },
      focusAt: (cursor: number) => {
        composerEditorRef.current?.focusAt(cursor);
      },
      addDroppedFiles: addComposerAttachmentsAndFocus,
      attachFilesToThread: (threadRef, files, options) => {
        if (!composerBelongsToThread(threadRef)) return null;
        const draftKey = attachmentTargetKeyRef.current;
        // A preview read already claimed this draft before dictation locked new edits.
        if (speechInput.freezesEditor && options?.reservedDraftKey !== draftKey) return null;
        return stageComposerAttachments(files, options).then(({ inserted, staged }) => {
          // Intake can finish after a switch to another chat; leave that chat's caret alone.
          const sameDraft =
            composerMountedRef.current && attachmentTargetKeyRef.current === draftKey;
          if (!inserted && sameDraft && options?.focus !== false) focusComposer();
          return staged > 0;
        });
      },
      getAttachmentTargetKey: () => attachmentTargetKeyRef.current,
      acceptsNewAttachments: !speechInput.freezesEditor,
      attachmentLimitFor: (threadRef, file) => {
        if (!composerBelongsToThread(threadRef)) return null;
        // Images are compressed during intake, so only the app ceiling applies before reading.
        if (classifyComposerAttachmentFile(file) !== "file") {
          return { maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES, indirectRoute: null };
        }
        return fileStagingLimit === null
          ? { error: gt`This server does not support file attachments.` }
          : { maxBytes: fileStagingLimit, indirectRoute: indirectUploadRoute };
      },
      attachLocalFilePathToThread: (threadRef, path) => {
        if (speechInput.freezesEditor || !composerBelongsToThread(threadRef)) return null;
        // The caller can upload instead, so the backend must be known to share this disk.
        if (resolveFolderTarget(false) === "remote") return Promise.resolve(false);
        const draftKey = attachmentTargetKeyRef.current;
        return pendingDraftWork.stageAttachment(draftKey, async () => {
          const result = await insertLocalFileFallbackPathsStable([{ path, fallbackError: "" }], {
            originTargetKey: draftKey,
          });
          return result.insertedCount > 0;
        });
      },
      addDroppedFolders: addComposerFoldersStable,
      hasPendingAttachments: () =>
        countPreparingComposerImages(attachmentTargetKey) > 0 ||
        pendingDraftWork.has(attachmentTargetKey),
      insertTextAtEnd: insertComposerTextAtEndStable,
      pasteTextAtEnd: (clipboardData, options) => {
        if (!canInsertComposerText) return false;
        const shortcutArmed = consumePasteAsTextShortcut(pasteAsTextShortcutUntilRef);
        const bypassAutoAttachment = options.bypassAutoAttachment || shortcutArmed;
        const routed = routeComposerPasteStable(
          clipboardData,
          bypassAutoAttachment,
          (plainTextOnly) =>
            readPastedComposerClipboard(clipboardData, plainTextOnly || isLiteralPendingAnswer),
          { appendAtEnd: true, trusted: options.trusted },
        );
        if (routed.handled) return true;
        const { paste } = routed;
        if (paste.text.length === 0) return false;
        if (composerEditorRef.current?.pasteAtCodeBlockEnd(readPastedPlainText(clipboardData)))
          return true;
        const promptLength = promptRef.current.length;
        if (
          !paste.hasCopiedContext &&
          foldPastedText(paste.text, bypassAutoAttachment, {
            start: promptLength,
            end: promptLength,
          })
        ) {
          focusComposer();
          return true;
        }
        return insertComposerTextAtEndStable(paste.text, { clipboardPaste: paste });
      },
      citeAssistantText: (citation, sourceAnchor) =>
        insertComposerTextStable(
          formatAssistantCitationForComposer(citation, citation.comment),
          "cursor",
          { ensureLeadingBoundary: true, citationCommentAnchor: sourceAnchor },
        ),
      replyToResponse: (response) => {
        // An open question owns the composer, and its answer would not carry the reply.
        if (speechInput.freezesEditor || pendingUserInputs.length > 0 || projectSelectionRequired)
          return false;
        setComposerDraftReplyTo(composerDraftTarget, response);
        focusComposer();
        return true;
      },
      openModelPicker: openModelPickerStable,
      stepReasoningEffort: (direction) => {
        if (
          noProviderAvailable ||
          pendingUserInputs.length > 0 ||
          // A queued-message edit draft is discarded when the edit ends.
          isEditingQueuedMessage
        ) {
          return;
        }
        const change = getComposerReasoningStep({
          provider: selectedProvider,
          instanceId: selectedInstanceId,
          model: selectedModel,
          models: selectedProviderModels,
          modelOptions: composerModelOptions?.[selectedInstanceId],
          reportedModelSelection,
          prompt: promptRef.current,
          cursor: readComposerSnapshotStable().expandedCursor,
          planModeEnabled: settings.planModeEnabled,
          direction,
        });
        if (!change) return;
        useComposerDraftStore
          .getState()
          .setProviderModelOptions(composerDraftTarget, selectedProvider, change.modelOptions, {
            instanceId: selectedInstanceId,
            model: selectedModel,
            persistSticky: true,
          });
        persistComposerModelOptions();
        if (change.prompt !== promptRef.current) {
          applyPromptReplacementStable(0, promptRef.current.length, change.prompt, {
            expandedCursorAfterReplace: change.cursor,
          });
        }
      },
      toggleModelPicker: () => {
        if (isComposerModelPickerOpen) {
          setIsComposerModelPickerOpen(false);
        } else {
          openModelPickerStable();
        }
      },
      openControl: (command) => {
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
          composerBlurFrameRef.current = null;
        }
        flushSync(() => {
          setIsComposerFocused(true);
        });
        const shell = composerFormRef.current?.closest('[data-slot="composer-shell"]');
        const trigger = Array.from(
          shell?.querySelectorAll<HTMLButtonElement>(
            `button[data-composer-shortcut~="${command}"]:not(:disabled)`,
          ) ?? [],
        ).find(
          (element) =>
            !element.closest("[inert]") && element.checkVisibility({ visibilityProperty: true }),
        );
        if (!trigger) return;
        if (trigger.getAttribute("aria-expanded") !== "true") closeOpenPopups();
        trigger.focus({ preventScroll: true });
        if (command === "composer.mode") markOpenToPermissions(trigger);
        if (command === "composer.effort") markOpenToEffort(trigger);
        trigger.click();
      },
      compactContext: compactThreadContextStable,
      isModelPickerOpen: () => isComposerModelPickerOpen,
      isVoiceInputActive: () => voiceInputActive,
      requestStop: () => {
        const stop = (isComposerCollapsedMobile ? collapsedStopRef : footerStopRef).current;
        stop?.requestStop();
        return stop !== null;
      },
      isCaretAtStart: () => {
        const range = composerEditorRef.current?.readSelectionRange();
        return range !== undefined && range.start === 0 && range.end === 0;
      },
      readSnapshot: () => {
        return readComposerSnapshotStable();
      },
      resetCursorState: (options?: {
        cursor?: number;
        prompt?: string;
        detectTrigger?: boolean;
      }) => {
        const promptForState = options?.prompt ?? promptRef.current;
        const cursor = clampCollapsedComposerCursor(
          promptForState,
          options?.cursor ?? 0,
          isLiteralPendingAnswer,
        );
        setComposerHighlightedItemId(null);
        setComposerCursor(cursor);
        resetComposerTrigger(
          options?.detectTrigger && !isLiteralPendingAnswer
            ? detectComposerTrigger(
                promptForState,
                expandCollapsedComposerCursor(promptForState, cursor),
              )
            : null,
        );
      },
      addTerminalContext: (selection: TerminalContextSelection) => {
        if (speechInput.freezesEditor || !activeThread) return;
        // Answers are plain text, so a terminal excerpt cannot ride along with one. Writing it
        // to the thread draft instead would hide it until the question closes.
        if (activePendingProgress) {
          toastManager.add({
            type: "info",
            title: m(msg("Terminal output can't be added to a question answer.")),
            description: m(msg("Answer or dismiss the question first, then add it to chat.")),
          });
          return;
        }
        const snapshot = readComposerSnapshotStable();
        const context = {
          id: randomUUID(),
          threadId: activeThread.id,
          createdAt: new Date().toISOString(),
          ...selection,
        };
        const insertion = insertInlineContextReference(
          snapshot.value,
          snapshot.expandedCursor,
          terminalContextReference(context),
        );
        const nextCollapsedCursor = collapseExpandedComposerCursor(
          insertion.prompt,
          insertion.cursor,
        );
        const inserted = insertComposerDraftTerminalContext(
          composerDraftTarget,
          insertion.prompt,
          context,
          composerTerminalContexts.length,
        );
        if (!inserted) return;
        promptRef.current = insertion.prompt;
        setComposerCursor(nextCollapsedCursor);
        setComposerTrigger(detectComposerTrigger(insertion.prompt, insertion.cursor));
        window.requestAnimationFrame(() => {
          composerEditorRef.current?.focusAt(nextCollapsedCursor);
        });
      },
      replacePrompt: (text: string) =>
        applyPromptReplacementStable(0, promptRef.current.length, text),
      getSendContext: () => ({
        answeringPendingUserInput: activePendingProgress !== null,
        shownPendingApprovalIds: pendingApprovals
          .map((approval) => approval.requestId)
          .filter((requestId) => !heldRequestIds.has(requestId)),
        prompt: promptRef.current,
        images: composerImagesRef.current,
        files: composerFilesRef.current,
        terminalContexts: composerTerminalContextsRef.current,
        elementContexts: composerElementContextsRef.current,
        pastedContexts: composerPastedContextsRef.current,
        previewAnnotations: composerPreviewAnnotations,
        reviewComments: composerReviewComments,
        threadContexts: composerThreadContexts,
        environmentContexts: composerEnvironmentContexts,
        selectedPromptEffort,
        selectedModelSelection,
        multipleModelSelections:
          routeKind === "draft" && multipleModelSelections !== null
            ? multipleModelSelections.map((selection) =>
                selection.instanceId === selectedModelSelection.instanceId &&
                selection.model === selectedModelSelection.model
                  ? selectedModelSelection
                  : selection,
              )
            : null,
        providerAvailable:
          multipleModelSelections !== null ||
          (!noProviderAvailable && providerSendBlockReason === null),
        selectedProvider,
        selectedModel,
        selectedProviderModels,
        interactionMode,
        interactionModeEnabled: planModeUiEnabled,
      }),
      setMultipleModelSelections,
      validateProviderInput: (providerInput: string) => {
        const validationMessage = getComposerSubmissionValidationMessage(
          {
            prompt: promptRef.current,
            providerInput,
            submissionTarget: "provider-turn",
          },
          m,
        );
        providerInputRejectedRef.current = validationMessage !== null;
        setProviderInputSubmissionError(
          validationMessage === null
            ? null
            : {
                message: validationMessage,
                inputs: [
                  composerPreviewAnnotations,
                  composerReviewComments,
                  composerTerminalContexts,
                  promptRef.current,
                  selectedModel,
                  selectedPromptEffort,
                  selectedProvider,
                ] as const,
              },
        );
        return validationMessage === null;
      },
    }),
    [
      activeThread,
      activeThreadId,
      addComposerAttachments,
      stageComposerAttachments,
      fileStagingLimit,
      indirectUploadRoute,
      gt,
      addComposerFoldersStable,
      canInsertComposerText,
      foldPastedText,
      composerDraftTarget,
      composerModelOptions,
      isEditingQueuedMessage,
      composerCursor,
      activePendingProgress,
      composerTerminalContexts,
      insertComposerDraftTerminalContext,
      setComposerDraftReplyTo,
      insertComposerTextStable,
      insertComposerTextAtEndStable,
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerTerminalContextsRef,
      composerPreviewAnnotations,
      composerReviewComments,
      composerThreadContexts,
      composerEnvironmentContexts,
      pendingApprovals,
      heldRequestIds,
      focusComposer,
      environmentId,
      primaryEnvironmentId,
      isConnecting,
      isComposerCollapsedMobile,
      isChoiceOnlyPendingQuestion,
      isLiteralPendingAnswer,
      pendingUserInputs.length,
      projectSelectionRequired,
      speechInput.freezesEditor,
      voiceInputActive,
      applyPromptReplacementStable,
      isComposerModelPickerOpen,
      openModelPickerStable,
      readComposerSnapshotStable,
      resetComposerTrigger,
      setComposerTrigger,
      selectedModel,
      selectedInstanceId,
      reportedModelSelection,
      settings.planModeEnabled,
      selectedModelSelection,
      multipleModelSelections,
      setMultipleModelSelections,
      routeKind,
      noProviderAvailable,
      providerSendBlockReason,
      selectedPromptEffort,
      selectedProvider,
      selectedProviderModels,
      interactionMode,
      planModeUiEnabled,
      compactThreadContextStable,
      routeComposerPasteStable,
    ],
  );

  // Resolved outside the footer's JSX: inline, the prompt becomes a dependency of the whole footer and every typed character rebuilds it.
  const alternateSendShortcutLabel = shortcutLabelForCommand(
    keybindings,
    "composer.sendAlternate",
    {
      context: {
        composerFocus: true,
        draftThreadRoute: routeKind === "draft",
        turnRunning: true,
        composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, prompt),
      },
    },
  );
  const stopShortcutLabel = backgroundThread
    ? null
    : shortcutLabelForCommand(keybindings, "thread.stop", {
        context: { composerEmpty: true, turnRunning: true },
      });
  // Built outside the form's JSX so typing, which rebuilds that JSX, leaves them cached.
  const composerAttachmentMediaRow =
    !isComposerCollapsedMobile &&
    (uncommittedSnapShotIds.length > 0 ||
      composerVideos.length > 0 ||
      standaloneComposerImages.length > 0 ||
      preparingComposerImages.length > 0) ? (
      <ComposerAttachmentMediaRow
        images={composerImages}
        expandedImages={standaloneComposerImages}
        preparingImages={preparingComposerImages}
        videos={composerVideos}
        pendingSnapShotAnimations={pendingSnapShotAnimations}
        pendingSnapShotIds={pendingSnapShotIds}
        uncommittedSnapShotIds={uncommittedSnapShotIds}
        nonPersistedImageIds={nonPersistedComposerImageIds}
        snapShotAnimations={settings.snapShotAnimations}
        supportsAttachmentUploads={supportsAttachmentUploads}
        maxFileAttachmentBytes={maxFileAttachmentBytes}
        environmentId={environmentId}
        attachmentDraftTarget={attachmentDraftTarget}
        canOperateThread={canOperateThread}
        onCopySnapshot={copyComposerSnapshotStable}
        onSaveImageEdit={saveComposerImageEditStable}
        onExpandImage={onExpandImage}
        onFileOpen={onFileOpen}
        onRemoveImage={removeComposerImage}
        onRemoveFile={removeComposerFileFromDraft}
      />
    ) : null;
  const composerAttachmentFileList =
    !isComposerCollapsedMobile && composerOtherFiles.length > 0 ? (
      <ComposerAttachmentFileList
        files={composerOtherFiles}
        resolvedTheme={resolvedTheme}
        supportsAttachmentUploads={supportsAttachmentUploads}
        maxFileAttachmentBytes={maxFileAttachmentBytes}
        fileStagingLimit={fileStagingLimit}
        environmentId={environmentId}
        attachmentDraftTarget={attachmentDraftTarget}
        canOperateThread={canOperateThread}
        onPreviewFile={setPreviewFileId}
        onRemoveFile={removeComposerFileFromDraft}
      />
    ) : null;
  const composerForm = (
    <form
      ref={composerFormRef}
      onSubmit={submitComposerStable}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          composerSendHeld &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          cancelHeldSend();
        }
      }}
      onFocusCapture={(event) => {
        const activeElement = event.target;
        if (
          activeElement instanceof Element &&
          activeElement.closest('[data-testid="composer-editor"]')
        ) {
          onTypingGuardFocus();
        }
        if (composerControlsCollapsed && isInsideRestingComposerControlScope(activeElement)) {
          return;
        }
        if (isInsideCollapsedComposerControls(activeElement)) {
          return;
        }
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
          composerBlurFrameRef.current = null;
        }
        setIsComposerFocused(true);
      }}
      onBlurCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-testid="composer-editor"]')
        ) {
          pendingPromptHistoryRef.current = null;
          onTypingGuardBlur();
        }
        scheduleComposerCollapseCheck();
      }}
      onDragEnterCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDragEnter(event);
      }}
      onDragOverCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDragOver(event);
      }}
      onDragLeaveCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        onComposerMentionDragLeaveCapture(event);
      }}
      onDropCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDrop(event);
      }}
      className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
      data-chat-composer-form="true"
      {...threadContextDropTargetProps()}
    >
      {dictationPill === null || composerSuggestionsVisible ? null : dictationPillHost ? (
        createPortal(dictationPill, dictationPillHost)
      ) : (
        // Zero height, so the composer and its banners keep their place under the floating meter.
        <div className="relative">{dictationPill}</div>
      )}
      <ComposerAttachInput ref={attachmentInputRef} onPickFiles={addComposerAttachmentsAndFocus} />
      {composerControlsCollapsed && restingControlsHost
        ? createPortal(
            <div
              ref={attachRestingComposerControls}
              data-chat-composer-resting-controls="true"
              aria-hidden={restingControlsVisible ? undefined : true}
              inert={restingControlsVisible ? undefined : true}
              className={cn(
                "relative flex w-max min-w-0 max-w-full items-center gap-1 font-normal text-muted-foreground/70 [&_button]:text-xs!",
                !restingControlsVisible && "invisible",
              )}
            >
              {composerControls}
            </div>,
            restingControlsHost,
          )
        : null}
      <VoiceConversationBanner
        active={voiceConversation.active}
        status={voiceConversation.status}
        hasOriginalReply={voiceConversation.hasOriginalReply}
        onToggle={voiceConversation.toggleConversation}
      />
      <ComposerBanner.Dock>
        <ComposerBanner.Column>
          <ComposerBannerStack
            key={activeThreadId}
            className="relative z-0"
            items={bannerStackItems}
          />
          <ReadAloudBar />
          {!activityStackItem && inlineTasksBadge ? (
            <ComposerBanner.Attachment>
              <ComposerBanner.Root data-chat-composer-activity-strip="true">
                {inlineTasksBadge}
              </ComposerBanner.Root>
            </ComposerBanner.Attachment>
          ) : null}
          {showComposerTopDrawer && (!isTasksDrawerOpen || hasBlockingComposerTopDrawer) ? (
            <ComposerBanner.Attachment>
              <ComposerBanner.Root data-chat-composer-top-drawer="true" variant="info">
                {!isComposerCollapsedMobile && pendingUserInputs.length > 0 ? (
                  <FileLinkOpenerContext value={openFileLinkFromChat}>
                    <ComposerPendingUserInputPanel
                      pendingUserInputs={pendingUserInputs}
                      cwd={gitCwd ?? undefined}
                      threadRef={routeThreadRef}
                      disabled={!canOperateThread}
                      respondingRequestIds={
                        activePendingIsResponding && activePendingUserInput
                          ? [...respondingRequestIds, activePendingUserInput.requestId]
                          : respondingRequestIds
                      }
                      answers={activePendingDraftAnswers}
                      questionIndex={activePendingQuestionIndex}
                      onToggleOption={onSelectActivePendingUserInputOption}
                      onAdvance={onAdvanceActivePendingUserInput}
                      onDismiss={onDismissActivePendingUserInput}
                    />
                  </FileLinkOpenerContext>
                ) : !isComposerCollapsedMobile && showPlanFollowUpPrompt && activeProposedPlan ? (
                  <ComposerPlanFollowUpBanner
                    key={activeProposedPlan.id}
                    planTitle={proposedPlanTitle(activeProposedPlan.planMarkdown) ?? null}
                  />
                ) : isComposerCollapsedMobile && pendingUserInputs.length > 0 ? (
                  <div data-chat-composer-collapsed-controls="true">
                    <FileLinkOpenerContext value={openFileLinkFromChat}>
                      <ComposerPendingUserInputPanel
                        pendingUserInputs={pendingUserInputs}
                        cwd={gitCwd ?? undefined}
                        threadRef={routeThreadRef}
                        disabled={!canOperateThread}
                        respondingRequestIds={
                          activePendingIsResponding && activePendingUserInput
                            ? [...respondingRequestIds, activePendingUserInput.requestId]
                            : respondingRequestIds
                        }
                        answers={activePendingDraftAnswers}
                        questionIndex={activePendingQuestionIndex}
                        onToggleOption={onSelectActivePendingUserInputOption}
                        onAdvance={onAdvanceActivePendingUserInput}
                        onDismiss={onDismissActivePendingUserInput}
                      />
                    </FileLinkOpenerContext>
                    {!isChoiceOnlyPendingQuestion ||
                    activePendingProgress?.activeQuestion?.multiSelect ? (
                      <ComposerBanner.Body>
                        <div
                          data-chat-composer-mobile-pending-compact="true"
                          className={cn(
                            "flex min-w-0 items-center gap-2 rounded-lg border border-border/55 bg-background/55 p-1.5 pl-3 transition-colors hover:bg-background/80",
                            !activePendingProgress?.activeQuestion?.multiSelect && "p-0",
                          )}
                        >
                          {!isChoiceOnlyPendingQuestion ? (
                            <button
                              type="button"
                              className={cn(
                                "min-w-0 flex-1 truncate bg-transparent py-1.5 text-left text-sm",
                                activePendingProgress?.customAnswer
                                  ? "text-foreground"
                                  : "text-placeholder",
                                !activePendingProgress?.activeQuestion?.multiSelect && "px-3 py-2",
                              )}
                              onPointerDown={(event) => event.preventDefault()}
                              onClick={expandMobileComposerStable}
                              aria-label="Write custom answer"
                            >
                              {activePendingProgress?.customAnswer || "Write custom answer"}
                            </button>
                          ) : null}
                          {activePendingProgress?.activeQuestion?.multiSelect ? (
                            <ComposerPrimaryActions
                              compact
                              canOperateThread={canOperateThread}
                              pendingAction={pendingPrimaryAction}
                              isRunning={false}
                              canInterrupt={false}
                              showPlanFollowUpPrompt={false}
                              promptHasText={false}
                              isSendBusy={isSendBusy}
                              sendDisabledReason={primaryActionSendDisabledReason}
                              isConnecting={isConnecting}
                              isEnvironmentUnavailable={
                                environmentUnavailable !== null ||
                                noProviderAvailable ||
                                projectSelectionRequired
                              }
                              unavailableStatus={composerUnavailableStatus}
                              isPreparingWorktree={false}
                              hasSendableContent={false}
                              preserveComposerFocusOnPointerDown
                              onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                              onInterrupt={handleInterruptPrimaryActionStable}
                              onImplementPlanInNewThread={
                                handleImplementPlanInNewThreadPrimaryActionStable
                              }
                            />
                          ) : null}
                        </div>
                      </ComposerBanner.Body>
                    ) : null}
                  </div>
                ) : null}
              </ComposerBanner.Root>
            </ComposerBanner.Attachment>
          ) : null}
          {!activityStackItem &&
          isTasksDrawerOpen &&
          !hasBlockingComposerTopDrawer &&
          activeTasksProgress &&
          activeTaskSteps ? (
            <ComposerTasksDrawer
              onCollapse={toggleTasksDrawerStable}
              progress={activeTasksProgress}
              steps={activeTaskSteps}
            />
          ) : null}
          {showTasksTab ? (
            <ComposerBanner.Attachment>
              <ComposerTasksBadge
                expanded={false}
                onToggle={toggleTasksDrawerStable}
                progress={activeTasksProgress}
                steps={activeTaskSteps}
              />
            </ComposerBanner.Attachment>
          ) : null}
        </ComposerBanner.Column>
        <ComposerStashBadge
          count={stashQueue.length}
          menuOpen={isStashMenuOpen}
          pulseKey={stashPulseKey}
          onToggleMenu={toggleStashMenuStable}
        />
      </ComposerBanner.Dock>
      <div className="relative">
        <div
          ref={composerMainSurfaceRef}
          data-chat-composer-main-surface="true"
          data-inline-resting-controls={restingControlsHost === null ? "true" : undefined}
          data-model-only-strip={
            restingControlsHost?.closest("[data-composer-model-strip]") ? "true" : undefined
          }
          className={composerMainSurfaceClassName(composerProviderState.composerFrameClassName)}
        >
          <div
            ref={composerSurfaceRef}
            data-chat-composer-surface="true"
            data-chat-composer-mobile-collapsed={isComposerCollapsedMobile ? "true" : "false"}
            className={cn(
              "rounded-3xl transition-[background-color] duration-200",
              "in-data-[thread-context-over]:bg-accent/45 in-data-[thread-context-over]:ring-1 in-data-[thread-context-over]:ring-inset in-data-[thread-context-over]:ring-primary/70",
              isDragOverComposer ? "bg-accent/45 ring-1 ring-inset ring-primary/70" : null,
              projectSelectionRequired ? "opacity-75" : null,
              composerProviderState.composerSurfaceClassName,
            )}
          >
            {showCollapsedMobilePromptRow ? (
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <button
                  type="button"
                  data-chat-composer-transition-prompt="true"
                  className={cn(
                    "min-w-0 flex-1 truncate bg-transparent p-0 text-left text-sm focus:outline-none",
                    (activePendingProgress ? activePendingProgress.customAnswer : prompt.trim())
                      ? "text-foreground"
                      : "text-placeholder",
                  )}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={isChoiceOnlyPendingQuestion ? undefined : expandMobileComposerStable}
                  disabled={isChoiceOnlyPendingQuestion}
                  aria-label={gt`Expand composer`}
                >
                  {activePendingProgress ? (
                    isChoiceOnlyPendingQuestion ? (
                      gt`Choose an option above`
                    ) : (
                      activePendingProgress.customAnswer ||
                      gt`Type your own answer, or leave this blank to use the selected option`
                    )
                  ) : prompt.trim() ? (
                    <CollapsedComposerPromptPreview
                      prompt={prompt}
                      skills={selectedProviderSkills}
                      contextRecords={composerContextRecords}
                      theme={resolvedTheme}
                    />
                  ) : showProviderUnavailable ? (
                    gt`Enable a provider in Settings`
                  ) : prompt.length === 0 && offeredPromptSuggestion !== null ? (
                    <span dir="auto" className="block truncate text-start">
                      {offeredPromptSuggestion}
                    </span>
                  ) : (
                    gt`Ask anything...`
                  )}
                </button>
                {collapsedComposerImagePreviews}
                <CollapsedComposerStopAction
                  key={`${environmentId}:${activeThreadId ?? "new"}`}
                  canOperateThread={canOperateThread}
                  canInterrupt={canInterrupt}
                  runId={activeThread?.runtime?.activeRunId ?? null}
                  hasSendableContent={hasMessageToSend}
                  isEditingQueuedMessage={isEditingQueuedMessage}
                  onInterrupt={handleInterruptPrimaryActionStable}
                  stopShortcutLabel={stopShortcutLabel}
                  stopRef={collapsedStopRef}
                >
                  <button
                    type="button"
                    data-chat-composer-transition-actions="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-message-action text-message-action-foreground hover:bg-message-action-hover disabled:opacity-64"
                    disabled={collapsedComposerPrimaryActionDisabled}
                    aria-label={collapsedComposerPrimaryActionLabel}
                    aria-busy={composerSendHeld || isSendBusy || undefined}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (showResumeAction) onResume();
                      else if (props.resumeCompactionTokens !== null && !props.keepFullHistory)
                        expandMobileComposer();
                      else submitComposer();
                    }}
                  >
                    {composerSendHeld || isSendBusy ? (
                      <Spinner size="sm" aria-hidden="true" />
                    ) : showResumeAction ? (
                      <PlayIcon className="size-4 fill-current" aria-hidden="true" />
                    ) : (
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M8 3L8 13M8 3L4 7M8 3L12 7"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    )}
                  </button>
                </CollapsedComposerStopAction>
              </div>
            ) : null}

            <div
              ref={(node) => {
                setComposerMenuAnchor(node);
                const stopObserving = observeWrappedPrompt(node);
                return () => {
                  setComposerMenuAnchor(null);
                  stopObserving?.();
                };
              }}
              data-chat-composer-body="true"
              className={cn(
                "relative px-3 pb-2 sm:px-4",
                "pt-3.5 sm:pt-4",
                isComposerCollapsedMobile && "hidden",
              )}
            >
              {isStashMenuOpen && !composerMenuOpen && (
                <ComposerCommandMenuLayer anchor={composerMenuAnchor} canOverflowTop>
                  <ComposerStashMenu
                    entries={stashQueue}
                    stashShortcutLabel={shortcutLabelForCommand(keybindings, "composer.stash", {
                      context: {
                        terminalFocus: false,
                        terminalOpen,
                        modelPickerOpen: false,
                      },
                    })}
                    environmentId={environmentId}
                    composerFormRef={composerFormRef}
                    onRestore={restoreStashEntryStable}
                    onDelete={deleteStashEntryStable}
                    onClose={closeStashMenu}
                  />
                </ComposerCommandMenuLayer>
              )}

              <div role="status" aria-atomic="true" className="sr-only">
                {composerSuggestionsVisible && composerMenuItems.length === 0
                  ? isComposerMenuLoading
                    ? composerTriggerKind === "pull-request"
                      ? gt`Finding pull request...`
                      : composerTriggerKind === "skill" || composerTriggerKind === "slash-command"
                        ? gt`Searching workspace skills...`
                        : gt`Searching workspace files...`
                    : composerMenuEmptyState
                  : ""}
              </div>
              <DeferredComposerCommandMenuLayer
                open={composerSuggestionsVisible}
                anchor={composerMenuAnchor}
              >
                {dictationPill}
                <ComposerCommandMenu
                  listId={composerSuggestionListId}
                  composerFormRef={composerFormRef}
                  items={composerMenuItems}
                  resolvedTheme={resolvedTheme}
                  isLoading={isComposerMenuLoading}
                  triggerKind={composerTriggerKind}
                  emptyStateText={composerMenuEmptyState}
                  activeItemId={activeComposerMenuItem?.id ?? null}
                  onHighlightedItemChange={onComposerMenuItemHighlightedStable}
                  onSelect={onSelectComposerItemStable}
                  onDismiss={onDismissComposerMenuStable}
                />
              </DeferredComposerCommandMenuLayer>

              <div className="contents" inert={speechInput.freezesEditor || undefined}>
                {!isComposerCollapsedMobile && queuedTiles && queuedTiles.length > 0 ? (
                  <ComposerQueuedAttachmentRow
                    attachments={queuedTiles}
                    environmentId={environmentId}
                    onOpen={onFileOpen}
                    onRemove={onRemoveEditingQueuedAttachment}
                  />
                ) : null}
                {composerAttachmentMediaRow}
                {composerAttachmentFileList}
              </div>

              <div
                className={cn(
                  "relative transition-opacity duration-150",
                  composerSendHeld && "opacity-65",
                )}
              >
                {!isComposerCollapsedMobile &&
                  pendingUserInputs.length === 0 &&
                  composerPastedContexts.length > 0 && (
                    <ComposerPendingPastedContexts
                      contexts={composerPastedContexts}
                      onRemove={(contextId) =>
                        removeComposerDraftPastedContext(composerDraftTarget, contextId)
                      }
                      className="mb-3"
                    />
                  )}
                {previewFile && !speechInput.freezesEditor ? (
                  <ComposerFilePreviewDialog
                    file={previewFile}
                    onRemove={removeComposerFileFromDraft}
                    onPreviewFileIdChange={setPreviewFileId}
                  />
                ) : null}
                <ComposerContextActionsContext value={composerContextActions}>
                  <ComposerPromptEditor
                    draftKey={composerDraftTargetKey}
                    answeringQuestion={activePendingProgress !== null}
                    // Switching threads lands focus here, so the label names the thread.
                    ariaLabel={
                      activeThread
                        ? gt`Message ${{ title: activeThread.title }}`
                        : gt({ context: "noun, label of the message input" })`Message`
                    }
                    suggestionListId={composerSuggestionListId}
                    activeSuggestionId={
                      composerSuggestionListVisible && activeComposerMenuItem
                        ? composerSuggestionOptionId(
                            composerSuggestionListId,
                            activeComposerMenuItem.id,
                          )
                        : undefined
                    }
                    editorRef={composerEditorRef}
                    richTextEnabled={settings.composerRichTextEnabled}
                    literalText={isLiteralPendingAnswer}
                    isPathQueryActive={isPathQueryActiveStable}
                    value={activePendingProgress ? activePendingProgress.customAnswer : prompt}
                    cursor={composerCursor}
                    contextRecords={composerContextRecords}
                    buildContextClipboardFragment={buildContextClipboardFragmentStable}
                    importContextFragment={importContextFragmentStable}
                    skills={composerSkills}
                    className={cn(showMobilePendingAnswerActions && "max-sm:pb-12")}
                    placeholderClassName="max-sm:truncate"
                    onChange={onPromptChangeStable}
                    onCommandKeyDown={onComposerCommandKeyStable}
                    onPageScrollKeyDown={onPageScrollKeyDown}
                    onPageScrollKeyUp={onPageScrollKeyUp}
                    onPageScrollRelease={onPageScrollRelease}
                    onCitationSubmitAndSend={submitCitationAndSendStable}
                    onCitationDraftSave={saveCitationDraftToPromptStable}
                    onPaste={onComposerPasteStable}
                    placeholder={
                      isComposerApprovalState
                        ? activePendingApproval?.supportsFeedback
                          ? gt`Send feedback to decline this request`
                          : gt`Send a message to decline and redirect the agent`
                        : activePendingProgress
                          ? isChoiceOnlyPendingQuestion
                            ? "Choose an option above"
                            : activePendingProgress.activeQuestion?.options.length === 0
                              ? gt`Type your answer`
                              : gt`Type your own answer, or leave this blank to use the selected option`
                          : showPlanFollowUpPrompt && activeProposedPlan
                            ? "Add feedback to refine the plan, or leave this blank to implement it"
                            : projectSelectionRequired
                              ? "Choose a project above to start a thread"
                              : showProviderUnavailable
                                ? "Enable a provider in Settings to send a message"
                                : phase === "disconnected"
                                  ? DISCONNECTED_COMPOSER_PLACEHOLDER
                                  : (offeredPromptSuggestion ??
                                    "Ask anything, @tag files/folders, $use skills, or / for commands")
                    }
                    placeholderSuffix={
                      offeredPromptSuggestion !== null ? (
                        // The placeholder ignores pointer events so clicks reach the editor; only this hint opts back in.
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={gt`Use suggested prompt`}
                          className="pointer-events-auto relative ms-2 -top-px inline-flex cursor-pointer rounded pointer-coarse:after:absolute pointer-coarse:after:left-1/2 pointer-coarse:after:top-1/2 pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 [&:hover_kbd]:text-foreground"
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => {
                            const accepted = promptSuggestionToAccept(
                              offeredPromptSuggestion,
                              promptRef.current,
                            );
                            if (accepted !== null) applyPromptReplacementStable(0, 0, accepted);
                          }}
                        >
                          <span className="pointer-coarse:hidden">
                            <Kbd dir="ltr" variant="outline">
                              ⇥ Tab
                            </Kbd>
                          </span>
                          <span
                            aria-hidden="true"
                            className="hidden h-5 items-center justify-center rounded-full border border-foreground/15 px-1.5 text-muted-foreground pointer-coarse:inline-flex"
                          >
                            <ArrowRightIcon className="size-3.5" />
                          </span>
                        </button>
                      ) : undefined
                    }
                    citationVoiceDraft={citationVoiceDraft}
                    workspaceUnavailable={isChoiceOnlyPendingQuestion}
                    disabled={
                      isConnecting ||
                      projectSelectionRequired ||
                      isChoiceOnlyPendingQuestion ||
                      activePendingIsResponding ||
                      speechInput.freezesEditor
                    }
                  />
                </ComposerContextActionsContext>
                {showMobilePendingAnswerActions ? (
                  <div
                    data-chat-composer-mobile-pending-actions="true"
                    className="absolute bottom-0 right-0 flex items-center justify-end gap-1"
                  >
                    <ComposerPrimaryActions
                      compact
                      canOperateThread={canOperateThread}
                      pendingAction={pendingPrimaryAction}
                      isRunning={false}
                      canInterrupt={false}
                      showPlanFollowUpPrompt={false}
                      promptHasText={false}
                      isSendBusy={isSendBusy}
                      sendDisabledReason={primaryActionSendDisabledReason}
                      isEnvironmentUnavailable={primaryActionEnvironmentUnavailable}
                      isConnecting={isConnecting}
                      unavailableStatus={composerUnavailableStatus}
                      isPreparingWorktree={false}
                      hasSendableContent={false}
                      preserveComposerFocusOnPointerDown
                      onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                      onInterrupt={handleInterruptPrimaryActionStable}
                      onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryActionStable}
                    />
                  </div>
                ) : null}
              </div>
            </div>

            {keys.length > 0 ? (
              <div className="px-3 pb-2">
                <PastedSecretChips
                  items={keys}
                  savedNames={savedNames}
                  busy={savingKeys}
                  onRemove={removeKey}
                  onPlain={pastePlainKey}
                  onRename={renameKey}
                  onReplace={replaceKey}
                />
              </div>
            ) : null}
            <ComposerPromptLengthValidation
              message={providerInputSubmissionError?.message ?? composerSubmissionError}
            />

            {speechInput.preview ? (
              // column-reverse pins the scroll to the bottom; the single inner div keeps the text in normal order.
              <div
                aria-label={gt`Live transcription`}
                className="mx-3 mb-3 flex max-h-32 flex-col-reverse overflow-y-auto rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap sm:mx-4"
              >
                <div>
                  <span>{speechInput.preview.committed}</span>
                  <span className="text-muted-foreground">{speechInput.preview.tentative}</span>
                </div>
              </div>
            ) : null}
            {isComposerCollapsedMobile &&
            speechInput.state.phase === "idle" &&
            !speechInput.setup.open ? null : (
              <ComposerFooter.Root
                data-chat-composer-footer-compact={isComposerFooterCompact ? "true" : "false"}
                className={cn(
                  "flex min-w-0 flex-nowrap items-center justify-between gap-2 overflow-visible px-3 pb-3 sm:px-4 sm:pb-4",
                  pendingUserInputs.length > 0 && "pt-2",
                  isComposerFooterCompact ? "gap-1.5" : "gap-2 sm:gap-0",
                  showMobilePendingAnswerActions &&
                    keys.length === 0 &&
                    speechInput.state.phase === "idle" &&
                    "hidden sm:flex",
                )}
              >
                <ComposerFooter.Controls
                  ref={attachExpandedComposerControls}
                  className={cn(
                    "relative -m-1 -ms-3.5 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1 ps-3.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                    dictationTakesFooter && "hidden",
                  )}
                >
                  {keys.length > 0 ? (
                    <Button
                      type="button"
                      size="xs"
                      disabled={duplicateNames || !canStorePastedSecrets || savingKeys}
                      onClick={() => secureKeysStable()}
                    >
                      {keys.length === 1
                        ? gt`Secure key`
                        : gt`Secure all (${{ count: keys.length }})`}
                    </Button>
                  ) : null}
                  {composerControlsCollapsed ? null : composerControls}
                </ComposerFooter.Controls>

                <ComposerFooter.Actions
                  data-chat-composer-transition-actions="true"
                  data-chat-composer-primary-actions-compact={
                    isComposerPrimaryActionsCompact ? "true" : "false"
                  }
                >
                  {showComposerAttachAction && !dictationTakesFooter ? (
                    <>
                      <ComposerAttachButton
                        onOpenPicker={openAttachmentPicker}
                        onPickFolder={canPickLocalFolder ? pickComposerFolderStable : undefined}
                        onAddSecret={
                          canStorePastedSecrets && !requiresSelections ? openAddSecret : undefined
                        }
                      />
                    </>
                  ) : null}
                  <ComposerFooterPrimaryActions
                    compact={isComposerPrimaryActionsCompact}
                    key={`${environmentId}:${activeThreadId ?? "new"}`}
                    canOperateThread={canOperateThread}
                    activeContextWindow={
                      settings.contextWindowMeterEnabled ? activeContextWindow : null
                    }
                    reserveContextWindowMeter={reserveContextWindowMeter}
                    activeThreadModelDisplayName={activeThreadModelDisplayName}
                    pendingAction={pendingPrimaryAction}
                    isRunning={(phase === "running" || phase === "connecting") && !draftRunsLocally}
                    canInterrupt={canInterrupt}
                    runId={activeThread?.runtime?.activeRunId ?? null}
                    followUpBehavior={followUpBehavior}
                    canSteer={canSteer}
                    alternateShortcutLabel={alternateSendShortcutLabel}
                    showPlanFollowUpPrompt={
                      pendingUserInputs.length === 0 && showPlanFollowUpPrompt
                    }
                    promptHasText={prompt.trim().length > 0 || voiceInputActive}
                    voiceInputActive={voiceInputActive}
                    isSendBusy={isSendBusy}
                    isSendHeld={composerSendHeld}
                    sendDisabledReason={primaryActionSendDisabledReason}
                    isEnvironmentUnavailable={primaryActionEnvironmentUnavailable}
                    isConnecting={isConnecting}
                    unavailableStatus={composerUnavailableStatus}
                    isPreparingWorktree={isPreparingWorktree}
                    hasSendableContent={hasMessageToSend || voiceInputActive}
                    canResume={showResumeAction}
                    preserveComposerFocusOnPointerDown={isMobileViewport}
                    isEditingQueuedMessage={isEditingQueuedMessage}
                    onSubmitMessage={handleSubmitMessageStable}
                    onResume={onResume}
                    onPreviousPendingQuestion={onPreviousActivePendingUserInputQuestion}
                    onInterrupt={handleInterruptPrimaryActionStable}
                    stopShortcutLabel={stopShortcutLabel}
                    stopRef={footerStopRef}
                    onImplementPlanInNewThread={handleImplementPlanInNewThreadPrimaryActionStable}
                    compactBeforeSendTokens={props.resumeCompactionTokens}
                    hideCompactToggle={dictationTakesFooter}
                    keepFullHistory={props.keepFullHistory}
                    onToggleKeepFullHistory={props.onToggleKeepFullHistory}
                    compactDisabled={
                      compactDisabled || noProviderAvailable || isSendBusy || isConnecting
                    }
                    compactDisabledReason={resolvedCompactDisabledReason}
                    {...(compactCommandAvailable
                      ? { onCompactContext: compactThreadContextStable }
                      : {})}
                  >
                    {speechInput.available ? (
                      <ComposerSpeechControls
                        state={speechInput.state}
                        shortcutLabel={dictationShortcutLabel}
                        rawAudio={speechInput.rawAudio}
                        disabled={dictationDisabled}
                        onStart={startDictation}
                        onPrewarm={speechInput.prewarm}
                        onStop={stopDictation}
                        onCancel={cancelDictation}
                        onSkipPostProcessing={skipDictationPostProcessing}
                      />
                    ) : null}
                    <VoiceInputSetup
                      environmentId={speechInput.transcriptionEnvironmentId}
                      open={speechInput.setup.open}
                      step={speechInput.setup.step}
                      status={speechInput.status}
                      model={speechInput.setup.model}
                      language={speechInput.setup.language}
                      downloading={speechInput.setup.downloading}
                      error={speechInput.setup.error}
                      onOpenChange={speechInput.setup.setOpen}
                      onRetryCatalog={speechInput.setup.retryCatalog}
                      onDownload={downloadSpeechModel}
                      onCancelDownload={cancelSpeechModelDownload}
                      onStartRecording={startSetupRecording}
                    />
                  </ComposerFooterPrimaryActions>
                </ComposerFooter.Actions>
              </ComposerFooter.Root>
            )}
            {showInlineRestingControls ? (
              <div className="h-8">
                <div
                  ref={setInlineRestingControlsHost}
                  className="absolute bottom-2 inset-x-4 min-w-0"
                >
                  <div
                    ref={restingComposerControlsRef}
                    data-chat-composer-resting-controls="true"
                    aria-hidden={restingControlsVisible ? undefined : true}
                    inert={restingControlsVisible ? undefined : true}
                    className={cn(
                      "relative flex w-max min-w-0 max-w-full items-center gap-1 text-muted-foreground/70 [&_button]:text-xs!",
                      !restingControlsVisible && "invisible",
                    )}
                  >
                    {composerControls}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </form>
  );
  return (
    <>
      {composerForm}
      {addingSecret ? (
        <AddSecretDialog
          environmentId={environmentId}
          takenNames={addingSecret.takenNames}
          onAdd={addSecret}
          close={() => setAddingSecret(null)}
        />
      ) : null}
      {addProviderRequest ? (
        <Suspense fallback={null}>
          <LazyComposerAddProviderDialog
            environmentId={addProviderRequest.environmentId}
            onClose={() =>
              setAddProviderRequest((current) => (current === addProviderRequest ? null : current))
            }
          />
        </Suspense>
      ) : null}
    </>
  );
});
