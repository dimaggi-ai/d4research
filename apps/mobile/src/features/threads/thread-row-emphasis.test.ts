import { describe, expect, it } from "vite-plus/test";

import { shouldFadeThreadRow } from "./thread-row-emphasis";

describe("shouldFadeThreadRow", () => {
  it("fades background work", () => {
    expect(shouldFadeThreadRow({ status: "preparing", selected: false })).toBe(true);
    expect(shouldFadeThreadRow({ status: "working", selected: false })).toBe(true);
    expect(shouldFadeThreadRow({ status: "waiting", selected: false })).toBe(true);
  });

  it("keeps rows that need a human at full strength", () => {
    for (const status of ["approval", "input", "failed", "limited", "ready"] as const) {
      expect(shouldFadeThreadRow({ status, selected: false })).toBe(false);
    }
  });

  it("never fades the selected row", () => {
    expect(shouldFadeThreadRow({ status: "working", selected: true })).toBe(false);
  });
});
