// @effect-diagnostics nodeBuiltinImport:off -- exercise the host Git executable in a disposable real repository.
import { it as effectIt } from "@effect/vitest";
import { expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import type { ServerProvider } from "@d4research/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { freshWatchRoute, watchRoute, stallKey, gitProof } from "./nanoChecks.ts";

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
  expect(choose(account("a", 99), account("b", 1))).toBe("a:m");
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
  const agy = (id: string) => ({ ...account(id, 1), driver: "agy" }) as unknown as ServerProvider;
  const choose = (a: ServerProvider, b: ServerProvider) =>
    watchRoute(prompt, "review", "a:m", [a, b], "labeled-fallback", 600000);
  expect(choose(agy("a"), account("b", 5))).toBe("b:m");
  expect(choose(account("a", 100), agy("b"))).toBeNull();
});

effectIt.effect("reads stale limits again before refusing an approved backup", () =>
  Effect.gen(function* () {
    const refreshed: string[] = [];
    const providers = Effect.sync(() => [
      account("a", 100),
      account("b", 5, refreshed.length > 0 ? 0 : 300001),
    ]);
    const registry = {
      getProviders: providers,
      refreshInstance: (id: string) => {
        refreshed.push(id);
        return providers;
      },
    };
    yield* TestClock.setTime(600000);
    const route = (text: string, policy: "exact" | "labeled-fallback") =>
      freshWatchRoute(registry, text, "review", "a:m", policy);
    expect(yield* route(prompt, "exact")).toBeNull();
    expect(yield* route("review !a:m", "labeled-fallback")).toBeNull();
    expect(refreshed).toEqual([]);
    expect(yield* route(prompt, "labeled-fallback")).toBe("b:m");
    expect(yield* route(prompt, "labeled-fallback")).toBe("b:m");
    expect(refreshed).toEqual(["b"]);
  }),
);
