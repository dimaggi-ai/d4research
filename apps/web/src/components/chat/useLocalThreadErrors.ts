import { scopeThreadRef, scopedThreadKey } from "@d4research/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import { useState } from "react";
import type { DraftId } from "../../composerDraftStore";
import { makeThreadErrorSetter, type LocalThreadErrorEntry } from "../ChatView.logic";

/** Errors this window raised for the open thread or draft, and the setter that records them. */
export function useLocalThreadErrors(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftId: DraftId | null;
  readonly serverThreadId: ThreadId | null;
  readonly serverThreadEnvironmentId: EnvironmentId | null;
}) {
  const { environmentId, threadId, draftId, serverThreadId, serverThreadEnvironmentId } = input;
  const [draftErrors, setDraftErrors] = useState<Record<string, LocalThreadErrorEntry>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, LocalThreadErrorEntry>>({});
  const routeThreadRef = scopeThreadRef(environmentId, threadId);
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const hasServerThread = serverThreadId !== null;
  const draftError = draftId === null ? undefined : draftErrors[draftId];

  // A draft promoted to its server thread carries its pending error across.
  if (hasServerThread && draftId !== null && draftError !== undefined) {
    const remainingDraftErrors = { ...draftErrors };
    delete remainingDraftErrors[draftId];
    setDraftErrors(remainingDraftErrors);
    const serverError = serverErrors[routeThreadKey];
    if (
      serverError === undefined ||
      (serverError.at <= draftError.at && serverError.message !== draftError.message)
    ) {
      setServerErrors({ ...serverErrors, [routeThreadKey]: draftError });
    }
  }

  return {
    localDraftError: hasServerThread ? null : (draftError?.message ?? null),
    localServerError: serverErrors[routeThreadKey]?.message ?? null,
    setThreadError: makeThreadErrorSetter({
      routeThreadRef,
      routeThreadKey,
      draftId,
      serverThreadRef:
        serverThreadId !== null && serverThreadEnvironmentId !== null
          ? { threadId: serverThreadId, environmentId: serverThreadEnvironmentId }
          : null,
      setLocalServerErrorsByThreadKey: setServerErrors,
      setLocalDraftErrorsByDraftId: setDraftErrors,
    }),
  };
}
