// oxlint-disable effecttsgo/node-builtin-import -- Runs the real merge helper in a disposable Git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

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
  for (const script of ["merge-upstream.sh", "upstream-morph-map.mjs"]) {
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
    commit,
    run: (command: string) => {
      const result = NodeChildProcess.spawnSync(
        "bash",
        ["release-ops/merge-upstream.sh", command],
        { cwd: root, encoding: "utf8" },
      );
      return { status: result.status, output: result.stdout + result.stderr };
    },
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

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
    fixture.git("branch", "d4research/upstream-rebrand");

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
