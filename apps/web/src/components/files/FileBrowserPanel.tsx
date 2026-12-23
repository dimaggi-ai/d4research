import { thrownErrorMessage } from "@d4research/client-runtime/errors";
import { projectEntryPath, projectPanelPath } from "@d4research/client-runtime/project-entry-path";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import type { ProjectEntry } from "@d4research/contracts/project";
import { serializeComposerFileLink } from "@d4research/shared/composerTrigger";
import { resolveEventKeys } from "@d4research/shared/keybindingMatching";
import { T, useGT, useMessages, part, plural } from "gt-react";
import { ChevronsDownUpIcon, ChevronsUpDownIcon, Trash2Icon, XIcon } from "lucide-react";
import {
  type Ref,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useCallback,
  useDeferredValue,
  useMemo,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { toastManager } from "~/components/ui/toast";
import { useComposerHandleContext } from "~/composerHandleContext";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { useFileContextMenu, type FileContextMenuAction } from "~/fileContextMenu";
import { readLocalApi } from "~/localApi";
import { joinHostPath } from "./filePath";
import { isMarkdownPreviewFile } from "./filePreviewMode";
import { useFileCopy } from "./useFileCopy";
import { useFileDownload } from "./useFileDownload";
import { useProjectPathSearch } from "~/state/queries";
import type { FileTabMode } from "~/rightPanelStore";
import { isMacPlatform, cn } from "~/lib/utils";
import type { GitFileChange } from "@d4research/contracts/git";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { NativeProjectFileTree } from "./NativeProjectFileTree";
import { useProjectEntriesQuery } from "./projectFilesQueryState";
import { mergeDirectoryListings } from "./directoryListings";
import { useGitDetailedStatus } from "./gitChangesState";

function ExpandedDirectory(props: {
  environmentId: EnvironmentId;
  cwd: string;
  path: string;
  refreshId: number;
  active: boolean;
  workspaceMutationId: string | null;
  onEntries: (path: string, entries: readonly ProjectEntry[]) => void;
}) {
  const query = useProjectEntriesQuery(props.environmentId, props.cwd, props.path, props.active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the tree cache fed by this directory query subscription; changing callback ownership would require restructuring the hook-owning loader.
  useEffect(() => {
    if (query.data) props.onEntries(props.path, query.data.entries);
    else if (query.error) props.onEntries(props.path, []);
  }, [props.onEntries, props.path, query.data, query.error]);
  useWorkspaceMutationRefresh({
    enabled: props.active,
    mutationId: `${props.refreshId}:${props.workspaceMutationId ?? ""}`,
    resourceKey: props.path,
    refresh: query.refresh,
  });
  return null;
}

/** Status reads run only for the visible tree and follow its filesystem invalidations. */
function FileTreeStatus(props: {
  environmentId: EnvironmentId;
  cwd: string;
  revision: unknown;
  mutationId: string | null;
  refreshId: number;
  onStatus: (files: readonly GitFileChange[]) => void;
}) {
  const status = useGitDetailedStatus(props.environmentId, props.cwd);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Invalidate the subscribed Git status when filesystem revisions change outside this component.
  useEffect(() => {
    status.refresh();
  }, [props.revision, status.refresh]);
  useWorkspaceMutationRefresh({
    mutationId: `${props.refreshId}:${props.mutationId ?? ""}`,
    resourceKey: `tree-status:${props.environmentId}:${props.cwd}`,
    refresh: status.refresh,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the parent tree status cache fed by this separately mounted Git subscription; preserve its current ownership.
  useEffect(() => {
    props.onStatus(status.data?.files ?? []);
  }, [props.onStatus, status.data]);
  return null;
}

import { useOwnerWindow } from "~/lib/ownerWindow";
import { type PreviewAction, subscribePreviewAction } from "../preview/previewActionBus";

interface FileBrowserPanelProps {
  active?: boolean;
  environmentId: EnvironmentId;
  cwd: string;
  projectName: string;
  selectedPath: string | null;
  selectedPathRevealId: number;
  onOpenFile: (relativePath: string, tabMode?: FileTabMode) => void;
  onOpenFilePreview?: (relativePath: string) => void;
  /**
   * Set when `cwd` is a host folder outside the workspace rather than the
   * workspace root. Entries then open and mention as host paths. A host folder can
   * be a home directory, so nothing walks it whole: there is no expand-all, and
   * search filters the folders already loaded instead of indexing on the server.
   */
  hostFolder?: boolean;
  onRefreshSelectedFile?: () => void;
  workspaceMutationId?: string | null;
  answersPanelFind?: boolean;
}

function RefreshFilesButton(props: { isPending: boolean; onRefresh: () => void }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Refresh workspace files`}
            onClick={props.onRefresh}
          />
        }
      >
        <RefreshIcon refreshing={props.isPending} />
      </TooltipTrigger>
      <TooltipPopup>{props.isPending ? gt`Refreshing…` : gt`Refresh files`}</TooltipPopup>
    </Tooltip>
  );
}

function CollapseDirectoriesButton(props: { onCollapse: () => void }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Collapse all directories except the open file`}
            onClick={props.onCollapse}
          />
        }
      >
        <ChevronsDownUpIcon />
      </TooltipTrigger>
      <TooltipPopup>{gt`Collapse all, keeping the open file`}</TooltipPopup>
    </Tooltip>
  );
}

function FileSearchField({
  ref,
  ...props
}: {
  ariaLabel: string;
  name: string;
  onValueChange: (value: string) => void;
  ref: Ref<HTMLInputElement>;
  value: string;
}) {
  const gt = useGT();
  return (
    <InputGroup variant="ghost" className="h-7 min-w-0 flex-1">
      {/* Native search inputs clear on Escape even during IME composition. */}
      <InputGroupInput
        dir="ltr"
        ref={ref}
        type="text"
        role="searchbox"
        name={props.name}
        size="sm"
        value={props.value}
        aria-label={props.ariaLabel}
        placeholder={gt`Search files`}
        data-workspace-focus-default
        spellCheck={false}
        onChange={(event) => props.onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229)
            return;
          if (props.value || event.repeat) {
            event.preventDefault();
            event.stopPropagation();
            if (props.value) props.onValueChange("");
            return;
          }
          event.currentTarget.blur();
        }}
      />
    </InputGroup>
  );
}

