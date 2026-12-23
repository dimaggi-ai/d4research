import { thrownErrorMessage } from "@d4research/client-runtime/errors";
import { type FileTabMode, useRightPanelStore } from "~/rightPanelStore";
import {
  DownloadIcon,
  CopyIcon,
  CheckIcon,
  Code2Icon,
  EyeIcon,
  QuoteIcon,
  Table2Icon,
  FolderTree,
  Globe2,
  WrapTextIcon,
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  GripHorizontal,
  LoaderCircle,
  X,
} from "lucide-react";
import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { shortcutLabelForCommand } from "~/keybindings";
import type { MessageResolver } from "~/i18n/messages";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import type { AssetResource } from "@d4research/contracts/assets";
import { AuthPreviewOperateScope, AuthFilesystemWriteScope } from "@d4research/contracts/auth";
import type { EnvironmentId, ProjectId } from "@d4research/contracts/baseSchemas";
import type { EditorId } from "@d4research/contracts/editor";
import type { ScopedThreadRef } from "@d4research/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@d4research/contracts/keybindings";
import { filePreviewDelimiter } from "@d4research/shared/delimitedPreview";
import {
  isWorkspaceAudioPreviewPath,
  isWorkspaceImagePreviewPath,
  isWorkspaceFontPreviewPath,
  isWorkspaceVideoPreviewPath,
  officePreviewKind,
  binaryPreviewKind,
} from "@d4research/shared/filePreview";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import {
  uniformLineEndings,
  VirtualizedFile,
  type File as FileInstance,
  type FileContents,
  type PostRenderPhase,
  type SelectedLineRange,
  type TokenEventBase,
} from "@pierre/diffs";
import {
  Editor,
  type EditorChangeEvent,
  type EditorFactory,
  type EditorOptions,
  EditStateManager,
} from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { useEditableAfterHighlight } from "./useEditableAfterHighlight";
import { useFilesystemReadAccess } from "~/state/filesystem";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@d4research/client-runtime/state/runtime";
import { mediaFileReference } from "@d4research/client-runtime/media-reference";
import * as Schema from "effect/Schema";
import {
  lazy,
  Suspense,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useCallback,
  useMemo,
} from "react";
import { isBrowserPreviewFile, openFileInPreview } from "~/browser/openFileInPreview";
import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useOpenAssetUrlState } from "~/assets/openAssetUrl";
import { clientHostEnvironmentAtom } from "~/state/clientHostEnvironment";
import { OpenInPicker } from "~/components/chat/OpenInPicker";
import { fileManagerActionForPath } from "~/components/chat/OpenInPicker.logic";
import { MediaVideoPlayer } from "~/components/media/MediaVideoPlayer";
import { MediaActions, type MediaActionSource } from "~/components/media/MediaActions";
import { useRemoteOpenState } from "~/remoteOpen";
import { useClientSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useDiffThemeName } from "~/lib/diffRendering";
import { observeResize } from "~/lib/observeResize";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { cn } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import type { ChatFileAttachment } from "~/types";
import { isHostPath } from "@d4research/shared/path";
import { resolvePathLinkTarget } from "@d4research/shared/fileLinks";
import { ScrollArea } from "~/components/ui/scroll-area";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  buildFileReviewComment,
  fileReviewCommentMatches,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { assetEnvironment } from "~/state/assets";
import { useFileDownload } from "./useFileDownload";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { previewEnvironment } from "~/state/preview";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import type { AttachPreviewFile } from "../media/mediaContent";
import { AttachmentFilePreview } from "./AttachmentFilePreview";
import { AudioPreview, browserCanPlayAudio } from "./AudioPreview";
import { BrowserDocumentFrame, isPdfPreviewFile } from "./BrowserDocumentFrame";
import { DelimitedTablePreview } from "./DelimitedTablePreview";
import { PreviewImage } from "./PreviewImage";
import FileBrowserPanel from "./FileBrowserPanel";
import { FileBreadcrumbs } from "./FileBreadcrumbs";
import { breadcrumbPathOf, retainedBreadcrumbTrail, trailChildOf } from "./filePath";
import { ChunkedMarkdown } from "./ChunkedMarkdown";
import { createPositionMemory, PreviewPositionKey, previewPositionKey } from "./previewPosition";
import { splitMarkdown } from "@d4research/shared/markdownChunks";
import {
  type FileCommentAnnotationEntry,
  type FileCommentAnnotationGroup,
  type FileCommentLineAnnotation,
  formatFileCommentRange,
  nextFileCommentId,
  normalizeFileCommentRange,
  remapFileCommentAnnotations,
  promptFileCommentEntries,
  restoreFileCommentAnnotations,
} from "./fileCommentAnnotations";
import { clearFileEditorNativeSelection, installFileEditorDismissal } from "./fileEditorDismissal";
import {
  FILE_LINK_REVEAL_ATTRIBUTE,
  FILE_LINK_REVEAL_UNSAFE_CSS,
  FILE_SURFACE_SUBHEADER_CLASS,
  FileSurfaceAction,
  FileSurfaceFailure,
  FileSurfaceLoading,
} from "./fileSurfaceChrome";
import SourceFilePreview from "./ReadOnlySourcePreview";
import type { ReadOnlySourceQuoteSelection } from "./ReadOnlySourcePreview";
import {
  type FileLineSelectionRange,
  FileSelectionToolbar,
  hasNonCollapsedEditorSelection,
  type ResolvedFileSelection,
  resolveEditorSelectedLineRange,
  resolveMountedLineSelectionPlacement,
  resolveVisibleSelectionPlacement,
} from "./FileSelectionToolbar";
import LargeFilePreview from "./LargeFilePreview";
import { countLineBreaks } from "./fullFileText";
import { FULL_TEXT_MAX_BYTES } from "./largeTextProtocol";
import { resolveCenteredFileLineScrollTop } from "./fileLineReveal";
import { DiffCommentAnnotation } from "../diffs/DiffCommentAnnotation";
import { useLongLineNotes } from "../diffs/StyledDiffCodeView";
import { projectFileCacheKey } from "./fileContentRevision";
import {
  filePreviewReadErrorMessage,
  isMarkdownPreviewFile,
  RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY,
  RENDER_MARKDOWN_STORAGE_KEY,
  resolveFilePreviewPath,
  shouldShowFileExplorer,
  workspaceAssetResource,
  resolveSiblingLookupRoot,
  siblingWorktreeLabel,
} from "./filePreviewMode";
import { setMarkdownTaskChecked } from "@d4research/shared/markdownTaskEdits";
import {
  changeFileSaveSession,
  dropFileDraft,
  saveOverChangedFile,
  useFileSaveSession,
} from "./fileSaveSessions";
import { revisionedQuery } from "@d4research/client-runtime/state/revisionedQuery";
import {
  getOptimisticProjectFileQueryData,
  getProjectFileContents,
  getProjectFileQueryAtom,
  setProjectFileQueryData,
  useProjectFileQuery,
  useProjectEntriesQuery,
  useProjectFileLocations,
} from "./projectFilesQueryState";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { useProjects } from "../../state/entities";
import type { ThreadWorkspaceSelection } from "@d4research/contracts/threadWorkspace";
import {
  resolveThreadWorkspaces,
  type SelectedProjectWorkspace,
} from "@d4research/shared/threadWorkspaces";
import { FileWorktreeToolbar } from "./FileWorktreeToolbar";
import type { ProjectCodeSearchMatch, ProjectWorkspace } from "@d4research/contracts/project";
import {
  canGoBack as historyCanGoBack,
  canGoForward as historyCanGoForward,
  editorWorkspaceKey,
  type EditorLocation,
  useEditorNavigationStore,
} from "~/editorNavigationStore";
import { useExplorerViewStore } from "~/explorerViewStore";
import {
  resolveWorkspaceColor,
  workspaceColorOption,
  workspaceDirectoryName,
} from "~/lib/projectWorkspacePresentation";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { ResizableColumns } from "~/components/ui/resizable-columns";
import { projectEnvironment } from "~/state/projects";
import FileStructurePanel from "./FileStructurePanel";
import GitChangesPanel from "./GitChangesPanel";
import { CommitFileDiffView } from "./CommitFileDiffView";
import { EditorNavigationDialog } from "./EditorNavigationDialog";
import { resolveFileEditorHistoryAction } from "./fileEditorUndo";
import { SymbolNavigationDialog } from "./SymbolNavigationDialog";

const NO_FILE_REVISION_ATOM = Atom.make(null);

interface FilePreviewPanelProps {
  active?: boolean;
  environmentId: EnvironmentId;
  primaryCwd: string;
  projectRoot: string;
  cwd: string;
  projectName: string;
  projectId?: ProjectId | undefined;
  relativePath: string | null;
  attachment?: ChatFileAttachment;
  /**
   * Workspace documents whose previews stay mounted while the panel shows another file, in a
   * stable order. The right panel keeps the Office documents of its recent tabs this way.
   */
  keptDocumentPaths?: ReadonlyArray<string> | undefined;
  onAttachFile?: AttachPreviewFile | undefined;
  threadRef: ScopedThreadRef;
  /** Shown over the chat to read one file: Markdown opens rendered and the explorer closed. */
  dialog?: boolean;
  composerDraftTarget: ScopedThreadRef | DraftId;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInShortcutEnabled: boolean;
  revealLine: number | null;
  revealRequestId: number;
  onOpenFile: (relativePath: string, workspaceRoot?: string, tabMode?: FileTabMode) => void;
  onPendingChange: (relativePath: string, pending: boolean, workspaceRoot?: string) => void;
  onNavigateFolder?: (
    relativePath: string,
    folderTrail: string,
    keepSource: boolean,
    workspaceRoot: string,
  ) => void;
  /** Retained descendant breadcrumb path after navigating up; see navigateFolder. */
  folderTrail?: string | undefined;
  selectedFilePending: boolean;
  workspaceMutationId: string | null;
  workspaceRoots?: ReadonlyArray<ProjectWorkspace> | undefined;
  workspaceSelections?: ReadonlyArray<ThreadWorkspaceSelection> | undefined;
}

const MermaidFilePreview = lazy(() =>
  import("./MermaidFilePreview").then((module) => ({ default: module.MermaidFilePreview })),
);

const RENDER_BROWSER_FILE_STORAGE_KEY = "t3code.renderBrowserFile";
const RENDER_TABLE_STORAGE_KEY = "t3code.renderTable";
type FilePostRender = <LAnnotation>(
  fileContainer: HTMLElement,
  instance: FileInstance<LAnnotation, undefined>,
  phase: PostRenderPhase,
) => void;

function WorkspaceImagePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly alt: string;
  readonly workspaceMutationId: string | null;
  readonly refreshRevision: number;
}) {
  const isLocalFile = useAtomValue(clientHostEnvironmentAtom(props.environmentId));
  const reference = mediaFileReference(props.absolutePath, props.workspaceRoot);
  const media = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  // A missing workspace image must not fall back to the same path on the client.
  const resource =
    media._tag === "media-file" && reference.relativePath !== undefined
      ? { ...media, hostOnly: true as const }
      : media;
  const assetRevision = withRefreshRevision(props.workspaceMutationId, props.refreshRevision);
  const { assetUrl } = useOpenAssetUrlState(props.environmentId, resource, assetRevision);
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  // An explicit refresh must retry a failed image even when the file hasn't changed.
  const revision = withRefreshRevision(
    fileRevision ?? props.workspaceMutationId,
    props.refreshRevision,
  );
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const imageUrl = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  const actionsSource: MediaActionSource = {
    kind: "image",
    name: props.alt,
    src: imageUrl,
    reference,
    asset: { environmentId: props.environmentId, resource },
  };

  if (assetUrl._tag === "Failure") {
    return (
      <MediaActions source={actionsSource}>
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-destructive">
          <T>Unable to load workspace image.</T>
        </div>
      </MediaActions>
    );
  }

  return assetUrl._tag === "Success" && imageUrl !== null ? (
    <MediaActions source={actionsSource}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <PreviewImage key={imageUrl} src={imageUrl} name={props.alt} isLocalFile={isLocalFile} />
      </div>
    </MediaActions>
  ) : (
    <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
      <Spinner size="lg" />
    </div>
  );
}

interface HtmlPreviewFrame {
  readonly revision: string | null;
  readonly url: string;
  /** The reconnect it was loaded after: a frame does not tell a cut or failed page from a whole one. */
  readonly reconnects: number;
  /** When the loaded page's grant is about to expire and a fresh URL has to replace it. */
  readonly renewAt: number;
}

const HTML_PREVIEW_RENEW_BEFORE_EXPIRY_MS = 2 * 60_000;
// Grants last an hour. A client clock far from the server's would otherwise renew at once, forever.
const HTML_PREVIEW_MIN_GRANT_HOLD_MS = 3 * 60_000;
const HTML_PREVIEW_MAX_GRANT_HOLD_MS = 60 * 60_000;

const htmlPreviewFrame = (
  minted: {
    readonly revision: string | null;
    readonly url: string;
    readonly reconnects: number;
    readonly expiresAt: number;
  },
  now: number,
): HtmlPreviewFrame => ({
  revision: minted.revision,
  url: minted.url,
  reconnects: minted.reconnects,
  renewAt: Math.min(
    Math.max(
      minted.expiresAt - HTML_PREVIEW_RENEW_BEFORE_EXPIRY_MS,
      now + HTML_PREVIEW_MIN_GRANT_HOLD_MS,
    ),
    now + HTML_PREVIEW_MAX_GRANT_HOLD_MS,
  ),
});

function withRefreshRevision(
  workspaceMutationId: string | null,
  refreshRevision: number,
): string | null {
  if (refreshRevision === 0) return workspaceMutationId;
  return workspaceMutationId === null
    ? `refresh:${refreshRevision}`
    : `${workspaceMutationId}:refresh:${refreshRevision}`;
}

