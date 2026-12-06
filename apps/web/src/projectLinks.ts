import { persistClientSettingsUpdate } from "./hooks/useSettings";
import { selectProjectGroupingSettings, withProjectLink } from "./logicalProject";
import type { Project } from "./types";

type LinkableProject = Pick<
  Project,
  "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
>;

/**
 * Shows checkouts under another logical project on this device, or under
 * their own again when `logicalProjectKey` is null. Queue the update so pending
 * hydration and concurrent link changes cannot overwrite one another.
 */
export async function linkProjects(
  projects: ReadonlyArray<LinkableProject>,
  logicalProjectKey: string | null,
): Promise<void> {
  await persistClientSettingsUpdate((current) => {
    const settings = selectProjectGroupingSettings(current);
    let links = settings.sidebarProjectLinks;
    for (const project of projects) {
      links = withProjectLink(project, logicalProjectKey, {
        ...settings,
        ...(links === undefined ? {} : { sidebarProjectLinks: links }),
      });
    }
    return { ...current, sidebarProjectLinks: links ?? {} };
  });
}
