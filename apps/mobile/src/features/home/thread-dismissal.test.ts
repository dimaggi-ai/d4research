import { describe, expect, it, vi } from "vite-plus/test";

import { registerThreadDismissal, withThreadDismissal } from "./thread-dismissal";

describe("thread dismissal", () => {
  it.each([false, "throw"])(
    "restores dismissed rows when the command returns %s",
    async (outcome) => {
      const restore = vi.fn();
      const unregister = registerThreadDismissal("env:thread", () => ({
        finished: Promise.resolve(),
        restore,
      }));
      try {
        const result = withThreadDismissal(
          "env:thread",
          async () => {
            if (outcome === "throw") throw new Error("Disconnected");
            return outcome;
          },
          Boolean,
        );
        if (outcome === "throw") await expect(result).rejects.toThrow("Disconnected");
        else expect(await result).toBe(false);
        expect(restore).toHaveBeenCalledOnce();
      } finally {
        unregister();
      }
    },
  );

  it("does not animate another environment or a recycled row", async () => {
    const dismiss = vi.fn(() => ({ finished: Promise.resolve(), restore: vi.fn() }));
    const unregisterOther = registerThreadDismissal("other:thread", dismiss);
    const unregisterRecycled = registerThreadDismissal("env:thread", dismiss);
    unregisterRecycled();
    try {
      expect(await withThreadDismissal("env:thread", async () => true, Boolean)).toBe(true);
      expect(dismiss).not.toHaveBeenCalled();
    } finally {
      unregisterOther();
    }
  });
});
