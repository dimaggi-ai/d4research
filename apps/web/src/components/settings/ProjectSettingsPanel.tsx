import { FolderPlusIcon } from "lucide-react";
import { resolveEnvModeLabel } from "../BranchToolbar.logic";
import { thrownErrorMessage } from "@d4research/client-runtime/errors";
import { useComposerMenuState } from "../chat/useComposerMenuState";

import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { AuthOrchestrationOperateScope } from "@d4research/contracts";
import { useEnvironmentsWithScope } from "../../state/session";
import { mapAtomCommandResult, settlePromise } from "@d4research/client-runtime/state/runtime";
import { scopeProjectRef, scopeThreadRef } from "@d4research/client-runtime/environment";
import { planProjectRemoval } from "@d4research/client-runtime/state/projects";
import {
  type EnvironmentId,
  type ProjectWorkspace,
  type SidebarProjectGroupingMode,
} from "@d4research/contracts";
import {
  checkProjectAccess,
  reportProjectFailure,
  useProjectGroupUpdate,
  type ProjectGroupUpdate,
} from "../../hooks/useProjectGroupUpdate";
import { Navigate, useLocation, useNavigate } from "@tanstack/react-router";
import { InfoIcon, Trash2Icon } from "lucide-react";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { T, useGT, useMessages, plural, part } from "gt-react";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useOpenDirectoryCommandPalette } from "../../commandPaletteContext";
import { cn } from "../../lib/utils";
import { releaseProjectDraftUploads } from "../../lib/composerDraftUploads";
import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { derivePhysicalProjectKey } from "@d4research/client-runtime/state/project-grouping";
import { SCRATCH_PROJECT_TITLE } from "@d4research/client-runtime/state/scratch-project-title";
import {
  PROJECT_GROUPING_MODE_LABELS,
  withProjectGroupingOverride,
  type SidebarProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { readThreadShells, waitForProjectRemoval } from "../../state/entities";
import { linkProjects } from "../../projectLinks";
import { refreshProjectFaviconUrl } from "../../state/assets";
import { projectEnvironment } from "../../state/projects";
import { ProjectFavicon } from "../ProjectFavicon";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import {
  canPickExternalProjectFavicon,
  ProjectFaviconPickerDialog,
} from "./ProjectFaviconPickerDialog";
import { ProjectActionsSettings } from "./ProjectActionsSettings";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { useAccentColorStore } from "../../accentColorStore";
import { ACCENT_COLOR_OPTIONS, accentColorLabel, resolveAccentHex } from "../../lib/accentColors";
import { ProjectRepositoriesSettings } from "./ProjectRepositoriesSettings";
import { ProjectWorktreeLayoutSettings } from "./ProjectWorktreeLayoutSettings";
import {
  defaultProjectIcon,
  hasDefaultProjectIcon,
  projectGroupTitleNeedsUpdate,
  scopeProjectSettingsGroup,
} from "./ProjectSettingsPanel.logic";
import { useSettingsProjectGroups } from "./useSettingsProjectGroups";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentShell } from "../../state/shell";
import { shellSnapshotSequence } from "@d4research/client-runtime/state/shell";
import { settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TooltipPath } from "../ui/tooltip";

function pathIsPrimary(path: string, primaryPath: string): boolean {
  return path === primaryPath;
}

