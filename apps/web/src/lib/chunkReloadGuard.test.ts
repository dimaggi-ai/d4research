import { describe, expect, it, vi } from "vite-plus/test";

import { installChunkLoadRecovery, reloadOnceForChunkLoadError } from "./chunkReloadGuard";
import { isChunkLoadError } from "./chunkReloadGuard";

function createStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

describe("reloadOnceForChunkLoadError", () => {
  it("handles the browser preload event once and exposes persistent failures", () => {
    const target = new EventTarget();
    const storage = createStorageStub();
    const reload = vi.fn();
    const recovery = installChunkLoadRecovery(target, () => storage, reload);
    const first = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem("t3code:chunk-load-reloaded")).toBe("1");

    const repeated = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(repeated);
    expect(repeated.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    recovery.completeStartup();
    expect(storage.getItem("t3code:chunk-load-reloaded")).toBe("1");
    recovery.dispose();
    target.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("clears a recovered startup streak without clearing the lazy chunk build guard", () => {
    const storage = createStorageStub();
    const reload = vi.fn();
    storage.setItem("t3code:chunk-load-reloaded", "1");
    const target = new EventTarget();
    const recovery = installChunkLoadRecovery(target, () => storage, reload);
    recovery.completeStartup();
    expect(storage.getItem("t3code:chunk-load-reloaded")).toBeNull();

    const first = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    recovery.dispose();

    const nextBoot = installChunkLoadRecovery(target, () => storage, reload);
    nextBoot.completeStartup();
    const repeated = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(repeated);
    expect(repeated.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    nextBoot.dispose();
  });

  it("reloads on the first failure and lets the second one surface", () => {
    const storage = createStorageStub();
    const reload = vi.fn();

    expect(reloadOnceForChunkLoadError(() => storage, reload, "1.0.0")).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(reloadOnceForChunkLoadError(() => storage, reload, "1.0.0")).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("isChunkLoadError", () => {
  it.each([
    ["Failed to fetch dynamically imported module: t3code://app/assets/a.js", true],
    ["Cannot read properties of undefined", false],
  ])("%s", (message, expected) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(expected);
  });
});
