import type { ModelSelection, ProviderInstanceId, ServerProvider } from "@d4research/contracts";
import { useMessages } from "gt-react";

import { makeModelDisabledReason } from "../ChatView.logic";

/**
 * Why the model picker should disable a model. Takes the fields it reads instead of the thread and
 * runtime, which change with every streamed event: a new function redraws the whole model picker.
 */
export function useModelDisabledReason(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly hasStartedSession: boolean;
  readonly supportsProviderSwitchingViaHandoff: boolean;
  readonly currentModelSelection: ModelSelection | null;
  readonly currentProviderInstanceId: ProviderInstanceId | null;
}) {
  const {
    providers,
    hasStartedSession,
    supportsProviderSwitchingViaHandoff,
    currentModelSelection,
    currentProviderInstanceId,
  } = input;
  const messages = useMessages();
  return makeModelDisabledReason(
    currentModelSelection
      ? {
          providers,
          hasStartedSession,
          supportsProviderSwitchingViaHandoff,
          currentModelSelection,
          currentProviderInstanceId,
        }
      : null,
    messages,
  );
}
