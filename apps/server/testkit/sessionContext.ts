// d4research prepends blank-line-led session context blocks to each prompt, inside any wrapper;
// upstream recordings hold the bare prompt.
const SESSION_CONTEXT_PREFIX =
  /(?:^\s*|\n\n)<(project-workspaces|project-agent-guidance|project-memory|thread-workspace|thread-pull-requests|other-machines)>[\s\S]*?<\/\1>(?:\s*<(project-workspaces|project-agent-guidance|project-memory|thread-workspace|thread-pull-requests|other-machines)>[\s\S]*?<\/\2>)*\s*/g;

export const withoutSessionContext = (text: string) => text.replace(SESSION_CONTEXT_PREFIX, "");

export const stripSessionContext = (value: unknown): unknown => {
  if (typeof value === "string") return withoutSessionContext(value);
  if (Array.isArray(value)) return value.map(stripSessionContext);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, stripSessionContext(entry)]),
  );
};
