import { canStartProviderTurn, type ServerProvider } from "@d4research/contracts/server";
import type { PipelineTargetPolicy } from "@d4research/contracts/settings";
import { exhaustedUsageWindow } from "@d4research/shared/usageLimits";
import type { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { lacksReadOnlySandbox } from "../provider/advisorySandbox.ts";
import { applicableUsageWindows } from "./limitFailover.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
// oxlint-disable effecttsgo/node-builtin-import -- bounded binary Git output and no-follow file descriptors.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/** Approved backups for a role in order. A `FALLBACK cloud` line covers every cloud step. */
const watchBackups = (prompt: string, role: string): readonly string[] =>
  role === "worker"
    ? []
    : prompt.split(/\r?\n/u).flatMap((line) => {
        const match =
          /^FALLBACK (cloud|plan|review|tests|validate|recover) !(\w[\w-]*:[\w./:-]+)$/u.exec(
            line.trim(),
          );
        return match?.[2] && (match[1] === "cloud" || match[1] === role) ? [match[2]] : [];
      });

const READING_MAX_AGE_MS = 300_000;
/** From this share on, an account is kept as a reserve behind accounts with more left. */
const NEARLY_SPENT_PERCENT = 90;

const freshReading = (provider: ServerProvider, now: number) => {
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable) return false;
  const age = now - Date.parse(limits.checkedAt);
  return age >= 0 && age <= READING_MAX_AGE_MS;
};
const reportsNoQuota = (provider: ServerProvider) =>
  provider.usageLimits?.unavailable?.reason === "unsupported";

/**
 * Targets a role may use now, best first. The written order decides. Exhausted accounts are left
 * out and nearly spent ones move behind the rest.
 */
export function watchRouteChain(
  prompt: string,
  role: string,
  primary: string,
  providers: readonly ServerProvider[],
  policy: PipelineTargetPolicy,
  now: number,
): readonly string[] {
  const choices = new Set([
    primary,
    ...(policy === "labeled-fallback" ? watchBackups(prompt, role) : []),
  ]);
  const workers = new Set(
    prompt.split(/\r?\n/u).map((line) => /^worker\s+!(\S+)$/u.exec(line.trim())?.[1]),
  );
  const ready: string[] = [];
  const reserve: string[] = [];
  for (const target of choices) {
    const id = target.slice(0, target.indexOf(":"));
    const model = target.slice(id.length + 1);
    const provider = providers.find((p) => p.instanceId === id);
    if (
      !provider ||
      !canStartProviderTurn(provider) ||
      !provider.models.some((m) => m.slug === model)
    )
      continue;
    if (role === "worker") return [primary];
    if (workers.has(target) || lacksReadOnlySandbox(provider.driver)) continue;
    const limits = provider.usageLimits;
    if (limits?.zeroSpendCap) continue;
    const windows = [...applicableUsageWindows(provider, model, now)];
    if (
      limits &&
      exhaustedUsageWindow({ ...provider, usageLimits: { ...limits, windows } }, now, model)
    )
      continue;
    const known = freshReading(provider, now) && windows.length > 0;
    if (target !== primary && !known && !reportsNoQuota(provider)) continue;
    (windows.some((window) => window.usedPercent >= NEARLY_SPENT_PERCENT) ? reserve : ready).push(
      target,
    );
  }
  return [...ready, ...reserve];
}

/**
 * Idle accounts are probed about once an hour. Read limits older than five minutes again, so a
 * stale reading neither hides a better account nor picks a spent one.
 */
export const refreshWatchLimits = Effect.fn("nanoChecks.refreshWatchLimits")(function* (
  registry: Pick<ProviderRegistry["Service"], "getProviders" | "refreshInstance">,
  prompt: string,
  routes: Iterable<readonly [role: string, primary: string]>,
  policy: PipelineTargetPolicy,
) {
  if (policy === "exact") return;
  const accounts = new Set<string>();
  for (const [role, primary] of routes) {
    const backups = watchBackups(prompt, role);
    if (backups.length === 0) continue;
    for (const target of [primary, ...backups]) accounts.add(target.slice(0, target.indexOf(":")));
  }
  if (accounts.size === 0) return;
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.forEach(
    (yield* registry.getProviders).filter(
      (provider) =>
        accounts.has(provider.instanceId) &&
        !reportsNoQuota(provider) &&
        !freshReading(provider, now),
    ),
    (provider) =>
      registry.refreshInstance(provider.instanceId).pipe(Effect.timeoutOption("20 seconds")),
    { discard: true, concurrency: 4 },
  );
});

export function stallKey(active: string | null, updated: number, now: number, waiting: boolean) {
  return active && !waiting && now - updated >= 900000 ? active + ":" + updated : null;
}

const run = NodeUtil.promisify(NodeChildProcess.execFile);
export async function gitProof(cwd: string, signal: AbortSignal) {
  const root = await NodeFSP.realpath(cwd);
  const git = async (...args: string[]) =>
    (
      await run("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
        cwd: root,
        signal,
        timeout: 5000,
        maxBuffer: 8 * 1024 * 1024,
        encoding: "buffer",
      })
    ).stdout;
  if ((await git("rev-parse", "--show-prefix")).toString().trim())
    throw new Error("Expected Git root");
  const paths = ["--", ".", ":(exclude)research-runs/**"];
  const digest = NodeCrypto.createHash("sha256");
  const write = (data: Buffer) => digest.update(String(data.length) + ":").update(data);
  write(await git("rev-parse", "--verify", "HEAD"));
  await git("diff", "--no-ext-diff", "--no-textconv", "--check", "HEAD", ...paths);
  for (const mode of [["HEAD"], ["--cached", "HEAD"]]) {
    write(
      await git(
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--binary",
        "--no-color",
        ...mode,
        ...paths,
      ),
    );
  }
  const others = await git("ls-files", "--others", "--exclude-standard", "-z", ...paths);
  write(others);
  const names = new TextDecoder("utf-8", { fatal: true })
    .decode(others)
    .split("\0")
    .filter(Boolean);
  if (names.length > 512) throw new Error("Too many untracked files");
  let remaining = 16 * 1024 * 1024;
  for (const name of names) {
    signal.throwIfAborted();
    const file = NodePath.resolve(root, name);
    const info = await NodeFSP.lstat(file);
    if (info.isSymbolicLink()) {
      write(Buffer.from("link:" + (await NodeFSP.readlink(file))));
      continue;
    }
    const rel = NodePath.relative(root, await NodeFSP.realpath(file));
    if (!info.isFile() || NodePath.isAbsolute(rel) || rel !== name || (remaining -= info.size) < 0)
      throw new Error("Cannot bound file");
    const handle = await NodeFSP.open(
      file,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== info.dev ||
        opened.ino !== info.ino ||
        opened.size !== info.size
      )
        throw new Error("File changed");
      const bytes = Buffer.alloc(info.size + 1);
      const read = await handle.read(bytes, 0, bytes.length, 0);
      if (read.bytesRead !== info.size) throw new Error("File changed");
      write(Buffer.from(String(info.mode)));
      write(bytes.subarray(0, info.size));
    } finally {
      await handle.close();
    }
  }
  return digest.digest("hex");
}

export const readGitProof = (cwd: string) =>
  Effect.tryPromise({
    try: (signal) => gitProof(cwd, signal),
    catch: () => ({ _tag: "GitVerificationUnavailable" as const }),
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => null),
  );
