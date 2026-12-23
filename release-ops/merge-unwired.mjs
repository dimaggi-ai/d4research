#!/usr/bin/env node
// Lists what upstream uses and the merged tree leaves unconnected or lacks: a fork's own screen
// does not call the helpers Git merges cleanly, and the unused code check then asks to delete them.
// Usage: node release-ops/merge-unwired.mjs [upstream-ref] [--all]
// Without --all, names that were already unconnected or missing before the merge are left out.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import { readBlobs, REMOVED } from "./merge-resolve.mjs";

const ROOTS = [
  "apps/web/src",
  "apps/mobile/src",
  "apps/desktop/src",
  "packages/client-runtime/src",
  "packages/shared/src",
];
const SOURCE = /\.tsx?$/;
const SKIPPED = /\.(test|stories)\.|\.d\.ts$|\/i18n\/|\/dev\/|test-?utils|fixtures?/;
const COMMENT = /\/\*.*?\*\/|(?<![:"'`])\/\/[^\n]*/gs;
const MODULE_PATH = /\b(?:from|import)\s*\(?\s*"[^"]*"/g;
const WORD = /[A-Za-z_$][\w$]*/g;
const EXPORT = /^export (?:async )?(?:function\*?|const|class) (\w+)/gm;
// A callback or method in a type, such as an option of a hook or an action of a store.
const MEMBER = /^\s+(?:readonly )?(\w+)\??: [(<]/gm;
// Server requests go through namespaces such as threadEnvironment.archive.
const REQUEST =
  /\b([a-z]\w*(?:Environment|EnvironmentThreads|EnvironmentThreadDetails))\s*\.\s*(\w+)/g;

const git = (args) =>
  NodeChildProcess.execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const isSource = (path) =>
  SOURCE.test(path) && !SKIPPED.test(path) && !REMOVED.some((prefix) => path.startsWith(prefix));

/** Reads the client sources of a commit, or of the working tree when `ref` is null. */
function readSources(ref) {
  const list = ref === null ? ["ls-files"] : ["ls-tree", "-r", "--name-only", ref];
  const paths = git([...list, "--", ...ROOTS])
    .split("\n")
    .filter(isSource);
  if (ref === null) {
    return new Map(
      paths
        .filter((path) => NodeFS.existsSync(path))
        .map((path) => [path, NodeFS.readFileSync(path, "utf8")]),
    );
  }
  const blobs = readBlobs(paths.map((path) => `${ref}:${path}`));
  return new Map(paths.map((path, position) => [path, blobs[position]]));
}

function index(sources) {
  const words = new Map();
  const requests = new Map();
  const add = (map, key, path) => {
    const paths = map.get(key) ?? new Map();
    paths.set(path, (paths.get(path) ?? 0) + 1);
    map.set(key, paths);
  };
  for (const [path, source] of sources) {
    // A module is often named after its hook, so its path would count as a use of that hook.
    const code = source.replace(COMMENT, "").replace(MODULE_PATH, "");
    for (const [word] of code.matchAll(WORD)) add(words, word, path);
    for (const [, scope, name] of code.matchAll(REQUEST)) add(requests, `${scope}.${name}`, path);
  }
  return { sources, words, requests };
}

export function findUnwired(ours, upstream) {
  const own = index(ours);
  const theirs = index(upstream);
  const found = new Map();
  const exported = new Set();
  for (const [path, source] of own.sources) {
    for (const [, name] of source.matchAll(EXPORT)) {
      exported.add(name);
      const uses = own.words.get(name);
      if (uses?.size !== 1 || uses.get(path) !== 1) continue;
      const users = [...(theirs.words.get(name)?.keys() ?? [])].filter((user) => user !== path);
      if (users.length > 0) found.set(`${name} (${path})`, users);
    }
    if (!theirs.sources.has(path)) continue;
    for (const [, name] of source.matchAll(MEMBER)) {
      const uses = own.words.get(name);
      const upstreamUses = theirs.words.get(name);
      if (uses?.size !== 1 || !uses.has(path) || !upstreamUses?.has(path)) continue;
      const users = [...upstreamUses.keys()].filter((user) => user !== path);
      if (users.length > 0) found.set(`${name} (${path})`, users);
    }
  }
  for (const [path, source] of theirs.sources) {
    if (!own.sources.has(path)) continue;
    for (const [, name] of source.matchAll(EXPORT)) {
      const users = [...theirs.words.get(name).keys()].filter((user) => user !== path);
      if (users.length > 0 && !own.words.has(name))
        found.set(`${name} is missing (${path})`, users);
    }
  }
  for (const [request, users] of theirs.requests) {
    if (exported.has(request.split(".")[0]) && !own.requests.has(request))
      found.set(`${request} is never called`, [...users.keys()]);
  }
  return found;
}

function main(args) {
  const all = args.includes("--all");
  const upstream = args.find((arg) => !arg.startsWith("--")) ?? "d4research/upstream-rebrand";
  const found = findUnwired(readSources(null), readSources(upstream));
  if (!all) {
    const merging = git(["rev-parse", "--git-path", "MERGE_HEAD"]).trim();
    const before = NodeFS.existsSync(merging) ? "HEAD" : "HEAD^1";
    const known = findUnwired(readSources(before), readSources(`${upstream}^1`));
    for (const name of known.keys()) found.delete(name);
  }
  for (const [name, users] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`${name}\n    upstream: ${users.slice(0, 3).join(", ")}`);
  }
  console.log(`${found.size} upstream names are missing or not connected here.`);
}

if (import.meta.main) main(process.argv.slice(2));
