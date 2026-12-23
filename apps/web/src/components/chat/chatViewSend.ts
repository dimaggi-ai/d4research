import {
  CommandId,
  type ComposerContextRecord,
  type EnvironmentId,
  type ModelSelection,
  type ScopedThreadRef,
  type ThreadId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ResponseContextRecord,
} from "@d4research/contracts";
import { Atom } from "effect/reactivity";
import { getMessages, msg, plural, part } from "gt-react";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@d4research/client-runtime/state/runtime";
import {
  getUploadedAttachments,
  readAttachmentUpload,
  refreshExpiredAttachmentUploads,
} from "../../lib/attachmentUploadQueue";
import { findRevertCheckpoint } from "@d4research/client-runtime/state/thread-checkpoints";
import { type ChatMessage } from "../../types";
import { randomUUID } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
  terminalContextDedupKey,
  useComposerDraftStore,
  DraftId,
} from "../../composerDraftStore";
import {
  cloneComposerImageForRetry,
  type ComposerSendSnapshot,
  readFileAsDataUrl,
  prepareRevertedMessageAttachments,
  waitForRevertedMessage,
} from "../ChatView.logic";
import { readPreparedConnection } from "../../state/session";
import { recallComposerMessage } from "./composerPromptHistory";
import {
  asKnownContextRecord,
  copyableAttachmentContextRecord,
  fileContextReference,
  imageContextReference,
  responseContextReference,
  reviewCommentContextId,
  reviewCommentContextReference,
  reviewCommentFromRecord,
  terminalContextDraftFromRecord,
  terminalContextReference,
} from "../../lib/composerContextRecords";
import type { TerminalContextDraft } from "../../lib/terminalContext";
import type { ReviewCommentContext } from "../../reviewCommentContext";
import {
  collectInlineContextIds,
  formatInlineContextReference,
} from "@d4research/client-runtime/composer-editor/inline-context-references";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextFragment,
} from "@d4research/shared/composerContextClipboard";
import { namedClipboardTarget, writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { rememberCopiedComposerAttachments } from "../../lib/copiedComposerAttachments";

// Kept per route so a send in flight, and the multiple-model selections, survive
// ChatView remounting while the user navigates.
export const draftFanoutSelectionsAtom = Atom.family((_routeKey: string) =>
  Atom.make<ReadonlyArray<ModelSelection> | null>(null).pipe(Atom.keepAlive),
);
const draftSendStateByRouteKey = new Map<
  string,
  {
    readonly sendInFlight: { current: boolean };
    readonly uncertainSubmissions: { current: Map<string, ThreadId> };
  }
>();
export function draftSendState(routeKey: string) {
  let state = draftSendStateByRouteKey.get(routeKey);
  if (!state) {
    state = { sendInFlight: { current: false }, uncertainSubmissions: { current: new Map() } };
    draftSendStateByRouteKey.set(routeKey, state);
  }
  return state;
}

/**
 * Reverts the thread to before `message` and puts that message's text, mentions
 * and attachments back in the composer draft. Returns the restored prompt, or the
 * error to show; on error the draft is untouched.
 */
export async function rewindToMessage(input: {
  readonly message: ChatMessage;
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly threadId: ThreadId;
  readonly turnCount: number;
  readonly restoreFiles: boolean;
  readonly checkpoint: ReturnType<typeof findRevertCheckpoint>;
  readonly draftTarget: ScopedThreadRef | DraftId;
  readonly composerHasPendingAttachments: boolean;
  readonly createAssetUrl: Parameters<
    typeof prepareRevertedMessageAttachments
  >[0]["createAssetUrl"];
  readonly revertThreadCheckpoint: (value: {
    environmentId: EnvironmentId;
    input: {
      commandId: CommandId;
      threadId: ThreadId;
      turnCount: number;
      restoreFiles: boolean;
      checkpointId?: string;
      scopeId?: string;
    };
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<
  | { readonly error: string; readonly prompt?: never }
  | { readonly error: null; readonly prompt: string }
> {
  const m = await getMessages();
  const { message, environmentId, draftTarget } = input;
  try {
    if (input.composerHasPendingAttachments) {
      throw new Error(m(msg("Wait for attachments to finish preparing before rewinding.")));
    }
    const connection = readPreparedConnection(environmentId);
    if (!connection) throw new Error(m(msg("The environment is not connected.")));
    const files = await prepareRevertedMessageAttachments({
      message,
      environmentId,
      httpBaseUrl: connection.httpBaseUrl,
      createAssetUrl: input.createAssetUrl,
    });
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(draftTarget);
    if (
      (draft?.images.length ?? 0) + (draft?.files.length ?? 0) + files.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      throw new Error(
        m(msg("Make room for this message's attachments in the composer before rewinding.")),
      );
    }
    const commandId = CommandId.make(randomUUID());
    const unrestored = await waitForRevertedMessage(
      input.routeThreadRef,
      input.turnCount,
      commandId,
      async () => {
        const result = await input.revertThreadCheckpoint({
          environmentId,
          input: {
            commandId,
            threadId: input.threadId,
            turnCount: input.turnCount,
            restoreFiles: input.restoreFiles,
            ...(input.checkpoint === undefined
              ? {}
              : { checkpointId: input.checkpoint.id, scopeId: input.checkpoint.scopeId }),
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      },
    );
    if (unrestored.length > 0) {
      toastManager.add({
        type: "warning",
        title: m(msg("Some repositories were not rewound")),
        description: m(
          msg`${plural(
            { count: unrestored.length },
            {
              one: part`${{ repositories: unrestored.join(", ") }} had no snapshot from before these turns, so it keeps the changes. Check the uncommitted changes there.`,
              other: part`${{ repositories: unrestored.join(", ") }} had no snapshot from before these turns, so they keep the changes. Check the uncommitted changes there.`,
            },
          )}`,
        ),
      });
    }
    const images: ComposerImageAttachment[] = [];
    const restoredFiles: ComposerFileAttachment[] = [];
    const chipsByAttachmentId = new Map<string, string>();
    files.forEach((file, index) => {
      const attachment = {
        id: randomUUID(),
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
      };
      const original = message.attachments?.[index];
      let reference;
      if (original?.type === "image") {
        const image = {
          ...attachment,
          type: "image" as const,
          previewUrl: URL.createObjectURL(file),
        };
        images.push(image);
        reference = imageContextReference(image);
      } else {
        const restoredFile = { ...attachment, type: "file" as const };
        restoredFiles.push(restoredFile);
        reference = fileContextReference(restoredFile);
      }
      if (original) chipsByAttachmentId.set(original.id, formatInlineContextReference(reference));
    });
    // The sent text names attachments by their old chip ids; point those chips at the copies.
    const attachmentChips = new Map(
      (message.context?.records ?? []).flatMap((record) => {
        const chip =
          (record.kind === "image" || record.kind === "file") && "attachmentId" in record
            ? chipsByAttachmentId.get(record.attachmentId)
            : undefined;
        return chip === undefined ? [] : [[record.contextId, chip] as const];
      }),
    );
    // Terminal excerpts go back as drafts; one the draft already holds keeps its chip.
    const heldTerminalContexts = store.getComposerDraft(draftTarget)?.terminalContexts ?? [];
    const terminalContexts: TerminalContextDraft[] = [];
    for (const candidate of message.context?.records ?? []) {
      const record = asKnownContextRecord(candidate);
      if (record?.kind !== "terminal") continue;
      const held = [...heldTerminalContexts, ...terminalContexts];
      const imported = terminalContextDraftFromRecord(record, input.threadId);
      const kept = held.find(
        (entry) => terminalContextDedupKey(entry) === terminalContextDedupKey(imported),
      );
      const restored =
        kept ??
        (held.some((entry) => entry.id === imported.id)
          ? { ...imported, id: randomUUID() }
          : imported);
      if (!kept) terminalContexts.push(restored);
      attachmentChips.set(
        record.contextId,
        formatInlineContextReference(terminalContextReference(restored)),
      );
    }
    // Diff comments go back as drafts; the store replaces by id, so a held id gets a fresh one.
    const heldReviewComments = store.getComposerDraft(draftTarget)?.reviewComments ?? [];
    const reviewComments: ReviewCommentContext[] = [];
    for (const candidate of message.context?.records ?? []) {
      const record = asKnownContextRecord(candidate);
      if (record?.kind !== "review-comment") continue;
      const imported = reviewCommentFromRecord(record);
      const restored = [...heldReviewComments, ...reviewComments].some(
        (entry) => entry.id === imported.id,
      )
        ? { ...imported, id: randomUUID() }
        : imported;
      reviewComments.push(restored);
      attachmentChips.set(
        record.contextId,
        formatInlineContextReference(reviewCommentContextReference(restored)),
      );
    }
    const currentPrompt = store.getComposerDraft(draftTarget)?.prompt ?? "";
    const { prompt: restoredPrompt, mentions } = recallComposerMessage(message, attachmentChips);
    const nextPrompt =
      restoredPrompt.length === 0
        ? currentPrompt
        : currentPrompt.length > 0
          ? `${currentPrompt}\n\n${restoredPrompt}`
          : restoredPrompt;
    store.setPrompt(draftTarget, nextPrompt);
    // The restored prompt already carries the chips; these add only their records.
    store.addThreadContexts(draftTarget, mentions.threadContexts, { appendReference: false });
    store.addEnvironmentContexts(draftTarget, mentions.environmentContexts, {
      appendReference: false,
    });
    store.addTerminalContexts(
      draftTarget,
      terminalContexts.filter((context) =>
        restoredPrompt.includes(terminalContextReference(context).contextId),
      ),
      { appendReference: false },
    );
    for (const comment of reviewComments) {
      if (restoredPrompt.includes(reviewCommentContextId(comment.id))) {
        store.addReviewComment(draftTarget, comment, { appendReference: false });
      }
    }
    store.addImages(draftTarget, images, { allowDuplicates: true });
    store.addFiles(draftTarget, restoredFiles, { allowDuplicates: true });
    return { error: null, prompt: nextPrompt };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : m(msg("Failed to revert thread state.")),
    };
  }
}

/**
 * The reply leads the message, so its card sits above the text it is about. Text that
 * already points at that response, from a pasted card, keeps its one reference.
 */
export function withReplyReference(prompt: string, replyTo: ResponseContextRecord | null): string {
  return replyTo && !collectInlineContextIds(prompt).includes(replyTo.contextId)
    ? `${formatInlineContextReference(responseContextReference(replyTo))} ${prompt}`
    : prompt;
}

function withRestored<T>(
  existing: ReadonlyArray<T> | undefined,
  restored: ReadonlyArray<T>,
  key: (item: T) => string,
): T[] {
  const kept = existing ?? [];
  return [...kept, ...restored.filter((item) => !kept.some((other) => key(other) === key(item)))];
}

/**
 * Writes a failed send's composer contents back into its draft, after anything
 * typed since. Returns the restored images, which are fresh copies so their
 * preview URLs outlive the optimistic row that held the originals.
 */
export function restoreComposerDraft(
  draftTarget: ScopedThreadRef | DraftId,
  snapshot: ComposerSendSnapshot,
): ComposerImageAttachment[] {
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(draftTarget);
  const images = snapshot.images.map(cloneComposerImageForRetry);
  store.setPrompt(
    draftTarget,
    current?.prompt.trim() ? `${current.prompt}\n\n${snapshot.draftText}` : snapshot.draftText,
  );
  store.setReplyTo(draftTarget, current?.replyTo ?? snapshot.replyTo);
  store.addImages(draftTarget, images);
  store.addFiles(draftTarget, snapshot.files);
  store.setTerminalContexts(
    draftTarget,
    withRestored(current?.terminalContexts, snapshot.terminalContexts, (context) => context.id),
  );
  store.setPreviewAnnotations(
    draftTarget,
    withRestored(current?.previewAnnotations, snapshot.previewAnnotations, (entry) => entry.id),
  );
  store.setReviewComments(
    draftTarget,
    withRestored(current?.reviewComments, snapshot.reviewComments, (comment) => comment.id),
  );
  store.setThreadContexts(
    draftTarget,
    withRestored(current?.threadContexts, snapshot.threadContexts, (record) => record.contextId),
  );
  store.setEnvironmentContexts(
    draftTarget,
    withRestored(
      current?.environmentContexts,
      snapshot.environmentContexts,
      (record) => record.contextId,
    ),
  );
  return images;
}

/**
 * The attachments a turn sends: the server's upload records when it takes uploads, otherwise
 * images inlined as data URLs. Waits for in-flight uploads; rejects when one cannot go out.
 */
export function prepareTurnAttachments(input: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>;
  readonly usesAttachmentUploads: boolean;
  readonly draftTarget: ComposerThreadTarget;
}) {
  const { environmentId, usesAttachmentUploads, draftTarget } = input;
  return Promise.all(
    input.attachments.map(async (attachment) => {
      const m = await getMessages();
      if (usesAttachmentUploads) {
        await refreshExpiredAttachmentUploads({
          environmentId,
          images: [attachment],
          draftTarget,
        });
        const uploaded = getUploadedAttachments({ environmentId, images: [attachment] })?.[0];
        if (!uploaded) {
          throw new Error(m(msg`Attachment '${{ name: attachment.name }}' failed to upload.`));
        }
        return uploaded;
      }
      if (attachment.type !== "image") {
        throw new Error(m(msg("This server does not support file attachments.")));
      }
      return {
        type: "image" as const,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        dataUrl: await readFileAsDataUrl(attachment.file),
        ...(attachment.source ? { source: attachment.source } : {}),
      };
    }),
  );
}

/**
 * Copies a message that could not be sent. Its attachments copy as context records, so pasting
 * the message brings them back.
 */
export async function copyFailedMessage(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly prompt: string;
  readonly records: ReadonlyArray<ComposerContextRecord>;
  readonly attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>;
}): Promise<void> {
  const inlineContextIds = new Set<string>(collectInlineContextIds(input.prompt));
  const records: ComposerContextRecord[] = [];
  const screenshotContextIds = new Set<string>();
  for (const candidate of input.records) {
    const record = asKnownContextRecord(candidate);
    if (record?.kind === "image" || record?.kind === "file") continue;
    if (!inlineContextIds.has(candidate.contextId)) continue;
    records.push(candidate);
    if (record?.kind === "preview-annotation" && record.screenshotContextId) {
      screenshotContextIds.add(record.screenshotContextId);
    }
  }
  const files = new Map<string, File>();
  const standaloneReferences: string[] = [];
  for (const attachment of input.attachments) {
    const record = copyableAttachmentContextRecord(attachment, readAttachmentUpload(attachment.id));
    if (!record) continue;
    records.push(record);
    if (attachment.file) files.set(record.attachmentId, attachment.file);
    if (!inlineContextIds.has(record.contextId) && !screenshotContextIds.has(record.contextId)) {
      standaloneReferences.push(
        formatInlineContextReference({
          kind: record.kind,
          contextId: record.contextId,
          label: record.label,
        }),
      );
    }
  }
  // Attachments sent beside the text get a chip, so the copy carries every one of them.
  const text =
    standaloneReferences.length === 0
      ? input.prompt
      : `${input.prompt}\n${standaloneReferences.join(" ")}`;
  const fragment =
    records.length === 0
      ? null
      : encodeComposerContextFragment({
          version: 1,
          source: { environmentId: input.environmentId, threadId: input.threadId },
          records,
        });
  if (fragment) rememberCopiedComposerAttachments(input.environmentId, files);
  // Text alone would paste chips with no attachment behind them.
  await writeTextToClipboard(
    text,
    namedClipboardTarget("failed message"),
    fragment ? { [COMPOSER_CONTEXT_CLIPBOARD_MIME]: fragment } : undefined,
    { requireHtml: fragment !== null },
  );
}
