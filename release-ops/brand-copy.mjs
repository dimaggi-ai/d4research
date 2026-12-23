#!/usr/bin/env node
// Turns "T3 Code" in the visible copy into "d4research" and moves each translation to its new key:
// catalogs key a message by a hash of its English text. User guides also get the d4research
// command, and triage gets our repository, so its agents read our source and file issues with us.
// Other server and provider text stays: agents read it, and some of it is matched later.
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
// Server messages that people read in the app.
const MESSAGES = [
  "apps/server/src/auth/McpOAuth.ts",
  "apps/server/src/cloud/selfUpdate.ts",
  "apps/server/src/desktopUpdate/DesktopAppUpdate.ts",
  "apps/server/src/mcp/McpSignInNotices.ts",
  "apps/server/src/mcpApps/McpSignIn.ts",
  "apps/server/src/orchestration-v2/Orchestrator.ts",
  "apps/server/src/orchestration-v2/ProviderTurnStartService.ts",
  "apps/server/src/orchestration-v2/UserFacingErrors.ts",
  "apps/server/src/peer/handoff/ThreadHandoff.ts",
  "apps/server/src/provider/AntigravityInstallation.ts",
  "apps/server/src/provider/CodexAuthCallbackPage.ts",
  "apps/server/src/provider/providerCompatibility.ts",
  "apps/server/src/provider/providerMaintenanceRunner.ts",
  "apps/server/src/provider/*Provider.ts",
  "packages/provider-core/src/server/compatibility.ts",
  "packages/provider-*/src/server/driver.ts",
  "packages/provider-*/src/server/status.ts",
  "packages/provider-*/src/server/usageLimits.ts",
];
const GUIDES = "docs/user";
const TRIAGE = [
  ".github/triage/PLAYBOOK.md",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/via-triage.yml",
  "apps/server/src/triage/triagePrompt.ts",
  "apps/server/src/triage/TriageService.ts",
  "apps/server/src/cli/triage.ts",
];
const CATALOGS = "src/i18n/translations";

const COMMENT = /^\s*(\/\/|\*|\/\*|\{\/\*)/;
// Folder names of earlier releases, kept so existing installs migrate, and the name Codex knows us by.
const LEGACY_NAME = /legacy: "T3 Code|const V1_PROFILE_NAMES =|const CODEX_CLIENT_NAME =/;

// Guide lines that are about the upstream product itself.
const UPSTREAM_NAME =
  /upstream|built on T3 Code|older T3 Code|compatibility label|T3 Code, not d4research|d4research updater/i;
const CLI_CALL = /(^\s*|`|\$ )t3 (?=[a-z[<-])/g;

export const brand = (text) => text.replace(/T3(\s+|\u00a0)Code/g, "d4research");

export function brandSource(source) {
  return source
    .split("\n")
    .map((line) => (COMMENT.test(line) || LEGACY_NAME.test(line) ? line : brand(line)))
    .join("\n");
}

export function brandGuide(source) {
  return source
    .split("\n")
    .map((line) =>
      UPSTREAM_NAME.test(line) ? line : brand(line).replace(CLI_CALL, "$1d4research "),
    )
    .join("\n");
}

export function brandTriage(source) {
  return brand(source)
    .replaceAll("pingdotgg/t3code", "dimaggi-ai/d4research")
    .replaceAll("T3CODE_REPOSITORY_URL", "REPOSITORY_URL")
    .replace(/npx (?:t3|d4research) (?=triage|serve)/g, "d4research ")
    .replaceAll("`t3 triage", "`d4research triage")
    .replaceAll("\\`t3 triage", "\\`d4research triage")
    .replaceAll("the website (app.t3.codes)", "a browser on the server's own address");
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
  if (process.argv.length > 2) {
    console.error("usage: node release-ops/brand-copy.mjs (no arguments; edits the working tree)");
    process.exit(1);
  }
  const root = NodeChildProcess.execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  process.chdir(root);
  const list = (...paths) =>
    NodeChildProcess.execFileSync("git", ["ls-files", "--", ...paths], {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    })
      .split("\n")
      .filter((file) => file !== "" && NodeFS.existsSync(file));
  // During a merge HEAD is our side, so a line it already holds names T3 Code on purpose.
  const ourLines = (file) => {
    const shown = NodeChildProcess.spawnSync("git", ["show", `HEAD:${file}`], { encoding: "utf8" });
    return new Set(shown.status === 0 ? shown.stdout.split("\n") : []);
  };
  const renameIn = (files, rename) =>
    files.filter((file) => {
      const source = NodeFS.readFileSync(file, "utf8");
      if (rename(source) === source) return false;
      const ours = ourLines(file);
      const next = source
        .split("\n")
        .map((line) => (ours.has(line) ? line : rename(line)))
        .join("\n");
      if (next === source) return false;
      NodeFS.writeFileSync(file, next);
      return true;
    }).length;
  const renamed = renameIn(
    list(...SOURCES, ...MESSAGES).filter(
      (file) => /\.(tsx?|jsx?|html)$/.test(file) && !/\.(test|spec)\./.test(file),
    ),
    brandSource,
  );
  const guides =
    renameIn(
      list(GUIDES).filter((file) => /\.(md|svg)$/.test(file)),
      brandGuide,
    ) + renameIn(list(...TRIAGE), brandTriage);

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
  console.log(
    `brand-copy: ${renamed} source file(s), ${guides} guide(s), ${before.length} catalog set(s) renamed`,
  );
}

if (
  process.argv[1] &&
  NodeURL.fileURLToPath(import.meta.url) === NodeFS.realpathSync(process.argv[1])
) {
  main();
}
