import type { ProviderInstanceId } from "@d4research/contracts/providerInstance";

export function shouldHandoffModelSelection(input: {
  readonly hasStartedSession: boolean;
  readonly currentInstanceId: ProviderInstanceId;
  readonly nextInstanceId: ProviderInstanceId;
  readonly modelChangeRequiresNewThread: boolean;
  readonly providerChanged: boolean;
}): boolean {
  return (
    input.hasStartedSession &&
    (input.currentInstanceId !== input.nextInstanceId ||
      input.modelChangeRequiresNewThread ||
      input.providerChanged)
  );
}

export function isProviderHandoffCandidate(
  entry: {
    readonly instanceId: ProviderInstanceId;
    readonly enabled: boolean;
    readonly isAvailable: boolean;
    readonly status: string;
    readonly models: ReadonlyArray<unknown>;
  },
  sourceInstanceId: ProviderInstanceId,
): boolean {
  return (
    entry.instanceId !== sourceInstanceId &&
    entry.enabled &&
    entry.isAvailable &&
    entry.status === "ready" &&
    entry.models.length > 0
  );
}
