import { ProjectId } from "@d4research/contracts/baseSchemas";
import type { ThreadPullRequestLink } from "@d4research/contracts/threadPullRequest";
import {
  linkedPullRequestMenuTitle,
  openFirstPullRequestListLines,
  selectInlineLinkedPullRequests,
} from "@d4research/client-runtime/thread-pull-requests";
import { describe, expect, it } from "vite-plus/test";
import { PullRequestGlyph } from "../features/pull-requests/pullRequestGlyphs";
import {
  linkedPullRequestMenuIcon,
  linkedPullRequestMenuSubtitle,
} from "../features/threads/ThreadGitControls.logic";
import {
  resolveThreadPrSource,
  presentThreadLinkedPullRequests,
  presentThreadPr,
  resolveThreadPrBadgeAction,
} from "./thread-pr-presentation";
import type { VcsStatusResult } from "@d4research/contracts/git";
import { SourceControlProviderKind } from "@d4research/contracts/sourceControl";

const pullRequest: NonNullable<VcsStatusResult["pr"]> = {
  number: 3774,
  title: "Desktop-style pull request indicator",
  url: "https://github.com/t3tools/t3code/pull/3774",
  baseRef: "main",
  headRef: "codex/desktop-style-pr-indicator",
  state: "merged",
};

describe("presentThreadPr", () => {
  it("uses the compact pull request number label without a hash prefix", () => {
    expect(presentThreadPr(pullRequest, undefined)).toMatchObject({
      label: "3774",
      accessibilityLabel: "#3774 pull request merged",
      textClassName: "text-adaptive-violet-600-400",
    });
  });

  it("uses merge-request terminology for GitLab", () => {
    expect(
      presentThreadPr(pullRequest, {
        kind: SourceControlProviderKind.make("gitlab"),
        name: "GitLab",
        baseUrl: "https://gitlab.com",
      }),
    ).toMatchObject({
      label: "3774",
      accessibilityLabel: "#3774 merge request merged",
    });
  });

  it("uses gray for draft pull requests", () => {
    expect(
      presentThreadPr({ ...pullRequest, state: "open", isDraft: true }, undefined),
    ).toMatchObject({
      accessibilityLabel: "#3774 pull request draft",
      textClassName: "text-foreground-muted",
    });
  });
});

function linkedPr(
  number: number,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "t3tools/t3code",
    number,
    url: `https://github.com/t3tools/t3code/pull/${number}`,
    source: "manual",
    linkedAt: "2026-09-08T00:00:00.000Z",
    stack: null,
    snapshot: {
      state: "open",
      title: `Change ${number}`,
      headBranch: `change-${number}`,
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-09-08T00:00:00.000Z",
    },
    ...overrides,
  };
}

describe("presentThreadLinkedPullRequests", () => {
  it("renders unsynced links with neutral pending status", () => {
    expect(presentThreadLinkedPullRequests([linkedPr(1, { snapshot: null })])).toMatchObject({
      number: 1,
      label: "1",
      state: null,
      textClassName: "text-foreground-muted",
      accessibilityLabel: "#1 pull request status pending",
    });
  });

  it("counts unrelated links without labelling them a stack", () => {
    expect(presentThreadLinkedPullRequests([linkedPr(1), linkedPr(2)])).toMatchObject({
      kind: "pull-request",
      label: "+2",
      others: 1,
      state: "open",
      isDraft: false,
      textClassName: "text-adaptive-emerald-600-400",
    });
  });

  it.each([
    ["closed", false, "closed", false, "closed", false, "text-adaptive-rose-600-400"],
    ["open", true, "open", true, "open", true, "text-foreground-muted"],
    ["open", true, "open", false, "open", false, "text-adaptive-emerald-600-400"],
    ["closed", false, "open", false, "open", false, "text-adaptive-emerald-600-400"],
    ["merged", false, "merged", false, "merged", false, "text-adaptive-violet-600-400"],
    ["closed", false, "merged", false, "closed", false, "text-adaptive-rose-600-400"],
  ] as const)(
    "colors linked %s (draft %s) and %s (draft %s) by their aggregate state",
    (firstState, firstDraft, secondState, secondDraft, state, isDraft, textClassName) => {
      const first = linkedPr(1);
      const second = linkedPr(2);
      expect(
        presentThreadLinkedPullRequests([
          { ...first, snapshot: { ...first.snapshot!, state: firstState, isDraft: firstDraft } },
          {
            ...second,
            snapshot: { ...second.snapshot!, state: secondState, isDraft: secondDraft },
          },
        ]),
      ).toMatchObject({
        label: "+2",
        state,
        isDraft,
        textClassName,
        accessibilityLabel: `2 linked pull requests, overall ${isDraft ? "draft" : state}`,
      });
    },
  );

  it("uses the top of a derived stack even when its bottom was linked later", () => {
    const bottom = linkedPr(1, { linkedAt: "2026-09-09T00:00:00.000Z" });
    const top = linkedPr(2);
    expect(
      presentThreadLinkedPullRequests([
        bottom,
        {
          ...top,
          snapshot: { ...top.snapshot!, baseBranch: "change-1" },
        },
      ]),
    ).toMatchObject({ kind: "stack", label: "2", number: 2, url: top.url });
  });

  it("hides dismissed stack members", () => {
    expect(
      presentThreadLinkedPullRequests([linkedPr(1, { source: "stack-dismissed" })]),
    ).toBeNull();
  });

  it("retains merged state from the persisted snapshot", () => {
    const link = linkedPr(1);
    expect(
      presentThreadLinkedPullRequests([
        { ...link, snapshot: { ...link.snapshot!, state: "merged" } },
      ]),
    ).toMatchObject({ state: "merged", textClassName: "text-adaptive-violet-600-400" });
  });
});