const ProjectIconPickerDialog = lazy(() =>
  import("./ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

function isGroupingSelection(value: unknown): value is SidebarProjectGroupingMode | "inherit" {
  return (
    value === "inherit" ||
    value === "repository" ||
    value === "repository_path" ||
    value === "separate"
  );
}

// Grouping overrides are client settings, so they stay editable without project write access.
function CheckoutGroupingSelect({ member }: { member: SidebarProjectGroupMember }) {
  const gt = useGT();
  const m = useMessages();
  const overrideKey = derivePhysicalProjectKey(member);
  const globalMode = useClientSettings((settings) => settings.sidebarProjectGroupingMode);
  const selection = useClientSettings(
    (settings) => settings.sidebarProjectGroupingOverrides?.[overrideKey] ?? "inherit",
  );
  return (
    <Select
      value={selection}
      onValueChange={(value) => {
        if (!isGroupingSelection(value)) return;
        persistClientSettingsUpdate((current) => ({
          ...current,
          sidebarProjectGroupingOverrides: withProjectGroupingOverride(
            current.sidebarProjectGroupingOverrides,
            overrideKey,
            value,
          ),
        })).catch((error) => {
          console.error("Failed to save checkout grouping rule", error);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not save grouping rule`,
              description:
                error instanceof Error
                  ? (thrownErrorMessage(error, m) ?? error.message)
                  : gt`An error occurred.`,
            }),
          );
        });
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={gt`Grouping rule for ${{ path: member.workspaceRoot }} on ${{
          environment: member.environmentLabel
            ? `${member.environmentLabel} (${member.environmentId})`
            : member.environmentId,
        }}`}
      >
        <SelectValue>
          {selection === "inherit"
            ? gt`Default (${{ mode: m(PROJECT_GROUPING_MODE_LABELS[globalMode]) }})`
            : m(PROJECT_GROUPING_MODE_LABELS[selection])}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        <SelectItem hideIndicator value="inherit">
          <T>Use global default</T>
        </SelectItem>
        <SelectItem hideIndicator value="repository">
          {m(PROJECT_GROUPING_MODE_LABELS.repository)}
        </SelectItem>
        <SelectItem hideIndicator value="repository_path">
          {m(PROJECT_GROUPING_MODE_LABELS.repository_path)}
        </SelectItem>
        <SelectItem hideIndicator value="separate">
          {m(PROJECT_GROUPING_MODE_LABELS.separate)}
        </SelectItem>
      </SelectPopup>
    </Select>
  );
}

export type ProjectSettingsCategory = "general" | "source-control" | "project";

interface ProjectSelection {
  readonly key: string;
  readonly environmentId: EnvironmentId | null;
  readonly checkoutKey: string | null;
  readonly memberKeys: ReadonlyArray<string>;
}

function sameProjectSelection(a: ProjectSelection | null, b: ProjectSelection): boolean {
  return (
    a !== null &&
    a.key === b.key &&
    a.environmentId === b.environmentId &&
    a.checkoutKey === b.checkoutKey &&
    a.memberKeys.length === b.memberKeys.length &&
    a.memberKeys.every((key, index) => key === b.memberKeys[index])
  );
}

export function ProjectSettingsPanel({
  projectKey,
  environmentId = null,
  checkoutKey = null,
  unavailable,
}: {
  projectKey: string;
  environmentId?: EnvironmentId | null;
  checkoutKey?: string | null;
  unavailable?: ReactNode;
}) {
  const gt = useGT();
  const groups = useSettingsProjectGroups();
  const pathname = useLocation({ select: (location) => location.pathname });

  const selected = groups.find((group) => group.projectKey === projectKey) ?? null;
  const members =
    selected?.memberProjects.filter(
      (member) =>
        (environmentId === null || member.environmentId === environmentId) &&
        (checkoutKey === null || member.physicalProjectKey === checkoutKey),
    ) ?? [];

  // Retain group members so grouping-rule changes can follow the project to its new group.
  const [lastSelection, setLastSelection] = useState<ProjectSelection | null>(null);
  if (selected && members.length > 0) {
    const current: ProjectSelection = {
      key: selected.projectKey,
      environmentId,
      checkoutKey,
      memberKeys: members.map((member) => member.physicalProjectKey),
    };
    if (!sameProjectSelection(lastSelection, current)) setLastSelection(current);
  }

  const successor =
    members.length === 0 &&
    lastSelection?.key === projectKey &&
    lastSelection.environmentId === environmentId &&
    lastSelection.checkoutKey === checkoutKey
      ? groups.find((group) =>
          group.memberProjects.some((member) =>
            lastSelection.memberKeys.includes(member.physicalProjectKey),
          ),
        )
      : undefined;
  if (successor) {
    return (
      <Navigate
        to={pathname}
        search={{
          project: successor.projectKey,
          machine: environmentId ?? undefined,
          checkout: checkoutKey ?? undefined,
        }}
        replace
        hashScrollIntoView={false}
      />
    );
  }

  if ((!selected || members.length === 0) && unavailable != null) return unavailable;

  if (!selected) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
        {groups.length === 0
          ? gt`Add a project from the sidebar to configure it here.`
          : gt`This project is no longer available.`}
      </div>
    );
  }
  if (members.length === 0)
    return (
      <p className="p-8 text-sm text-muted-foreground">
        <T>This checkout is no longer available in the selected project and environment.</T>
      </p>
    );
  const scopedGroup = scopeProjectSettingsGroup(selected, members);
  return (
    <ProjectDetail
      key={`${selected.projectKey}:${environmentId ?? "all"}:${checkoutKey ?? "all"}`}
      group={scopedGroup}
      allMembers={selected.memberProjects}
      hasOtherMembers={members.length < selected.memberProjects.length}
    />
  );
}

function ProjectDetail({
  group,
  allMembers,
  hasOtherMembers,
}: {
  group: SidebarProjectSnapshot;
  /** Pin and archive belong to the whole project, even when one machine is picked. */
  allMembers: ReadonlyArray<SidebarProjectGroupMember>;
  hasOtherMembers: boolean;
}) {
  const resolveMessage = useMessages();
  const gt = useGT();
  const navigate = useNavigate({ from: "/settings" });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const editableIds = useEnvironmentsWithScope(allMembers, AuthOrchestrationOperateScope);
  const canEditGroup = group.memberProjects.every((member) =>
    editableIds.has(member.environmentId),
  );
  const filePickerProject =
    group.memberProjects.find(
      (member) => environmentById.get(member.environmentId)?.serverConfig != null,
    ) ?? group.memberProjects[0]!;
  const allGroups = useSettingsProjectGroups();
  const projectLinks = useClientSettings((settings) => settings.sidebarProjectLinks);
  const attachChoices = allGroups.filter(
    (candidate) => !candidate.isScratch && candidate.projectKey !== group.projectKey,
  );
  const linkedMembers = group.memberProjects.filter(
    (member) => projectLinks[member.physicalProjectKey] !== undefined,
  );
  const reportLinkFailure = (error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Project grouping not saved",
        description: error instanceof Error ? error.message : "Could not save project grouping.",
      }),
    );
  const attachGroupTo = (projectKey: string) => {
    void linkProjects(group.memberProjects, projectKey)
      .then(() =>
        navigate({
          to: "/settings/projects",
          search: { project: projectKey, machine: undefined },
          hashScrollIntoView: false,
        }),
      )
      .catch(reportLinkFailure);
  };
  useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });
  const projectNameEditedRef = useRef(false);

  const faviconPath = group.faviconPath ?? null;
  const projectIcon = group.projectIcon ?? null;
  const pickProjectFavicon =
    typeof window !== "undefined" &&
    group.memberProjects.every(
      (member) =>
        member.environmentId === primaryEnvironmentId &&
        canPickExternalProjectFavicon(member.workspaceRoot, navigator.platform),
    )
      ? window.desktopBridge?.pickProjectFavicon
      : undefined;

  // The colour marks every member so a thread in any of them resolves it without knowing the
  // grouping. It stays on this device: it describes the view, not the project.
  const projectAccentKeys = group.memberProjects.map(
    (member) => `${member.environmentId}:${member.id}`,
  );
  const setProjectAccentColor = useAccentColorStore((state) => state.setProjectColor);
  const projectAccentColor = useAccentColorStore(
    (state) => state.projectColors[`${group.environmentId}:${group.id}`] ?? null,
  );

  const { updateProjectGroup, canOrganizeProjectGroup } = useProjectGroupUpdate();
  const updateAllMembers = (
    input: ProjectGroupUpdate | ((member: SidebarProjectGroupMember) => ProjectGroupUpdate),
    failureTitle: string,
  ) => updateProjectGroup(group.memberProjects, input, failureTitle);
  const canOrganize =
    allMembers.every((member) => editableIds.has(member.environmentId)) &&
    canOrganizeProjectGroup(allMembers);
  const [isOrganizing, setIsOrganizing] = useState(false);
  const organize = async (input: ProjectGroupUpdate, failureTitle: string) => {
    setIsOrganizing(true);
    await updateProjectGroup(allMembers, input, failureTitle);
    setIsOrganizing(false);
  };

  const renameGroup = async (input: HTMLInputElement, wasEdited: boolean) => {
    const title = input.value.trim();
    if (!title) {
      input.value = group.displayName;
      toastManager.add({ type: "warning", title: gt`Project title cannot be empty` });
      return;
    }
    if (!projectGroupTitleNeedsUpdate(group.memberProjects, title, wasEdited)) return;
    await updateAllMembers({ title }, gt`Failed to rename project`);
  };

  const [faviconPickerOpen, setFaviconPickerOpen] = useComposerMenuState(!canEditGroup);
  const [iconPickerOpen, setIconPickerOpen] = useComposerMenuState(!canEditGroup);
  const [isSavingFavicon, setIsSavingFavicon] = useState(false);
  const savingFaviconRef = useRef(false);
  const setProjectIcon = async (input: Parameters<typeof updateAllMembers>[0]) => {
    if (savingFaviconRef.current) return;
    savingFaviconRef.current = true;
    setIsSavingFavicon(true);
    await updateAllMembers(input, gt`Failed to update project icon`);
    for (const member of group.memberProjects) {
      const update = typeof input === "function" ? input(member) : input;
      if (update.faviconPath === undefined || update.projectIcon) continue;
      refreshProjectFaviconUrl({
        environmentId: member.environmentId,
        cwd: member.workspaceRoot,
        faviconPath: update.faviconPath,
      });
    }
    savingFaviconRef.current = false;
    setIsSavingFavicon(false);
  };

  const workspaceRoots: ReadonlyArray<ProjectWorkspace> = group.workspaceRoots?.length
    ? group.workspaceRoots
    : [{ path: group.workspaceRoot }];
  const [isAddingWorkspaceRoot, setIsAddingWorkspaceRoot] = useState(false);
  const openDirectoryPicker = useOpenDirectoryCommandPalette();
  const addWorkspaceRoot = () => {
    if (isAddingWorkspaceRoot) return;
    openDirectoryPicker({
      environmentId: group.environmentId,
      initialPath: group.workspaceRoot,
      onSelect: async (path) => {
        const normalizedPath = path.replace(/[\\/]+$/, "") || path;
        if (workspaceRoots.some((root) => root.path === normalizedPath)) {
          toastManager.add({ type: "warning", title: "Directory is already in this project" });
          return;
        }
        setIsAddingWorkspaceRoot(true);
        await updateAllMembers(
          { workspaceRoots: [...workspaceRoots, { path: normalizedPath }] },
          "Failed to add project directory",
        );
        setIsAddingWorkspaceRoot(false);
      },
    });
  };
  const removeWorkspaceRoot = (path: string) => {
    if (workspaceRoots.length <= 1 || path === group.workspaceRoot) return;
    void updateAllMembers(
      { workspaceRoots: workspaceRoots.filter((root) => root.path !== path) },
      "Failed to remove project directory",
    );
  };
  const setWorkspaceRootMode = (
    path: string,
    mode: NonNullable<ProjectWorkspace["defaultThreadEnvMode"]> | null,
  ) => {
    void updateAllMembers(
      {
        workspaceRoots: workspaceRoots.map((root) =>
          root.path === path ? { ...root, defaultThreadEnvMode: mode } : root,
        ),
      },
      "Failed to update directory workspace",
    );
  };

  const hasMultipleCheckouts = group.memberProjects.length > 1;
  const canResetScratchTitle =
    group.memberProjects.every((member) => member.isScratch) &&
    group.memberProjects.some((member) => member.title !== SCRATCH_PROJECT_TITLE);

  const removeMembers = async (members: ReadonlyArray<SidebarProjectGroupMember>) => {
    if (checkProjectAccess(members, gt`Failed to remove project`, resolveMessage)) return;
    const api = readLocalApi();
    if (!api) return;

    const threads = readThreadShells();
    const { projectThreads, isWholeGroup, confirmationMessage, confirmedThreads } =
      planProjectRemoval(
        {
          members,
          groupMemberCount: group.memberProjects.length,
          hasOtherMembers,
          displayName: group.displayName,
          threads,
          unloadedThreadCount: readUnloadedThreadCount(members, threads),
          snapshotSequence: (environmentId) =>
            shellSnapshotSequence(
              appAtomRegistry.get(environmentShell.stateValueAtom(environmentId)),
            ),
        },
        resolveMessage,
      );
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(confirmationMessage, { variant: "destructive" }),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return;
    if (checkProjectAccess(members, gt`Failed to remove project`, resolveMessage)) return;

    const draftStore = useComposerDraftStore.getState();
    const remainingMember = allMembers.find(
      (candidate) =>
        !members.some(
          (member) =>
            member.environmentId === candidate.environmentId && member.id === candidate.id,
        ),
    );
    for (const member of members) {
      if (checkProjectAccess([member], gt`Failed to remove project`, resolveMessage)) return;
      const memberThreads = projectThreads.filter(
        (thread) => thread.environmentId === member.environmentId && thread.projectId === member.id,
      );
      const result = mapAtomCommandResult(
        await deleteProject({
          environmentId: member.environmentId,
          input: {
            projectId: member.id,
            force: true,
            ...confirmedThreads(member),
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        reportProjectFailure(
          gt`Failed to remove "${{ title: member.title }}"`,
          result,
          resolveMessage,
        );
        return;
      }
      const projectRef = scopeProjectRef(member.environmentId, member.id);
      await waitForProjectRemoval(projectRef);
      releaseProjectDraftUploads(
        projectRef,
        memberThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
      );
      // A checkout holds its ordinary draft plus one draft per thread group; move them all.
      if (remainingMember) {
        const drafts = Object.entries(useComposerDraftStore.getState().draftThreadsByThreadKey);
        for (const [draftId, draft] of drafts) {
          if (draft.environmentId !== member.environmentId || draft.projectId !== member.id) {
            continue;
          }
          if (draft.promotedTo) continue;
          draftStore.setDraftThreadContext(DraftId.make(draftId), {
            projectRef: scopeProjectRef(remainingMember.environmentId, remainingMember.id),
            environmentSelection: "manual",
            loadBalancedEnvironmentId: null,
          });
        }
      }
      draftStore.clearProjectDraftThreadId(projectRef);
    }

    if (isWholeGroup && !hasOtherMembers) {
      void navigate({
        to: "/settings/projects",
        search: ({ machine }) => ({ project: undefined, machine, checkout: undefined }),
        replace: true,
      });
    }
  };

  const checkoutsByEnvironment = new Map<EnvironmentId, SidebarProjectGroupMember[]>();
  for (const member of group.memberProjects) {
    const members = checkoutsByEnvironment.get(member.environmentId);
    if (members) members.push(member);
    else checkoutsByEnvironment.set(member.environmentId, [member]);
  }
  // A lone checkout is removed from the Danger section, but it still needs its grouping
  // rule here so "Keep separate" can be undone.
  const checkoutControls = (member: SidebarProjectGroupMember) => (
    <div className="flex w-full min-w-0 items-center gap-2 @min-[32rem]/settings-row:w-auto">
      <div className="min-w-0 flex-1 @min-[32rem]/settings-row:w-72 @min-[32rem]/settings-row:flex-none">
        <CheckoutGroupingSelect member={member} />
      </div>
      {hasMultipleCheckouts ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!editableIds.has(member.environmentId)}
          onClick={() => void removeMembers([member])}
          aria-label={gt`Remove checkout ${{ path: member.workspaceRoot }}`}
        >
          {gt({ context: "verb, removes a checkout" })`Remove`}
        </Button>
      ) : null}
    </div>
  );
  const checkoutChoices = (
    <SettingsSection title={gt`Checkouts`}>
      <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
        <T>
          Grouping rule decides how each checkout joins project groups in the sidebar. Changing it
          can move a checkout to a different project.
        </T>
      </p>
      {Array.from(checkoutsByEnvironment, ([environmentId, members]) => {
        if (checkoutsByEnvironment.size === 1) {
          return members.map((member) => (
            <SettingsRow
              key={member.physicalProjectKey}
              title={member.environmentLabel ?? gt`Environment`}
              description={member.workspaceRoot}
              control={checkoutControls(member)}
            />
          ));
        }
        const firstMember = members[0]!;
        const hasMultiple = members.length > 1;
        const environment = environmentById.get(environmentId);
        const labels = environment
          ? settingsScopeEnvironmentLabels(environment, environments)
          : {
              primary: firstMember.environmentLabel ?? gt`Environment`,
              secondary: environmentId,
            };
        return (
          <SettingsRow
            key={environmentId}
            title={labels.primary}
            description={
              <>
                {labels.secondary ? (
                  <span className="block truncate">{labels.secondary}</span>
                ) : null}
                {!hasMultiple ? (
                  <SharedTooltipTrigger
                    render={<span dir="ltr" className="block truncate" />}
                    label={<TooltipPath>{firstMember.workspaceRoot}</TooltipPath>}
                  >
                    {firstMember.workspaceRoot}
                  </SharedTooltipTrigger>
                ) : null}
              </>
            }
            control={hasMultiple ? undefined : checkoutControls(firstMember)}
          >
            {hasMultiple ? (
              <div className="space-y-3 pb-2 pt-1">
                {members.map((member) => (
                  <div
                    key={member.physicalProjectKey}
                    className="flex min-w-0 flex-col gap-1.5 @min-[36rem]/settings-row:flex-row @min-[36rem]/settings-row:items-center @min-[36rem]/settings-row:justify-between @min-[36rem]/settings-row:gap-3"
                  >
                    <SharedTooltipTrigger
                      render={
                        <span
                          dir="ltr"
                          className="min-w-0 max-w-full truncate text-xs text-muted-foreground/80"
                        />
                      }
                      label={<TooltipPath>{member.workspaceRoot}</TooltipPath>}
                    >
                      {member.workspaceRoot}
                    </SharedTooltipTrigger>
                    <div className="shrink-0">{checkoutControls(member)}</div>
                  </div>
                ))}
              </div>
            ) : null}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );

  return (
    <>
      <SettingsPageContainer className="gap-6">
        <Alert variant="info">
          <InfoIcon aria-hidden />
          <AlertDescription>
            <T>
              Can't find a setting? Keep this project picked above and hop to any other settings
              page.
            </T>
          </AlertDescription>
        </Alert>
        <SettingsSection id="project-overview" title={gt`Project`} hideTitle>
          {!canEditGroup ? (
            <p className="px-3 py-2 text-sm text-muted-foreground sm:px-4">
              {group.memberProjects.length > 1
                ? gt`Shared settings require permission to change every checkout in this group.`
                : gt`This connection cannot change this project.`}
            </p>
          ) : null}
          <SettingsRow
            title={gt`Name`}
            description={gt`The shared name for this project group in the sidebar and thread lists.`}
            resetAction={
              canResetScratchTitle ? (
                <SettingResetButton
                  ariaLabel={gt`Reset project name to default`}
                  disabled={!canEditGroup}
                  onClick={() =>
                    void updateAllMembers(
                      { title: SCRATCH_PROJECT_TITLE },
                      gt`Failed to rename project`,
                    )
                  }
                />
              ) : null
            }
            control={
              <Input
                key={`${group.projectKey}:${group.displayName}`}
                size="sm"
                className="w-full sm:w-64"
                aria-label={gt`Project name`}
                disabled={!canEditGroup}
                defaultValue={group.displayName}
                onChange={() => {
                  projectNameEditedRef.current = true;
                }}
                onBlur={(event) => {
                  const wasEdited = projectNameEditedRef.current;
                  projectNameEditedRef.current = false;
                  void renameGroup(event.currentTarget, wasEdited);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Escape" && projectNameEditedRef.current) {
                    event.preventDefault();
                    event.stopPropagation();
                    projectNameEditedRef.current = false;
                    event.currentTarget.value = group.displayName;
                  }
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            }
          />
          <SettingsRow
            title="Project colour"
            description={
              accentColorLabel(projectAccentColor) ??
              "No colour. A colour washes this project's threads from the right while the sidebar shows every project."
            }
            resetAction={
              projectAccentColor !== null ? (
                <SettingResetButton
                  ariaLabel={gt`Reset project colour to default`}
                  onClick={() => setProjectAccentColor(projectAccentKeys, null)}
                />
              ) : null
            }
            control={
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {ACCENT_COLOR_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-label={option.label}
                    aria-pressed={projectAccentColor === option.id}
                    className={cn(
                      "size-5 cursor-pointer rounded-full border transition-transform",
                      projectAccentColor === option.id
                        ? "border-foreground scale-110"
                        : "border-border/70 hover:scale-110",
                    )}
                    style={{ backgroundColor: option.hex }}
                    onClick={() => setProjectAccentColor(projectAccentKeys, option.id)}
                  />
                ))}
                <label className="ms-1 inline-flex cursor-pointer items-center gap-1 text-xs text-secondary-label">
                  <input
                    type="color"
                    className="size-5 cursor-pointer rounded-full border border-border/70 bg-transparent p-0"
                    value={resolveAccentHex(projectAccentColor) ?? "#6b7a8f"}
                    aria-label="Custom project colour"
                    onChange={(event) =>
                      setProjectAccentColor(projectAccentKeys, event.target.value)
                    }
                  />
                  Custom
                </label>
              </div>
            }
          />
          <SettingsRow
            title={gt`Project icon`}
            description={
              projectIcon?.kind === "lucide"
                ? `${projectIcon.name} · ${projectIcon.color}`
                : projectIcon?.kind === "monogram"
                  ? `${projectIcon.text} · ${projectIcon.color}`
                  : projectIcon?.kind === "emoji"
                    ? projectIcon.emoji
                    : (faviconPath ?? gt`Automatic`)
            }
            resetAction={
              group.memberProjects.some((member) => !hasDefaultProjectIcon(member)) ? (
                <SettingResetButton
                  ariaLabel={gt`Reset project icon to default`}
                  disabled={isSavingFavicon || !canEditGroup}
                  onClick={() => void setProjectIcon(defaultProjectIcon)}
                />
              ) : null
            }
            control={
              <div className="flex items-center gap-2">
                <ProjectFavicon project={group} className="size-6" />
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  aria-label={gt`Choose a project icon`}
                  disabled={isSavingFavicon || !canEditGroup}
                  onClick={() => setIconPickerOpen(true)}
                >
                  <T>Choose icon</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  aria-label={gt`Choose a project icon file`}
                  disabled={isSavingFavicon || !canEditGroup}
                  onClick={() => setFaviconPickerOpen(true)}
                >
                  <T>Choose file</T>
                </Button>
              </div>
            }
          />
          {canOrganize ? (
            <>
              <SettingsRow
                title={gt`Pin`}
                description={gt`Pinned projects come first in project pickers.`}
                control={
                  <Switch
                    checked={group.pinned}
                    disabled={isOrganizing}
                    onCheckedChange={(checked) =>
                      void organize(
                        { pinned: Boolean(checked) },
                        checked ? gt`Failed to pin project` : gt`Failed to unpin project`,
                      )
                    }
                    aria-label={gt`Pin project`}
                  />
                }
              />
              <SettingsRow
                title={gt`Archive`}
                description={
                  group.archived
                    ? gt`Hidden from project pickers. Threads and files are kept.`
                    : gt`Hides the project from project pickers. Threads and files are kept.`
                }
                control={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isOrganizing}
                    onClick={() =>
                      void organize(
                        { archived: !group.archived },
                        group.archived
                          ? gt`Failed to unarchive project`
                          : gt`Failed to archive project`,
                      )
                    }
                  >
                    {group.archived
                      ? gt`Unarchive`
                      : gt({ context: "verb, archives a project" })`Archive`}
                  </Button>
                }
              />
            </>
          ) : null}
        </SettingsSection>
        <ProjectDefaultsSettings category="project" />
        <ProjectActionsSettings />
        <ProjectRepositoriesSettings members={group.memberProjects} />
        <ProjectWorktreeLayoutSettings members={group.memberProjects} />
        {checkoutChoices}
        <SettingsSection
          title="Directories"
          headerAction={
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={isAddingWorkspaceRoot}
              onClick={addWorkspaceRoot}
            >
              <FolderPlusIcon />
              Add directory
            </Button>
          }
        >
          <div className="space-y-1 px-3 py-2 sm:px-4">
            <p className="text-xs text-muted-foreground">
              Directories share this project context. The primary directory remains the default
              checkout for existing threads.
            </p>
            {workspaceRoots.map((root, index) => (
              <div
                key={root.path}
                className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/30 px-2 py-1.5"
              >
                <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium">
                    {root.label ?? (index === 0 ? "Primary directory" : `Directory ${index + 1}`)}
                  </div>
                  <code className="block truncate text-[11px] text-muted-foreground">
                    {root.path}
                  </code>
                </div>
                <Select
                  value={root.defaultThreadEnvMode ?? "inherit"}
                  onValueChange={(value) => {
                    if (value === "local" || value === "worktree") {
                      setWorkspaceRootMode(root.path, value);
                    } else if (value === "inherit") {
                      setWorkspaceRootMode(root.path, null);
                    }
                  }}
                >
                  <SelectTrigger
                    className="h-7 w-28 text-[11px]"
                    aria-label={`Workspace for ${root.path}`}
                  >
                    <SelectValue>
                      {root.defaultThreadEnvMode
                        ? resolveEnvModeLabel(root.defaultThreadEnvMode)
                        : "Default"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="inherit">Default</SelectItem>
                    <SelectItem value="local">Current checkout</SelectItem>
                    <SelectItem value="worktree">Worktree</SelectItem>
                  </SelectPopup>
                </Select>
                {pathIsPrimary(root.path, group.workspaceRoot) ? (
                  <span className="shrink-0 text-[10px] text-muted-foreground">Primary</span>
                ) : (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Remove ${root.path}`}
                    onClick={() => removeWorkspaceRoot(root.path)}
                  >
                    <Trash2Icon />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </SettingsSection>
        {group.isScratch ? null : (
          <SettingsSection title="Grouping">
            <SettingsRow
              title="Show under another project"
              description="Makes these checkouts part of another project on this device. Use it for folders that have no Git remote to match by. Files and threads stay where they are."
              control={
                attachChoices.length === 0 ? (
                  <span className="text-sm text-secondary-label">No other projects</span>
                ) : (
                  <Select
                    value={null}
                    onValueChange={(value) => {
                      if (typeof value === "string") attachGroupTo(value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label="Show under another project">
                      <SelectValue placeholder="Choose a project" />
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {attachChoices.map((candidate) => (
                        <SelectItem key={candidate.projectKey} value={candidate.projectKey}>
                          {candidate.displayName}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )
              }
            />
            {linkedMembers.map((member) => (
              <SettingsRow
                key={member.physicalProjectKey}
                title={`Attached by hand on ${member.environmentLabel ?? "Environment"}`}
                description={member.workspaceRoot}
                control={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void linkProjects([member], null).catch(reportLinkFailure)}
                    aria-label={`Detach ${member.workspaceRoot}`}
                  >
                    Detach
                  </Button>
                }
              />
            ))}
          </SettingsSection>
        )}
        <SettingsSection title={gt`Danger`}>
          <SettingsRow
            title={
              hasOtherMembers
                ? gt`Remove checkout`
                : group.memberProjects.length > 1
                  ? gt`Remove this project everywhere`
                  : gt`Remove project`
            }
            description={
              hasOtherMembers
                ? gt`Deletes the selected machine's checkout entries and their threads. Other machines and files on disk are not touched.`
                : group.memberProjects.length > 1
                  ? gt`${plural(
                      { count: group.memberProjects.length },
                      {
                        other: part`Deletes all ${{ count: group.memberProjects.length }} checkout entries and their threads on every machine. Files on disk are not touched.`,
                      },
                    )}`
                  : gt`Deletes the project entry and its threads. Files on disk are not touched.`
            }
            control={
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={!canEditGroup}
                onClick={() => void removeMembers(group.memberProjects)}
              >
                <Trash2Icon />
                {hasOtherMembers
                  ? gt`Remove checkout`
                  : group.memberProjects.length > 1
                    ? gt`Remove all entries`
                    : gt`Remove project`}
              </Button>
            }
          />
        </SettingsSection>
      </SettingsPageContainer>

      <ProjectFaviconPickerDialog
        key={`${filePickerProject.environmentId}:${filePickerProject.workspaceRoot}:${faviconPickerOpen}`}
        cwd={filePickerProject.workspaceRoot}
        environmentId={filePickerProject.environmentId}
        onOpenChange={setFaviconPickerOpen}
        {...(pickProjectFavicon
          ? { onPickExternal: () => pickProjectFavicon(filePickerProject.workspaceRoot) }
          : {})}
        onSelect={(path) => void setProjectIcon({ faviconPath: path, projectIcon: null })}
        open={faviconPickerOpen && canEditGroup}
        projectName={group.displayName}
      />
      {iconPickerOpen && canEditGroup ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            current={projectIcon}
            projectName={group.title}
            open
            onOpenChange={setIconPickerOpen}
            onSelect={(icon) => void setProjectIcon({ faviconPath: null, projectIcon: icon })}
          />
        </Suspense>
      ) : null}
    </>
  );
}
