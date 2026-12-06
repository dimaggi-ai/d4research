import { threadHandoffClosesComposer } from "@d4research/client-runtime/state/peerLinks";
import type { EnvironmentThreadShell } from "@d4research/client-runtime/state/shell";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/** Why the composer is closed while a thread moves away, or null when it is open. */
export function threadHandoffSendBlockReason(
  shell: Pick<EnvironmentThreadShell, "handoff"> | null | undefined,
  resolve: MessageResolver = m,
): string | null {
  const handoff = shell?.handoff;
  if (!threadHandoffClosesComposer(handoff)) return null;
  return handoff.state === "departing"
    ? resolve(msg`Moving to ${{ machine: handoff.label }}`)
    : resolve(msg`Continues on ${{ machine: handoff.label }}`);
}
