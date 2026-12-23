import { scopedThreadKey } from "@d4research/client-runtime/environment";
import type {
  EditorId,
  ProjectId,
  ProjectWorkspace,
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
  ThreadWorkspaceSelection,
} from "@d4research/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T } from "gt-react";
import { PanelRightIcon } from "lucide-react";
import { Suspense, useState } from "react";

import type { DraftId } from "../../composerDraftStore";
import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { getClientSettings } from "../../hooks/useSettings";
import { lazyPanel } from "../../lib/lazyPanel";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { fileSurfaceId, rightPanelHostRef, useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  closeThreadOverlay,
  makeThreadOverlayAtom,
  useThreadOverlay,
} from "../chat/ChatOverlayHosts";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { FileLinkOpenerContext } from "./fileLinkOpener";
import {
  isMarkdownPreviewFile,
  RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY,
  RENDER_MARKDOWN_STORAGE_KEY,
} from "./filePreviewMode";

const FilePreviewPanel = lazyPanel(() => import("./FilePreviewPanel"));

const filePreviewDialogAtom = makeThreadOverlayAtom<{
  readonly relativePath: string;
  readonly line: number | undefined;
  /** Set when the file is in another of the thread's workspaces than its own checkout. */
  readonly workspaceRoot: string | undefined;
  readonly revealRequestId: number;
}>("file-preview-dialog");
let lastRevealRequestId = 0;

interface Opener {
  readonly element: Element | null;
  readonly focusVisible: boolean;
}

function readOpener(doc: Document): Opener {
  const element = doc.activeElement;
  return { element, focusVisible: element?.matches(":focus-visible") ?? false };
}

/**
 * Refocuses the link that opened the dialog the way it was focused. After a mouse click, visible
 * focus would open the link's path tooltip over the links above it.
 */
function refocusOpener({ element, focusVisible }: Opener): false {
  // Opening the file in the panel can have moved focus there already.
  if (
    element instanceof HTMLElement &&
    element.isConnected &&
    element.ownerDocument.activeElement?.matches(
      "body, [data-slot=dialog-popup], [data-slot=dialog-popup] *",
    ) !== false
  ) {
    element.focus({ preventScroll: true, focusVisible });
  }
  return false;
}

/** Opens a file link where the user chose: in a dialog over the chat, or in the side panel. */
export function openFileLinkFromChat(
  threadRef: ScopedThreadRef,
  relativePath: string,
  line: number | undefined,
  workspaceRoot?: string,
): void {
  const panels = useRightPanelStore.getState();
  if (
    getClientSettings().fileLinkOpenTarget === "panel" ||
    relativePath === "." ||
    /[\\/]$/.test(relativePath)
  ) {
    panels.openFile(threadRef, relativePath, line, undefined, workspaceRoot);
    return;
  }
  // A side chat's links open over the thread whose panel holds it.
  const hostRef = rightPanelHostRef(threadRef);
  // An earlier link may still be looking up its file; the newer click wins.
  panels.markUserAction(hostRef);
  appAtomRegistry.set(filePreviewDialogAtom, {
    threadKey: scopedThreadKey(hostRef),
    value: { relativePath, line, workspaceRoot, revealRequestId: ++lastRevealRequestId },
  });
}

// Anything the dialog's content opens in the side panel (a folder, a diff, a browser tab) would
// land behind the dialog, so the dialog gives way to it.
useRightPanelStore.subscribe((state, previous) => {
  const threadKey = appAtomRegistry.get(filePreviewDialogAtom)?.threadKey;
  if (threadKey === undefined) return;
  const changed = (
    field: "byThreadKey" | "userActionRevisionByThreadKey" | "closeRevisionByThreadKey",
  ) => state[field][threadKey] !== previous[field][threadKey];
  if (
    state.byThreadKey[threadKey]?.isOpen &&
    changed("byThreadKey") &&
    changed("userActionRevisionByThreadKey") &&
    !changed("closeRevisionByThreadKey")
  ) {
    closeThreadOverlay(filePreviewDialogAtom);
  }
});

/** The side panel behind the open dialog leaves shortcuts and jumps between files to it. */
export function useFilePreviewDialogOpen(threadRef: ScopedThreadRef): boolean {
  return useThreadOverlay(filePreviewDialogAtom, scopedThreadKey(threadRef)) !== null;
}

