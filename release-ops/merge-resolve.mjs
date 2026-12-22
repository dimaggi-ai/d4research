#!/usr/bin/env node
// Settles the merge conflicts that have one right answer, so only real decisions are left.
// The rules are the ones in docs/operations/upstream-merge.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Removed from the fork. A path that HEAD still has is never touched, so files kept
// inside one of these folders merge like any other code.
const REMOVED = [
  "infra/relay/",
  "apps/server/src/relay/",
  "apps/server/src/telemetry/",
  "apps/server/src/cloud/",
  "apps/server/src/speech/CloudSpeech.ts",
  "apps/server/src/speech/OpenRouterSignIn.ts",
  "apps/web/src/cloud/",
  "apps/web/src/components/clerk/",
  "apps/web/src/components/cloud/",
  "apps/mobile/src/features/cloud/",
  "apps/mobile/src/features/observability/",
  "apps/mobile-nitro/",
  "apps/docs/",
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
    if (key in ours) continue;
    if (!(key in base) || !same(value, base[key])) merged[key] = value;
  }
  return merged;
}

export const isRemoved = (path, inHead) =>
  !inHead.has(path) && REMOVED.some((prefix) => path.startsWith(prefix));

function main() {
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
  const list = (...args) =>
    git(...args, "-z")
      .split("\0")
      .filter(Boolean);
  process.chdir(git("rev-parse", "--show-toplevel").trim());

  const inHead = new Set(list("ls-tree", "-r", "--name-only", "HEAD"));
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
  if (unmerged.includes("pnpm-lock.yaml")) {
    git("checkout", "--ours", "--", "pnpm-lock.yaml");
    git("add", "--", "pnpm-lock.yaml");
  }

  const left = list("diff", "--name-only", "--diff-filter=U");
  console.log(`removed fork-deleted files: ${dropped.length}`);
  console.log(`merged translation catalogs: ${catalogs.length}`);
  if (unmerged.includes("pnpm-lock.yaml")) console.log("kept our pnpm-lock.yaml: run vp i");
  if (catalogs.length > 0) console.log("run vp run i18n:generate once the sources are resolved");
  console.log(`left to resolve by hand: ${left.length}`);
  for (const path of left) {
    const text = NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : null;
    const hunks = text === null ? "deleted here" : `${text.split(/^<<<<<<< /m).length - 1} hunks`;
    console.log(`  ${path} (${hunks})`);
  }
}

if (process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url))
  main();