export function WorkspaceBrowserPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly title: string;
  readonly workspaceMutationId: string | null;
  readonly refreshRevision?: number;
}) {
  const messages = useMessages();
  const isLocalFile = useAtomValue(clientHostEnvironmentAtom(props.environmentId));
  const pdf = isPdfPreviewFile(props.absolutePath);
  const insideWorkspace =
    mediaFileReference(props.absolutePath, props.workspaceRoot).relativePath !== undefined;
  const resource = workspaceAssetResource({
    kind: insideWorkspace && !pdf ? "workspace-file" : "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  const assetRevision = withRefreshRevision(props.workspaceMutationId, props.refreshRevision ?? 0);
  // Each workspace mutation or manual refresh re-mints the URL: a file outside the workspace is
  // signed by its inode, which an atomic replace changes.
  const { assetUrl, reconnects } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    assetRevision,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  // Servers that report the file's revision let an unchanged page stay loaded; older ones only
  // offer the workspace mutation, which changes after every command.
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const latestRevision = fileRevision ?? assetRevision;
  // The HTML frame keeps the URL it loaded, so it moves only once a re-minted URL has arrived.
  const [frame, setFrame] = useState<HtmlPreviewFrame | null>(null);
  const [endingGrant, setEndingGrant] = useState<string | null>(null);
  const grantEnding = frame !== null && endingGrant === frame.url;
  if (
    !pdf &&
    assetUrl._tag === "Success" &&
    (frame === null ||
      (!assetUrl.waiting &&
        (frame.revision !== latestRevision ||
          frame.reconnects !== reconnects ||
          (grantEnding && frame.url !== assetUrl.url))))
  ) {
    const { url, expiresAt } = assetUrl;
    setFrame(() =>
      htmlPreviewFrame({ revision: latestRevision, url, reconnects, expiresAt }, Date.now()),
    );
  }
  const renewGrant = useEffectEvent((url: string) => {
    setEndingGrant(url);
    // A command may have minted the next URL already; otherwise ask for it.
    if (assetUrl._tag === "Success" && assetUrl.url === url) {
      void refreshAssetUrl().catch(() => undefined);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mints a fresh URL shortly before the loaded page's grant expires
  useEffect(() => {
    if (frame === null) return;
    const timer = setTimeout(() => renewGrant(frame.url), frame.renewAt - Date.now());
    return () => clearTimeout(timer);
  }, [frame]);
  const revision = pdf ? latestRevision : (frame?.revision ?? latestRevision);
  const url =
    assetUrl._tag !== "Success" ? null : pdf ? assetUrl.url : (frame?.url ?? assetUrl.url);
  const revisionSuffix =
    revision === null
      ? ""
      : `${url?.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;

  if (assetUrl._tag === "Failure") {
    return (
      <FileSurfaceFailure
        message={messages(msg("This file is unavailable."))}
        onRetry={() => void refreshAssetUrl().catch(() => undefined)}
      />
    );
  }
  if (
    assetUrl._tag !== "Success" ||
    (pdf && assetUrl.fileRevision === undefined && assetUrl.waiting)
  ) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
        <Spinner size="lg" />
      </div>
    );
  }
  const documentId = `${props.environmentId}:${resource._tag}:${props.threadRef.threadId}:${props.absolutePath}`;
  return (
    <BrowserDocumentFrame
      src={`${url}${revisionSuffix}`}
      documentKey={`${documentId}:${revision}${pdf ? "" : `:${frame?.renewAt}:${frame?.reconnects}`}`}
      documentId={documentId}
      reconnects={reconnects}
      title={props.title}
      pdf={pdf}
      isLocalFile={isLocalFile}
      threadRef={props.threadRef}
      pdfActions={
        <WorkspacePdfSaveAction
          environmentId={props.environmentId}
          resource={resource}
          name={props.title}
        />
      }
    />
  );
}

function WorkspacePdfSaveAction(props: {
  readonly environmentId: EnvironmentId;
  readonly resource: AssetResource;
  readonly name: string;
}) {
  const m = useMessages();
  const gt = useGT();
  const [saving, setSaving] = useState(false);
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, props.resource);
  return (
    <FileSurfaceAction
      label={saving ? gt`Preparing file…` : gt`Save file`}
      disabled={saving}
      onPress={() => {
        setSaving(true);
        void (async () => {
          const url = await refreshAssetUrl();
          if (!url) throw new Error(gt`Reconnect to the environment and try again.`);
          const response = await fetch(url);
          if (!response.ok) throw new Error(gt`The file could not be loaded. Try again.`);
          // Blob downloads keep desktop's custom app scheme from navigating to an external browser.
          const downloadUrl = URL.createObjectURL(await response.blob());
          setTimeout(() => URL.revokeObjectURL(downloadUrl), 30_000);
          const anchor = document.createElement("a");
          anchor.href = downloadUrl;
          anchor.download = props.name.split(/[\\/]/).at(-1) || props.name;
          anchor.click();
        })()
          .catch((cause: unknown) =>
            toastManager.add({
              type: "error",
              title: gt`Could not save file`,
              description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
            }),
          )
          .finally(() => setSaving(false));
      }}
    >
      <DownloadIcon className="size-3.5" />
    </FileSurfaceAction>
  );
}

function WorkspaceVideoPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
}) {
  const resource = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  // Each workspace mutation re-mints the URL, so an edited file loads its new bytes.
  const { assetUrl } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId ?? undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  // Servers that report the file's revision let an unchanged file stay loaded; older ones
  // only offer the workspace mutation, which changes after every command. The revision also
  // goes in the URL, since two mints in the same millisecond sign identical URLs.
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = fileRevision ?? props.workspaceMutationId;
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const latestUrl = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
      <MediaVideoPlayer
        src={latestUrl}
        sourceFailed={assetUrl._tag === "Failure"}
        label={props.name}
        revision={revision}
        preload="metadata"
        className="flex h-full min-h-0 w-full max-w-5xl items-center justify-center"
        videoClassName="aspect-auto max-h-full w-auto max-w-full"
        onRetry={refreshAssetUrl}
        actionsSource={{
          kind: "video",
          name: props.name,
          src: latestUrl,
          reference: mediaFileReference(props.absolutePath, props.workspaceRoot),
          asset: { environmentId: props.environmentId, resource },
        }}
      />
    </div>
  );
}

function WorkspaceAudioPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
}) {
  const gt = useGT();
  const resource = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  const { assetUrl } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId ?? undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = fileRevision ?? props.workspaceMutationId;
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const url = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  if (assetUrl._tag === "Failure" || (url !== null && failedUrl === url)) {
    return (
      <FileSurfaceFailure
        message={gt`Unable to load audio.`}
        onRetry={() => {
          setFailedUrl(null);
          void refreshAssetUrl().catch(() => undefined);
        }}
      />
    );
  }
  if (url === null) return <FileSurfaceLoading />;
  return (
    <AudioPreview
      src={url}
      name={props.name}
      revision={revision}
      onError={() => setFailedUrl(url)}
    />
  );
}

function WorkspaceDocumentPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly document: boolean;
  readonly sourceOnly: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
  readonly refreshRevision: number;
  readonly actionsTarget: HTMLElement | null | undefined;
}) {
  const resource =
    props.draft && props.document
      ? {
          _tag: "draft-workspace-file" as const,
          cwd: props.workspaceRoot,
          path: props.absolutePath,
        }
      : {
          _tag: "media-file" as const,
          threadId: props.threadRef.threadId,
          path: props.absolutePath,
          ...(props.document ? {} : { disposition: "attachment" as const }),
        };
  const gt = useGT();
  // Drafts keep reloading on every workspace mutation, as before.
  const revisioned = resource._tag === "media-file";
  const { assetUrl } = useOpenAssetUrlState(
    props.environmentId,
    revisioned ? resource : null,
    props.workspaceMutationId ?? undefined,
  );
  const resolved =
    assetUrl._tag === "Success" ? (assetUrl.fileRevision ?? props.workspaceMutationId) : undefined;
  // A reconnect reports Loading and keeps the last revision, so the open file stays loaded;
  // a failure (say the file was deleted) remounts so the preview shows its error.
  const [shown, setShown] = useState(resolved);
  if (resolved !== undefined && resolved !== shown) setShown(resolved);
  const revision = !revisioned
    ? props.workspaceMutationId
    : assetUrl._tag === "Failure"
      ? `failure:${props.workspaceMutationId}`
      : (resolved ?? shown);
  // Waiting on the first revision keeps the preview from mounting twice when it opens.
  if (revisioned && revision === undefined && assetUrl._tag === "Loading") {
    return <FileSurfaceLoading />;
  }
  return (
    <AttachmentFilePreview
      key={`${revision}:${props.refreshRevision}`}
      name={props.name}
      mimeType="application/octet-stream"
      sizeBytes={0}
      asset={{ environmentId: props.environmentId, resource }}
      origin={gt({ context: "label for a file opened from the workspace" })`File`}
      sourceOnly={props.sourceOnly}
      actionsTarget={props.actionsTarget}
    />
  );
}

/**
 * A document preview that stays mounted, at the size it had, while the panel shows another
 * file. Hidden, it keeps the revision it last showed, so it reloads only once it is read again.
 */
function KeptWorkspaceDocument(props: {
  readonly shown: boolean;
  readonly workspaceMutationId: string | null;
  readonly refreshRevision: number;
  readonly children: (revision: {
    readonly workspaceMutationId: string | null;
    readonly refreshRevision: number;
  }) => ReactNode;
}) {
  const live = {
    workspaceMutationId: props.workspaceMutationId,
    refreshRevision: props.refreshRevision,
  };
  const [latest, setLatest] = useState(live);
  if (
    props.shown &&
    (latest.workspaceMutationId !== live.workspaceMutationId ||
      latest.refreshRevision !== live.refreshRevision)
  ) {
    setLatest(live);
  }
  return (
    <div
      inert={!props.shown}
      className={
        props.shown
          ? "contents"
          : "pointer-events-none invisible absolute inset-0 flex flex-col overflow-hidden"
      }
    >
      {props.children(props.shown ? live : latest)}
    </div>
  );
}

/** Clamps to the file's last line; null while a file still loading has not reached the line. */
function resolveRevealLine(contents: string | undefined, line: number | null, complete = true) {
  if (line === null || contents === undefined) return null;
  // A loading file's trailing line break ends its last line; the next one has not arrived.
  const trim = complete ? 0 : contents.endsWith("\r\n") ? 2 : /[\r\n]$/.test(contents) ? 1 : 0;
  const end = contents.length - trim;
  let lineCount = 1;
  for (let index = 0; index < end && lineCount < line; index += 1) {
    const character = contents.charCodeAt(index);
    if (character === 10) {
      lineCount += 1;
    } else if (character === 13) {
      lineCount += 1;
      if (contents.charCodeAt(index + 1) === 10) index += 1;
    }
  }
  return lineCount >= line ? Math.max(1, line) : complete ? lineCount : null;
}

function updateFileLinkReveal(fileContainer: HTMLElement, line: number | null): void {
  const root = fileContainer.shadowRoot ?? fileContainer;
  for (const element of root.querySelectorAll<HTMLElement>(`[${FILE_LINK_REVEAL_ATTRIBUTE}]`)) {
    element.removeAttribute(FILE_LINK_REVEAL_ATTRIBUTE);
  }
  if (line === null) return;

  root
    .querySelector<HTMLElement>(`[data-line="${line}"]`)
    ?.setAttribute(FILE_LINK_REVEAL_ATTRIBUTE, "");
  root
    .querySelector<HTMLElement>(`[data-column-number="${line}"]`)
    ?.setAttribute(FILE_LINK_REVEAL_ATTRIBUTE, "");
}

const REVEAL_MAX_ATTEMPTS = 30;
/** Hold the reveal target against late focus/restoration scroll resets. */
const REVEAL_GUARD_FRAMES = 20;
const REVEAL_GUARD_TOLERANCE_PX = 2;

interface FileRevealState {
  frameId: number | null;
  cancelGuard: (() => void) | null;
  handledRequestId: number | null;
  latestRequestId: number | null;
  /** The path's code view offset when it last unmounted, restored when it is shown again. */
  scrollTop: number;
  scrollContainer: HTMLElement | null;
  restoreFrameId: number | null;
  /** Where CodeView settled on the revealed line, while the view is still there. */
  revealedScrollTop: number | null;
}

const codeScrollPositions = createPositionMemory<number>();

function useFileLineReveal(
  relativePath: string | null,
  positionKey: string | null,
  revealLine: number | null,
  revealRequestId: number,
): (scroller: "virtualizer" | "codeView", complete?: boolean) => FilePostRender {
  const [revealStatesByPath] = useState(() => new Map<string, FileRevealState>());

  return (scroller, complete) => (fileContainer, instance, phase) => {
    if (relativePath === null) return;

    const stateKey = positionKey ?? relativePath;
    const existingState = revealStatesByPath.get(stateKey);
    const state: FileRevealState = existingState ?? {
      frameId: null,
      cancelGuard: null,
      handledRequestId: null,
      latestRequestId: null,
      scrollTop: codeScrollPositions.get(positionKey) ?? 0,
      scrollContainer: null,
      restoreFrameId: null,
      revealedScrollTop: null,
    };
    if (!existingState) revealStatesByPath.set(stateKey, state);

    const cancelPendingReveal = () => {
      if (state.frameId !== null) {
        cancelAnimationFrame(state.frameId);
        state.frameId = null;
      }
      state.cancelGuard?.();
      if (state.restoreFrameId !== null) {
        cancelAnimationFrame(state.restoreFrameId);
        state.restoreFrameId = null;
      }
    };

    const scrollContainer = fileContainer.closest<HTMLElement>(".file-preview-virtualizer");

    if (phase === "unmount") {
      // A view torn down before its restore ran never showed the saved offset, so keep it.
      const restorePending = state.restoreFrameId !== null;
      cancelPendingReveal();
      if (scrollContainer && !restorePending) state.scrollTop = scrollContainer.scrollTop;
      codeScrollPositions.set(positionKey, state.scrollTop);
      // A rebuilt CodeView estimates its line heights again, so a saved offset no longer points at
      // the line. Starting the worker pool rebuilds the viewer right after its first render.
      if (state.revealedScrollTop !== null && state.revealedScrollTop === state.scrollTop) {
        state.handledRequestId = null;
      }
      state.revealedScrollTop = null;
      state.scrollContainer = null;
      return;
    }

    const contents = instance.file?.contents;
    const targetLine = resolveRevealLine(contents, revealLine, complete);
    updateFileLinkReveal(fileContainer, targetLine);

    if (!(instance instanceof VirtualizedFile)) return;

    if (state.latestRequestId !== revealRequestId) {
      cancelPendingReveal();
      state.latestRequestId = revealRequestId;
      state.handledRequestId = null;
    }

    if (scrollContainer && state.scrollContainer !== scrollContainer) {
      state.scrollContainer = scrollContainer;
      const savedScrollTop = state.scrollTop;
      // A pending line reveal owns the scroll position.
      if (
        savedScrollTop > 0 &&
        (revealLine === null || state.handledRequestId === revealRequestId)
      ) {
        const restoreScroll = (attempt: number) => {
          state.restoreFrameId = requestAnimationFrame(() => {
            state.restoreFrameId = null;
            if (!scrollContainer.isConnected || scrollContainer.scrollTop !== 0) return;
            // Wait for the virtualizer to size the file so the offset is not clamped.
            const fits =
              scrollContainer.scrollHeight - scrollContainer.clientHeight >= savedScrollTop;
            if (fits || attempt >= REVEAL_MAX_ATTEMPTS) {
              scrollContainer.scrollTop = savedScrollTop;
              return;
            }
            restoreScroll(attempt + 1);
          });
        };
        restoreScroll(0);
      }
    }

    if (revealLine === null) {
      fileContainer.style.minHeight = "";
      return;
    }

    if (!scrollContainer) return;
    // CodeView's file element is the mounted window of rows, which the viewer sizes and places.
    if (scroller === "virtualizer") {
      fileContainer.style.minHeight = `${Math.ceil(
        Math.max(instance.height, scrollContainer.clientHeight),
      )}px`;
    }

    if (state.handledRequestId === revealRequestId || state.frameId !== null) {
      return;
    }
    if (targetLine === null && contents !== undefined && complete === false) return;

    const resolveScrollTarget = (line: number): number | null => {
      const linePosition = instance.getLinePosition(line);
      if (!linePosition) return null;

      const scrollContainerRect = scrollContainer.getBoundingClientRect();
      const fileTop =
        scrollContainer.scrollTop +
        fileContainer.getBoundingClientRect().top -
        scrollContainerRect.top;
      const root = fileContainer.shadowRoot ?? fileContainer;
      const renderedLineElement = root.querySelector<HTMLElement>(`[data-line="${line}"]`);
      const renderedLineRect = renderedLineElement?.getBoundingClientRect();

      return resolveCenteredFileLineScrollTop({
        scrollTop: scrollContainer.scrollTop,
        scrollHeight: scrollContainer.scrollHeight,
        viewportTop: scrollContainerRect.top,
        viewportHeight: scrollContainer.clientHeight,
        fileTop,
        estimatedLine: linePosition,
        ...(renderedLineRect && renderedLineRect.height > 0
          ? {
              renderedLine: {
                top: renderedLineRect.top,
                height: renderedLineRect.height,
              },
            }
          : {}),
      });
    };

    const guardScrollTarget = (line: number) => {
      let framesLeft = REVEAL_GUARD_FRAMES;
      let guardFrameId: number | null = null;
      const view = scrollContainer.ownerDocument.defaultView ?? window;
      const cancelGuard = () => {
        if (guardFrameId !== null) {
          cancelAnimationFrame(guardFrameId);
          guardFrameId = null;
        }
        scrollContainer.removeEventListener("wheel", cancelGuard);
        scrollContainer.removeEventListener("touchstart", cancelGuard);
        scrollContainer.removeEventListener("pointerdown", cancelGuard, true);
        view.removeEventListener("keydown", cancelGuard, true);
        if (state.cancelGuard === cancelGuard) state.cancelGuard = null;
      };
      scrollContainer.addEventListener("wheel", cancelGuard, { passive: true });
      scrollContainer.addEventListener("touchstart", cancelGuard, { passive: true });
      // Capture gutter pointer events before Pierre stops propagation so comments can cancel the reveal
      // guard.
      scrollContainer.addEventListener("pointerdown", cancelGuard, {
        passive: true,
        capture: true,
      });
      view.addEventListener("keydown", cancelGuard, true);
      const holdTarget = () => {
        guardFrameId = null;
        framesLeft -= 1;
        if (framesLeft <= 0 || !scrollContainer.isConnected) {
          cancelGuard();
          return;
        }
        // CodeView's file element holds only its mounted rows, so only a mounted row places the line.
        const targetTop =
          scroller === "codeView" &&
          !(fileContainer.shadowRoot ?? fileContainer).querySelector(`[data-line="${line}"]`)
            ? null
            : resolveScrollTarget(line);
        if (
          targetTop !== null &&
          Math.abs(scrollContainer.scrollTop - targetTop) > REVEAL_GUARD_TOLERANCE_PX
        ) {
          scrollContainer.scrollTop = targetTop;
        }
        if (scroller === "codeView") state.revealedScrollTop = scrollContainer.scrollTop;
        guardFrameId = requestAnimationFrame(holdTarget);
      };
      guardFrameId = requestAnimationFrame(holdTarget);
      state.cancelGuard = cancelGuard;
    };

    const scheduleReveal = (attempt: number) => {
      state.frameId = requestAnimationFrame(() => {
        state.frameId = null;
        if (state.latestRequestId !== revealRequestId || !fileContainer.isConnected) {
          return;
        }

        // Wait for contents and metrics; missing data would clamp fresh-mount reveals to line 1 and mark them
        // handled.
        const currentContents = instance.file?.contents;
        const line = resolveRevealLine(currentContents, revealLine, complete);
        if (line === null && currentContents !== undefined && complete === false) return;
        const targetTop = line === null ? null : resolveScrollTarget(line);
        if (line === null || targetTop === null) {
          if (attempt < REVEAL_MAX_ATTEMPTS) scheduleReveal(attempt + 1);
          return;
        }
        updateFileLinkReveal(fileContainer, line);

        state.handledRequestId = revealRequestId;
        if (scroller === "codeView") {
          // That window's geometry cannot place the line, so the viewer scrolls to it.
          // It centers its estimate of the line, and rows it mounts on arrival can still move it.
          instance.scrollToLine(line, "center", (result) => {
            if (result !== "settled") return;
            state.revealedScrollTop = scrollContainer.scrollTop;
            guardScrollTarget(line);
          });
          return;
        }
        scrollContainer.scrollTop = targetTop;
        guardScrollTarget(line);
      });
    };

    scheduleReveal(0);
  };
}

const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

const createFileEditor: EditorFactory<FileCommentAnnotationGroup, undefined> = (
  editorType,
  options,
  editStateKey,
) => new Editor(editorType, options, editStateKey);
type FileEditor = Editor<"file", FileCommentAnnotationGroup, undefined>;

function editableFileContents(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
): FileContents {
  return {
    name: relativePath,
    contents,
    cacheKey: `editor:${environmentId}:${projectFileCacheKey(cwd, relativePath, contents)}`,
  };
}

/** A closed file keeps its undo history, which would reopen on its old text after a change on disk. */
function dropOutdatedEditState(editStateKey: string, contents: string) {
  const kept = EditStateManager.get("file", editStateKey)?.document?.getText();
  if (kept !== undefined && kept !== uniformLineEndings(contents)) {
    EditStateManager.clear("file", editStateKey);
  }
}

function WorkspaceSourcePreview({
  cwd,
  name,
  text,
  ...props
}: Omit<ComponentProps<typeof SourceFilePreview>, "cacheKey"> & { cwd: string }) {
  const cacheKey = projectFileCacheKey(cwd, name, text);
  return <SourceFilePreview {...props} name={name} text={text} cacheKey={cacheKey} />;
}

interface EditableFileSurfaceProps {
  environmentId: EnvironmentId;
  projectId?: ProjectId | undefined;
  cwd: string;
  relativePath: string;
  composerDraftTarget: ScopedThreadRef | DraftId;
  contents: string;
  resolvedTheme: "light" | "dark";
  revealRequestId: number;
  wordWrap: boolean;
  onPostRender: FilePostRender;
  onTokenNavigation: (token: TokenEventBase, event: MouseEvent) => void;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  onEditorChange: (editor: FileEditor | null) => void;
}

interface FileSelectionOverride {
  revealRequestId: number;
  range: SelectedLineRange | null;
}

function EditableFileSurface({
  environmentId,
  projectId,
  cwd,
  relativePath,
  composerDraftTarget,
  contents,
  resolvedTheme,
  revealRequestId,
  wordWrap,
  onPostRender,
  onTokenNavigation,
  onPendingChange,
  onEditorChange,
}: EditableFileSurfaceProps) {
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const gt = useGT();
  const messages = useMessages();
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const reviewComments = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const promptCommentIds = new Set(reviewComments.map((comment) => comment.id));
  const [lineAnnotations, setLineAnnotations] = useState<FileCommentLineAnnotation[]>(() =>
    restoreFileCommentAnnotations(reviewComments, relativePath, contents),
  );
  const [selectionOverride, setSelectionOverride] = useState<FileSelectionOverride | null>(null);
  const selectedRange =
    selectionOverride?.revealRequestId === revealRequestId ? selectionOverride.range : null;
  const setSelectedRange = (range: SelectedLineRange | null) => {
    setSelectionOverride({ revealRequestId, range });
  };
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const toolbarElementRef = useRef<HTMLDivElement | null>(null);
  const [selectionDismissRevision, setSelectionDismissRevision] = useState(0);
  const [scrollContainer, setScrollContainer] = useState<HTMLElement | null>(null);
  const setSurfaceElement = (node: HTMLDivElement | null) => {
    surfaceRef.current = node;
    setScrollContainer(node?.querySelector<HTMLElement>(".file-preview-virtualizer") ?? null);
  };
  const selectionFrameRef = useRef<number | null>(null);
  const saveTarget = { environmentId, cwd, relativePath };
  useFileSaveSession(saveTarget, onPendingChange);
  // Retain file identity for echoed editor changes; only external changes replace the editor's draft.
  const editStateKey = `editor:${environmentId}:${cwd}:${relativePath}`;
  const [externalFile, setExternalFile] = useState(() => {
    dropOutdatedEditState(editStateKey, contents);
    return editableFileContents(environmentId, cwd, relativePath, contents);
  });
  const [editedContents, setEditedContents] = useState<string | null>(null);
  if (contents !== (editedContents ?? externalFile.contents)) {
    setExternalFile(editableFileContents(environmentId, cwd, relativePath, contents));
    setEditedContents(null);
    // A reload from disk can remove the line a comment draft sits on; the draft would stay
    // hidden yet keep line selection and the comment button off for the whole file.
    // Lone CR breaks lines too, as the editor and resolveRevealLine count them.
    const lineCount = lineAnnotations.length ? countLineBreaks(contents) + 1 : 0;
    // The view can open on cached contents, so restored comments are checked again here.
    const isStale = (entry: FileCommentAnnotationEntry) => {
      if (entry.kind === "draft") return entry.endLine > lineCount;
      if (!entry.restored) return false;
      const comment = reviewComments.find((candidate) => candidate.id === entry.id);
      return !comment || !fileReviewCommentMatches(comment, contents);
    };
    if (lineAnnotations.some((annotation) => annotation.metadata.entries.some(isStale))) {
      setLineAnnotations(
        lineAnnotations.flatMap((annotation) => {
          const entries = annotation.metadata.entries.filter((entry) => !isStale(entry));
          return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
        }),
      );
    }
  }
  const { ready: editable, onPostRender: onEditablePostRender } =
    useEditableAfterHighlight(externalFile);
  const editorRef = useRef<FileEditor | null>(null);
  const editorFocusedRef = useRef(false);
  const editorOptions: EditorOptions<"file", FileCommentAnnotationGroup, undefined> = {
    onFocus: () => {
      editorFocusedRef.current = true;
    },
    onBlur: () => {
      editorFocusedRef.current = false;
    },
    onAttach: (editor) => {
      editorRef.current = editor;
      onEditorChange(editor);
    },
    onComplete: () => {
      editorRef.current = null;
      onEditorChange(null);
    },
  };

  const editorBaseline = uniformLineEndings(externalFile.contents);
  const handleEditChange = ({
    file,
    editor,
    lineAnnotations: nextLineAnnotations,
  }: EditorChangeEvent<"file", FileCommentAnnotationGroup, undefined>) => {
    // The editor uses one line ending throughout. Undoing back to the loaded text must
    // restore the original line endings, including mixed ones.
    const atBaseline = file.contents === editorBaseline;
    if (editedContents === null && atBaseline) {
      // A reload is an undoable edit that would autosave the previous file over it.
      editor.getEditState()?.document?.clearHistory();
      return;
    }
    const nextContents = atBaseline ? externalFile.contents : file.contents;
    if (nextContents === getProjectFileContents(environmentId, cwd, relativePath)) return;
    setEditedContents(nextContents);
    setProjectFileQueryData(environmentId, cwd, relativePath, nextContents, contents);
    changeFileSaveSession(saveTarget, nextContents);
    if (!nextLineAnnotations) return;
    const remapped = remapFileCommentAnnotations(nextLineAnnotations);
    // The editor hands back the array it was given until an edit moves an annotation.
    setLineAnnotations((current) => (current === nextLineAnnotations ? current : remapped));
    for (const annotation of remapped) {
      for (const entry of annotation.metadata.entries) {
        if (entry.kind !== "comment" || !promptCommentIds.has(entry.id)) continue;
        addReviewComment(
          composerDraftTarget,
          buildFileReviewComment({
            id: entry.id,
            filePath: relativePath,
            startLine: entry.startLine,
            endLine: entry.endLine,
            text: entry.text,
            contents: nextContents,
          }),
        );
      }
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Install focused editor undo shortcuts for the mounted editor lifetime.
  useEffect(() => {
    const handleHistoryShortcut = (event: KeyboardEvent) => {
      const editor = editorRef.current;
      if (!editor || !editorFocusedRef.current || !surfaceRef.current?.getClientRects().length)
        return;
      const action = resolveFileEditorHistoryAction(event);
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (action === "redo") editor.redo();
      else editor.undo();
    };
    window.addEventListener("keydown", handleHistoryShortcut, true);
    return () => window.removeEventListener("keydown", handleHistoryShortcut, true);
  }, []);

  const removeAnnotationEntry = (entryId: string) => {
    setSelectedRange(null);
    removeReviewComment(composerDraftTarget, entryId);
    setLineAnnotations((current) => {
      return current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter((entry) => entry.id !== entryId);
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      });
    });
  };

  const currentContents = () =>
    editorRef.current?.getText() ?? editedContents ?? externalFile.contents;

  const submitAnnotationEntry = (entryId: string, text: string) => {
    setSelectedRange(null);
    const entry = lineAnnotations
      .flatMap((annotation) => annotation.metadata.entries)
      .find((candidate) => candidate.id === entryId);
    if (entry) {
      addReviewComment(
        composerDraftTarget,
        buildFileReviewComment({
          id: entry.id,
          filePath: relativePath,
          startLine: entry.startLine,
          endLine: entry.endLine,
          text,
          contents: currentContents(),
        }),
      );
    }
    setLineAnnotations((current) =>
      current.map((annotation) => ({
        ...annotation,
        metadata: {
          entries: annotation.metadata.entries.map((annotationEntry) =>
            annotationEntry.id === entryId
              ? { ...annotationEntry, kind: "comment", text }
              : annotationEntry,
          ),
        },
      })),
    );
  };

  const quoteAnnotationEntry = (entryId: string, text: string) => {
    if (text.trim().length > 0) {
      submitAnnotationEntry(entryId, text);
      return;
    }
    setSelectedRange(null);
    const entry = lineAnnotations
      .flatMap((annotation) => annotation.metadata.entries)
      .find((candidate) => candidate.id === entryId);
    if (entry) {
      addReviewComment(
        composerDraftTarget,
        buildFileReviewComment({
          id: entry.id,
          filePath: relativePath,
          startLine: entry.startLine,
          endLine: entry.endLine,
          text: "",
          contents: currentContents(),
        }),
      );
    }
    setLineAnnotations((current) =>
      current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter(
          (annotationEntry) => annotationEntry.id !== entryId,
        );
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      }),
    );
  };

  const beginComment = (range: SelectedLineRange) => {
    editorRef.current?.setSelections([]);
    editorRef.current?.blur();
    clearFileEditorNativeSelection(surfaceRef.current);
    const { startLine, endLine } = normalizeFileCommentRange(range);
    const draftEntry: FileCommentAnnotationEntry = {
      id: nextFileCommentId(),
      kind: "draft",
      startLine,
      endLine,
      text: "",
    };
    setLineAnnotations((current) => {
      const withoutDraft = current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter((entry) => entry.kind !== "draft");
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      });
      const existingIndex = withoutDraft.findIndex(
        (annotation) => annotation.lineNumber === endLine,
      );
      if (existingIndex < 0) {
        return [
          ...withoutDraft,
          {
            lineNumber: endLine,
            metadata: { entries: [draftEntry] },
          },
        ];
      }
      return withoutDraft.map((annotation, index) =>
        index === existingIndex
          ? {
              ...annotation,
              metadata: { entries: [...annotation.metadata.entries, draftEntry] },
            }
          : annotation,
      );
    });
  };
  const hasOpenCommentForm = lineAnnotations.some((annotation) =>
    annotation.metadata.entries.some((entry) => entry.kind === "draft"),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs selection dismissal listeners on the editor surface DOM node
  useEffect(() => {
    const root = surfaceRef.current;
    if (!root) return;
    return installFileEditorDismissal({
      root,
      editor: { setSelections: (selections) => editorRef.current?.setSelections(selections) },
      isBlocked: () => hasOpenCommentForm,
      isIgnoredTarget: (event) =>
        toolbarElementRef.current !== null &&
        event.composedPath().includes(toolbarElementRef.current),
      onDismiss: () => {
        setSelectedRange(null);
        if (
          toolbarElementRef.current !== null ||
          hasNonCollapsedEditorSelection(editorRef.current?.getViewState().selections)
        ) {
          setSelectionDismissRevision((value) => value + 1);
        }
      },
    });
  }, [hasOpenCommentForm, setSelectedRange]);
  const resolveEditorSelection = (): ResolvedFileSelection | null => {
    const editor = editorRef.current;
    if (!editor || !scrollContainer) return null;
    const selections = editor.getViewState().selections;
    if (!hasNonCollapsedEditorSelection(selections)) return null;
    const text = currentContents();
    const lineCount = countLineBreaks(text) + 1;
    const range = resolveEditorSelectedLineRange(selections, lineCount);
    if (!range) return null;
    const shadowRoot = scrollContainer.querySelector("diffs-container")?.shadowRoot;
    if (!shadowRoot) return null;
    const bounds = scrollContainer.getBoundingClientRect();
    const overlayRects = Array.from(
      shadowRoot.querySelectorAll<HTMLElement>("[data-selection-range]"),
    ).map((element) => element.getBoundingClientRect());
    const placement =
      resolveVisibleSelectionPlacement(bounds, overlayRects) ??
      resolveMountedLineSelectionPlacement(shadowRoot, bounds, range);
    return placement ? { range, placement } : null;
  };
  const quoteSelectedRange = ({ startLine, endLine }: FileLineSelectionRange) => {
    addReviewComment(
      composerDraftTarget,
      buildFileReviewComment({
        id: nextFileCommentId(),
        filePath: relativePath,
        startLine,
        endLine,
        text: "",
        contents: currentContents(),
      }),
    );
    editorRef.current?.setSelections([]);
    surfaceRef.current?.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
  };
  const commentSelectedRange = ({ startLine, endLine }: FileLineSelectionRange) => {
    const range: SelectedLineRange = { start: startLine, end: endLine };
    setSelectedRange(range);
    beginComment(range);
  };
  const handleLineSelectionEnd = (range: SelectedLineRange | null) => {
    setSelectedRange(range);
    if (range) {
      beginComment(range);
    }
  };

  const noteLongLines = useLongLineNotes();
  const handlePostRender: FilePostRender = (fileContainer, instance, phase) => {
    noteLongLines(fileContainer);
    onPostRender(fileContainer, instance, phase);
    onEditablePostRender(instance.file, phase);

    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current);
      selectionFrameRef.current = null;
    }
    if (phase === "unmount") return;

    selectionFrameRef.current = requestAnimationFrame(() => {
      selectionFrameRef.current = null;
      if (!fileContainer.isConnected) return;
      instance.setSelectedLines(selectedRange, { notify: false });
    });
  };

  return (
    <EditProvider createEditor={createFileEditor}>
      <div ref={setSurfaceElement} className="flex h-full min-h-0 flex-1 overflow-hidden">
        <Virtualizer
          className="file-preview-virtualizer h-full min-h-0 flex-1 overflow-auto overscroll-contain"
          config={{
            overscrollSize: 600,
            intersectionObserverMargin: 1200,
          }}
        >
          <File<FileCommentAnnotationGroup>
            file={externalFile}
            editStateKey={editStateKey}
            edit={editable}
            editorOptions={editorOptions}
            onEditChange={handleEditChange}
            options={{
              disableFileHeader: true,
              enableGutterUtility: !hasOpenCommentForm,
              enableLineSelection: !hasOpenCommentForm,
              onGutterUtilityClick: setSelectedRange,
              onLineSelectionChange: setSelectedRange,
              onLineSelectionEnd: handleLineSelectionEnd,
              overflow: wordWrap ? "wrap" : "scroll",
              theme: diffThemeName,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              themeType: resolvedTheme,
              unsafeCSS: FILE_LINK_REVEAL_UNSAFE_CSS,
              onPostRender: handlePostRender,
              onTokenClick: onTokenNavigation,
            }}
            selectedLines={selectedRange}
            lineAnnotations={lineAnnotations}
            renderAnnotation={(annotation) => {
              // Sent comments stay annotated so a failed send can restore them at remapped lines.
              const entries = promptFileCommentEntries(
                annotation.metadata.entries,
                promptCommentIds,
              );
              if (entries.length === 0) return null;
              return (
                <div className="py-1">
                  {entries.map((entry) => (
                    <DiffCommentAnnotation
                      key={entry.id}
                      environmentId={environmentId}
                      projectId={projectId}
                      ownerKey={JSON.stringify([
                        environmentId,
                        composerDraftTarget,
                        relativePath,
                        entry.id,
                      ])}
                      kind={entry.kind}
                      rangeLabel={formatFileCommentRange(entry.startLine, entry.endLine, messages)}
                      text={entry.text}
                      onCancel={() => removeAnnotationEntry(entry.id)}
                      onComment={(text) => submitAnnotationEntry(entry.id, text)}
                      onDelete={() => removeAnnotationEntry(entry.id)}
                      {...(entry.kind === "draft"
                        ? {
                            secondaryAction: {
                              label: gt({
                                context: "verb, quotes selected code into the prompt",
                              })`Quote`,
                              icon: <QuoteIcon className="size-3" aria-hidden="true" />,
                              allowEmpty: true,
                              onAction: (text: string) => quoteAnnotationEntry(entry.id, text),
                            },
                          }
                        : {})}
                    />
                  ))}
                </div>
              );
            }}
            className="min-h-full"
          />
        </Virtualizer>
        <FileSelectionToolbar
          container={scrollContainer}
          disabled={hasOpenCommentForm}
          resetKey={`${externalFile.cacheKey}:${selectionDismissRevision}`}
          watchKeyboard
          toolbarElementRef={toolbarElementRef}
          resolveSelection={resolveEditorSelection}
          onQuote={quoteSelectedRange}
          onComment={commentSelectedRange}
        />
      </div>
    </EditProvider>
  );
}

function RenderedMarkdownSurface({
  environmentId,
  cwd,
  relativePath,
  contents,
  threadRef,
  workspaceMutationId,
  readOnly,
  onPendingChange,
}: Omit<
  EditableFileSurfaceProps,
  | "resolvedTheme"
  | "composerDraftTarget"
  | "revealLine"
  | "revealRequestId"
  | "wordWrap"
  | "onPostRender"
  | "onTokenNavigation"
  | "onEditorChange"
> & {
  threadRef: ScopedThreadRef;
  readOnly: boolean;
  workspaceMutationId: string | null;
}) {
  const saveTarget = { environmentId, cwd, relativePath };
  useFileSaveSession(saveTarget, onPendingChange);
  const math = useClientSettings((settings) => settings.mathRenderingEnabled);
  const onTaskListChange = readOnly
    ? undefined
    : ({ markerOffset, checked }: { readonly markerOffset: number; readonly checked: boolean }) => {
        const currentContents =
          getOptimisticProjectFileQueryData(environmentId, cwd, relativePath)?.contents ?? contents;
        const nextContents = setMarkdownTaskChecked(currentContents, markerOffset, checked);
        if (nextContents === currentContents) return;
        setProjectFileQueryData(environmentId, cwd, relativePath, nextContents, currentContents);
        changeFileSaveSession(saveTarget, nextContents);
      };

  return (
    <ChunkedMarkdown
      {...splitMarkdown(contents, undefined, { math, mathHtmlBlocks: true })}
      cwd={cwd}
      relativePath={relativePath}
      threadRef={threadRef}
      workspaceMutationId={workspaceMutationId}
      onTaskListChange={onTaskListChange}
    />
  );
}

function extractNavigationSymbol(tokenText: string): string | null {
  const trimmed = tokenText.trim();
  const exact = trimmed.match(/^[\p{L}_$][\p{L}\p{N}_$]*$/u);
  if (exact) return exact[0];
  const identifiers = trimmed.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu);
  return identifiers?.length === 1 ? identifiers[0]! : null;
}

function renderedToggleLabel(
  mode: "markdown" | "mermaid" | "html" | "table",
  rendered: boolean,
  resolve: MessageResolver,
): string {
  if (mode === "mermaid")
    return rendered ? resolve(msg("Show Mermaid source")) : resolve(msg("Show rendered diagram"));
  if (mode === "markdown")
    return rendered ? resolve(msg("Show markdown source")) : resolve(msg("Show rendered markdown"));
  if (mode === "table") return rendered ? resolve(msg("Show source")) : resolve(msg("Show table"));
  return rendered ? resolve(msg("Show HTML source")) : resolve(msg("Show rendered page"));
}

const MIN_WORKSPACE_TREE_HEIGHT_PX = 160;
const FileBrowserLayout = Schema.Struct({
  collapsedRoots: Schema.Array(Schema.String),
  rootWeights: Schema.Record(Schema.String, Schema.Number.check(Schema.isGreaterThan(0))),
});
const DEFAULT_FILE_BROWSER_LAYOUT: typeof FileBrowserLayout.Type = {
  collapsedRoots: [],
  rootWeights: {},
};

function MultiRootFileBrowser(props: {
  active: boolean;
  environmentId: EnvironmentId;
  roots: ReadonlyArray<SelectedProjectWorkspace>;
  threadRef: ScopedThreadRef;
  selectedCwd?: string | undefined;
  selectedPath?: string | null | undefined;
  projectName: string;
  revealRequestId: number;
  workspaceMutationId: string | null;
  onOpenFile: (path: string, workspaceRoot: string, tabMode?: FileTabMode) => void;
  onOpenFilePreview: (path: string, workspaceRoot: string) => void;
  onRefreshSelectedFile?: () => void;
  answersPanelFind?: boolean;
}) {
  const rootDisplayName = (root: ProjectWorkspace, index: number) =>
    index === 0 ? props.projectName : root.label?.trim() || workspaceDirectoryName(root.path);
  const projectRoot = props.roots[0]?.workspaceRoot ?? "";
  const [layout, setLayout] = useLocalStorage(
    `t3code.files.layout.v1:${editorWorkspaceKey(props.environmentId, projectRoot)}`,
    DEFAULT_FILE_BROWSER_LAYOUT,
    FileBrowserLayout,
  );
  const collapsedRoots = useMemo(() => new Set(layout.collapsedRoots), [layout.collapsedRoots]);
  const openRoots = props.roots.filter((root) => !collapsedRoots.has(root.workspaceRoot));
  const findRoot = openRoots.find((root) => root.path === props.selectedCwd) ?? openRoots[0];
  const [dragWeights, setDragWeights] = useState<Record<string, number> | null>(null);
  const rootWeights = dragWeights ?? layout.rootWeights;
  const sectionElements = useRef(new Map<string, HTMLElement>());
  const resizeState = useRef<{
    pointerId: number;
    upperPath: string;
    lowerPath: string;
    upperHeight: number;
    lowerHeight: number;
    startY: number;
    weights: Record<string, number>;
  } | null>(null);

  const toggleRoot = useCallback(
    (workspaceRoot: string) => {
      setLayout((current) => ({
        ...current,
        collapsedRoots: current.collapsedRoots.includes(workspaceRoot)
          ? current.collapsedRoots.filter((path) => path !== workspaceRoot)
          : [...current.collapsedRoots, workspaceRoot],
      }));
    },
    [setLayout],
  );

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, upperPath: string, lowerPath: string) => {
      if (event.button !== 0) return;
      const upper = sectionElements.current.get(upperPath);
      const lower = sectionElements.current.get(lowerPath);
      if (!upper || !lower) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      const weights = Object.fromEntries(
        props.roots
          .filter((root) => !collapsedRoots.has(root.workspaceRoot))
          .map((root) => [
            root.workspaceRoot,
            sectionElements.current.get(root.workspaceRoot)?.offsetHeight ?? 1,
          ]),
      );
      resizeState.current = {
        pointerId: event.pointerId,
        upperPath,
        lowerPath,
        upperHeight: upper.offsetHeight,
        lowerHeight: lower.offsetHeight,
        startY: event.clientY,
        weights,
      };
      setDragWeights(weights);
    },
    [collapsedRoots, props.roots],
  );

  const resize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const state = resizeState.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const pairHeight = state.upperHeight + state.lowerHeight;
    const minimumHeight = Math.min(MIN_WORKSPACE_TREE_HEIGHT_PX, pairHeight / 2);
    const upperHeight = Math.min(
      pairHeight - minimumHeight,
      Math.max(minimumHeight, state.upperHeight + event.clientY - state.startY),
    );
    state.weights = {
      ...state.weights,
      [state.upperPath]: upperHeight,
      [state.lowerPath]: pairHeight - upperHeight,
    };
    setDragWeights(state.weights);
  }, []);

  const stopResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const state = resizeState.current;
      if (!state || state.pointerId !== event.pointerId) return;
      resizeState.current = null;
      // Save once on release, rather than writing storage on every pointer move.
      setLayout((current) => ({
        ...current,
        rootWeights: { ...current.rootWeights, ...state.weights },
      }));
      setDragWeights(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [setLayout],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-hidden p-2">
      {props.roots.map((root, index) => {
        const collapsed = collapsedRoots.has(root.workspaceRoot);
        const nextRoot = props.roots
          .slice(index + 1)
          .find((candidate) => !collapsedRoots.has(candidate.workspaceRoot));
        const color = resolveWorkspaceColor(root, index);
        const colorOption = workspaceColorOption(color);
        return (
          <div key={root.workspaceRoot} className="contents">
            <section
              ref={(element) => {
                if (element) sectionElements.current.set(root.workspaceRoot, element);
                else sectionElements.current.delete(root.workspaceRoot);
              }}
              className={cn(
                "flex min-h-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-background",
                collapsed ? "shrink-0" : "basis-0",
              )}
              style={collapsed ? undefined : { flexGrow: rootWeights[root.workspaceRoot] ?? 1 }}
            >
              <button
                type="button"
                className="flex shrink-0 items-center gap-2 bg-muted/20 px-3 py-2 text-left transition-colors hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                aria-expanded={!collapsed}
                onClick={() => toggleRoot(root.workspaceRoot)}
              >
                <ChevronRight
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    !collapsed && "rotate-90",
                  )}
                />
                <span className={cn("size-2 shrink-0 rounded-full", colorOption.dotClassName)} />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">{rootDisplayName(root, index)}</div>
                  <code className="block truncate text-[10px] text-muted-foreground">
                    {root.path}
                  </code>
                </div>
              </button>
              <FileWorktreeToolbar
                environmentId={props.environmentId}
                threadRef={props.threadRef}
                root={root}
              />
              {!collapsed ? (
                <div className="min-h-0 flex-1 border-t border-border/60">
                  <FileBrowserPanel
                    key={`${props.environmentId}:${root.path}`}
                    active={props.active}
                    environmentId={props.environmentId}
                    cwd={root.path}
                    projectName={rootDisplayName(root, index)}
                    selectedPath={
                      props.selectedCwd === root.path ? (props.selectedPath ?? null) : null
                    }
                    selectedPathRevealId={props.revealRequestId}
                    onOpenFile={(path, tabMode) => props.onOpenFile(path, root.path, tabMode)}
                    onOpenFilePreview={(path) => props.onOpenFilePreview(path, root.path)}
                    {...(props.onRefreshSelectedFile && props.selectedCwd === root.path
                      ? { onRefreshSelectedFile: props.onRefreshSelectedFile }
                      : {})}
                    workspaceMutationId={props.workspaceMutationId}
                    answersPanelFind={Boolean(props.answersPanelFind) && root === findRoot}
                  />
                </div>
              ) : null}
            </section>
            {!collapsed && nextRoot ? (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label={`Resize ${rootDisplayName(root, index)} and ${rootDisplayName(nextRoot, props.roots.indexOf(nextRoot))}`}
                className="group relative z-10 flex h-3 shrink-0 touch-none cursor-row-resize select-none items-center justify-center"
                onPointerDown={(event) =>
                  startResize(event, root.workspaceRoot, nextRoot.workspaceRoot)
                }
                onPointerMove={resize}
                onPointerUp={stopResize}
                onPointerCancel={stopResize}
                onLostPointerCapture={stopResize}
              >
                <GripHorizontal className="size-3.5 text-muted-foreground/35 transition-colors group-hover:text-muted-foreground" />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export default function FilePreviewPanel(props: FilePreviewPanelProps) {
  const relativePath =
    props.attachment === undefined
      ? resolveFilePreviewPath(props.relativePath, props.cwd)
      : props.relativePath;
  const positionKey =
    props.attachment === undefined && relativePath !== null
      ? previewPositionKey(props.environmentId, props.threadRef.threadId, props.cwd, relativePath)
      : null;
  return (
    <PreviewPositionKey value={positionKey}>
      <FilePreviewPanelContent {...props} />
    </PreviewPositionKey>
  );
}

function FilePreviewPanelContent({
  active = true,
  environmentId,
  primaryCwd,
  projectRoot,
  cwd,
  projectName,
  projectId,
  relativePath: requestedPath,
  attachment,
  keptDocumentPaths,
  onAttachFile,
  threadRef,
  dialog = false,
  composerDraftTarget,
  keybindings,
  availableEditors,
  openInShortcutEnabled,
  revealLine,
  revealRequestId,
  onOpenFile,
  onNavigateFolder,
  folderTrail,
  onPendingChange: onWorkspacePendingChange,
  selectedFilePending,
  workspaceMutationId,
  workspaceRoots,
  workspaceSelections,
}: FilePreviewPanelProps) {
  const resolvedPath =
    attachment === undefined ? resolveFilePreviewPath(requestedPath, cwd) : requestedPath;
  const draft = typeof composerDraftTarget === "string";
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const quoteReadOnlySelection = (filePath: string, selection: ReadOnlySourceQuoteSelection) => {
    addReviewComment(
      composerDraftTarget,
      buildFileReviewComment({
        id: nextFileCommentId(),
        filePath,
        startLine: selection.startLine,
        endLine: selection.endLine,
        text: "",
        contents: selection.contents,
      }),
    );
  };
  const gt = useGT();
  const sizeFormat = new Intl.NumberFormat(useFormattingLocale());
  const m = useMessages();
  const { resolvedTheme } = useTheme();
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? defaultWordWrap;
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(environmentId);
  const [selectedRootCwd, setSelectedRootCwd] = useState(cwd);
  const [rootIdentity, setRootIdentity] = useState(cwd);
  if (rootIdentity !== cwd) {
    setRootIdentity(cwd);
    setSelectedRootCwd(cwd);
  }
  const activeCwd = selectedRootCwd;
  const missingKey = `${activeCwd}\u0000${resolvedPath ?? ""}`;
  const [missingFile, setMissingFile] = useState<string | null>(null);
  const [chosenSibling, setChosenSibling] = useState<{ key: string; path: string } | null>(null);
  const missing = attachment === undefined && resolvedPath !== null && missingFile === missingKey;
  const projects = useProjects();
  // A file outside this checkout is looked up from the deepest known project root that holds it.
  const lookupRoot = resolveSiblingLookupRoot(
    activeCwd,
    resolvedPath,
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => project.workspaceRoot),
  );
  const siblings = useProjectFileLocations(environmentId, lookupRoot, resolvedPath, missing);
  const sibling = missing
    ? (siblings.locations.find(
        (location) =>
          chosenSibling?.key === missingKey && location.absolutePath === chosenSibling.path,
      ) ??
      siblings.locations[0] ??
      null)
    : null;
  const relativePath = sibling?.absolutePath ?? resolvedPath;
  const onPendingChange = useCallback(
    (path: string, pending: boolean) => onWorkspacePendingChange(path, pending, activeCwd),
    [onWorkspacePendingChange, activeCwd],
  );
  const handlePendingChange = useStableCallback((path: string, pending: boolean) => {
    if (pending) useRightPanelStore.getState().keepFile(threadRef, path, activeCwd);
    onPendingChange(path, pending);
  });
  const roots = useMemo(
    () =>
      resolveThreadWorkspaces(
        { workspaceRoot: projectRoot, workspaceRoots },
        { worktreePath: primaryCwd, branch: null, workspaceSelections },
      ),
    [primaryCwd, projectRoot, workspaceRoots, workspaceSelections],
  );
  const canRevealInFileManager = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.shellRevealInFileManager === true,
  );
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const previewAvailable = usePreviewAvailable(environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const searchCode = useAtomQueryRunner(projectEnvironment.searchCode, {
    reportFailure: false,
  });
  const isVideo = relativePath !== null && isWorkspaceVideoPreviewPath(relativePath);
  const isAudioPath =
    relativePath !== null && !isVideo && isWorkspaceAudioPreviewPath(relativePath);
  const isAudio = isAudioPath && browserCanPlayAudio({ name: relativePath });
  const isImage = relativePath !== null && !isVideo && isWorkspaceImagePreviewPath(relativePath);
  const isMedia = isImage || isVideo || isAudio;
  const isPdf = relativePath !== null && isPdfPreviewFile(relativePath);
  const isDocument =
    relativePath !== null &&
    ((isAudioPath && !isAudio) ||
      binaryPreviewKind({ name: relativePath }) !== null ||
      officePreviewKind({ name: relativePath }) !== null ||
      isWorkspaceFontPreviewPath(relativePath));
  const isHtml = relativePath !== null && !isPdf && isBrowserPreviewFile(relativePath);
  const isHostFile =
    attachment !== undefined || (relativePath !== null && isHostPath(relativePath));
  const fileAccess = useFilesystemReadAccess(environmentId, m);
  const { canReadFiles } = fileAccess;
  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const file = useProjectFileQuery(
    environmentId,
    activeCwd,
    relativePath,
    attachment === undefined && relativePath !== null,
    true,
    selectedFilePending,
    active,
    m,
  );
  if (
    relativePath === resolvedPath &&
    file.readError?.failure === "path_not_found" &&
    missingFile !== missingKey
  ) {
    setMissingFile(missingKey);
  }
  const [fileRefreshRevision, setFileRefreshRevision] = useState(0);
  const attemptedPath = file.readError?.resolvedPath ?? file.readError?.operationPath;
  // Folder links fail file reads; retain mutation refresh to detect conversion to files. Host folders own
  // roots; folderTrail keeps descendants.
  const breadcrumbPath =
    attachment !== undefined ? null : (relativePath ?? (folderTrail === undefined ? null : ""));
  // Reset crumbs when a host trail reaches the workspace root and no longer passes through the current path.
  const breadcrumbTrail =
    breadcrumbPath === null ? null : retainedBreadcrumbTrail(folderTrail, breadcrumbPath);
  // A trail implies a folder before reads settle, preventing file-preview flashes while navigating up.
  const isFolder =
    attachment === undefined &&
    (file.isNotFile || (folderTrail !== undefined && file.data === null && file.error === null));
  const hostFolderPath = isFolder && isHostFile ? relativePath : null;
  // A chat-linked folder reads as a file until its read settles, and a trail only implies a folder.
  const fileManagerAction = fileManagerActionForPath({
    isFolder: relativePath === null || file.isNotFile,
    isSettled: file.data !== null || file.error !== null,
    canReveal: canRevealInFileManager,
  });
  // Everything preview-related keys off previewPath; a folder has no preview.
  const previewPath = isFolder ? null : relativePath;

  const projectEntriesQuery = useProjectEntriesQuery(environmentId, activeCwd, "", active);
  const projectEntries = projectEntriesQuery.data?.entries ?? [];
  useWorkspaceMutationRefresh({
    mutationId: workspaceMutationId,
    refresh: projectEntriesQuery.refresh,
    resourceKey: `file-navigation:${environmentId}:${activeCwd}`,
  });
  const workspaceKey = editorWorkspaceKey(environmentId, activeCwd);
  const navigationRequest = useEditorNavigationStore((state) => state.navigationRequest);
  const navigationLine =
    navigationRequest?.workspaceKey === workspaceKey && navigationRequest.path === relativePath
      ? navigationRequest.lineNumber
      : null;
  const navigationRequestId = navigationLine ? navigationRequest?.requestId : null;
  const effectiveRevealLine = navigationLine ?? revealLine;
  const effectiveRevealRequestId = navigationRequestId ?? revealRequestId;
  const sharedExplorerOpen = useExplorerViewStore((state) => state.open);
  // The dialog shows one file, so its explorer starts closed and is not remembered.
  const [dialogExplorerOpen, setDialogExplorerOpen] = useState(false);
  const explorerOpen = dialog ? dialogExplorerOpen : sharedExplorerOpen;
  const explorerView = useExplorerViewStore((state) => state.view);
  const selectExplorerView = useExplorerViewStore((state) => state.setView);
  const [documentActionsSlot, setDocumentActionsSlot] = useState<HTMLElement | null>(null);
  const showExplorer = shouldShowFileExplorer({
    relativePath: previewPath,
    explorerOpen,
    attachmentOpen: attachment !== undefined,
  });
  const toggleSharedExplorer = useExplorerViewStore((state) => state.toggleOpen);
  const toggleExplorer = dialog
    ? () => setDialogExplorerOpen((current) => !current)
    : toggleSharedExplorer;
  const [commitDiffPath, setCommitDiffPath] = useState<string | null>(null);
  if (explorerView !== "commit" && commitDiffPath !== null) setCommitDiffPath(null);
  // Reading markdown rendered is a preference, not a property of one file. Keeping
  // it on the panel meant a thread switch dropped it and forced source back.
  const [renderMarkdownPreferred, setRenderMarkdownPreferred] = useLocalStorage(
    dialog ? RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY : RENDER_MARKDOWN_STORAGE_KEY,
    dialog,
    Schema.Boolean,
  );
  const [renderBrowserFilePreferred, setRenderBrowserFilePreferred] = useLocalStorage(
    RENDER_BROWSER_FILE_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  const [renderTablePreferred, setRenderTablePreferred] = useLocalStorage(
    RENDER_TABLE_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  // Reveal ids restart at one per file; pair with the path so dismissal cannot swallow another file's reveal.
  const [handledReveal, setHandledReveal] = useState<{ path: string; requestId: number } | null>(
    null,
  );
  const previewRootRef = useRef<HTMLDivElement>(null);
  const symbolNavigationRequestRef = useRef(0);

  const breadcrumbRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the breadcrumb DOM so the deepest and current crumbs are in view after commit and when it narrows
  useEffect(() => {
    const breadcrumbs = breadcrumbRef.current;
    if (!breadcrumbs) return;
    const current = () =>
      breadcrumbs.querySelector<HTMLElement>("[data-current-file-crumb='true']");
    const crumbs = breadcrumbs.querySelectorAll<HTMLElement>("[data-file-crumb]");
    // Show the deepest crumb when it fits, but never at the cost of the current one.
    crumbs[crumbs.length - 1]?.scrollIntoView({ block: "nearest", inline: "end" });
    current()?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Toolbar actions that appear once the file loads narrow the breadcrumbs; only a shrink
    // that clips a current crumb the user could see scrolls, so widening keeps their place.
    let width = breadcrumbs.getBoundingClientRect().width;
    return observeResize(breadcrumbs, () => {
      const bounds = breadcrumbs.getBoundingClientRect();
      const element = current();
      const crumb = element?.getBoundingClientRect();
      if (
        crumb &&
        bounds.width < width &&
        crumb.left >= bounds.left - 1 &&
        crumb.right <= bounds.left + width + 1 &&
        crumb.right > bounds.right + 1
      ) {
        element?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      width = bounds.width;
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new path or trail re-renders the crumbs, and read access mounts them, so the current one scrolls back into view.
  }, [breadcrumbPath, breadcrumbTrail, canReadFiles]);
  const isMarkdown = previewPath ? isMarkdownPreviewFile(previewPath) : false;
  const isMermaid = previewPath !== null && /\.(mmd|mermaid)$/i.test(previewPath);
  const [renderMermaidPreferred, setRenderMermaidPreferred] = useLocalStorage(
    "t3code.renderMermaid",
    true,
    Schema.Boolean,
  );
  const tableDelimiter =
    previewPath && attachment === undefined ? filePreviewDelimiter({ name: previewPath }) : null;
  // A reveal still wins over the preference: the line only exists in the source.
  const revealHandled =
    effectiveRevealLine === null ||
    (handledReveal?.path === relativePath && handledReveal.requestId === effectiveRevealRequestId);
  const markdownRenderable = isMarkdown && (file.data?.byteLength ?? 0) <= FULL_TEXT_MAX_BYTES;
  const renderMarkdown = markdownRenderable && renderMarkdownPreferred && revealHandled;
  const renderMermaid = isMermaid && renderMermaidPreferred && revealHandled;
  const renderBrowserFile = isPdf || (isHtml && renderBrowserFilePreferred && revealHandled);
  const renderTable = tableDelimiter !== null && renderTablePreferred && revealHandled;
  const renderedMode = isMermaid
    ? ("mermaid" as const)
    : isMarkdown
      ? ("markdown" as const)
      : tableDelimiter
        ? ("table" as const)
        : isHtml
          ? ("html" as const)
          : null;
  // Document and binary file previews render their own actions, including the rendered toggle.
  const rendersDocumentPreview =
    !isMedia && !renderBrowserFile && (isDocument || file.readError?.failure === "binary_file");
  const canToggleRendered =
    previewPath !== null &&
    attachment === undefined &&
    renderedMode !== null &&
    // HTML keeps it: it swaps in the browser preview, which the document preview cannot.
    (isHtml || !rendersDocumentPreview) &&
    (!isMarkdown || markdownRenderable);
  const showsRawText =
    previewPath !== null &&
    !isMedia &&
    file.data !== null &&
    !(isMarkdown && renderMarkdown) &&
    !renderMermaid &&
    !(tableDelimiter && renderTable) &&
    !renderBrowserFile &&
    !isDocument;
  const mayOpenEditor =
    previewPath !== null &&
    !isHostFile &&
    canWriteFiles &&
    file.error === null &&
    !file.data?.truncated &&
    !file.data?.readOnly &&
    !isMedia &&
    !isDocument &&
    !renderBrowserFile &&
    !renderMermaid &&
    !(isMarkdown && renderMarkdown) &&
    !(tableDelimiter && renderTable);
  const copyableContents =
    previewPath !== null &&
    !isMedia &&
    !isDocument &&
    !isPdf &&
    file.data &&
    !file.data.truncated &&
    file.data.contents.length > 0
      ? file.data.contents
      : null;
  const showsLargeText =
    previewPath !== null &&
    attachment === undefined &&
    !isMedia &&
    !renderBrowserFile &&
    !isDocument &&
    !renderMermaid &&
    file.data?.truncated === true;
  const copyLargeText = useRef<(() => Promise<string>) | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const { copyToClipboard, isCopied: hasCopied } = useCopyToClipboard<string>({
    target: namedClipboardTarget(previewPath ?? ""),
    onCopy: setCopiedPath,
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Could not copy file`,
        description: thrownErrorMessage(error, m) ?? error.message,
      }),
  });
  const isCopied = hasCopied && copiedPath === previewPath;
  const contentFocusRef = useRef<HTMLDivElement>(null);
  const fileEditorRef = useRef<FileEditor | null>(null);
  const focusEditorFromContent = () => {
    const editor = fileEditorRef.current;
    const content = contentFocusRef.current;
    if (!editor || content === null || content.ownerDocument.activeElement !== content) return;
    // Without a caret the editor focuses with no selection, so no caret shows and typing
    // lands on whatever the browser selection held.
    const hasCaret = Boolean(editor.getViewState().selections?.length);
    editor.focus(
      hasCaret
        ? { preventScroll: true }
        : { preventScroll: true, lineNumber: revealLine ?? "first-visible" },
    );
  };
  const handleEditorChange = (editor: FileEditor | null) => {
    fileEditorRef.current = editor;
    focusEditorFromContent();
  };
  const handleEditorChangeStable = useStableCallback(handleEditorChange);
  const focusEditorOnTreeRowClickOrEnter = (event: {
    nativeEvent: Event;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
  }) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.nativeEvent
      .composedPath()
      .find((node): node is Element => node instanceof Element && node.matches("[data-item-path]"));
    const path = row?.getAttribute("data-item-path");
    if (!path || path.endsWith("/")) return;
    requestWorkspaceFocus(
      { area: "panel", selector: "[data-file-content-focus]" },
      row?.ownerDocument,
    );
  };
  const rendered = isMermaid
    ? renderMermaid
    : isMarkdown
      ? renderMarkdown
      : tableDelimiter
        ? renderTable
        : renderBrowserFile;
  const setRenderedPreferred = isMermaid
    ? setRenderMermaidPreferred
    : isMarkdown
      ? setRenderMarkdownPreferred
      : tableDelimiter
        ? setRenderTablePreferred
        : setRenderBrowserFilePreferred;
  const openMarkdownPreview = (path: string, workspaceRoot: string) => {
    setRenderMarkdownPreferred(true);
    onOpenFile(path, workspaceRoot);
  };
  const canOpenInBrowser =
    canOperatePreview &&
    previewPath !== null &&
    attachment === undefined &&
    !isVideo &&
    previewAvailable &&
    isBrowserPreviewFile(previewPath);
  // Navigating up preserves the file tab; retain the trail's path spelling to find its folder tab.
  const navigateToFolder = (crumbPath: string) => {
    const path =
      breadcrumbTrail !== null && breadcrumbPathOf(breadcrumbTrail) === crumbPath
        ? breadcrumbTrail
        : crumbPath;
    if (onNavigateFolder) {
      onNavigateFolder(
        path,
        retainedBreadcrumbTrail(breadcrumbTrail ?? undefined, path),
        !isFolder,
        activeCwd,
      );
    } else {
      onOpenFile(path || ".", activeCwd);
    }
  };
  const absolutePath =
    relativePath && attachment === undefined
      ? resolvePathLinkTarget(relativePath, activeCwd)
      : null;
  const downloadFile = useFileDownload(environmentId);
  // PDFs, large text, and binary or document files render their own Save button.
  const rendersOwnSave = isPdf || showsLargeText || rendersDocumentPreview;
  const handleSave =
    downloadFile && previewPath !== null && absolutePath !== null && !rendersOwnSave
      ? () => downloadFile(activeCwd, absolutePath)
      : null;
  const positionKey = useContext(PreviewPositionKey);
  const fileLineReveal = useFileLineReveal(
    relativePath,
    positionKey,
    effectiveRevealLine,
    effectiveRevealRequestId,
  );
  const [symbolChoices, setSymbolChoices] = useState<{
    readonly symbol: string;
    readonly mode: "definitions" | "usages";
    readonly matches: ReadonlyArray<ProjectCodeSearchMatch>;
    readonly origin: EditorLocation | null;
  } | null>(null);
  const canGoBack = useEditorNavigationStore((state) =>
    historyCanGoBack(state, environmentId, activeCwd),
  );
  const canGoForward = useEditorNavigationStore((state) =>
    historyCanGoForward(state, environmentId, activeCwd),
  );
  // Mounting the file read under the workspace mutation id refetches it after each mutation.
  useAtomMount(
    active &&
      canReadFiles &&
      attachment === undefined &&
      relativePath !== null &&
      (isFolder || (!isMedia && !isPdf && !isDocument)) &&
      !selectedFilePending
      ? revisionedQuery(
          getProjectFileQueryAtom(environmentId, activeCwd, relativePath),
          workspaceMutationId,
        )
      : NO_FILE_REVISION_ATOM,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Record the active editor location in the shared navigation store.
  useEffect(() => {
    if (!active || !relativePath) return;
    const store = useEditorNavigationStore.getState();
    store.recordRecentFile(environmentId, activeCwd, relativePath);
    store.recordActiveLocation(environmentId, activeCwd, { path: relativePath });
  }, [active, activeCwd, environmentId, relativePath]);

  const pendingNavigationPath =
    navigationRequest?.workspaceKey === workspaceKey ? navigationRequest.path : null;
  const pendingNavigationRequestId =
    navigationRequest?.workspaceKey === workspaceKey ? navigationRequest.requestId : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Consume external navigation requests after the owning file surface mounts.
  useEffect(() => {
    if (!active || !pendingNavigationPath || pendingNavigationRequestId === null) return;
    const claimed = useEditorNavigationStore
      .getState()
      .claimNavigationRequest(pendingNavigationRequestId);
    if (claimed && pendingNavigationPath !== relativePath) {
      onOpenFile(pendingNavigationPath, activeCwd);
    }
  }, [
    active,
    activeCwd,
    onOpenFile,
    pendingNavigationPath,
    pendingNavigationRequestId,
    relativePath,
  ]);

  const goBack = useCallback(() => {
    useEditorNavigationStore.getState().goBack(environmentId, activeCwd);
  }, [activeCwd, environmentId]);
  const goForward = useCallback(() => {
    useEditorNavigationStore.getState().goForward(environmentId, activeCwd);
  }, [activeCwd, environmentId]);

  const navigateToLineInCurrentFile = useCallback(
    (lineNumber: number) => {
      if (!relativePath) return;
      useEditorNavigationStore
        .getState()
        .navigateTo(environmentId, activeCwd, { path: relativePath, lineNumber });
    },
    [activeCwd, environmentId, relativePath],
  );

  const openNavigationTarget = useCallback(
    (match: ProjectCodeSearchMatch, from?: EditorLocation | null) => {
      useEditorNavigationStore
        .getState()
        .navigateTo(
          environmentId,
          activeCwd,
          { path: match.path, lineNumber: match.lineNumber, column: match.column },
          from ?? undefined,
        );
    },
    [activeCwd, environmentId],
  );

  const handleTokenNavigation = useCallback(
    (token: TokenEventBase, event: MouseEvent) => {
      if (!event.metaKey || !relativePath) return;
      const symbol = extractNavigationSymbol(token.tokenText);
      if (!symbol) return;
      event.preventDefault();
      event.stopPropagation();
      const origin: EditorLocation = {
        path: relativePath,
        lineNumber: token.lineNumber,
        column: 0,
      };
      const requestId = ++symbolNavigationRequestRef.current;
      void searchCode({
        environmentId,
        input: { cwd: activeCwd, query: symbol, scope: "navigation", limit: 120 },
      })
        .then((result) => {
          if (requestId !== symbolNavigationRequestRef.current) return;
          if (result._tag !== "Success") throw squashAtomCommandFailure(result);
          const sourceMatch = result.value.matches.find(
            (match) => match.path === relativePath && match.lineNumber === token.lineNumber,
          );
          const mode = sourceMatch?.isDefinition ? "usages" : "definitions";
          let matches = result.value.matches.filter((match) =>
            mode === "usages" ? !match.isDefinition : match.isDefinition,
          );
          matches = matches.filter(
            (match) => !(match.path === relativePath && match.lineNumber === token.lineNumber),
          );
          if (matches.length === 0 && mode === "definitions") {
            matches = result.value.matches.filter(
              (match) => !(match.path === relativePath && match.lineNumber === token.lineNumber),
            );
          }
          matches = matches.toSorted(
            (left, right) =>
              Number(left.path !== relativePath) - Number(right.path !== relativePath) ||
              left.path.localeCompare(right.path) ||
              left.lineNumber - right.lineNumber,
          );
          if (matches.length === 1) openNavigationTarget(matches[0]!, origin);
          else if (matches.length > 1) setSymbolChoices({ symbol, mode, matches, origin });
          else toastManager.add({ type: "info", title: `No ${mode} found`, description: symbol });
        })
        .catch((error) => {
          toastManager.add({
            type: "error",
            title: "Code navigation failed",
            description: error instanceof Error ? error.message : "Unable to search this symbol.",
          });
        });
    },
    [activeCwd, environmentId, openNavigationTarget, relativePath, searchCode],
  );

  const handleOpenInBrowser = useCallback(() => {
    if (!canReadFiles || !canOperatePreview || !absolutePath || !environmentHttpBaseUrl) return;
    void (async () => {
      const result = await openFileInPreview({
        threadRef,
        filePath: absolutePath,
        workspaceRoot: cwd,
        httpBaseUrl: environmentHttpBaseUrl,
        createAssetUrl,
        openPreview,
      });
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
        return;
      }
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Unable to open file in browser`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    })();
  }, [
    absolutePath,
    canReadFiles,
    canOperatePreview,
    createAssetUrl,
    cwd,
    environmentHttpBaseUrl,
    gt,
    m,
    openPreview,
    threadRef,
  ]);

  if (attachment === undefined && !canReadFiles) {
    if (fileAccess.isPending) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <T>Checking file access...</T>
        </div>
      );
    }
    return (
      <div className="p-4 text-sm text-muted-foreground">
        {fileAccess.error ?? gt`This connection cannot read host files.`}
      </div>
    );
  }

  const showsHeader = breadcrumbPath !== null && breadcrumbTrail !== null;
  // Kept paths belong to the panel's own root, not to another project directory with the same path.
  const keptDocuments =
    attachment === undefined && activeCwd === cwd ? (keptDocumentPaths ?? []) : [];
  const showsKeptDocument = previewPath !== null && keptDocuments.includes(previewPath);
  const showsPreviewSurface = previewPath !== null || !showExplorer;
  const refreshSelectedFile = () => {
    if (!isDocument && !isPdf && !isMedia) file.refresh();
    setFileRefreshRevision((value) => value + 1);
  };
  const previewSurface = (
    <div
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        keptDocuments.length > 0 && "relative",
      )}
    >
      {keptDocuments.map((path) => {
        const shown = path === previewPath && commitDiffPath === null;
        return (
          <KeptWorkspaceDocument
            key={path}
            shown={shown}
            workspaceMutationId={workspaceMutationId}
            refreshRevision={fileRefreshRevision}
          >
            {(revision) => (
              <WorkspaceDocumentPreview
                key={`${environmentId}:${threadRef.threadId}:${resolvePathLinkTarget(path, activeCwd)}`}
                environmentId={environmentId}
                threadRef={threadRef}
                draft={draft}
                document
                sourceOnly={false}
                absolutePath={resolvePathLinkTarget(path, activeCwd)}
                workspaceRoot={activeCwd}
                name={path.split(/[\\/]/).at(-1) || path}
                workspaceMutationId={revision.workspaceMutationId}
                refreshRevision={revision.refreshRevision}
                // Only the shown document draws its actions in the panel's header.
                actionsTarget={showsHeader ? (shown ? documentActionsSlot : null) : undefined}
              />
            )}
          </KeptWorkspaceDocument>
        );
      })}
      {mayOpenEditor ? (
        <div
          ref={contentFocusRef}
          tabIndex={-1}
          data-workspace-focus-default
          data-file-content-focus
          aria-label={gt`File contents`}
          className="sr-only"
          onFocus={() => queueMicrotask(focusEditorFromContent)}
        />
      ) : null}
      {sibling && !commitDiffPath ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 bg-info/8 px-3 py-1.5 text-xs text-foreground dark:bg-info/16">
          <span className="min-w-0">
            Not in this checkout. Showing it from{" "}
            <span className="font-medium">{siblingWorktreeLabel(sibling)}</span>.
          </span>
          {siblings.locations
            .filter((location) => location !== sibling)
            .map((location) => (
              <Button
                key={location.absolutePath}
                size="xs"
                variant="outline"
                onClick={() => setChosenSibling({ key: missingKey, path: location.absolutePath })}
              >
                {siblingWorktreeLabel(location)}
              </Button>
            ))}
        </div>
      ) : null}
      {commitDiffPath ? (
        <>
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/60 px-3">
            <span className="min-w-0 flex-1 truncate text-xs font-medium">{commitDiffPath}</span>
            <button
              type="button"
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="Close diff"
              onClick={() => setCommitDiffPath(null)}
            >
              <X className="size-3.5" />
            </button>
          </div>
          <CommitFileDiffView
            environmentId={environmentId}
            cwd={activeCwd}
            path={commitDiffPath}
            composerDraftTarget={composerDraftTarget}
            workspaceMutationId={workspaceMutationId}
          />
        </>
      ) : isFolder || showsKeptDocument ? null : relativePath && attachment ? (
        <AttachmentFilePreview
          key={`${environmentId}:${attachment.id}`}
          name={attachment.name}
          mimeType={attachment.mimeType}
          sizeBytes={attachment.sizeBytes}
          asset={{ environmentId, attachmentId: attachment.id }}
          htmlRender={attachment.htmlRender === true}
          onAttachFile={onAttachFile}
          threadRef={threadRef}
        />
      ) : relativePath && isAudio && absolutePath ? (
        <WorkspaceAudioPreview
          key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}
          environmentId={environmentId}
          threadRef={threadRef}
          draft={draft}
          absolutePath={absolutePath}
          workspaceRoot={activeCwd}
          name={relativePath}
          workspaceMutationId={withRefreshRevision(
            file.data?.revision ?? workspaceMutationId,
            fileRefreshRevision,
          )}
        />
      ) : relativePath && isVideo && absolutePath ? (
        <WorkspaceVideoPreview
          key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}
          environmentId={environmentId}
          threadRef={threadRef}
          draft={draft}
          absolutePath={absolutePath}
          workspaceRoot={activeCwd}
          name={relativePath}
          workspaceMutationId={withRefreshRevision(
            file.data?.revision ?? workspaceMutationId,
            fileRefreshRevision,
          )}
        />
      ) : relativePath && isImage && absolutePath ? (
        <WorkspaceImagePreview
          key={absolutePath}
          environmentId={environmentId}
          threadRef={threadRef}
          draft={draft}
          absolutePath={absolutePath}
          workspaceRoot={activeCwd}
          alt={relativePath}
          workspaceMutationId={file.data?.revision ?? workspaceMutationId}
          refreshRevision={fileRefreshRevision}
        />
      ) : relativePath && !isMedia && renderBrowserFile && absolutePath ? (
        <WorkspaceBrowserPreview
          key={absolutePath}
          environmentId={environmentId}
          threadRef={threadRef}
          draft={draft}
          absolutePath={absolutePath}
          workspaceRoot={activeCwd}
          title={relativePath}
          workspaceMutationId={file.data?.revision ?? workspaceMutationId}
          refreshRevision={fileRefreshRevision}
        />
      ) : relativePath && missing && siblings.isPending ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
          <LoaderCircle className="size-5 animate-spin" />
        </div>
      ) : relativePath && absolutePath && showsLargeText ? (
        <WorkspaceLargeTextPreview
          key={`${threadRef.threadId}:${absolutePath}:${renderTable}:${renderMarkdown}:${fileRefreshRevision}`}
          environmentId={environmentId}
          threadRef={threadRef}
          absolutePath={absolutePath}
          draftCwd={draft ? activeCwd : null}
          name={relativePath}
          delimiter={renderTable ? tableDelimiter : null}
          markdownCwd={renderMarkdown ? activeCwd : null}
          copyContents={copyLargeText}
          preview={file.data?.contents ?? ""}
          sizeBytes={file.data?.byteLength ?? 0}
          onPostRender={(complete) => fileLineReveal("codeView", complete)}
          workspaceMutationId={workspaceMutationId}
          refreshRevision={fileRefreshRevision}
          revealLine={effectiveRevealLine}
          revealRequestId={effectiveRevealRequestId}
          wordWrap={wordWrap}
          onQuoteSelection={(selection) => quoteReadOnlySelection(relativePath, selection)}
        />
      ) : relativePath &&
        absolutePath &&
        (isDocument || file.readError?.failure === "binary_file") ? (
        <WorkspaceDocumentPreview
          key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}
          environmentId={environmentId}
          threadRef={threadRef}
          draft={draft}
          document={isDocument}
          // The panel's toggle already chose source over its own browser preview.
          sourceOnly={isHtml}
          absolutePath={absolutePath}
          workspaceRoot={activeCwd}
          name={relativePath.split(/[\\/]/).at(-1) || relativePath}
          workspaceMutationId={file.data?.revision ?? workspaceMutationId}
          refreshRevision={fileRefreshRevision}
          actionsTarget={showsHeader ? documentActionsSlot : undefined}
        />
      ) : relativePath && file.error && file.data === null ? (
        <div
          role="alert"
          className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-auto"
        >
          <div className="my-auto flex shrink-0 flex-col gap-3 px-6 py-6 text-center text-xs leading-relaxed">
            <p className="text-destructive">
              {file.readError ? filePreviewReadErrorMessage(file.readError, m) : file.error}
            </p>
            {missing && !siblings.isPending ? (
              <p className="text-muted-foreground">
                <T>No other worktree of this repository has it either.</T>
              </p>
            ) : null}
            {attemptedPath ? (
              <p className="text-muted-foreground">
                <T>
                  Attempted path
                  <code className="block break-all font-mono text-foreground select-all">
                    <Var>{attemptedPath}</Var>
                  </code>
                </T>
              </p>
            ) : null}
            {!isHostFile ? (
              <p className="text-muted-foreground">
                <T>
                  Workspace folder:{" "}
                  <code className="break-all font-mono select-all">
                    <Var>{file.readError?.cwd ?? activeCwd}</Var>
                  </code>
                  . Check the link's path or locate the file in Files.
                </T>
              </p>
            ) : null}
          </div>
        </div>
      ) : relativePath && file.data === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
          <Spinner size="lg" />
        </div>
      ) : relativePath && file.data ? (
        renderMermaid ? (
          <Suspense fallback={<FileSurfaceLoading />}>
            <MermaidFilePreview text={file.data.contents} />
          </Suspense>
        ) : isMarkdown && renderMarkdown ? (
          <RenderedMarkdownSurface
            key={`${activeCwd}:${relativePath}`}
            environmentId={environmentId}
            cwd={activeCwd}
            relativePath={relativePath}
            threadRef={threadRef}
            contents={file.data.contents}
            // A refresh re-mints embedded images too; their cached URLs keep the old bytes.
            workspaceMutationId={withRefreshRevision(workspaceMutationId, fileRefreshRevision)}
            readOnly={
              file.data.truncated || file.data.readOnly === true || isHostFile || !canWriteFiles
            }
            onPendingChange={handlePendingChange}
          />
        ) : tableDelimiter && renderTable ? (
          <DelimitedTablePreview
            key={`${threadRef.threadId}:${relativePath}`}
            name={relativePath}
            text={file.data.contents}
            truncated={file.data.truncated}
            delimiter={tableDelimiter}
          />
        ) : file.data.truncated || file.data.readOnly === true || isHostFile || !canWriteFiles ? (
          <WorkspaceSourcePreview
            key={`${threadRef.threadId}:${activeCwd}:${relativePath}`}
            cwd={activeCwd}
            name={relativePath}
            text={file.data.contents}
            onPostRender={fileLineReveal("codeView")}
            wordWrap={wordWrap}
            onQuoteSelection={(selection) => quoteReadOnlySelection(relativePath, selection)}
          />
        ) : (
          <DiffWorkerPoolProvider>
            <EditableFileSurface
              projectId={projectId}
              key={`${environmentId}:${activeCwd}:${relativePath}:${resolvedTheme}`}
              environmentId={environmentId}
              cwd={activeCwd}
              relativePath={relativePath}
              composerDraftTarget={composerDraftTarget}
              contents={file.data.contents}
              resolvedTheme={resolvedTheme}
              revealRequestId={effectiveRevealRequestId}
              wordWrap={wordWrap}
              onPostRender={fileLineReveal("virtualizer")}
              onTokenNavigation={handleTokenNavigation}
              onPendingChange={handlePendingChange}
              onEditorChange={handleEditorChangeStable}
            />
          </DiffWorkerPoolProvider>
        )
      ) : null}
    </div>
  );
  return (
    <div
      ref={previewRootRef}
      onClick={focusEditorOnTreeRowClickOrEnter}
      onKeyDown={(event) => {
        if (event.key === "Enter") focusEditorOnTreeRowClickOrEnter(event);
      }}
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {active && (
        <EditorNavigationDialog
          environmentId={environmentId}
          cwd={activeCwd}
          projectName={projectName}
          entries={projectEntries}
          onOpenFile={(path) => onOpenFile(path, activeCwd)}
          onToggleExplorer={toggleExplorer}
          onRefreshFiles={projectEntriesQuery.refresh}
        />
      )}
      <SymbolNavigationDialog
        open={symbolChoices !== null}
        symbol={symbolChoices?.symbol ?? ""}
        mode={symbolChoices?.mode ?? "definitions"}
        matches={symbolChoices?.matches ?? []}
        onOpenChange={(open) => {
          if (!open) setSymbolChoices(null);
        }}
        onSelect={(match) => openNavigationTarget(match, symbolChoices?.origin)}
      />
      {breadcrumbPath !== null && breadcrumbTrail !== null ? (
        <div className={FILE_SURFACE_SUBHEADER_CLASS} data-surface-subheader>
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                    aria-label="Go back to previous location"
                    disabled={!canGoBack}
                    onClick={goBack}
                  />
                }
              >
                <ArrowLeft className="size-4" />
              </TooltipTrigger>
              <TooltipPopup>Back</TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                    aria-label="Go forward to next location"
                    disabled={!canGoForward}
                    onClick={goForward}
                  />
                }
              >
                <ArrowRight className="size-4" />
              </TooltipTrigger>
              <TooltipPopup>Forward</TooltipPopup>
            </Tooltip>
          </div>
          <ScrollArea
            radius="none"
            ref={breadcrumbRef}
            hideScrollbars
            scrollFade
            className="min-w-0 flex-1"
            data-file-breadcrumbs
          >
            <div className="flex h-full w-max min-w-full items-center text-xs">
              <FileBreadcrumbs
                environmentId={environmentId}
                cwd={activeCwd}
                relativePath={breadcrumbPath}
                trail={breadcrumbTrail}
                onNavigateFolder={navigateToFolder}
                projectName={projectName}
                onOpenFile={(path) => onOpenFile(path, activeCwd)}
                workspaceMutationId={active ? workspaceMutationId : null}
              />
            </div>
          </ScrollArea>
          {absolutePath &&
          (environmentId === primaryEnvironmentId ||
            environmentId === hostEnvironmentId ||
            remoteOpenState.mode !== "local-exec") ? (
            <OpenInPicker
              environmentId={environmentId}
              openFavoriteEditorShortcutLabel={shortcutLabelForCommand(
                keybindings,
                "editor.openFavorite",
              )}
              availableEditors={availableEditors}
              enableShortcut={openInShortcutEnabled}
              openInCwd={absolutePath}
              openInCwdIsFile={file.isFile}
              compact
              fileManagerAction={fileManagerAction}
            />
          ) : null}
          {showsRawText ? (
            <FileSurfaceAction
              label={wordWrap ? gt`Disable word wrap` : gt`Enable word wrap`}
              pressed={wordWrap}
              onPress={() => setWordWrapOverride(!wordWrap)}
            >
              <WrapTextIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {canToggleRendered && renderedMode ? (
            <FileSurfaceAction
              label={renderedToggleLabel(renderedMode, rendered, m)}
              pressed={rendered}
              onPress={() => {
                const pressed = !rendered;
                setRenderedPreferred(pressed);
                setHandledReveal(
                  pressed && relativePath !== null
                    ? { path: relativePath, requestId: revealRequestId }
                    : null,
                );
                // The local flag resets on remount; settle the stored reveal so the choice sticks.
                if (pressed && !dialog && requestedPath !== null && attachment === undefined) {
                  useRightPanelStore
                    .getState()
                    .settleFileReveal(threadRef, requestedPath, revealRequestId, activeCwd);
                }
              }}
            >
              {rendered ? (
                <Code2Icon className="size-3.5" />
              ) : renderedMode === "table" ? (
                <Table2Icon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </FileSurfaceAction>
          ) : null}
          {copyableContents !== null && previewPath !== null ? (
            <FileSurfaceAction
              label={isCopied ? gt`Copied` : gt`Copy contents`}
              onPress={() => copyToClipboard(copyableContents, previewPath)}
            >
              {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            </FileSurfaceAction>
          ) : null}
          {showsLargeText && absolutePath && relativePath ? (
            <LargeFileActions
              environmentId={environmentId}
              threadRef={threadRef}
              absolutePath={absolutePath}
              draftCwd={draft ? cwd : null}
              name={relativePath}
              copyContents={copyLargeText}
            />
          ) : null}
          {canOpenInBrowser ? (
            <FileSurfaceAction
              label={gt`Open file in preview browser`}
              onPress={handleOpenInBrowser}
            >
              <Globe2 className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {handleSave ? (
            <FileSurfaceAction label={gt`Save file`} onPress={handleSave}>
              <DownloadIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {/* Document previews render their actions here instead of a second header row. */}
          <div ref={setDocumentActionsSlot} className="contents" />
          {!isHostFile && previewPath !== null ? (
            <FileSurfaceAction
              label={explorerOpen ? gt`Hide file explorer` : gt`Show file explorer`}
              pressed={explorerOpen}
              onPress={toggleExplorer}
            >
              <FolderTree className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
        </div>
      ) : null}
      {relativePath && !attachment && !isHostFile && !canWriteFiles && !fileAccess.isPending ? (
        <div className="shrink-0 border-b px-3 py-1.5 text-2xs text-muted-foreground">
          <T>Read-only connection. Unsaved edits are kept until write access returns.</T>
        </div>
      ) : null}
      {relativePath && file.changedOnDisk ? (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs"
        >
          <span className="min-w-48 flex-1 text-muted-foreground">
            <T>The file changed on disk while you were editing. Saving replaces that change.</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={!canWriteFiles || file.isOverwriting}
            onClick={() =>
              saveOverChangedFile(
                { environmentId, cwd: activeCwd, relativePath },
                handlePendingChange,
              )
            }
          >
            <T>Save</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={file.isOverwriting}
            onClick={() => {
              dropFileDraft({ environmentId, cwd: activeCwd, relativePath });
              handlePendingChange(relativePath, false);
              file.refresh();
            }}
          >
            <T>Load the file and drop my changes</T>
          </Button>
        </div>
      ) : null}
      {previewPath &&
      attachment === undefined &&
      !isMedia &&
      !renderBrowserFile &&
      file.data?.truncated &&
      renderMermaid ? (
        <div className="shrink-0 border-b border-warning/20 bg-warning-surface px-3 py-1.5 text-2xs text-warning-foreground">
          {gt`${plural(
            { count: file.data.byteLength },
            {
              one: part`Preview limited to the first 1 MB of a ${{ formatted: sizeFormat.format(file.data.byteLength) }} byte file.`,
              other: part`Preview limited to the first 1 MB of a ${{ formatted: sizeFormat.format(file.data.byteLength) }} byte file.`,
            },
          )}`}
        </div>
      ) : null}
      <ResizableColumns
        className="min-h-0 flex-1 overflow-hidden"
        storageKey="t3code.fileExplorerTreeRatio"
        defaultRatio={0.72}
        firstMinPx={280}
        secondMinPx={192}
        separatorLabel="Resize files tree"
        visible={!showExplorer ? "first" : previewPath ? "both" : "second"}
        // Kept documents need a laid-out box while the explorer has the panel.
        first={showsPreviewSurface || keptDocuments.length > 0 ? previewSurface : null}
        second={
          !showExplorer ? null : previewPath ? (
            <aside className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
              <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-1.5">
                {(["files", "structure", "commit"] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    className={cn(
                      "h-6 flex-1 rounded text-xs font-medium capitalize",
                      explorerView === view
                        ? "bg-accent text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                    onClick={() => selectExplorerView(view)}
                  >
                    {view}
                  </button>
                ))}
              </div>
              {explorerView === "commit" ? (
                <GitChangesPanel
                  environmentId={environmentId}
                  cwd={activeCwd}
                  threadRef={threadRef}
                  selectedPath={commitDiffPath}
                  onShowDiff={setCommitDiffPath}
                  workspaceMutationId={workspaceMutationId}
                />
              ) : explorerView === "structure" ? (
                <FileStructurePanel
                  relativePath={relativePath}
                  contents={file.data?.contents ?? null}
                  loading={file.data === null}
                  onNavigate={navigateToLineInCurrentFile}
                />
              ) : (
                <MultiRootFileBrowser
                  active={active}
                  environmentId={environmentId}
                  roots={roots}
                  threadRef={threadRef}
                  projectName={projectName}
                  revealRequestId={effectiveRevealRequestId}
                  selectedCwd={activeCwd}
                  selectedPath={relativePath}
                  onOpenFile={onOpenFile}
                  onOpenFilePreview={openMarkdownPreview}
                  onRefreshSelectedFile={refreshSelectedFile}
                  workspaceMutationId={workspaceMutationId}
                />
              )}
            </aside>
          ) : (
            <aside className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
              {hostFolderPath !== null ? (
                <FileBrowserPanel
                  key={`${environmentId}:${hostFolderPath}`}
                  active={active}
                  environmentId={environmentId}
                  cwd={hostFolderPath}
                  projectName={hostFolderPath}
                  hostFolder
                  selectedPath={trailChildOf(hostFolderPath, breadcrumbTrail ?? hostFolderPath)}
                  selectedPathRevealId={revealRequestId}
                  onOpenFile={(path, tabMode) => onOpenFile(path, activeCwd, tabMode)}
                  onOpenFilePreview={(path) => openMarkdownPreview(path, activeCwd)}
                  workspaceMutationId={workspaceMutationId}
                  answersPanelFind
                />
              ) : (
                <MultiRootFileBrowser
                  active={active}
                  environmentId={environmentId}
                  roots={roots}
                  threadRef={threadRef}
                  projectName={projectName}
                  revealRequestId={revealRequestId}
                  selectedCwd={activeCwd}
                  selectedPath={relativePath}
                  workspaceMutationId={workspaceMutationId}
                  answersPanelFind
                  onOpenFile={(path, rootPath, tabMode) => {
                    setSelectedRootCwd(rootPath);
                    onOpenFile(path, rootPath, tabMode);
                  }}
                  onOpenFilePreview={(path, rootPath) => {
                    setSelectedRootCwd(rootPath);
                    openMarkdownPreview(path, rootPath);
                  }}
                />
              )}
            </aside>
          )
        }
      />
    </div>
  );
}

// A draft has no thread yet, so its download is scoped to the draft's workspace instead.
function largeFileResource(
  threadRef: ScopedThreadRef,
  absolutePath: string,
  draftCwd: string | null,
): AssetResource {
  return draftCwd === null
    ? {
        _tag: "media-file",
        threadId: threadRef.threadId,
        path: absolutePath,
        disposition: "attachment",
      }
    : {
        _tag: "draft-workspace-file",
        cwd: draftCwd,
        path: absolutePath,
        disposition: "attachment",
      };
}

/** Copy and save for a file past the 1 MB preview, which the panel holds only in its viewer. */
function LargeFileActions(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  absolutePath: string;
  draftCwd: string | null;
  name: string;
  copyContents: RefObject<(() => Promise<string>) | null>;
}) {
  const m = useMessages();
  const gt = useGT();
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const { copyToClipboard, isCopied: hasCopied } = useCopyToClipboard<string>({
    target: namedClipboardTarget(props.name),
    onCopy: setCopiedPath,
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Could not copy file`,
        description: thrownErrorMessage(error, m) ?? error.message,
      }),
  });
  const isCopied = hasCopied && copiedPath === props.absolutePath;
  const [saving, setSaving] = useState(false);
  const refreshAssetUrl = useAssetUrlRefresh(
    props.environmentId,
    largeFileResource(props.threadRef, props.absolutePath, props.draftCwd),
  );
  const showError = (cause: unknown) => {
    toastManager.add({
      type: "error",
      title: gt`Could not read file`,
      description: thrownErrorMessage(cause, m) ?? gt`Try again.`,
    });
  };
  return (
    <>
      <FileSurfaceAction
        label={isCopied ? gt`Copied` : gt`Copy contents`}
        onPress={() => {
          const copy = props.copyContents.current;
          if (!copy) return;
          const path = props.absolutePath;
          void copy()
            .then((text) => copyToClipboard(text, path))
            .catch(showError);
        }}
      >
        {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </FileSurfaceAction>
      <FileSurfaceAction
        label={saving ? gt`Preparing file…` : gt`Save file`}
        disabled={saving}
        onPress={() => {
          setSaving(true);
          void (async () => {
            const url = await refreshAssetUrl();
            if (!url) throw new Error(gt`Reconnect to the environment and try again.`);
            const response = await fetch(url);
            if (!response.ok) throw new Error(gt`The file could not be loaded. Try again.`);
            const downloadUrl = URL.createObjectURL(await response.blob());
            setTimeout(() => URL.revokeObjectURL(downloadUrl), 30_000);
            const anchor = document.createElement("a");
            anchor.href = downloadUrl;
            anchor.download = props.name.split(/[\\/]/).at(-1) || props.name;
            anchor.click();
          })()
            .catch(showError)
            .finally(() => setSaving(false));
        }}
      >
        <DownloadIcon className="size-3.5" />
      </FileSurfaceAction>
    </>
  );
}

export function WorkspaceLargeTextPreview(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  absolutePath: string;
  /** The draft's workspace while the thread does not exist yet. */
  draftCwd: string | null;
  name: string;
  delimiter: "," | "\t" | null;
  /** Renders the file as Markdown resolving links against this workspace; null shows source. */
  markdownCwd: string | null;
  copyContents: RefObject<(() => Promise<string>) | null>;
  /** The first megabyte already read, shown until the whole file arrives. */
  preview: string;
  sizeBytes: number;
  onPostRender?: ComponentProps<typeof LargeFilePreview>["onPostRender"];
  workspaceMutationId: string | null;
  refreshRevision?: number;
  revealLine: number | null;
  revealRequestId: number;
  wordWrap: boolean;
  onQuoteSelection?: (selection: ReadOnlySourceQuoteSelection) => void;
}) {
  const m = useMessages();
  const isLocalFile = useAtomValue(clientHostEnvironmentAtom(props.environmentId));
  const resource = largeFileResource(props.threadRef, props.absolutePath, props.draftCwd);
  const gt = useGT();
  const [revision, setRevision] = useState(0);
  const showError = (cause: unknown) => {
    toastManager.add({
      type: "error",
      title: gt`Could not read file`,
      description: thrownErrorMessage(cause, m) ?? gt`Try again.`,
    });
  };
  // Each workspace mutation or manual refresh re-mints the file's URL and its embedded images' URLs.
  const assetRevision = withRefreshRevision(props.workspaceMutationId, props.refreshRevision ?? 0);
  const { assetUrl, reconnects } = useOpenAssetUrlState(
    props.environmentId,
    resource,
    assetRevision,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const contentRevision = JSON.stringify([
    props.environmentId,
    resource,
    assetUrl._tag === "Success" ? (assetUrl.fileRevision ?? props.workspaceMutationId) : null,
    revision,
    props.refreshRevision ?? 0,
  ]);
  const [loaded, setLoaded] = useState<{
    revision: string;
    url: string;
    reconnects: number;
  } | null>(null);
  const [finishedUrl, setFinishedUrl] = useState<string | null>(null);
  if (
    assetUrl._tag === "Success" &&
    !assetUrl.waiting &&
    (loaded?.revision !== contentRevision ||
      (loaded.reconnects !== reconnects && loaded.url !== finishedUrl))
  ) {
    setLoaded({ revision: contentRevision, url: assetUrl.url, reconnects });
  }
  if (assetUrl._tag === "Failure")
    return (
      <FileSurfaceFailure
        message={gt`Unable to load file preview.`}
        onRetry={() => {
          setRevision((value) => value + 1);
          void refreshAssetUrl().catch(showError);
        }}
      />
    );
  if (assetUrl._tag !== "Success" || loaded === null) return <FileSurfaceLoading />;
  // An unchanged file keeps its URL through a reconnect, so the count is what loads it again.
  const src = `${loaded.url}${loaded.url.includes("?") ? "&" : "?"}revision=${encodeURIComponent(`${loaded.revision}:${loaded.reconnects}`)}`;
  const retry = () => {
    void refreshAssetUrl()
      .then(() => setRevision((value) => value + 1))
      .catch(showError);
  };
  return (
    <LargeFilePreview
      key={`${src}:${revision}`}
      src={src}
      onLoad={() => setFinishedUrl(loaded.url)}
      name={props.name}
      preview={props.preview}
      sizeBytes={props.sizeBytes}
      delimiter={props.delimiter}
      markdownCwd={props.markdownCwd}
      threadRef={props.threadRef}
      isLocalFile={isLocalFile}
      workspaceMutationId={assetRevision}
      copyContents={props.copyContents}
      onRetry={retry}
      onPostRender={props.onPostRender}
      revealLine={props.revealLine}
      revealRequestId={props.revealRequestId}
      wordWrap={props.wordWrap}
      {...(props.onQuoteSelection ? { onQuoteSelection: props.onQuoteSelection } : {})}
    />
  );
}