/**
 * Ceiling on what one delete keeps in memory to be undoable. Past it the delete still happens; it
 * just stops promising it can be taken back.
 */
const UNDO_SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;

const UNDO_SHORTCUT_LABEL = isMacPlatform(navigator.platform) ? "\u2318Z" : "Ctrl+Z";

function uniqueProjectEntries(entries: ReadonlyArray<ProjectEntry>): ProjectEntry[] {
  return Array.from(
    new Map(
      entries.map((entry) => [`${entry.kind}:${entry.path.replace(/\/+$/, "")}`, entry]),
    ).values(),
  );
}

export default function FileBrowserPanel({
  active = true,
  environmentId,
  cwd,
  projectName,
  selectedPath: requestedPath,
  selectedPathRevealId,
  onOpenFile,
  onOpenFilePreview,
  onRefreshSelectedFile,
  workspaceMutationId = null,
  hostFolder = false,
  answersPanelFind = false,
}: FileBrowserPanelProps) {
  const selectedPath =
    requestedPath && !hostFolder ? projectEntryPath(requestedPath) : requestedPath;
  const hostEntryPath = (path: string) => joinHostPath(cwd, path);
  const panelPath = hostFolder ? hostEntryPath : projectPanelPath;
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const composerRef = useComposerHandleContext();
  const fileContextMenu = useFileContextMenu(environmentId);
  const downloadFile = useFileDownload(environmentId);
  const copyFile = useFileCopy(environmentId);
  const entriesQuery = useProjectEntriesQuery(environmentId, cwd, "", active);
  const [expandedDirectories, setExpandedDirectories] = useState<readonly string[]>([]);
  const [directoryListings, setDirectoryListings] = useState<
    ReadonlyMap<string, readonly ProjectEntry[]>
  >(() => new Map());
  const [refreshId, setRefreshId] = useState(0);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const search = useProjectPathSearch(
    { environmentId, cwd: hostFolder ? null : cwd, query: deferredQuery, kind: "file" },
    200,
    undefined,
    messages,
  );
  const refreshEntries = useStableCallback(() => {
    entriesQuery.refresh();
    if (query.trim()) search.refresh();
  });
  const onExpandedDirectoriesChange = useCallback((paths: readonly string[]) => {
    setExpandedDirectories((current) =>
      current.length === paths.length && current.every((path, i) => path === paths[i])
        ? current
        : paths,
    );
    setDirectoryListings((current) => {
      if ([...current.keys()].every((path) => paths.includes(path))) return current;
      return new Map([...current].filter(([path]) => paths.includes(path)));
    });
  }, []);
  const onDirectoryEntries = useCallback((path: string, entries: readonly ProjectEntry[]) => {
    setDirectoryListings((current) =>
      current.get(path) === entries ? current : new Map(current).set(path, entries),
    );
  }, []);
  const deleteEntry = useAtomCommand(projectEnvironment.deleteEntry, { reportFailure: false });
  const readFileOnce = useAtomCommand(projectEnvironment.readFileOnce, { reportFailure: false });
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const entries = useMemo(
    () =>
      uniqueProjectEntries(
        deferredQuery.trim() && !hostFolder
          ? search.entries
          : mergeDirectoryListings(
              entriesQuery.data?.entries ?? [],
              directoryListings,
              expandedDirectories,
            ),
      ),
    [
      hostFolder,
      deferredQuery,
      search.entries,
      entriesQuery.data?.entries,
      directoryListings,
      expandedDirectories,
    ],
  );
  const loadingDirectories = useMemo(
    () => new Set(expandedDirectories.filter((path) => !directoryListings.has(path))),
    [expandedDirectories, directoryListings],
  );
  const treeRevision = useMemo(
    () => ({ root: entriesQuery.data, directories: directoryListings }),
    [entriesQuery.data, directoryListings],
  );
  const filePaths = useMemo(
    () => new Set(entries.filter((entry) => entry.kind === "file").map((entry) => entry.path)),
    [entries],
  );
  const [selectedPaths, setSelectedPaths] = useState<ReadonlyArray<string>>([]);
  const [collapseRequestId, setCollapseRequestId] = useState(0);
  const [expandAllRequestId, setExpandAllRequestId] = useState(0);
  const [fileChanges, setFileChanges] = useState<readonly GitFileChange[]>([]);
  const fileColors = useMemo(
    () =>
      new Map(
        fileChanges.map((file) => [
          file.path,
          file.untracked || file.unstaged
            ? "#f5a3a3"
            : file.indexStatus === "added" || file.indexStatus === "copied"
              ? "#3fb950"
              : file.indexStatus === "deleted"
                ? "#f85149"
                : file.indexStatus === "renamed"
                  ? "#d29922"
                  : "#4c9ffe",
        ]),
      ),
    [fileChanges],
  );
  const pendingDirectories = expandedDirectories.filter((path) => !directoryListings.has(path));
  const [isDeleting, setIsDeleting] = useState(false);
  /**
   * Contents of the last delete, so it can be put back. Only whole text files are held: a folder
   * and a file too large to have been read in one piece cannot be reconstructed from this, and the
   * confirmation says so rather than promising an undo that would restore part of the work.
   */
  const [undoableDelete, setUndoableDelete] = useState<ReadonlyArray<{
    readonly relativePath: string;
    readonly contents: string;
  }> | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusSearch = () => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  };
  const view = useOwnerWindow();
  const onPanelAction = useEffectEvent((action: PreviewAction) => {
    if (action === "find" && active && searchInputRef.current?.getClientRects().length)
      focusSearch();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the visible file panel to its find command
  useEffect(() => {
    if (!answersPanelFind) return;
    return subscribePreviewAction(onPanelAction, view);
  }, [answersPanelFind, view]);
  const selectedFiles = useMemo(
    () => selectedPaths.filter((path) => filePaths.has(path)),
    [filePaths, selectedPaths],
  );

  const clearSelection = useCallback(() => setSelectedPaths([]), []);
  // An undo entry belongs to the directory it was taken from; carrying it across would write those
  // files into a different workspace root.
  const undoRoot = `${environmentId}:${cwd}`;
  const [undoRootIdentity, setUndoRootIdentity] = useState(undoRoot);
  if (undoRootIdentity !== undoRoot) {
    setUndoRootIdentity(undoRoot);
    setUndoableDelete(null);
  }

  /**
   * Reads every path back so a delete can be undone, or gives up on the whole set. Partial recovery
   * is worse than none: it looks like the undo worked while quietly leaving files behind.
   */
  const snapshotPaths = useCallback(
    async (paths: readonly string[]) => {
      // The server writes only inside a known workspace, so a host folder's file cannot be put back.
      if (hostFolder || paths.some((path) => !filePaths.has(path))) return null;
      let bytes = 0;
      const snapshot: { relativePath: string; contents: string }[] = [];
      for (const relativePath of paths) {
        const result = await readFileOnce({
          environmentId,
          input: { cwd, relativePath: projectPanelPath(relativePath) },
        });
        // A binary or over-long file comes back truncated or not at all; either way what we hold is
        // not the file, so there is nothing honest to put back.
        if (result._tag === "Failure" || result.value.truncated) return null;
        bytes += result.value.byteLength;
        if (bytes > UNDO_SNAPSHOT_MAX_BYTES) return null;
        snapshot.push({ relativePath, contents: result.value.contents });
      }
      return snapshot;
    },
    [cwd, environmentId, filePaths, hostFolder, readFileOnce],
  );

  const restoreSnapshot = useCallback(
    async (snapshot: ReadonlyArray<{ relativePath: string; contents: string }>) => {
      setIsRestoring(true);
      const results = await Promise.all(
        snapshot.map((file) =>
          writeFile({
            environmentId,
            input: {
              cwd,
              relativePath: projectPanelPath(file.relativePath),
              contents: file.contents,
            },
          }),
        ),
      );
      setIsRestoring(false);
      const failed = snapshot.filter((_, index) => results[index]?._tag === "Failure");
      setUndoableDelete((current) =>
        current === snapshot ? (failed.length > 0 ? failed : null) : current,
      );
      refreshEntries();
      toastManager.add(
        failed.length > 0
          ? {
              type: "error",
              title: gt`Could not restore ${{ failed: failed.length }} of ${{ total: snapshot.length }}`,
              description: gt`The rest were written back.`,
            }
          : {
              type: "success",
              title:
                snapshot.length === 1
                  ? gt`Restored ${{ path: snapshot[0]!.relativePath }}`
                  : gt`${plural({ count: snapshot.length }, { one: part`Restored ${{ count: snapshot.length }} file`, other: part`Restored ${{ count: snapshot.length }} files` })}`,
            },
      );
    },
    [cwd, environmentId, gt, refreshEntries, writeFile],
  );

  /**
   * Confirms and removes entries from disk. A directory goes with its contents, which is what the
   * server's remove already does, so the confirmation has to say so.
   */
  const deletePaths = useCallback(
    async (paths: readonly string[]) => {
      if (isDeleting || paths.length === 0) return;
      const api = readLocalApi();
      if (!api) return;
      const directories = paths.filter((path) => !filePaths.has(path));
      const listedPaths = paths.slice(0, 6).map((path) => `• ${path}`);
      const remainingCount = paths.length - listedPaths.length;
      const snapshot = await snapshotPaths(paths);
      const confirmed = await api.dialogs.confirm(
        [
          paths.length === 1
            ? gt`Delete ${{ path: paths[0]! }}?`
            : gt`${plural({ count: paths.length }, { one: part`Delete ${{ count: paths.length }} selected entry?`, other: part`Delete ${{ count: paths.length }} selected entries?` })}`,
          ...(paths.length === 1 ? [] : listedPaths),
          ...(remainingCount > 0 ? [`• ${gt`and ${{ count: remainingCount }} more`}`] : []),
          directories.length > 0
            ? gt`This removes them from disk, folders with everything inside them.`
            : gt`This removes them from disk.`,
          snapshot === null
            ? gt`This cannot be undone.`
            : gt`Undo with ${{ shortcut: UNDO_SHORTCUT_LABEL }} while the file list has focus.`,
        ].join("\n"),
        { variant: "destructive" },
      );
      if (!confirmed) return;
      setIsDeleting(true);
      const results = await Promise.all(
        paths.map((relativePath) => deleteEntry({ environmentId, input: { cwd, relativePath } })),
      );
      const failed = results.filter((result) => result._tag === "Failure");
      setIsDeleting(false);
      setSelectedPaths([]);
      setUndoableDelete(snapshot);
      refreshEntries();
      // Focus survives the rows unmounting, so the undo shortcut still has somewhere to land.
      panelRef.current?.focus({ preventScroll: true });
      if (failed.length > 0) {
        toastManager.add({
          type: "error",
          title: gt`Could not delete ${{ failed: failed.length }} of ${{ total: paths.length }}`,
          description: gt`Refresh the file list and try again.`,
        });
        return;
      }
      toastManager.add({
        type: "success",
        title:
          paths.length === 1
            ? gt`Deleted ${{ path: paths[0]! }}`
            : gt`${plural({ count: paths.length }, { one: part`Deleted ${{ count: paths.length }} entry`, other: part`Deleted ${{ count: paths.length }} entries` })}`,
        ...(snapshot === null
          ? {}
          : {
              actionProps: {
                children: gt`Undo`,
                onClick: () => void restoreSnapshot(snapshot),
              },
            }),
      });
    },
    [
      cwd,
      deleteEntry,
      environmentId,
      filePaths,
      gt,
      isDeleting,
      refreshEntries,
      restoreSnapshot,
      snapshotPaths,
    ],
  );

  const showEntryContextMenu = useStableCallback(
    async (relativePath: string, position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;
      const mention = serializeComposerFileLink(
        hostFolder ? hostEntryPath(relativePath) : relativePath,
      );
      const isFile = filePaths.has(relativePath);
      const canOpenPreview =
        onOpenFilePreview !== undefined && isFile && isMarkdownPreviewFile(relativePath);
      const fileTarget = {
        environmentId,
        filePath: relativePath,
        workspaceRoot: cwd,
        isDirectory: !isFile,
      };
      const fileMenuItems = fileContextMenu.buildItems(fileTarget);
      const clicked = await api.contextMenu.show(
        [
          ...(isFile ? [{ id: "open-in-new-tab", label: gt`Open in new tab` }] : []),
          ...(canOpenPreview ? [{ id: "open-preview", label: gt`Open preview` }] : []),
          ...fileMenuItems,
          ...(downloadFile && isFile
            ? [{ id: "download", label: gt({ context: "verb, saves a file" })`Download` }]
            : []),
          ...(copyFile && isFile ? [{ id: "copy-file", label: gt`Copy file` }] : []),
          { id: "copy-path", label: gt`Copy path` },
          { id: "copy-mention", label: gt`Copy mention` },
          { id: "add-to-chat", label: gt`Add to chat` },
          {
            id: "delete",
            label: isFile ? gt`Delete file` : gt`Delete folder`,
            destructive: true,
            icon: "trash",
          },
        ],
        position,
      );
      if (clicked === null) return;
      // Open-with submenu ids are absent from the top-level item list.
      const isFileMenuAction =
        fileMenuItems.some((entry) => entry.id === clicked) || clicked.startsWith("editor:");
      if (isFileMenuAction) {
        await fileContextMenu.activate(clicked as FileContextMenuAction, fileTarget);
        return;
      }
      if (clicked === "open-in-new-tab") {
        onOpenFile(panelPath(relativePath), "kept");
        return;
      }
      if (clicked === "open-preview") {
        onOpenFilePreview?.(panelPath(relativePath));
        return;
      }
      if (clicked === "download") {
        downloadFile?.(cwd, projectPanelPath(relativePath));
        return;
      }
      if (clicked === "copy-file") {
        copyFile?.(cwd, projectPanelPath(relativePath));
        return;
      }
      if (clicked === "copy-path" || clicked === "copy-mention") {
        const copyingPath = clicked === "copy-path";
        try {
          await writeTextToClipboard(copyingPath ? joinHostPath(cwd, relativePath) : mention);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: copyingPath ? gt`Failed to copy path` : gt`Failed to copy mention`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          });
        }
        return;
      }
      if (clicked === "delete") {
        await deletePaths([relativePath]);
        return;
      }
      if (clicked !== "add-to-chat") return;
      const composer = composerRef?.current;
      const inserted = composer?.insertTextAtEnd(`${mention} `, { ensureLeadingBoundary: true });
      if (inserted) return;
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: composer
          ? gt`The chat isn't ready to accept input right now.`
          : gt`Open a chat for this project and try again.`,
      });
    },
  );
  const handleRefresh = useCallback(() => {
    setRefreshId((value) => value + 1);
    refreshEntries();
    onRefreshSelectedFile?.();
  }, [onRefreshSelectedFile, refreshEntries]);
  useWorkspaceMutationRefresh({
    enabled: active,
    mutationId: workspaceMutationId,
    refresh: refreshEntries,
    resourceKey: `files:${environmentId}:${cwd}`,
  });

  const deleteSelectedFiles = useCallback(
    () => deletePaths(selectedFiles),
    [deletePaths, selectedFiles],
  );

  const deleteSelectedLabel = gt`${plural(
    { count: selectedFiles.length },
    {
      one: part`Delete ${{ count: selectedFiles.length }} selected file`,
      other: part`Delete ${{ count: selectedFiles.length }} selected files`,
    },
  )}`;

  // Scoped to this panel rather than the window: Backspace is a text key everywhere else, and the
  // editor owns undo while it has focus.
  const onPanelKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented) return;
      const mod = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
      if (mod && !event.altKey && !event.shiftKey && resolveEventKeys(event).has("f")) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, [contenteditable]")) {
        return;
      }
      if (
        (event.key === "Backspace" || event.key === "Delete") &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        selectedFiles.length > 0
      ) {
        event.preventDefault();
        event.stopPropagation();
        void deleteSelectedFiles();
        return;
      }
      if (
        event.key.toLowerCase() === "z" &&
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        undoableDelete !== null &&
        !isRestoring
      ) {
        event.preventDefault();
        event.stopPropagation();
        void restoreSnapshot(undoableDelete);
      }
    },
    [deleteSelectedFiles, isRestoring, restoreSnapshot, selectedFiles.length, undoableDelete],
  );

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background outline-none"
      data-file-browser-panel={`${environmentId}:${cwd}`}
      data-panel-find-responder={answersPanelFind ? "" : undefined}
    >
      {active ? (
        <FileTreeStatus
          environmentId={environmentId}
          cwd={cwd}
          revision={treeRevision}
          mutationId={workspaceMutationId}
          refreshId={refreshId}
          onStatus={setFileChanges}
        />
      ) : null}
      {!deferredQuery.trim() &&
        expandedDirectories
          .filter((path) => directoryListings.has(path) || pendingDirectories.indexOf(path) < 4)
          .map((path) => (
            <ExpandedDirectory
              key={`${environmentId}:${cwd}:${path}`}
              environmentId={environmentId}
              active={active}
              cwd={cwd}
              path={path}
              onEntries={onDirectoryEntries}
              refreshId={refreshId}
              workspaceMutationId={workspaceMutationId}
            />
          ))}
      <div className="surface-subheader shrink-0 gap-1 px-2" data-surface-subheader>
        <RefreshFilesButton isPending={entriesQuery.isPending} onRefresh={handleRefresh} />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Expand all folders`}
                disabled={hostFolder}
                onClick={() => setExpandAllRequestId((id) => id + 1)}
              />
            }
          >
            <ChevronsUpDownIcon />
          </TooltipTrigger>
          <TooltipPopup>{gt`Expand all folders`}</TooltipPopup>
        </Tooltip>
        <CollapseDirectoriesButton onCollapse={() => setCollapseRequestId((value) => value + 1)} />
        <FileSearchField
          ref={searchInputRef}
          name="project-files-search"
          ariaLabel={gt`Search ${{ projectName }} files`}
          value={query}
          onValueChange={setQuery}
        />
        {selectedFiles.length > 0 ? (
          <>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {gt`${{ count: selectedFiles.length }} selected`}{" "}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Clear file selection`}
                    onClick={clearSelection}
                  />
                }
              >
                <XIcon />
              </TooltipTrigger>
              <TooltipPopup>{gt`Clear selection`}</TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-destructive hover:text-destructive"
                    aria-label={deleteSelectedLabel}
                    disabled={isDeleting}
                    onClick={() => void deleteSelectedFiles()}
                  />
                }
              >
                <Trash2Icon className={cn(isDeleting && "animate-pulse")} />
              </TooltipTrigger>
              <TooltipPopup>{deleteSelectedLabel}</TooltipPopup>
            </Tooltip>
          </>
        ) : null}
      </div>
      {entriesQuery.error && entriesQuery.data === null ? (
        <div className="p-4 text-xs leading-relaxed text-destructive">{entriesQuery.error}</div>
      ) : entriesQuery.data === null ? (
        <div className="p-4 text-xs text-muted-foreground">
          <T>Loading files…</T>
        </div>
      ) : deferredQuery.trim() &&
        !hostFolder &&
        search.isPending &&
        (search.entries.length === 0 || search.searchedQuery !== deferredQuery.trim()) ? (
        <div className="p-4 text-xs text-muted-foreground">
          <T>Searching files…</T>
        </div>
      ) : deferredQuery.trim() && !hostFolder && search.error ? (
        <div className="p-4 text-xs text-destructive">{search.error}</div>
      ) : entries.length === 0 ? (
        <div className="p-4 text-xs text-muted-foreground">
          <T>No files found in this directory.</T>
        </div>
      ) : (
        <NativeProjectFileTree
          active={active}
          workspaceKey={`${encodeURIComponent(environmentId)}|${encodeURIComponent(cwd)}`}
          entries={entries}
          loadingDirectories={loadingDirectories}
          fileColors={fileColors}
          expandAllRequestId={hostFolder ? 0 : expandAllRequestId}
          query={deferredQuery}
          selectedPath={selectedPath}
          selectedPathRevealId={selectedPathRevealId}
          selectedPaths={selectedPaths}
          resolvedTheme={resolvedTheme}
          onOpenFile={(path, tabMode) => onOpenFile(panelPath(path), tabMode)}
          {...(hostFolder ? { mentionPath: hostEntryPath } : {})}
          onSelectionChange={setSelectedPaths}
          onDeleteSelected={deleteSelectedFiles}
          onDeleteEntry={(path) => deletePaths([path])}
          onContextMenu={(path, position) => void showEntryContextMenu(path, position)}
          collapseRequestId={collapseRequestId}
          onExpandedDirectoriesChange={onExpandedDirectoriesChange}
        />
      )}
    </div>
  );
}
