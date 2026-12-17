import { describe, expect, it } from "vite-plus/test";

import { scoreSlashSkillQuery } from "./composerSlashSkillSearch";

describe("scoreSlashSkillQuery", () => {
  it("matches decomposed and composed text alike", () => {
    const skill = {
      name: "hangul-review",
      path: "/tmp/hangul-review/SKILL.md",
      enabled: true,
      displayName: "한글 리뷰".normalize("NFD"),
      description: "Café notes",
    };

    expect(scoreSlashSkillQuery(skill, "skill:한글")).not.toBeNull();
    expect(scoreSlashSkillQuery(skill, "café".normalize("NFD"))).not.toBeNull();
  });
});

describe("scoreSlashSkillQuery rendered prefix", () => {
  it("matches the rendered skill prefix", () => {
    const browserSkill = {
      name: "browser",
      path: "/skills/browser/SKILL.md",
      enabled: true,
      shortDescription: "Open and control the in-app browser",
    };
    expect(scoreSlashSkillQuery(browserSkill, "skill")).not.toBeNull();
    expect(scoreSlashSkillQuery(browserSkill, "skill:brow")).not.toBeNull();
  });
});
