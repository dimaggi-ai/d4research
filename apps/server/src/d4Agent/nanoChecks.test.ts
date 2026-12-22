// @effect-diagnostics nodeBuiltinImport:off -- exercise the host Git executable in a disposable real repository.
import { expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import type { ServerProvider } from "@d4research/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { watchRoute, stallKey, gitProof } from "./nanoChecks.ts";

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
