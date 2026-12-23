#!/usr/bin/env node
// Settles the merge conflicts that have one right answer, so only real decisions are left.
// The rules are the ones in docs/operations/upstream-merge.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Removed from the fork. A path that HEAD still has is never touched, so files kept
// inside one of these folders merge like any other code.
export const REMOVED = [
  "infra/",
  ".github/workflows/deploy-relay.yml",
  ".github/workflows/mobile-nitro-cd.yml",
  ".github/workflows/relay-preview",
  ".github/workflows/web-preview.yml",
  ".github/actions/build-nitro-android/",
  ".github/scripts/relay-state-output.test.cjs",
  ".task-cache.json",
  "apps/server/src/relay/",
  "apps/server/src/telemetry/",
  "apps/server/src/cloud/",
  "apps/server/src/cli/connect",
  "apps/server/src/cli/up.connect.test.ts",
  "apps/server/src/observability/Otlp",
  "apps/server/src/speech/CloudSpeech.",
  "apps/server/src/speech/OpenRouterSignIn.",
  "apps/desktop/src/app/DesktopClerk.",
  "apps/web/src/cloud/",
  "apps/web/src/components/files/fileTreeDragMention.",
  "apps/web/src/components/files/fileTreePathReconciliation.",
  "apps/web/src/components/clerk/",
  "apps/web/src/components/cloud/",
  "apps/web/src/components/ConnectDeviceApprovalCoordinator.tsx",
  "apps/web/src/components/settings/CloudVoiceConfiguration.",
  "apps/web/src/components/settings/ConnectDeviceApprovalSettings.tsx",
  "apps/web/src/components/settings/OpenRouterSignIn.tsx",
  "apps/web/src/components/settings/Telemetry",
  "apps/web/src/lib/telemetryFleet.",
  "apps/web/src/observability/",
  "apps/web/src/routes/connect.tsx",
  "apps/web/src/state/connectMcpApproval.ts",
  "apps/web/src/state/relay.ts",
  "apps/web/vercel.ts",
  "apps/mobile/clerk-theme.json",
  "apps/mobile/src/features/cloud/",
  "apps/mobile/src/features/observability/",
  "apps/mobile/src/features/connection/ConnectDeviceApprovalCoordinator.tsx",
  "apps/mobile/src/features/connection/connectDeviceApproval.",
  "apps/mobile/src/features/settings/CloudVoiceSection.tsx",
  "apps/mobile/src/features/settings/OpenRouterSignIn.tsx",
  "apps/mobile/src/features/settings/SettingsRouteScreen.logic.",
  "apps/mobile/src/state/relay.ts",
  "apps/mobile-nitro/",
  "apps/docs/",
  "docs/internals/06_t3-connect.md",
  "docs/internals/08_product-analytics.md",
  "docs/operations/02_connect-setup.md",
  "docs/operations/05_relay-observability.md",
  "docs/user/guest-links.md",
  "docs/user/home-screen-widgets.md",
  "docs/user/mobile-notifications.md",
  "docs/user/t3-connect-troubleshooting.md",
  "docs/user/telemetry.md",
  "packages/client-runtime/src/connectDeviceNotices.",
  "packages/client-runtime/src/relay/",
  "packages/client-runtime/src/state/connectMcpApproval.ts",
  "packages/client-runtime/src/state/relayDiscovery.ts",
  "packages/client-runtime/testkit/FakeRelay.ts",
  "packages/contracts/src/relay",
  "packages/shared/src/otelEnvironment.",
  "packages/shared/src/relay",
  "packages/shared/src/telemetryId.",
  "patches/@clerk__",
  "patches/nitro-ui-",
];
const TRANSLATIONS = /^apps\/[^/]+\/src\/i18n\/translations\/[^/]+\.json$/;

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** Merges two catalogs key by key. When both sides changed a key, ours wins. */
export function mergeCatalogs(base, ours, theirs) {
  const merged = {};
  for (const [key, value] of Object.entries(ours)) {
    if (key in theirs) merged[key] = same(value, base[key]) ? theirs[key] : value;
    else if (!(key in base) || !same(value, base[key])) merged[key] = value;
  }
  for (const [key, value] of Object.entries(theirs)) {
    if (!(key in ours) && !(key in base)) merged[key] = value;
  }
  return merged;
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
// `{ "types": "./a.ts", "default": "./a.ts" }` and `"./a.ts"` export the same file.
const exported = (value) =>
  isObject(value) && Object.keys(value).join() === "types,default" && value.types === value.default
    ? value.default
    : value;

/**
 * Merges two package manifests key by key. When both sides changed a value, ours wins and
 * the key is added to `disputed`, so a person can check it.
 */
export function mergeManifests(base, ours, theirs, disputed = [], path = []) {
  const merged = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const [middle, left, right] = [base, ours, theirs].map((side) => exported(side[key]));
    let value;
    if (same(left, middle) || same(left, right)) value = right;
    else if (same(right, middle)) value = left;
    else if (isObject(left) && isObject(right))
      value = mergeManifests(isObject(middle) ? middle : {}, left, right, disputed, [...path, key]);
    else {
      value = left;
      disputed.push(
        `${[...path, key].join(" > ")}: ours ${JSON.stringify(left)}, upstream ${JSON.stringify(right)}`,
      );
    }
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

const HUNK =
  /^<<<<<<< [^\n]*\n([\s\S]*?)^\|\|\|\|\|\|\|[^\n]*\n([\s\S]*?)^=======\n([\s\S]*?)^>>>>>>> [^\n]*\n/gm;
const SPECIFIER = /^\s*(?:type )?[\w$]+(?: as [\w$]+)?,$/;
const IMPORT =
  /import (type )?(?:([\w$]+)(?:, )?)?(?:\{([^}]*)\}|(\* as [\w$]+))? ?(?:from )?("[^"]+");\n/y;

/** The imported names in a run of import statements, or null when it holds anything else. */
function importedNames(text) {
  const names = new Map();
  IMPORT.lastIndex = 0;
  while (IMPORT.lastIndex < text.length) {
    if (text[IMPORT.lastIndex] === "\n") {
      IMPORT.lastIndex += 1;
      continue;
    }
    const start = IMPORT.lastIndex;
    const match = IMPORT.exec(text);
    if (match === null) return null;
    const [statement, type = "", fallback, braces, namespace, source] = match;
    if (braces === undefined) names.set(statement, { statement });
    else {
      if (fallback)
        names.set(`${source} default`, {
          statement: `import ${type}${fallback} from ${source};\n`,
        });
      for (const name of braces
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean))
        names.set(`${type}${source} ${name}`, { group: `${type}${source}`, type, source, name });
    }
    if (IMPORT.lastIndex <= start || namespace === "") return null;
  }
  return names;
}

