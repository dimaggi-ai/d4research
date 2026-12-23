// oxlint-disable effecttsgo/node-builtin-import -- Runs the real merge helper in a disposable Git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

// @ts-expect-error -- A plain script without type declarations.
import * as BrandCopy from "../release-ops/brand-copy.mjs";
// @ts-expect-error -- A plain script without type declarations.
import * as MergeResolve from "../release-ops/merge-resolve.mjs";

const { brandSource, rekey } = BrandCopy;
const { lostLines, mergeImports, mergeManifests, nearestVersion } = MergeResolve;

const releaseOps = NodePath.resolve(import.meta.dirname, "../release-ops");

const sidebar = {
  id: "sidebar-order",
  upstream: ["apps/former name.ts"],
  local: ["apps/local.ts"],
  symbols: ["useSidebarOrderMigration"],
  invariant: "Saved order survives.",
  tests: ["apps/local.test.ts"],
};
const history = {
  ...sidebar,
  id: "history",
  upstream: ["apps/history.ts"],
  local: ["apps/fork-history.ts"],
};

function createFixture(map: unknown) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "d4-morph-map-"));
  const write = (path: string, content: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, path), content);
  };
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const commit = () => {
    git("add", "-A");
    git("commit", "--no-verify", "-qm", "fixture");
  };
  for (const script of ["merge-upstream.sh", "merge-resolve.mjs", "upstream-morph-map.mjs"]) {
    write(`release-ops/${script}`, NodeFS.readFileSync(NodePath.join(releaseOps, script), "utf8"));
  }
  write("release-ops/upstream-morph-map.json", JSON.stringify(map));
  for (const path of [sidebar, history].flatMap((entry) => [
    ...entry.upstream,
    ...entry.local,
    ...entry.tests,
  ])) {
    write(path, `export const path = ${JSON.stringify(path)};\n`);
  }
  git("init", "-q", "-b", "main");
  git("config", "user.name", "fixture");
  git("config", "user.email", "fixture@localhost");
  git("config", "commit.gpgSign", "false");
  commit();
  return {
    root,
    git,
    write,
    commit,
    run: (...args: string[]) => {
      const result = NodeChildProcess.spawnSync(
        "bash",
        ["release-ops/merge-upstream.sh", ...args],
        { cwd: root, encoding: "utf8" },
      );
      return { status: result.status, output: result.stdout + result.stderr };
    },
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

describe("merge-upstream merge", () => {
  it("merges upstream edits beside a fork rename and settles routine conflicts", () => {
    using fixture = createFixture({ version: 1, entries: [sidebar] });
    const { git, write, commit, root } = fixture;
    const read = (path: string) => NodeFS.readFileSync(NodePath.join(root, path), "utf8");
    const catalog = "apps/web/src/i18n/translations/de.json";
    write("scripts/benchmark-client.mjs", "console.log('{}');\n");
    write("apps/rename.ts", 'import { a } from "@t3tools/a";\nexport const b = 1;\n');
    write("apps/docs/page.md", "one\n");
    write(catalog, '{ "kept": "alt", "gone": "weg" }\n');
    commit();
    git("checkout", "-qb", "upstream-main");
    write("apps/rename.ts", 'import { a } from "@t3tools/a";\nexport const b = 2;\n');
    write("apps/docs/page.md", "two\n");
    write(catalog, '{ "kept": "alt", "added": "neu" }\n');
    commit();
    git("checkout", "-q", "main");
    write("apps/rename.ts", 'import { a } from "@d4research/a";\nexport const b = 1;\n');
    git("rm", "-q", "apps/docs/page.md");
    write(catalog, '{ "kept": "unser", "gone": "weg" }\n');
    commit();
    git("remote", "add", "upstream", root);
    const upstream = NodeChildProcess.execFileSync("git", ["rev-parse", "upstream-main"], {
      cwd: root,
      encoding: "utf8",
    }).trim();

    const prepared = fixture.run("prepare", upstream);
    expect(prepared.status, prepared.output).toBe(0);
    const merged = fixture.run("merge");

    expect(merged.output).toContain("left to resolve by hand: 0");
    expect(read("apps/rename.ts")).toBe(
      'import { a } from "@d4research/a";\nexport const b = 2;\n',
    );
    expect(JSON.parse(read(catalog))).toEqual({ kept: "unser", added: "neu" });
    expect(NodeFS.existsSync(NodePath.join(root, "apps/docs/page.md"))).toBe(false);
  });
});

describe("merge-upstream morph map", () => {
  it.each([
    ["an upstream file under its former name", "apps/former name.ts", "sidebar-order"],
    ["a file the fork owns", "apps/fork-history.ts", "history"],
    ["no mapped file", "apps/local.test.ts", undefined],
  ])("preview reports %s when upstream renames it", (_name, path, expected) => {
    using fixture = createFixture({ version: 1, entries: [sidebar, history] });
    fixture.git("checkout", "-qb", "d4research/upstream-rebrand");
    fixture.git("mv", path, "apps/renamed.ts");
    fixture.commit();
    fixture.git("checkout", "-q", "main");

    const { status, output } = fixture.run("preview");

    expect(status, output).toBe(0);
    const reported = output.slice(output.indexOf("release-ops/upstream-morph-map.json"));
    expect(["sidebar-order", "history"].filter((id) => reported.includes(`${id}: `))).toEqual(
      expected ? [expected] : [],
    );
    if (expected) expect(reported).toContain(`incoming: ${path}\n`);
    else expect(reported).toContain("none");
  });

  it("preview stays advisory when the map is invalid", () => {
    using fixture = createFixture({ version: 2 });
    fixture.git("checkout", "-qb", "d4research/upstream-rebrand");
    fixture.git("commit", "--no-verify", "--allow-empty", "-qm", "upstream");
    fixture.git("checkout", "-q", "main");

    const { status, output } = fixture.run("preview");

    expect(status, output).toBe(0);
    expect(output).toContain("version must be 1");
    expect(output).toContain("morph map report unavailable");
  });

  it("check accepts a current map and names files that no longer exist", () => {
    using fixture = createFixture({ version: 1, entries: [sidebar] });
    // The fork may drop upstream's original file.
    NodeFS.rmSync(NodePath.join(fixture.root, "apps/former name.ts"));
    const current = fixture.run("check");
    expect(current.status, current.output).toBe(0);

    for (const path of ["apps/local.ts", "apps/local.test.ts"]) {
      NodeFS.rmSync(NodePath.join(fixture.root, path));
    }
    const stale = fixture.run("check");
    expect(stale.status).toBe(1);
    expect(stale.output).toContain("sidebar-order: local file is missing: apps/local.ts");
    expect(stale.output).toContain("sidebar-order: tests file is missing: apps/local.test.ts");
  });

  it.each([
    [{ version: 1, entries: [] }, "entries must be a nonempty array"],
    [{ version: 1, entries: [{ ...sidebar, symbols: [] }] }, "symbols must be a nonempty array"],
    [{ version: 1, entries: [{ ...sidebar, invariant: " " }] }, "invariant must be nonempty text"],
    [{ version: 1, entries: [sidebar, sidebar] }, "duplicate id"],
    [{ version: 1, entries: [{ ...sidebar, upstream: ["./apps/a.ts"] }] }, "not a repository file"],
  ])("check rejects a malformed map: %j", (map, problem) => {
    using fixture = createFixture(map);

    const { status, output } = fixture.run("check");

    expect(status).toBe(1);
    expect(output).toContain(problem);
  });
});

describe("merge-resolve", () => {
  it("merges manifests by key and reports the values both sides changed", () => {
    const disputed: Array<string> = [];
    const merged = mergeManifests(
      { version: "1", dependencies: { a: "1", b: "1", c: "1" } },
      { version: "0.2", dependencies: { a: "2", b: "1" } },
      { version: "2", dependencies: { a: "1", b: "3", c: "1", d: "1" } },
      disputed,
    );
    expect(merged).toEqual({ version: "0.2", dependencies: { a: "2", b: "3", d: "1" } });
    expect(disputed).toEqual(['version: ours "0.2", upstream "2"']);
  });

  it("combines imports from both sides and leaves other code to a person", () => {
    expect(
      mergeImports(
        'import { a, ours } from "x";\n',
        'import { a, gone } from "x";\n',
        'import { a, gone, theirs } from "x";\n',
      ),
    ).toBe('import { a, theirs, ours } from "x";\n');
    expect(mergeImports("run();\n", "", 'import { a } from "x";\n')).toBeNull();
  });

  it("finds the upstream version our copy came from and what a merge would drop", () => {
    expect(nearestVersion("one\ntwo\nfork\n", ["one\n", "one\ntwo\n", "one\ntwo\n"])).toEqual({
      index: 1,
      distance: 1,
    });
    expect(
      lostLines({
        base: "const shared = 1;\n",
        ours: "const shared = 1;\nconst fork = 1;\n",
        theirs: "const shared = 1;\nconst upstream = 1;\n",
        merged: "const shared = 1;\nconst fork = 1;\n",
      }),
    ).toEqual(["const upstream = 1;"]);
  });
});

describe("brand-copy", () => {
  it("renames visible copy and keeps comments and legacy folder names", () => {
    const kept = '// T3 Code comment\nconst V1_PROFILE_NAMES = ["T3 Code"];';
    expect(brandSource(`${kept}\nconst title = "Open T3 Code";`)).toBe(
      `${kept}\nconst title = "Open d4research";`,
    );
  });

  it("moves translations to the new key of a renamed message", () => {
    expect(
      rekey(
        { old: "Open T3 Code", same: "Close" },
        { new: "Open d4research", same: "Close" },
        { old: "Ouvrir T3 Code", same: "Fermer" },
      ),
    ).toEqual({ new: "Ouvrir d4research", same: "Fermer" });
  });
});
