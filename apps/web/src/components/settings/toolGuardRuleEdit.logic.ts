import type { ToolGuardPolicyCondition } from "@d4research/contracts";

/** The matcher the rule dialog shows: the condition itself, or the first one inside `and`/`or`. */
export function firstMatcher(conditions: ToolGuardPolicyCondition): ToolGuardPolicyCondition {
  const nested = conditions.and?.[0] ?? conditions.or?.[0];
  return nested ? firstMatcher(nested) : conditions;
}

/**
 * The conditions to save from the dialog. It edits one matcher, so a rule whose matcher did not
 * change keeps its conditions, with every other pattern of an `and`/`or` rule.
 */
export function editedConditions(
  original: ToolGuardPolicyCondition | undefined,
  field: string,
  value: string,
): ToolGuardPolicyCondition {
  if (original) {
    const shown = firstMatcher(original);
    if (shown.field === field && shown.value === value) return original;
  }
  return { field, operator: "regex", value };
}
