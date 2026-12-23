import { describe, expect, it, vi } from "vite-plus/test";
import { diffWordsWithSpace } from "diff";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { sourceControlClients } from "@d4research/client-runtime/source-control-clients";
import { EnvironmentId, ProjectId } from "@d4research/contracts/baseSchemas";
import type { PullRequestDiffResult } from "@d4research/contracts/pullRequest";
import { combinePullRequestDiffPages } from "../pull-requests/pullRequestDiffPages";
import { createPullRequestDiffHighlightFiles } from "../pull-requests/pullRequestDiffHighlightFiles";
import {
  buildNativeReviewDiffData,
  buildReviewCommentPatch,
  getCachedNativeReviewDiffData,
  buildNativeReviewSnippetRows,
  createNativeReviewDiffTheme,
  type BuildNativeReviewDiffDataInput,
  reviewCommentDiffText,
} from "./nativeReviewDiffAdapter";
import {
  parseReviewInlineComments,
  relocateDraftReviewComments,
  reviewCommentComposerDraft,
  type ReviewInlineComment,
} from "./reviewCommentSelection";
import { buildReviewParsedDiff, type ReviewParsedDiff } from "./reviewModel";
import {
  DEFAULT_MOBILE_THEME_ID,
  getMobileThemeVariables,
  MOBILE_THEME_IDS,
  type MobileThemeAppearance,
  type MobileThemeId,
} from "../../lib/mobileTheme";
import { readDefaultMobileThemeVariables } from "../../lib/mobileTheme.test-support";
import * as ReviewWordDiffs from "./reviewWordDiffs";

vi.mock("diff", { spy: true });

const parsedDiff = buildReviewParsedDiff(
  [
    "diff --git a/example.ts b/example.ts",
    "--- a/example.ts",
    "+++ b/example.ts",
    "@@ -1 +1 @@",
    "-const before = 1;",
    "+const after = 2;",
  ].join("\n"),
  "native-review-cache-test",
);

describe("buildNativeReviewSnippetRows", () => {
  it("preserves selected code and change types without inventing line numbers", () => {
    const rows = buildNativeReviewSnippetRows({
      id: "selection",
      diff: "  unchanged\r\n-  before\r\n+  after\r\n",
    });
    expect(
      rows.map((row) => [row.content, row.change, row.oldLineNumber, row.newLineNumber]),
    ).toEqual([
      [" unchanged", "context", null, null],
      ["  before", "delete", null, null],
      ["  after", "add", null, null],
    ]);
  });

  it("leaves full patches, unrecognized text, and non-diff code to their existing renderers", () => {
    for (const diff of ["@@ -1 +1 @@\n-old\n+new", "--- a/file\n+++ b/file", "plain text", ""]) {
      expect(buildNativeReviewSnippetRows({ id: "selection", diff })).toEqual([]);
    }
    expect(
      buildNativeReviewSnippetRows({ id: "code", diff: "+value", fenceLanguage: "typescript" }),
    ).toEqual([]);
  });
});

function makeComment(text: string): ReviewInlineComment {
  return {
    id: "comment-1",
    sectionId: "git:working-tree",
    sectionTitle: "Dirty worktree",
    filePath: "example.ts",
    startIndex: 0,
    endIndex: 0,
    rangeLabel: "-1",
    text,
    diff: "@@ -1,1 +1,0 @@\n-const before = 1;",
  };
}

function buildInput(comments: BuildNativeReviewDiffDataInput["comments"]) {
  return { parsedDiff, comments } satisfies BuildNativeReviewDiffDataInput;
}

function filesPatch(paths: ReadonlyArray<string>) {
  return paths
    .map((path) =>
      [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        "@@ -1,2 +1,2 @@",
        '-const first = renderPanel({ label: "before", enabled: true });',
        '-const second = renderPanel({ label: "before", enabled: true });',
        '+const first = renderPanel({ label: "after", enabled: true });',
        '+const second = renderPanel({ label: "after", enabled: true });',
      ].join("\n"),
    )
    .join("\n");
}

