import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { useCallback } from "react";
import { environmentCatalog } from "../../connection/catalog";
import {
  connectPairingUrl as connectPairingUrlAtom,
  updateBearerConnection,
} from "../../connection/onboarding";
import { useAtomCommand } from "../../state/use-atom-command";
import { unregisterEnvironmentApns } from "../agent-awareness/ApnsDeviceRegistration";
import { useWorkspaceEnvironments } from "../../state/workspace";

export function useConnectionController() {
  const connectedEnvironments = useWorkspaceEnvironments();
  const connectPairingUrlMutation = useAtomCommand(connectPairingUrlAtom, {
    reportFailure: false,
  });
  const updateBearer = useAtomCommand(updateBearerConnection, { reportFailure: false });
  const removeEnvironmentMutation = useAtomCommand(environmentCatalog.remove, "environment remove");
  const setEnvironmentEnabledMutation = useAtomCommand(
    environmentCatalog.setEnabled,
    "environment toggle",
  );
  const setEnvironmentPinnedMutation = useAtomCommand(
    environmentCatalog.setPinned,
    "environment pin",
  );

  const connectPairingUrl = useCallback(
    (pairingUrl: string, expectedEnvironmentId?: EnvironmentId) =>
      connectPairingUrlMutation({
        pairingUrl,
        ...(expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId }),
      }),
    [connectPairingUrlMutation],
  );
  const removeEnvironment = useCallback(
    async (environmentId: EnvironmentId) => {
      await unregisterEnvironmentApns(environmentId).catch((error) => console.error(error));
      return removeEnvironmentMutation(environmentId);
    },
    [removeEnvironmentMutation],
  );
  const setEnvironmentEnabled = useCallback(
    async (environmentId: EnvironmentId, enabled: boolean) => {
      if (!enabled) {
        await unregisterEnvironmentApns(environmentId, false).catch((error) =>
          console.error(error),
        );
      }
      return setEnvironmentEnabledMutation({ environmentId, enabled });
    },
    [setEnvironmentEnabledMutation],
  );
  const setEnvironmentPinned = useCallback(
    (environmentId: EnvironmentId, pinned: boolean) =>
      setEnvironmentPinnedMutation({ environmentId, pinned }),
    [setEnvironmentPinnedMutation],
  );
  const updateEnvironment = useCallback(
    (environmentId: EnvironmentId, updates: { readonly displayUrl: string }) =>
      updateBearer({
        environmentId,
        httpBaseUrl: updates.displayUrl,
      }),
    [updateBearer],
  );

  return {
    connectedEnvironments,
    connectPairingUrl,
    removeEnvironment,
    setEnvironmentEnabled,
    setEnvironmentPinned,
    updateEnvironment,
  };
}
