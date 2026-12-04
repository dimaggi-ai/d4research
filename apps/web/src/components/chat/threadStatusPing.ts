export const THREAD_STATUS_PING_PROMPT =
  "Status check: do not change course, modify files, or start new work. Briefly report: (1) done, (2) in progress, (3) blockers, (4) next step.";

// The chat view showing a thread owns its send path; the command palette reaches it here.
const pingByThreadKey = new Map<string, () => void>();

export function registerThreadStatusPing(threadKey: string, ping: () => void): () => void {
  pingByThreadKey.set(threadKey, ping);
  return () => {
    if (pingByThreadKey.get(threadKey) === ping) pingByThreadKey.delete(threadKey);
  };
}

export function threadStatusPing(threadKey: string): (() => void) | null {
  return pingByThreadKey.get(threadKey) ?? null;
}