export function FilePreviewDialogHost(props: {
  readonly threadRef: ScopedThreadRef;
  /** Shown without the thread's side panel, as in a workflow run, so the panel needs its page. */
  readonly panelOnThreadPage: boolean;
  readonly workspaceRoot: string | undefined;
  readonly projectRoot: string | undefined;
  readonly workspaceRoots: ReadonlyArray<ProjectWorkspace> | undefined;
  readonly workspaceSelections: ReadonlyArray<ThreadWorkspaceSelection> | undefined;
  readonly projectName: string | null;
  readonly projectId: ProjectId | undefined;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly pendingSurfaceIds: ReadonlySet<string>;
  readonly onPendingChange: (
    relativePath: string,
    pending: boolean,
    workspaceRoot?: string,
  ) => void;
  readonly workspaceMutationId: string | null;
}) {
  const { threadRef, workspaceRoot, projectName } = props;
  const file = useThreadOverlay(filePreviewDialogAtom, scopedThreadKey(threadRef));
  const open = file !== null && workspaceRoot !== undefined && projectName !== null;
  const doc = useOwnerWindow().document;
  const [opener, setOpener] = useState(() => readOpener(doc));
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpener(readOpener(doc));
  }
  const navigate = useNavigate();
  const otherRoot = (root: string | undefined) => (root === workspaceRoot ? undefined : root);
  const openPanelFile = (relativePath: string, line?: number, root?: string) => {
    useRightPanelStore
      .getState()
      .openFile(threadRef, relativePath, line, undefined, otherRoot(root));
    if (props.panelOnThreadPage) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    }
  };
  const openInPanel = (relativePath: string, line: number | undefined, root?: string) => {
    // The panel remembers its own Markdown view; keep the one being read.
    if (line === undefined && isMarkdownPreviewFile(relativePath)) {
      writeLocalStorageValue(
        RENDER_MARKDOWN_STORAGE_KEY,
        readLocalStorageValue(RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY, true, Schema.Boolean),
        false,
        Schema.Boolean,
      );
    }
    openPanelFile(relativePath, line, root);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) return;
        // A link clicked in the dialog may still be looking up its file; it must not reopen this.
        useRightPanelStore.getState().markUserAction(threadRef);
        closeThreadOverlay(filePreviewDialogAtom);
      }}
    >
      <DialogPopup
        className="h-[min(85dvh,56rem)] max-w-5xl overflow-hidden"
        closeButtonSize="icon-xs"
        finalFocus={() => refocusOpener(opener)}
      >
        {open ? (
          <>
            <DialogTitle className="sr-only" dir="ltr">
              {file.relativePath}
            </DialogTitle>
            <div className="flex shrink-0 justify-end py-2 pe-10">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => openInPanel(file.relativePath, file.line, file.workspaceRoot)}
              >
                <PanelRightIcon />
                <T>Open in panel</T>
              </Button>
            </div>
            <FileLinkOpenerContext value={openFileLinkFromChat}>
              <Suspense fallback={null}>
                <FilePreviewPanel
                  dialog
                  environmentId={threadRef.environmentId}
                  primaryCwd={workspaceRoot}
                  projectRoot={props.projectRoot ?? workspaceRoot}
                  workspaceRoots={props.workspaceRoots}
                  workspaceSelections={props.workspaceSelections}
                  cwd={file.workspaceRoot ?? workspaceRoot}
                  projectName={projectName}
                  projectId={props.projectId}
                  threadRef={threadRef}
                  composerDraftTarget={props.composerDraftTarget}
                  keybindings={props.keybindings}
                  availableEditors={props.availableEditors}
                  openInShortcutEnabled
                  relativePath={file.relativePath}
                  revealLine={file.line ?? null}
                  revealRequestId={file.revealRequestId}
                  onOpenFile={(path, root) =>
                    openFileLinkFromChat(threadRef, path, undefined, otherRoot(root))
                  }
                  onNavigateFolder={(path, _trail, _keepSource, root) =>
                    openPanelFile(path || ".", undefined, root)
                  }
                  folderTrail={undefined}
                  onPendingChange={props.onPendingChange}
                  selectedFilePending={props.pendingSurfaceIds.has(
                    fileSurfaceId(file.relativePath, file.workspaceRoot),
                  )}
                  workspaceMutationId={props.workspaceMutationId}
                />
              </Suspense>
            </FileLinkOpenerContext>
          </>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
