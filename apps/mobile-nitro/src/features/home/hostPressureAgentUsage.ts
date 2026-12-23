import type { HostPressureAgent } from "@d4research/contracts/resourceTelemetry";
import { formatBytes } from "@d4research/shared/formatBytes";
import { msg, part, plural } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";

/** Memory or cores, whichever the server ranked agents by. */
export function hostPressureAgentUsage(
  resolve: MessageResolver,
  agent: HostPressureAgent,
  rankedBy: "memory" | "cpu",
): string {
  return rankedBy === "memory" || agent.cpuCores === null
    ? formatBytes(agent.memoryBytes)
    : resolve(
        msg`${plural(
          { count: agent.cpuCores },
          {
            one: part`${{ count: agent.cpuCores }} core`,
            other: part`${{ count: agent.cpuCores }} cores`,
          },
        )}`,
      );
}
