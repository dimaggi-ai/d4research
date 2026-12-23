import { ENABLED_BY_DEFAULT_SKILL_MAX_COUNT } from "@d4research/contracts/settings";
import type { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { ServerConfig } from "@d4research/contracts/server";
import { fetchEnvironmentSkillsInventory } from "@d4research/client-runtime/state/skills";
import { mergeEnabledSkillNames } from "@d4research/shared/enabledSkillsContext";
import * as Atom from "effect/reactivity/Atom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  listMobileSessionSkillNames,
  mobileSessionSkillSettingsPatch,
  toggleMobileSessionSkill,
} from "./mobileSessionSkills";
import type { ThreadSettingsSessionSkill } from "./thread-settings-menu";

const EMPTY_NAMES: ReadonlyArray<string> = [];

// The web composer lists the /api/skills inventory (user and project skills), which also covers
// skills no provider has scanned yet.
const threadSkillsInventoryAtom = Atom.family((key: string) => {
  const [environmentId, cwd] = JSON.parse(key) as [EnvironmentId, string | null];
  return connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      return prepared === null
        ? Effect.never
        : fetchEnvironmentSkillsInventory({ prepared, cwd: cwd ?? undefined });
    })
    .pipe(Atom.withLabel(`mobile-thread-skills:${key}`));
});

/** Skills enabled for one chat on top of the global set, as the web composer's Skills control. */
export function useThreadSessionSkills(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd: string | null;
  readonly serverConfig: ServerConfig | null;
}): {
  readonly sessionSkills: ReadonlyArray<ThreadSettingsSessionSkill>;
  readonly onToggleSessionSkill: (name: string) => void;
} {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: true,
  });
  const inventory = useEnvironmentQuery(
    threadSkillsInventoryAtom(JSON.stringify([input.environmentId, input.cwd])),
  );
  const settings = input.serverConfig?.settings.skills;
  const globalNames = settings?.enabledByDefault ?? EMPTY_NAMES;
  const sessionNames = (settings?.enabledByThread[input.threadId] ?? EMPTY_NAMES).filter(
    (name) => !globalNames.includes(name),
  );
  const effectiveNames = mergeEnabledSkillNames(globalNames, sessionNames);
  const sessionSkills = listMobileSessionSkillNames({
    providers: input.serverConfig?.providers ?? [],
    globalNames,
    sessionNames,
    projectNames: (inventory.data?.skills ?? [])
      .filter((entry) => entry.kind === "skill")
      .map((entry) => entry.name),
  }).map((name) => {
    const globallyEnabled = globalNames.includes(name);
    const enabled = effectiveNames.includes(name);
    return {
      name,
      enabled,
      globallyEnabled,
      disabled:
        globallyEnabled ||
        (!enabled && effectiveNames.length >= ENABLED_BY_DEFAULT_SKILL_MAX_COUNT),
    };
  });
  const onToggleSessionSkill = (name: string) => {
    const next = toggleMobileSessionSkill({ globalNames, sessionNames, name });
    if (next === null) return;
    void updateSettings({
      environmentId: input.environmentId,
      input: {
        patch: mobileSessionSkillSettingsPatch(input.threadId, name, next.includes(name)),
      },
    });
  };
  return { sessionSkills, onToggleSessionSkill };
}
