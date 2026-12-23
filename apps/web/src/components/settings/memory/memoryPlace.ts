import type { MemoryPlace } from "@d4research/client-runtime/state/almanac-text";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";

export interface MemoryViewProps {
  readonly environmentId: EnvironmentId;
  readonly place: MemoryPlace;
  readonly onOpen: (place: MemoryPlace) => void;
}

export const topicOf = (place: MemoryPlace): string | null =>
  place.kind === "topic"
    ? place.path
    : place.kind === "page"
      ? place.topic
      : place.kind === "note"
        ? place.memory.category || null
        : null;

export const isInside = (topic: string | null, path: string) =>
  topic !== null && (topic === path || topic.startsWith(`${path}/`));
