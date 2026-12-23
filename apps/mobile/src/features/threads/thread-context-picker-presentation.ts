import { isListedThreadLineage } from "@d4research/contracts/orchestrationV2";
import type { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { ScopedThreadRef } from "@d4research/contracts/environment";
import type { ComposerThreadCandidate } from "@d4research/client-runtime/composerThreadItems";
import { foldSearchQuery } from "@d4research/shared/paletteSearch";

export interface ThreadContextCandidateItem {
  readonly id: string;
  readonly thread: ScopedThreadRef;
  readonly label: string;
}

const THREAD_CONTEXT_CANDIDATE_LIMIT = 30;

/**
 * Threads the reference picker offers: the composer's own environment, most
 * recent first. Unlike the @ mention matcher, an empty query still lists
 * recent threads so context can be defined without typing a title first.
 */
export function listThreadContextCandidates(
  shells: ReadonlyArray<ComposerThreadCandidate>,
  input: {
    readonly environmentId: EnvironmentId;
    readonly excludeThreadId: ThreadId | null;
    readonly query: string;
  },
): ThreadContextCandidateItem[] {
  const query = foldSearchQuery(input.query);
  return shells
    .filter(
      (shell) =>
        shell.environmentId === input.environmentId &&
        shell.id !== input.excludeThreadId &&
        shell.archivedAt === null &&
        isListedThreadLineage(shell.lineage) &&
        (query.length === 0 || foldSearchQuery(shell.title).includes(query)),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, THREAD_CONTEXT_CANDIDATE_LIMIT)
    .map((shell) => ({
      id: `thread:${shell.environmentId}:${shell.id}`,
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
    }));
}
