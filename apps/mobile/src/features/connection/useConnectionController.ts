import type { EnvironmentId } from "@d4research/contracts";

import { environmentCatalog } from "../../connection/catalog";
import {
  connectPairingUrl as connectPairingUrlAtom,
  updateBearerConnection,
} from "../../connection/onboarding";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { unregisterEnvironmentApns } from "../agent-awareness/ApnsDeviceRegistration";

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

  const connectPairingUrl = (pairingUrl: string, expectedEnvironmentId?: EnvironmentId) =>
    connectPairingUrlMutation({
      pairingUrl,
      ...(expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId }),
    });
  const removeEnvironment = async (environmentId: EnvironmentId) => {
    await unregisterEnvironmentApns(environmentId).catch((error) => console.error(error));
    return removeEnvironmentMutation(environmentId);
  };
  const setEnvironmentEnabled = async (environmentId: EnvironmentId, enabled: boolean) => {
    if (!enabled) {
      await unregisterEnvironmentApns(environmentId, false).catch((error) => console.error(error));
    }
    return setEnvironmentEnabledMutation({ environmentId, enabled });
  };
  const updateEnvironment = (
    environmentId: EnvironmentId,
    updates: { readonly label: string; readonly displayUrl: string },
  ) =>
    updateBearer({
      environmentId,
      label: updates.label,
      httpBaseUrl: updates.displayUrl,
    });

  return {
    connectedEnvironments,
    connectPairingUrl,
    removeEnvironment,
    setEnvironmentEnabled,
    updateEnvironment,
  };
}
