import { thrownErrorMessage } from "@d4research/client-runtime/errors";
import { contextMenuSourceOf } from "../contextMenuSource";
import {
  ClipboardApiUnavailableError,
  ClipboardWriteError,
  writeTextToClipboard,
} from "../hooks/useCopyToClipboard";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { formatFilePathForClipboard } from "@d4research/client-runtime/media-actions";
import { readLocalApi } from "../localApi";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { scopeProjectRef, scopeThreadRef } from "@d4research/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@d4research/contracts/baseSchemas";
import { type M, msg, T, useGT, useMessages } from "gt-react";
import {
  FolderGit2Icon,
  FolderGitIcon,
  FolderIcon,
  PlusIcon,
  ScaleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  NotebookPenIcon,
} from "lucide-react";
import {
  Fragment,
  type Ref,
  type MouseEvent as ReactMouseEvent,
  memo,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useAtomValue } from "@effect/atom-react";
import {
  useComposerDraftStore,
  type ComposerThreadTarget,
  type DraftId,
} from "../composerDraftStore";
import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectPinButton } from "./ProjectPinButton";
import { useProject } from "../state/entities";
import { environmentThreadShells } from "../state/threads";
import {
  ADD_TO_MACHINE_LABEL_CLASS,
  type EnvMode,
  type EnvironmentOption,
  type PreviousWorktreeSeed,
  resolveContextStripLabelsCompact,
  resolveCurrentWorkspaceLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeLabel,
  resolvePreviousWorktreeSeed,
  shouldShowEnvironmentIndicator,
  isExplicitWorkspaceModeSelectionReason,
} from "./BranchToolbar.logic";
import {
  BranchToolbarBranchSelector,
  type BranchToolbarBranchSelectorHandle,
} from "./BranchToolbarBranchSelector";
import { BranchToolbarEnvironmentSelector } from "./BranchToolbarEnvironmentSelector";
import { openAddProjectToMachine } from "./AddProjectToMachineDialog";
import { type AddProjectTarget, useAddProjectTargets } from "../hooks/useAddProjectTargets";
import { BranchToolbarEnvModeSelector } from "./BranchToolbarEnvModeSelector";
import { PreviousWorktreeItemContent } from "./PreviousWorktreeItemContent";
import { WorktreeRepositoriesControl } from "./WorktreeRepositoriesControl";
import { useWorktreeBaseBranch } from "../worktreeRepositoryChoiceStore";
import { ThreadDetailsControl } from "./chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./chat/threadDetailsPanelStyles";
import { ComposerControl } from "./chat/ComposerControl";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import { Separator } from "./ui/separator";
import { MiddleTruncate } from "./ui/middle-truncate";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { textDirection } from "~/textDirection";
import { measureRestingComposerControls } from "./chat/restingComposerControlsMeasurement";
import { resolveRestingComposerControlsNaturalWidth } from "./composerFooterLayout";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@d4research/client-runtime/state/runtime";
import type { ProjectWorkspace, ProjectWorkspaceColor } from "@d4research/contracts/project";
import { useOpenDirectoryCommandPalette } from "../commandPaletteContext";
import { useIsMobile } from "../hooks/useMediaQuery";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import {
  PROJECT_WORKSPACE_COLORS,
  resolveWorkspaceColor,
  workspaceBadgeClassName,
  workspaceDisplayName,
} from "../lib/projectWorkspacePresentation";
import { Button } from "./ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "./ui/popover";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Textarea } from "./ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const isClipboardApiUnavailableError = Schema.is(ClipboardApiUnavailableError);
const isClipboardWriteError = Schema.is(ClipboardWriteError);

const EMPTY_PREVIOUS_WORKTREE_SEED_ATOM = Atom.make<PreviousWorktreeSeed | null>(null);

const previousWorktreeSeedAtomFamily = Atom.family((key: string) => {
  const [environmentId, projectId, currentWorktreePath] = JSON.parse(key) as [
    EnvironmentId,
    ProjectId,
    string | null,
  ];
  const projectRefs = [scopeProjectRef(environmentId, projectId)];
  return Atom.make((get) =>
    resolvePreviousWorktreeSeed({
      threads: get(environmentThreadShells.threadShellsForProjectRefsAtom(projectRefs)),
      currentWorktreePath,
    }),
  ).pipe(
    Atom.withEquality(
      (previous: PreviousWorktreeSeed | null, next: PreviousWorktreeSeed | null) =>
        previous === next ||
        (previous !== null &&
          next !== null &&
          previous.branch === next.branch &&
          previous.worktreePath === next.worktreePath),
    ),
    Atom.setIdleTTL(5 * 60_000),
  );
});

export interface BranchToolbarHandle {
  openBranchPicker: () => void;
  usePreviousWorktree: () => void;
}

interface BranchToolbarProps {
  layout?: "composer" | "panel";
  panelSection?: "all" | "machine" | "workspace" | "branch";
  /** Marks the machine row's icon with local checkout or worktree, for when no workspace row shows. */
  badgeWorkspaceMode?: boolean;
  /** The machine row is hidden, so the workspace row shows even for a folder with no worktrees. */
  machineRowHidden?: boolean;
  forceNewWorktree?: boolean;
  ref?: Ref<BranchToolbarHandle>;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  isServerThread: boolean;
  /** Offers the workspace choice: the project folder is a repository or tracks one. */
  showGitControls: boolean;
  /** False when the project folder has no branch of its own to pick. Defaults to `showGitControls`. */
  showBranchControls?: boolean;
  draftId?: DraftId;
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  /** Allow changing the workspace mode after a server thread has started. */
  allowWorkspaceModeChange?: boolean;
  machineLocked?: boolean;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest?: () => void;
  composerTarget?: ComposerThreadTarget | undefined;
  availableEnvironments?: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  contextStripCollapsed?: boolean;
  onContextStripCollapsedChange?: (collapsed: boolean) => void;
  /** Reserved host used by the upstream compact-composer layout. */
  composerControlsHostRef?: (element: HTMLDivElement | null) => void;
  contextStripVisible?: boolean;
}

