import type { ChatViewComposerHandle } from "../ChatView";
import { quoteAssistantCitations } from "@d4research/shared/assistantCitations";
import {
  D4AgentError,
  DEFAULT_SERVER_SETTINGS,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  resolveD4AgentTaskModelSelection,
  supportsD4AgentDriver,
  type D4AgentState,
  type EnvironmentId,
  type ModelSelection,
  type ThreadId,
} from "@d4research/contracts";
import {
  agentDraftMovedNotice,
  agentDraftOrigin,
  agentMentionOptions,
  agentMentionQuery,
  insertAgentMention,
  type AgentDraftOrigin,
} from "@d4research/client-runtime/d4-agent-references";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@d4research/client-runtime/state/runtime";
import { fileAttachmentTooLargeMessage } from "@d4research/client-runtime/state/attachments";
import { createModelSelection } from "@d4research/shared/model";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PaperclipIcon, PlusIcon, XIcon } from "lucide-react";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { useMergedSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useVoiceConversation } from "../../hooks/useVoiceConversation";
import { prepareImageForAttachment } from "../../lib/imageCompression";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useProjects, useThreadShell, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { usePreparedConnection } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { deriveCanInterruptRunningThread } from "../../session-logic";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { VoiceConversationButton } from "../chat/VoiceConversationControl";
import {
  classifyComposerAttachmentFile,
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles";
import { Button } from "../ui/button";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "../ComposerPromptEditor";
import { ComposerBanner } from "../chat/ComposerBanner";
import { ComposerControl, ComposerControlIcon } from "../chat/ComposerControl";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import { ComposerSurface } from "../chat/ComposerSurface";
import { ComposerFooter } from "../chat/ComposerFooter";
import { d4AgentTaskFailureMessage } from "./d4AgentTaskFeedback";
import { isSessionNotice } from "./d4AgentPresentation";
import { NiaVoiceMode, requestNiaVoiceSummary } from "./NiaVoiceMode";
import type { ComposerDraftContextRecords } from "../composerContextPresentation";

type DraftAttachment = ComposerImageAttachment | ComposerFileAttachment;
const EMPTY_CONTEXT_RECORDS: ComposerDraftContextRecords = new Map();
const MAX_PROMPT_LENGTH = 16000;
const noop = () => {};
const isD4AgentError = Schema.is(D4AgentError);

export function D4AgentComposer({
  ref,
  environmentId,
  state,
  active,
  refresh,
  banner,
  onSending,
  onSent,
}: {
  ref?: Ref<ChatViewComposerHandle>;
  environmentId: EnvironmentId;
  state: D4AgentState;
  active: boolean;
  refresh: () => void;
  banner?: ReactNode;
  /** A send that starts a turn now, not one queued behind the running turn. */
  onSending?: () => void;
  onSent?: (threadId: ThreadId) => void;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useAtomValue(serverEnvironment.sendD4AgentMessage.permissionAtom(environmentId));
  const canConfigure = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const send = useAtomCommand(serverEnvironment.sendD4AgentMessage);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const agentShell = useThreadShell(
    state.threadId ? { environmentId, threadId: state.threadId } : null,
  );
  const canInterrupt = deriveCanInterruptRunningThread(
    state.threadId !== null,
    agentShell?.runtime ?? null,
  );
  const providersByEnvironment = useEnvironmentProviders();
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const focusAfterMention = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus after a mention insert commits
  useLayoutEffect(() => {
    if (!focusAfterMention.current) return;
    focusAfterMention.current = false;
    editorRef.current?.focusAtEnd();
  });
  const [origin, setOrigin] = useState<AgentDraftOrigin | null>(null);
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const draftAttachments = useRef(attachments);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the unmount cleanup the latest attachments
  useLayoutEffect(() => {
    draftAttachments.current = attachments;
  }, [attachments]);
  const pending = useRef(0);
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const uploads = useAttachmentUploadStore((store) => store.uploadsByImageId);
  const enabled = config?.settings.d4Agent.enabled === true;
  const disabled = !enabled || !allowed || sending;
  const moved = agentDraftMovedNotice(origin, state);
  const bindDraft = () => setOrigin((current) => current ?? agentDraftOrigin(state));
  useImperativeHandle(ref, () => ({
    getPrompt: () => text,
    insertTextAtEnd: (inserted) => {
      const next = `${text.trimEnd()}${text.trim() ? "\n\n" : ""}${quoteAssistantCitations(inserted).trimStart()}`;
      if (disabled || moved || next.length > MAX_PROMPT_LENGTH) return false;
      bindDraft();
      focusAfterMention.current = true;
      setText(next);
      return true;
    },
  }));
  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useMergedSettings(config?.settings ?? DEFAULT_SERVER_SETTINGS);
  const fallbackSelection = settings ? resolveAppModelSelectionState(settings, providers) : null;
  const selection = settings ? (settings.d4Agent.modelSelection ?? fallbackSelection) : null;
  // Both models are server settings, so every client shows and changes the same ones. Never fall
  // back to Nia's picker default: the task model has its own default.
  const taskSelection = settings ? resolveD4AgentTaskModelSelection(settings.d4Agent) : null;
  const allEntries = settings ? providerInstanceEntriesFor(providers, settings, null) : [];
  const entries = allEntries.filter((entry) => supportsD4AgentDriver(entry.driverKind));
  const entry = entries.find((candidate) => candidate.instanceId === selection?.instanceId);
  const modelOptions =
    settings && selection
      ? getCustomModelOptionsByInstance(settings, providers, selection.instanceId, selection.model)
      : new Map();
  const taskModelOptions =
    settings && taskSelection
      ? getCustomModelOptionsByInstance(
          settings,
          providers,
          taskSelection.instanceId,
          taskSelection.model,
        )
      : new Map();
  const uploadLimit = environmentFileUploadLimit(
    config,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const capability = {
    attachmentUploadsCapabilityKnown: config !== null,
    supportsAttachmentUploads: config?.environment.capabilities.attachmentUploads === true,
    ...uploadLimit,
  };
  const stagingLimit = fileAttachmentStagingLimit(capability);
  const attachmentBlock = fileAttachmentCapabilityBlockReason({
    ...capability,
    files: attachments.filter((attachment) => attachment.type === "file"),
    environmentId,
  });
  const mentions = agentMentionOptions({
    environmentId,
    context: state.brainContext,
    agentProjectId: state.projectId,
    settings,
    projects,
    threads,
    query: agentMentionQuery(text),
  });

  if (!text.trim() && attachments.length === 0 && !preparing && origin !== null) setOrigin(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases draft attachments and preview URLs on unmount
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseDraftAttachments(draftAttachments.current);
      for (const attachment of draftAttachments.current)
        if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
    };
  }, []);

  const saveSelection = async (
    patch: { modelSelection: ModelSelection } | { taskModelSelection: ModelSelection },
  ) => {
    if (!settings || !canConfigure || saving) return;
    setSaving(true);
    await (async () => {
      const result = await updateSettings({
        environmentId,
        input: { patch: { d4Agent: { ...settings.d4Agent, ...patch } } },
      });
      if (result._tag === "Failure") setError("Could not save Nia settings.");
    })()
      .catch(() => {
        setError("Could not save Nia settings.");
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const addFiles = async (files: File[]) => {
    if (disabled || files.length === 0) return;
    bindDraft();
    const slots = Math.max(
      0,
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS - draftAttachments.current.length - pending.current,
    );
    const accepted = files.slice(0, slots);
    if (files.length > slots)
      setError(`You can add up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} attachments per message.`);
    pending.current += accepted.length;
    setPreparing(pending.current > 0);
    for (const input of accepted) {
      await (async () => {
        const kind = classifyComposerAttachmentFile(input);
        if (kind === "unsupported-image")
          throw new Error(
            `'${input.name}' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.`,
          );
        let attachment: DraftAttachment;
        if (kind === "image") {
          const prepared = await prepareImageForAttachment(
            normalizeComposerImageFileMimeType(input),
            PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
          );
          if (!prepared.ok)
            throw new Error(
              prepared.reason === "unreadable"
                ? `'${input.name}' could not be read as an image.`
                : `'${input.name}' is too large to attach, even after compression.`,
            );
          const file = prepared.file;
          attachment = {
            type: "image",
            id: randomUUID(),
            name: file.name || "image",
            mimeType: file.type,
            sizeBytes: file.size,
            file,
            previewUrl: URL.createObjectURL(file),
          };
        } else {
          if (stagingLimit === null)
            throw new Error("This server does not support file attachments.");
          if (input.size <= 0) throw new Error(`'${input.name}' is empty or could not be read.`);
          if (input.size > stagingLimit)
            throw new Error(fileAttachmentTooLargeMessage(input.name, stagingLimit));
          const mimeType = input.type || "application/octet-stream";
          const file =
            input.type === mimeType
              ? input
              : new File([input], input.name, { type: mimeType, lastModified: input.lastModified });
          attachment = {
            type: "file",
            id: randomUUID(),
            name: file.name || "file",
            mimeType,
            sizeBytes: file.size,
            file,
          };
        }
        if (!mounted.current) {
          if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
          return;
        }
        draftAttachments.current = [...draftAttachments.current, attachment];
        setAttachments(draftAttachments.current);
        startAttachmentUpload({ environmentId, image: attachment });
      })()
        .catch((failure) => {
          if (mounted.current)
            setError(failure instanceof Error ? failure.message : "Upload failed");
        })
        .finally(() => {
          pending.current -= 1;
          if (mounted.current) setPreparing(pending.current > 0);
        });
    }
  };

  const submit = async (followUpBehavior: "queue" | "steer" = "queue", voiceText?: string) => {
    const submitted = (voiceText ?? text).slice(0, MAX_PROMPT_LENGTH);
    if (
      sendingRef.current ||
      disabled ||
      pending.current > 0 ||
      moved ||
      attachmentBlock ||
      (!submitted.trim() && attachments.length === 0)
    )
      return;
    const target = origin ?? agentDraftOrigin(state);
    const submittedAttachments = attachments;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    if (!active || followUpBehavior === "steer") onSending?.();
    await (async () => {
      await awaitAttachmentUploads(submittedAttachments.map((attachment) => attachment.id));
      const uploaded = getUploadedAttachments({ environmentId, images: submittedAttachments });
      if (uploaded === null) {
        setError("Could not upload attachments. Your draft is preserved.");
        return;
      }
      const result = await send({
        environmentId,
        input: {
          text: submitted.trim(),
          attachments: uploaded,
          taskModelSelection: taskSelection,
          followUpBehavior,
          expectedContext: target.context,
          expectedThreadId: target.threadId,
        },
      });
      if (result._tag === "Failure") {
        const failure = squashAtomCommandFailure(result);
        const stale = isD4AgentError(failure) && failure.reason === "stale";
        setError(
          stale
            ? "Not sent: Nia's context or session changed after you wrote this. Your draft is preserved. Check it, then send again."
            : d4AgentTaskFailureMessage({
                failure,
                preserved: "Your draft is preserved.",
                providers,
                selection: taskSelection,
              }),
        );
        if (stale) refresh();
      } else {
        onSent?.(result.value.threadId);
        setText((current) => (current === submitted || voiceText !== undefined ? "" : current));
        const ids = new Set(submittedAttachments.map((attachment) => attachment.id));
        draftAttachments.current = draftAttachments.current.filter(
          (attachment) => !ids.has(attachment.id),
        );
        setAttachments(draftAttachments.current);
        releaseDraftAttachments(submittedAttachments);
        for (const attachment of submittedAttachments)
          if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
        refresh();
      }
    })()
      .catch(() => {
        setError("Could not send this message. Your draft is preserved.");
      })
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });
  };
  const canSend =
    !disabled &&
    !preparing &&
    !moved &&
    !attachmentBlock &&
    (text.trim().length > 0 || attachments.length > 0);
  return (
    <ComposerSurface.Shell className="[--glass-opacity:100%]">
      <form
        data-chat-composer-form="true"
        className="relative"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {agentMentionQuery(text) !== null && enabled && allowed ? (
          <div
            aria-label="Mention a thread, project, or pipeline"
            className="absolute inset-x-0 bottom-full z-30 mb-2 max-h-48 space-y-1 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 shadow-lg"
          >
            {mentions.map((mention) => (
              <div key={`${mention.kind}:${mention.id}`}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const next = insertAgentMention(text, mention).slice(0, MAX_PROMPT_LENGTH);
                    focusAfterMention.current = true;
                    setText(next);
                    setCursor(next.length);
                    bindDraft();
                  }}
                >
                  {mention.kind} · {mention.title}
                </Button>
              </div>
            ))}
            {mentions.length === 0 ? (
              <p className="text-sm text-muted-foreground">No matching references.</p>
            ) : null}
          </div>
        ) : null}
        {banner ? (
          <ComposerBanner.Attachment>
            <ComposerBanner.Root>{banner}</ComposerBanner.Root>
          </ComposerBanner.Attachment>
        ) : null}
        {preparing ? (
          <ComposerBanner.Attachment>
            <ComposerBanner.Root>
              <ComposerBanner.Row>
                <ComposerBanner.Content role="status">
                  Preparing attachments…
                </ComposerBanner.Content>
              </ComposerBanner.Row>
            </ComposerBanner.Root>
          </ComposerBanner.Attachment>
        ) : null}
        {attachmentBlock ? (
          <ComposerBanner.Attachment>
            <ComposerBanner.Root variant="error">
              <ComposerBanner.Row>
                <ComposerBanner.Content role="status">{attachmentBlock}</ComposerBanner.Content>
              </ComposerBanner.Row>
            </ComposerBanner.Root>
          </ComposerBanner.Attachment>
        ) : null}
        {moved ? (
          <ComposerBanner.Attachment>
            <ComposerBanner.Root variant="warning">
              <ComposerBanner.Row layout="wrap-actions">
                <ComposerBanner.Content role="status">{moved.message}</ComposerBanner.Content>
                <ComposerBanner.Actions>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setOrigin(agentDraftOrigin(state));
                      setError(null);
                    }}
                  >
                    {moved.reassignLabel}
                  </Button>
                </ComposerBanner.Actions>
              </ComposerBanner.Row>
            </ComposerBanner.Root>
          </ComposerBanner.Attachment>
        ) : null}
        {error ? (
          <ComposerBanner.Attachment>
            <ComposerBanner.Root variant="error">
              <ComposerBanner.Row>
                <ComposerBanner.Content role="alert">{error}</ComposerBanner.Content>
              </ComposerBanner.Row>
            </ComposerBanner.Root>
          </ComposerBanner.Attachment>
        ) : null}
        <ComposerSurface.Host>
          <ComposerSurface.Main
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDrop={(event) => {
              if (event.dataTransfer.files.length) {
                event.preventDefault();
                void addFiles(Array.from(event.dataTransfer.files));
              }
            }}
          >
            <div className="px-3 pt-3.5 pb-2 sm:px-4 sm:pt-4">
              {attachments.length ? (
                <div aria-label="Attachments" className="mb-3 flex max-w-full flex-wrap gap-2">
                  {attachments.map((attachment) => {
                    const upload = uploads[attachment.id];
                    return (
                      <div
                        key={attachment.id}
                        className={
                          attachment.type === "image"
                            ? "relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border/80 bg-background"
                            : "flex max-w-full items-center gap-2 rounded-lg border border-border/80 bg-background px-2 py-1 text-xs"
                        }
                      >
                        {attachment.type === "image" ? (
                          <ComposerImageThumbnail
                            file={attachment.file}
                            alt={attachment.name}
                            className="h-full w-full object-cover"
                            fallback={
                              <div className="flex h-full items-center justify-center">
                                <PaperclipIcon className="size-4" />
                              </div>
                            }
                          />
                        ) : (
                          <PaperclipIcon className="size-4 shrink-0" />
                        )}
                        {attachment.type === "file" ? (
                          <span className="truncate">{attachment.name}</span>
                        ) : null}
                        {upload?.status === "uploading" ? (
                          <span
                            role="status"
                            className={
                              attachment.type === "image"
                                ? "absolute inset-x-0 bottom-0 bg-background/85 px-1 text-center text-3xs"
                                : undefined
                            }
                          >
                            {Math.round(upload.progress * 100)}%
                          </span>
                        ) : null}
                        {upload?.status === "failed" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="overlay"
                            className={
                              attachment.type === "image" ? "absolute bottom-0 left-0" : undefined
                            }
                            disabled={disabled}
                            onClick={() =>
                              retryAttachmentUpload({ environmentId, image: attachment })
                            }
                          >
                            Retry
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="icon-xs"
                          variant={attachment.type === "image" ? "media-close" : "ghost"}
                          className={
                            attachment.type === "image" ? "absolute right-1 top-1" : undefined
                          }
                          aria-label={`Remove ${attachment.name}`}
                          disabled={sending}
                          onClick={() => {
                            draftAttachments.current = draftAttachments.current.filter(
                              (item) => item.id !== attachment.id,
                            );
                            setAttachments(draftAttachments.current);
                            releaseDraftAttachments([attachment]);
                            if (attachment.type === "image")
                              URL.revokeObjectURL(attachment.previewUrl);
                          }}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <ComposerPromptEditor
                value={text}
                cursor={cursor}
                literalText
                maxLength={MAX_PROMPT_LENGTH}
                contextRecords={EMPTY_CONTEXT_RECORDS}
                skills={[]}
                editorRef={editorRef}
                ariaLabel="Message Nia"
                placeholder="Message Nia"
                disabled={disabled}
                onChange={(value, nextCursor) => {
                  setText(value.slice(0, MAX_PROMPT_LENGTH));
                  setCursor(Math.min(nextCursor, MAX_PROMPT_LENGTH));
                  if (value.trim()) bindDraft();
                }}
                onCommandKeyDown={(key, event) => {
                  if (key !== "Enter" || event.shiftKey || event.isComposing) return false;
                  void submit(active && (event.metaKey || event.ctrlKey) ? "steer" : "queue");
                  return true;
                }}
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData.files);
                  if (files.length) {
                    event.preventDefault();
                    void addFiles(files);
                  }
                }}
              />
            </div>
            <ComposerFooter.Root className="max-sm:flex-wrap">
              <ComposerFooter.Controls className="max-sm:basis-full">
                <ComposerControl
                  aria-label="Attach files"
                  disabled={disabled || preparing || !capability.supportsAttachmentUploads}
                  onClick={() => fileInput.current?.click()}
                >
                  <ComposerControlIcon icon={PlusIcon} />
                </ComposerControl>
                {selection ? (
                  <ProviderModelPicker
                    environmentId={environmentId}
                    activeInstanceId={selection.instanceId}
                    model={selection.model}
                    lockedProvider={null}
                    instanceEntries={entries}
                    modelOptionsByInstance={modelOptions}
                    triggerAriaLabel="Nia model"
                    triggerClassName="min-w-32 flex-1 text-start"
                    disabled={!canConfigure || saving || sending}
                    onInstanceModelChange={(instanceId, model) =>
                      void saveSelection({
                        modelSelection: createModelSelection(instanceId, model),
                      })
                    }
                  />
                ) : null}
                {selection && entry ? (
                  <TraitsPicker
                    provider={entry.driverKind}
                    instanceId={selection.instanceId}
                    models={entry.models}
                    model={selection.model}
                    onPromptEdit={(edit) => {
                      const value = edit(text);
                      setText(value.slice(0, MAX_PROMPT_LENGTH));
                      setCursor(Math.min(value.length, MAX_PROMPT_LENGTH));
                      bindDraft();
                    }}
                    modelOptions={selection.options}
                    onModelOptionsChange={(options) =>
                      void saveSelection({
                        modelSelection: createModelSelection(
                          selection.instanceId,
                          selection.model,
                          options,
                        ),
                      })
                    }
                    allowPromptInjectedEffort={false}
                    disabled={!canConfigure || saving || sending}
                  />
                ) : null}
                {taskSelection ? (
                  <ProviderModelPicker
                    environmentId={environmentId}
                    activeInstanceId={taskSelection.instanceId}
                    model={taskSelection.model}
                    lockedProvider={null}
                    instanceEntries={allEntries}
                    modelOptionsByInstance={taskModelOptions}
                    triggerAriaLabel="Nia task model"
                    triggerClassName="min-w-32 flex-1 text-start"
                    disabled={!canConfigure || saving || sending}
                    onInstanceModelChange={(instanceId, model) =>
                      void saveSelection({
                        taskModelSelection: createModelSelection(instanceId, model),
                      })
                    }
                  />
                ) : null}
              </ComposerFooter.Controls>
              <ComposerFooter.Actions className="ms-auto">
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  aria-label="Attach files input"
                  onChange={(event) => {
                    void addFiles(Array.from(event.target.files ?? []));
                    event.target.value = "";
                  }}
                />

                <NiaVoice
                  key={`${environmentId}:${state.brainContext}:${state.threadId}`}
                  environmentId={environmentId}
                  state={state}
                  error={error}
                  disabled={
                    disabled ||
                    preparing ||
                    moved !== null ||
                    attachments.length > 0 ||
                    text.trim().length > 0
                  }
                  onTranscript={(transcript) => {
                    if (disabled || preparing || moved || attachments.length || text.trim())
                      return false;
                    setText(transcript.slice(0, MAX_PROMPT_LENGTH));
                    setCursor(Math.min(transcript.length, MAX_PROMPT_LENGTH));
                    bindDraft();
                    void submit("queue", transcript);
                    return true;
                  }}
                  onError={setError}
                />

                <ComposerPrimaryActions
                  compact={false}
                  canOperateThread={enabled && allowed}
                  pendingAction={null}
                  isRunning={active}
                  canInterrupt={canInterrupt}
                  followUpBehavior="queue"
                  showPlanFollowUpPrompt={false}
                  promptHasText={text.trim().length > 0}
                  isSendBusy={sending}
                  sendDisabledReason={
                    attachmentBlock ??
                    moved?.message ??
                    (preparing ? "Preparing attachments…" : null)
                  }
                  isConnecting={false}
                  isEnvironmentUnavailable={false}
                  isPreparingWorktree={false}
                  hasSendableContent={canSend}
                  onSubmitMessage={(event) => {
                    event.preventDefault();
                    void submit(active && (event.metaKey || event.ctrlKey) ? "steer" : "queue");
                  }}
                  onPreviousPendingQuestion={noop}
                  onInterrupt={() => {
                    if (state.threadId === null) return;
                    void interrupt({ environmentId, input: { threadId: state.threadId } }).then(
                      (result) => {
                        if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
                          setError("Could not stop Nia's turn.");
                      },
                    );
                  }}
                  onImplementPlanInNewThread={noop}
                />
              </ComposerFooter.Actions>
            </ComposerFooter.Root>
          </ComposerSurface.Main>
        </ComposerSurface.Host>
      </form>
    </ComposerSurface.Shell>
  );
}

function NiaVoice({
  environmentId,
  state,
  disabled,
  error,
  onTranscript,
  onError,
}: {
  environmentId: EnvironmentId;
  state: D4AgentState;
  disabled: boolean;
  error: string | null;
  onTranscript: (text: string) => boolean;
  onError: (message: string) => void;
}) {
  const transcript = state.transcript ?? [];
  const voice = useVoiceConversation({
    messages: transcript
      .filter((entry) => entry.role !== "system")
      .map((entry) => ({
        id: entry.id,
        role: entry.role === "assistant" ? ("assistant" as const) : ("user" as const),
        text: entry.text,
        streaming: false,
      })),
    onTranscript,
    onError,
    summarize: (text) => requestNiaVoiceSummary(environmentId, text),
  });
  // Voice mode shows the conversation spoken since it opened, not the whole history.
  const [baseline, setBaseline] = useState<ReadonlySet<string>>(() => new Set());
  const stop = useRef(voice.stopConversation);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the Escape and error handlers pointed at the latest stop function.
  useLayoutEffect(() => {
    stop.current = voice.stopConversation;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an error stops the live voice session, an external system
  useEffect(() => {
    if (error) stop.current();
  }, [error]);
  const end = () => stop.current();
  const toggle = () => {
    if (!voice.active) setBaseline(new Set(transcript.map((entry) => entry.id)));
    voice.toggleConversation();
  };
  return (
    <>
      <VoiceConversationButton {...voice} disabled={disabled && !voice.active} onToggle={toggle} />
      {voice.active ? (
        <NiaVoiceMode
          environmentId={environmentId}
          entries={transcript.filter(
            (entry) =>
              !baseline.has(entry.id) && entry.role !== "system" && !isSessionNotice(entry),
          )}
          status={voice.status}
          levelRef={voice.levelRef}
          heard={voice.heard}
          spoken={voice.spoken}
          hasOriginalReply={voice.hasOriginalReply}
          onStop={end}
        />
      ) : null}
    </>
  );
}
