import type { ScopedThreadRef } from "@d4research/contracts/environment";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useTimelineVisibleTurnItems } from "../../state/entities";
import type { TurnDiffSummary } from "../../types";
import {
  audioArtifactDismissKey,
  collectAudioArtifactPaths,
  DISMISSED_AUDIO_ARTIFACTS_KEY,
  DismissedAudioArtifactsSchema,
  EMPTY_DISMISSED_AUDIO_ARTIFACTS,
  hasAudioArtifact,
} from "../ChatView.logic";
import { PodcastPlayer } from "./PodcastPlayer";

/** Plays the audio files a thread produced. Reads the replies only once a changed file is audio. */
export function ThreadPodcastPlayer(props: {
  threadRef: ScopedThreadRef;
  threadDetailRef: ScopedThreadRef | null;
  turnDiffSummaries: ReadonlyArray<Pick<TurnDiffSummary, "files">>;
  workspaceRoot: string | undefined;
}) {
  const { environmentId, threadId } = props.threadRef;
  const turnItems = useTimelineVisibleTurnItems(
    hasAudioArtifact(props.turnDiffSummaries) ? props.threadDetailRef : null,
  );
  const [dismissedKeys, setDismissedKeys] = useLocalStorage(
    DISMISSED_AUDIO_ARTIFACTS_KEY,
    EMPTY_DISMISSED_AUDIO_ARTIFACTS,
    DismissedAudioArtifactsSchema,
  );
  const artifacts = collectAudioArtifactPaths(
    props.turnDiffSummaries,
    turnItems.flatMap(({ item }) => (item.type === "assistant_message" ? [item] : [])),
    props.workspaceRoot,
  ).filter((path) => !dismissedKeys.includes(audioArtifactDismissKey(threadId, path)));
  if (artifacts.length === 0) return null;
  return (
    <PodcastPlayer
      environmentId={environmentId}
      threadId={threadId}
      artifacts={artifacts}
      onRemove={(path) =>
        setDismissedKeys((keys) => [...keys, audioArtifactDismissKey(threadId, path)])
      }
    />
  );
}
