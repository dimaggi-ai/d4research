// oxlint-disable effecttsgo/node-builtin-import -- exercise the host Git executable in a disposable real repository.
import { it as effectIt } from "@effect/vitest";
import { expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import type { ServerProvider } from "@d4research/contracts/server";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { lacksReadOnlySandbox } from "../provider/advisorySandbox.ts";
import { gitProof, refreshWatchLimits, stallKey, watchRouteChain } from "./nanoChecks.ts";

const watchRoute = (...input: Parameters<typeof watchRouteChain>) =>
  watchRouteChain(...input)[0] ?? null;

const account = (instanceId: string, usedPercent: number, age = 0, modelIds = ["m"]) =>
  ({
    instanceId,
    driver: "codex",
    readiness: { canStart: true },
    models: [{ slug: "m" }],
    usageLimits: {
      checkedAt: DateTime.formatIso(DateTime.makeUnsafe(600000 - age)),
      windows: [{ id: "primary", modelIds, usedPercent }],
    },
  }) as unknown as ServerProvider;
const prompt = "worker !local:nano\nreview !a:m\nFALLBACK review !b:m";
it("keeps live allowances per model and only switches to a fresh approved backup", () => {
  const choose = (a: ServerProvider, b: ServerProvider) =>
    watchRoute(prompt, "review", "a:m", [a, b], "labeled-fallback", 600000);
  expect(choose(account("a", 89), account("b", 1))).toBe("a:m");
  expect(choose(account("a", 100), account("b", 5))).toBe("b:m");
  expect(choose(account("a", 100, 0, ["other"]), account("b", 5))).toBe("a:m");
  expect(choose(account("a", 100), account("b", 5, 300001))).toBeNull();
  expect(choose(account("a", 100), account("b", 100))).toBeNull();
  expect(watchRoute(prompt, "review", "a:m", [account("b", 1)], "exact", 600000)).toBeNull();
  expect(
    watchRoute(prompt, "plan", "a:m", [account("b", 1)], "labeled-fallback", 600000),
  ).toBeNull();
});
it("does not invent headroom from missing windows or reuse a worker as fallback", () => {
  const choose = (candidate: ServerProvider) =>
    watchRoute(prompt, "review", "a:m", [candidate], "labeled-fallback", 600000);
  expect(choose(account("b", 10, 0, ["different"]))).toBeNull();
  expect(choose({ ...account("b", 10), usageLimits: undefined })).toBeNull();
  expect(
    watchRoute(
      prompt.replace("local:nano", "b:m"),
      "review",
      "a:m",
      [account("b", 1)],
      "labeled-fallback",
      600000,
    ),
  ).toBeNull();
  expect(
    watchRoute(prompt, "worker", "local:nano", [account("b", 1)], "labeled-fallback", 600000),
  ).toBeNull();
});
it("does not use Claude capacity to justify a Gemini fallback", () => {
  const provider = {
    ...account("b", 10),
    driver: "antigravity",
    models: [{ slug: "gemini-4-neon-high" }],
    usageLimits: {
      checkedAt: "1970-01-01T00:10:00.000Z",
      windows: [{ id: "claude-monthly", usedPercent: 10 }],
    },
  } as unknown as ServerProvider;
  expect(
    watchRoute(
      "FALLBACK review !b:gemini-4-neon-high",
      "review",
      "a:m",
      [provider],
      "labeled-fallback",
      600000,
    ),
  ).toBeNull();
});
it("distinguishes stale runs, approval waits and new activity", () => {
  expect(stallKey("r", 0, 899999, false)).toBeNull();
  expect(stallKey("r", 0, 900000, false)).toBe("r:0");
  expect(stallKey("r", 0, 900000, true)).toBeNull();
  expect(stallKey(null, 0, 900000, false)).toBeNull();
  expect(stallKey("r", 800000, 900000, false)).toBeNull();
});
it("checks Git content including staged and new files, excluding the watcher ledger", async () => {
  const cwd = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "nano-proof-"));
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd, timeout: 5000 });
  const proof = () => gitProof(cwd, AbortSignal.timeout(5000));
  try {
    git("init", "-q");
    await NodeFSP.writeFile(NodePath.join(cwd, "file"), "first\n");
    git("add", "file");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture",
    );
    const base = await proof();
    await NodeFSP.writeFile(NodePath.join(cwd, "file"), "changed\n");
    const modified = await proof();
    expect(modified).not.toBe(base);
    git("add", "file");
    expect(await proof()).not.toBe(modified);
    await NodeFSP.writeFile(NodePath.join(cwd, "new"), "one");
    const v1 = await proof();
    await NodeFSP.writeFile(NodePath.join(cwd, "new"), "two");
    const v2 = await proof();
    expect(v2).not.toBe(v1);
    await NodeFSP.mkdir(NodePath.join(cwd, "research-runs"));
    await NodeFSP.writeFile(NodePath.join(cwd, "research-runs", "note"), "metadata");
    expect(await proof()).toBe(v2);
    await NodeFSP.writeFile(NodePath.join(cwd, "file"), "bad   \n");
    await expect(proof()).rejects.toThrow();
  } finally {
    await NodeFSP.rm(cwd, { recursive: true, force: true });
  }
});
it("never routes advice to a CLI that cannot be kept read-only", () => {
  const junie = (id: string) =>
    ({ ...account(id, 1), driver: "junie" }) as unknown as ServerProvider;
  const choose = (a: ServerProvider, b: ServerProvider) =>
    watchRoute(prompt, "review", "a:m", [a, b], "labeled-fallback", 600000);
  expect(choose(junie("a"), account("b", 5))).toBe("b:m");
  expect(choose(account("a", 100), junie("b"))).toBeNull();
});

