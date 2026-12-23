import type { InlineSkill } from "@d4research/shared/inlineSkills";
import type {
  OrchestrationV2SearchThreadResult,
  ProviderInstanceId,
  ScopedThreadRef,
} from "@d4research/contracts";
import { scopedThreadKey } from "@d4research/client-runtime/environment";
import { noneSelectedLabel } from "@d4research/client-runtime/work-log/user-input";
import { useMessages } from "gt-react";
import { useEffect, useRef, useState, useContext, useLayoutEffect, type RefObject } from "react";
import type { EnvironmentThread } from "@d4research/client-runtime/state/shell";
import { RegistryContext } from "@effect/atom-react";
import type { Atom } from "effect/reactivity";
import { useStableCallback } from "~/hooks/useStableCallback";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useEnvironmentQuery } from "~/state/query";
import { useDebouncedValue } from "~/state/queries";
import type { ThemeAppearance } from "~/themePalette";
import {
  buildThreadFindInput,
  type ThreadFindPositionReader,
  type ThreadFindStart,
  stepThreadFindIndex,
} from "./threadFind";
import { subscribeThreadFindOpen } from "./threadFindActionBus";
import { toastManager } from "../ui/toast";

const EMPTY_SKILLS: readonly InlineSkill[] = [];

const CLOSED_FIND = {
  threadKey: null as string | null,
  query: "",
  offset: 0,
  start: undefined as ThreadFindStart | undefined,
  focusRequestId: 0,
  navigationId: 0,
  requestId: 0,
  localSelection: null as {
    theme: ThemeAppearance;
    base: OrchestrationV2SearchThreadResult;
    baseNavigationId: number;
    activeIndex: number;
    match: NonNullable<OrchestrationV2SearchThreadResult["match"]>;
    navigationId: number;
  } | null,
};

