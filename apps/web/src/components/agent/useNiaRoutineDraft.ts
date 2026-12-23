import type { D4AgentState } from "@d4research/contracts/d4Agent";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import type { ModelSelection } from "@d4research/contracts/modelSelection";
import { useState } from "react";
import { createStore } from "zustand";

type RoutineDraft = {
  toggles: ReadonlyMap<string, "saving" | "failed">;
  brief: string;
  taskModelOverride: ModelSelection | null;
  busy: boolean;
  error: string | null;
  sent: boolean;
};

function createDraft(environmentId: EnvironmentId, { brainContext, threadId }: D4AgentState) {
  return {
    environmentId,
    brainContext,
    threadId,
    store: createStore<RoutineDraft>(() => ({
      toggles: new Map(),
      brief: "",
      taskModelOverride: null,
      busy: false,
      error: null,
      sent: false,
    })),
  };
}

// The panel unmounts when another tab opens. A new session needs a separate
// store so an outstanding request can only clear the draft it came from.
export function useNiaRoutineDraft(environmentId: EnvironmentId, state: D4AgentState) {
  const [draft, setDraft] = useState(() => createDraft(environmentId, state));
  if (
    draft.environmentId !== environmentId ||
    draft.brainContext !== state.brainContext ||
    draft.threadId !== state.threadId
  ) {
    const next = createDraft(environmentId, state);
    setDraft(next);
    return next.store;
  }
  return draft.store;
}
