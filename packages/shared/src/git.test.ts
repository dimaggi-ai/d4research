import type { VcsStatusRemoteResult, VcsStatusResult } from "@d4research/contracts/git";
import { SourceControlProviderKind } from "@d4research/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import {
  applyGitStatusStreamEvent,
  branchNameFromTitle,
  formatGeneratedBranchName,
  isBareGitConfig,
  isTemporaryWorktreeBranch,
  normalizeGitRemoteUrl,
  parseGitRemoteRepository,
  parseOriginUrlFromGitConfig,
  refSearchMatches,
  resolveAutoFeatureBranchName,
  sanitizeFeatureBranchName,
  WORKTREE_BRANCH_PREFIX,
} from "./git.ts";

describe("normalizeGitRemoteUrl", () => {
  it("canonicalizes equivalent GitHub remotes across protocol variants", () => {
    expect(normalizeGitRemoteUrl("git@github.com:T3Tools/T3Code.git")).toBe(
      "github.com/t3tools/t3code",
    );
    expect(normalizeGitRemoteUrl("https://github.com/T3Tools/T3Code.git")).toBe(
      "github.com/t3tools/t3code",
    );
    expect(normalizeGitRemoteUrl("ssh://git@github.com/T3Tools/T3Code")).toBe(
      "github.com/t3tools/t3code",
    );
    expect(normalizeGitRemoteUrl("https://github.com/T3Tools/T3Code.git?view=compact")).toBe(
      "github.com/t3tools/t3code",
    );
    expect(normalizeGitRemoteUrl("https://github.com/T3Tools/T3Code.git#section")).toBe(
      "github.com/t3tools/t3code",
    );
    expect(normalizeGitRemoteUrl("https://code.example.test/team/%C3%84pp.git")).toBe(
      normalizeGitRemoteUrl("git@code.example.test:team/Äpp.git"),
    );
    for (const remote of ["git@gitlab.bücher.de:grp/proj.git", "ssh://gitlab.bücher.de/grp/proj"]) {
      expect(normalizeGitRemoteUrl(remote)).toBe("gitlab.xn--bcher-kva.de/grp/proj");
    }
    expect(normalizeGitRemoteUrl("ssh://git@code.example.test/owner/repo.git.git")).toBe(
      normalizeGitRemoteUrl("git@code.example.test:owner/repo.git.git"),
    );
  });

  it("preserves nested group paths for providers like GitLab", () => {
    expect(normalizeGitRemoteUrl("git@gitlab.com:T3Tools/platform/T3Code.git")).toBe(
      "gitlab.com/t3tools/platform/t3code",
    );
    expect(normalizeGitRemoteUrl("https://gitlab.com/T3Tools/platform/T3Code.git")).toBe(
      "gitlab.com/t3tools/platform/t3code",
    );
  });

  it("drops explicit ports from URL-shaped remotes", () => {
    expect(normalizeGitRemoteUrl("https://gitlab.company.com:8443/team/project.git")).toBe(
      "gitlab.company.com/team/project",
    );
    expect(normalizeGitRemoteUrl("ssh://git@gitlab.company.com:2222/team/project.git")).toBe(
      "gitlab.company.com/team/project",
    );
  });

  it("keys a remote helper's address without its login", () => {
    expect(
      normalizeGitRemoteUrl("helper::https://deploy:s3cr3ttok@git.example.com/team/repo.git"),
    ).toBe("helper::git.example.com/team/repo");
    expect(normalizeGitRemoteUrl("Helper::ftp://deploy:s3cr3ttok@git.example.com/repo.git")).toBe(
      "helper::ftp://git.example.com/repo",
    );
    expect(
      parseGitRemoteRepository("helper::https://deploy:s3cr3ttok@git.example.com/team/repo"),
    ).toBe(null);
  });

  it("keys a one-segment URL remote by what names the repository", () => {
    expect(normalizeGitRemoteUrl("https://deploy:s3cr3ttok@git.example.com/Repo.git")).toBe(
      "https://git.example.com/repo",
    );
    expect(normalizeGitRemoteUrl("https://alice@corp.com:s3cr3ttok@git.example.com/repo.git")).toBe(
      "https://git.example.com/repo",
    );
    expect(normalizeGitRemoteUrl("https://0123abcd@git.example.com/repo.git?key=0123abcd#x")).toBe(
      "https://git.example.com/repo",
    );
    expect(normalizeGitRemoteUrl("ftp://deploy:s3cr3ttok@git.example.com/team/repo.git")).toBe(
      "ftp://git.example.com/team/repo",
    );
    expect(normalizeGitRemoteUrl("ssh://git:s3cr3ttok@git.example.com:2222/repo.git")).toBe(
      "ssh://git@git.example.com:2222/repo",
    );
    expect(normalizeGitRemoteUrl("ssh://alice@corp.com:s3cr3ttok@git.example.com/repo.git")).toBe(
      "ssh://alice@corp.com@git.example.com/repo",
    );
    expect(normalizeGitRemoteUrl("ssh://git@git.example.com/repo.git")).toBe(
      "ssh://git@git.example.com/repo",
    );
    expect(normalizeGitRemoteUrl("https://git.example.com/repo.git")).toBe(
      "https://git.example.com/repo",
    );
    expect(normalizeGitRemoteUrl("https://git.example.com/repo@v2.git")).toBe(
      "https://git.example.com/repo@v2",
    );
    expect(normalizeGitRemoteUrl("/srv/git/Repo.git")).toBe("/srv/git/repo");
  });
});

