import { useAtomValue } from "@effect/atom-react";
import { toggleThreadGroupCollapse } from "@d4research/client-runtime/state/thread-groups";
import type { ThreadListGroupHeading } from "@d4research/client-runtime/state/thread-list";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo, useCallback, useLayoutEffect, useRef } from "react";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListShelfPreferences() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const workingShelfEnabled = loaded && preferencesResult.value.workingShelfEnabled === true;
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;
  const snoozedShelfExpandedRef = useRef(snoozedShelfExpanded);
  const settledShelfExpandedRef = useRef(settledShelfExpanded);
  const workingShelfExpandedRef = useRef(workingShelfExpanded);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile optimistic toggle snapshots when persisted preference values change.
  useLayoutEffect(() => {
    snoozedShelfExpandedRef.current = snoozedShelfExpanded;
    settledShelfExpandedRef.current = settledShelfExpanded;
    workingShelfExpandedRef.current = workingShelfExpanded;
  }, [snoozedShelfExpanded, settledShelfExpanded, workingShelfExpanded]);
  const boringSidebarEnabled = loaded && preferencesResult.value.boringSidebarEnabled === true;
  const collapsedFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : null;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedFolders ?? []),
    [collapsedFolders],
  );
  const toggledGroups = loaded ? preferencesResult.value.threadListToggledGroups : null;
  const toggledGroupKeys = useMemo(() => new Set(toggledGroups ?? []), [toggledGroups]);

  const toggleSnoozedShelf = useCallback(() => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  }, [loaded, savePreferences]);
  const toggleSettledShelf = useCallback(() => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  }, [loaded, savePreferences]);
  const toggleWorkingShelf = useCallback(() => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  }, [loaded, savePreferences]);
  const toggleProjectFolder = useCallback(
    (folderKey: string) => {
      if (!loaded) return;
      void savePreferences({
        transform: (current) => {
          const next = new Set(current.threadListCollapsedProjectFolders ?? []);
          if (!next.delete(folderKey)) next.add(folderKey);
          return { threadListCollapsedProjectFolders: [...next] };
        },
      });
    },
    [loaded, savePreferences],
  );

  const toggleThreadGroup = useCallback(
    ({ section, group }: ThreadListGroupHeading) => {
      if (!loaded) return;
      void savePreferences({
        transform: (current) => ({
          threadListToggledGroups: toggleThreadGroupCollapse(
            current.threadListToggledGroups ?? [],
            section,
            group.id,
          ),
        }),
      });
    },
    [loaded, savePreferences],
  );

  return {
    loaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } as const;
}
