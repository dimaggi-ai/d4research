import { isLocalEditorFileUrl } from "@d4research/contracts/editor";
import { fileBasename, isAbsolutePath, workspaceRelativeFilePath } from "@d4research/shared/path";
import {
  inlineCodeFilePathCandidate,
  isRelativeFilePath,
  normalizeMarkdownLinkDestination,
  parseMarkdownFileLink,
  resolveMarkdownFileLink,
} from "@d4research/shared/markdownLinks";
import { parseFileUrlHref, splitFilePathPosition } from "@d4research/shared/fileLinks";

import { formatWorkspaceRelativePath } from "./filePathDisplay";
import { isTerminalLinkActivation } from "@d4research/terminal-ghostty/links";

export interface MarkdownFileLinkMeta {
  filePath: string;
  workspaceLookupPath: string | null;
  targetPath: string;
  displayPath: string;
  workspaceRelativePath: string | null;
  /** Explicit absolute references must not be reinterpreted as project-directory aliases. */
  absoluteReference?: boolean;
  basename: string;
  line?: number;
  column?: number;
  endLine?: number;
}

export interface MarkdownWorkspaceRootCandidate {
  path: string;
  label?: string | undefined;
}

interface MarkdownFilePanelTarget {
  path: string;
  workspaceRoot?: string | undefined;
}

export function shouldOpenMarkdownFileLinkInEditor(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform?: string,
): boolean {
  return isTerminalLinkActivation(event, platform);
}

export function rewriteMarkdownFileUriHref(href: string | undefined): string | null {
  if (!href) return null;
  const normalized = normalizeMarkdownLinkDestination(href);
  const target = parseFileUrlHref(normalized);
  if (!target) return null;
  const rewritten = `${target.path}${target.hash}`;
  // Only the scheme marks some host paths, like `/nix/store/x/bin/tool`, as files.
  return parseMarkdownFileLink(rewritten) || !parseMarkdownFileLink(normalized)
    ? rewritten
    : normalized;
}

const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;

export function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  const rewrittenHref = rewriteMarkdownFileUriHref(normalizedHref) ?? normalizedHref;
  return WINDOWS_DRIVE_PATH_REGEX.test(rewrittenHref)
    ? rewrittenHref.replaceAll("\\", "/")
    : rewrittenHref;
}

export function isLocalEditorFileHref(href: string): boolean {
  try {
    return isLocalEditorFileUrl(new URL(href));
  } catch {
    return false;
  }
}

// Every message resolves its links and code spans more than once while rendering.
const MAX_MEMOIZED = 4_000;
const inlineCodeMetas = new Map<string, MarkdownFileLinkMeta | null>();
const linkMetas = new Map<string, MarkdownFileLinkMeta | null>();

function memoized(
  cache: Map<string, MarkdownFileLinkMeta | null>,
  key: string,
  resolve: () => MarkdownFileLinkMeta | null,
): MarkdownFileLinkMeta | null {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  if (cache.size >= MAX_MEMOIZED) cache.clear();
  const meta = resolve();
  cache.set(key, meta);
  return meta;
}

export function resolveInlineCodeFileLinkMeta(
  codeText: string,
  cwd?: string,
  baseDir: string | undefined = cwd,
  homeDirectory?: string,
): MarkdownFileLinkMeta | null {
  return memoized(
    inlineCodeMetas,
    `${cwd ?? ""}\u0000${baseDir ?? ""}\u0000${homeDirectory ?? ""}\u0000${codeText}`,
    () => resolveInlineCodeFileLinkMetaUncached(codeText, cwd, baseDir, homeDirectory),
  );
}

function resolveInlineCodeFileLinkMetaUncached(
  codeText: string,
  cwd: string | undefined,
  baseDir: string | undefined,
  homeDirectory: string | undefined,
): MarkdownFileLinkMeta | null {
  const candidate = inlineCodeFilePathCandidate(codeText);
  if (candidate === null) return null;

  return resolveMarkdownFileLinkMeta(
    candidate,
    cwd,
    inlineCodePathNamesFromWorkspaceRoot(candidate, cwd, baseDir) ? cwd : baseDir,
    homeDirectory,
  );
}

