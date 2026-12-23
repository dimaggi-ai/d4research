import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@d4research/contracts/environment";
import { useGT } from "gt-react";

import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export function ProjectEnvironmentBadge(props: {
  readonly group: Pick<SidebarProjectSnapshot, "memberProjects">;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
}) {
  const gt = useGT();
  const members = props.group.memberProjects
    .map((member) => ({
      ...member,
      environmentLabel:
        member.environmentLabel ??
        (member.environmentId === props.primaryEnvironmentId
          ? gt`This machine`
          : gt({ context: "machine location" })`Remote`),
    }))
    .sort((a, b) => a.environmentLabel.localeCompare(b.environmentLabel));
  const first =
    members.find((member) => member.environmentId === props.primaryEnvironmentId) ?? members[0];
  if (!first) return null;
  const labels = members
    .map((member) => member.environmentLabel)
    .filter((label, index, all) => all.indexOf(label) === index)
    .join(", ");
  const description = gt`On ${{ labels }}`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={description}
          className="inline-flex shrink-0 items-center text-muted-foreground"
        />
      }
      label={description}
    >
      <EnvironmentMachineIcon
        aria-hidden
        kind={props.machineByEnvironmentId.get(first.environmentId) ?? "server"}
        className="size-3.5"
      />
    </SharedTooltipTrigger>
  );
}