describe("resolveThreadPrBadgeAction", () => {
  it("opens a single linked or branch pull request directly", () => {
    expect(resolveThreadPrBadgeAction(presentThreadLinkedPullRequests([linkedPr(1)])!)).toEqual({
      kind: "open",
      accessibilityLabel: "Open #1 pull request open",
    });
    expect(resolveThreadPrBadgeAction(presentThreadPr(pullRequest, null))).toMatchObject({
      kind: "open",
    });
  });

  it("lists unrelated linked pull requests", () => {
    expect(
      resolveThreadPrBadgeAction(presentThreadLinkedPullRequests([linkedPr(1), linkedPr(2)])!),
    ).toEqual({
      kind: "list",
      accessibilityLabel: "Show 2 linked pull requests, overall open",
    });
  });

  it("lists a stack even though the badge shows its top pull request", () => {
    const top = linkedPr(2);
    const stack = presentThreadLinkedPullRequests([
      linkedPr(1),
      { ...top, snapshot: { ...top.snapshot!, baseBranch: "change-1" } },
    ])!;
    expect(resolveThreadPrBadgeAction(stack)).toMatchObject({ kind: "list" });
  });
});

describe("resolveThreadPrSource compatibility", () => {
  const legacyRef = {
    projectId: ProjectId.make("project"),
    repository: "t3tools/t3code",
    number: 1,
    url: "https://github.com/t3tools/t3code/pull/1",
  };
  const branchRef = { ...legacyRef, number: 2, url: "https://github.com/t3tools/t3code/pull/2" };

  it("polls the legacy reference when only the older linking capability exists", () => {
    expect(
      resolveThreadPrSource(
        { pullRequests: [], linkedPullRequest: legacyRef, branchPullRequest: branchRef },
        { threadPullRequestLinking: true },
      ),
    ).toEqual({ linkedPresentation: null, pullRequestRef: legacyRef });
  });

  it("keeps the legacy reference for a server without either capability", () => {
    expect(resolveThreadPrSource({ pullRequests: [], linkedPullRequest: legacyRef }, {})).toEqual({
      linkedPresentation: null,
      pullRequestRef: legacyRef,
    });
  });

  it("ignores stale snapshots after reconnecting to a server without array support", () => {
    expect(
      resolveThreadPrSource(
        { pullRequests: [linkedPr(3)], linkedPullRequest: legacyRef },
        { threadPullRequestLinking: true, threadPullRequests: false },
      ),
    ).toEqual({ linkedPresentation: null, pullRequestRef: legacyRef });
  });

  it("uses snapshots without polling when both capabilities are advertised", () => {
    expect(
      resolveThreadPrSource(
        { pullRequests: [linkedPr(3)], linkedPullRequest: legacyRef, branchPullRequest: branchRef },
        { threadPullRequestLinking: true, threadPullRequests: true },
      ),
    ).toMatchObject({ linkedPresentation: { number: 3 }, pullRequestRef: null });
  });

  it("does not revive a removed modern link from the compatibility reference", () => {
    expect(
      resolveThreadPrSource(
        { pullRequests: [], linkedPullRequest: legacyRef, branchPullRequest: branchRef },
        { threadPullRequests: true },
      ),
    ).toEqual({ linkedPresentation: null, pullRequestRef: branchRef });
  });

  it("does not poll when a modern link is waiting for its first snapshot", () => {
    expect(
      resolveThreadPrSource(
        {
          pullRequests: [linkedPr(3, { snapshot: null })],
          linkedPullRequest: legacyRef,
          branchPullRequest: branchRef,
        },
        { threadPullRequests: true },
      ),
    ).toMatchObject({ linkedPresentation: { number: 3, state: null }, pullRequestRef: null });
  });
});