function inlineCodePathNamesFromWorkspaceRoot(
  candidate: string,
  cwd: string | undefined,
  baseDir: string | undefined,
): boolean {
  if (!cwd || !baseDir || !isRelativeFilePath(candidate)) return false;
  if (/^(?:~|\.{1,2})\//.test(candidate)) return false;
  if (!splitFilePathPosition(candidate).path.includes("/")) return false;
  return workspaceRelativeFilePath(baseDir, cwd) !== null;
}

export function resolveMarkdownFileLinkMeta(
  href: string | undefined,
  cwd?: string,
  baseDir: string | undefined = cwd,
  homeDirectory?: string,
): MarkdownFileLinkMeta | null {
  if (href === undefined) return null;
  return memoized(
    linkMetas,
    `${cwd ?? ""}\u0000${baseDir ?? ""}\u0000${homeDirectory ?? ""}\u0000${href}`,
    () => resolveMarkdownFileLinkMetaUncached(href, cwd, baseDir, homeDirectory),
  );
}

function resolveMarkdownFileLinkMetaUncached(
  href: string | undefined,
  cwd: string | undefined,
  baseDir: string | undefined,
  homeDirectory: string | undefined,
): MarkdownFileLinkMeta | null {
  const resolved = resolveMarkdownFileLink(href, cwd, baseDir, homeDirectory);
  if (!resolved) return null;
  const {
    sourcePath,
    targetPath,
    position: { path, ...lines },
  } = resolved;
  return {
    filePath: path,
    targetPath,
    displayPath: formatWorkspaceRelativePath(targetPath, cwd),
    workspaceRelativePath: workspaceRelativeFilePath(path, cwd),
    basename: fileBasename(path),
    ...lines,
    workspaceLookupPath:
      !isAbsolutePath(sourcePath) &&
      baseDir !== undefined &&
      workspaceRelativeFilePath(baseDir, cwd) === "."
        ? sourcePath
        : null,
    ...(isAbsolutePath(sourcePath) ? { absoluteReference: true } : {}),
  };
}

function comparableRoot(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return WINDOWS_DRIVE_PATH_REGEX.test(`${normalized}/`) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

function orderedWorkspaceRoots(
  preferredWorkspaceRoot: string | undefined,
  workspaceRoots: ReadonlyArray<MarkdownWorkspaceRootCandidate>,
): MarkdownWorkspaceRootCandidate[] {
  const roots = preferredWorkspaceRoot
    ? [{ path: preferredWorkspaceRoot }, ...workspaceRoots]
    : [...workspaceRoots];
  const seen = new Set<string>();
  return roots.filter((root) => {
    const key = comparableRoot(root.path);
    if (key.length === 0 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Chooses the project directory that owns a chat file link. A link may be absolute, relative to
 * the active checkout, or prefixed by the name/label of a secondary project directory.
 */
export function resolveMarkdownFilePanelTarget(input: {
  filePath: string;
  panelPath: string;
  preferredWorkspaceRoot?: string | undefined;
  workspaceRoots: ReadonlyArray<MarkdownWorkspaceRootCandidate>;
}): MarkdownFilePanelTarget {
  const roots = orderedWorkspaceRoots(input.preferredWorkspaceRoot, input.workspaceRoots);
  const panelPath = input.panelPath.replaceAll("\\", "/").replace(/^\.\//, "");
  const [prefix, ...rest] = panelPath.split("/").filter(Boolean);

  if (prefix && rest.length > 0 && !isAbsolutePath(panelPath)) {
    const aliasedRoot = roots.find((root) =>
      [fileBasename(root.path), root.label].some(
        (alias) => alias !== undefined && alias.toLowerCase() === prefix.toLowerCase(),
      ),
    );
    if (aliasedRoot) return { path: rest.join("/"), workspaceRoot: aliasedRoot.path };
  }

  const owningRoots = roots.toSorted((left, right) => right.path.length - left.path.length);
  for (const root of owningRoots) {
    const relativePath = workspaceRelativeFilePath(input.filePath, root.path);
    if (relativePath !== null) return { path: relativePath, workspaceRoot: root.path };
  }

  return { path: input.filePath };
}
