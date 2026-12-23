import { useGT, useMessages } from "gt-react-native";
import { resolveMarkedText } from "@d4research/client-runtime/errors";
import { FilePreviewGallery, useFilePreviewGallery } from "./ui/FilePreviewGallery";
import { composerImageGallery } from "../lib/composerImageGallery";
import { SymbolView } from "./ui/AppSymbol";
import { wholeUploadPercent } from "@d4research/client-runtime/upload-progress";
import { imageMimeType } from "@d4research/shared/image";
import { voiceMessageDuration } from "@d4research/shared/speech";
import { ThreadInlineFilePreview } from "../features/threads/ThreadInlineFilePreview";
import { videoMimeType } from "@d4research/shared/video";
import { Image, Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "./ui/AppText";
import { AppActivityIndicator } from "./ui/AppActivityIndicator";
import { PierreEntryIcon } from "./PierreEntryIcon";
import {
  isFileBackedComposerAttachment,
  type DraftComposerAttachment,
  type DraftComposerFileAttachment,
  type DraftComposerImageAttachment,
} from "../lib/composerImages";
import { resolveOwnedComposerAttachmentFileUri } from "../lib/composerAttachmentFiles";
import { rememberDraftImage } from "../lib/sentImageHandoff";
import { VideoAttachmentTile } from "./VideoAttachmentTile";
import type { MediaActionsSource } from "../lib/mediaActionsSource";
import { PresentationSource } from "./ui/NativePresentation";
import { type FilePreviewSource, FilePreviewModal } from "./ui/FilePreviewModal";
import { isPdfFile } from "../lib/filePreview";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import {
  retryComposerAttachmentUpload,
  useComposerAttachmentUploadState,
} from "../state/composer-attachment-uploads";
import { useEffect, useMemo, useState } from "react";
import { VideoPreviewModal, type VideoPreviewSource } from "./ui/VideoPreviewModal";

export interface ComposerAttachmentStripProps {
  readonly environmentId?: EnvironmentId;
  readonly onPressImage?: (previewUri: string) => void;
  /** Attachment images to display. */
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  /** Called when the user taps the remove button on an image. */
  readonly onRemove: (imageId: string) => void;
  readonly onPressPreview?: (source: FilePreviewSource) => void;
  readonly onPressVideo?: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
  readonly onPressDocument?: (attachment: DraftComposerFileAttachment) => void;
  readonly imageSize?: number;
  readonly imageBorderRadius?: number;
  readonly removeButtonPlacement?: "overlay" | "gutter";
  /** Pasted images still being prepared, shown as placeholders after the attachments. */
  readonly pendingImageCount?: number;
}

type ComposerAttachmentThumbnailProps = {
  readonly environmentId?: EnvironmentId;
  readonly attachment: DraftComposerAttachment;
  readonly size: number;
  readonly borderRadius: number;
  readonly compact?: boolean;
  readonly onPressPreview?: (source: FilePreviewSource) => void;
  readonly onPressVideo?: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
  readonly onPressDocument?: (attachment: DraftComposerFileAttachment) => void;
};

export function ComposerAttachmentThumbnail(props: ComposerAttachmentThumbnailProps) {
  const gt = useGT();
  const m = useMessages();
  const upload = useComposerAttachmentUploadState(props.environmentId, props.attachment.id);
  const { attachment } = props;
  const duration = attachment.type === "file" ? voiceMessageDuration(attachment) : null;
  const name = duration === null ? attachment.name : gt`Audio`;
  return (
    <View style={duration === null ? { width: props.size, height: props.size } : undefined}>
      {duration !== null && attachment.type === "file" ? (
        <ThreadInlineFilePreview
          draft
          source={{ kind: "document", attachment }}
          voiceDuration={duration}
          onOpen={props.onPressDocument ? () => props.onPressDocument?.(attachment) : undefined}
        />
      ) : (
        <ComposerAttachmentContent {...props} />
      )}
      {upload?.status === "failed" ? (
        <View
          pointerEvents="none"
          className="absolute inset-0 border-2 border-danger-foreground"
          style={{ borderRadius: props.borderRadius }}
        />
      ) : null}
      {upload && upload.status !== "ready" ? (
        <Pressable
          accessibilityRole={upload.status === "failed" ? "button" : "text"}
          accessibilityLabel={
            upload.status === "failed"
              ? gt`Retry uploading ${{ name }}`
              : gt`Uploading ${{ name }}, ${{ percent: wholeUploadPercent(upload.progress) }}%`
          }
          accessibilityHint={
            upload.status === "failed"
              ? upload.i18nMessage
                ? resolveMarkedText(upload.i18nMessage, m)
                : upload.reason
              : undefined
          }
          disabled={upload.status !== "failed"}
          onPress={() =>
            props.environmentId &&
            retryComposerAttachmentUpload(props.environmentId, props.attachment.id)
          }
          className="absolute bottom-0.5 left-0.5 flex-row items-center gap-0.5 rounded-full bg-black/70 px-1 py-0.5"
          style={duration === null ? undefined : { left: 54, bottom: 14 }}
        >
          <SymbolView
            name={upload.status === "failed" ? "arrow.clockwise" : "arrow.up"}
            size={props.compact ? 8 : 10}
            tintColor="#ffffff"
            type="monochrome"
          />
          {!props.compact ? (
            <Text className="text-2xs text-white">
              {upload.status === "failed" ? gt`Retry` : `${wholeUploadPercent(upload.progress)}%`}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

const PREVIEW_CACHE_DIRECTORY = "t3-composer-previews";

/**
 * Fabric re-parses an image source URL on every layout pass of the node, and a
 * multi-megabyte data URL makes each Fabric commit slow enough that concurrent
 * UI-thread commits (the question card's coverage animation) win the race every
 * time until the renderer aborts.
 */
const INLINE_PREVIEW_FALLBACK_MAX_CHARS = 256_000;

async function materializeDataUrlPreview(id: string, dataUrl: string): Promise<string | null> {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const { Directory, File, Paths } = await import("expo-file-system");
  const mimeType = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? "image/jpeg";
  const extension = (mimeType.split("/")[1] ?? "jpg").replace("jpeg", "jpg");
  const directory = new Directory(Paths.cache, PREVIEW_CACHE_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  const file = new File(directory, `${id}.${extension}`);
  if (!file.exists) {
    file.create();
    await file.write(dataUrl.slice(comma + 1), { encoding: "base64" });
  }
  return file.uri;
}

async function rebaseComposerAttachmentUri(fileUri: string): Promise<string | null> {
  const { Paths } = await import("expo-file-system");
  return resolveOwnedComposerAttachmentFileUri(fileUri, Paths.document.uri);
}

function useComposerImagePreviewUri(attachment: DraftComposerImageAttachment): string | null {
  const { id, fileUri, previewUri } = attachment;
  const [rebased, setRebased] = useState<{ fileUri: string; uri: string } | null>(null);
  const [materialized, setMaterialized] = useState<{ id: string; uri: string | null } | null>(null);
  const inlinePreview = fileUri === undefined && previewUri.startsWith("data:");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resolve a persisted preview URI against the current native file cache.
  useEffect(() => {
    if (fileUri === undefined) return;
    let cancelled = false;
    void rebaseComposerAttachmentUri(fileUri).then((owned) => {
      if (!cancelled && owned !== null && owned !== previewUri) setRebased({ fileUri, uri: owned });
    });
    return () => {
      cancelled = true;
    };
  }, [fileUri, previewUri]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Materialize inline preview bytes in the native file cache and cancel stale results.
  useEffect(() => {
    if (!inlinePreview) return;
    let cancelled = false;
    void materializeDataUrlPreview(id, previewUri)
      .then((uri) => {
        if (!cancelled && uri !== null) setMaterialized({ id, uri });
      })
      .catch((error: unknown) => {
        console.warn("[composer-attachments] could not cache an image preview", error);
        if (!cancelled) setMaterialized({ id, uri: null });
      });
    return () => {
      cancelled = true;
    };
  }, [id, inlinePreview, previewUri]);
  if (fileUri !== undefined && rebased?.fileUri === fileUri) return rebased.uri;
  if (fileUri !== undefined) return previewUri.startsWith("data:") ? fileUri : previewUri;
  if (inlinePreview) {
    if (materialized?.id !== id) return null;
    return (
      materialized.uri ??
      (previewUri.length <= INLINE_PREVIEW_FALLBACK_MAX_CHARS ? previewUri : null)
    );
  }
  return previewUri;
}

function ComposerImageAttachment(
  props: ComposerAttachmentThumbnailProps & { readonly attachment: DraftComposerImageAttachment },
) {
  const gt = useGT();
  const { attachment } = props;
  const withGallery = useFilePreviewGallery();
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const previewUri = useComposerImagePreviewUri(attachment);
  const sourceIdentifier = `draft-image:${attachment.id}`;
  return (
    <PresentationSource identifier={sourceIdentifier}>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
        disabled={!props.onPressPreview}
        onPress={() =>
          props.onPressPreview?.(
            withGallery(
              isFileBackedComposerAttachment(attachment)
                ? { kind: "image", attachment, name: attachment.name, sourceIdentifier }
                : {
                    kind: "image",
                    uri: attachment.dataUrl ?? attachment.previewUri,
                    name: attachment.name,
                    sourceIdentifier,
                  },
            ),
          )
        }
      >
        <Image
          source={previewUri === null ? undefined : { uri: previewUri }}
          style={style}
          className="bg-subtle"
          resizeMode="cover"
          onLoad={({ nativeEvent: { source } }) => {
            if (previewUri !== null)
              rememberDraftImage(attachment.id, {
                uri: previewUri,
                aspectRatio: source.width / source.height,
              });
          }}
        />
      </Pressable>
    </PresentationSource>
  );
}

function ComposerAttachmentContent(props: ComposerAttachmentThumbnailProps) {
  const { attachment } = props;
  // The document picker types every pick as a plain file, so a picture arrives here as one.
  if (attachment.type === "image" || imageMimeType(attachment) !== null) {
    const { source: _droppedSource, ...rest } = attachment;
    return (
      <ComposerImageAttachment
        {...props}
        attachment={
          attachment.type === "image"
            ? attachment
            : { ...rest, type: "image", previewUri: attachment.fileUri }
        }
      />
    );
  }
  const onPressVideo = props.onPressVideo;
  if (onPressVideo && videoMimeType(attachment) !== null) {
    return (
      <ComposerVideoAttachment {...props} attachment={attachment} onPressVideo={onPressVideo} />
    );
  }
  return <ComposerFileAttachment {...props} attachment={attachment} />;
}

function ComposerFileAttachment(
  props: ComposerAttachmentThumbnailProps & { readonly attachment: DraftComposerFileAttachment },
) {
  const gt = useGT();
  const { attachment } = props;
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const canPreview = isPdfFile(attachment) && props.onPressPreview !== undefined;
  const sourceIdentifier = `draft-file:${attachment.id}`;
  const onPressDocument = props.onPressDocument;
  const upload = useComposerAttachmentUploadState(props.environmentId, attachment.id);
  const showsUploadBadge = upload !== undefined && upload.status !== "ready";
  return (
    <>
      <PresentationSource identifier={sourceIdentifier}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
          disabled={!canPreview && onPressDocument === undefined}
          onPress={() =>
            canPreview
              ? props.onPressPreview?.({
                  kind: "pdf",
                  name: attachment.name,
                  attachment,
                  sourceIdentifier,
                })
              : onPressDocument?.(attachment)
          }
          className={
            props.compact
              ? "items-center justify-center bg-subtle"
              : `items-center justify-center gap-1 bg-subtle px-2${showsUploadBadge ? " pb-4" : ""}`
          }
          style={style}
        >
          <PierreEntryIcon path={attachment.name} kind="file" size={props.compact ? 15 : 22} />
          {!props.compact ? (
            <Text className="w-full text-center text-2xs text-foreground" numberOfLines={1}>
              {attachment.name}
            </Text>
          ) : null}
        </Pressable>
      </PresentationSource>
    </>
  );
}

function ComposerVideoAttachment(props: {
  readonly attachment: DraftComposerFileAttachment;
  readonly size: number;
  readonly borderRadius: number;
  readonly compact?: boolean;
  readonly onPressVideo: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
}) {
  const { attachment } = props;
  const sourceIdentifier = `draft:${attachment.id}`;
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const actionsSource = useMemo<MediaActionsSource>(
    () => ({
      name: attachment.name,
      mimeType: videoMimeType(attachment) ?? attachment.mimeType,
      sourceIdentifier,
      attachment,
    }),
    [attachment, sourceIdentifier],
  );

  return (
    <VideoAttachmentTile
      name={attachment.name}
      sourceIdentifier={sourceIdentifier}
      thumbnailSource={attachment}
      compact={props.compact}
      onPress={() => props.onPressVideo(attachment, sourceIdentifier)}
      actionsSource={actionsSource}
      style={style}
    />
  );
}

export function ComposerAttachmentStrip(props: ComposerAttachmentStripProps) {
  const gt = useGT();
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const [videoPreview, setVideoPreview] = useState<VideoPreviewSource | null>(null);
  const gallery = useMemo(() => composerImageGallery(props.attachments), [props.attachments]);
  const audio = gt`Audio`;
  const size = props.imageSize ?? 72;
  const radius = props.imageBorderRadius ?? 16;
  const removeButtonPlacement = props.removeButtonPlacement ?? "overlay";
  const removeButtonGutter = removeButtonPlacement === "gutter" ? 10 : 0;

  const pendingImageCount = props.pendingImageCount ?? 0;
  if (props.attachments.length === 0 && pendingImageCount === 0) {
    return null;
  }

  return (
    <FilePreviewGallery value={gallery}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        className="grow-0"
      >
        <View className="flex-row gap-2.5">
          {props.attachments.map((attachment) => (
            <View
              key={attachment.id}
              className="relative"
              style={{
                paddingTop: removeButtonGutter,
                paddingRight: voiceMessageDuration(attachment) === null ? removeButtonGutter : 28,
              }}
            >
              <ComposerAttachmentThumbnail
                environmentId={props.environmentId}
                attachment={attachment}
                size={size}
                borderRadius={radius}
                onPressPreview={
                  props.onPressPreview ??
                  ((source) => {
                    if (props.onPressImage && source.kind === "image" && "uri" in source)
                      props.onPressImage(source.uri);
                    else setPreview(source);
                  })
                }
                onPressVideo={
                  props.onPressVideo ??
                  ((attachment, sourceIdentifier) =>
                    setVideoPreview({ type: "local", attachment, sourceIdentifier }))
                }
                onPressDocument={
                  props.onPressDocument ??
                  ((attachment) =>
                    setPreview({
                      kind: "document",
                      attachment,
                      name: attachment.name,
                      mimeType: attachment.mimeType,
                    }))
                }
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Remove ${{ name: voiceMessageDuration(attachment) === null ? attachment.name : audio }}`}
                className="absolute h-[22px] w-[22px] items-center justify-center rounded-[11px] bg-black/55"
                style={{
                  top: removeButtonPlacement === "gutter" ? 0 : 4,
                  right: removeButtonPlacement === "gutter" ? 0 : 4,
                }}
                hitSlop={6}
                onPress={() => props.onRemove(attachment.id)}
              >
                <SymbolView
                  name="xmark"
                  size={9}
                  tintColor="#ffffff"
                  type="monochrome"
                  weight="bold"
                />
              </Pressable>
            </View>
          ))}
          {Array.from({ length: pendingImageCount }, (_, index) => (
            <View
              key={`pending-${index}`}
              accessibilityLabel={gt`Preparing pasted image`}
              className="items-center justify-center bg-subtle"
              style={{
                width: size,
                height: size,
                borderRadius: radius,
                marginTop: removeButtonGutter,
              }}
            >
              <AppActivityIndicator />
            </View>
          ))}
        </View>
      </ScrollView>
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      <VideoPreviewModal source={videoPreview} onRequestClose={() => setVideoPreview(null)} />
    </FilePreviewGallery>
  );
}
