import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { useAudioPlayerStatus } from "expo-audio";
import { T, useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState, useMemo } from "react";
import { View, Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { useFullscreenVideoOpen, useMediaAudioSessionHold } from "../../lib/videoAudioSession";
import { createAudioPlaybackSession } from "../../lib/audioSession";
import { useNewSession } from "../../state/assets";
import { usePlaybackAudioPlayer } from "../voice-input/usePlaybackAudioPlayer";

function timestamp(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function AudioFilePreview(props: {
  uri: string;
  environmentId: EnvironmentId | null;
  onRetry: () => void;
  /** Follows whether the file can play, as it can also fail later. */
  onLoaded?: (isLoaded: boolean) => void;
}) {
  const player = usePlaybackAudioPlayer(props.uri);
  const gt = useGT();
  const status = useAudioPlayerStatus(player);
  const [seekError, setSeekError] = useState(false);
  const [playbackRequested, setPlaybackRequested] = useState(false);
  const session = useMemo(
    () => createAudioPlaybackSession(player, false, setPlaybackRequested),
    [player],
  );
  const isLoaded = status.isLoaded && !status.error;
  useNewSession(props.environmentId, () => {
    if (!isLoaded) props.onRetry();
  });
  const handleLoaded = useEffectEvent((loaded: boolean) => props.onLoaded?.(loaded));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the native player's status, which has no event for it
  useEffect(() => handleLoaded(isLoaded), [isLoaded]);
  // Video teardown deactivates the shared iOS session, which would stop this player.
  useMediaAudioSessionHold(playbackRequested || status.playing);
  const fullscreenVideoOpen = useFullscreenVideoOpen();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop the native player when video takes the audio session or playback finishes.
  useEffect(() => {
    if (fullscreenVideoOpen || status.didJustFinish || status.error) session.pause();
  }, [fullscreenVideoOpen, status.didJustFinish, status.error, session]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release this mounted viewer's native playback request on teardown.
  useEffect(() => () => session.pause(), [session]);
  const seek = (seconds: number) => {
    setSeekError(false);
    void player.seekTo(seconds).catch(() => setSeekError(true));
  };
  return (
    <View className="flex-1 items-center justify-center gap-5 p-6">
      <Text className="text-foreground-muted">
        {timestamp(status.currentTime)} / {timestamp(status.duration)}
      </Text>
      <View className="flex-row items-center gap-4">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Back 15 seconds`}
          disabled={!status.isLoaded}
          onPress={() => seek(Math.max(0, status.currentTime - 15))}
          className="p-4"
        >
          <Text className="text-foreground">−15s</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!status.isLoaded && !playbackRequested}
          onPress={() => {
            if (status.playing || session.requested) session.pause();
            else {
              setSeekError(false);
              void session
                .play(
                  status.didJustFinish || status.currentTime >= status.duration
                    ? () => player.seekTo(0)
                    : undefined,
                )
                .catch(() => setSeekError(true));
            }
          }}
          className="rounded-xl bg-subtle px-6 py-4"
        >
          <Text className="text-foreground">
            {playbackRequested || status.playing
              ? gt`Pause`
              : !status.isLoaded
                ? gt`Loading…`
                : gt`Play`}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Forward 15 seconds`}
          disabled={!status.isLoaded}
          onPress={() => seek(Math.min(status.duration, status.currentTime + 15))}
          className="p-4"
        >
          <Text className="text-foreground">+15s</Text>
        </Pressable>
      </View>
      {status.error || seekError ? (
        <View className="items-center gap-3">
          <Text className="text-center text-foreground">
            <T>This audio could not be played. Try again or save it to open in another app.</T>
          </Text>
          <Pressable accessibilityRole="button" onPress={props.onRetry} className="p-3">
            <Text className="text-foreground">{gt`Try again`}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