const mergeKeys = (base, ours, theirs) => [
  ...[...theirs].filter((key) => ours.has(key) || !base.has(key)),
  ...[...ours].filter((key) => !theirs.has(key) && !base.has(key)),
];

/** Merges import statements or a list of imported names; null when a part holds other code. */
export function mergeImports(ours, base, theirs) {
  const lines = [base, ours, theirs].map((text) => new Set(text.split("\n").filter(Boolean)));
  if (lines.every((part) => [...part].every((line) => SPECIFIER.test(line))))
    return mergeKeys(...lines)
      .map((line) => `${line}\n`)
      .join("");
  const names = [base, ours, theirs].map(importedNames);
  if (names.includes(null)) return null;
  const statements = new Map();
  for (const key of mergeKeys(...names.map((part) => new Set(part.keys())))) {
    const item = names[2].get(key) ?? names[1].get(key);
    if (item.statement) statements.set(key, item.statement);
    else
      statements.set(item.group, {
        ...item,
        names: [...(statements.get(item.group)?.names ?? []), item.name],
      });
  }
  return [...statements.values()]
    .map((item) =>
      typeof item === "string"
        ? item
        : `import ${item.type}{ ${item.names.join(", ")} } from ${item.source};\n`,
    )
    .join("");
}

const unformatted = (text) => text.replace(/\s+/g, "").replace(/,(?=[)\]}])/g, "");

/** Settles hunks where one side only reformatted the code, and hunks of imports. */
export function settleHunks(text) {
  return text.replace(HUNK, (hunk, ours, base, theirs) => {
    const [left, middle, right] = [ours, base, theirs].map(unformatted);
    if (left === middle || left === right) return theirs;
    if (right === middle) return ours;
    return mergeImports(ours, base, theirs) ?? hunk;
  });
}

const countLines = (text) => {
  const counts = new Map();
  for (const line of text.split("\n").map((part) => part.trim()))
    if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
};

/** The version that differs from ours in the fewest lines; the first one wins a tie. */
export function nearestVersion(ours, versions) {
  const target = countLines(ours);
  let nearest = null;
  for (const [index, version] of versions.entries()) {
    const counts = countLines(version);
    let distance = 0;
    for (const [line, count] of target) distance += Math.abs(count - (counts.get(line) ?? 0));
    for (const [line, count] of counts) if (!target.has(line)) distance += count;
    if (nearest === null || distance < nearest.distance) nearest = { index, distance };
  }
  return nearest;
}

