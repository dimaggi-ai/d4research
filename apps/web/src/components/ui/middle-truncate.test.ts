import { describe, expect, it } from "vite-plus/test";

import { splitForMiddleTruncate } from "./middle-truncate";

describe("splitForMiddleTruncate", () => {
  it("keeps a short last path segment whole", () => {
    expect(splitForMiddleTruncate("feature/ui-polish")).toEqual({
      head: "feature/",
      tail: "ui-polish",
    });
  });

  it("starts a long segment's tail on a word, not mid-word", () => {
    expect(splitForMiddleTruncate("d4research/clone-repo-to-other-machine")?.tail).toBe("machine");
    expect(splitForMiddleTruncate("d4research/investigate-release-build-times")?.tail).toBe(
      "times",
    );
  });

  it("falls back to an earlier word when the last one is too short", () => {
    expect(splitForMiddleTruncate("d4research/compare-long-featurenames-ab")?.tail).toBe(
      "featurenames-ab",
    );
  });

  it("keeps the fixed tail when no word break is near", () => {
    expect(splitForMiddleTruncate("d4research/abcdefghijklmnopqrstuvwxyz")?.tail).toBe(
      "qrstuvwxyz",
    );
  });

  it("respects an explicit tail length", () => {
    expect(splitForMiddleTruncate("d4research/clone-repo-to-other-machine", 6)?.tail).toBe(
      "achine",
    );
  });

  it("never cuts inside a grapheme cluster", () => {
    expect(splitForMiddleTruncate("readme-file-👨‍👩‍👧", 2)).toEqual({
      head: "readme-file-",
      tail: "👨‍👩‍👧",
    });
    expect(splitForMiddleTruncate("thumbs-up-👍🏽", 1)).toEqual({
      head: "thumbs-up-",
      tail: "👍🏽",
    });
    expect(splitForMiddleTruncate("👨‍👩‍👧‍👦", 2)).toBeNull();
  });

  it("never starts the tail on a Myanmar vowel sign split off its letter", () => {
    // Intl.Segmenter gives ာ (U+102C) its own cluster, so the cut must move before ရော.
    expect(splitForMiddleTruncate("ဈေးဆိုင် အရောင်းစာရင်း")).toEqual({
      head: "ဈေးဆိုင် အ",
      tail: "ရောင်းစာရင်း",
    });
  });
});
