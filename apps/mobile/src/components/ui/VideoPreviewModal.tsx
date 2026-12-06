import { errorDisplayMessage } from "@d4research/client-runtime/errors";
import * as Dialog from "./Dialog";
import { useIsFocused } from "@react-navigation/native";
import { requireNativeModule } from "expo";
import { settlePromise, squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react-native";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { Keyboard } from "react-native";

import { m } from "../../i18n/messages";
import { loadLocalAttachmentPreview } from "../../lib/localAttachmentPreview";
import { fullscreenVideoClosed, fullscreenVideoOpened } from "../../lib/videoAudioSession";
import type { AttachPreviewFile } from "../../lib/mediaActionsSource";
import { mediaVideoPreviewUri, type VideoPreviewSource } from "../../lib/videoPreviewSource";
import { useAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { usePreparedConnection } from "../../state/session";

export type { VideoPreviewSource } from "../../lib/videoPreviewSource";

const NativeControls = requireNativeModule<{
  presentVideo(
    uri: string,
    title: string,
    sourceIdentifier: string,
    identifier: string,
  ): Promise<void>;
  dismissVideo(identifier: string): Promise<void>;
}>("T3NativeControls");

function NativeVideoPreview(props: {
  readonly source: VideoPreviewSource;
  readonly onRequestClose: () => void;
}) {
  const { source } = props;
  const localAttachment = source.type === "local" ? source.attachment : null;
  const identifier = useId();
  const onRequestClose = useEffectEvent(props.onRequestClose);
  const environmentId =
    source.type === "media" && "environmentId" in source ? source.environmentId : null;
  const resource = source.type === "media" && "resource" in source ? source.resource : null;
  const preparedConnection = usePreparedConnection(environmentId);
  const assetUrl = useAssetUrlState(environmentId, resource);
  const refreshAssetUrl = useEffectEvent(useRefreshAssetUrl(environmentId, resource));
  const name = source.type === "media" ? source.name : source.attachment.name;
  // The first minted URL is kept so a background refresh does not restart playback.
  const resolvedUrl =
    source.type === "media"
      ? mediaVideoPreviewUri(source, assetUrl._tag === "Success" ? assetUrl.url : null)
      : null;
  const [playbackUrl, setPlaybackUrl] = useState<string | null>(resolvedUrl);
  const loadError =
    resource !== null && playbackUrl === null
      ? preparedConnection._tag === "None"
        ? "Reconnect to this environment and open the video again."
        : assetUrl._tag === "Failure"
          ? "Could not load this video. Check the connection and try again."
          : null
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss the native keyboard before presenting the fullscreen player.
  useEffect(() => Keyboard.dismiss(), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the native fullscreen audio session until the video preview unmounts.
  useEffect(() => {
    fullscreenVideoOpened();
    return () => fullscreenVideoClosed();
  }, []);
  if (playbackUrl === null && resolvedUrl !== null) setPlaybackUrl(resolvedUrl);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Present a native failure alert and close the unavailable video route.
  useEffect(() => {
    if (!loadError) return;
    Dialog.alert("Could not open video", loadError);
    onRequestClose();
  }, [loadError]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Present and dismiss the native AVKit player while holding its local file lease.
  useEffect(() => {
    if (localAttachment === null && playbackUrl === null) return;
    const controller = new AbortController();
    let ready = false;
    void (async () => {
      const file =
        localAttachment !== null
          ? await loadLocalAttachmentPreview(localAttachment, controller.signal)
          : null;
      if (localAttachment !== null && !file) return;
      await (async () => {
        if (controller.signal.aborted) return;
        ready = true;
        await NativeControls.presentVideo(
          file?.uri ?? playbackUrl!,
          name,
          source.sourceIdentifier ?? "",
          identifier,
        );
        if (!controller.signal.aborted) onRequestClose();
      })().finally(() => {
        // Native completion follows dismissal, so local playback keeps its file lease.
        file?.dispose();
      });
    })().catch((error: unknown) => {
      if (controller.signal.aborted) return;
      // AVKit gives no retry, so re-mint now; the cached URL may simply have expired.
      if (ready) void refreshAssetUrl();
      Dialog.alert(
        m(msg("Could not open video")),
        ready
          ? m(
              msg(
                "This video couldn't be loaded or played. Check the connection, or touch and hold the video to save or share the original.",
              ),
            )
          : error instanceof Error
            ? (errorDisplayMessage(error, m) ?? error.message)
            : m(msg("Could not load this video.")),
      );
      onRequestClose();
    });
    return () => {
      controller.abort();
      void NativeControls.dismissVideo(identifier).catch(() => undefined);
    };
  }, [localAttachment, name, source.sourceIdentifier, playbackUrl, identifier]);

  return null;
}

export function VideoPreviewModal(props: {
  readonly source: VideoPreviewSource | null;
  readonly onRequestClose: () => void;
  /** Android only: iOS plays in AVKit, which has no app actions. */
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const isFocused = useIsFocused();
  const hasSource = props.source !== null;
  const onRequestClose = useEffectEvent(props.onRequestClose);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the native video presentation when navigation loses focus.
  useEffect(() => {
    if (!isFocused && hasSource) onRequestClose();
  }, [isFocused, hasSource]);

  if (!props.source || !isFocused) return null;
  return <NativeVideoPreview source={props.source} onRequestClose={props.onRequestClose} />;
}
