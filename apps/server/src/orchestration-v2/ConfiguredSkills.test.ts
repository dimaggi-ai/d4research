import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@d4research/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ServerProvider } from "@d4research/contracts/server";
import { extractTrailingEnabledSkillsContext } from "@d4research/shared/enabledSkillsContext";
import {
  appendProviderHandoffContext,
  extractTrailingProviderHandoffContext,
} from "@d4research/shared/providerHandoffPrompt";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { appendConfiguredSkillsToMessage, withSkillReferences } from "./ConfiguredSkills.ts";

it.effect(
  "resolves global and chat skills with project priority and preserves prompt envelopes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "d4-configured-skills-" });
        const cwd = path.join(homeDir, "project");
        const write = (directory: string, name: string) =>
          fs
            .makeDirectory(directory, { recursive: true })
            .pipe(
              Effect.andThen(
                fs.writeFileString(
                  path.join(directory, "SKILL.md"),
                  `---\nname: ${name}\ndescription: Test skill\n---\nInstructions`,
                ),
              ),
            );
        yield* write(path.join(homeDir, ".agents", "skills", "global"), "global");
        yield* write(path.join(cwd, ".agents", "skills", "global"), "global");
        yield* write(path.join(homeDir, ".claude", "skills", "session"), "session");
        const threadId = ThreadId.make("thread");
        const skills = {
          enabledForNia: [],
          enabledByDefault: ["global", "missing"],
          enabledByThread: { [threadId]: ["global", "session"] },
        };
        const handoff = appendProviderHandoffContext("Continue the task", {
          sourceThreadId: "source",
          sourceThreadTitle: "Source",
          summary: "Exact context\nwith lines.",
          targetInstanceId: "codex",
          targetModel: "model",
        });
        for (const text of ["/compact", "!research:audit Explain this", handoff]) {
          const result = yield* appendConfiguredSkillsToMessage({
            text,
            threadId,
            cwd,
            homeDir,
            skills,
          });
          const extracted = extractTrailingEnabledSkillsContext(result);
          assert.equal(extracted.promptText, text);
          assert.deepEqual(extracted.globalSkills, ["global"]);
          assert.deepEqual(extracted.sessionSkills, ["session"]);
          assert.include(result, path.join(cwd, ".agents", "skills", "global", "SKILL.md"));
          assert.deepEqual(
            extractTrailingProviderHandoffContext(extracted.promptText),
            extractTrailingProviderHandoffContext(text),
          );
          assert.equal(
            yield* appendConfiguredSkillsToMessage({
              text: result,
              threadId,
              cwd,
              homeDir,
              skills,
            }),
            result,
          );
          assert.equal(
            yield* appendConfiguredSkillsToMessage({
              text: result,
              threadId,
              cwd,
              homeDir,
              skills: { enabledForNia: [], enabledByDefault: [], enabledByThread: {} },
            }),
            text,
          );
        }
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

const provider = (id: string, skills: ServerProvider["skills"]): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make(id),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-23T12:00:00Z",
  models: [],
  skills,
  slashCommands: [],
});

it.effect("tells a provider where a mentioned skill is only when it does not list it itself", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "d4-mentioned-skills-" });
    const directory = path.join(homeDir, ".claude", "skills", "release-notes");
    yield* fs.makeDirectory(directory, { recursive: true });
    const file = path.join(directory, "SKILL.md");
    yield* fs.writeFileString(file, "---\nname: release-notes\ndescription: Notes\n---\nSteps");
    const send = (instance: string, text: string) =>
      withSkillReferences({
        text,
        providerInstanceId: ProviderInstanceId.make(instance),
        cwd: homeDir,
        homeDir,
      });

    const text = "Use $release-notes for $HOME, please";
    const forAgy = yield* send("agy", text);
    assert.isTrue(forAgy.startsWith(`${text}\n\n`));
    assert.include(forAgy, `Instructions: ${JSON.stringify(file)}`);
    assert.notInclude(forAgy, '"HOME"');
    assert.equal(yield* send("claude", text), text);
    assert.equal(
      yield* send("agy", "Costs $5, see $unknown-skill"),
      "Costs $5, see $unknown-skill",
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        NodeServices.layer,
        Layer.effect(
          ProviderRegistry.ProviderRegistry,
          Effect.map(ProviderRegistry.ProviderRegistry, (registry) => ({
            ...registry,
            getProviders: Effect.succeed([
              provider("agy", []),
              provider("claude", [{ name: "release-notes", path: "/own/SKILL.md", enabled: true }]),
            ]),
          })),
        ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
      ),
    ),
  ),
);
