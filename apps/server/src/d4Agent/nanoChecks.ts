import {
  canStartProviderTurn,
  type ServerProvider,
  type PipelineTargetPolicy,
} from "@d4research/contracts";
import { exhaustedUsageWindow } from "@d4research/shared/usageLimits";
import type { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { lacksReadOnlySandbox } from "../provider/advisorySandbox.ts";
import { applicableUsageWindows } from "./limitFailover.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
// @effect-diagnostics nodeBuiltinImport:off -- bounded binary Git output and no-follow file descriptors.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export function watchRoute(
  prompt: string,
  role: string,
  primary: string,
  providers: readonly ServerProvider[],
  policy: PipelineTargetPolicy,
  now: number,
) {
  const choices = [primary];
  if (policy === "labeled-fallback" && role !== "worker") {
    for (const line of prompt.split(/\r?\n/u)) {
      const match = /^FALLBACK (plan|review|tests|validate|recover) !(\w[\w-]*:[\w./:-]+)$/u.exec(
        line.trim(),
      );
      if (match?.[1] === role && match[2]) choices.push(match[2]);
    }
  }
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
    if (role === "worker") return target === primary ? primary : null;
    if (
      prompt
        .split(/\r?\n/u)
        .some((line) => line.trim().split(/\s+/u).join(" ") === "worker !" + target)
    )
      continue;
    if (lacksReadOnlySandbox(provider.driver)) continue;
    const limits = provider.usageLimits;
    if (limits?.zeroSpendCap) continue;
    const windows = [...applicableUsageWindows(provider, model, now)];
    if (
      limits &&
      exhaustedUsageWindow({ ...provider, usageLimits: { ...limits, windows } }, now, model)
    )
      continue;
    const age = limits ? now - Date.parse(limits.checkedAt) : Infinity;
    const known = limits && !limits.unavailable && age >= 0 && age <= 300000 && windows.length > 0;
    if (target === primary || known) return target;
  }
  return null;
}

/**
 * Idle accounts are probed about once an hour, but a backup needs a reading from the last five
 * minutes. Read the limits again before refusing a role that has an approved backup.
 */
export const freshWatchRoute = Effect.fn("nanoChecks.freshWatchRoute")(function* (
  registry: Pick<ProviderRegistry["Service"], "getProviders" | "refreshInstance">,
  prompt: string,
  role: string,
  primary: string,
  policy: PipelineTargetPolicy,
) {
  const choose = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    return watchRoute(prompt, role, primary, yield* registry.getProviders, policy, now);
  });
  const route = yield* choose;
  if (route !== null || policy === "exact") return route;
  const label = `FALLBACK ${role} !`;
  const backups = new Set(
    prompt
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.startsWith(label))
      .map((line) => line.slice(label.length).split(":")[0] ?? ""),
  );
  if (backups.size === 0) return null;
  yield* Effect.forEach(
    (yield* registry.getProviders).filter((provider) => backups.has(provider.instanceId)),
    (provider) =>
      registry.refreshInstance(provider.instanceId).pipe(Effect.timeoutOption("20 seconds")),
    { discard: true, concurrency: 4 },
  );
  return yield* choose;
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
