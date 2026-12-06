import type { EnvironmentId, ThreadId } from "@d4research/contracts";

export interface CheckpointDiffTarget {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly fromTurnCount: number | null;
  readonly toTurnCount: number | null;
  readonly ignoreWhitespace: boolean;
}

export function normalizeComposerPathSearchQuery(query: string | null): string | null {
  return query?.trim() ?? null;
}
