import { describe, expect, it } from "vite-plus/test";

import {
  isLocalEditorFileHref,
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
  resolveMarkdownFilePanelTarget,
} from "./markdown-links";
import {
  markdownFileCopyPaths,
  markdownFileEditorTarget,
  resolveMarkdownFileHostPath,
} from "./markdownFileHostPath";

describe("isLocalEditorFileHref", () => {
  it("accepts absolute file deep links of known editors", () => {
    for (const href of [
      "cursor://file/Users/me/repo/file.md:186",
      "vscode://file/Users/me/repo/file.md:3:7",
      "vscode-insiders://file/Users/me/repo/file.md",
      "VSCODE://file/C:/Users/me/repo/file.md:3",
    ]) {
      expect(isLocalEditorFileHref(href), href).toBe(true);
    }
  });

  it("rejects other hosts, userinfo, relative paths, and unknown schemes", () => {
    for (const href of [
      "cursor://anysphere.cursor-deeplink/prompt?text=hi",
      "vscode://user@file/Users/me/repo/file.md",
      "vscode://file:8080/Users/me/repo/file.md",
      "vscode://vscode-remote/ssh-remote+example.com/home/user/project",
      "cursor://file",
      "cursor:file/Users/me/repo/file.md",
      "foo://file/Users/me/repo/file.md",
      "zed://file/Users/me/repo/file.md",
      "javascript:alert(1)",
      "./file.md",
      "",
    ]) {
      expect(isLocalEditorFileHref(href), href).toBe(false);
    }
  });
});

describe("relative links inside a rendered host file", () => {
  it("anchor to the file's directory while workspace membership follows cwd", () => {
    const meta = resolveMarkdownFileLinkMeta("appendix.md", "/repo", "/tmp/report");
    expect(meta).toMatchObject({
      filePath: "/tmp/report/appendix.md",
      workspaceRelativePath: null,
    });
    const inline = resolveInlineCodeFileLinkMeta("Makefile:12", "/repo", "/tmp/report");
    expect(inline).toMatchObject({ filePath: "/tmp/report/Makefile", line: 12 });
    expect(resolveMarkdownFileLinkMeta("src/main.ts", "/repo", "/repo/docs")).toMatchObject({
      filePath: "/repo/docs/src/main.ts",
      workspaceRelativePath: "docs/src/main.ts",
    });
  });
});

describe("resolveInlineCodeFileLinkMeta", () => {
  it("links bare filenames only when a line suffix marks them as file references", () => {
    expect(resolveInlineCodeFileLinkMeta("script.ts:10", "/Users/julius/project")).toMatchObject({
      targetPath: "/Users/julius/project/script.ts:10",
      line: 10,
    });
    expect(resolveInlineCodeFileLinkMeta("AGENTS.md", "/Users/julius/project")).toBeNull();
  });

  it("ignores hosts, ports, and versions", () => {
    expect(resolveInlineCodeFileLinkMeta("127.0.0.1:3000", "/Users/julius/project")).toBeNull();
    expect(resolveInlineCodeFileLinkMeta("localhost:3000", "/Users/julius/project")).toBeNull();
    expect(
      resolveInlineCodeFileLinkMeta("example.com/index.html", "/Users/julius/project"),
    ).toBeNull();
    expect(resolveInlineCodeFileLinkMeta("example.com:8080", "/Users/julius/project")).toBeNull();
    expect(resolveInlineCodeFileLinkMeta("10.0.0.1:80:1", "/Users/julius/project")).toBeNull();
    expect(
      resolveInlineCodeFileLinkMeta("localhost/index.html", "/Users/julius/project"),
    ).toBeNull();
    expect(
      resolveInlineCodeFileLinkMeta("example.uk/index.html", "/Users/julius/project"),
    ).toBeNull();
  });
});

describe("chat file chip paths", () => {
  const cwd = String.raw`C:\Users\alice\project`;

  it("opens and copies the indexed file for a bare filename, preserving its line and column", async () => {
    const meta = resolveMarkdownFileLinkMeta("user.ts:261:7", cwd);
    if (!meta) throw new Error("Expected a file link");
    const hostPath = await resolveMarkdownFileHostPath({
      meta,
      cwd,
      findWorkspaceMatch: async () => "src/discord/events/user.ts",
    });

    expect(markdownFileEditorTarget(meta, hostPath)).toBe(
      String.raw`C:\Users\alice\project\src\discord\events\user.ts:261:7`,
    );
    expect(markdownFileCopyPaths(meta, hostPath, cwd)).toEqual({
      fullPath: String.raw`C:\Users\alice\project\src\discord\events\user.ts:261:7`,
      relativePath: "src/discord/events/user.ts:261:7",
    });
  });
});

