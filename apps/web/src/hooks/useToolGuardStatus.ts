import { useEffect, useState } from "react";
import type { PreparedConnection } from "@d4research/client-runtime/connection";
import { preparedEnvironmentFetchAuthorization } from "@d4research/client-runtime/state/skills";

import { runtime } from "../lib/runtime";

export type ToolGuardLifecycleAction =
  | "install"
  | "replace-external"
  | "enable"
  | "disable"
  | "uninstall";

function toolGuardStatusUrl(httpBaseUrl?: string | null): string {
  return httpBaseUrl
    ? new URL("/api/tool-guard/status", httpBaseUrl).toString()
    : "/api/tool-guard/status";
}

function mergeAuthHeaders(
  authHeaders: { readonly authorization?: string; readonly dpop?: string },
  initHeaders?: HeadersInit,
): Headers {
  const headers = new Headers(initHeaders);
  if (authHeaders.authorization) headers.set("authorization", authHeaders.authorization);
  if (authHeaders.dpop) headers.set("dpop", authHeaders.dpop);
  return headers;
}

function createAuthorizedFetcher(preparedConnection: PreparedConnection): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    const method = init?.method === "POST" ? "POST" : init?.method === "PUT" ? "PUT" : "GET";
    const auth = await runtime.runPromise(
      preparedEnvironmentFetchAuthorization(preparedConnection, method, url),
    );
    const nextInit: RequestInit = {
      ...init,
      headers: mergeAuthHeaders(auth.headers, init?.headers),
    };
    if (auth.credentials) {
      nextInit.credentials = auth.credentials;
    } else {
      delete nextInit.credentials;
    }
    return fetch(input, nextInit);
  };
}

export async function requestToolGuardLifecycleAction(
  action: ToolGuardLifecycleAction,
  fetcher: typeof fetch = fetch,
  httpBaseUrl?: string | null,
): Promise<{ readonly ok: boolean; readonly message: string }> {
  const response = await fetcher(toolGuardStatusUrl(httpBaseUrl), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });
  const payload = (await response.json()) as { message?: unknown };
  return {
    ok: response.ok,
    message: typeof payload.message === "string" ? payload.message : "Tool Guard action failed.",
  };
}

export interface ToolGuardStatusState {
  readonly state: "loading" | "ready" | "degraded";
  readonly integration: "managed" | "disabled" | "external" | "available" | "unavailable" | null;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly needsAttention: boolean;
  readonly canInstall: boolean;
  readonly canManage: boolean;
  readonly canReplaceExternal: boolean;
  readonly externalHookConfigPaths: ReadonlyArray<string>;
  readonly message: string;
  readonly action: ToolGuardLifecycleAction | null;
  readonly runAction: (action: ToolGuardLifecycleAction) => Promise<boolean>;
  readonly refresh: () => void;
}

const INITIAL_STATUS = {
  state: "loading",
  integration: null,
  installed: false,
  enabled: false,
  needsAttention: false,
  canInstall: false,
  canManage: false,
  canReplaceExternal: false,
  externalHookConfigPaths: [],
  message: "Checking local Tool Guard Core…",
} as const;

// Kept outside the hook: React Compiler cannot lower a throw inside try/catch.
async function fetchToolGuardStatus(
  preparedConnection: PreparedConnection,
  signal: AbortSignal,
): Promise<Omit<ToolGuardStatusState, "action" | "runAction" | "refresh">> {
  const endpoint = toolGuardStatusUrl(preparedConnection.httpBaseUrl);
  const auth = await runtime.runPromise(
    preparedEnvironmentFetchAuthorization(preparedConnection, "GET", endpoint),
  );
  const response = await fetch(endpoint, {
    ...(auth.credentials ? { credentials: auth.credentials } : {}),
    headers: mergeAuthHeaders(auth.headers),
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const payload = (await response.json()) as Record<string, unknown>;
  const integration =
    payload.integration === "managed" ||
    payload.integration === "disabled" ||
    payload.integration === "external" ||
    payload.integration === "available" ||
    payload.integration === "unavailable"
      ? payload.integration
      : "unavailable";
  return {
    state: payload.available === true || payload.installed === true ? "ready" : "degraded",
    integration,
    installed: payload.installed === true,
    enabled: payload.enabled === true,
    needsAttention: payload.needsAttention === true,
    canInstall: payload.canInstall === true,
    canManage: payload.canManage === true,
    canReplaceExternal: payload.canReplaceExternal === true,
    externalHookConfigPaths: Array.isArray(payload.externalHookConfigPaths)
      ? payload.externalHookConfigPaths.filter(
          (value): value is string => typeof value === "string",
        )
      : [],
    message:
      typeof payload.message === "string" ? payload.message : "Tool Guard status is unavailable.",
  };
}

export function useToolGuardStatus(
  preparedConnection: PreparedConnection | null = null,
): ToolGuardStatusState {
  const [status, setStatus] =
    useState<Omit<ToolGuardStatusState, "action" | "runAction" | "refresh">>(INITIAL_STATUS);
  const [action, setAction] = useState<ToolGuardLifecycleAction | null>(null);
  const [refreshSequence, setRefreshSequence] = useState(0);
  const refresh = () => setRefreshSequence((value) => value + 1);

  const [request, setRequest] = useState({ preparedConnection, refreshSequence });
  if (
    request.preparedConnection !== preparedConnection ||
    request.refreshSequence !== refreshSequence
  ) {
    const connectionChanged = request.preparedConnection !== preparedConnection;
    setRequest({ preparedConnection, refreshSequence });
    if (connectionChanged) {
      setStatus(INITIAL_STATUS);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the local Tool Guard status polling timer and abort its requests on unmount or refresh.
  useEffect(() => {
    const { preparedConnection } = request;
    if (!preparedConnection) return;
    const controller = new AbortController();

    const load = async () => {
      try {
        const next = await fetchToolGuardStatus(preparedConnection, controller.signal);
        if (controller.signal.aborted) return;
        setStatus(next);
      } catch {
        if (controller.signal.aborted) return;
        setStatus({
          ...INITIAL_STATUS,
          state: "degraded",
          integration: "unavailable",
          message: "Could not read local Tool Guard status.",
        });
      }
    };

    void load();
    const interval = window.setInterval(() => void load(), 30_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [request]);

  const runAction = async (nextAction: ToolGuardLifecycleAction) => {
    if (!preparedConnection) {
      setStatus((current) => ({
        ...current,
        message: "The selected environment is not connected.",
      }));
      return false;
    }
    setAction(nextAction);
    const completeOperation = async () => {
      try {
        const result = await requestToolGuardLifecycleAction(
          nextAction,
          createAuthorizedFetcher(preparedConnection),
          preparedConnection.httpBaseUrl,
        );
        setStatus((current) => ({ ...current, message: result.message }));
        if (result.ok) setRefreshSequence((value) => value + 1);
        return result.ok;
      } catch {
        setStatus((current) => ({ ...current, message: "Could not update Tool Guard." }));
        return false;
      }
    };
    return await completeOperation().finally(() => {
      setAction(null);
    });
  };

  return { ...status, action, runAction, refresh };
}
