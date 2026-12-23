#!/usr/bin/env node
// Turns "T3 Code" in the visible copy into "d4research" and moves each translation to its new key:
// the catalogs key a message by a hash of its English text. `merge-upstream.sh rename` runs this.
// Server and provider text is left alone: agents read it, and some of it is matched later.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const APPS = ["apps/web", "apps/desktop", "apps/mobile"];
const SOURCES = [
  ...APPS.map((app) => `${app}/src`),
  "apps/desktop/gnome-extension",
  "packages/client-runtime/src",
  "packages/shared/src",
];
const CATALOGS = "src/i18n/translations";

const COMMENT = /^\s*(\/\/|\*|\/\*|\{\/\*)/;
// Folder names of earlier releases, kept so existing installs migrate.
const LEGACY_NAME = /legacy: "T3 Code|const V1_PROFILE_NAMES =/;

export const brand = (text) => text.replace(/T3(\s+|\u00a0)Code/g, "d4research");

export function brandSource(source) {
  return source
    .split("\n")
    .map((line) => (COMMENT.test(line) || LEGACY_NAME.test(line) ? line : brand(line)))
    .join("\n");
}

/** Moves each translation to the key its renamed English message now has. */
export function rekey(oldEnglish, newEnglish, translations) {
  const keyByMessage = new Map(
    Object.entries(newEnglish).map(([key, message]) => [JSON.stringify(message), key]),
  );
  const moved = {};
  for (const [key, translation] of Object.entries(translations)) {
    const message = oldEnglish[key];
    const target =
      message === undefined || newEnglish[key] !== undefined
        ? key
        : (keyByMessage.get(brand(JSON.stringify(message))) ?? key);
    // A translation already under the new key was written for the renamed text.
    if (target !== key && translations[target] !== undefined) continue;
    moved[target] = JSON.parse(brand(JSON.stringify(translation)));
  }
  return moved;
}

const readJson = (file) => JSON.parse(NodeFS.readFileSync(file, "utf8"));

function main() {
  const root = NodeChildProcess.execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  process.chdir(root);
  const files = NodeChildProcess.execFileSync("git", ["ls-files", "--", ...SOURCES], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\n")
    .filter((file) => /\.(tsx?|jsx?|html)$/.test(file) && !/\.(test|spec)\./.test(file))
    .filter((file) => NodeFS.existsSync(file));
  let renamed = 0;
  for (const file of files) {
    const source = NodeFS.readFileSync(file, "utf8");
    if (!source.includes("T3")) continue;
    const next = brandSource(source);
    if (next === source) continue;
    NodeFS.writeFileSync(file, next);
    renamed += 1;
  }

  const before = APPS.map((app) => {
    const dir = NodePath.join(app, CATALOGS);
    return {
      app,
      dir,
      catalogs: new Map(
        NodeFS.readdirSync(dir)
          .filter((name) => name.endsWith(".json"))
          .map((name) => [name, readJson(NodePath.join(dir, name))]),
      ),
    };
  }).filter(({ catalogs }) =>
    [...catalogs.values()].some((catalog) => /T3(\s+|\u00a0)Code/.test(JSON.stringify(catalog))),
  );
  for (const { app, dir, catalogs } of before) {
    NodeChildProcess.execFileSync("vp", ["run", "i18n:generate"], { cwd: app, stdio: "ignore" });
    const english = readJson(NodePath.join(dir, "en.json"));
    for (const [name, catalog] of catalogs) {
      if (name === "en.json") continue;
      const moved = rekey(catalogs.get("en.json"), english, catalog);
      NodeFS.writeFileSync(NodePath.join(dir, name), `${JSON.stringify(moved, null, 2)}\n`);
    }
  }
  if (before.length > 0) {
    NodeChildProcess.execFileSync("vp", ["fmt", ...before.map(({ dir }) => dir)], {
      stdio: "ignore",
    });
  }
  console.log(`brand-copy: ${renamed} source file(s), ${before.length} catalog set(s) renamed`);
}

if (
  process.argv[1] &&
  NodeURL.fileURLToPath(import.meta.url) === NodeFS.realpathSync(process.argv[1])
) {
  main();
}