describe("resolveMarkdownFilePanelTarget", () => {
  const roots = [
    { path: "/work/app", label: "Primary directory" },
    { path: "/work/qa-services", label: "QA" },
  ];

  it("opens an absolute secondary-directory link against its owning root", () => {
    expect(
      resolveMarkdownFilePanelTarget({
        filePath: "/work/qa-services/src/check.ts",
        panelPath: "/work/qa-services/src/check.ts",
        preferredWorkspaceRoot: "/work/app",
        workspaceRoots: roots,
      }),
    ).toEqual({ path: "src/check.ts", workspaceRoot: "/work/qa-services" });
  });

  it("recognizes a secondary directory name or label at the start of a relative link", () => {
    expect(
      resolveMarkdownFilePanelTarget({
        filePath: "/work/app/qa-services/src/check.ts",
        panelPath: "qa-services/src/check.ts",
        preferredWorkspaceRoot: "/work/app",
        workspaceRoots: roots,
      }),
    ).toEqual({ path: "src/check.ts", workspaceRoot: "/work/qa-services" });
    expect(
      resolveMarkdownFilePanelTarget({
        filePath: "/work/app/QA/src/check.ts",
        panelPath: "QA/src/check.ts",
        preferredWorkspaceRoot: "/work/app",
        workspaceRoots: roots,
      }),
    ).toEqual({ path: "src/check.ts", workspaceRoot: "/work/qa-services" });
  });

  it("keeps ordinary relative links in the active checkout", () => {
    expect(
      resolveMarkdownFilePanelTarget({
        filePath: "/work/app/src/main.ts",
        panelPath: "src/main.ts",
        preferredWorkspaceRoot: "/work/app",
        workspaceRoots: roots,
      }),
    ).toEqual({ path: "src/main.ts", workspaceRoot: "/work/app" });
  });

  it("uses the deepest configured root and leaves external host files absolute", () => {
    expect(
      resolveMarkdownFilePanelTarget({
        filePath: "/work/app/packages/docs/readme.md",
        panelPath: "/work/app/packages/docs/readme.md",
        preferredWorkspaceRoot: "/work/app",
        workspaceRoots: [...roots, { path: "/work/app/packages/docs" }],
      }),
    ).toEqual({ path: "readme.md", workspaceRoot: "/work/app/packages/docs" });
    expect(
      resolveMarkdownFilePanelTarget({
        filePath: "/tmp/report.md",
        panelPath: "/tmp/report.md",
        preferredWorkspaceRoot: "/work/app",
        workspaceRoots: roots,
      }),
    ).toEqual({ path: "/tmp/report.md" });
  });

  it("supports Windows project roots", () => {
    expect(
      resolveMarkdownFilePanelTarget({
        filePath: "D:\\work\\qa-services\\src\\check.ts",
        panelPath: "D:\\work\\qa-services\\src\\check.ts",
        preferredWorkspaceRoot: "D:\\work\\app",
        workspaceRoots: [{ path: "D:\\work\\qa-services" }],
      }),
    ).toEqual({ path: "src/check.ts", workspaceRoot: "D:\\work\\qa-services" });
  });
});

it("does not reinterpret an explicit absolute file as a secondary-directory alias", () => {
  const meta = resolveMarkdownFileLinkMeta("/Users/me/app/backend/report.md#L4", "/Users/me/app")!;
  expect(meta.absoluteReference).toBe(true);
  expect(
    resolveMarkdownFilePanelTarget({
      filePath: meta.filePath,
      panelPath: meta.absoluteReference ? meta.filePath : meta.workspaceRelativePath!,
      preferredWorkspaceRoot: "/Users/me/app",
      workspaceRoots: [{ path: "/Users/me/app" }, { path: "/Users/me/backend", label: "backend" }],
    }),
  ).toEqual({ path: "backend/report.md", workspaceRoot: "/Users/me/app" });
  expect(meta.line).toBe(4);
});

it("preserves a link to a different worktree as an absolute host file", () => {
  const meta = resolveMarkdownFileLinkMeta(
    "/Users/me/worktrees/other/report.md",
    "/Users/me/worktrees/current",
  )!;
  expect(
    resolveMarkdownFilePanelTarget({
      filePath: meta.filePath,
      panelPath: meta.filePath,
      preferredWorkspaceRoot: "/Users/me/worktrees/current",
      workspaceRoots: [{ path: "/Users/me/project" }],
    }),
  ).toEqual({ path: "/Users/me/worktrees/other/report.md" });
});
