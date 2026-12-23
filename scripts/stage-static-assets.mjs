#!/usr/bin/env node
// Stages the immutable JS and CSS of a web build for a static file server.
// Usage: node scripts/stage-static-assets.mjs <client-dir> <new-output-dir>
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

const ELIGIBLE_ASSET = /^assets\/[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}\.(js|css)$/;
const GZIP_MIN_BYTES = 1024;

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isOptionalStringArray = (value) =>
  value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"));

function requireDirectory(path) {
  if (!NodeFS.lstatSync(path).isDirectory()) throw new Error(`Not a real directory: ${path}`);
}

function readRegularFile(path) {
  if (!NodeFS.lstatSync(path).isFile()) throw new Error(`Not a regular file: ${path}`);
  return NodeFS.readFileSync(path);
}

// Lists the same manifest fields as loadImmutableBuildAssets in apps/server/src/http.ts.
function listEligibleAssets(clientDir) {
  const manifestPath = NodePath.join(clientDir, ".vite", "manifest.json");
  requireDirectory(NodePath.dirname(manifestPath));
  const manifest = JSON.parse(readRegularFile(manifestPath).toString("utf8"));
  if (!isRecord(manifest)) throw new Error(`Invalid Vite manifest: ${manifestPath}`);

  const assets = new Set();
  for (const [key, entry] of Object.entries(manifest)) {
    if (
      !isRecord(entry) ||
      typeof entry.file !== "string" ||
      !isOptionalStringArray(entry.css) ||
      !isOptionalStringArray(entry.assets)
    ) {
      throw new Error(`Invalid Vite manifest entry ${JSON.stringify(key)}: ${manifestPath}`);
    }
    for (const asset of [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]) {
      if (ELIGIBLE_ASSET.test(asset)) assets.add(asset);
    }
  }
  if (assets.size === 0) throw new Error(`No eligible assets in ${manifestPath}`);
  return assets;
}

function stageAssets(clientDir, outputDir) {
  if (NodeFS.lstatSync(outputDir, { throwIfNoEntry: false })) {
    throw new Error(`Output already exists: ${outputDir}`);
  }
  const assets = listEligibleAssets(clientDir);
  requireDirectory(NodePath.join(clientDir, "assets"));

  // A sibling directory keeps the final rename on one filesystem, so it is atomic.
  const stagingDir = NodeFS.mkdtempSync(
    NodePath.join(NodePath.dirname(outputDir), `.${NodePath.basename(outputDir)}.staging-`),
  );
  let gzipCount = 0;
  try {
    NodeFS.mkdirSync(NodePath.join(stagingDir, "assets"));
    for (const asset of assets) {
      const content = readRegularFile(NodePath.join(clientDir, asset));
      const target = NodePath.join(stagingDir, asset);
      NodeFS.writeFileSync(target, content);
      if (content.byteLength < GZIP_MIN_BYTES) continue;
      const compressed = NodeZlib.gzipSync(content, { level: 6 });
      if (compressed.byteLength >= content.byteLength) continue;
      NodeFS.writeFileSync(`${target}.gz`, compressed);
      gzipCount += 1;
    }
    // mkdtemp creates mode 0700, which a web server under another account cannot read.
    NodeFS.chmodSync(stagingDir, 0o755);
    NodeFS.renameSync(stagingDir, outputDir);
  } catch (error) {
    NodeFS.rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
  return { assetCount: assets.size, gzipCount };
}

const args = process.argv.slice(2);
if (args.length !== 2 || args.includes("")) {
  console.error("Usage: node scripts/stage-static-assets.mjs <client-dir> <new-output-dir>");
  process.exitCode = 2;
} else {
  process.umask(0o022);
  const outputDir = NodePath.resolve(args[1]);
  try {
    const { assetCount, gzipCount } = stageAssets(NodePath.resolve(args[0]), outputDir);
    console.log(`Staged ${assetCount} assets and ${gzipCount} gzip files in ${outputDir}`);
  } catch (error) {
    console.error(`stage-static-assets: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