/** Lines upstream added that neither our copy nor the merged file has. */
export function lostLines({ base, ours, theirs, merged }) {
  const [before, left, right, result] = [base, ours, theirs, merged].map(countLines);
  return [...right.keys()].filter(
    (line) =>
      line.length > 10 &&
      right.get(line) > (before.get(line) ?? 0) &&
      !left.has(line) &&
      !result.has(line),
  );
}

export const isRemoved = (path, inHead) =>
  !inHead.has(path) && REMOVED.some((prefix) => path.startsWith(prefix));

const SOURCES = /\.(?:[cm]?[jt]sx?|json|jsonc|css|md|astro)$/;
const hunkCount = (text) => text.split(/^<<<<<<< /m).length - 1;

/** Reads many Git objects with one process, in the order they were asked for. */
export function readBlobs(names) {
  const output = NodeChildProcess.execFileSync("git", ["cat-file", "--batch"], {
    input: `${names.join("\n")}\n`,
    maxBuffer: 1 << 30,
  });
  let position = 0;
  return names.map(() => {
    const end = output.indexOf(10, position);
    const size = Number(output.toString("utf8", position, end).split(" ")[2]);
    position = end + size + 2;
    return output.toString("utf8", end + 1, end + 1 + size);
  });
}

/**
 * Re-merges each file from the upstream version our copy is closest to, then settles its
 * routine hunks. Our copy often holds a cherry-picked newer version, and comparing it with
 * the common ancestor turns every picked line into a conflict.
 */
function settleSources(git, paths) {
  const upstream = git("rev-parse", "MERGE_HEAD^2").trim();
  const wanted = new Set(paths);
  const blobs = new Map(paths.map((path) => [path, new Set()]));
  for (const line of git(
    "log",
    "--format=",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    upstream,
  ).split("\n")) {
    const [meta, path] = line.split("\t");
    const hash = meta.split(" ")[3];
    if (wanted.has(path) && !/^0+$/.test(hash)) blobs.get(path).add(hash);
  }
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "merge-resolve."));
  const copy = (part, path) => NodePath.join(directory, part, path);
  const save = (part, path, text) => {
    NodeFS.mkdirSync(NodePath.dirname(copy(part, path)), { recursive: true });
    NodeFS.writeFileSync(copy(part, path), text);
  };
  const baseOf = (path) => {
    try {
      return git("show", `:1:${path}`);
    } catch {
      return "";
    }
  };
  let settled = 0;
  try {
    const candidates = paths.filter((path) => {
      const [ours, theirs, ...versions] = readBlobs([
        `HEAD:${path}`,
        `MERGE_HEAD:${path}`,
        ...blobs.get(path),
      ]);
      const nearest = nearestVersion(ours, versions);
      if (nearest === null) return false;
      save("ours", path, ours);
      save("theirs", path, theirs);
      save("base", path, versions[nearest.index]);
      return true;
    });
    if (candidates.length > 0)
      NodeChildProcess.execFileSync("bash", [
        "release-ops/merge-upstream.sh",
        "rename-copies",
        ...candidates.map((path) => copy("base", path)),
      ]);
    const merged = new Set(candidates);
    for (const path of paths) {
      const current = NodeFS.readFileSync(path, "utf8");
      let next = settleHunks(current);
      if (merged.has(path)) {
        const { stdout } = NodeChildProcess.spawnSync(
          "git",
          [
            "merge-file",
            "-p",
            "--zdiff3",
            ...["ours", "base", "theirs"].map((part) => copy(part, path)),
          ],
          { encoding: "utf8", maxBuffer: 1 << 30 },
        );
        const again = settleHunks(stdout);
        // A partial pick makes the missing part look like something we removed on purpose.
        const theirs = countLines(NodeFS.readFileSync(copy("theirs", path), "utf8"));
        const lost = lostLines({
          base: baseOf(path),
          ours: NodeFS.readFileSync(copy("ours", path), "utf8"),
          theirs: NodeFS.readFileSync(copy("base", path), "utf8"),
          merged: again,
        }).filter((line) => theirs.has(line));
        if (lost.length === 0 && hunkCount(again) < hunkCount(next)) next = again;
      }
      if (next === current) continue;
      NodeFS.writeFileSync(path, next);
      if (hunkCount(next) > 0) continue;
      git("add", "--", path);
      settled += 1;
    }
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
  return settled;
}