function WorkspaceBadge(props: {
  workspace: ProjectWorkspace;
  index: number;
  compact?: boolean;
  onColorChange: (color: ProjectWorkspaceColor) => void;
}) {
  const color = resolveWorkspaceColor(props.workspace, props.index);
  return (
    <Menu>
      <MenuTrigger
        className={workspaceBadgeClassName(
          color,
          `truncate rounded px-1.5 py-0.5 text-[10px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${props.compact ? "max-w-20" : "max-w-32"}`,
        )}
        title={`${props.workspace.path} · Change directory color`}
      >
        {workspaceDisplayName(props.workspace, props.index)}
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="w-36">
        <MenuGroup>
          <MenuGroupLabel>Directory color</MenuGroupLabel>
          {PROJECT_WORKSPACE_COLORS.map((option) => (
            <MenuItem key={option.color} onClick={() => props.onColorChange(option.color)}>
              <span className={`size-2.5 rounded-full ${option.dotClassName}`} />
              <span>{option.label}</span>
              {option.color === color ? <CheckIcon className="ms-auto size-3.5" /> : null}
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

function AgentGuidanceButton(props: { workspace: ProjectWorkspace; onClick: () => void }) {
  const hasGuidance = Boolean(props.workspace.agentGuidance?.trim());
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className={hasGuidance ? "text-primary" : "text-muted-foreground"}
            aria-label={`Edit agent guidance for ${props.workspace.label ?? props.workspace.path}`}
            onClick={props.onClick}
          />
        }
      >
        <NotebookPenIcon className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="top">
        {hasGuidance ? "Edit agent guidance" : "Add agent guidance"}
      </TooltipPopup>
    </Tooltip>
  );
}

function showWorkspaceContextMenu(event: ReactMouseEvent, workspacePath: string, m: M) {
  const api = readLocalApi();
  if (!api) return;
  event.preventDefault();
  event.stopPropagation();
  void api.contextMenu
    .show(
      [{ id: "copy-path", label: m(msg("Copy full path")), icon: "copy" }],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    )
    .then((action) => {
      if (action !== "copy-path") return;
      const clipboardPath = formatFilePathForClipboard(workspacePath);
      void writeTextToClipboard(clipboardPath, {
        target: "workspace path",
        unavailableMessage: msg("Clipboard API is unavailable while copying workspace path."),
        failureMessage: msg("Failed to copy workspace path to the clipboard."),
      }).then(undefined, (error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Failed to copy path")),
            description: isClipboardApiUnavailableError(error)
              ? m(msg("Clipboard API is unavailable while copying workspace path."))
              : isClipboardWriteError(error)
                ? m(msg("Failed to copy workspace path to the clipboard."))
                : (thrownErrorMessage(error, m) ?? m(msg("An error occurred."))),
          }),
        );
      });
    });
}

interface RunContextSelectorProps {
  mode?: "toolbar" | "machine" | "workspace";
  badgeWorkspaceMode?: boolean;
  workspaceRoot?: string;
  forceNewWorktree: boolean;
  /** False when the folder has no repository a worktree could come from. */
  offersWorkspaceModes: boolean;
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  envModeLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[] | undefined;
  showEnvironmentPicker: boolean;
  showEnvironmentIndicator: boolean;
  onEnvironmentChange: ((environmentId: EnvironmentId) => void) | undefined;
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  onEnvModeChange: (mode: EnvMode) => void;
  previousWorktreeLabel: string | null;
  previousWorktreeBranch: string | null;
  onUsePreviousWorktree: () => void;
  addTargets: readonly AddProjectTarget[];
  onAddToMachine: (environmentId: EnvironmentId) => void;
}