describe("isBareGitConfig", () => {
  it("reads Git's numeric booleans without accepting invalid or overflowing values", () => {
    for (const value of [
      "true",
      "yes",
      "on",
      "1",
      "2",
      "-1",
      "+1",
      "01",
      "0x10",
      "1k",
      "1m",
      "1g",
      "2147483647",
      "-2147483648",
    ]) {
      expect(isBareGitConfig(`[core]\nbare = ${value}\n`), value).toBe(true);
    }
    for (const value of [
      "false",
      "no",
      "off",
      "0",
      "-0",
      "00",
      "0x0",
      "0k",
      "08",
      "1.5",
      "2no",
      "2g",
      "2147483648",
      "-2147483649",
    ]) {
      expect(isBareGitConfig(`[core]\nbare = ${value}\n`), value).toBe(false);
    }
    expect(isBareGitConfig("[core]\nbare = 2\nbare = 0\n")).toBe(false);
    expect(isBareGitConfig("[core]\nbare = false\nbare = -2\n")).toBe(true);
    expect(isBareGitConfig('[core]\nbare = " 1"\n')).toBe(true);
    expect(isBareGitConfig('[core]\nbare = "1 "\n')).toBe(false);
  });

  it("keeps reading past U+2028 and U+2029 inside comments", () => {
    expect(isBareGitConfig("[core] # note\u2028more\nbare = true\n")).toBe(true);
    expect(isBareGitConfig("[core]\nbare # note\u2029more\n")).toBe(true);
  });
});

describe("parseOriginUrlFromGitConfig", () => {
  it("reads the origin url and ignores other remotes", () => {
    const config = [
      "[core]",
      "\trepositoryformatversion = 0",
      '[remote "upstream"]',
      "\turl = https://github.com/other/repo.git",
      '[remote "origin"]',
      "\turl = git@github.com:pingdotgg/t3code.git",
      "\tfetch = +refs/heads/*:refs/remotes/origin/*",
      '[branch "main"]',
      "\tremote = origin",
    ].join("\n");
    expect(parseOriginUrlFromGitConfig(config)).toBe("git@github.com:pingdotgg/t3code.git");
  });

  it("forgets only the remote whose URL list Git resets", () => {
    const config = [
      '[remote "origin"]',
      "url = https://example.com/acme/old.git",
      '[remote "upstream"]',
      "url = https://example.com/acme/upstream.git",
      '[remote "origin"]',
      "url =",
    ].join("\n");
    expect(parseOriginUrlFromGitConfig(config)).toBe("https://example.com/acme/upstream.git");
    const moved = [
      config,
      "url = https://example.com/acme/new.git",
      "url = https://example.com/acme/mirror.git",
    ].join("\n");
    expect(parseOriginUrlFromGitConfig(moved)).toBe("https://example.com/acme/new.git");
    expect(parseOriginUrlFromGitConfig(`${moved}\nurl = " " # keep`)).toBe(
      "https://example.com/acme/new.git",
    );
    expect(parseOriginUrlFromGitConfig(`${moved}\nurl = "" # clear`)).toBe(
      "https://example.com/acme/upstream.git",
    );
  });

  it("decodes the escapes Git writes into config values", () => {
    const config = '[remote "origin"]\n\turl = "/srv/a\\tb\\nc\\bd\\\\e\\"f.git"';
    expect(parseOriginUrlFromGitConfig(config)).toBe('/srv/a\tb\nc\bd\\e"f.git');
  });

  it("handles whitespace around quotes as Git does", () => {
    for (const [value, expected] of [
      ['" /srv/a b "', " /srv/a b "],
      ['"" /srv/y', "/srv/y"],
      ['/srv/z ""', "/srv/z "],
      ["/srv/a\tb", "/srv/a b"],
      ['/srv/a   "" b', "/srv/a    b"],
      ['"\\t/srv/t" # note', "\t/srv/t"],
      ["/srv/q   # note", "/srv/q"],
    ]) {
      const config = `[remote "origin"]\n\turl = ${value}`;
      expect(parseOriginUrlFromGitConfig(config), value).toBe(expected);
    }
  });

  it("reads no origin from a whitespace-only first URL", () => {
    for (const value of ['" "', '"\\t"']) {
      const config = `[remote "origin"]\n\turl = ${value}\n\turl = https://github.com/example/second.git`;
      expect(parseOriginUrlFromGitConfig(config), value).toBeNull();
    }
  });

  it("reads a remote header that follows a UTF-8 BOM", () => {
    const config = '\uFEFF[remote "origin"]\n\turl = https://github.com/acme/repo.git';
    expect(parseOriginUrlFromGitConfig(config)).toBe("https://github.com/acme/repo.git");
  });

  it.each(["upstream"])(
    "falls back to the first remote when there is no origin: %s",
    (remoteName) => {
      const config = [
        `[remote "${remoteName}"]`,
        "\turl = https://github.com/acme/repo.git",
        '[remote "fork"]',
        "\turl = https://github.com/me/repo.git",
      ].join("\n");
      expect(parseOriginUrlFromGitConfig(config)).toBe("https://github.com/acme/repo.git");
    },
  );
});

