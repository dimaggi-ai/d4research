import { useIsFocused } from "@react-navigation/native";
import { errorDisplayMessage } from "@d4research/client-runtime/errors";
import { videoMimeType } from "@d4research/shared/video";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Keyboard, Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "./AppActivityIndicator";
import { loadLocalAttachmentPreview } from "../../lib/localAttachmentPreview";
import { useMediaActions } from "../../state/mediaActions";
import { type AttachPreviewFile, type MediaActionsSource } from "../../lib/mediaActionsSource";
import {
  mediaVideoPreviewUri,
  mediaVideoThumbnailKey,
  type LocalVideoPreviewSource,
  type MediaVideoPreviewSource,
  type VideoPreviewSource,
} from "../../lib/videoPreviewSource";
import { useAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { usePreparedConnection } from "../../state/session";
import { AppText } from "./AppText";
import { MediaPreviewHeader } from "../MediaPreviewHeader";
import { MediaVideoPlayer } from "../MediaVideoPlayer";

export type { VideoPreviewSource } from "../../lib/videoPreviewSource";

interface PlaybackState {
  readonly uri: string | null;
  readonly resolvePlaybackUri?: () => Promise<string | null>;
  readonly unavailable: boolean;
  readonly unavailableDetail?: string | undefined;
  readonly error: string | null;
  readonly actionsSource: MediaActionsSource | undefined;
}

function useMediaPlayback(source: MediaVideoPreviewSource): PlaybackState {
  const environmentId = "environmentId" in source ? source.environmentId : null;
  const resource = "resource" in source ? source.resource : null;
  const connection = usePreparedConnection(environmentId);
  const asset = useAssetUrlState(environmentId, resource);
  const gt = useGT();
  const refreshAssetUrl = useRefreshAssetUrl(environmentId, resource);
  const uri = mediaVideoPreviewUri(source, asset._tag === "Success" ? asset.url : null);
  return {
    uri,
    ...(resource !== null
      ? { resolvePlaybackUri: async () => mediaVideoPreviewUri(source, await refreshAssetUrl()) }
      : {}),
    unavailable:
      uri === null &&
      environmentId !== null &&
      (connection._tag === "None" || asset._tag === "Failure"),
    unavailableDetail:
      asset._tag === "Failure" && asset.reason === "missing-file-access"
        ? gt`This connection cannot read host files. Pair again with a new link to view it.`
        : undefined,
    error: null,
    actionsSource: source.actionsSource,
  };
}

function useLocalPlayback(source: LocalVideoPreviewSource): PlaybackState {
  const gt = useGT();
  const messages = useMessages();
  const { attachment } = source;
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // LocalPreviewModal is keyed by attachment ID and URI, so metadata changes retain playback.
  const loadPreview = useEffectEvent((signal: AbortSignal) =>
    loadLocalAttachmentPreview(attachment, signal),
  );
  const previewErrorMessage = useEffectEvent((cause: unknown) =>
    cause instanceof Error
      ? (errorDisplayMessage(cause, messages) ?? cause.message)
      : gt`Could not load this video.`,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the local playback file lease and release it when the selected file changes.
  useEffect(() => {
    const controller = new AbortController();
    const loading = loadPreview(controller.signal);
    void loading.then(
      (file) => {
        if (file === null) return;
        if (controller.signal.aborted) file.dispose();
        else setUri(file.uri);
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(previewErrorMessage(cause));
        }
      },
    );
    return () => {
      controller.abort();
      void loading.then(
        (file) => file?.dispose(),
        () => undefined,
      );
    };
  }, []);
  const mimeType = videoMimeType(attachment) ?? attachment.mimeType;
  return {
    uri,
    unavailable: error !== null,
    error,
    actionsSource: uri === null ? undefined : { name: attachment.name, mimeType, uri },
  };
}

function MediaPreviewModal(props: {
  readonly source: MediaVideoPreviewSource;
  readonly onRequestClose: () => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  return (
    <OpenVideoPreviewModal
      name={props.source.name}
      thumbnailKey={mediaVideoThumbnailKey(props.source)}
      playback={useMediaPlayback(props.source)}
      onRequestClose={props.onRequestClose}
      onAttachFile={props.onAttachFile}
    />
  );
}

function LocalPreviewModal(props: {
  readonly source: LocalVideoPreviewSource;
  readonly onRequestClose: () => void;
}) {
  return (
    <OpenVideoPreviewModal
      name={props.source.attachment.name}
      thumbnailKey={`local:${props.source.attachment.id}`}
      playback={useLocalPlayback(props.source)}
      onRequestClose={props.onRequestClose}
    />
  );
}

function OpenVideoPreviewModal(props: {
  readonly name: string;
  readonly thumbnailKey: string;
  readonly playback: PlaybackState;
  readonly onRequestClose: () => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const gt = useGT();
  const { playback } = props;
  const insets = useSafeAreaInsets();
  const mediaActions = useMediaActions(playback.actionsSource, props.onRequestClose, {
    onAttachFile: props.onAttachFile,
  });
  const saveToLibrary = mediaActions.actions.find(({ id }) => id === "save-to-library");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss the native keyboard before opening fullscreen playback.
  useEffect(() => Keyboard.dismiss(), []);
  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={props.onRequestClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View
        className="flex-1 bg-black"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <MediaPreviewHeader
          title={props.name}
          media={mediaActions}
          closeAccessibilityLabel={gt`Close video`}
          onClose={props.onRequestClose}
        />
        {playback.uri === null && !playback.unavailable ? (
          <View className="flex-1 items-center justify-center gap-3 px-6">
            <AppActivityIndicator color="#ffffff" />
            <AppText className="text-sm text-white/80">
              <T>Loading video...</T>
            </AppText>
          </View>
        ) : (
          <MediaVideoPlayer
            uri={playback.uri}
            resolvePlaybackUri={playback.resolvePlaybackUri}
            name={props.name}
            thumbnailKey={props.thumbnailKey}
            unavailable={playback.unavailable}
            unavailableDetail={playback.unavailableDetail}
            paused={mediaActions.sharing}
            expanded
            autoPlay
          />
        )}
        {playback.error ? (
          <AppText accessibilityRole="alert" className="px-4 pb-3 text-sm text-white/80">
            {playback.error}
          </AppText>
        ) : null}
        {saveToLibrary ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={saveToLibrary.title}
            disabled={playback.uri === null || saveToLibrary.disabled}
            onPress={saveToLibrary.run}
            className="mx-4 my-3 min-h-12 items-center justify-center rounded-xl bg-white/15 px-4"
          >
            <AppText className="font-t3-medium text-base text-white">{saveToLibrary.title}</AppText>
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Save or share video`}
            disabled={playback.uri === null || mediaActions.sharing}
            onPress={mediaActions.share}
            className="mx-4 my-3 min-h-12 items-center justify-center rounded-xl bg-white/15 px-4"
          >
            <AppText className="font-t3-medium text-base text-white">
              {mediaActions.sharing ? gt`Opening share sheet...` : gt`Save or share video`}
            </AppText>
          </Pressable>
        )}
      </View>
    </Modal>
  );
}

export function VideoPreviewModal(props: {
  readonly source: VideoPreviewSource | null;
  readonly onRequestClose: () => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const isFocused = useIsFocused();
  const hasSource = props.source !== null;
  const onRequestClose = useEffectEvent(props.onRequestClose);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the native modal when navigation loses focus.
  useEffect(() => {
    if (!isFocused && hasSource) onRequestClose();
  }, [isFocused, hasSource]);
  const { source } = props;
  if (source === null || !isFocused) return null;
  return source.type === "local" ? (
    <LocalPreviewModal
      key={`local:${source.attachment.id}:${source.attachment.fileUri}`}
      source={source}
      onRequestClose={props.onRequestClose}
    />
  ) : (
    <MediaPreviewModal
      key={mediaVideoThumbnailKey(source)}
      source={source}
      onRequestClose={props.onRequestClose}
      onAttachFile={props.onAttachFile}
    />
  );
}
