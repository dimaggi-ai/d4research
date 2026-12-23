// oxlint-disable effecttsgo/node-builtin-import -- Runs the real CLI on disposable directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeZlib from "node:zlib";
import { describe, expect, it } from "vite-plus/test";

const script = NodePath.join(import.meta.dirname, "stage-static-assets.mjs");
const MAIN = "assets/index-AbC_12-x.js";
const LARGE_JS = "console.log('hello');\n".repeat(200);

function createFixture(manifest: unknown = { "index.html": { file: MAIN } }) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "d4-stage-assets-"));
  const client = NodePath.join(root, "client");
  const output = NodePath.join(root, "output");
  const write = (path: string, content: string | Uint8Array) => {
    const target = NodePath.join(client, path);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, content);
  };
  write(".vite/manifest.json", typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  write(MAIN, LARGE_JS);
  return {
    root,
    client,
    output,
    write,
    /** Moves a client path out of the build and leaves a symlink to it. */
    replaceWithSymlink: (path: string) => {
      const moved = NodePath.join(root, "moved");
      NodeFS.renameSync(NodePath.join(client, path), moved);
      NodeFS.symlinkSync(moved, NodePath.join(client, path));
    },
    run: (target = output) =>
      NodeChildProcess.spawnSync(NodeProcess.execPath, [script, client, target], {
        encoding: "utf8",
      }),
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

type Fixture = ReturnType<typeof createFixture>;

describe("stage-static-assets", () => {
  it("publishes only eligible manifest assets, with gzip files where they save space", () => {
    const random = NodeCrypto.randomBytes(4096);
    using fixture = createFixture({
      "index.html": {
        file: MAIN,
        css: ["assets/index-12345678.css"],
        assets: ["assets/worker-abcdefgh.js", "assets/font-abcdefgh.woff2"],
      },
      again: { file: MAIN },
      random: { file: "assets/random-abcdefgh.js" },
      html: { file: "index.html" },
      map: { file: "assets/index-AbC_12-x.js.map" },
      unhashed: { file: "assets/plain.js" },
      nested: { file: "assets/nested/index-abcdefgh.js" },
      traversal: { file: "assets/../../secret-abcdefgh.js" },
      absolute: { file: "/assets/index-abcdefgh.js" },
    });
    fixture.write("assets/index-12345678.css", "a{}".padEnd(1023));
    fixture.write("assets/worker-abcdefgh.js", "x".repeat(1024));
    fixture.write("assets/random-abcdefgh.js", random);
    for (const path of [
      "index.html",
      "assets/font-abcdefgh.woff2",
      "assets/index-AbC_12-x.js.map",
      "assets/plain.js",
      "assets/nested/index-abcdefgh.js",
      "assets/unlisted-abcdefgh.js",
      "../secret-abcdefgh.js",
    ]) {
      fixture.write(path, "must not be published");
    }

    const result = fixture.run();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(NodeFS.readdirSync(fixture.output)).toEqual(["assets"]);
    const assets = NodePath.join(fixture.output, "assets");
    expect(NodeFS.readdirSync(assets).toSorted()).toEqual([
      "index-12345678.css",
      "index-AbC_12-x.js",
      "index-AbC_12-x.js.gz",
      "random-abcdefgh.js",
      "worker-abcdefgh.js",
      "worker-abcdefgh.js.gz",
    ]);
    expect(NodeFS.readFileSync(NodePath.join(fixture.output, MAIN), "utf8")).toBe(LARGE_JS);
    expect(
      NodeZlib.gunzipSync(NodeFS.readFileSync(NodePath.join(fixture.output, `${MAIN}.gz`))),
    ).toEqual(Buffer.from(LARGE_JS));
    expect(NodeFS.readFileSync(NodePath.join(assets, "random-abcdefgh.js"))).toEqual(random);
    expect(NodeFS.statSync(fixture.output).mode & 0o777).toBe(0o755);
    expect(NodeFS.readdirSync(fixture.root).toSorted()).toEqual([
      "client",
      "output",
      "secret-abcdefgh.js",
    ]);
  });

  it.each<[string, unknown, ((fixture: Fixture) => void) | undefined, string]>([
    ["malformed JSON", "{", undefined, "JSON"],
    ["a non-object manifest", [], undefined, "Invalid Vite manifest"],
    ["an entry without a file", { a: {} }, undefined, "Invalid Vite manifest entry"],
    ["a non-array css field", { a: { file: MAIN, css: MAIN } }, undefined, "manifest entry"],
    ["a non-string asset", { a: { file: MAIN, assets: [1] } }, undefined, "manifest entry"],
    ["no eligible assets", { a: { file: "index.html" } }, undefined, "No eligible assets"],
    [
      "a missing asset after another was staged",
      { a: { file: MAIN, css: ["assets/gone-abcdefgh.css"] } },
      undefined,
      "gone-abcdefgh.css",
    ],
    ["a symlinked asset", undefined, (f) => f.replaceWithSymlink(MAIN), "Not a regular file"],
    ["a symlinked assets/", undefined, (f) => f.replaceWithSymlink("assets"), "Not a real"],
    ["a symlinked .vite/", undefined, (f) => f.replaceWithSymlink(".vite"), "Not a real"],
    [
      "a symlinked manifest",
      undefined,
      (f) => f.replaceWithSymlink(".vite/manifest.json"),
      "Not a regular file",
    ],
  ])("refuses %s and leaves nothing behind", (_name, manifest, prepare, message) => {
    using fixture = createFixture(manifest);
    prepare?.(fixture);
    const before = NodeFS.readdirSync(fixture.root);
    const result = fixture.run();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^stage-static-assets: [^\n]+\n$/);
    expect(result.stderr).toContain(message);
    expect(NodeFS.readdirSync(fixture.root)).toEqual(before);
  });

  it("refuses an existing output, including a dangling symlink, and a missing parent", () => {
    using fixture = createFixture();
    NodeFS.mkdirSync(fixture.output);
    NodeFS.writeFileSync(NodePath.join(fixture.output, "keep"), "mine");
    const dangling = NodePath.join(fixture.root, "dangling");
    NodeFS.symlinkSync(NodePath.join(fixture.root, "nowhere"), dangling);
    const before = NodeFS.readdirSync(fixture.root);

    for (const target of [fixture.output, dangling]) {
      const result = fixture.run(target);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Output already exists");
    }
    const orphan = fixture.run(NodePath.join(fixture.root, "missing", "output"));
    expect(orphan.status).toBe(1);
    expect(orphan.stderr).toMatch(/^stage-static-assets: ENOENT/);
    expect(fixture.run("").status).toBe(2);
    expect(NodeFS.readdirSync(fixture.root)).toEqual(before);
    expect(NodeFS.readdirSync(fixture.output)).toEqual(["keep"]);
  });
});