const RunContextSelector = memo(function RunContextSelector({
  mode = "toolbar",
  badgeWorkspaceMode = false,
  workspaceRoot,
  forceNewWorktree: requestedForceNewWorktree,
  offersWorkspaceModes,
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  envModeLocked,
  environmentId,
  availableEnvironments,
  showEnvironmentPicker,
  showEnvironmentIndicator: showToolbarMachine,
  onEnvironmentChange,
  effectiveEnvMode: requestedEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  previousWorktreeLabel,
  previousWorktreeBranch,
  onUsePreviousWorktree,
  addTargets,
  onAddToMachine,
}: RunContextSelectorProps) {
  const gt = useGT();
  const m = useMessages();
  const [menuOpen, setMenuOpen] = useState(false);
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const composerFloatingLayerProps = useComposerMenuProps();
  const orderedEnvironments = useOrderWhileOpen(
    availableEnvironments ?? [],
    (env) => env.environmentId,
    menuOpen,
  );
  const activeEnvironment =
    availableEnvironments?.find((env) => env.environmentId === environmentId) ?? null;
  // A folder no worktree can come from runs threads in place, whatever mode was requested.
  const forceNewWorktree = offersWorkspaceModes && requestedForceNewWorktree;
  const effectiveEnvMode = offersWorkspaceModes ? requestedEnvMode : "local";
  const WorkspaceIcon =
    effectiveEnvMode === "worktree"
      ? FolderGit2Icon
      : activeWorktreePath && offersWorkspaceModes
        ? FolderGitIcon
        : FolderIcon;
  const workspaceLabel = forceNewWorktree
    ? resolveEnvModeLabel("worktree", m)
    : envModeLocked
      ? resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)
      : effectiveEnvMode === "worktree"
        ? resolveEnvModeLabel("worktree", m)
        : resolveCurrentWorkspaceLabel(activeWorktreePath, m);
  const isPanel = mode !== "toolbar";
  const showMachineMenu = mode !== "workspace" && (showEnvironmentPicker || addTargets.length > 0);
  const showWorkspaceMenu =
    mode !== "machine" && offersWorkspaceModes && (mode === "toolbar" || !forceNewWorktree);
  const isLocked =
    envLocked || (mode === "machine" ? !showMachineMenu : envModeLocked || !showWorkspaceMenu);
  const showEnvironmentIndicator = mode === "machine" || (mode === "toolbar" && showToolbarMachine);
  const machineLabel = autoEnvironmentLabel ?? activeEnvironment?.label ?? gt`Run on`;
  const context = showEnvironmentIndicator ? machineLabel : workspaceLabel;
  const panelLabel = isPanel ? gt`Run context: ${{ context }}` : undefined;
  const workspacePath =
    forceNewWorktree || (effectiveEnvMode === "worktree" && !activeWorktreePath)
      ? null
      : (activeWorktreePath ?? workspaceRoot);
  const handleContextMenu = (event: ReactMouseEvent) => {
    if (isPanel && workspacePath) {
      showWorkspaceContextMenu(event, workspacePath, m);
    }
  };
  const workspaceIcon = (
    <SharedTooltipTrigger
      render={<span className="inline-flex shrink-0" />}
      label={
        isPanel ? (
          forceNewWorktree ? (
            gt`Each model starts in its own worktree.`
          ) : workspacePath ? (
            <bdi dir="ltr">{workspacePath}</bdi>
          ) : (
            workspaceLabel
          )
        ) : (
          workspaceLabel
        )
      }
    >
      <WorkspaceIcon className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0"} />
    </SharedTooltipTrigger>
  );
  const environmentIcon = (
    <SharedTooltipTrigger
      render={<span className="relative inline-flex shrink-0" />}
      label={badgeWorkspaceMode ? `${machineLabel} · ${workspaceLabel}` : machineLabel}
    >
      {autoEnvironmentLabel ? (
        <ScaleIcon
          className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0"}
          aria-hidden="true"
        />
      ) : (
        <EnvironmentMachineIcon
          kind={activeEnvironment?.machine ?? "server"}
          // Wide machine glyphs need a little more box to match the square row icons.
          className={
            isPanel ? cn(THREAD_DETAILS_PANEL_ICON_CLASS, "-mx-px size-4.5") : "size-3 shrink-0"
          }
        />
      )}
      {badgeWorkspaceMode ? (
        <WorkspaceIcon
          className="absolute -end-1 -bottom-1 size-2.5 rounded-xs bg-popover text-muted-foreground"
          strokeWidth={2.5}
          aria-hidden="true"
        />
      ) : null}
    </SharedTooltipTrigger>
  );
  const icon = !showEnvironmentIndicator ? (
    workspaceIcon
  ) : isPanel ? (
    environmentIcon
  ) : (
    // Button's SVG margins consume 4px of the gap; mx-0! restores the intended 2px.
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {environmentIcon}
      {workspaceIcon}
    </span>
  );
  const triggerContent = (
    <>
      {icon}
      <ComposerContextLabel displayMode={isPanel ? "panel" : "toolbar"}>
        {showEnvironmentIndicator ? (
          <span dir={textDirection(machineLabel)}>{machineLabel}</span>
        ) : mode === "toolbar" ? (
          (autoEnvironmentLabel ?? workspaceLabel)
        ) : (
          workspaceLabel
        )}
      </ComposerContextLabel>
      {mode === "machine" && !offersWorkspaceModes ? workspaceIcon : null}
    </>
  );

  if (isLocked) {
    return (
      <span
        className={cn(
          "inline-flex h-7 min-w-0 max-w-[48%] flex-initial items-center justify-start gap-1 rounded-md border border-transparent px-1.75 font-normal text-foreground/70 text-sm sm:h-6 sm:text-xs dark:text-muted-foreground",
          isPanel && "max-w-full",
          isPanel && THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
        )}
        onContextMenu={handleContextMenu}
        aria-label={panelLabel}
        data-composer-context-control
      >
        {triggerContent}
      </span>
    );
  }

  return (
    <Menu open={menuOpen} onOpenChange={setMenuOpen}>
      <MenuTrigger
        render={isPanel ? <ThreadDetailsControl part="select" /> : <ComposerControl size="xs" />}
        className={isPanel ? undefined : "min-w-0 max-w-[48%] flex-initial justify-start"}
        onContextMenu={handleContextMenu}
        onMouseDownCapture={
          isPanel
            ? (event) => {
                if (event.button !== 0 || event.ctrlKey) event.stopPropagation();
              }
            : undefined
        }
        aria-label={panelLabel}
        data-composer-context-control
        data-composer-shortcut={[
          showMachineMenu && showEnvironmentPicker ? "composer.host" : "",
          showWorkspaceMenu && !envModeLocked ? "composer.workspace" : "",
        ].join(" ")}
      >
        {triggerContent}
        {!isPanel ? <ChevronDownIcon className="size-3 shrink-0 mx-0!" /> : null}
      </MenuTrigger>
      <MenuPopup
        align="start"
        side={isPanel ? "bottom" : "top"}
        className={
          isPanel
            ? "w-(--anchor-width)"
            : previousWorktreeLabel
              ? "w-[min(21rem,calc(100vw-2rem))]"
              : undefined
        }
        onKeyDown={(event) =>
          handleHighlightedPinKeyDown(
            event,
            keybindings,
            orderedEnvironments,
            (env) => env.environmentId,
            (env) => setEnvironmentPinned(env.environmentId, !env.pinned),
          )
        }
        {...(!isPanel ? composerFloatingLayerProps : {})}
      >
        {showMachineMenu ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>
                <T>Run on</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                value={autoEnvironmentLabel ? "auto" : environmentId}
                onValueChange={(value) =>
                  value === "auto"
                    ? onAutoEnvironment?.()
                    : onEnvironmentChange?.(value as EnvironmentId)
                }
              >
                {onAutoEnvironment && (
                  <MenuRadioItem
                    value="auto"
                    disabled={envLocked}
                    closeOnClick
                    onClick={() => {
                      if (autoEnvironmentLabel) onAutoEnvironment?.();
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ScaleIcon className="size-3" aria-hidden="true" />
                      <span className="min-w-0 truncate">
                        {autoEnvironmentLabel ?? gt`Auto balance`}
                      </span>
                    </span>
                  </MenuRadioItem>
                )}
                {orderedEnvironments.map((env, index) => {
                  const showPinnedBreak = isPinnedSectionBoundary(
                    orderedEnvironments,
                    index,
                    (candidate) => candidate.pinned === true,
                  );
                  return (
                    <Fragment key={env.environmentId}>
                      {showPinnedBreak ? <MenuSeparator /> : null}
                      <MenuRadioItem
                        data-pin-item-id={env.environmentId}
                        disabled={
                          envLocked || (!onEnvironmentChange && env.environmentId !== environmentId)
                        }
                        value={env.environmentId}
                        closeOnClick
                      >
                        <span className="flex w-full min-w-0 items-center gap-1.5">
                          <EnvironmentMachineIcon kind={env.machine} className="size-3 shrink-0" />
                          <span className="min-w-0 flex-1 truncate" dir={textDirection(env.label)}>
                            {env.label}
                          </span>
                          <ProjectPinButton
                            name={env.label}
                            pinned={env.pinned === true}
                            shortcutLabel={pinShortcutLabel}
                            onToggle={() => setEnvironmentPinned(env.environmentId, !env.pinned)}
                          />
                        </span>
                      </MenuRadioItem>
                    </Fragment>
                  );
                })}
              </MenuRadioGroup>
              {addTargets.length > 0 ? (
                <MenuSub>
                  <MenuSubTrigger>
                    <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                      <PlusIcon className="size-3" />
                      <span className="min-w-0 truncate">
                        <T>Add to another machine</T>
                      </span>
                    </span>
                  </MenuSubTrigger>
                  <MenuSubPopup {...(!isPanel ? composerFloatingLayerProps : {})}>
                    {addTargets.map((target) => (
                      <MenuItem
                        key={target.environmentId}
                        onClick={() => onAddToMachine(target.environmentId)}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <EnvironmentMachineIcon kind={target.machine} className="size-3" />
                          <span className="min-w-0 truncate" dir={textDirection(target.label)}>
                            {target.label}
                          </span>
                        </span>
                      </MenuItem>
                    ))}
                  </MenuSubPopup>
                </MenuSub>
              ) : null}
            </MenuGroup>
            {showWorkspaceMenu ? <MenuSeparator /> : null}
          </>
        ) : null}
        {showWorkspaceMenu ? (
          <MenuGroup>
            <MenuGroupLabel>
              <T>Workspace</T>
            </MenuGroupLabel>
            <MenuRadioGroup
              value={effectiveEnvMode}
              onValueChange={(value, eventDetails) => {
                if (!isExplicitWorkspaceModeSelectionReason(eventDetails.reason)) return;
                if (value === "previous-worktree") {
                  onUsePreviousWorktree();
                  return;
                }
                onEnvModeChange(value as EnvMode);
              }}
            >
              <MenuRadioItem
                disabled={envModeLocked || forceNewWorktree}
                value="local"
                closeOnClick
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {activeWorktreePath ? (
                    <FolderGitIcon className="size-3" />
                  ) : (
                    <FolderIcon className="size-3" />
                  )}
                  <MiddleTruncate value={resolveCurrentWorkspaceLabel(activeWorktreePath, m)} />
                </span>
              </MenuRadioItem>
              <MenuRadioItem disabled={envModeLocked} value="worktree" closeOnClick>
                <span className="flex min-w-0 items-center gap-1.5">
                  <FolderGit2Icon className="size-3" />
                  <span className="min-w-0 truncate">{resolveEnvModeLabel("worktree", m)}</span>
                </span>
              </MenuRadioItem>
              {previousWorktreeLabel ? (
                <MenuRadioItem disabled={envModeLocked} value="previous-worktree" closeOnClick>
                  <PreviousWorktreeItemContent branch={previousWorktreeBranch} />
                </MenuRadioItem>
              ) : null}
            </MenuRadioGroup>
          </MenuGroup>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});

const COMPOSER_CONTEXT_MOTION_DURATION_MS = 180;
const COMPOSER_CONTEXT_MOTION_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const COMPOSER_CONTEXT_LABEL_SELECTOR = "[data-composer-label]";

/** A hidden or squeezed label's scrollWidth loses its tail, causing label/icon flapping. */
function labelTextWidth(label: HTMLElement, range: Range): number {
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  let width = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    width += range.getBoundingClientRect().width;
  }
  const motion = label.querySelector<HTMLElement>("[data-composer-label-motion]");
  const maxWidth = motion ? Number.parseFloat(getComputedStyle(motion).maxWidth) : Number.NaN;
  return Number.isFinite(maxWidth) ? Math.min(width, maxWidth) : width;
}

function animateLabelWidths(
  previousRects: ReadonlyMap<HTMLElement, DOMRect>,
  animations: Map<HTMLElement, Animation>,
) {
  for (const animation of animations.values()) animation.cancel();
  animations.clear();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  for (const [label, previousRect] of previousRects) {
    if (!label.isConnected) continue;
    const nextWidth = label.getBoundingClientRect().width;
    if (Math.abs(previousRect.width - nextWidth) < 0.5) continue;

    const animation = label.animate(
      [
        { width: `${previousRect.width}px`, maxWidth: `${previousRect.width}px` },
        { width: `${nextWidth}px`, maxWidth: `${nextWidth}px` },
      ],
      {
        duration: COMPOSER_CONTEXT_MOTION_DURATION_MS,
        easing: COMPOSER_CONTEXT_MOTION_EASING,
        fill: "backwards",
      },
    );
    animations.set(label, animation);
    animation.addEventListener(
      "finish",
      () => {
        if (animations.get(label) === animation) animations.delete(label);
      },
      { once: true },
    );
  }
}

/**
 * Whether the strip's labels must collapse to icons. The strip is measured when
 * it, a control group or a hosted control resizes, when its text or children
 * change, and when fonts load, which covers everything the widths depend on.
 */
function useLabelsOverflow(): readonly [
  attach: (element: HTMLDivElement | null) => (() => void) | undefined,
  overflows: boolean,
] {
  const [overflows, setOverflows] = useState(false);

  const attach = (current: HTMLDivElement | null) => {
    if (!current) return;
    const labelAnimations = new Map<HTMLElement, Animation>();

    const measure = () => {
      // The committed attribute, not render state, so a stale closure cannot misread it.
      const compact = current.hasAttribute("data-compact");
      const stripWidth = current.clientWidth;
      if (stripWidth === 0) return;
      const stripStyle = getComputedStyle(current);
      const available =
        stripWidth -
        (Number.parseFloat(stripStyle.paddingInlineStart) || 0) -
        (Number.parseFloat(stripStyle.paddingInlineEnd) || 0);
      const contentWidth = (parent: Element): number => {
        const gap = Number.parseFloat(getComputedStyle(parent).columnGap) || 0;
        let width = 0;
        let counted = 0;
        for (const child of parent.children) {
          if (!(child instanceof HTMLElement)) continue;
          if (child.offsetWidth === 0) continue;
          const style = getComputedStyle(child);
          const position = style.position;
          if (position === "absolute" || position === "fixed") continue;
          width +=
            child.offsetWidth +
            (Number.parseFloat(style.marginInlineStart) || 0) +
            (Number.parseFloat(style.marginInlineEnd) || 0);
          counted += 1;
        }
        return width + gap * Math.max(0, counted - 1);
      };
      const stripGap = Number.parseFloat(stripStyle.columnGap) || 0;
      let needed = 0;
      let groups = 0;
      for (const child of current.children) {
        if (!(child instanceof HTMLElement)) continue;
        // Reserve overflowed controls' width to prevent repeated hiding and expansion.
        const hostedControls = child.matches('[data-chat-resting-composer-controls-host="true"]')
          ? child.querySelector<HTMLElement>('[data-chat-composer-resting-controls="true"]')
          : null;
        const hostedMeasurement = hostedControls
          ? measureRestingComposerControls(hostedControls)
          : null;
        const width = hostedMeasurement
          ? resolveRestingComposerControlsNaturalWidth(hostedMeasurement)
          : contentWidth(hostedControls ?? child);
        if (width <= 1) continue;
        needed += width;
        groups += 1;
      }
      needed += stripGap * Math.max(0, groups - 1);
      const range = document.createRange();
      for (const label of current.querySelectorAll<HTMLElement>("[data-composer-label]")) {
        needed += Math.max(0, labelTextWidth(label, range) - label.getBoundingClientRect().width);
      }
      const nextOverflows = resolveContextStripLabelsCompact({
        compact,
        neededWidth: needed,
        availableWidth: available,
      });
      if (nextOverflows === compact) return;
      const previousRects = new Map(
        Array.from(current.querySelectorAll<HTMLElement>(COMPOSER_CONTEXT_LABEL_SELECTOR)).map(
          (label) => [label, label.getBoundingClientRect()] as const,
        ),
      );
      flushSync(() => setOverflows(nextOverflows));
      animateLabelWidths(previousRects, labelAnimations);
    };

    let stopResize = () => {};
    const observeSizes = () => {
      stopResize();
      stopResize = observeResize(
        [
          current,
          ...Array.from(current.children),
          ...Array.from(current.querySelectorAll("[data-chat-composer-resting-controls='true']")),
          ...Array.from(current.querySelectorAll(COMPOSER_CONTEXT_LABEL_SELECTOR)),
        ],
        measure,
      );
    };
    observeSizes();
    // Text and control changes alter natural widths without resizing a hidden
    // or squeezed label, so they re-measure too. Only added or removed elements
    // can change the observed set; re-subscribing delivers a measure itself.
    const mutations = new MutationObserver((records) => {
      const elementsChanged = records.some((record) =>
        [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof Element),
      );
      if (elementsChanged) observeSizes();
      else measure();
    });
    mutations.observe(current, { childList: true, characterData: true, subtree: true });
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      stopResize();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
      for (const animation of labelAnimations.values()) animation.cancel();
    };
  };

  return [attach, overflows] as const;
}

export const BranchToolbar = memo(function BranchToolbar({
  layout = "composer",
  panelSection = "all",
  badgeWorkspaceMode = false,
  machineRowHidden = false,
  forceNewWorktree = false,
  ref,
  environmentId,
  threadId,
  projectId,
  worktreePath,
  isServerThread,
  showGitControls,
  showBranchControls = showGitControls,
  draftId,
  onEnvModeChange,
  envMode,
  activeThreadBranchOverride,
  onActiveThreadBranchOverrideChange,
  startFromOrigin,
  onStartFromOriginChange,
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  allowWorkspaceModeChange = false,
  machineLocked = envLocked,
  onCheckoutPullRequestRequest,
  onComposerFocusRequest,
  composerTarget,
  availableEnvironments,
  onEnvironmentChange,
  contextStripCollapsed = false,
  onContextStripCollapsedChange = () => {},
  composerControlsHostRef,
}: BranchToolbarProps) {
  const m = useMessages();
  const branchSelectorRef = useRef<BranchToolbarBranchSelectorHandle>(null);
  const composerFloatingLayerProps = useComposerMenuProps();
  const threadRef = scopeThreadRef(environmentId, threadId);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  // The composer retains resolved thread details while bootstrap cleanup can remove its shell.
  const activeProjectRef = scopeProjectRef(environmentId, projectId);
  const activeProject = useProject(activeProjectRef);
  const isMobile = useIsMobile();
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });
  const activeWorktreePath = forceNewWorktree ? null : worktreePath;
  const effectiveEnvMode = forceNewWorktree ? "worktree" : envMode;
  const envModeLocked =
    !allowWorkspaceModeChange && (envLocked || (isServerThread && activeWorktreePath !== null));

  const canUsePreviousWorktree = !isServerThread && !envModeLocked && !forceNewWorktree;
  const previousWorktreeSeed = useAtomValue(
    canUsePreviousWorktree
      ? previousWorktreeSeedAtomFamily(
          JSON.stringify([environmentId, projectId, activeWorktreePath]),
        )
      : EMPTY_PREVIOUS_WORKTREE_SEED_ATOM,
  );
  const previousWorktreeLabel = previousWorktreeSeed
    ? resolvePreviousWorktreeLabel(previousWorktreeSeed, m)
    : null;
  const onUsePreviousWorktree = () => {
    if (!previousWorktreeSeed) return;
    setDraftThreadContext(draftId ?? threadRef, {
      branch: previousWorktreeSeed.branch,
      worktreePath: previousWorktreeSeed.worktreePath,
      envMode: "worktree",
      projectRef: activeProjectRef,
    });
  };

  useImperativeHandle(
    ref,
    () => ({
      openBranchPicker: () => branchSelectorRef.current?.open(),
      usePreviousWorktree: () => {
        if (!showGitControls || !canUsePreviousWorktree || !previousWorktreeSeed) return;
        onUsePreviousWorktree();
        onComposerFocusRequest?.();
      },
    }),
    [
      canUsePreviousWorktree,
      onComposerFocusRequest,
      onUsePreviousWorktree,
      previousWorktreeSeed,
      showGitControls,
    ],
  );

  const cloneTargets = useAddProjectTargets(activeProject, availableEnvironments);
  const addTargets = machineLocked ? [] : cloneTargets;
  const onAddToMachine = (targetEnvironmentId: EnvironmentId | null) =>
    openAddProjectToMachine({ projectRef: activeProjectRef, targetEnvironmentId });
  // A project on one machine still gets the picker when it can be added to another.
  const hasMultipleEnvironments = (availableEnvironments?.length ?? 0) > 1 || addTargets.length > 0;
  const showEnvironmentPicker =
    !machineLocked && hasMultipleEnvironments && onEnvironmentChange !== undefined;
  const activeEnvironmentOption =
    availableEnvironments?.find((env) => env.environmentId === environmentId) ?? null;
  // Started threads get no handler but still show which machine they run on,
  // matching the strip visibility ChatView computes from the same inputs.
  const showEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });
  const [attachStrip, labelsOverflow] = useLabelsOverflow();
  const workspaceRoots: ReadonlyArray<ProjectWorkspace> = activeProject?.workspaceRoots?.length
    ? activeProject.workspaceRoots
    : activeProject
      ? [{ path: activeProject.workspaceRoot, label: "Primary directory" }]
      : [];
  const canCollapseContextStrip = !isMobile && showGitControls && workspaceRoots.length > 1;
  const isContextStripCollapsed =
    (isMobile && showGitControls && workspaceRoots.length > 1) ||
    (canCollapseContextStrip && contextStripCollapsed);
  const openDirectoryPicker = useOpenDirectoryCommandPalette();
  const reportWorkspaceRootFailure = (result: Awaited<ReturnType<typeof updateProject>>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Failed to update project directories",
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  };
  const persistWorkspaceRoots = async (nextRoots: ReadonlyArray<ProjectWorkspace>) => {
    if (!activeProject) return;
    const result = await updateProject({
      environmentId: activeProject.environmentId,
      input: { projectId: activeProject.id, workspaceRoots: nextRoots },
    });
    reportWorkspaceRootFailure(result);
  };
  const addWorkspaceRoot = () => {
    if (!activeProject) return;
    openDirectoryPicker({
      environmentId: activeProject.environmentId,
      initialPath: activeProject.workspaceRoot,
      onSelect: async (selectedPath) => {
        const normalizedPath = selectedPath.replace(/[\\/]+$/, "") || selectedPath;
        if (workspaceRoots.some((root) => root.path === normalizedPath)) {
          toastManager.add({ type: "warning", title: "Directory is already in this project" });
          return;
        }
        await persistWorkspaceRoots([...workspaceRoots, { path: normalizedPath }]);
      },
    });
  };
  const setWorkspaceRootMode = (path: string, mode: EnvMode) => {
    void persistWorkspaceRoots(
      workspaceRoots.map((root) =>
        root.path === path ? { ...root, defaultThreadEnvMode: mode } : root,
      ),
    );
  };
  const setWorkspaceRootColor = (path: string, color: ProjectWorkspaceColor) => {
    void persistWorkspaceRoots(
      workspaceRoots.map((root) => (root.path === path ? { ...root, color } : root)),
    );
  };
  const [guidanceWorkspacePath, setGuidanceWorkspacePath] = useState<string | null>(null);
  const guidanceWorkspace =
    workspaceRoots.find((root) => root.path === guidanceWorkspacePath) ?? null;
  const [guidanceDraft, setGuidanceDraft] = useState("");
  const openAgentGuidance = (workspace: ProjectWorkspace) => {
    setGuidanceWorkspacePath(workspace.path);
    setGuidanceDraft(workspace.agentGuidance ?? "");
  };
  const saveAgentGuidance = async () => {
    if (!guidanceWorkspace) return;
    const guidance = guidanceDraft.trim();
    await persistWorkspaceRoots(
      workspaceRoots.map((root) =>
        root.path === guidanceWorkspace.path
          ? {
              ...root,
              ...(guidance ? { agentGuidance: guidance } : { agentGuidance: undefined }),
            }
          : root,
      ),
    );
    setGuidanceWorkspacePath(null);
  };

  const addWorkspaceRootButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Add directory to project"
            onClick={addWorkspaceRoot}
          />
        }
      >
        <PlusIcon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">Add directory to project</TooltipPopup>
    </Tooltip>
  );

  const expandContextStrip = () => {
    if (isMobile) return;
    onContextStripCollapsedChange(false);
  };

  const useDirectoryChips = showGitControls && workspaceRoots.length > 1;
  const showCompactStrip = isContextStripCollapsed || useDirectoryChips;
  const compactContextStrip = showCompactStrip ? (
    <div
      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 overflow-x-auto overflow-y-hidden py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      onClick={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("button,[role='button']")) {
          return;
        }
        if (!useDirectoryChips) expandContextStrip();
      }}
    >
      {addWorkspaceRootButton}
      {showEnvironmentIndicator && availableEnvironments ? (
        <BranchToolbarEnvironmentSelector
          compact
          envLocked={machineLocked}
          environmentId={environmentId}
          availableEnvironments={availableEnvironments}
          autoEnvironmentLabel={autoEnvironmentLabel}
          onAutoEnvironment={onAutoEnvironment}
          {...(showEnvironmentPicker ? { onEnvironmentChange } : {})}
          {...(addTargets.length > 0 ? { onAddToMachine: () => onAddToMachine(null) } : {})}
        />
      ) : null}
      {workspaceRoots.map((root, rootIndex) => {
        const isPrimary = rootIndex === 0;
        const controls = (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <WorkspaceBadge
              workspace={root}
              index={rootIndex}
              compact
              onColorChange={(color) => setWorkspaceRootColor(root.path, color)}
            />
            <BranchToolbarEnvModeSelector
              compact
              envLocked={isPrimary ? envModeLocked : false}
              effectiveEnvMode={
                isPrimary ? effectiveEnvMode : (root.defaultThreadEnvMode ?? "local")
              }
              activeWorktreePath={isPrimary ? activeWorktreePath : null}
              onEnvModeChange={(mode) =>
                isPrimary ? onEnvModeChange(mode) : setWorkspaceRootMode(root.path, mode)
              }
              {...(isPrimary
                ? {
                    previousWorktreeLabel,
                    previousWorktreeBranch: previousWorktreeSeed?.branch ?? null,
                    onUsePreviousWorktree,
                  }
                : {})}
            />
            <AgentGuidanceButton workspace={root} onClick={() => openAgentGuidance(root)} />
            <BranchToolbarBranchSelector
              ref={branchSelectorRef}
              compact
              forceNewWorktree={isPrimary && forceNewWorktree}
              className="min-w-0 max-w-36"
              environmentId={environmentId}
              threadId={threadId}
              {...(draftId ? { draftId } : {})}
              envLocked={isPrimary ? envLocked : false}
              allowWorkspaceModeChange={isPrimary ? allowWorkspaceModeChange : false}
              effectiveEnvModeOverride={
                isPrimary ? envMode : (root.defaultThreadEnvMode ?? envMode)
              }
              {...(isPrimary && activeThreadBranchOverride !== undefined
                ? { activeThreadBranchOverride }
                : {})}
              {...(isPrimary && onActiveThreadBranchOverrideChange
                ? { onActiveThreadBranchOverrideChange }
                : {})}
              startFromOrigin={startFromOrigin}
              onStartFromOriginChange={onStartFromOriginChange}
              {...(isPrimary && onCheckoutPullRequestRequest
                ? { onCheckoutPullRequestRequest }
                : {})}
              {...(isPrimary ? {} : { workspaceRootOverride: root.path })}
              {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
            />
          </div>
        );
        return useDirectoryChips ? (
          <Popover key={root.path}>
            <PopoverTrigger
              data-composer-context-control="true"
              className={workspaceBadgeClassName(
                resolveWorkspaceColor(root, rootIndex),
                "flex h-7 max-w-44 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              )}
              aria-label={`Directory controls for ${workspaceDisplayName(root, rootIndex)}`}
              title={root.path}
            >
              <FolderIcon className="size-3 shrink-0 opacity-70" />
              <span className="truncate">{workspaceDisplayName(root, rootIndex)}</span>
              <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
            </PopoverTrigger>
            <PopoverPopup
              {...composerFloatingLayerProps}
              side="top"
              align="start"
              className="w-80 max-w-[calc(100vw-2rem)] space-y-3 p-3"
            >
              <div className="space-y-1">
                <PopoverTitle className="text-xs">
                  {workspaceDisplayName(root, rootIndex)}
                  {isPrimary ? (
                    <span className="ms-2 font-normal text-muted-foreground">Primary</span>
                  ) : null}
                </PopoverTitle>
                <p className="break-all font-mono text-[10px] text-muted-foreground">{root.path}</p>
              </div>
              {controls}
            </PopoverPopup>
          </Popover>
        ) : (
          <div key={root.path} className="shrink-0">
            {controls}
          </div>
        );
      })}
      {!useDirectoryChips ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="ms-auto shrink-0 max-md:hidden"
                aria-label="Expand project context"
                onClick={expandContextStrip}
              />
            }
          >
            <ChevronDownIcon className="size-3" />
          </TooltipTrigger>
          <TooltipPopup side="top">Expand project context</TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  ) : null;

  const collapseContextStripButton = canCollapseContextStrip ? (
    <div className="pointer-events-none absolute end-0 bottom-1 start-1 z-20 flex">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="pointer-events-auto bg-background/45 text-muted-foreground/70 shadow-xs hover:bg-background/75 hover:text-foreground"
              aria-label="Collapse project context"
              onClick={() => onContextStripCollapsedChange(true)}
            />
          }
        >
          <ChevronUpIcon className="size-3" />
        </TooltipTrigger>
        <TooltipPopup side="top">Collapse project context</TooltipPopup>
      </Tooltip>
    </div>
  ) : null;
  const plainProjectBaseBranch = useWorktreeBaseBranch(activeProject ?? null);

  if (!activeProject) return null;

  const startsNewWorktree =
    showGitControls && effectiveEnvMode === "worktree" && activeWorktreePath === null;
  const offersRepositoryChoice =
    startsNewWorktree &&
    !isServerThread &&
    !envModeLocked &&
    (activeProject.trackedFolders?.length ?? 0) > 0;

  const runContextProps = {
    forceNewWorktree,
    offersWorkspaceModes: showGitControls,
    workspaceRoot: activeProject.workspaceRoot,
    autoEnvironmentLabel,
    onAutoEnvironment,
    envLocked,
    envModeLocked,
    environmentId,
    availableEnvironments,
    showEnvironmentPicker,
    showEnvironmentIndicator,
    onEnvironmentChange,
    effectiveEnvMode,
    activeWorktreePath,
    onEnvModeChange,
    previousWorktreeLabel,
    previousWorktreeBranch: previousWorktreeSeed?.branch ?? null,
    onUsePreviousWorktree,
    addTargets,
    onAddToMachine,
  } satisfies RunContextSelectorProps;

  if (layout === "panel") {
    const showMachine =
      activeEnvironmentOption !== null ||
      !!autoEnvironmentLabel ||
      showEnvironmentPicker ||
      (!envLocked && addTargets.length > 0);
    const showMachineRow = showMachine && (panelSection === "all" || panelSection === "machine");
    const showWorkspaceRow =
      (showGitControls || !showMachine || machineRowHidden) &&
      (panelSection === "all" || panelSection === "workspace");
    const showBranchRow =
      showBranchControls && (panelSection === "all" || panelSection === "branch");
    // Thread details hides a block only when it is `:empty`, so skip the wrapper too.
    if (!showMachineRow && !showWorkspaceRow && !showBranchRow) return null;
    return (
      <div className="flex w-full flex-col" data-thread-panel-run-context>
        {showMachineRow ? (
          <RunContextSelector
            {...runContextProps}
            mode="machine"
            badgeWorkspaceMode={badgeWorkspaceMode && showGitControls}
          />
        ) : null}
        {showWorkspaceRow ? <RunContextSelector {...runContextProps} mode="workspace" /> : null}
        {showBranchRow ? (
          <BranchToolbarBranchSelector
            displayMode="panel"
            forceNewWorktree={forceNewWorktree}
            className="w-full"
            environmentId={environmentId}
            threadId={threadId}
            {...(draftId ? { draftId } : {})}
            envLocked={envLocked}
            effectiveEnvModeOverride={effectiveEnvMode}
            {...(activeThreadBranchOverride !== undefined ? { activeThreadBranchOverride } : {})}
            {...(onActiveThreadBranchOverrideChange ? { onActiveThreadBranchOverrideChange } : {})}
            startFromOrigin={startFromOrigin}
            onStartFromOriginChange={onStartFromOriginChange}
            {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
            {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
            composerTarget={composerTarget}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div
      ref={attachStrip}
      data-compact={!showCompactStrip && labelsOverflow ? "" : undefined}
      data-collapsed={showCompactStrip ? "true" : undefined}
      className="chat-composer-context-strip group/composer-context -mt-4 mx-auto flex w-[calc(100%-2.75rem)] max-w-[calc(48rem-2.75rem)] items-center gap-2 overflow-x-clip overflow-y-visible ps-1 pe-2 pt-5 pb-1"
    >
      {compactContextStrip}
      {!showCompactStrip && isMobile && showGitControls ? (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {addWorkspaceRootButton}
          <RunContextSelector {...runContextProps} />
        </div>
      ) : !showCompactStrip ? (
        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          <div className="flex min-w-0 max-w-full items-center gap-1">
            {showGitControls ? addWorkspaceRootButton : null}
            {showGitControls && workspaceRoots.length > 1 ? (
              workspaceRoots[0] ? (
                <WorkspaceBadge
                  workspace={workspaceRoots[0]}
                  index={0}
                  onColorChange={(color) => setWorkspaceRootColor(workspaceRoots[0]!.path, color)}
                />
              ) : null
            ) : null}
            {showEnvironmentIndicator && availableEnvironments && (
              <>
                <BranchToolbarEnvironmentSelector
                  envLocked={machineLocked}
                  environmentId={environmentId}
                  availableEnvironments={availableEnvironments}
                  autoEnvironmentLabel={autoEnvironmentLabel}
                  onAutoEnvironment={onAutoEnvironment}
                  {...(showEnvironmentPicker ? { onEnvironmentChange } : {})}
                  {...(addTargets.length > 0 ? { onAddToMachine: () => onAddToMachine(null) } : {})}
                />
                {showGitControls ? (
                  <Separator orientation="vertical" className="mx-0.5 h-3.5!" />
                ) : null}
              </>
            )}
            {showGitControls ? (
              <BranchToolbarEnvModeSelector
                envLocked={envModeLocked}
                forceNewWorktree={forceNewWorktree}
                effectiveEnvMode={effectiveEnvMode}
                activeWorktreePath={activeWorktreePath}
                onEnvModeChange={onEnvModeChange}
                previousWorktreeLabel={previousWorktreeLabel}
                previousWorktreeBranch={previousWorktreeSeed?.branch ?? null}
                onUsePreviousWorktree={onUsePreviousWorktree}
              />
            ) : null}
          </div>
          {showGitControls
            ? workspaceRoots.slice(1).map((root, rootIndex) => (
                <div key={root.path} className="flex min-w-0 max-w-full items-center gap-1">
                  <span aria-hidden="true" className="size-6 shrink-0" />
                  <WorkspaceBadge
                    workspace={root}
                    index={rootIndex + 1}
                    onColorChange={(color) => setWorkspaceRootColor(root.path, color)}
                  />
                  <BranchToolbarEnvModeSelector
                    envLocked={false}
                    effectiveEnvMode={root.defaultThreadEnvMode ?? "local"}
                    activeWorktreePath={null}
                    onEnvModeChange={(mode) => setWorkspaceRootMode(root.path, mode)}
                  />
                </div>
              ))
            : null}
        </div>
      ) : null}

      {offersRepositoryChoice ? (
        <WorktreeRepositoriesControl
          project={activeProject}
          draftTarget={draftId ?? threadRef}
          offersBaseBranch={!showBranchControls}
        />
      ) : null}
      {showGitControls && !showBranchControls && startsNewWorktree ? (
        <span className="min-w-0 flex-initial truncate px-1.75" data-composer-context-control>
          {plainProjectBaseBranch === ""
            ? m(msg("Each repository starts from its own default branch"))
            : m(
                msg`Repositories start from ${{ branch: plainProjectBaseBranch }} where they have it`,
              )}
        </span>
      ) : null}
      {!showCompactStrip && showBranchControls ? (
        <div className="flex min-w-0 flex-1 flex-col items-end gap-0.5 md:ml-auto md:flex-none">
          <div className="flex min-w-0 max-w-full items-center gap-1">
            {workspaceRoots[0] ? (
              <AgentGuidanceButton
                workspace={workspaceRoots[0]}
                onClick={() => openAgentGuidance(workspaceRoots[0]!)}
              />
            ) : null}
            <BranchToolbarBranchSelector
              ref={branchSelectorRef}
              className="min-w-0 flex-1 justify-end"
              forceNewWorktree={forceNewWorktree}
              environmentId={environmentId}
              threadId={threadId}
              {...(draftId ? { draftId } : {})}
              envLocked={envLocked}
              allowWorkspaceModeChange={allowWorkspaceModeChange}
              effectiveEnvModeOverride={envMode}
              {...(activeThreadBranchOverride !== undefined ? { activeThreadBranchOverride } : {})}
              {...(onActiveThreadBranchOverrideChange
                ? { onActiveThreadBranchOverrideChange }
                : {})}
              startFromOrigin={startFromOrigin}
              onStartFromOriginChange={onStartFromOriginChange}
              {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
              {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
            />
          </div>
          {workspaceRoots.slice(1).map((root, rootIndex) => (
            <div key={root.path} className="flex min-w-0 max-w-full items-center gap-1">
              {isMobile ? (
                <span className="max-w-24 truncate text-[10px] text-muted-foreground/60">
                  {workspaceDisplayName(root, rootIndex + 1)}
                </span>
              ) : null}
              <AgentGuidanceButton workspace={root} onClick={() => openAgentGuidance(root)} />
              <BranchToolbarBranchSelector
                className="min-w-0 flex-1 justify-end"
                environmentId={environmentId}
                threadId={threadId}
                {...(draftId ? { draftId } : {})}
                envLocked={false}
                allowWorkspaceModeChange={false}
                effectiveEnvModeOverride={root.defaultThreadEnvMode ?? envMode}
                workspaceRootOverride={root.path}
                startFromOrigin={startFromOrigin}
                onStartFromOriginChange={onStartFromOriginChange}
                {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
              />
            </div>
          ))}
        </div>
      ) : null}
      {composerControlsHostRef ? (
        <div
          ref={composerControlsHostRef}
          data-composer-context-control
          data-chat-resting-composer-controls-host="true"
          className="flex min-w-0 flex-1 items-center justify-start overflow-x-clip overflow-y-visible"
        />
      ) : null}
      {!showCompactStrip ? collapseContextStripButton : null}
      <Dialog
        open={guidanceWorkspace !== null}
        onOpenChange={(open) => {
          if (!open) setGuidanceWorkspacePath(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Agent guidance</DialogTitle>
            <DialogDescription>
              Private instructions sent with every agent turn for this directory. They are not shown
              in the chat transcript.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-2">
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {guidanceWorkspace?.path}
              </p>
              <Textarea
                value={guidanceDraft}
                maxLength={8000}
                placeholder="Example: Commit directly to main after each completed change. Do not create a branch."
                onChange={(event) => setGuidanceDraft(event.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                {guidanceDraft.length.toLocaleString()} / 8,000 characters
              </p>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setGuidanceWorkspacePath(null)}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void saveAgentGuidance()}>
              Save guidance
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
});