/** Lists upstream lines that an automatic merge would keep but the working tree lacks. */
function audit(git) {
  if (!NodeFS.existsSync(git("rev-parse", "--git-path", "MERGE_HEAD").trim())) {
    console.error("No merge in progress. Run audit before committing the merge.");
    process.exitCode = 1;
    return;
  }
  const [ours, theirs] = ["HEAD", "MERGE_HEAD"];
  const base = git("merge-base", ours, theirs).trim();
  const changed = (side) =>
    new Set(
      git("diff", "--name-only", "--no-renames", "--diff-filter=M", "-z", base, side)
        .split("\0")
        .filter(Boolean),
    );
  const both = changed(theirs);
  let files = 0;
  let total = 0;
  for (const path of changed(ours)) {
    if (!both.has(path) || !SOURCES.test(path) || TRANSLATIONS.test(path)) continue;
    if (path.startsWith(".repos/") || !NodeFS.existsSync(path)) continue;
    const [before, left, right] = readBlobs([
      `${base}:${path}`,
      `${ours}:${path}`,
      `${theirs}:${path}`,
    ]);
    const merged = NodeFS.readFileSync(path, "utf8");
    const lost = lostLines({ base: before, ours: left, theirs: right, merged });
    if (lost.length === 0) continue;
    files += 1;
    total += lost.length;
    console.log(`${path} (${lost.length})`);
    for (const line of lost) console.log(`    ${line.slice(0, 160)}`);
  }
  console.log(`upstream lines left out: ${total} in ${files} files`);
}

function main() {
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
  const list = (...args) =>
    git(...args, "-z")
      .split("\0")
      .filter(Boolean);
  process.chdir(git("rev-parse", "--show-toplevel").trim());
  if (process.argv[2] === "audit") return audit(git);

  const inHead = new Set(list("ls-tree", "-r", "--name-only", "HEAD"));
  const inTheirs = new Set(list("ls-tree", "-r", "--name-only", "MERGE_HEAD"));
  const dropped = [...new Set(list("ls-files"))].filter((path) => isRemoved(path, inHead));
  for (let start = 0; start < dropped.length; start += 500)
    git("rm", "-rfq", "--ignore-unmatch", "--", ...dropped.slice(start, start + 500));

  const stage = (number, path) => {
    try {
      return JSON.parse(git("show", `:${number}:${path}`));
    } catch {
      return {};
    }
  };
  const unmerged = list("diff", "--name-only", "--diff-filter=U");
  const catalogs = unmerged.filter((path) => TRANSLATIONS.test(path));
  for (const path of catalogs) {
    const merged = mergeCatalogs(stage(1, path), stage(2, path), stage(3, path));
    NodeFS.writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`);
  }
  if (catalogs.length > 0) git("add", "--", ...catalogs);
  const manifests = unmerged.filter(
    (path) => path.endsWith("package.json") && inHead.has(path) && inTheirs.has(path),
  );
  const disputed = [];
  for (const path of manifests) {
    const keys = [];
    const merged = mergeManifests(stage(1, path), stage(2, path), stage(3, path), keys);
    NodeFS.writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`);
    disputed.push(...keys.map((key) => `${path}: ${key}`));
  }
  if (manifests.length > 0) git("add", "--", ...manifests);
  const settled = settleSources(
    git,
    unmerged.filter(
      (path) =>
        !manifests.includes(path) &&
        inHead.has(path) &&
        inTheirs.has(path) &&
        SOURCES.test(path) &&
        !TRANSLATIONS.test(path),
    ),
  );
  if (unmerged.includes("pnpm-lock.yaml")) {
    git("checkout", "--ours", "--", "pnpm-lock.yaml");
    git("add", "--", "pnpm-lock.yaml");
  }

  const left = list("diff", "--name-only", "--diff-filter=U");
  console.log(`removed fork-deleted files: ${dropped.length}`);
  console.log(`merged translation catalogs: ${catalogs.length}`);
  console.log(`merged package manifests: ${manifests.length}`);
  for (const line of disputed) console.log(`  both sides changed ${line}`);
  console.log(`settled source files: ${settled}`);
  if (unmerged.includes("pnpm-lock.yaml")) console.log("kept our pnpm-lock.yaml: run vp i");
  if (catalogs.length > 0) console.log("run vp run i18n:generate once the sources are resolved");
  console.log(`left to resolve by hand: ${left.length}`);
  for (const path of left) {
    const text = NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : null;
    const hunks = text === null ? "deleted here" : `${hunkCount(text)} hunks`;
    console.log(`  ${path} (${hunks})`);
  }
}

if (process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url))
  main();