function appTheme(themeId: MobileThemeId, appearance: MobileThemeAppearance) {
  return themeId === DEFAULT_MOBILE_THEME_ID || themeId === "material-you"
    ? readDefaultMobileThemeVariables(appearance)
    : getMobileThemeVariables(themeId, appearance);
}

describe("buildReviewCommentPatch", () => {
  it("keeps a selection's trailing blank line and whitespace", () => {
    const rows = (diff: string) =>
      buildNativeReviewDiffData(
        buildReviewParsedDiff(
          buildReviewCommentPatch({ ...makeComment("Insert here."), diff }),
          "review-comment-trailing-blank",
        ),
      ).rows.filter((row) => row.kind === "line");

    expect(rows("@@ -3,1 +2,2 @@\n+two\t\n ")).toMatchObject([
      { content: "two\t", change: "add" },
      { content: "", change: "context" },
    ]);
    expect(rows("@@ -4,1 +4,1 @@\n ")).toMatchObject([{ content: "", change: "context" }]);
    expect(reviewCommentDiffText("\n@@ -3,1 +2,2 @@\n+two\t\n \n")).toBe(
      "@@ -3,1 +2,2 @@\n+two\t\n ",
    );
  });
});

function contrastRatio(first: string, second: string): number {
  const luminance = (hex: string) => {
    const [red, green, blue] = [1, 3, 5].map((offset) => {
      const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("getCachedNativeReviewDiffData", () => {
  it.each([true, false])(
    "preserves available diff rows before a notice (has excerpt: %s)",
    (hasExcerpt) => {
      if (parsedDiff.kind !== "files") throw new Error("Expected a parsed file diff");
      const notice = "This file preview was truncated.";
      const result = buildNativeReviewDiffData({
        parsedDiff: {
          ...parsedDiff,
          files: parsedDiff.files.map((file) => ({
            ...file,
            rows: hasExcerpt ? file.rows : [],
            notice,
          })),
        },
      });
      const original = buildNativeReviewDiffData({ parsedDiff });
      expect(result.rows.slice(0, -1)).toEqual(
        hasExcerpt ? original.rows : original.rows.filter((row) => row.kind === "file"),
      );
      expect(result.rows.at(-1)).toMatchObject({ kind: "notice", text: notice });
    },
  );

  it("reuses the row model for equivalent empty comment arrays", () => {
    const first = getCachedNativeReviewDiffData(buildInput([]));
    const second = getCachedNativeReviewDiffData(buildInput([]));

    expect(second).toBe(first);
  });

  it("reuses equivalent comment contents and invalidates changed comments", () => {
    const first = getCachedNativeReviewDiffData(buildInput([makeComment("First")]));
    const equivalent = getCachedNativeReviewDiffData(buildInput([makeComment("First")]));
    const changed = getCachedNativeReviewDiffData(buildInput([makeComment("Changed")]));

    expect(equivalent).toBe(first);
    expect(changed).not.toBe(first);
    expect(changed.rows.find((row) => row.kind === "comment")?.commentText).toBe("Changed");
  });

  it("reuses source rows and word matching when a file comment changes", () => {
    const diff = buildReviewParsedDiff(filesPatch(["example.ts", "second.ts"]), "comment-reuse");
    const matchWords = vi.spyOn(ReviewWordDiffs, "computeWordAltDiffRanges");
    try {
      const base = getCachedNativeReviewDiffData({ parsedDiff: diff });
      expect(matchWords).toHaveBeenCalledTimes(4);
      expect(base.rows.filter((row) => row.wordDiffRanges?.length)).toHaveLength(8);
      const firstComment = makeComment("First file comment");
      const secondComment = {
        ...makeComment("Second file comment"),
        id: "comment-2",
        filePath: "second.ts",
      };
      const first = getCachedNativeReviewDiffData({
        parsedDiff: diff,
        comments: [firstComment, secondComment],
      });
      const changed = getCachedNativeReviewDiffData({
        parsedDiff: diff,
        comments: [{ ...firstComment, text: "Changed first comment" }, secondComment],
      });

      expect(matchWords).toHaveBeenCalledTimes(4);
      expect(changed.files).toBe(base.files);
      expect(changed.commentTargetsByRowId).toBe(base.commentTargetsByRowId);
      expect(changed.rowIdByCommentLineId).toBe(base.rowIdByCommentLineId);
      expect(changed.rows.find((row) => row.id === secondComment.id)).toBe(
        first.rows.find((row) => row.id === secondComment.id),
      );
      const sourceRows = changed.rows.filter((row) => row.kind !== "comment");
      for (const [index, row] of sourceRows.entries()) {
        expect(row).toBe(base.rows[index]);
      }
      const removed = getCachedNativeReviewDiffData({ parsedDiff: diff, comments: [] });
      expect(removed.rows).toEqual(base.rows);
      expect(matchWords).toHaveBeenCalledTimes(4);
      expect(first.rows.find((row) => row.id === firstComment.id)?.commentText).toBe(
        "First file comment",
      );
    } finally {
      matchWords.mockRestore();
    }
  });

  it("refreshes cached notices when the language changes without a new diff", () => {
    const parsedDiff = buildReviewParsedDiff(filesPatch(["file.ts"]), "locale");
    if (parsedDiff.kind !== "files") throw new Error("Expected a file");
    const file = { ...parsedDiff.files[0]!, rows: [], changeType: "rename-pure" as const };
    const input = { parsedDiff: { ...parsedDiff, files: [file] } };
    const before = getCachedNativeReviewDiffData(input);
    expect(before.rows.find((row) => row.kind === "notice")?.text).toBe(
      "This file was renamed without modifications.",
    );
    const after = getCachedNativeReviewDiffData({
      ...input,
      locale: "de",
      resolve: () => "Umbenannt",
    });
    expect(after.rows.find((row) => row.kind === "notice")?.text).toBe("Umbenannt");
  });
  it("keeps compact identities aligned through page append, filtering, comments, and source lookup", async () => {
    const scope = JSON.stringify({ remote: 'long-target\\"'.repeat(100) });
    const cache = new WeakMap<PullRequestDiffResult, ReviewParsedDiff>();
    const firstPage = {
      cursor: null,
      result: {
        patch: filesPatch(["example.ts", "hidden.test.ts"]),
        truncated: false,
        nextCursor: "next",
      },
    };
    const terminology = sourceControlClients.get("github").changeRequest;
    const first = combinePullRequestDiffPages([firstPage], cache, scope, terminology);
    if (first.kind !== "files") throw new Error("Expected parsed first page");
    const before = getCachedNativeReviewDiffData({ parsedDiff: first });
    const selectedRowId = before.rows.find((row) => row.kind === "line")!.id;
    const combined = combinePullRequestDiffPages(
      [
        firstPage,
        {
          cursor: "next",
          result: { patch: filesPatch(["last.ts"]), truncated: false, nextCursor: null },
        },
      ],
      cache,
      scope,
      terminology,
    );
    if (combined.kind !== "files") throw new Error("Expected parsed appended pages");
    expect(combined.files[0]).toBe(first.files[0]);
    const filtered = {
      ...combined,
      files: combined.files.filter((file) => !file.path.includes(".test.")),
    };
    const input = { parsedDiff: filtered, comments: [makeComment("Feedback")] };
    const data = getCachedNativeReviewDiffData(input);
    expect(getCachedNativeReviewDiffData(input)).toBe(data);
    expect(new Set(data.rows.map((row) => row.id)).size).toBe(data.rows.length);
    expect(data.rows.find((row) => row.id === selectedRowId)).toBe(
      before.rows.find((row) => row.id === selectedRowId),
    );
    // IDs used by native initialFileId/collapse and parsed source lookup share one namespace.
    expect(data.files.map((file) => file.id)).toEqual(filtered.files.map((file) => file.id));
    for (const file of filtered.files) {
      const header = data.rows.find((row) => row.kind === "file" && row.fileId === file.id)!;
      expect(header.filePath).toBe(file.path);
      const lines = file.rows.filter((row) => row.kind === "line");
      for (const [lineIndex, line] of lines.entries()) {
        const nativeId = data.rowIdByCommentLineId.get(line.id)!;
        const row = data.rows.find((row) => row.id === nativeId)!;
        expect(row.fileId).toBe(file.id);
        expect(row.content).toBe(line.content);
        expect(nativeId.length).toBeLessThan(64);
        const target = data.commentTargetsByRowId.get(nativeId)!;
        expect(target.filePath).toBe(file.path);
        expect(target.lines[lineIndex]).toBe(line);
        expect(target.lineIndex).toBe(lineIndex);
        expect(row.wordDiffRanges?.length).toBeGreaterThan(0);
        expect(
          row.wordDiffRanges?.map((range) => row.content!.slice(range.start, range.end)),
        ).toEqual([line.change === "delete" ? "before" : "after"]);
      }
    }
    const commentIndex = data.rows.findIndex((row) => row.id === "comment-1");
    expect(data.rows[commentIndex - 1]!.id).toBe(selectedRowId);
    expect(data.rows[commentIndex]!.fileId).toBe(first.files[0]!.id);

    const target = {
      environmentId: EnvironmentId.make("remote"),
      input: {
        projectId: ProjectId.make("project"),
        repository: "org/repo",
        number: 23,
      },
    };
    const contents = { oldContents: "old source", newContents: "new source" };
    const fetch = vi.fn(async () => AsyncResult.success(contents));
    const highlightFiles = createPullRequestDiffHighlightFiles(
      { target },
      filtered,
      data.files,
      fetch,
    );
    expect(await highlightFiles[1]!.loadContents!()).toBe(contents);
    expect(fetch).toHaveBeenCalledExactlyOnceWith({
      ...target,
      input: { ...target.input, changeType: "change", oldPath: "last.ts", newPath: "last.ts" },
    });
    expect(JSON.stringify(data.rows).length).toBeLessThan(5000);
  });

  it("keeps a queued comment on the line it quotes when the diff refreshes", () => {
    const addedLinesPatch = (lines: ReadonlyArray<string>) =>
      [
        "diff --git a/a b/a",
        "--- a/a",
        "+++ b/a",
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((line) => `+${line}`),
      ].join("\n");
    const comment: ReviewInlineComment = {
      ...makeComment("On THREE"),
      filePath: "a",
      startIndex: 2,
      endIndex: 2,
      rangeLabel: "+3",
      diff: "@@ -0,0 +3,1 @@\n+THREE",
    };
    const rowsAfter = (lines: ReadonlyArray<string>) =>
      getCachedNativeReviewDiffData({
        parsedDiff: buildReviewParsedDiff(addedLinesPatch(lines), "git:working-tree"),
        comments: [comment],
      }).rows.flatMap((row) =>
        row.kind === "line"
          ? [`line ${row.newLineNumber}: ${row.content}`]
          : row.kind === "comment"
            ? [`comment: ${row.commentText}`]
            : [],
      );

    expect(rowsAfter(["one", "two", "THREE"])).toEqual([
      "line 1: one",
      "line 2: two",
      "line 3: THREE",
      "comment: On THREE",
    ]);
    expect(rowsAfter(["new", "one", "two", "THREE"])).toEqual([
      "line 1: new",
      "line 2: one",
      "line 3: two",
      "line 4: THREE",
      "comment: On THREE",
    ]);
    expect(rowsAfter(["one"])).toEqual(["line 1: one"]);

    // The queued record itself follows, so its chip and the sent message name the new line.
    const filesFor = (lines: ReadonlyArray<string>) => {
      const parsed = buildReviewParsedDiff(addedLinesPatch(lines), "git:working-tree");
      return parsed.kind === "files" ? parsed.files : [];
    };
    const before = filesFor(["one", "two", "THREE"])[0]!;
    const draft = reviewCommentComposerDraft(
      {
        sectionId: "git:working-tree",
        sectionTitle: "Dirty worktree",
        filePath: "a",
        lines: before.rows.filter((row) => row.kind === "line"),
        startIndex: 2,
        endIndex: 2,
      },
      "On THREE",
    );
    const moved = relocateDraftReviewComments(
      draft.text,
      { version: 1, records: draft.records },
      "git:working-tree",
      filesFor(["new", "one", "two", "THREE"]),
    );
    expect(moved?.text).toContain("[a +4]");
    expect(parseReviewInlineComments(moved!.text, moved!.context)).toMatchObject([
      { startIndex: 3, endIndex: 3, rangeLabel: "+4", diff: "@@ -0,0 +4,1 @@\n+THREE" },
    ]);
  });

  it("updates comment titles and locations without changing source coordinates", () => {
    const diff = buildReviewParsedDiff(filesPatch(["example.ts", "second.ts"]), "comment-metadata");
    const comment = makeComment("Review this line");
    const first = getCachedNativeReviewDiffData({ parsedDiff: diff, comments: [comment] });
    const renamed = getCachedNativeReviewDiffData({
      parsedDiff: diff,
      comments: [{ ...comment, sectionTitle: "Branch comparison" }],
    });
    expect(renamed.rows.find((row) => row.id === comment.id)?.commentSectionTitle).toBe(
      "Branch comparison",
    );
    const moved = getCachedNativeReviewDiffData({
      parsedDiff: diff,
      comments: [{ ...comment, filePath: "second.ts", endIndex: 99, rangeLabel: "+2" }],
    });
    const commentIndex = moved.rows.findIndex((row) => row.id === comment.id);
    expect(moved.rows[commentIndex]).toMatchObject({
      kind: "comment",
      filePath: "second.ts",
      commentRangeLabel: "+2",
    });
    expect(moved.rows[commentIndex - 1]).toMatchObject({
      kind: "line",
      change: "add",
      newLineNumber: 2,
    });
    expect(moved.rows.filter((row) => row.kind !== "comment")).toEqual(
      first.rows.filter((row) => row.kind !== "comment"),
    );
    expect(first.rows.find((row) => row.id === comment.id)?.commentSectionTitle).toBe(
      "Dirty worktree",
    );
  });

  it("keeps cached IDs and targets local to each parsed section and file layout", () => {
    const original = filesPatch(["example.ts", "second.ts"]);
    const variants = [
      buildReviewParsedDiff(original, "first-section"),
      buildReviewParsedDiff(original, "second-section"),
      buildReviewParsedDiff(
        filesPatch(["inserted.ts", "example.ts", "second.ts"]),
        "first-section",
      ),
      buildReviewParsedDiff(filesPatch(["second.ts", "example.ts"]), "first-section"),
      buildReviewParsedDiff(filesPatch(["example.ts"]), "first-section"),
      buildReviewParsedDiff(
        original.replaceAll("@@ -1,2 +1,2 @@", "@@ -7,2 +12,2 @@"),
        "first-section",
      ),
    ];
    for (const diff of [...variants, variants[0]!]) {
      const input = { parsedDiff: diff, comments: [makeComment("Coordinates")] };
      expect(getCachedNativeReviewDiffData(input)).toEqual(buildNativeReviewDiffData(input));
    }
  });
});

describe("createNativeReviewDiffTheme", () => {
  it("serializes every native color as cross-platform opaque hex", () => {
    for (const themeId of MOBILE_THEME_IDS) {
      for (const appearance of ["light", "dark"] as const) {
        const theme = createNativeReviewDiffTheme(
          appearance,
          themeId,
          appTheme(themeId, appearance),
        );
        for (const color of Object.values(theme)) {
          expect(color, `${themeId}/${appearance}`).toMatch(/^#[\da-f]{6}$/i);
        }
        expect(
          contrastRatio(theme.hunkText, theme.hunkBackground),
          `${themeId}/${appearance} hunk text`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(["light", "dark"] as const)(
    "preserves Material You RGBA hex channels and composites alpha in %s",
    (appearance) => {
      const variables = {
        ...appTheme("material-you", appearance),
        "--color-screen": "#101214FF",
        "--color-md-code-bg": "#20222480",
        "--color-md-code-text": "#E3E2E6FF",
        "--color-foreground-muted": "#C7C5D080",
        "--color-border": "#44464F80",
        "--color-primary": "#A8C7FAFF",
      };
      const theme = createNativeReviewDiffTheme(appearance, "material-you", variables);
      expect(theme.background).toBe("#181a1c");
      expect(theme.headerBackground).toBe(theme.background);
      expect(theme.text).toBe("#e3e2e6");
      expect(theme.mutedText).toBe("#707076");
      expect(theme.border).toBe("#2e3036");
      expect(contrastRatio(theme.hunkText, theme.hunkBackground)).toBeGreaterThanOrEqual(4.5);
      for (const color of Object.values(theme)) {
        expect(color).toMatch(/^#[\da-f]{6}$/i);
      }
    },
  );

  it("uses the selected app palette for native code surfaces", () => {
    const standard = createNativeReviewDiffTheme("dark", "t3-code", appTheme("t3-code", "dark"));
    const iris = createNativeReviewDiffTheme("dark", "iris", appTheme("iris", "dark"));

    expect(iris.background).not.toBe(standard.background);
    expect(iris.hunkText).not.toBe(standard.hunkText);
    expect(iris.addBar).toBe(standard.addBar);
    expect(iris.deleteBar).toBe(standard.deleteBar);
  });
});

describe("buildReviewCommentPatch", () => {
  it("keeps a decoded tab in the filename of a chat diff excerpt", () => {
    const filePath = "review\tnotes.ts";
    const patch = buildReviewCommentPatch({
      id: "comment-tab",
      sectionId: "turn:1",
      sectionTitle: "Turn 1",
      filePath,
      startIndex: 0,
      endIndex: 1,
      rangeLabel: "L1",
      text: "Review this change",
      diff: "@@ -1 +1 @@\n-before\n+after",
    });

    const parsed = buildReviewParsedDiff(patch, "comment-tab");
    expect(parsed.kind === "files" ? parsed.files[0]?.path : null).toBe(filePath);
  });
});

describe("buildNativeReviewDiffData word comparison bound", () => {
  function modifiedFilePatch(pairCount: number, contextCount = 0) {
    const lineCount = pairCount + contextCount;
    return [
      "diff --git a/example.ts b/example.ts",
      "--- a/example.ts",
      "+++ b/example.ts",
      `@@ -1,${lineCount} +1,${lineCount} @@`,
      ...Array.from({ length: contextCount }, (_, index) => ` const context${index} = true;`),
      ...Array.from(
        { length: pairCount },
        (_, index) => `-const value${index} = renderPanel({ label: "before", enabled: true });`,
      ),
      ...Array.from(
        { length: pairCount },
        (_, index) => `+const value${index} = renderPanel({ label: "after", enabled: true });`,
      ),
    ].join("\n");
  }

  it("bounds eager word comparisons without truncating a large modified file", () => {
    const parsedDiff = buildReviewParsedDiff(modifiedFilePatch(20_000), "native-word-bound");
    const comparisons = vi.mocked(diffWordsWithSpace).mockClear();
    const data = buildNativeReviewDiffData(parsedDiff);

    expect(comparisons).toHaveBeenCalledTimes(1_000);
    expect(data).toMatchObject({ additions: 20_000, deletions: 20_000 });
    const lines = data.rows.filter((row) => row.kind === "line");
    expect(lines).toHaveLength(40_000);
    expect(data.rows.some((row) => row.kind === "notice")).toBe(false);
    for (const offset of [0, 20_000]) {
      expect(lines[offset]?.wordDiffRanges?.length).toBeGreaterThan(0);
      expect(lines[offset + 999]?.wordDiffRanges?.length).toBeGreaterThan(0);
      expect(lines[offset + 1_000]?.wordDiffRanges).toBeUndefined();
    }
    expect(lines.at(-1)).toMatchObject({
      content: 'const value19999 = renderPanel({ label: "after", enabled: true });',
      newLineNumber: 20_000,
    });
    expect(data.commentTargetsByRowId.size).toBe(40_000);
    expect(data.commentTargetsByRowId.get(lines.at(-1)!.id)?.lineIndex).toBe(39_999);
  });
});

describe("buildNativeReviewDiffData rewritten line pairs", () => {
  function pairsPatch(pairs: ReadonlyArray<readonly [string, string]>) {
    return [
      "diff --git a/pairs.ts b/pairs.ts",
      "--- a/pairs.ts",
      "+++ b/pairs.ts",
      `@@ -1,${pairs.length} +1,${pairs.length} @@`,
      ...pairs.map(([deletion]) => `-${deletion}`),
      ...pairs.map(([, addition]) => `+${addition}`),
    ].join("\n");
  }

  function highlights(pairs: ReadonlyArray<readonly [string, string]>) {
    const data = buildNativeReviewDiffData(buildReviewParsedDiff(pairsPatch(pairs), "pairs"));
    return data.rows
      .filter((row) => row.kind === "line")
      .map((row) => row.wordDiffRanges?.map((range) => row.content!.slice(range.start, range.end)));
  }

  it("skips word matching for pairs no highlight can fit, still charging the pair budget", () => {
    const rewritten = Array.from(
      { length: 1_000 },
      (_, index) =>
        [`return legacyValue${index} ?? fallback;`, `throw new Error("x${index}");`] as const,
    );
    const similar = ['const label = "before";', 'const label = "after";'] as const;
    const comparisons = vi.mocked(diffWordsWithSpace).mockClear();
    const lines = highlights([...rewritten, similar]);

    expect(comparisons.mock.calls.length, "rewritten pairs reached jsdiff").toBe(0);
    expect(lines.every((ranges) => ranges === undefined)).toBe(true);
  });

  it("keeps highlights at the coverage and range limits and on one side of an uneven edit", () => {
    const pairs = [
      // 9 of 20 non-space characters change on each side: exactly 45%, then 50%.
      ["bbbbbbbbb aaaaaaaaaaa", "aaaaaaaaaaa ccccccccc"],
      ["aaaaaaaaaa bbbbbbbbbb", "aaaaaaaaaa cccccccccc"],
      ["aa, bb, cc, dd, ee", "aa; bb; cc; dd; ee"],
      ["aa, bb, cc, dd, ee, ff", "aa; bb; cc; dd; ee; ff"],
      ["value = old;", "value = completelyDifferentName();"],
    ] as const;
    const lines = highlights(pairs);

    expect(lines.slice(0, pairs.length), "deletion highlights").toEqual([
      ["bbbbbbbbb"],
      undefined,
      [",", ",", ",", ","],
      undefined,
      ["old"],
    ]);
    expect(lines.slice(pairs.length), "addition highlights").toEqual([
      ["ccccccccc"],
      undefined,
      [";", ";", ";", ";"],
      undefined,
      undefined,
    ]);
  });
});