it("allows Agy as an adviser only where bubblewrap can hold it read-only", () => {
  expect(lacksReadOnlySandbox("agy", null)).toBe(true);
  expect(lacksReadOnlySandbox("agy", "/usr/bin/bwrap")).toBe(false);
  expect(lacksReadOnlySandbox("junie", "/usr/bin/bwrap")).toBe(true);
});

const chainPrompt = [
  "worker !local:nano",
  "plan !a:m",
  "review !a:m",
  "FALLBACK cloud !b:m",
  "FALLBACK cloud !c:m",
  "FALLBACK cloud !kimi:m",
  "FALLBACK cloud !deepseek:m",
].join("\n");
const noQuota = (id: string) =>
  ({
    ...account(id, 0),
    usageLimits: {
      checkedAt: "1970-01-01T00:00:00.000Z",
      windows: [],
      unavailable: { reason: "unsupported" },
    },
  }) as unknown as ServerProvider;
it("walks one approved order for every cloud step by the limits that are left", () => {
  const chain = (a: number, b: number, c: number, role = "review") =>
    watchRouteChain(
      chainPrompt,
      role,
      "a:m",
      [noQuota("deepseek"), noQuota("kimi"), account("c", c), account("b", b), account("a", a)],
      "labeled-fallback",
      600000,
    );
  expect(chain(10, 10, 10)).toEqual(["a:m", "b:m", "c:m", "kimi:m", "deepseek:m"]);
  expect(chain(10, 10, 10, "plan")).toEqual(chain(10, 10, 10));
  // Neon spent, Opus nearly spent, Astra spent: Kimi leads and Opus stays in reserve.
  expect(chain(100, 95, 100)).toEqual(["kimi:m", "deepseek:m", "b:m"]);
  expect(chain(100, 40, 10)[0]).toBe("b:m");
});

effectIt.effect(
  "reads stale limits again before choosing, but never without approved backups",
  () =>
    Effect.gen(function* () {
      const refreshed: string[] = [];
      const providers = Effect.sync(() => [
        account("a", 100),
        account("b", 5, refreshed.length > 0 ? 0 : 300001),
        noQuota("kimi"),
      ]);
      const registry = {
        getProviders: providers,
        refreshInstance: (id: string) => {
          refreshed.push(id);
          return providers;
        },
      };
      yield* TestClock.setTime(600000);
      const route = Effect.fnUntraced(function* (
        text: string,
        policy: "exact" | "labeled-fallback",
      ) {
        yield* refreshWatchLimits(registry, text, [["review", "a:m"]], policy);
        return watchRoute(text, "review", "a:m", yield* providers, policy, 600000);
      });
      expect(yield* route(chainPrompt, "exact")).toBeNull();
      expect(yield* route("review !a:m", "labeled-fallback")).toBeNull();
      expect(refreshed).toEqual([]);
      expect(yield* route(chainPrompt, "labeled-fallback")).toBe("b:m");
      expect(yield* route(chainPrompt, "labeled-fallback")).toBe("b:m");
      expect(refreshed).toEqual(["b"]);
    }),
);