describe("git menu linked pull requests", () => {
  it("caps inline items at three, counts open PRs, and suppresses a duplicate open_pr quick action", () => {
    const links = [
      linkedPr(10),
      linkedPr(11, {
        snapshot: {
          state: "open",
          title: "Draft work",
          headBranch: "change-11",
          baseBranch: "main",
          isDraft: true,
          updatedAt: null,
          syncedAt: "2026-09-08T00:00:00.000Z",
        },
      }),
      linkedPr(12, {
        snapshot: {
          state: "merged",
          title: "Merged change",
          headBranch: "change-12",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-09-08T00:00:00.000Z",
        },
      }),
      linkedPr(13, {
        snapshot: {
          state: "closed",
          title: "Closed change",
          headBranch: "change-13",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-09-08T00:00:00.000Z",
        },
      }),
    ];

    const plan = selectInlineLinkedPullRequests(
      links,
      "https://github.com/t3tools/t3code/pull/10/",
      "open_pr",
    );
    expect(plan.inline.map((line) => line.link.number)).toEqual([10, 11, 12]);
    expect(plan.openCount).toBe(2);
    expect(plan.totalCount).toBe(4);
    expect(plan.hasOverflow).toBe(true);
    expect(plan.quickActionDuplicatesLinkedPr).toBe(true);

    const dirtyPlan = selectInlineLinkedPullRequests(
      links,
      "https://github.com/t3tools/t3code/pull/10",
      "run_action",
    );
    expect(dirtyPlan.quickActionDuplicatesLinkedPr).toBe(false);
  });

  it("keeps an open stack tip inline after three merged layers without reordering the full list", () => {
    const links = [20, 21, 22, 23].map((number) => {
      const link = linkedPr(number);
      return linkedPr(number, {
        snapshot: {
          ...link.snapshot!,
          state: number === 23 ? "open" : "merged",
          baseBranch: number === 20 ? "main" : `change-${number - 1}`,
        },
      });
    });
    const lines = openFirstPullRequestListLines(links);
    expect(lines.map((line) => line.link.number)).toEqual([20, 21, 22, 23]);
    const plan = selectInlineLinkedPullRequests(links, links[3]!.url, "open_pr");
    expect(plan.inline.map((line) => line.link.number)).toEqual([23, 20, 21]);
    expect(plan.openCount).toBe(1);
    expect(plan.hasOverflow).toBe(true);
    expect(plan.quickActionDuplicatesLinkedPr).toBe(true);
    expect(lines.map((line) => line.link.number)).toEqual([20, 21, 22, 23]);
  });

  it.each(["#discussion_r123", "/files"])("deduplicates a linked PR ending in %s", (suffix) => {
    const link = linkedPr(10);
    const links = [{ ...link, url: `${link.url}${suffix}` }];
    expect(
      selectInlineLinkedPullRequests(links, link.url, "open_pr").quickActionDuplicatesLinkedPr,
    ).toBe(true);
    for (const url of [
      "https://github.example.com/t3tools/t3code/pull/10",
      "https://github.com/other/repo/pull/10",
      "https://github.com/t3tools/t3code/pull/11",
    ]) {
      expect(
        selectInlineLinkedPullRequests(links, url, "open_pr").quickActionDuplicatesLinkedPr,
      ).toBe(false);
    }
  });

  it("formats native menu titles, subtitles, and SF Symbol icons by PR state", () => {
    const open = linkedPr(42);
    const merged = linkedPr(43, {
      snapshot: {
        state: "merged",
        title: "Shipped fix",
        headBranch: "change-43",
        baseBranch: "main",
        isDraft: false,
        updatedAt: null,
        syncedAt: "2026-09-08T00:00:00.000Z",
      },
    });
    const pending = linkedPr(44, { snapshot: null });

    expect(linkedPullRequestMenuTitle(open)).toBe("PR #42");
    expect(linkedPullRequestMenuIcon(open)).toBe(PullRequestGlyph.pullRequest);
    expect(linkedPullRequestMenuSubtitle(open)).toBe("Open · Change 42");

    expect(linkedPullRequestMenuIcon(merged)).toBe(PullRequestGlyph.merged);
    expect(linkedPullRequestMenuSubtitle(merged)).toBe("Merged · Shipped fix");

    expect(
      linkedPullRequestMenuIcon(linkedPr(46, { snapshot: { ...open.snapshot!, isDraft: true } })),
    ).toBe("pencil.circle");
    expect(
      linkedPullRequestMenuIcon(
        linkedPr(47, { snapshot: { ...merged.snapshot!, state: "closed", isDraft: true } }),
      ),
    ).toBe("xmark.circle");

    expect(linkedPullRequestMenuIcon(pending)).toBe(PullRequestGlyph.pullRequest);
    expect(linkedPullRequestMenuSubtitle(pending)).toBe("Waiting for host state");

    const longTitle = linkedPr(45, {
      snapshot: {
        state: "open",
        title: "fix(client-runtime): highlight Node eval scripts after DNS, ICU, and V8 options",
        headBranch: "change-45",
        baseBranch: "main",
        isDraft: false,
        updatedAt: null,
        syncedAt: "2026-09-08T00:00:00.000Z",
      },
    });
    const truncated = linkedPullRequestMenuSubtitle(longTitle);
    expect(truncated.length).toBeLessThanOrEqual(44);
    expect(truncated.endsWith("…")).toBe(true);
  });
});
