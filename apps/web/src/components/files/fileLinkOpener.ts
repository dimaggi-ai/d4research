import type { ScopedThreadRef } from "@d4research/contracts/environment";
import { createContext } from "react";

import { useRightPanelStore } from "../../rightPanelStore";

type FileLinkOpener = (
  threadRef: ScopedThreadRef,
  relativePath: string,
  line: number | undefined,
  workspaceRoot?: string,
) => void;

/** The side panel, unless the surface hosts the file dialog: a link elsewhere would open nothing. */
export const FileLinkOpenerContext = createContext<FileLinkOpener>(
  (threadRef, relativePath, line, workspaceRoot) =>
    useRightPanelStore.getState().openFile(threadRef, relativePath, line, undefined, workspaceRoot),
);
