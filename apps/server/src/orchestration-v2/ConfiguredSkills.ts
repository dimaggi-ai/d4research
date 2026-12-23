import type { ServerSettings } from "@d4research/contracts/settings";
import type { ThreadId } from "@d4research/contracts/baseSchemas";
import type { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import { SKILL_MENTION_PATTERN } from "@d4research/shared/composerInlineTokens";
import {
  appendEnabledSkillsContext,
  mergeEnabledSkillNames,
  extractTrailingEnabledSkillsContext,
} from "@d4research/shared/enabledSkillsContext";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { readSkillsInventory, type SkillsInventoryRoot } from "../skillsInventory.ts";

/** Preserve the accepted skill snapshot when a provider-bound prompt is expanded. */
export function withPersistedSkillsContext(text: string, acceptedText: string): string {
  const { promptText } = extractTrailingEnabledSkillsContext(acceptedText);
  return (
    extractTrailingEnabledSkillsContext(text).promptText + acceptedText.slice(promptText.length)
  );
}

const priority: Readonly<Record<SkillsInventoryRoot, number>> = {
  project: 0,
  "codex-user": 1,
  "claude-user": 2,
  "junie-user": 3,
  "agy-user": 4,
};

/** Append references after client context, without modifying the handoff or pipeline envelope. */
export const appendConfiguredSkillsToMessage = Effect.fn("appendConfiguredSkillsToMessage")(
  function* (input: {
    readonly text: string;
    readonly threadId: ThreadId;
    readonly cwd: string | null;
    readonly skills: ServerSettings["skills"];
    /** Same isolated inventory override supported by readSkillsInventory. */
    readonly homeDir?: string;
  }) {
    return yield* Effect.gen(function* () {
      const names = mergeEnabledSkillNames(
        input.skills.enabledByDefault,
        input.skills.enabledByThread[input.threadId] ?? [],
      );
      if (names.length === 0) return appendEnabledSkillsContext(input.text, []);
      const fileSystem = yield* FileSystem.FileSystem;
      const inventory = yield* readSkillsInventory({
        ...(input.cwd === null ? {} : { cwd: input.cwd }),
        ...(input.homeDir === undefined ? {} : { homeDir: input.homeDir }),
      });
      const candidates = inventory
        .filter((entry) => entry.kind === "skill" && names.includes(entry.name))
        .sort((left, right) => priority[left.root] - priority[right.root]);
      const global = new Set(input.skills.enabledByDefault);
      const references = yield* Effect.forEach(names, (name) =>
        Effect.gen(function* () {
          const entry = candidates.find((candidate) => candidate.name === name);
          if (
            !entry ||
            !(yield* fileSystem.exists(entry.path).pipe(Effect.orElseSucceed(() => false)))
          )
            return null;
          return {
            name,
            path: entry.path,
            description: entry.description,
            scope: global.has(name) ? ("global" as const) : ("session" as const),
          };
        }),
      );
      return appendEnabledSkillsContext(
        input.text,
        references.filter((reference) => reference !== null),
      );
    }).pipe(Effect.catchCause(() => Effect.succeed(input.text)));
  },
);

/**
 * The `$` menu lists every skill in the environment for every provider. A provider that does not
 * list a mentioned skill itself gets the path of its instructions; the stored message stays as sent.
 */
export const withSkillReferences = Effect.fn("withSkillReferences")(function* (input: {
  readonly text: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly cwd: string;
  readonly homeDir?: string;
}) {
  const mentioned = new Set(
    [...input.text.matchAll(SKILL_MENTION_PATTERN)].flatMap((match) => match[2] ?? []),
  );
  if (mentioned.size === 0) return input.text;
  const providers = yield* (yield* ProviderRegistry).getProviders;
  const own = providers.find((provider) => provider.instanceId === input.providerInstanceId);
  for (const skill of own?.skills ?? []) mentioned.delete(skill.name);
  if (mentioned.size === 0) return input.text;
  const inventory = yield* readSkillsInventory({
    cwd: input.cwd,
    ...(input.homeDir === undefined ? {} : { homeDir: input.homeDir }),
  });
  const skills = inventory
    .filter((entry) => entry.kind === "skill")
    .sort((left, right) => priority[left.root] - priority[right.root]);
  const references = [...mentioned].flatMap((name) => {
    const skill = skills.find((entry) => entry.name === name);
    return skill === undefined
      ? []
      : [
          `- ${JSON.stringify(name)}${skill.description ? `: ${skill.description}` : ""}\n  Instructions: ${JSON.stringify(skill.path)}`,
        ];
  });
  return references.length === 0
    ? input.text
    : [
        `${input.text}\n\nThe user attached these skills to this message. Read each listed SKILL.md before acting and apply its instructions:`,
        ...references,
      ].join("\n");
});