describe("refSearchMatches", () => {
  it("matches composed and decomposed accents and keeps literal matches", () => {
    expect(refSearchMatches("fix/cafe\u0301", "CAF\u00c9")).toBe(true);
    expect(refSearchMatches("fix/caf\u00e9", "cafe\u0301")).toBe(true);
    expect(refSearchMatches("fix/caf\u00e9\u0327", "caf\u00e9")).toBe(true);
    expect(refSearchMatches("feat/caf\u00e9-bar", "cafe-bar")).toBe(true);
  });
});

describe("isTemporaryWorktreeBranch", () => {
  it("matches generated temporary worktree refs", () => {
    expect(isTemporaryWorktreeBranch(`${WORKTREE_BRANCH_PREFIX}/deadbeef`)).toBe(true);
    expect(isTemporaryWorktreeBranch(` ${WORKTREE_BRANCH_PREFIX}/deadbeef `)).toBe(true);
    expect(isTemporaryWorktreeBranch(`${WORKTREE_BRANCH_PREFIX}/DEADBEEF`)).toBe(true);
  });

  it("rejects non-temporary refName names", () => {
    expect(isTemporaryWorktreeBranch(`${WORKTREE_BRANCH_PREFIX}/feature/demo`)).toBe(false);
    expect(isTemporaryWorktreeBranch("main")).toBe(false);
    expect(isTemporaryWorktreeBranch(`${WORKTREE_BRANCH_PREFIX}/deadbeef-extra`)).toBe(false);
  });
});

describe("applyGitStatusStreamEvent", () => {
  it("preserves local-only fields when applying a remote update", () => {
    const current: VcsStatusResult = {
      isRepo: true,
      sourceControlProvider: {
        kind: SourceControlProviderKind.make("github"),
        name: "GitHub",
        baseUrl: "https://github.com",
      },
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "feature/demo",
      hasWorkingTreeChanges: true,
      workingTree: {
        files: [{ path: "src/demo.ts", insertions: 1, deletions: 0 }],
        insertions: 1,
        deletions: 0,
      },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    };

    const remote: VcsStatusRemoteResult = {
      hasUpstream: true,
      aheadCount: 2,
      behindCount: 1,
      pr: null,
    };

    expect(applyGitStatusStreamEvent(current, { _tag: "remoteUpdated", remote })).toEqual({
      ...current,
      hasUpstream: true,
      aheadCount: 2,
      behindCount: 1,
      pr: null,
    });
  });
});

