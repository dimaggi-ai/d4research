import { formatComposerContextReference } from "@d4research/shared/composerContextReferences";
import { ComposerContextId } from "@d4research/contracts/composerContext";
import { describe, expect, it } from "vite-plus/test";
import { maskPrompt, PROMPT_TIDY_MAX_CHARS, restorePrompt, tidyPrompt } from "./promptTidy";

/** A model that edits only the prose and echoes placeholders back in place. */
const proofread = (fixes: Record<string, string>) => async (prompt: string) => {
  let output = prompt.replace(/^<draft>\n|\n<\/draft>$/g, "");
  for (const [from, to] of Object.entries(fixes)) output = output.replaceAll(from, to);
  return output;
};

describe("maskPrompt", () => {
  it("hides code, paths, identifiers, and flags from the model", () => {
    const masked = maskPrompt(
      "pls fix teh bug in apps/web/src/App.tsx where useEffect runs twise, run `vp test run` with --watch",
    );
    expect(masked.text).toBe(
      "pls fix teh bug in {{0}} where {{1}} runs twise, run {{2}} with {{3}}",
    );
    expect(masked.spans).toEqual(["apps/web/src/App.tsx", "useEffect", "`vp test run`", "--watch"]);
  });

  it("keeps sentence punctuation outside a protected word", () => {
    expect(maskPrompt("Look at (main.ts).").text).toBe("Look at ({{0}}).");
  });

  it("protects fenced code, URLs, composer tokens, and a leading delegation directive", () => {
    const reference = formatComposerContextReference({
      kind: "file",
      contextId: ComposerContextId.make("ctx_1"),
      label: "notes",
    });
    const masked = maskPrompt(
      `!codex:gpt-5 see ${reference} and https://example.com/a?b=1 then $review-skill now\n\`\`\`\nconst a = 1\n\`\`\``,
    );
    expect(masked.spans).toEqual([
      "!codex:gpt-5",
      reference,
      "https://example.com/a?b=1",
      "$review-skill",
      "```\nconst a = 1\n```",
    ]);
  });

  it("protects tilde fences and quoted paths with spaces", () => {
    const masked = maskPrompt('open "/tmp/my notes.txt" and\n~~~js\nconst mesage = "teh";\n~~~');
    expect(masked.spans).toEqual(['"/tmp/my notes.txt"', '~~~js\nconst mesage = "teh";\n~~~']);
  });

  it("protects literal placeholder text so restoring cannot confuse it", () => {
    expect(maskPrompt("keep {{0}} literal").spans).toEqual(["{{0}}"]);
  });
});

describe("restorePrompt", () => {
  const masked = maskPrompt("pls fix teh bug in src/a.ts and src/b.ts");

  it("restores protected spans into the rewrite", () => {
    expect(restorePrompt(masked, "Please fix the bug in {{0}} and {{1}}.")).toBe(
      "Please fix the bug in src/a.ts and src/b.ts.",
    );
  });

  it("strips an echoed draft wrapper", () => {
    expect(restorePrompt(masked, "<draft>\nFix the bug in {{0}} and {{1}}.\n</draft>")).toBe(
      "Fix the bug in src/a.ts and src/b.ts.",
    );
  });

  it("rejects dropped, duplicated, invented, or reordered placeholders", () => {
    expect(restorePrompt(masked, "Fix the bug in {{0}}.")).toBeNull();
    expect(restorePrompt(masked, "Fix {{0}}, {{0}} and {{1}}.")).toBeNull();
    expect(restorePrompt(masked, "Fix {{0}}, {{1}} and {{2}}.")).toBeNull();
    expect(restorePrompt(masked, "Fix the bug in {{1}} and {{0}}.")).toBeNull();
  });

  it("rejects text glued onto a protected span", () => {
    expect(restorePrompt(masked, "Fix the bug in {{0}}.bak and {{1}}.")).toBeNull();
    expect(restorePrompt(masked, "Fix the bug in old/{{0}} and {{1}}.")).toBeNull();
  });

  it("rejects a reply that answers the draft instead of editing it", () => {
    expect(
      restorePrompt(
        masked,
        "Sure! To fix the bug in {{0}} and {{1}}, first open both files, then check the imports, add a regression test, and run the suite again to confirm.",
      ),
    ).toBeNull();
  });
});

describe("tidyPrompt", () => {
  it("returns the proofread draft with technical text untouched", async () => {
    const result = await tidyPrompt(
      "pls fix teh bug in useEffect_hook.ts",
      proofread({ pls: "Please", teh: "the" }),
    );
    expect(result).toEqual({ kind: "tidied", text: "Please fix the bug in useEffect_hook.ts" });
  });

  it("reports a draft that needs no changes", async () => {
    expect(await tidyPrompt("Fix the bug.", proofread({}))).toEqual({ kind: "unchanged" });
  });

  it("refuses drafts beyond the on-device context window", async () => {
    const respond = async () => {
      throw new Error("model should not be called");
    };
    expect(await tidyPrompt("a".repeat(PROMPT_TIDY_MAX_CHARS + 1), respond)).toEqual({
      kind: "too-long",
    });
  });

  it("rejects a rewrite that lost protected text", async () => {
    expect(await tidyPrompt("fix src/a.ts", async () => "Fix the file.")).toEqual({
      kind: "rejected",
    });
  });
});