export function useThreadFind({
  thread,
  enabled,
  isOpen: requestedOpen,
  onOpenChange,
  progressive = false,
  serverSkills = false,
  providerInstanceId = null,
  skills = EMPTY_SKILLS,
  contentAtom,
}: {
  thread: ScopedThreadRef | null;
  enabled: boolean;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  progressive?: boolean;
  serverSkills?: boolean;
  providerInstanceId?: ProviderInstanceId | null;
  skills?: readonly InlineSkill[];
  contentAtom: Atom.Atom<EnvironmentThread | null> | null;
}) {
  // Held in state so the timeline props that carry it can be stored in state too.
  const [positionReader] = useState<RefObject<ThreadFindPositionReader | null>>(() => ({
    current: null,
  }));
  const skillsKey = serverSkills
    ? skills.map(({ name, displayName }) => `${name}\0${displayName ?? ""}`).join("\n")
    : "";
  const lastSkillsKeyRef = useRef(skillsKey);
  const registry = useContext(RegistryContext);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshAfterSearchRef = useRef(false);
  const threadKey = thread ? scopedThreadKey(thread) : null;
  const [state, setState] = useState(CLOSED_FIND);
  if (state.threadKey !== null && (!requestedOpen || !enabled || state.threadKey !== threadKey))
    setState(CLOSED_FIND);
  const isOpen = requestedOpen && enabled && threadKey !== null && state.threadKey === threadKey;
  const open = useStableCallback(() => {
    if (threadKey === null) return;
    if (!enabled) {
      toastManager.add({
        id: "thread-find-unavailable",
        title: "Thread search is unavailable on this server.",
        description: "Update the server to enable it.",
      });
      return;
    }
    const start =
      state.threadKey === threadKey && state.query.trim()
        ? positionReader.current?.(state.query.trim())
        : undefined;
    setState((previous) => {
      const current = previous.threadKey === threadKey ? previous : CLOSED_FIND;
      return {
        ...current,
        threadKey,
        focusRequestId: previous.focusRequestId + 1,
        ...(current.query.trim()
          ? {
              start,
              offset: 0,
              localSelection: null,
              navigationId: current.navigationId + 1,
              requestId: current.navigationId + 1,
            }
          : {}),
      };
    });
    onOpenChange(true);
  });
  const close = useStableCallback(() => {
    setState(CLOSED_FIND);
    onOpenChange(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes the mounted thread search to external open-search commands.
  useEffect(() => subscribeThreadFindOpen(open), [open]);
  const theme = useRenderedAppearance();
  const requestId =
    state.localSelection && state.localSelection.theme !== theme
      ? state.navigationId
      : state.requestId;
  // A theme switch after local stepping restarts the search from the stepped match.
  const stepped = state.localSelection;
  const restart =
    stepped && stepped.theme !== theme && stepped.navigationId > state.requestId
      ? { entryId: stepped.match.entryId, occurrence: stepped.match.occurrence }
      : null;

  const remote = useServerResults(
    isOpen ? thread : null,
    state.query,
    restart ? 0 : state.offset,
    requestId,
    restart ?? state.start,
    skills,
    serverSkills,
    providerInstanceId,
    progressive,
    theme,
  );
  const status: "loading" | "error" | null = remote.error
    ? "error"
    : remote.isPending && remote.data === null
      ? "loading"
      : null;
  const localSelection = rebaseLocalSelection(
    state.localSelection,
    remote.data,
    remote.navigationId,
    theme,
  );
  const count = remote.data?.totalMatches ?? 0;
  const activeIndex = localSelection?.activeIndex ?? remote.data?.activeIndex ?? 0;
  const selectedMatch = localSelection?.match ?? remote.data?.match;
  const entryId = selectedMatch?.entryId;
  const runId = selectedMatch?.runId;
  const occurrence = selectedMatch?.occurrence;
  const counting = remote.data?.complete === false;
  const navigationId = localSelection?.navigationId ?? remote.navigationId;
  const findExpanded = isOpen && state.query.trim().length > 0;
  const findQuery = isOpen && remote.data?.match ? state.query : "";
  const nextTimeline = {
    findOpen: isOpen,
    findExpanded,
    findQuery,
    activeFindMatch:
      entryId !== undefined && occurrence !== undefined
        ? { entryId, runId: runId ?? null, occurrence }
        : null,
    findNavigationId: navigationId,
  };
  // Finishing the count or a pending response must not rerender the timeline or
  // request another jump, so these keep their identity until a field changes.
  const [storedTimeline, setTimeline] = useState(() => ({
    fields: nextTimeline,
    props: { ...nextTimeline, findPositionReaderRef: positionReader },
  }));
  let timeline = storedTimeline;
  if (!sameTimeline(timeline.fields, nextTimeline)) {
    timeline = {
      fields: nextTimeline,
      props: { ...nextTimeline, findPositionReaderRef: positionReader },
    };
    setTimeline(timeline);
  }
  const match = timeline.fields.activeFindMatch;
  const step = (delta: 1 | -1) => {
    if (count === 0 || counting) return;
    setState((previous) => {
      const local = rebaseLocalSelection(
        previous.localSelection,
        remote.data,
        remote.navigationId,
        theme,
      );
      const pending = previous.navigationId !== (local?.navigationId ?? remote.navigationId);
      const selected = local?.match ?? remote.data?.match;
      const nextIndex = stepThreadFindIndex(
        local?.activeIndex ?? remote.data?.activeIndex ?? 0,
        count,
        delta,
      );
      const entry = remote.data?.navigation?.find(
        (entry) => nextIndex >= entry.startIndex && nextIndex < entry.startIndex + entry.count,
      );
      const nextNavigationId = previous.navigationId + 1;
      if (
        !pending &&
        !remote.isPending &&
        entry &&
        remote.data &&
        (!local ||
          local.base === remote.data ||
          remote.data.navigation?.some(
            (entry) =>
              entry.entryId === local.match.entryId && local.match.occurrence < entry.count,
          )) &&
        refreshTimerRef.current === null &&
        !refreshAfterSearchRef.current
      ) {
        return {
          ...previous,
          navigationId: nextNavigationId,
          localSelection: {
            theme,
            base: remote.data,
            baseNavigationId: remote.navigationId,
            activeIndex: nextIndex,
            match: {
              entryId: entry.entryId,
              runId: entry.runId,
              occurrence: nextIndex - entry.startIndex,
            },
            navigationId: nextNavigationId,
          },
        };
      }
      return {
        ...previous,
        start:
          pending || !selected
            ? previous.start
            : { entryId: selected.entryId, occurrence: selected.occurrence },
        offset: pending ? previous.offset + delta : delta,
        navigationId: nextNavigationId,
        requestId: nextNavigationId,
      };
    });
  };

  const refreshLiveResultsRef = useRef(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the scheduled search refresh callback current with the committed query and selected match.
  useLayoutEffect(() => {
    refreshLiveResultsRef.current = () => {
      if (!isOpen || !state.query.trim()) return;
      // Paging can change client content while the server is still counting.
      // Coalesce those updates instead of repeatedly restarting the scan.
      if (remote.isPending) {
        refreshAfterSearchRef.current = true;
        return;
      }
      if (!match || state.navigationId !== navigationId) {
        remote.refresh();
        return;
      }
      const start = { entryId: match.entryId, occurrence: match.occurrence };
      if (
        state.offset === 0 &&
        state.start?.entryId === start.entryId &&
        state.start.occurrence === start.occurrence &&
        state.requestId === state.navigationId
      ) {
        remote.refresh();
      } else {
        setState((previous) => ({
          ...previous,
          start,
          offset: 0,
          requestId: previous.navigationId,
        }));
      }
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retained post-search refresh sequencing for deferred streamed content; moving it requires preserving scan completion ordering.
  useEffect(() => {
    if (!refreshAfterSearchRef.current || remote.isPending) return;
    refreshAfterSearchRef.current = false;
    if (!remote.error) refreshLiveResultsRef.current();
  }, [remote.isPending, remote.error]);
  const scheduleRefresh = useStableCallback(() => {
    if (refreshTimerRef.current !== null || refreshAfterSearchRef.current) return;
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      refreshLiveResultsRef.current();
    }, 300);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Skills resolve on the server, so a renamed skill needs a new search.
  useEffect(() => {
    if (lastSkillsKeyRef.current === skillsKey) return;
    lastSkillsKeyRef.current = skillsKey;
    if (isOpen && state.query.trim()) scheduleRefresh();
  }, [skillsKey, isOpen, state.query, scheduleRefresh]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe streaming content without rerendering chat or the search bar for every token.
  useLayoutEffect(() => {
    if (!isOpen || !state.query.trim() || contentAtom === null) return;
    const unsubscribe = registry.subscribe(contentAtom, scheduleRefresh);
    return () => {
      unsubscribe();
      if (refreshTimerRef.current !== null) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      refreshAfterSearchRef.current = false;
    };
  }, [registry, contentAtom, isOpen, state.query, scheduleRefresh]);

  return {
    isOpen,
    open,
    close,
    barProps: {
      open: isOpen,
      query: state.query,
      matchCount: count,
      counting,
      activeIndex,
      status,
      navigationId: state.navigationId,
      settled:
        status === "error" || (status === null && !counting && navigationId === state.navigationId),
      focusRequestId: state.focusRequestId,
      onRetry: remote.refresh,
      onQueryChange: (query: string) => {
        const start = positionReader.current?.(query.trim());
        setState((previous) => ({
          ...previous,
          query,
          offset: 0,
          start,
          localSelection: null,
          navigationId: previous.navigationId + 1,
          requestId: previous.navigationId + 1,
        }));
      },
      onStep: step,
      onClose: close,
    },
    timelineProps: timeline.props,
  };
}

type TimelineFields = Omit<
  ReturnType<typeof useThreadFind>["timelineProps"],
  "findPositionReaderRef"
>;

function sameTimeline(a: TimelineFields, b: TimelineFields) {
  const aMatch = a.activeFindMatch;
  const bMatch = b.activeFindMatch;
  return (
    a.findOpen === b.findOpen &&
    a.findExpanded === b.findExpanded &&
    a.findQuery === b.findQuery &&
    a.findNavigationId === b.findNavigationId &&
    (aMatch === null || bMatch === null
      ? aMatch === bMatch
      : aMatch.entryId === bMatch.entryId &&
        aMatch.runId === bMatch.runId &&
        aMatch.occurrence === bMatch.occurrence)
  );
}

function rebaseLocalSelection(
  selection: typeof CLOSED_FIND.localSelection,
  data: OrchestrationV2SearchThreadResult | null,
  navigationId: number,
  theme: ThemeAppearance,
) {
  if (!selection || !data || selection.theme !== theme) return null;
  if (selection.base === data && selection.baseNavigationId === navigationId) return selection;
  if (navigationId >= selection.navigationId) return null;
  const entry = data.navigation?.find((entry) => entry.entryId === selection.match.entryId);
  if (!entry || selection.match.occurrence >= entry.count) return selection;
  const activeIndex = entry.startIndex + selection.match.occurrence;
  return activeIndex === selection.activeIndex ? selection : { ...selection, activeIndex };
}

function useServerResults(
  thread: ScopedThreadRef | null,
  query: string,
  offset: number,
  navigationId: number,
  start: ThreadFindStart | undefined,
  skills: readonly InlineSkill[],
  serverSkills: boolean,
  providerInstanceId: ProviderInstanceId | null,
  progressive: boolean,
  theme: ThemeAppearance,
) {
  const answerLabel = noneSelectedLabel(useMessages());
  const skillLabels = serverSkills
    ? null
    : skills.map(({ name, displayName }) => ({ name, displayName }));
  const normalizedQuery = query.trim();
  const debouncedQuery = useDebouncedValue(normalizedQuery, 100);
  const environmentId = thread?.environmentId;
  const threadId = thread?.threadId;
  const target =
    environmentId && threadId && debouncedQuery && normalizedQuery === debouncedQuery
      ? {
          environmentId,
          input: buildThreadFindInput({
            threadId,
            query: debouncedQuery,
            theme,
            start,
            offset,
            skills: skillLabels ?? EMPTY_SKILLS,
            serverSkills,
            providerInstanceId,
            noneSelectedLabel: answerLabel,
          }),
        }
      : null;
  const targetKey = target ? JSON.stringify([progressive, target]) : null;
  // Resolving the atom only when the request changes keeps unrelated renders from
  // touching the atom family.
  const [storedAtom, setStoredAtom] = useState(() => ({
    key: targetKey,
    atom: resolveThreadFindAtom(target, progressive),
  }));
  let atom = storedAtom.atom;
  if (storedAtom.key !== targetKey) {
    atom = resolveThreadFindAtom(target, progressive);
    setStoredAtom({ key: targetKey, atom });
  }
  const result = useEnvironmentQuery(atom);
  const key = thread
    ? JSON.stringify([
        thread.environmentId,
        thread.threadId,
        normalizedQuery,
        serverSkills ? providerInstanceId : skillLabels,
        theme,
        answerLabel,
      ])
    : null;
  const [previous, setPrevious] = useState({
    key,
    data: result.data,
    navigationId,
  });
  if (
    previous.key !== key ||
    (result.data !== null &&
      (!result.isPending || (progressive && previous.data !== result.data)) &&
      (previous.data !== result.data || previous.navigationId !== navigationId))
  ) {
    const response = result.data;
    setPrevious({
      key,
      data: response,
      navigationId,
    });
  }
  return {
    ...result,
    data: key === previous.key && !result.error ? previous.data : null,
    navigationId: previous.navigationId,
    isPending:
      thread !== null &&
      normalizedQuery.length > 0 &&
      (normalizedQuery !== debouncedQuery || result.isPending),
  };
}

function resolveThreadFindAtom(
  target: Parameters<typeof orchestrationEnvironment.threadFind>[0] | null,
  progressive: boolean,
) {
  if (!target) return null;
  return progressive
    ? orchestrationEnvironment.threadFindProgressive(target)
    : orchestrationEnvironment.threadFind(target);
}
