#!/usr/bin/env node
// upstream-morph-map.json records where the fork reshaped upstream code and what
// must survive a merge. This reads it for people and agents; it resolves nothing.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const MAP_PATH = "release-ops/upstream-morph-map.json";
const REPO_ROOT = NodePath.dirname(import.meta.dirname);
const PATH_FIELDS = ["upstream", "local", "tests"];

const isText = (value) => typeof value === "string" && value.trim() !== "";

// Matching is exact, so a path Git would spell differently could never match.
const isRepoPath = (path) =>
  !path.includes("\\") &&
  !path.endsWith("/") &&
  !NodePath.posix.isAbsolute(path) &&
  path !== "." &&
  path.split("/")[0] !== ".." &&
  NodePath.posix.normalize(path) === path;

function findStructureProblems(map) {
  if (map?.version !== 1) return ["version must be 1"];
  if (!Array.isArray(map.entries) || map.entries.length === 0) {
    return ["entries must be a nonempty array"];
  }
  const problems = [];
  const ids = new Set();
  for (const [index, entry] of map.entries.entries()) {
    const label = isText(entry?.id) ? entry.id : `entries[${index}]`;
    if (!isText(entry?.id)) problems.push(`${label}: id must be nonempty text`);
    else if (ids.has(entry.id)) problems.push(`${label}: duplicate id`);
    ids.add(entry?.id);
    if (!isText(entry?.invariant)) problems.push(`${label}: invariant must be nonempty text`);
    for (const field of [...PATH_FIELDS, "symbols"]) {
      const values = entry?.[field];
      if (!Array.isArray(values) || values.length === 0 || !values.every(isText)) {
        problems.push(`${label}: ${field} must be a nonempty array of nonempty text`);
      } else if (field !== "symbols") {
        for (const path of values.filter((value) => !isRepoPath(value))) {
          problems.push(`${label}: ${field} path is not a repository file path: ${path}`);
        }
      }
    }
  }
  return problems;
}

// Upstream paths are not checked: the fork may have moved or deleted them.
function findStalePaths(map) {
  return map.entries.flatMap((entry) =>
    ["local", "tests"].flatMap((field) =>
      entry[field]
        .filter(
          (path) =>
            !NodeFS.statSync(NodePath.join(REPO_ROOT, path), { throwIfNoEntry: false })?.isFile(),
        )
        .map((path) => `${entry.id}: ${field} file is missing: ${path}`),
    ),
  );
}

function report(map, incoming) {
  const relevant = map.entries.flatMap((entry) => {
    const touched = [...new Set([...entry.upstream, ...entry.local])].filter((path) =>
      incoming.has(path),
    );
    return touched.length > 0 ? [{ entry, touched }] : [];
  });
  console.log(`--- fork changes to recheck by hand (advisory, from ${MAP_PATH}) ---`);
  if (relevant.length === 0) console.log("none");
  for (const { entry, touched } of relevant) {
    console.log(`${entry.id}: ${entry.invariant}`);
    console.log(`    incoming: ${touched.join(", ")}`);
    console.log(`    local:    ${entry.local.join(", ")}`);
    console.log(`    symbols:  ${entry.symbols.join(", ")}`);
    console.log(`    tests:    ${entry.tests.join(", ")}`);
  }
}

function fail(problems) {
  for (const problem of problems) console.error(`${MAP_PATH}: ${problem}`);
  process.exit(1);
}

const command = process.argv[2];
if (command !== "check" && command !== "report") {
  // --no-renames makes Git list a moved file under its former path too.
  console.error(`Usage:
  node release-ops/upstream-morph-map.mjs check
      validate the map and confirm its local and test files exist
  git diff --no-renames --name-only -z HEAD...<ref> | node release-ops/upstream-morph-map.mjs report
      list the entries those incoming paths touch`);
  process.exit(2);
}

let map;
try {
  map = JSON.parse(NodeFS.readFileSync(NodePath.join(REPO_ROOT, MAP_PATH), "utf8"));
} catch (error) {
  fail([error.message]);
}
const structureProblems = findStructureProblems(map);
if (structureProblems.length > 0) fail(structureProblems);

if (command === "report") {
  report(map, new Set(NodeFS.readFileSync(0, "utf8").split("\0")));
} else {
  const stalePaths = findStalePaths(map);
  if (stalePaths.length > 0) fail(stalePaths);
  console.log(`morph map clean: ${map.entries.length} entries`);
}