describe("sanitizeFeatureBranchName", () => {
  it.each(["feature", "fix", "team/jules"])("preserves the %s namespace", (namespace) => {
    expect(sanitizeFeatureBranchName(`${namespace}/refine-toolbar`)).toBe(
      namespace === "feature" ? "feature/refine-toolbar" : `feature/${namespace}/refine-toolbar`,
    );
  });

  it("sanitizes an explicit namespace before preserving it", () => {
    expect(sanitizeFeatureBranchName(' "FIX//Calendar recruitment filter" ')).toBe(
      "feature/fix/calendar-recruitment-filter",
    );
  });

  // regression: #15615 generated branch namespaces are preserved
  it.each([
    ["refine toolbar", "feature/refine-toolbar"],
    ["", "feature/update"],
    [" /?. / ", "feature/update"],
    ["fix///", "feature/fix"],
  ])("keeps the fallback for unprefixed input %s", (input, expected) => {
    expect(sanitizeFeatureBranchName(input)).toBe(expected);
  });

  it("keeps the existing length limit for namespaced branches", () => {
    expect(sanitizeFeatureBranchName(`fix/${"x".repeat(80)}`)).toBe(
      `feature/fix/${"x".repeat(60)}`,
    );
  });

  it("keeps accented letters as their plain letters", () => {
    expect(sanitizeFeatureBranchName("fix/Añadir validación del café")).toBe(
      "feature/fix/anadir-validacion-del-cafe",
    );
  });

  it("keeps words with letters that have no Unicode decomposition whole", () => {
    expect(sanitizeFeatureBranchName("Größe der Straße korrigieren")).toBe(
      "feature/grosse-der-strasse-korrigieren",
    );
    expect(sanitizeFeatureBranchName("fix/Đặt tên")).toBe("feature/fix/dat-ten");
    expect(sanitizeFeatureBranchName("Napraw błąd w żółtym przycisku")).toBe(
      "feature/napraw-blad-w-zoltym-przycisku",
    );
  });
});

describe("resolveAutoFeatureBranchName", () => {
  it("resolves case-insensitive collisions within the generated namespace", () => {
    expect(
      resolveAutoFeatureBranchName(
        ["FEATURE/FIX/refine-toolbar", "feature/fix/refine-toolbar-2"],
        "fix/refine-toolbar",
      ),
    ).toBe("feature/fix/refine-toolbar-3");
  });

  it("keeps the fallback when no preferred branch is supplied", () => {
    expect(resolveAutoFeatureBranchName(["feature/update"])).toBe("feature/update-2");
  });

  it.each([
    ["fix/name", ["feature/fix"], "feature/fix-2/name"],
    ["team/jules/fix/name", ["feature/team/jules"], "feature/team/jules-2/fix/name"],
    ["fix/name", ["feature/fix/name/child"], "feature/fix/name-2"],
    ["FIX/name", ["FEATURE/FIX", "FEATURE/FIX-2"], "feature/fix-3/name"],
    ["fix/name", ["feature/fixes", "feature/fix/name-extra/child"], "feature/fix/name"],
    [undefined, ["feature", "feature-2"], "feature-3/update"],
  ])("resolves %s against namespace blockers %j", (preferredBranch, existingNames, expected) => {
    expect(resolveAutoFeatureBranchName(existingNames, preferredBranch)).toBe(expected);
  });
});

describe("branchNameFromTitle", () => {
  it.each([
    [
      "Fix the login redirect when the session has expired",
      "fix-the-login-redirect-when-the-session",
    ],
    ["Größe in src/ui.ts", "grosse-in-src-ui-ts"],
    // Letters that a name would lose, or none at all.
    ["修复 login", null],
    ["#1234", null],
  ])("names %j", (title, expected) => {
    expect(branchNameFromTitle(title)).toBe(expected);
  });
});

describe("formatGeneratedBranchName", () => {
  it.each(["t3code", "t3code/"])("joins static prefix %s with one slash", (prefix) => {
    expect(
      formatGeneratedBranchName("Add Search", { mode: "static", prefix, instructions: "" }),
    ).toBe("t3code/add-search");
  });
  it("supports an empty prefix and preserves user prefix casing", () => {
    expect(
      formatGeneratedBranchName("Add Search", { mode: "static", prefix: "", instructions: "" }),
    ).toBe("add-search");
    expect(
      formatGeneratedBranchName("Add Search", {
        mode: "static",
        prefix: "Team/Julius/",
        instructions: "",
      }),
    ).toBe("Team/Julius/add-search");
  });
  it.each([
    [" Team / Jules.lock/", "Team/Jules-lock/add-search"],
    ["-team//feature@{new}", "team/feature-new/add-search"],
    [" /?. / ", "add-search"],
  ])("normalizes invalid static prefix %s", (prefix, expected) => {
    expect(
      formatGeneratedBranchName("Add Search", { mode: "static", prefix, instructions: "" }),
    ).toBe(expected);
  });
  it("uses the model's semantic prefix without the stored static prefix", () => {
    expect(
      formatGeneratedBranchName("feat/Add Search", {
        mode: "semantic",
        prefix: "t3code",
        instructions: "",
      }),
    ).toBe("feat/add-search");
  });
});
