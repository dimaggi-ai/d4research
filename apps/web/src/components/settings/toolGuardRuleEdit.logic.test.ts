import type { ToolGuardPolicyCondition } from "@d4research/contracts";
import { describe, expect, it } from "vite-plus/test";

import { editedConditions, firstMatcher } from "./toolGuardRuleEdit.logic";

const command = (value: string): ToolGuardPolicyCondition => ({
  field: "parameters.command",
  operator: "regex",
  value,
});

describe("Tool Guard rule dialog", () => {
  const secrets: ToolGuardPolicyCondition = {
    and: [{ or: [command("env"), command("TOKEN")] }, command("curl")],
  };

  it("keeps every pattern of a rule when only its effect or description changes", () => {
    const shown = firstMatcher(secrets);
    expect(shown.value).toBe("env");
    expect(editedConditions(secrets, shown.field!, shown.value!)).toBe(secrets);
  });

  it("saves the one matcher the user typed", () => {
    expect(editedConditions(secrets, "parameters.command", "npm")).toEqual(command("npm"));
    expect(editedConditions(undefined, "parameters.command", "npm")).toEqual(command("npm"));
  });
});
