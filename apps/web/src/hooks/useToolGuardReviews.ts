import { useEffect, useState } from "react";
import type { PreparedConnection } from "@d4research/client-runtime/connection";
import { preparedEnvironmentFetchAuthorization } from "@d4research/client-runtime/state/skills";

import { runtime } from "../lib/runtime";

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

function toHeaders(authHeaders: {
  readonly authorization?: string;
  readonly dpop?: string;
}): Headers {
  const headers = new Headers();
  if (authHeaders.authorization) headers.set("authorization", authHeaders.authorization);
  if (authHeaders.dpop) headers.set("dpop", authHeaders.dpop);
  return headers;
}

// Kept outside the hook: React Compiler cannot lower a throw inside try/catch.
async function fetchToolGuardReviews(
  preparedConnection: PreparedConnection,
  signal: AbortSignal,
): Promise<ToolGuardReviewsState> {
  const endpoint = new URL("/api/tool-guard/reviews", preparedConnection.httpBaseUrl).toString();
  const auth = await runtime.runPromise(
    preparedEnvironmentFetchAuthorization(preparedConnection, "GET", endpoint),
  );
  const response = await fetch(endpoint, {
    ...(auth.credentials ? { credentials: auth.credentials } : {}),
    headers: toHeaders(auth.headers),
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

export function useToolGuardReviews(
  preparedConnection: PreparedConnection | null = null,
): ToolGuardReviewsState {
  const [state, setState] = useState<ToolGuardReviewsState>(EMPTY);
  const [lastConnection, setLastConnection] = useState(preparedConnection);
  if (lastConnection !== preparedConnection) {
    setLastConnection(preparedConnection);
    setState(EMPTY);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the review-log polling timer and abort its requests on unmount.
  useEffect(() => {
    if (!preparedConnection) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const next = await fetchToolGuardReviews(preparedConnection, controller.signal);
        if (controller.signal.aborted) return;
        setState(next);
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
  }, [preparedConnection]);

  return state;
}
