import { useEffect, useState } from "react";

/** One escalation the decision model reviewed, as recorded in the Tool Guard audit chain. */
export interface ToolGuardReviewRow {
  readonly timestamp: string;
  readonly agentId: string;
  readonly toolName: string;
  readonly rules: ReadonlyArray<string>;
  readonly actionTaken: string;
  readonly status: string;
  readonly reviewDecision: string;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly model: string;
  readonly elapsedMs: number;
  readonly errorClass: string;
  readonly noDialog: boolean;
}

export interface ToolGuardReviewsState {
  readonly state: "loading" | "ready" | "degraded";
  readonly available: boolean;
  readonly partial: boolean;
  readonly summary: {
    readonly escalations: number;
    readonly reviewed: number;
    readonly cleared: number;
    readonly kept: number;
    readonly failed: number;
    readonly clearedWithoutDialog: number;
    readonly firstTimestamp: string | null;
    readonly lastTimestamp: string | null;
  };
  readonly reviews: ReadonlyArray<ToolGuardReviewRow>;
}

const EMPTY: ToolGuardReviewsState = {
  state: "loading",
  available: false,
  partial: false,
  summary: {
    escalations: 0,
    reviewed: 0,
    cleared: 0,
    kept: 0,
    failed: 0,
    clearedWithoutDialog: 0,
    firstTimestamp: null,
    lastTimestamp: null,
  },
  reviews: [],
};

// Kept outside the hook: React Compiler cannot lower a throw inside try/catch.
async function fetchToolGuardReviews(signal: AbortSignal): Promise<ToolGuardReviewsState> {
  const response = await fetch("/api/tool-guard/reviews", {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const payload = (await response.json()) as Omit<ToolGuardReviewsState, "state">;
  return {
    state: "ready",
    available: payload.available === true,
    partial: payload.partial === true,
    summary: { ...EMPTY.summary, ...payload.summary },
    reviews: Array.isArray(payload.reviews) ? payload.reviews : [],
  };
}

export function useToolGuardReviews(): ToolGuardReviewsState {
  const [state, setState] = useState<ToolGuardReviewsState>(EMPTY);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the review-log polling timer and abort its requests on unmount.
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        setState(await fetchToolGuardReviews(controller.signal));
      } catch {
        if (controller.signal.aborted) return;
        setState({ ...EMPTY, state: "degraded" });
      }
    };
    void load();
    const interval = window.setInterval(() => void load(), 60_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, []);

  return state;
}
