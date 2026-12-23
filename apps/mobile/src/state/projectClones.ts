import { useAtomValue } from "@effect/atom-react";
import { parseScopedProjectKey, scopedProjectKey } from "@d4research/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@d4research/contracts/baseSchemas";
import type { ScopedProjectRef } from "@d4research/contracts/environment";
import type { ProjectCloneSnapshot } from "@d4research/contracts/projectClone";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "./atom-registry";
import { serverEnvironment } from "./server";
import { sourceControlEnvironment } from "./sourceControl";
import * as Option from "effect/Option";

/**
 * `"pending"` while the environment's clone stream has not delivered its
 * first list yet: the draft opens right after a clone starts, and a caller
 * that treated the gap as "no clone" would enable Start for a moment.
 */
export type ProjectCloneState = ProjectCloneSnapshot | "pending" | null;

const EMPTY_CLONES: ReadonlyArray<ProjectCloneSnapshot> = [];
const EMPTY_CLONE_ATOM = Atom.make<ProjectCloneState>(null).pipe(
  Atom.withLabel("mobile-project-clone:empty"),
);

const environmentProjectClonesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<ProjectCloneSnapshot> | "pending" => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    if (config?.environment.capabilities.projectCloneTracking !== true) return EMPTY_CLONES;
    const result = get(sourceControlEnvironment.projectClones({ environmentId, input: {} }));
    // A failed subscription must not hold Start forever. Treating it as
    // "no clone tracked" lets the server's own dispatch guard decide; the
    // registry re-establishes the stream on reconnect.
    if (result._tag === "Failure") return EMPTY_CLONES;
    return Option.getOrElse(AsyncResult.value(result), () => "pending" as const);
  }).pipe(Atom.withLabel(`mobile-project-clones:${environmentId}`)),
);

export const environmentProjectCloneListAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<ProjectCloneSnapshot> => {
    const clones = get(environmentProjectClonesAtom(environmentId));
    return clones === "pending" ? EMPTY_CLONES : clones;
  }).pipe(Atom.withLabel(`mobile-project-clone-list:${environmentId}`)),
);

const projectCloneAtom = Atom.family((key: string) => {
  const ref = parseScopedProjectKey(key);
  return Atom.make((get): ProjectCloneState => {
    if (ref === null) return null;
    const clones = get(environmentProjectClonesAtom(ref.environmentId));
    if (clones === "pending") return "pending";
    return clones.find((clone) => clone.projectId === ref.projectId) ?? null;
  }).pipe(Atom.withLabel(`mobile-project-clone:${key}`));
});

export function useProjectClone(ref: ScopedProjectRef | null): ProjectCloneState {
  return useAtomValue(ref === null ? EMPTY_CLONE_ATOM : projectCloneAtom(scopedProjectKey(ref)));
}

export function waitForHandoffClone(environmentId: EnvironmentId, projectId: ProjectId) {
  const atom = sourceControlEnvironment.projectClones({ environmentId, input: {} });
  return new Promise<ProjectCloneSnapshot | null>((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const read = () => appAtomRegistry.get(atom);
    // The start reply follows server registration, but the cached stream value can predate it.
    const cached = read();
    appAtomRegistry.refresh(atom);
    const check = (result: ReturnType<typeof read>) => {
      if (settled || result === cached || result.waiting || result._tag === "Initial") return;
      const clone =
        result._tag === "Success"
          ? result.value.find((candidate) => candidate.projectId === projectId)
          : undefined;
      if (clone?.phase === "running") return;
      settled = true;
      unsubscribe?.();
      resolve(clone ?? null);
    };
    unsubscribe = appAtomRegistry.subscribe(atom, check);
    if (settled) unsubscribe();
    else check(read());
  });
}
