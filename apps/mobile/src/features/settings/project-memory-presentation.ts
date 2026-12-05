export interface ProjectMemoryDraft {
  readonly name: string;
  readonly description: string;
  readonly content: string;
}

const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

/** Mirrors the ProjectMemoryFields contract limits so the form fails before the RPC does. */
export function validateProjectMemoryDraft(
  draft: ProjectMemoryDraft,
  options: { readonly editing: boolean; readonly existingNames: ReadonlyArray<string> },
): string | null {
  if (!NAME_PATTERN.test(draft.name) || draft.name.length > 100) {
    return "Name must start with a letter or number and use only letters, numbers, dashes, and underscores (max 100).";
  }
  if (!options.editing && options.existingNames.includes(draft.name)) {
    return "That name already exists. Edit the existing memory instead.";
  }
  const description = draft.description.trim();
  if (description.length === 0 || description.length > 300) {
    return "Description must be 1-300 characters.";
  }
  if (draft.content.length === 0 || draft.content.length > 16_000) {
    return "Content must be 1-16000 characters.";
  }
  return null;
}
