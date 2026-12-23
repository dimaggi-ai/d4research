import { collectLimitAccounts } from "@d4research/shared/usageLimits";
import { useAtomValue } from "@effect/atom-react";
import { T } from "gt-react";
import { useState } from "react";

import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { LimitWindows } from "./UsageLimits";
import { AccountName } from "./UsageLimitsPooled";

/** Every account's limits at a glance, shown on hovering the sidebar's Usage button. */
export function UsageLimitsHoverCard() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [now] = useState(() => Date.now());
  const accounts = collectLimitAccounts(presentations).filter(
    (account) => account.limits.windows.length > 0,
  );

  if (accounts.length === 0) {
    return (
      <p className="p-2 text-xs text-muted-foreground">
        <T>No limit data yet</T>
      </p>
    );
  }

  return (
    <div className="flex w-80 max-w-full flex-col gap-3 p-2">
      {accounts.map((account) => (
        <div key={account.key} className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
            <ProviderInstanceIcon
              driverKind={account.driver}
              displayName={providerClients.get(account.driver)?.label ?? String(account.driver)}
              iconClassName="size-3 shrink-0"
            />
            <AccountName account={account} />
          </div>
          <LimitWindows
            compact
            driver={account.driver}
            accentColor={account.accentColor}
            windows={account.limits.windows}
            now={now}
          />
        </div>
      ))}
    </div>
  );
}
