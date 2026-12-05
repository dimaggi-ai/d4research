import { describe, expect, it } from "vite-plus/test";

import { validateProjectMemoryDraft } from "./project-memory-presentation";

const valid = {
  name: "mac-memory-is-vram",
  description: "Read before Mac jobs.",
  content: "Mac RAM is VRAM.",
};

describe("project memory draft validation", () => {
  it("accepts a valid new memory", () => {
    expect(validateProjectMemoryDraft(valid, { editing: false, existingNames: [] })).toBeNull();
  });

  it("rejects a duplicate name only when creating", () => {
    expect(
      validateProjectMemoryDraft(valid, { editing: false, existingNames: [valid.name] }),
    ).toContain("already exists");
    expect(
      validateProjectMemoryDraft(valid, { editing: true, existingNames: [valid.name] }),
    ).toBeNull();
  });

  it("rejects invalid names, blank descriptions, and empty content", () => {
    expect(
      validateProjectMemoryDraft(
        { ...valid, name: "bad name" },
        { editing: false, existingNames: [] },
      ),
    ).toContain("Name must start");
    expect(
      validateProjectMemoryDraft(
        { ...valid, description: "  " },
        { editing: false, existingNames: [] },
      ),
    ).toContain("Description must be");
    expect(
      validateProjectMemoryDraft({ ...valid, content: "" }, { editing: false, existingNames: [] }),
    ).toContain("Content must be");
  });
});
