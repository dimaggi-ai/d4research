import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  toggleSettingsEnvironment,
  settingsTargetsForProject,
} from "./settings-environment-filter.logic";

const laptop = { environmentId: EnvironmentId.make("laptop") };
const server = { environmentId: EnvironmentId.make("server") };
const group = { members: [{ project: server }] };

describe("settingsTargetsForProject", () => {
  it("keeps an explicitly empty environment selection empty", () => {
    expect(settingsTargetsForProject([], null)).toEqual([]);
    expect(settingsTargetsForProject([], group)).toEqual([]);
  });
  it("does not fall back outside the selected project or a missing group", () => {
    expect(settingsTargetsForProject([laptop], group)).toEqual([]);
    expect(settingsTargetsForProject([laptop, server], undefined)).toEqual([]);
  });
  it("keeps selected environments in order and narrows to project members", () => {
    expect(settingsTargetsForProject([laptop, server], null)).toEqual([laptop, server]);
    expect(settingsTargetsForProject([laptop, server], group)).toEqual([server]);
  });
});

describe("settings selection across disconnected environments", () => {
  const a = EnvironmentId.make("a");
  const b = EnvironmentId.make("b");
  const c = EnvironmentId.make("c");
  const d = EnvironmentId.make("d");
  const all = [a, b, c, d].map((environmentId) => ({ environmentId }));
  const connected = all.filter((entry) => entry.environmentId !== b);

  it.each([
    {
      name: "keeps offline environments selected from All",
      selected: null,
      toggles: [c],
      expected: [a, b, d],
    },
  ])("$name", ({ selected, toggles, expected }) => {
    let next: ReadonlySet<EnvironmentId> | null = selected;
    for (const id of toggles) {
      next = toggleSettingsEnvironment(next, connected, id, all);
    }
    expect(next).toEqual(expected === null ? null : new Set(expected));
  });
});
