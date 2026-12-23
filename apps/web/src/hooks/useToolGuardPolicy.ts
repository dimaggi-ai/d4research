import { useEffect, useState } from "react";
import type { ToolGuardPolicy } from "@d4research/contracts/toolGuardPolicy";
import type { PreparedConnection } from "@d4research/client-runtime/connection";
import { preparedEnvironmentFetchAuthorization } from "@d4research/client-runtime/state/skills";
import { runtime } from "../lib/runtime";

export type ToolGuardPolicyReadResult =
  | {
      readonly ok: true;
      readonly policy: ToolGuardPolicy;
      readonly source: "managed" | "bundled";
    }
  | { readonly ok: false };

function toolGuardPolicyUrl(httpBaseUrl?: string | null): string {
  return httpBaseUrl
    ? new URL("/api/tool-guard/policy", httpBaseUrl).toString()
    : "/api/tool-guard/policy";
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

export async function requestToolGuardPolicy(
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
  httpBaseUrl?: string | null,
): Promise<ToolGuardPolicyReadResult> {
  const response = await fetcher(toolGuardPolicyUrl(httpBaseUrl), {
    credentials: "include",
    cache: "no-store",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) return { ok: false };

  const payload = (await response.json()) as {
    ok?: unknown;
    policy?: unknown;
    source?: unknown;
  };
  if (payload.ok !== true || typeof payload.policy !== "object" || payload.policy === null) {
    return { ok: false };
  }
  return {
    ok: true,
    policy: payload.policy as ToolGuardPolicy,
    source: payload.source === "bundled" ? "bundled" : "managed",
  };
}

export async function saveToolGuardPolicy(
  policy: ToolGuardPolicy,
  fetcher: typeof fetch = fetch,
  httpBaseUrl?: string | null,
): Promise<{ readonly ok: boolean; readonly message: string }> {
  const response = await fetcher(toolGuardPolicyUrl(httpBaseUrl), {
    method: "PUT",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ policy }),
  });
  const payload = (await response.json()) as { ok?: unknown; message?: unknown };
  return {
    ok: response.ok && payload.ok === true,
    message: typeof payload.message === "string" ? payload.message : "Failed to save policy.",
  };
}

export interface ToolGuardPolicyState {
  readonly state: "loading" | "ready" | "unavailable";
  readonly policy: ToolGuardPolicy | null;
  readonly source: "managed" | "bundled" | null;
  readonly saving: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
  readonly save: (policy: ToolGuardPolicy) => Promise<boolean>;
}

export function useToolGuardPolicy(
  enabled: boolean,
  preparedConnection: PreparedConnection | null = null,
): ToolGuardPolicyState {
  const [policy, setPolicy] = useState<ToolGuardPolicy | null>(null);
  const [source, setSource] = useState<"managed" | "bundled" | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">(
    enabled ? "loading" : "unavailable",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshSequence, setRefreshSequence] = useState(0);
  const refresh = () => setRefreshSequence((v) => v + 1);

  const [request, setRequest] = useState({ enabled, preparedConnection, refreshSequence });
  if (
    request.enabled !== enabled ||
    request.preparedConnection !== preparedConnection ||
    request.refreshSequence !== refreshSequence
  ) {
    const connectionChanged = request.preparedConnection !== preparedConnection;
    setRequest({ enabled, preparedConnection, refreshSequence });
    setState(enabled ? "loading" : "unavailable");
    if (!enabled || connectionChanged) {
      setPolicy(null);
      setSource(null);
      setError(null);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retain the abortable policy request lifecycle; moving this async load to an atom requires separate cache and cancellation design.
  useEffect(() => {
    const { enabled, preparedConnection } = request;
    if (!enabled || !preparedConnection) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const result = await requestToolGuardPolicy(
          createAuthorizedFetcher(preparedConnection),
          controller.signal,
          preparedConnection.httpBaseUrl,
        );
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setState("unavailable");
          setPolicy(null);
          setSource(null);
          return;
        }
        setPolicy(result.policy);
        setSource(result.source);
        setState("ready");
      } catch {
        if (controller.signal.aborted) return;
        setState("unavailable");
        setPolicy(null);
        setSource(null);
      }
    };
    void load();
    return () => controller.abort();
  }, [request]);

  const save = async (nextPolicy: ToolGuardPolicy) => {
    if (!preparedConnection) {
      setError("The selected environment is not connected.");
      return false;
    }
    setSaving(true);
    setError(null);
    const completeOperation = async () => {
      try {
        const result = await saveToolGuardPolicy(
          nextPolicy,
          createAuthorizedFetcher(preparedConnection),
          preparedConnection.httpBaseUrl,
        );
        if (result.ok) {
          setPolicy(nextPolicy);
          return true;
        }
        setError(result.message);
        return false;
      } catch {
        setError("Failed to save policy.");
        return false;
      }
    };
    return await completeOperation().finally(() => {
      setSaving(false);
    });
  };

  return { state, policy, source, saving, error, refresh, save };
}
