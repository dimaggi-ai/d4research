import { useEffect, useState } from "react";

export type ToolGuardLifecycleAction =
  | "install"
  | "replace-external"
  | "enable"
  | "disable"
  | "uninstall";

export async function requestToolGuardLifecycleAction(
  action: ToolGuardLifecycleAction,
  fetcher: typeof fetch = fetch,
): Promise<{ readonly ok: boolean; readonly message: string }> {
  const response = await fetcher("/api/tool-guard/status", {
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

function requireSuccessfulResponse(response: Response, message: string): void {
  if (!response.ok) throw new Error(message);
}

export function useToolGuardStatus(): ToolGuardStatusState {
  const [status, setStatus] =
    useState<Omit<ToolGuardStatusState, "action" | "runAction" | "refresh">>(INITIAL_STATUS);
  const [action, setAction] = useState<ToolGuardLifecycleAction | null>(null);
  const [refreshSequence, setRefreshSequence] = useState({
    credentials: "include" as const,
    cache: "no-store" as const,
  });
  const refresh = () => setRefreshSequence((options) => ({ ...options }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the local Tool Guard status polling timer and abort its requests on unmount or refresh.
  useEffect(() => {
    const controller = new AbortController();

    const load = async () => {
      try {
        const response = await fetch("/api/tool-guard/status", {
          ...refreshSequence,
          signal: controller.signal,
        });
        requireSuccessfulResponse(response, `status ${response.status}`);
        const payload = (await response.json()) as Record<string, unknown>;
        const integration =
          payload.integration === "managed" ||
          payload.integration === "disabled" ||
          payload.integration === "external" ||
          payload.integration === "available" ||
          payload.integration === "unavailable"
            ? payload.integration
            : "unavailable";
        setStatus({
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
            typeof payload.message === "string"
              ? payload.message
              : "Tool Guard status is unavailable.",
        });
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
  }, [refreshSequence]);

  const runAction = async (nextAction: ToolGuardLifecycleAction) => {
    setAction(nextAction);
    const completeOperation = async () => {
      try {
        const result = await requestToolGuardLifecycleAction(nextAction);
        setStatus((current) => ({ ...current, message: result.message }));
        if (result.ok) setRefreshSequence((options) => ({ ...options }));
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
