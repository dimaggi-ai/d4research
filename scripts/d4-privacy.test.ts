// oxlint-disable effecttsgo/node-builtin-import -- This repository privacy test scans source files directly.
import * as NodeFSP from "node:fs/promises";
import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

const repoRoot = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "dist-electron",
  "build",
  ".expo",
  ".vite",
]);

// A recursive readdir would list every installed dependency before filtering.
async function* sourceFiles(directory: string, relative = ""): AsyncGenerator<string> {
  for (const entry of await NodeFSP.readdir(NodePath.join(directory, relative), {
    withFileTypes: true,
  })) {
    const file = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) yield* sourceFiles(directory, file);
    } else if (entry.isFile()) {
      yield file;
    }
  }
}

it("keeps product source and manifests free of tracking SDKs and external trace exporters", async () => {
  const violations: string[] = [];
  for (const root of ["apps", "packages"]) {
    for await (const file of sourceFiles(NodePath.join(repoRoot, root))) {
      if (!/\.(tsx?|jsx?|mjs|cjs|astro|html|json|swift|kt|gradle)$/.test(file)) continue;
      if (/\.(test|spec)\./.test(file) || file.includes("/e2e/")) continue;
      const source = await NodeFSP.readFile(NodePath.join(repoRoot, root, file), "utf8");
      const tracking =
        /(?:@clerk\/|clerk-ios|T3Clerk|ClerkKit|AnalyticsService|collects anonymous usage data|@sentry\/|posthog-js|posthog-node|@segment\/analytics|mixpanel-browser|@amplitude\/analytics|@vercel\/analytics|googletagmanager\.com|google-analytics\.com|api\.axiom\.co|navigator\.sendBeacon\s*\()/i;
      const externalExporter = /Otlp(?:Tracer|Metrics|Logger)\.(?:make|layer)\s*\(/;
      if (tracking.test(source) || externalExporter.test(source))
        violations.push(`${root}/${file}`);
    }
  }
  expect(violations).toEqual([]);
});

it("keeps installers, updaters, and model manifests isolated from upstream T3 release channels", async () => {
  const isolatedFiles = [
    "scripts/install.sh",
    "scripts/install.ps1",
    "apps/server/src/provider/ModelManifest.ts",
    "apps/desktop/src/updates/DesktopUpdates.ts",
    "apps/desktop/src/app/DesktopStartupRecovery.ts",
    "apps/server/src/cli/update.ts",
  ];
  const violations: string[] = [];
  for (const rel of isolatedFiles) {
    const source = await NodeFSP.readFile(NodePath.join(repoRoot, rel), "utf8");
    if (/(?:pingdotgg\/t3code|["']pingdotgg["']|https?:\/\/t3\.codes\/)/i.test(source)) {
      violations.push(rel);
    }
  }
  expect(violations).toEqual([]);
});
