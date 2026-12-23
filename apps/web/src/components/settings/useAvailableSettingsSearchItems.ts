import { hasToolsSettings } from "@d4research/client-runtime/tools-settings";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { hasFeatureFlag } from "@d4research/client-runtime/state/server";
import { AuthEnvironmentMaintainScope } from "@d4research/contracts";

import { isElectron } from "~/env";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { desktopWslStateAtom } from "~/state/desktopWslState";

import { useEnvironmentScope } from "~/state/session";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";

import { usePeerLinkHosts } from "~/state/peerLinks";
import { hasMcpFailuresAtom } from "~/state/presentation";
import { useEnvironmentQuery } from "~/state/query";

import { isWslSettingsRowVisible } from "./ConnectionsSettings.logic";

import { isProviderSettingsEnvironmentAvailable } from "./ProviderSettingsPanel.logic";
import {
  filterAvailableSettingsSearchItems,
  getThreadAutoSettlementSearchAvailability,
} from "./settingsSearch";

/** Any environment whose server enables secret providers; gates the Secrets page, nav and search. */
export function useHasSecretProvidersEnvironment() {
  const { environments } = useEnvironments();
  return environments.some((environment) =>
    hasFeatureFlag(environment.serverConfig, "secretProviders"),
  );
}

/** Keep Tools reachable after removal so the user can turn an agent's server back on. */
export function useHasMcpGatewayEnvironment() {
  const { environments } = useEnvironments();
  const hasFailures = useAtomValue(hasMcpFailuresAtom);
  return (
    hasFailures ||
    environments.some(
      ({ serverConfig }) => serverConfig !== null && hasToolsSettings(serverConfig.settings),
    )
  );
}

export function useAvailableSettingsSearchItems() {
  const { environments } = useEnvironments();
  // Explicit booleans keep flags out of the filter cache so environment updates do not rebuild the list.
  const hasEnvironment =
    environments.some((environment) => environment.serverConfig !== null) === true;
  const hasProviderSettingsEnvironment =
    environments.some((environment) =>
      isProviderSettingsEnvironmentAvailable({
        connectionPhase: environment.connection.phase,
        hasServerConfig: environment.serverConfig !== null,
      }),
    ) === true;
  // Any machine that offers it; the row then shows for a settings scope where all selected ones do.
  const hasFastWorktreeCheckoutEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.fastWorktreeCheckout === true,
    ) === true;
  const hasDeleteOldToolCallsEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.deleteOldToolCalls === true,
    ) === true;
  const hasAgentFeedbackEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.agentFeedback === true,
    ) === true;
  const hasTextGeneratorsEnvironment =
    environments.some(
      (environment) =>
        environment.serverConfig !== null &&
        environment.serverConfig.managedPolicy?.limits?.providers?.allowedDrivers === undefined,
    ) === true;
  const hasSecretProvidersEnvironment = useHasSecretProvidersEnvironment();
  const hasMcpGatewayEnvironment = useHasMcpGatewayEnvironment();
  const hasThreadAutoSettlement =
    getThreadAutoSettlementSearchAvailability(environments).eligibleEnvironmentIds.length > 0;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canMaintain = useEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope);
  const hasPeerLinkHost = usePeerLinkHosts().length > 0;
  const localEnvironmentDisabled = isLocalEnvironmentDisabled() === true;
  const canManageLocalBackend = !localEnvironmentDisabled && canMaintain;
  const desktopWsl = useEnvironmentQuery(
    isElectron && canManageLocalBackend ? desktopWslStateAtom : null,
    useMessages(),
  );

  return filterAvailableSettingsSearchItems({
    hasCloudPublicConfig: false,
    localEnvironmentDisabled,
    hasEnvironment,
    hasProviderSettingsEnvironment,
    canManageLocalBackend,
    isWslSettingsRowVisible: isWslSettingsRowVisible({
      state: desktopWsl.data,
      error: desktopWsl.error,
    }),
    hasThreadAutoSettlement,
    hasPeerLinkHost,
    hasFastWorktreeCheckoutEnvironment,
    hasDeleteOldToolCallsEnvironment,
    hasAgentFeedbackEnvironment,
    hasTextGeneratorsEnvironment,
    hasPrimaryEnvironment: primaryEnvironmentId !== null,
    hasSecretProvidersEnvironment,
    hasMcpGatewayEnvironment,
  });
}
