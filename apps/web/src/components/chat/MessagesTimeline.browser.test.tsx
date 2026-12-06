import {
  buildProviderHandoffPromptText,
  appendProviderHandoffContext,
} from "@d4research/shared/providerHandoffPrompt";
import { appendEnabledSkillsContext } from "@d4research/shared/enabledSkillsContext";
import { RegistryProvider } from "@effect/atom-react";
import { ApprovalRequestId, CheckpointRef } from "@d4research/contracts";
import { type Screen } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { PullRequestLinkPreview } from "../pullRequest/PullRequestLinkPreview";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";
import { readTimelinePosition } from "./timelineScrollAnchoring";
import { useComposerFocusState } from "./useComposerFocusState";
import { AudioPreview } from "../files/AudioPreview";
import { page, userEvent } from "vite-plus/test/browser";
import { RegistryContext } from "@effect/atom-react";
import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Subagent,
} from "@d4research/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import {
  createRef,
  Profiler,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import * as DateTime from "effect/DateTime";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";
import { environmentThreadDetails } from "../../state/threads";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";
import { ScrollToEndButton } from "./TimelineOverlays";
import { useTimelineFollow } from "./useTimelineFollow";
import { resolveTimelineIsAtEnd } from "./MessagesTimeline.logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  type PendingApproval,
  deriveTimelineEntriesFromVisibleTurnItems,
} from "../../session-logic";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import { thoughtPreviewMarkdown } from "./TimelineWorkEntryRow.logic";
import { wordsHast } from "~/markdown/wordsHast";
import { TimelineRowCtx } from "./timelineRowContext";
import { collectThreadFindRanges } from "./threadFindHighlights";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { rememberTimelinePosition } from "./timelineScrollAnchoring";
import { formatComposerContextReference } from "@d4research/shared/composerContextReferences";

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found" as string | null,
  data: null as unknown,
  titles: null as Atom.Atom<AsyncResult.AsyncResult<Record<ThreadId, string>, never>> | null,
  titleEnvironments: [] as EnvironmentId[],
}));
vi.mock(import("~/state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadTitles: (target) => {
        if (environmentQuery.titles === null)
          return actual.orchestrationEnvironment.threadTitles(target);
        environmentQuery.titleEnvironments.push(target.environmentId);
        return environmentQuery.titles;
      },
    },
  };
});
vi.mock(import("~/state/presentation"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const paired = Atom.make({ connection: { phase: "connected" } });
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationAtom: ((environmentId) =>
        String(environmentId) === "paired-machine"
          ? paired
          : actual.environmentPresentations.presentationAtom(
              environmentId,
            )) as typeof actual.environmentPresentations.presentationAtom,
    },
  };
});
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const stubbedAsset = vi.hoisted(() => ({ url: "", failed: false }));
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlState: ((...args: Parameters<typeof actual.useAssetUrlState>) =>
      args[1] === null
        ? { _tag: "Loading" }
        : stubbedAsset.failed
          ? { _tag: "Failure" }
          : stubbedAsset.url
            ? { _tag: "Success", url: stubbedAsset.url }
            : actual.useAssetUrlState(...args)) as typeof actual.useAssetUrlState,
    useAssetUrls: ((...args: Parameters<typeof actual.useAssetUrls>) =>
      stubbedAsset.url
        ? args[1].map(() => stubbedAsset.url)
        : actual.useAssetUrls(...args)) as typeof actual.useAssetUrls,
  };
});

const previewAccess = vi.hoisted(() => ({ granted: false }));
vi.mock(import("~/browser/previewRuntime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewAvailableFor: ((...args) =>
      previewAccess.granted ||
      actual.isPreviewAvailableFor(...args)) as typeof actual.isPreviewAvailableFor,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readEnvironmentScope: ((...args) =>
      previewAccess.granted ||
      actual.readEnvironmentScope(...args)) as typeof actual.readEnvironmentScope,
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: {},
      type,
      ...fields,
    },
  } as never;
}

async function renderElement(element: ReactElement, options: { router?: false } = {}) {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(element, { container, ...options });
  const buttons = (name: string | RegExp) =>
    [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}

function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
  );
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function setup({ scheduledTasks = [] as ReadonlyArray<{ id: string; title: string }> } = {}) {
  environmentQuery.error = "Pull request not found";
  environmentQuery.data = { tasks: scheduledTasks };
}

const TASK_ID = ScheduledTaskId.make("task-1");
const AUTOMATION_PROMPT = "Triage the inbox\n\nLabel every new issue and close duplicates.";

describe("MessagesTimeline work rows", () => {
  it.each([
    { targetEnvironment: ENVIRONMENT_ID, href: `/${ENVIRONMENT_ID}/older-thread`, refresh: true },
    {
      targetEnvironment: "linked-machine",
      href: `/linked/${ENVIRONMENT_ID}/linked-machine/older-thread`,
      refresh: false,
    },
  ])(
    "links a thread read using its recorded title and environment",
    async ({ targetEnvironment, href, refresh }) => {
      setup();
      const titles = Atom.make<AsyncResult.AsyncResult<Record<ThreadId, string>, never>>(
        AsyncResult.initial(),
      );
      const registry = AtomRegistry.make();
      using _registry = { [Symbol.dispose]: () => registry.dispose() };
      environmentQuery.titles = titles;
      environmentQuery.titleEnvironments = [];
      onTestFinished(() => {
        environmentQuery.titles = null;
      });
      const projectedItem = v2Item("dynamic_tool", {
        runId: null,
        toolName: "mcp__t3-code__t3_thread_read",
        input: { threadId: "older-thread" },
        output: {
          thread: {
            threadId: "older-thread",
            title: "Recorded title",
            link: `[Recorded title](t3-thread://v2/${targetEnvironment}/older-thread)`,
          },
        },
        outputOmitted: true,
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
      });
      const entries = deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [projectedItem],
        optimisticMessages: [],
      });
      const props = baseProps();
      await using screen = await renderElement(
        <RegistryContext value={registry}>
          <MessagesTimeline {...props} timelineEntries={entries} />
        </RegistryContext>,
      );
      await expect
        .element(screen.getByRole("link", { name: "Recorded title" }))
        .toHaveAttribute("href", href);
      if (refresh) {
        expect(new Set(environmentQuery.titleEnvironments)).toEqual(new Set([targetEnvironment]));
        await act(() =>
          registry.set(
            titles,
            AsyncResult.success({ [ThreadId.make("older-thread")]: "Current title" }),
          ),
        );
        await expect
          .element(screen.getByRole("link", { name: "Current title" }))
          .toHaveAttribute("href", href);
      } else {
        expect(environmentQuery.titleEnvironments).toEqual([]);
      }
    },
  );

  it("keeps following a streaming turn after a heading is expanded at the bottom", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const entries = [
      ...Array.from({ length: 12 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      message("Progress details\n\n".repeat(50), { role: "assistant", runId }, "progress"),
      work("work-step", { runId, label: "Ran check", tone: "tool" }),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    await expect.element(heading).toHaveStyle({ pointerEvents: "auto" });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
    await heading.click();
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          ...entries,
          message("Streamed reply\n\n".repeat(40), { role: "assistant", runId }, "streamed"),
        ]}
      />,
    );
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
  });

  it.each(["delegated", "legacy", "missing"] as const)(
    "uses the reported task for %s completion notifications",
    async (source) => {
      setup();
      const now = DateTime.makeUnsafe(CREATED_AT);
      const childThreadId = ThreadId.make("shared-child");
      const task = (
        id: string,
        status: OrchestrationV2Subagent["status"],
        result: string,
      ): OrchestrationV2Subagent => ({
        id: NodeId.make(id),
        threadId: ThreadId.make("thread-1"),
        runId: null,
        parentNodeId: NodeId.make("parent-root"),
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Simplify delivery",
        title: "Simplify delivery",
        model: null,
        status,
        result,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const tasks = [
        task("original", "interrupted", "Old interrupted progress"),
        task("continued", "completed", "Final implementation report"),
        task("follow-up", "completed", "Follow-up explanation"),
      ];
      using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
        Atom.make({
          projection: { subagents: tasks, turnItems: [], visibleTurnItems: [] },
        }) as never,
      );
      const onOpenThread = vi.fn();
      await using screen = await renderTimeline(
        (source === "delegated" ? ["continued", "follow-up"] : [source]).map((id) =>
          work(`notification-${id}`, {
            label: "Notification fallback",
            tone: "info",
            itemType: "notification",
            projectedItem: v2Item("notification", {
              id: `notification-${id}`,
              source:
                source === "legacy"
                  ? { kind: "subagent", childThreadId }
                  : { kind: "delegated_task", childThreadId, taskIds: [NodeId.make(id)] },
              outcome: "completed",
              summary: "Notification fallback",
            }),
          }),
        ),
        { onOpenThread },
      );
      if (source === "delegated") {
        expect(screen.text()).toContain("Final implementation report");
        expect(screen.text()).toContain("Follow-up explanation");
        expect(screen.text()).not.toContain("Old interrupted progress");
        await click(screen.buttons("Open Simplify delivery")[0]!);
        // A subagent's card says how it was clicked, so it opens beside the thread or in its place.
        expect(onOpenThread).toHaveBeenCalledWith(childThreadId, undefined, "primary");
      } else if (source === "legacy") {
        expect(screen.text()).toContain("Old interrupted progress");
      } else {
        expect(screen.text()).toContain("Notification fallback");
        expect(screen.text()).not.toContain("Old interrupted progress");
      }
    },
  );

  it("wraps fetched file reads and highlights more lines as they scroll into view", async () => {
    setup();
    const path = "/repo/src/a/long/path/to/worker.ts";
    const firstLine = `    const workerName = "${"background worker ".repeat(6)}";`;
    const lines = [
      firstLine,
      "/* A multiline comment",
      ...Array.from({ length: 36 }, () => "    continue;"),
      "*/",
      "    continue;",
    ];
    const fields = {
      id: "read-source",
      runId: null,
      toolName: "read",
      input: { path },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [
        {
          type: "text",
          text: [
            `Read file ${path}, lines 2115-2154`,
            ...lines.map((text, index) => `${2115 + index}: ${text}`),
          ].join("\n"),
        },
      ],
    }) as { item: unknown };
    environmentQuery.error = null;
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo" },
    );
    screen.container.style.width = "390px";
    const toggle = screen.button(/^Read .*worker\.ts/);
    await click(toggle);
    const output = await vi.waitFor(() => {
      const region = screen.container.querySelector<HTMLElement>('[aria-label="File contents"]');
      expect(region).not.toBeNull();
      return region!;
    });
    const codeLines = Array.from(output.querySelectorAll("code"));
    const [first, second] = codeLines;
    const last = codeLines.at(-1)!;
    expect(first?.textContent).toBe(firstLine);
    expect(first!.getBoundingClientRect().height).toBeGreaterThan(
      second!.getBoundingClientRect().height,
    );
    expect(output.scrollWidth).toBe(output.clientWidth);
    expect(output.scrollHeight).toBeGreaterThan(output.clientHeight);
    expect(screen.text()).toContain("L2115-2154");
    expect(screen.text()).not.toContain("Read file ");

    await userEvent.hover(page.getByText("worker.ts", { exact: true }));
    await vi.waitFor(() => {
      const viewport = document.querySelector('[data-slot="tooltip-viewport"]');
      expect(viewport?.textContent).toBe(path);
      expect(viewport?.querySelectorAll(":scope > span > span")).toHaveLength(
        path.split("/").length,
      );
    });

    await vi.waitFor(() => expect(first?.querySelector("span")?.style.color).toBeTruthy());
    expect(last.querySelector("span")).toBeNull();
    await act(async () => {
      output.scrollTop = output.scrollHeight;
    });
    await vi.waitFor(() => expect(last.querySelector("span")?.style.color).toBeTruthy());
    expect(codeLines[37]?.querySelector("span")?.style.color).toBe(
      second?.querySelector("span")?.style.color,
    );
    expect(last.textContent).toBe(lines.at(-1));

    await click(output);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await click(toggle);
    expect(screen.container.contains(output)).toBe(false);
  });

  it("shows the absolute path once in an expanded missing-file error", async () => {
    setup();
    const relativePath = "opencode/missing.txt";
    const path = `/worktrees/feature/${relativePath}`;
    const fields = {
      id: "read-missing",
      runId: null,
      status: "failed",
      toolName: "read",
      input: { path: relativePath },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [{ type: "text", text: `File not found: ${relativePath}` }],
    }) as { item: unknown };
    environmentQuery.error = null;
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo", markdownCwd: "/worktrees/feature" },
    );
    const toggle = screen.button(/^Read .*missing\.txt/);
    await click(toggle);
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    await vi.waitFor(() => {
      expect(details?.textContent).toBe(`File not found: ${path}`);
    });
  });

  it.each([
    {
      provider: "Cursor SDK",
      path: "/repo/config.json",
      content: '{\n\n  "enabled": true\n}',
      output: { content: '{\n\n  "enabled": true\n}', totalLines: 4, fileSize: 22 },
    },
    {
      provider: "Grok ACP",
      path: "/repo/README.md",
      content: "# todo_list",
      // From the archived Grok 1.0.41 todo_list recording, with the workspace path resolved.
      output: {
        type: "ReadFile",
        FileContent: {
          content: "1→# todo_list\n",
          content_concise: "1→# todo_list\n",
          absolute_path: "/repo/README.md",
          offset: null,
          raw_output: "# todo_list\n",
          total_lines: 2,
        },
      },
    },
  ])(
    "opens a whole-file $provider read without a gutter or range",
    async ({ path, content, output }) => {
      setup();
      await using screen = await renderTimeline(
        deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: [
            v2Item("dynamic_tool", {
              id: "read-config",
              runId: null,
              toolName: "Read",
              input: { path },
              output,
              updatedAt: DateTime.makeUnsafe(CREATED_AT),
            }),
          ],
          optimisticMessages: [],
        }),
        { workspaceRoot: "/repo" },
      );
      const toggle = screen.button(/^Read /);
      await click(toggle);
      const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
      const region = details?.querySelector('[aria-label="File contents"]');
      const lines = Array.from(region?.querySelectorAll("code") ?? []);
      expect(lines.map((line) => line.textContent)).toEqual(content.split("\n"));
      for (const line of lines) {
        expect(line.getBoundingClientRect().height).toBeGreaterThan(0);
      }
      expect(region?.querySelector('[aria-hidden="true"]')).toBeNull();
      expect(details?.textContent).not.toMatch(/L\d+-\d+/);
    },
  );
});

describe("MessagesTimeline messages", () => {
  it("settles when equally long messages have very different rendered heights", async () => {
    const props = baseProps();
    const tall = message("a\n\n".repeat(6000), { role: "assistant" }, "tall");
    const earlier = Array.from({ length: 80 }, (_, index) =>
      message(
        `<details><summary>Reply ${index}</summary>${"compact ".repeat(2250)}</details>`,
        { role: "assistant" },
        `earlier-${index}`,
      ),
    );
    let nestedCommits = 0;
    let maxNestedCommits = 0;
    const onRender = (_id: string, phase: string) => {
      nestedCommits = phase === "nested-update" ? nestedCommits + 1 : 0;
      maxNestedCommits = Math.max(maxNestedCommits, nestedCommits);
    };
    const timeline = (entries: Entry[]) => (
      <Profiler id="timeline" onRender={onRender}>
        <MessagesTimeline {...props} timelineEntries={entries} />
      </Profiler>
    );
    await using screen = await renderElement(timeline([tall]));
    await vi.waitFor(() =>
      expect(props.listRef.current?.getState().sizeAtIndex(0)).toBeGreaterThan(100_000),
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await screen.rerender(timeline([...earlier, tall]));
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
    });
    await vi.waitFor(async () => {
      await act(() => {
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(screen.text().includes("Reply 0")).toBe(true);
      expect(props.listRef.current!.getState().sizeAtIndex(0)).toBeGreaterThan(0);
    });
    expect(maxNestedCommits).toBeLessThan(20);
  });

  it("keeps rows in item order after a reload or thread switch, before any timer runs", async () => {
    setup();
    // NVDA's browse mode keeps the first DOM order it reads, so a timer that sorts rows later is too late.
    using _timers = fakeTimers();
    const thread = (name: string) =>
      Array.from({ length: 120 }, (_, index) =>
        message(
          `${name} turn ${index}:\n\n${"x ".repeat(200)}`,
          { role: index % 2 === 0 ? "user" : "assistant" },
          `${name}-${index}`,
        ),
      );
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={thread("A")} />,
    );
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const expectItemOrder = () => {
      const turns = turnsInDomOrder();
      expect(turns).toEqual(turns.toSorted((a, b) => a - b));
    };

    expect(screen.text()).toContain("A turn 118:");
    expect(turnsInDomOrder()).toContain(0);
    expectItemOrder();

    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-other`}
        timelineEntries={thread("B")}
      />,
    );
    expect(screen.text()).toContain("B turn 118:");
    expect(screen.text()).not.toContain("A turn");
    expectItemOrder();
  });

  it("opens a working parent thread at its end without landing short", async () => {
    setup();
    const props = baseProps();
    const parent = Array.from({ length: 30 }, (_, index) =>
      message(
        `Parent turn ${index}:\n\n${"x ".repeat(200)}`,
        { role: index % 2 === 0 ? "user" : "assistant" },
        `parent-${index}`,
      ),
    );
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        parentThreadLink={{ title: "Parent thread", open: () => {} }}
        timelineEntries={[message("Short child reply.", { role: "assistant" }, "child-0")]}
      />,
    );
    expect(screen.text()).toContain("Subagent of");
    const viewport = props.listRef.current!.getScrollableNode()!;
    const end = () => viewport.scrollHeight - viewport.clientHeight;
    // Distance from the end as each scroll lands, against the content height at that moment.
    const shortfalls: number[] = [];
    viewport.addEventListener("scroll", () =>
      shortfalls.push(Math.round(end() - viewport.scrollTop)),
    );

    // A working parent's footer (queued turns, its subagents) is taller than the child's.
    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-parent`}
        timelineEntries={parent}
        footer={<div style={{ height: 300 }}>Waiting on 4 subagents</div>}
        isWorking
      />,
    );
    await vi.waitFor(() => {
      expect(screen.text()).toContain("Parent turn 29:");
      expect(end() - viewport.scrollTop).toBeLessThanOrEqual(1);
    });

    expect(shortfalls.length).toBeGreaterThan(0);
    expect(shortfalls).toEqual(shortfalls.map(() => 0));
  });

  it("renders unsafe user HTML as inert source text", async () => {
    const source =
      '<script>globalThis.__t3Xss = 1</script><img src="x" onerror="globalThis.__t3Xss = 2">';
    await using screen = await renderTimeline([message(source)]);
    expect(screen.text()).toContain(source);
    expect(screen.container.querySelector("script, img")).toBeNull();
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  it("renders sanitized raw HTML in assistant messages", async () => {
    await using screen = await renderTimeline([
      message(
        [
          '<details onclick="globalThis.__t3Xss = 1">',
          "<summary>Safe details</summary>",
          "<script>globalThis.__t3Xss = 2</script>",
          '<img src="x" onerror="globalThis.__t3Xss = 3">',
          '<a href="javascript:globalThis.__t3Xss = 4">Unsafe link</a>',
          "</details>",
        ].join(""),
        { role: "assistant" },
      ),
    ]);
    expect(screen.container.querySelector("[data-markdown-details]")?.textContent).toContain(
      "Safe details",
    );
    expect(screen.text()).not.toContain("<details");
    expect(screen.container.querySelector("script, [onclick], [onerror]")).toBeNull();
    expect(screen.container.innerHTML).not.toContain("javascript:");
    await click(screen.button("Safe details"));
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  const disclosureModes = ["inline", "delayed"];
  it.each(disclosureModes)("keeps the scroll position when toggling %s output", async (mode) => {
    const inline = mode === "inline" || mode === "at-end";
    setup();
    environmentQuery.data =
      mode === "grouped-end"
        ? {
            output: { text: `${"output line\n".repeat(10)}TOOL_INPUT_END`, truncated: false },
            running: false,
          }
        : null;
    environmentQuery.error = null;
    const props = baseProps();
    const composerOverlayHeight = mode === "grouped-end" ? 140 : 200;
    const tallEntries = Array.from({ length: 12 }, (_, index) =>
      message(
        `Message ${index}\n\n${"Long paragraph. ".repeat(80)}`,
        { role: "assistant" },
        `tall-${index}`,
      ),
    );
    const projectedItem = makeStreamingTimelineFixture().visibleTurnItems[1]!;
    const source = {
      detail: () => Atom.make(AsyncResult.initial()),
      commandOutput: () => Atom.make(AsyncResult.initial()),
    };
    let routeThreadKey = props.routeThreadKey;
    const timeline = () => (
      <MessagesTimeline
        {...props}
        routeThreadKey={routeThreadKey}
        liveFollowEnabled={mode === "at-end"}
        isWorking={mode === "at-end"}
        {...(inline
          ? {}
          : {
              turnItemSource: {
                detail: () => source.detail(),
                commandOutput: () => source.commandOutput(),
              },
            })}
        contentInsetEndAdjustment={composerOverlayHeight}
        timelineEntries={[
          ...tallEntries.slice(0, 6),
          {
            id: "tool-near-composer",
            kind: "work",
            createdAt: CREATED_AT,
            entry: {
              id: "tool-near-composer",
              createdAt: CREATED_AT,
              label: "Example tool",
              toolTitle: "Example tool",
              tone: "tool",
              itemType: "dynamic_tool",
              toolLifecycleStatus: "completed",
              toolData: { input: { query: `${"x".repeat(1200)} TOOL_INPUT_END` } },
              ...(inline
                ? {}
                : {
                    itemType: "command_execution",
                    projectedItem,
                    structuredPayload: projectedItem.item,
                  }),
            },
          },
          ...(mode.startsWith("grouped-")
            ? [
                {
                  id: "another-tool",
                  kind: "work" as const,
                  createdAt: CREATED_AT,
                  entry: {
                    id: "another-tool",
                    createdAt: CREATED_AT,
                    label: "Other tool",
                    tone: "tool" as const,
                    itemType: "dynamic_tool" as const,
                    toolLifecycleStatus: "completed" as const,
                    toolData: { input: { query: "other" } },
                  },
                },
              ]
            : []),
          ...(mode === "grouped-end"
            ? [message("Completed.", { role: "assistant" }, "final-message")]
            : mode === "at-end"
              ? [message("Done.", { role: "assistant" }, "final-message")]
              : tallEntries.slice(6)),
        ]}
      />
    );
    await using screen = await renderElement(
      mode === "grouped-delayed" ? (
        <MessagesTimeline {...props} timelineEntries={[message("Previous thread")]} />
      ) : (
        timeline()
      ),
    );
    if (mode === "grouped-end") screen.container.style.height = "648px";
    await vi.waitFor(() => expect(props.listRef.current?.getScrollableNode()).toBeTruthy());
    const viewport = props.listRef.current!.getScrollableNode()!;
    if (mode === "grouped-delayed") {
      routeThreadKey = `${routeThreadKey}-switched`;
      await screen.rerender(timeline());
      await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(3000));
      await act(() => viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 })));
    }
    if (mode.startsWith("grouped-")) {
      const group = () =>
        screen.container.querySelector<HTMLElement>(
          '[data-timeline-row-kind="work-toggle"] button',
        );
      // Rows above the group are measured after the first scroll lands, so the
      // group can settle off screen, where its expanded rows never mount.
      await vi.waitFor(async () => {
        await act(() => {
          void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
        });
        const viewportRect = viewport.getBoundingClientRect();
        const groupRect = group()?.getBoundingClientRect();
        expect(groupRect?.top).toBeGreaterThanOrEqual(viewportRect.top);
        expect(groupRect?.bottom).toBeLessThanOrEqual(viewportRect.bottom - composerOverlayHeight);
      });
      await click(group()!);
      await vi.waitFor(() =>
        expect(
          screen.container.querySelector('[data-work-entry-id="tool-near-composer"]'),
        ).not.toBeNull(),
      );
      if (mode === "grouped-delayed") {
        await click(
          screen.container.querySelector<HTMLElement>('[data-work-entry-id="tool-near-composer"]')!,
        );
        await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
        await click(group()!);
      }
    }
    const header = () => {
      if (mode === "grouped-end")
        return screen.container.querySelector<HTMLElement>(
          '[data-work-entry-id="tool-near-composer"]',
        )!;
      if (mode === "grouped-delayed")
        return screen.container.querySelector<HTMLElement>(
          '[data-timeline-row-kind="work-toggle"] button',
        )!;
      const rows = screen.container.querySelectorAll<HTMLElement>(
        '[data-timeline-row-kind="work"] [role="button"]',
      );
      if (!rows[0]) throw new Error(screen.text());
      return rows[0];
    };
    const visibleBottom = () => viewport.getBoundingClientRect().bottom - composerOverlayHeight;
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
    });
    if (mode === "at-end") {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      await vi.waitFor(() => expect(props.listRef.current!.getState().isFollowingEnd).toBe(true));
    } else {
      await vi.waitFor(async () => {
        await act(() => {
          viewport.scrollTop += header().getBoundingClientRect().bottom - (visibleBottom() - 8);
          viewport.dispatchEvent(new Event("scroll"));
        });
        expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(false);
        expect(header().getBoundingClientRect().bottom).toBeLessThanOrEqual(visibleBottom());
        expect(header().getBoundingClientRect().top).toBeGreaterThan(
          viewport.getBoundingClientRect().top,
        );
      });
    }

    const disclosureHeight = () => {
      const content =
        mode === "grouped-delayed"
          ? viewport.querySelector("[data-tool-group-scroll]")
          : header().closest("[data-timeline-row-id]");
      const rowId = content?.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
      const state = props.listRef.current!.getState();
      const index = rowId === undefined ? undefined : state.indexByKey(rowId);
      return index === undefined ? 0 : state.sizeAtIndex(index);
    };
    const scrollTop = viewport.scrollTop;
    const collapsedHeight = disclosureHeight();
    const headerTop = header().getBoundingClientRect().top;
    await click(header());
    if (!inline && mode !== "grouped-end") {
      await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
      environmentQuery.data = {
        output: { text: `${"output line\n".repeat(20)}TOOL_INPUT_END`, truncated: false },
        running: false,
      };
      await screen.rerender(timeline());
    }
    await vi.waitFor(() => {
      expect(screen.text()).toContain("TOOL_INPUT_END");
      expect(disclosureHeight()).toBeGreaterThan(collapsedHeight);
    });
    expect(Math.abs(viewport.scrollTop - scrollTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(header().getBoundingClientRect().top - headerTop)).toBeLessThanOrEqual(1);

    await click(header());
    await vi.waitFor(() => {
      expect(screen.text()).not.toContain("TOOL_INPUT_END");
      expect(disclosureHeight()).toBeLessThanOrEqual(collapsedHeight + 1);
    });
    expect(Math.abs(viewport.scrollTop - scrollTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(header().getBoundingClientRect().top - headerTop)).toBeLessThanOrEqual(1);
  });
});

const CITATION_REQUEST = {
  key: "activation-1",
  citation: {
    version: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: ThreadId.make("thread-cited"),
    messageId: MessageId.make("cited"),
    text: "the cited answer",
    start: 0,
    end: 16,
    prefix: "",
    suffix: "",
  },
} satisfies NonNullable<TimelineProps["citationRequest"]>;

describe("MessagesTimeline citations", () => {
  it("moves focus to the cited response so screen readers follow it", async () => {
    await using _screen = await renderTimeline(
      [
        message("A question", {}, "question"),
        message("the cited answer", { role: "assistant" }, "cited"),
      ],
      { citationRequest: CITATION_REQUEST, citationHistory: { _tag: "found" } },
    );
    await vi.waitFor(() => {
      const cited = document.querySelector("[data-citation-highlighted]");
      expect(cited?.textContent).toContain("the cited answer");
      expect(cited?.contains(document.activeElement)).toBe(true);
    });
  });

  function CitationFollowTimeline({
    entries,
    routeThreadKey,
    citationRequest,
  }: {
    entries: Entry[];
    routeThreadKey: string;
    citationRequest: NonNullable<TimelineProps["citationRequest"]> | null;
  }) {
    const [staticProps] = useState(baseProps);
    const listRef = useRef<LegendListRef | null>(null);
    const [, setTimelineAnchor] = useState<{
      readonly threadKey: string | null;
      readonly messageId: MessageId | null;
    }>({ threadKey: routeThreadKey, messageId: null });
    const follow = useTimelineFollow({
      legendListRef: listRef,
      composerTimelineInset: 0,
      routeThreadKey,
      activeThreadKey: routeThreadKey,
      isServerThread: false,
      serverProjection: null,
      threadStatus: "live",
      activeActivityRun: null,
      activeRunningTurnId: null,
      timelineEntries: entries,
      timelineAnchorMessageId: null,
      setTimelineAnchor,
    });
    return (
      <div className="relative flex h-80 w-[640px] flex-col">
        <MessagesTimeline
          {...staticProps}
          listRef={listRef}
          routeThreadKey={routeThreadKey}
          displayThreadKey={routeThreadKey}
          timelineEntries={entries}
          citationRequest={citationRequest}
          citationHistory={{ _tag: "found" }}
          liveFollowEnabled={follow.timelineLiveFollowEnabled}
          onIsAtEndChange={follow.onIsAtEndChangeStable}
          onViewportAttach={follow.attachTimelineViewport}
        />
        {follow.showScrollToBottom ? (
          <ScrollToEndButton
            summary={null}
            bottom={4}
            onScrollToEnd={() => follow.scrollToEnd(true)}
          />
        ) : null}
      </div>
    );
  }

  it("shows Scroll to end when opening a remembered scrolled-up thread", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-remount-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `remount-user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `remount-assistant-${index}`),
    ]).flat();
    rememberTimelinePosition(
      routeThreadKey,
      { rowId: "entry-remount-user-4", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-remount-user-4"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();

    viewport.scrollTop = viewport.scrollHeight;
    await expect
      .element(screen.getByRole("button", { name: "Scroll to end" }))
      .not.toBeInTheDocument();
  });
});

describe("MessagesTimeline automation prompts", () => {
  it("folds an automation prompt into a bubble titled by its task", async () => {
    setup({ scheduledTasks: [{ id: TASK_ID, title: "Nightly triage" }] });
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    const row = screen.button(/^Automation/);
    expect(row.textContent).toContain("Nightly triage");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("close duplicates");

    await click(row);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
    const link = [...screen.container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Open automation",
    );
    expect(link?.getAttribute("href")).toContain(`taskId=${TASK_ID}`);
    expect(screen.buttons(/copy/i)).not.toHaveLength(0);
  });
});

const SENDER_THREAD_ID = ThreadId.make("thread-sender");
const AGENT_MESSAGE = "Review finished\n\nThe migration drops the index before backfilling it.";

describe("MessagesTimeline agent messages", () => {
  it("folds a message from another agent into a one-line preview", async () => {
    setup();
    const onOpenThread = vi.fn();
    await using screen = await renderTimeline(
      [
        message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
        // Sent from a linked environment this client does not reach.
        message(
          "Linked review finished",
          {
            createdBy: "agent",
            linkedSender: {
              environmentId: EnvironmentId.make("environment-linked"),
              threadId: SENDER_THREAD_ID,
              title: "Release lead",
            },
          },
          "message-linked",
        ),
      ],
      { onOpenThread },
    );
    const row = screen.button(/^Agent/);
    expect(row.textContent).toContain("Review finished");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("drops the index");
    expect(screen.buttons("Open thread")).toHaveLength(0);

    await click(row);
    expect(screen.text()).toContain("The migration drops the index before backfilling it.");
    await click(screen.button("Open thread"));
    expect(onOpenThread).toHaveBeenCalledWith(SENDER_THREAD_ID, ENVIRONMENT_ID);

    await click(screen.button(/^Agent/));
    expect(screen.text()).not.toContain("drops the index");

    // The linked sender shows the title it sent, and its thread cannot be opened from here.
    await click(screen.button(/^Release lead/));
    expect(screen.buttons("Open thread")).toHaveLength(0);
  });

  it("reveals a find match inside a folded agent message", async () => {
    setup();
    const text = `${"Checked the next file.\n\n".repeat(16)}The migration drops the index.`;
    await using screen = await renderTimeline(
      [message(text, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })],
      {
        findExpanded: true,
        findQuery: "drops the index",
        activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
      },
    );
    await vi.waitFor(() =>
      expect(screen.button(/^Agent/).getAttribute("aria-expanded")).toBe("true"),
    );
    const { range } = collectThreadFindRanges(screen.container, "drops the index")[0]!;
    const body = screen.container.querySelector("[data-user-message-body]")!;
    expect(range.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      body.getBoundingClientRect().bottom,
    );
  });
});

describe("MessagesTimeline attachments", () => {
  const annotation = {
    version: 1 as const,
    kind: "preview-annotation" as const,
    contextId: ComposerContextId.make("preview-annotation_sidebar"),
    label: "Sidebar feedback",
    annotationId: "sidebar",
    pageUrl: "https://example.com/",
    pageTitle: "Example",
    comment: "Leave more space by the sidebar",
    targetSummary: "1 marked region",
    styleChanges: [],
    regionCount: 1,
  };

  const legacyAnnotationText = [
    "Review this sidebar",
    "",
    "<preview_annotation>",
    "Preview annotation:",
    "Id: sidebar",
    "Page: Example",
    "Comment: Leave more space by the sidebar",
    "Targets: 1 marked region",
    "The attached screenshot is the annotated preview crop.",
    "</preview_annotation>",
  ].join("\n");
  it.each([
    {
      label: "shows the screenshot its record names inside the annotation",
      screenshotContextId: "image_shot",
      name: "shot.png",
      legacy: false,
      inAnnotation: true,
    },
  ])("$label", async ({ screenshotContextId, name, legacy, inAnnotation }) => {
    const image = {
      version: 1 as const,
      kind: "image" as const,
      contextId: ComposerContextId.make("image_shot"),
      label: name,
      attachmentId: "shot",
      name,
      mimeType: "image/png",
      sizeBytes: 70,
    };
    const record = screenshotContextId
      ? { ...annotation, screenshotContextId: ComposerContextId.make(screenshotContextId) }
      : annotation;
    await using screen = await renderTimeline([
      message(
        legacy
          ? legacyAnnotationText
          : `Review this sidebar\n\n${formatComposerContextReference(annotation)}`,
        {
          attachments: [
            {
              type: "image",
              id: "shot",
              name,
              mimeType: "image/png",
              sizeBytes: 70,
              previewUrl:
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
            },
          ],
          ...(legacy ? {} : { context: { version: 1, records: [record, image] } }),
        },
      ),
    ]);
    await click(screen.button(/^Preview annotation,/));
    if (inAnnotation) {
      await expect.element(page.getByRole("dialog").getByRole("img")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(0);
    } else {
      await expect.element(page.getByText("Screenshot unavailable")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(1);
    }
  });

  it.each(["loadedmetadata"])(
    "plays audio with unknown duration after %s and updates the total later",
    async (readyEvent) => {
      const onOpen = vi.fn();
      const preview = (failed = false) => (
        <AudioPreview
          compact
          src="data:audio/webm;base64,"
          name="recording.webm"
          failed={failed}
          onOpen={onOpen}
        />
      );
      await using screen = await renderElement(<div dir="rtl">{preview()}</div>);
      const audio = screen.container.querySelector("audio")!;
      const duration = vi.spyOn(audio, "duration", "get").mockReturnValue(Infinity);
      const play = vi.spyOn(audio, "play").mockResolvedValue();
      expect(screen.button("Loading recording.webm")).toHaveProperty("disabled", true);
      await act(() => audio.dispatchEvent(new Event(readyEvent)));
      expect(screen.button("Play recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:00");
      expect(screen.text()).not.toContain("/");
      await click(screen.button("Play recording.webm"));
      expect(play).toHaveBeenCalledOnce();
      await act(() => {
        vi.spyOn(audio, "currentTime", "get").mockReturnValue(3);
        audio.dispatchEvent(new Event("play"));
        audio.dispatchEvent(new Event("timeupdate"));
      });
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      expect(screen.text()).toContain("0:03");
      const progress = screen.container.querySelector<HTMLElement>("span[aria-hidden]")!;
      expect(progress.style.width).toBe("0%");
      await act(() => {
        duration.mockReturnValue(10);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).toContain("0:03 / 0:10");
      expect(
        getComputedStyle(screen.container.querySelector("audio")!.previousElementSibling!)
          .direction,
      ).toBe("ltr");
      expect(progress.style.width).toBe("30%");
      await act(() => {
        duration.mockReturnValue(NaN);
        audio.dispatchEvent(new Event("durationchange"));
      });
      expect(screen.text()).not.toContain("/");
      expect(progress.style.width).toBe("0%");
      expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
      await screen.rerender(preview(true));
      expect(screen.text()).toContain("Unavailable");
      await click(screen.button("Audio unavailable. Open recording.webm"));
      expect(onOpen).toHaveBeenCalledOnce();
    },
  );

  it.each(["pause"])("unpins audio after %s", async (event) => {
    const NativeObserver = IntersectionObserver;
    using _observer = stubGlobal(
      "IntersectionObserver",
      class extends NativeObserver {
        constructor(
          private readonly notify: IntersectionObserverCallback,
          options?: IntersectionObserverInit,
        ) {
          super(notify, options);
        }
        override observe(target: Element) {
          this.notify([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
        }
      },
    );
    const src =
      "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
    stubbedAsset.url = src;
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const props = baseProps();
    await using screen = await renderTimeline(
      [
        // The first message row is always mounted, so the recordings go in the second.
        message("Start of the thread.", { role: "user" }, "opening"),
        message(
          "Two recordings.",
          {
            attachments: ["one", "two"].map((name) => ({
              type: "file",
              id: `attachment-${name}`,
              name: `${name}.wav`,
              mimeType: "audio/wav",
              sizeBytes: 45,
              previewUrl: src,
            })),
          },
          "audio",
        ),
        ...Array.from({ length: 40 }, (_, index) =>
          message("Conversation history. ".repeat(40), { role: "user" }, `history-${index}`),
        ),
      ],
      props,
    );
    screen.container.style.height = "600px";
    screen.container.scrollIntoView({ block: "start" });
    await vi.waitFor(
      async () => {
        await act(() => {
          void props.listRef.current?.scrollToIndex({ index: 1, animated: false });
        });
        expect(screen.container.querySelectorAll("audio")).toHaveLength(2);
      },
      { timeout: 5000 },
    );
    const [one, two] = [...screen.container.querySelectorAll("audio")];
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(false);
      vi.spyOn(two!, "paused", "get").mockReturnValue(false);
      one!.dispatchEvent(new Event("play"));
      two!.dispatchEvent(new Event("play"));
    });
    await vi.waitFor(async () => {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      const scroll = props.listRef.current!.getScrollableNode()!;
      expect(scroll.scrollTop).toBeGreaterThan(5000);
    });
    expect(one!.isConnected).toBe(true);
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(true);
      one!.dispatchEvent(new Event("pause"));
    });
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      if (event === "pause") vi.spyOn(two!, "paused", "get").mockReturnValue(true);
      two!.dispatchEvent(new Event(event));
    });
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 20, animated: false });
    });
    await vi.waitFor(() => expect(one!.isConnected).toBe(false));
  });

  it("opens a viewed image as a gallery of the images beside it", async () => {
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderElement(
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
            workspaceRoot: "/repo",
            onImageExpand,
          } as never
        }
      >
        <ViewedImagesTimelineRow
          row={{
            kind: "viewed-images",
            id: "viewed",
            createdAt: CREATED_AT,
            images: ["/repo/first.png", "/repo/second.png", "/repo/third.png"].map((path) => ({
              path,
              pending: false,
            })),
          }}
        />
      </TimelineRowCtx>,
    );
    await screen.getByRole("button", { name: "Preview second.png" }).click();
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });
});

describe("MessagesTimeline thread find", () => {
  it("reveals find's match, not the remembered row, on a thread it switches to", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-match";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(
        `${index === 5 ? "Needle here" : `Reply ${index}`}\n\n${"line\n\n".repeat(8)}`,
        { role: "assistant" },
        `r-${index}`,
      ),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
        findExpanded
        findQuery="Needle"
        activeFindMatch={{ entryId: "entry-r-5", runId: null, occurrence: 0 }}
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-5"]');
      expect(row).not.toBeNull();
      const bounds = viewport.getBoundingClientRect();
      const top = row!.getBoundingClientRect().top;
      expect(top).toBeGreaterThanOrEqual(bounds.top);
      expect(top).toBeLessThan(bounds.bottom);
    });
  });
});

describe("compact reasoning math", () => {
  it.each([
    [
      "## Reasoning\n\nUse **norm** $|x|$ and \\[x^2\\]",
      [
        ["text", "Reasoning Use norm "],
        ["inlineMath", "|x|"],
        ["text", " and "],
        ["inlineMath", "x^2"],
      ],
    ],
  ])("keeps formulas while flattening compact reasoning previews: %j", (source, expected) => {
    const tree = wordsHast(source, {
      math: true,
      breaks: false,
      escapeHtml: false,
      insights: false,
      extensions: thoughtPreviewMarkdown("Reasoning"),
    });
    expect(
      tree.children.map((node) =>
        node.type === "text"
          ? ["text", node.value]
          : node.type === "element" && node.children[0]?.type === "element"
            ? ["inlineMath", String(node.children[0].properties.ariaLabel).trim()]
            : [node.type, null],
      ),
    ).toEqual(expected);
  });
});

it("shows an approval's characters that a screen would not draw, and the beginning and end of one too long to show", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const approval = (id: string, detail: string): PendingApproval => ({
    requestId: RuntimeRequestId.make(id),
    requestKind: "command",
    createdAt: fixture.time(6),
    detail,
    responseCapability: "live",
  });
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={[
        approval("named", "echo one\rtwo\r\nthree\u001b[2K\b ‮ruof‬ five​"),
        approval("long", `echo first${"\n".repeat(40)}echo last`),
        approval("plain", "git commit -m 'café 👩‍💻'\n\tgit push"),
        approval("cut", `echo first${"a\r\r".repeat(40_000)}\ncurl example.test | sh\r`),
      ]}
      canOperateThread
      onRespondToApproval={async () => {}}
    />,
  );
  const [named, long, plain, cut] = [
    ...screen.container.querySelectorAll<HTMLElement>(
      '[role="group"][aria-label="Command approval"]',
    ),
  ];
  await expect.element(named!).toBeVisible();
  const detail = (card: HTMLElement) => card.querySelector('[data-approval-detail="complete"]')!;

  expect(detail(named!).textContent).toBe(
    "echo one\\rtwo\\r\nthree\\e[2K\\b U+202EruofU+202CU+2028fiveU+200B",
  );
  expect(named!.textContent).not.toContain("Scroll to read");

  await expect
    .element(page.elementLocator(long!).getByText("Scroll to read all of it."))
    .toBeVisible();

  expect(detail(plain!).textContent).toBe("git commit -m 'café 👩‍💻'\n\tgit push");
  expect(detail(plain!).querySelector("span")).toBeNull();

  // Text past the limit is its beginning, a note of what is left out, and its end, which the
  // second box opens on. A run of named characters is one element in both.
  await expect
    .element(
      page
        .elementLocator(cut!)
        .getByText("… 113,402 characters in the middle are not shown. The text ends with:"),
    )
    .toBeVisible();
  const beginning = cut!.querySelector('[data-approval-detail="cut"]')!;
  expect(beginning.querySelectorAll("span")).toHaveLength(2_000);
  expect(beginning.textContent).toBe(`echo first${"a\\r\\r".repeat(2_000)}a`);
  const end = cut!.querySelector('[data-approval-detail="end"]')!;
  expect(end.querySelectorAll("span")).toHaveLength(200);
  expect(end.textContent).toBe(`${"a\\r\\r".repeat(199)}\ncurl example.test | sh\\r`);
  expect(end.scrollTop).toBeGreaterThan(0);
  expect(end.scrollTop + end.clientHeight).toBeGreaterThanOrEqual(end.scrollHeight - 1);
  await expect
    .element(page.elementLocator(cut!).getByText("Scroll each part to read all of it."))
    .toBeVisible();
  expect(cut!.textContent).not.toContain("Scroll to read");
});

it("shows T3 Code's push hooks approval as its own question and another server's as before", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const sentence =
    'Push feature/greeting and run this repository\'s hook file .husky/pre-push and its configured hook checks ("pnpm run checks") (contents 7b6cd23a)?';
  const options = [
    { decision: "cancel" as const, label: "Cancel" },
    { decision: "decline" as const, label: "Decline" },
    { decision: "acceptForSession" as const, label: "Always allow this session" },
    { decision: "accept" as const, label: "Approve" },
  ];
  const ownRequest = RuntimeRequestId.make("own-approval");
  const otherRequest = RuntimeRequestId.make("other-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: ownRequest,
      requestKind: "mcp-elicitation",
      createdAt: fixture.time(6),
      detail: sentence,
      pushHooks: {
        branch: "feature/greeting",
        files: [".husky/pre-push"],
        commands: [{ name: "checks", command: "pnpm run checks" }],
      },
      options,
      responseCapability: "live",
    },
    {
      requestId: otherRequest,
      requestKind: "mcp-elicitation",
      createdAt: fixture.time(6),
      detail: "Deploy web to production?",
      appName: "t3-code",
      options,
      responseCapability: "live",
    },
  ];
  const onRespondToApproval = vi.fn(async () => {});
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
    />,
  );

  const own = screen.getByRole("group", { name: "Push hooks approval" });
  await expect.element(own).toBeVisible();
  await expect
    .element(own.getByText("Run this repository's push hooks?", { exact: true }))
    .toBeVisible();
  // The sentence another client would show, the digest and a server name are not on the card.
  expect(own.element().textContent).not.toMatch(/contents|7b6cd23a|t3-code|Push feature/);
  const details = own.element().querySelector('[data-approval-detail="push-hooks"]')!;
  expect(
    [...details.querySelectorAll("dt")].map((term, index) => [
      term.textContent,
      details.querySelectorAll("dd")[index]!.textContent,
    ]),
  ).toEqual([
    ["Branch", "feature/greeting"],
    ["Hook file", ".husky/pre-push"],
    ["Configured hook", "checkspnpm run checks"],
  ]);
  expect([...details.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
    "feature/greeting",
    ".husky/pre-push",
    "pnpm run checks",
  ]);
  await own.getByRole("button", { name: "Approve", exact: true }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(ownRequest, "accept");

  // Any other server keeps the whole message in code style and its name beneath.
  const other = screen.getByRole("group", { name: "App access approval" });
  await expect
    .element(other.getByLabelText("App access request", { exact: true }))
    .toHaveTextContent("Deploy web to production?");
  await expect.element(other.getByText("t3-code", { exact: true })).toBeVisible();
  expect(other.element().querySelector('[data-approval-detail="push-hooks"]')).toBeNull();
  await other.getByRole("button", { name: "Decline", exact: true }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(otherRequest, "decline");
});

it("keeps concurrent approvals actionable outside collapsed work and restores settled rows", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const source = fixture.visibleTurnItems[4]!;
  if (source.item.type !== "dynamic_tool") throw new Error("Expected fixture tool");
  const sourceItem = source.item;
  const commandRequest = RuntimeRequestId.make("command-approval");
  const appRequest = RuntimeRequestId.make("app-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: commandRequest,
      requestKind: "command",
      createdAt: fixture.time(6),
      detail: "printf '" + "long-command ".repeat(80) + "'",
      reason: "Needs permission to run the command",
      fullAccessOverride: "ask_rule",
      responseCapability: "live",
    },
    {
      requestId: appRequest,
      requestKind: "permission",
      createdAt: fixture.time(6),
      detail: "Open the current tab",
      appName: "Safari",
      options: [
        { decision: "decline", label: "Deny" },
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always allow Safari",
          warning: "Applies to future requests",
        },
      ],
      responseCapability: "live",
    },
  ];
  const entries = (completed = false) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        { ...source, item: { ...sourceItem, status: completed ? "completed" : sourceItem.status } },
        ...approvals.map((approval, index) => ({
          ...source,
          position: source.position + index + 1,
          sourceItemId: TurnItemId.make(`approval-${index}`),
          item: {
            ...sourceItem,
            id: TurnItemId.make(`approval-${index}`),
            type: "approval_request" as const,
            status: completed ? ("completed" as const) : ("waiting" as const),
            requestId: approval.requestId,
            requestKind: approval.requestKind,
            prompt: approval.detail,
          },
        })),
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const onRespondToApproval = vi.fn(async () => {});
  const ui = (overrides: Partial<TimelineProps> = {}) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries()}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
      isWorking
      runningRunId={fixture.runId}
      {...overrides}
    />
  );
  await using screen = await renderElement(ui());
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await expect
    .element(screen.getByRole("group", { name: "App permission approval" }))
    .toBeVisible();
  await expect.element(screen.getByText(approvals[0]!.detail!, { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Needs permission to run the command")).toBeVisible();
  await vi.waitFor(() => {
    expect(
      getComputedStyle(screen.getByLabelText("Command", { exact: true }).element()).userSelect,
    ).toBe("text");
    expect(
      getComputedStyle(screen.getByText("Needs permission to run the command").element())
        .userSelect,
    ).toBe("text");
  });
  await expect.element(screen.getByText("Safari", { exact: true })).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await expect.element(page.getByText(/an ask rule in the agent's own settings/)).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await click(screen.buttons("More approval options")[1]!);
  await expect.element(page.getByRole("menuitem", { name: "Always allow Safari" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow Safari" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "acceptAlways");
  await click(screen.buttons("More approval options")[0]!);
  await expect.element(page.getByRole("menuitem", { name: "Cancel", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow this session" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "acceptForSession");
  await click(screen.button("Decline"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "decline");
  await click(screen.button("Allow once"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "accept");
  for (const timelineEntries of [entries(), []]) {
    await screen.rerender(
      ui({ timelineEntries, heldApprovalRequestIds: new Set([commandRequest]) }),
    );
    await expect
      .element(screen.getByRole("group", { name: "Command approval" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
    await expect
      .element(screen.getByRole("button", { name: "Allow once", exact: true }))
      .toBeVisible();
    await screen.rerender(ui({ timelineEntries }));
    await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(1));
    await screen.rerender(
      ui({
        timelineEntries,
        composerApprovalRequestId: commandRequest,
        pendingApprovals: [{ ...approvals[0]!, summary: "Print a long line" }, approvals[1]!],
      }),
    );
    await expect.element(screen.getByText("Print a long line", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Waiting for your approval below")).toBeVisible();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
    await expect
      .element(screen.getByText("Needs permission to run the command"))
      .not.toBeInTheDocument();
    await screen.rerender(ui({ timelineEntries }));
  }
  await screen.rerender(ui({ timelineEntries: [], isWorking: false }));
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await click(screen.button("Approve"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "accept");
  await click(screen.button("Deny"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "decline");
  await screen.rerender(
    ui({
      timelineEntries: [],
      isWorking: false,
      pendingApprovals: [{ ...approvals[0]!, detail: "" }],
    }),
  );
  await expect
    .element(screen.getByLabelText("Command", { exact: true }))
    .toHaveTextContent("Command approval");
  await screen.rerender(ui({ canOperateThread: false }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      screen.buttons("More approval options").every((button) => button.hasAttribute("disabled")),
    ).toBe(true),
  );
  await screen.rerender(ui({ respondingRequestIds: [commandRequest] }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeEnabled();
  await screen.rerender(
    ui({ pendingApprovals: [{ ...approvals[0]!, responseCapability: "not_resumable" }] }),
  );
  await expect
    .element(screen.getByText("Provider process is gone. Interrupt or restart the run to respond."))
    .toBeVisible();
  await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
  await screen.rerender(
    ui({ pendingApprovals: [], timelineEntries: entries(true), isWorking: false }),
  );
  await expect
    .element(screen.getByRole("group", { name: "Command approval" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.text()).not.toContain("Waiting for approval"));
  await screen.getByRole("button", { expanded: false }).click();
  await expect
    .element(screen.getByRole("button", { name: approvals[0]!.detail!, exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("Open the current tab", { exact: true })).toBeVisible();
});

describe("MessagesTimeline fork behavior", () => {
  const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
  const CREATED_AT = "2026-03-17T19:12:28.000Z";

  type TimelineProps = ComponentProps<typeof MessagesTimeline>;
  type Entry = TimelineProps["timelineEntries"][number];

  // The timeline remembers scroll position and open disclosures per thread key,
  // so every render gets a fresh thread.
  let threadCount = 0;

  function baseProps(): Omit<TimelineProps, "timelineEntries"> {
    threadCount += 1;
    return {
      isWorking: false,
      activeTurnInProgress: false,
      listRef: createRef<LegendListRef | null>(),
      latestRun: null,
      turnDiffSummaries: [],
      runs: [],
      routeThreadKey: `environment-local:thread-${threadCount}`,
      onOpenTurnDiff: () => {},
      onOpenThread: () => {},
      onForkFromRun: async () => {},
      onRollbackCheckpoint: () => {},
      supportsConversationRollback: false,
      onRevertToTurnCount: () => {},
      isRevertingCheckpoint: false,
      onImageExpand: () => {},
      activeThreadEnvironmentId: ENVIRONMENT_ID,
      markdownCwd: undefined,
      resolvedTheme: "light",
      timestampFormat: "locale",
      workspaceRoot: undefined,
      anchorMessageId: null,
      onAnchorReady: () => {},
      onAnchorSizeChanged: () => {},
      contentInsetEndAdjustment: 0,
      liveFollowEnabled: true,
      onIsAtEndChange: () => {},
      onManualNavigation: () => {},
    };
  }

  function message(
    text: string,
    overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
    id = "message-1",
  ): Entry {
    return {
      id: `entry-${id}`,
      kind: "message",
      createdAt: CREATED_AT,
      message: {
        id: MessageId.make(id),
        role: "user",
        text,
        runId: null,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        streaming: false,
        ...overrides,
      },
    };
  }

  function work(id: string, entry: Record<string, unknown>): Entry {
    return {
      id,
      kind: "work",
      createdAt: CREATED_AT,
      entry: { id, createdAt: CREATED_AT, ...entry },
    } as Entry;
  }

  function v2Item(type: string, fields: Record<string, unknown>) {
    const id = (fields.id as string | undefined) ?? type;
    return {
      position: 0,
      visibility: "local",
      sourceThreadId: "thread-1",
      sourceItemId: id,
      item: {
        id,
        threadId: "thread-1",
        runId: "run-1",
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: {},
        type,
        ...fields,
      },
    } as never;
  }

  function longText(tail = "deep hidden detail only after expand") {
    return Array.from({ length: 9 }, (_, index) =>
      index === 8 ? tail : `Line ${index + 1}: ${"verbose prompt content ".repeat(8).trim()}`,
    ).join("\n");
  }

  const roots: Screen[] = [];
  let resources: AsyncDisposableStack;
  let container: HTMLDivElement;

  function setupFixture() {
    resources = new AsyncDisposableStack();
    resources.defer(() => {
      roots.length = 0;
    });
    return resources;
  }

  async function renderElement(element: ReactElement) {
    container = document.body.appendChild(document.createElement("div"));
    container.style.cssText =
      "height: 1200px; width: 900px; display: flex; flex-direction: column;";
    const screen = resources.use(await render(element, { container, router: false }));
    roots.push(screen);
    return container;
  }

  function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
    return renderElement(
      <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
    );
  }

  function text() {
    return container.textContent ?? "";
  }

  function buttons(name: string | RegExp) {
    return [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter(
      (button) => {
        const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
        return typeof name === "string" ? label === name : name.test(label);
      },
    );
  }

  function button(name: string | RegExp) {
    const [match] = buttons(name);
    if (!match) throw new Error(`Missing button: ${String(name)}`);
    return match;
  }

  async function click(element: HTMLElement) {
    await act(async () => element.click());
  }

  describe("MessagesTimeline work rows", () => {
    it("shows dynamic tool input without cached output when the row is expanded", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        work("tool-with-cached-output", {
          label: "Example tool",
          toolTitle: "Example tool",
          tone: "tool",
          itemType: "dynamic_tool",
          toolLifecycleStatus: "completed",
          toolData: {
            input: { query: "KEEP_TOOL_INPUT" },
            output: { text: "RAW_CACHED_TOOL_OUTPUT" },
          },
        }),
      ]);
      await click(button("Example tool"));
      expect(text()).toContain("KEEP_TOOL_INPUT");
      expect(text()).not.toContain("RAW_CACHED_TOOL_OUTPUT");
      await click(button("Example tool"));
      await vi.waitFor(() => expect(text()).not.toContain("KEEP_TOOL_INPUT"));
    });

    it("expands and collapses a tool call through its header", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        work("work-standalone", {
          toolCallId: "call-standalone",
          label: "Run lint",
          tone: "tool",
          itemType: "command_execution",
          command: "pnpm lint",
          toolLifecycleStatus: "completed",
        }),
      ]);
      const header = () => container.querySelector<HTMLElement>("[aria-expanded]")!;
      expect(header().getAttribute("aria-expanded")).toBe("false");
      await click(header());
      expect(header().getAttribute("aria-expanded")).toBe("true");
      await click(header());
      expect(header().getAttribute("aria-expanded")).toBe("false");
    });

    it("leads an unanswered question row with the question text", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        work("question-work", {
          label: "User input requested",
          tone: "tool",
          questionAnswer: {
            requestId: ApprovalRequestId.make("question-request"),
            answers: {},
            questionTextById: { scope: "Which repository?" },
            attachmentsByQuestionId: {},
          },
        }),
      ]);
      const toggle = button("Which repository?");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      const before = text().match(/Which repository\?/g)?.length ?? 0;
      expect(before).toBeGreaterThan(0);
      await click(toggle);
      expect(text().match(/Which repository\?/g)?.length).toBe(before + 1);
    });

    it("collapses settled tool runs behind a generated summary and names a failure", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        work("work-1", {
          label: "Ran command",
          command: "vp lint",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
        work("work-2", {
          label: "Run lint",
          command: "vp test run",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "failed",
        }),
      ]);
      const summary = button(/^Ran 2 commands/);
      expect(summary.getAttribute("aria-label")).toContain("tool call failed");
      expect(text()).not.toContain("vp lint");
      await click(summary);
      await vi.waitFor(() => expect(text()).toContain("vp lint"));
    });

    it("keeps mixed work logs neutral after a later tool call succeeds", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        work("work-failed", {
          label: "Run search",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "failed",
        }),
        work("work-info", { label: "Status updated", tone: "info" }),
        work("work-completed", {
          label: "Run tests",
          tone: "tool",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        }),
      ]);
      expect(button("Ran 2 commands and received 1 update")).toBeDefined();
    });

    it("marks a failed tool inside an expanded work log", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        work("work-info", { label: "Status updated", tone: "info" }),
        work("work-1", {
          label: "Glob",
          tone: "tool",
          toolLifecycleStatus: "failed",
          detail: "No files found",
        }),
      ]);
      await click(button(/^Received 1 update/));
      await vi.waitFor(() =>
        expect(container.querySelector('[aria-label="Tool call failed"]')).not.toBeNull(),
      );
    });

    it("renders context compaction entries in the normal work log", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([work("work-1", { label: "Context compacted", tone: "info" })]);
      expect(text()).toContain("Context compacted");
    });

    it("formats changed file paths from the workspace root", async () => {
      await using _fixture = setupFixture();
      await renderTimeline(
        [
          work("context-info", { label: "Session started", tone: "info" }),
          work("work-1", {
            label: "Updated files",
            tone: "tool",
            itemType: "file_change",
            toolLifecycleStatus: "completed",
            changedFiles: ["C:/Users/mike/dev-stuff/t3code/apps/web/src/session-logic.ts"],
          }),
        ],
        { workspaceRoot: "C:/Users/mike/dev-stuff/t3code" },
      );
      await click(button(/^Received 1 update/));
      await vi.waitFor(() => expect(text()).toContain("t3code/apps/web/src/session-logic.ts"));
      expect(text()).not.toContain("C:/Users/mike/dev-stuff/t3code/apps/web/src/session-logic.ts");
    });

    it("renders T3 MCP dynamic tools with their pretty name", async () => {
      await using _fixture = setupFixture();
      const item = {
        id: "tool-t3-thread-read",
        type: "dynamic_tool",
        toolName: "mcp__t3-code__t3_thread_read",
        input: { threadId: "thread-child" },
        output: { messages: [] },
      };
      await renderTimeline([
        work("context-info", { label: "Session started", tone: "info" }),
        work(item.id, {
          runId: null,
          label: item.toolName,
          tone: "tool",
          itemType: item.type,
          toolTitle: item.toolName,
          toolLifecycleStatus: "completed",
          toolData: { input: item.input, output: item.output },
          structuredPayload: v2Item("dynamic_tool", item),
          projectedItem: v2Item("dynamic_tool", item),
        }),
      ]);
      await click(button(/^Received 1 update/));
      await vi.waitFor(() => expect(text()).toContain("Read a T3 thread"));
      expect(text()).not.toContain("mcp__t3-code__t3_thread_read");
    });

    it("keeps a provider retry collapsed in the work log", async () => {
      await using _fixture = setupFixture();
      const retryItem = {
        id: "provider-error",
        status: "running",
        title: "Provider retry",
        failure: {
          class: "transport_error",
          message: "The response stream disconnected.",
          code: "responseStreamDisconnected",
          retryable: true,
        },
        retry: { attempt: 2, maxAttempts: 5, retryDelayMs: null },
      };
      await renderTimeline(
        [
          work("provider-error", {
            runId: "run-1",
            label: "Retrying provider (2/5)",
            detail: retryItem.failure.message,
            tone: "info",
            itemType: "error",
            toolLifecycleStatus: "inProgress",
            projectedItem: v2Item("error", retryItem),
          }),
        ],
        {
          isWorking: true,
          activeTurnInProgress: true,
          latestRun: {
            runId: RunId.make("run-1"),
            status: "running",
            startedAt: CREATED_AT,
            completedAt: null,
          },
        },
      );
      expect(text()).toContain("Retrying provider (2/5)");
      expect(text()).not.toContain("Structured details");
    });

    it.each([
      [
        "**Viewing image first** with *care*, ~~old~~ `code` and [context](https://example.com)",
        "Viewing image first with care, old code and context",
        1,
      ],
      ["first paragraph\n\nsecond paragraph", "first paragraph second paragraph", 0],
      ["- first\n- second", "first second", 0],
      ["first  \nsecond", "first second", 0],
      ["![image description](image.png)", "image description", 0],
      ["![](image.png)", "Thought", 0],
      ["---", "Thought", 0],
    ] as const)(
      "shows plain text for a V2 reasoning preview: %s",
      async (markdown, expected, strongCount) => {
        await using _fixture = setupFixture();
        await renderTimeline([
          work("reasoning-preview", {
            label: markdown,
            detail: markdown,
            tone: "thinking",
            itemType: "reasoning",
            toolLifecycleStatus: "completed",
          }),
        ]);
        const row = () => container.querySelector<HTMLElement>("[role=button][aria-expanded]")!;
        const preview = () => row().textContent!.replace(/\s+/g, " ");
        expect(preview()).toContain(expected);
        expect(container.querySelectorAll("strong")).toHaveLength(0);
        await click(row());
        expect(container.querySelectorAll("strong")).toHaveLength(strongCount);
        await click(row());
        expect(preview()).toContain(expected);
        await vi.waitFor(() => expect(container.querySelectorAll("strong")).toHaveLength(0));
      },
    );
  });

  describe("MessagesTimeline messages", () => {
    it("preserves XML-like tags and comparisons in user messages as text", async () => {
      await using _fixture = setupFixture();
      const source = [
        'Without reading a file, do you have <global-agent-instructions scope="workspace">',
        'Before <nested data-value="a&b">inside</nested> after',
        "</global-agent-instructions> in your context?",
        "Comparison: 2 < 3 and 5 > 4.",
      ];
      await renderTimeline([message(source.join("\n"))]);
      for (const line of source) expect(text()).toContain(line);
      expect(container.querySelector("global-agent-instructions, nested")).toBeNull();
    });

    it("preserves XML-like source inside user code spans and fences", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message(
          [
            'Inline `<tag attr="x">`',
            "",
            "```xml",
            '<root><child enabled="true" /></root>',
            "```",
          ].join("\n"),
        ),
      ]);
      expect(container.querySelector("code[data-inline-code]")?.textContent).toBe('<tag attr="x">');
      expect(text()).toContain('<root><child enabled="true" /></root>');
    });

    it("does not show markdown titles in user messages", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message(
          '[link](https://example.com "link tip") ![image](https://example.com/image.png "image tip")',
        ),
      ]);
      expect(container.querySelector('a[href="https://example.com"]')).not.toBeNull();
      expect(container.querySelector('img[src="https://example.com/image.png"]')).not.toBeNull();
      expect(container.querySelector('[title="link tip"], [title="image tip"]')).toBeNull();
    });

    it("renders unsafe user HTML as inert source text", async () => {
      await using _fixture = setupFixture();
      const source =
        '<script>globalThis.__t3Xss = 1</script><img src="x" onerror="globalThis.__t3Xss = 2">';
      await renderTimeline([message(source)]);
      expect(text()).toContain(source);
      expect(container.querySelector("script, img")).toBeNull();
      expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
    });

    it("renders sanitized raw HTML in assistant messages", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message(
          [
            '<details onclick="globalThis.__t3Xss = 1">',
            "<summary>Safe details</summary>",
            "<script>globalThis.__t3Xss = 2</script>",
            '<img src="x" onerror="globalThis.__t3Xss = 3">',
            '<a href="javascript:globalThis.__t3Xss = 4">Unsafe link</a>',
            "</details>",
          ].join(""),
          { role: "assistant" },
        ),
      ]);
      expect(container.querySelector("[data-markdown-details]")?.textContent).toContain(
        "Safe details",
      );
      expect(text()).not.toContain("<details");
      expect(container.querySelector("script, [onclick], [onerror]")).toBeNull();
      expect(container.innerHTML).not.toContain("javascript:");
      await click(button("Safe details"));
      expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
    });

    it("collapses long user messages behind a toggle and keeps their copy button", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([message(longText())]);
      // The fold is measured by a ResizeObserver, which reports after the first layout.
      const toggle = await vi.waitFor(() => button("Show full message"));
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(buttons("Copy message")).toHaveLength(1);
      await click(toggle);
      expect(button("Show less").getAttribute("aria-expanded")).toBe("true");
    });

    it("does not offer a collapse toggle for short user messages", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([message("Short prompt.")]);
      expect(buttons(/Show full message|Show less/)).toHaveLength(0);
    });

    it("identifies user-role messages sent by another agent", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message("Review this area", { createdBy: "agent", creationSource: "provider" }),
      ]);
      expect(text()).toContain("Sent by another agent");
      await act(async () => roots.pop()!.unmount());
      await renderTimeline([message("Review this area")]);
      expect(text()).not.toContain("Sent by another agent");
    });

    it("shows steer intent ahead of committed user messages", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([message("Adjust the current turn", { inputIntent: "steer" })]);
      expect(text().indexOf("Steer")).toBeGreaterThanOrEqual(0);
      expect(text().indexOf("Steer")).toBeLessThan(text().indexOf("Adjust the current turn"));
    });

    it("renders inline terminal labels as chips", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message(
          [
            longText("yoo what's @terminal-1:1-5 mean"),
            "",
            "<terminal_context>",
            "- Terminal 1 lines 1-5:",
            "  1 | julius@mac effect-http-ws-cli % bun i",
            "  2 | bun install v1.3.9 (cf6cdbbb)",
            "</terminal_context>",
          ].join("\n"),
        ),
      ]);
      expect(text()).toContain("Terminal 1 lines 1-5");
      expect(text()).toContain("yoo what's");
      expect(text()).not.toContain("terminal_context");
      // The expander appears once the message measures as overflowing.
      await vi.waitFor(() => expect(buttons("Show full message")).toHaveLength(1));
    });

    it("renders chips for standalone element-pick context messages", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message(
          [
            "<element_context>",
            "- <SubmitButton> (Button.tsx:12):",
            "  url: https://example.com/dashboard",
            "  selector: button.submit",
            "  source: /repo/src/Button.tsx:12:5",
            "  html:",
            '  <button class="submit">Save</button>',
            "</element_context>",
          ].join("\n"),
        ),
      ]);
      expect(text()).toContain("SubmitButton");
      expect(text()).not.toContain("element_context");
    });

    it("renders review comment contexts as structured cards instead of raw tags", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message(
          [
            '<review_comment sectionId="turn:2" sectionTitle="Turn 2" filePath="apps/web/src/lib/contextWindow.test.ts" startIndex="3" endIndex="14" rangeLabel="+47 to +58">',
            "Wadduo",
            "```diff",
            "@@ -0,0 +47,2 @@",
            '+  it("keeps valid zero-usage snapshots", () => {',
            "+    expect(snapshot).not.toBeNull();",
            "```",
            "</review_comment>",
          ].join("\n"),
        ),
      ]);
      expect(text()).toContain("contextWindow.test.ts L47 to L58");
      expect(text()).not.toContain("review_comment");
    });

    it("renders file review comments as source code", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        message(
          [
            '<review_comment sectionId="file:docs/plan.md" sectionTitle="File comment" filePath="docs/plan.md" startIndex="0" endIndex="1" rangeLabel="L1 to L2">',
            "Clarify this.",
            "```md",
            "# Plan",
            "- Step one",
            "```",
            "</review_comment>",
          ].join("\n"),
        ),
      ]);
      expect(text()).toContain("plan.md L1 to L2");
      expect(text()).not.toContain("review_comment");
    });

    it("collapses superseded attempt output behind a disclosure", async () => {
      await using _fixture = setupFixture();
      const runId = RunId.make("run-steered");
      const attempt = (id: string, ordinal: number, status: string) =>
        ({
          id,
          runId,
          attemptOrdinal: ordinal,
          rootNodeId: `node-${id}`,
          status,
          completedAt: null,
        }) as never;
      await renderTimeline(
        [
          {
            ...message(
              "Partial response from the old attempt",
              { role: "assistant", runId },
              "superseded-response",
            ),
            attempt: attempt("attempt-1", 1, "superseded"),
          } as Entry,
          {
            ...message(
              "Current response remains visible",
              { role: "assistant", runId, streaming: true },
              "active-response",
            ),
            attempt: attempt("attempt-2", 2, "running"),
          } as Entry,
        ],
        {
          latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
        },
      );
      expect(text()).toContain("Current response remains visible");
      expect(text()).not.toContain("Partial response from the old attempt");
      const disclosure = button(/Superseded attempt/);
      expect(disclosure.textContent).toContain("Cut off by a steer");
      await click(disclosure);
      expect(text()).toContain("Partial response from the old attempt");
    });

    it("forks from a completed assistant response", async () => {
      await using _fixture = setupFixture();
      const onForkFromRun = vi.fn(async () => {});
      await renderTimeline(
        [
          {
            ...message("Done", { role: "assistant", runId: RunId.make("run-1") }, "assistant-1"),
            projectedItem: v2Item("assistant_message", {
              id: "assistant-item-1",
              messageId: "assistant-1",
              text: "Done",
              streaming: false,
            }),
          } as Entry,
        ],
        { onForkFromRun },
      );
      await click(button("Fork from this response"));
      expect(onForkFromRun).toHaveBeenCalledWith({ sourceThreadId: "thread-1", runId: "run-1" });
    });

    it("opens the changed files of an assistant response", async () => {
      await using _fixture = setupFixture();
      const assistantMessageId = MessageId.make("assistant-with-files");
      const runId = RunId.make("run-with-files");
      const onOpenTurnDiff = vi.fn();
      await renderTimeline(
        [message("Updated the fixture.", { role: "assistant", runId }, assistantMessageId)],
        {
          onOpenTurnDiff,
          latestRun: { runId, status: "completed", startedAt: CREATED_AT, completedAt: CREATED_AT },
          turnDiffSummaries: [
            {
              runId,
              checkpointTurnCount: 1,
              checkpointRef: CheckpointRef.make("checkpoint-with-files"),
              status: "ready",
              files: [{ path: "README.md", kind: "modified", additions: 2, deletions: 1 }],
              assistantMessageId,
              completedAt: CREATED_AT,
            },
          ],
        },
      );
      expect(text()).toContain("1 changed file");
      await click(button("Open diff"));
      expect(onOpenTurnDiff).toHaveBeenCalledWith(runId, "README.md");
    });
  });

  describe("MessagesTimeline attachments", () => {
    const withAttachment = (attachment: Record<string, unknown>) =>
      message("Read the report.", {
        attachments: [
          {
            type: "file",
            name: "report.pdf",
            mimeType: "application/pdf",
            sizeBytes: 42,
            ...attachment,
          },
        ] as never,
      });

    it("offers preview and download actions for PDF attachments", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        withAttachment({
          id: "attachment-report-pdf",
          previewUrl: "https://environment.test/api/assets/report.pdf",
        }),
      ]);
      expect(buttons("Preview report.pdf")).toHaveLength(1);
      expect(buttons("Download report.pdf")).toHaveLength(1);
      expect(container.querySelector('img[alt="report.pdf"]')).toBeNull();
    });

    it("does not create a download URL before the download is requested", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([withAttachment({ id: "attachment-report-pdf" })]);
      expect(buttons("Download report.pdf")).toHaveLength(1);
      expect(container.querySelector("a[href]")).toBeNull();
    });

    it("does not download an optimistic file before the server supplies its attachment ID", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([withAttachment({ id: "composer-local-report", downloadable: false })]);
      expect(text()).toContain("report.pdf");
      expect(buttons("Download report.pdf")).toHaveLength(0);
    });

    it("renders unknown attachment types as inert rows instead of crashing", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        withAttachment({
          type: "recording",
          id: "attachment-voice-memo",
          name: "voice-memo.ogg",
          mimeType: "audio/ogg",
        }),
      ]);
      expect(text()).toContain("voice-memo.ogg");
      expect(buttons("Download voice-memo.ogg")).toHaveLength(0);
      expect(container.querySelector("a[href], img")).toBeNull();
    });

    it("shows SnapShot window details only after the preview resolves", async () => {
      await using _fixture = setupFixture();
      const snapShot = (previewUrl?: string) =>
        message("First prompt.", {
          attachments: [
            {
              type: "image",
              id: "attachment-1",
              name: "screenshot.png",
              mimeType: "image/png",
              sizeBytes: 1,
              ...(previewUrl ? { previewUrl } : {}),
              source: {
                kind: "snap-shot",
                capturedAt: CREATED_AT,
                appName: "Terminal",
                windowTitle: "t3code — Tests",
                appIconDataUrl: "data:image/png;base64,aWNvbg==",
              },
            },
          ] as never,
        });
      await renderTimeline([snapShot()]);
      expect(text()).toContain("screenshot.png");
      expect(text()).not.toContain("t3code — Tests");
      await act(async () => roots.pop()!.unmount());
      await renderTimeline([snapShot("data:image/png;base64,iVBORw0KGgo=")]);
      expect(text()).toContain("Terminal");
      expect(text()).toContain("t3code — Tests");
    });
  });

  describe("MessagesTimeline history and thread links", () => {
    it("loads earlier turns from a control ahead of the bounded timeline", async () => {
      await using _fixture = setupFixture();
      const onLoadEarlier = vi.fn();
      await renderTimeline([message("Recent activity")], {
        historyControls: {
          hasMoreHistory: true,
          loading: false,
          error: "Earlier activity could not be loaded.",
          onLoadEarlier,
        },
      });
      expect(text()).toContain("Earlier activity could not be loaded.");
      expect(text().indexOf("Load earlier turns")).toBeLessThan(text().indexOf("Recent activity"));
      await click(button("Load earlier turns"));
      expect(onLoadEarlier).toHaveBeenCalledOnce();
    });

    it("keeps an empty bounded timeline busy while earlier history loads", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([], {
        historyControls: {
          hasMoreHistory: true,
          loading: true,
          error: null,
          onLoadEarlier: () => {},
        },
      });
      expect(text()).toContain("Loading earlier turns…");
      expect(button("Load earlier turns")).toHaveProperty("disabled", true);
      expect(text()).not.toContain("Send a message to start the conversation.");
    });

    it("opens the parent thread from the top of an empty subagent timeline", async () => {
      await using _fixture = setupFixture();
      const onOpenThread = vi.fn();
      await renderTimeline([], {
        onOpenThread,
        parentThreadLink: { threadId: ThreadId.make("thread-parent"), title: "Architecture audit" },
      });
      expect(text()).toContain("Subagent of");
      expect(text()).toContain("Architecture audit");
      expect(text()).not.toContain("Send a message to start the conversation");
      await click(button("Open parent thread"));
      expect(onOpenThread).toHaveBeenCalledWith("thread-parent");
    });

    it("does not render the transient V2 interruption request", async () => {
      await using _fixture = setupFixture();
      await renderTimeline([
        {
          id: "interrupt-request",
          kind: "event",
          createdAt: CREATED_AT,
          projectedItem: v2Item("run_interrupt_request", {
            id: "interrupt-request",
            message: "Waiting for the provider to stop.",
          }),
        } as Entry,
      ]);
      expect(text()).not.toContain("Interrupt requested");
      expect(text()).not.toContain("Waiting for the provider to stop.");
    });

    it("opens created threads from a lean row", async () => {
      await using _fixture = setupFixture();
      const onOpenThread = vi.fn();
      await renderTimeline(
        [
          {
            id: "thread-created",
            kind: "event",
            createdAt: CREATED_AT,
            projectedItem: v2Item("thread_created", {
              id: "thread-created",
              nodeId: "node-1",
              ordinal: 1,
              title: "Claude research thread",
              targetThreadId: "thread-2",
              targetRunId: "run-2",
              targetProviderInstanceId: "claude-default",
              targetModel: "claude-sonnet-4-6",
            }),
          } as Entry,
        ],
        { onOpenThread },
      );
      expect(text()).toContain("Claude research thread");
      expect(text()).not.toContain("Work Log");
      await click(button("Open Claude research thread"));
      expect(onOpenThread).toHaveBeenCalledWith("thread-2");
    });

    it("renders context handoffs as from → to model endpoints instead of the summary", async () => {
      await using _fixture = setupFixture();
      const provider = (instanceId: string, driver: string, slug: string, name: string) => ({
        instanceId,
        driver,
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: {},
        checkedAt: CREATED_AT,
        models: [{ slug, name, isCustom: false, capabilities: null }],
        slashCommands: [],
        skills: [],
      });
      const providers = [
        provider("codex_personal", "codex", "gpt-5.6-sol", "GPT 5.6 Sol"),
        provider("claudeAgent", "claudeAgent", "claude-fable-5", "Claude Fable 5"),
      ] as never;
      const handoff = (fields: Record<string, unknown>) =>
        ({
          id: "handoff-1",
          kind: "event",
          createdAt: CREATED_AT,
          projectedItem: v2Item("handoff", {
            id: "handoff-1",
            runId: "run-2",
            title: "Provider handoff",
            contextHandoffId: "handoff-1",
            fromProviderThreadIds: ["provider-thread-1"],
            toProviderThreadId: "provider-thread-2",
            strategy: "full_thread_summary",
            summary: "Full conversation context for provider handoff.",
            fromProviderInstanceIds: ["codex_personal"],
            toProviderInstanceId: "claudeAgent",
            ...fields,
          }),
        }) as Entry;
      const show = async (entry: Entry, props: Partial<TimelineProps> = {}) => {
        for (const root of roots.splice(0)) await act(async () => root.unmount());
        await renderElement(
          <RegistryProvider
            initialValues={[[serverEnvironment.providersValueAtom(ENVIRONMENT_ID), providers]]}
          >
            <MessagesTimeline {...baseProps()} timelineEntries={[entry]} {...props} />
          </RegistryProvider>,
        );
      };

      await show(
        handoff({
          fromModelSelections: [{ instanceId: "codex_personal", model: "gpt-5.6-sol" }],
          toModel: "claude-fable-5",
        }),
      );
      expect(text()).toContain("Context handoff");
      expect(text()).toContain("GPT 5.6 Sol");
      expect(text()).toContain("Claude Fable 5");
      expect(text()).not.toContain("Full conversation context");

      await show(handoff({}), {
        runs: [
          {
            id: "run-1",
            ordinal: 1,
            providerInstanceId: "codex_personal",
            modelSelection: { instanceId: "codex_personal", model: "gpt-5.6-sol" },
          },
          {
            id: "run-2",
            ordinal: 2,
            providerInstanceId: "claudeAgent",
            modelSelection: { instanceId: "claudeAgent", model: "claude-fable-5" },
          },
        ] as never,
      });
      expect(text()).toContain("GPT 5.6 Sol");
      expect(text()).toContain("Claude Fable 5");

      await show(handoff({}));
      expect(text()).toContain("Codex Personal");
      expect(text()).not.toContain("Full conversation context");
    });
  });

  describe("MessagesTimeline subagents", () => {
    it.each(
      (
        [
          {
            status: "running",
            progress: "Reading src/index.ts",
            result: null,
            preview: "Reading src/index.ts",
          },
          {
            status: "completed",
            progress: "Reading src/index.ts",
            result: "Tests should be isolated.",
            preview: "Tests should be isolated.",
          },
          {
            status: "running",
            progress: "Reading src/index.ts",
            result: "Partial streamed answer",
            preview: "Reading src/index.ts",
          },
          {
            status: "running",
            progress: undefined,
            result: "Streaming answer so far",
            preview: "Streaming answer so far",
          },
          {
            status: "cancelled",
            progress: "Reading src/index.ts",
            result: "Partial output before cancel",
            preview: "Partial output before cancel",
          },
          {
            status: "completed",
            progress: "Audited 12 packages",
            result: "  \n\t  ",
            preview: "Audited 12 packages",
          },
        ] as const
      ).flatMap((scenario) => [1, 2].map((count) => ({ ...scenario, count }))),
    )(
      "shows $count $status subagents with '$preview', grouping only multiple agents",
      async ({ status, progress, result, preview, count }) => {
        await using _fixture = setupFixture();
        const onOpenThread = vi.fn();
        await renderTimeline(
          Array.from(
            { length: count },
            (_, index) =>
              ({
                id: `subagent-progress-${index}`,
                kind: "event",
                createdAt: CREATED_AT,
                projectedItem: v2Item("subagent", {
                  id: `subagent-progress-${index}`,
                  nodeId: `node-subagent-${index}`,
                  providerThreadId: "provider-thread-1",
                  providerTurnId: "provider-turn-1",
                  ordinal: 1,
                  status,
                  title: "Package audit",
                  subagentId: `node-subagent-${index}`,
                  origin: "provider_native",
                  driver: "claudeAgent",
                  providerInstanceId: "claudeAgent",
                  childThreadId: "thread-subagent-1",
                  prompt: "Inspect the package",
                  progress,
                  result,
                }),
              }) as Entry,
          ),
          { onOpenThread },
        );
        const children = () => buttons("Open Package audit");
        // A settled run folds its work behind a "Worked for" summary.
        const fold = buttons(/^Worked for/)[0];
        if (fold) await click(fold);
        if (count > 1) {
          expect(children()).toHaveLength(0);
          await click(button(`${count} subagents`));
        } else {
          expect(buttons(`${count} subagents`)).toHaveLength(0);
        }
        expect(children()).toHaveLength(count);
        expect(text()).toContain(preview);
        expect(text()).not.toContain("Inspect the package");
        if (result?.trim() && result !== preview) expect(text()).not.toContain(result);
        if (progress && progress !== preview) expect(text()).not.toContain(progress);
        await click(children()[0]!);
        expect(onOpenThread).toHaveBeenCalledWith("thread-subagent-1", undefined, "primary");
        if (count > 1) {
          await click(button(`${count} subagents`));
          await vi.waitFor(() => expect(children()).toHaveLength(0));
        }
      },
    );
  });

  describe("timeline tooltip scroll dismissal", () => {
    const openPopup = () =>
      document.querySelector('[data-slot="tooltip-popup"][data-open]')?.textContent ?? null;

    async function renderTooltip(pullRequest: boolean, outside: boolean) {
      environmentQuery.data = null;
      const tooltip = pullRequest ? (
        <PullRequestLinkPreview
          link={<button>message link</button>}
          originalUrl="https://example.com"
          target={{
            environmentId: ENVIRONMENT_ID,
            input: {
              projectId: "project-1" as never,
              repository: "d4research/d4research",
              number: 1,
            },
          }}
        />
      ) : (
        <Tooltip>
          <TooltipTrigger delay={50}>message link</TooltipTrigger>
          <TooltipPopup>https://example.com</TooltipPopup>
        </Tooltip>
      );
      await renderElement(
        <>
          <TooltipScrollDismissArea>
            <div data-testid="scrollable" className="h-[100px] overflow-auto">
              {outside ? null : tooltip}
              <div className="h-[1000px]" />
            </div>
          </TooltipScrollDismissArea>
          {outside ? tooltip : null}
        </>,
      );
      return {
        trigger: container.querySelector<HTMLButtonElement>("button")!,
        scrollable: container.querySelector<HTMLElement>('[data-testid="scrollable"]')!,
      };
    }

    async function scroll(scrollable: HTMLElement) {
      await act(async () => {
        scrollable.scrollTop += 50;
        scrollable.dispatchEvent(new Event("scroll"));
      });
    }

    it.each([false, true])(
      "closes a hovered tooltip on scroll but keeps a focused one (pull request=%s)",
      async (pullRequest) => {
        await using _fixture = setupFixture();
        const { trigger, scrollable } = await renderTooltip(pullRequest, false);
        await userEvent.hover(trigger);
        await vi.waitFor(() => expect(openPopup()).toBe("https://example.com"));
        await scroll(scrollable);
        await vi.waitFor(() => expect(openPopup()).toBeNull());

        await userEvent.unhover(trigger);
        await userEvent.keyboard("{Tab}");
        expect(document.activeElement).toBe(trigger);
        await vi.waitFor(() => expect(openPopup()).toBe("https://example.com"));
        await scroll(scrollable);
        expect(openPopup()).toBe("https://example.com");
        expect(document.activeElement).toBe(trigger);
      },
    );

    it("leaves tooltips outside the timeline open when it scrolls", async () => {
      await using _fixture = setupFixture();
      const { trigger, scrollable } = await renderTooltip(false, true);
      await userEvent.hover(trigger);
      await vi.waitFor(() => expect(openPopup()).toBe("https://example.com"));
      await scroll(scrollable);
      expect(openPopup()).toBe("https://example.com");
    });

    it("keeps a hovered tooltip open on a wheel that does not scroll", async () => {
      await using _fixture = setupFixture();
      const { trigger, scrollable } = await renderTooltip(false, false);
      await userEvent.hover(trigger);
      await vi.waitFor(() => expect(openPopup()).toBe("https://example.com"));
      await act(async () => {
        scrollable.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
      });
      expect(openPopup()).toBe("https://example.com");
    });
  });

  describe("MessagesTimeline scroll position", () => {
    const tall = (index: number) =>
      message(
        `Message ${index}\n\n${"Long paragraph. ".repeat(80)}`,
        { role: "assistant" },
        `message-${index}`,
      );
    const tallEntries = Array.from({ length: 12 }, (_, index) => tall(index));

    async function waitForList(props: ReturnType<typeof baseProps>) {
      await vi.waitFor(() => {
        const viewport = props.listRef.current?.getScrollableNode();
        expect(viewport?.scrollHeight ?? 0).toBeGreaterThan(viewport?.clientHeight ?? 0);
      });
      return props.listRef.current!.getScrollableNode()!;
    }

    it("remembers a manual reading position when the chat closes", async () => {
      await using _fixture = setupFixture();
      const props = baseProps();
      function Chat() {
        const [liveFollowEnabled, setLiveFollowEnabled] = useState(true);
        // The chat view stops following the live edge when the reader scrolls.
        return (
          <div className="contents" onWheelCapture={() => setLiveFollowEnabled(false)}>
            <MessagesTimeline
              {...props}
              timelineEntries={tallEntries}
              liveFollowEnabled={liveFollowEnabled}
            />
          </div>
        );
      }
      await renderElement(<Chat />);
      const viewport = await waitForList(props);
      await vi.waitFor(() => expect(readTimelinePosition(props.routeThreadKey)?.atEnd).toBe(true));

      await userEvent.wheel(viewport, { delta: { y: -600 } });
      await vi.waitFor(() => expect(readTimelinePosition(props.routeThreadKey)?.atEnd).toBe(false));
      const offset = viewport.scrollTop;
      await act(async () => roots.pop()!.unmount());
      expect(readTimelinePosition(props.routeThreadKey)).toMatchObject({
        atEnd: false,
        scrollOffset: offset,
      });
    });

    it("restores the composer after closing tool output only at the end", async () => {
      await using _fixture = setupFixture();
      const props = baseProps();
      function Thread() {
        const composer = useComposerFocusState();
        return (
          <>
            <button onClick={() => composer.setIsComposerScrollCollapsed(true)}>Collapse</button>
            <output>{composer.isComposerScrollCollapsed ? "collapsed" : "resting"}</output>
            <MessagesTimeline
              {...props}
              onToolOutputCollapsedAtEnd={composer.restoreAfterTimelineReachedEnd}
              timelineEntries={[
                ...tallEntries,
                work("tool", {
                  label: "Run command",
                  tone: "tool",
                  toolLifecycleStatus: "completed",
                  detail: "Command output",
                }),
              ]}
            />
          </>
        );
      }
      await renderElement(<Thread />);
      const composerState = () => container.querySelector("output")!.textContent;
      const viewport = await waitForList(props);
      await click(button("Collapse"));
      const toggle = () => button("Command output");
      await click(toggle());
      await click(toggle());
      await vi.waitFor(() => expect(composerState()).toBe("resting"));

      await click(button("Collapse"));
      await userEvent.wheel(viewport, { delta: { y: -2000 } });
      await click(toggle());
      await click(toggle());
      await vi.waitFor(() => expect(composerState()).toBe("collapsed"));
    });
  });

  describe("MessagesTimeline send anchor", () => {
    it("reports the anchored sent message once it is laid out", async () => {
      await using _fixture = setupFixture();
      const onAnchorReady = vi.fn();
      const sent = message("Newest prompt.", {}, "message-2");
      await renderTimeline([message("Earlier reply.", { role: "assistant" }), sent], {
        anchorMessageId: MessageId.make("message-2"),
        onAnchorReady,
        contentInsetEndAdjustment: 144,
      });
      await vi.waitFor(() =>
        expect(onAnchorReady).toHaveBeenCalledWith(MessageId.make("message-2"), 1),
      );
    });

    it("does not anchor a follow-up user message that is not the newest turn", async () => {
      using _timers = fakeTimers();
      await using _fixture = setupFixture();
      const onAnchorReady = vi.fn();
      await renderTimeline([message("First prompt."), message("Newest prompt.", {}, "message-2")], {
        anchorMessageId: MessageId.make("message-2"),
        onAnchorReady,
      });
      await act(async () => vi.advanceTimersByTimeAsync(32));
      expect(onAnchorReady).not.toHaveBeenCalled();
    });
  });

  describe("d4 handoff and skill rendering", () => {
    it("folds provider handoff prompts to a compact row", async () => {
      await using _fixture = setupFixture();
      await renderElement(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message(
              buildProviderHandoffPromptText({
                sourceThreadId: "thread-1",
                sourceThreadTitle: "Ship the fix",
                summary: "USER: fix it\n\nASSISTANT: fixed.",
                targetInstanceId: "claude",
                targetModel: "claude-sonnet-5",
                targetLabel: "Claude Code",
              }),
            ),
          ]}
        />,
      );

      expect(container.querySelector("[data-provider-handoff-fold]")).not.toBeNull();
      expect(text()).toContain("Handed off to Claude Code / claude-sonnet-5");
      expect(
        container
          .querySelector("button[data-provider-handoff-fold]")
          ?.getAttribute("aria-expanded"),
      ).toBe("false");
      // The boilerplate prompt body stays behind the fold until expanded.
      expect(text()).not.toContain("context synchronization only");
      await click(button(/Handed off to/));
      expect(button(/Handed off to/).getAttribute("aria-expanded")).toBe("true");
      expect(text()).toContain("context synchronization only");
      await click(button(/Handed off to/));
      expect(button(/Handed off to/).getAttribute("aria-expanded")).toBe("false");
      expect(text()).not.toContain("context synchronization only");
    });
    it("keeps the instruction visible and the attached context folded on a combined handoff", async () => {
      await using _fixture = setupFixture();
      await renderElement(
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message(
              appendProviderHandoffContext("Rerun the failing suite and report what broke.", {
                sourceThreadId: "thread-1",
                sourceThreadTitle: "Ship the fix",
                summary: "USER: fix it\n\nASSISTANT: fixed.",
                targetInstanceId: "claude",
                targetModel: "claude-sonnet-5",
                targetLabel: "Claude Code",
              }),
            ),
          ]}
        />,
      );

      expect(container.querySelector("[data-provider-handoff-fold]")).not.toBeNull();
      expect(text()).toContain("Handed off to Claude Code / claude-sonnet-5");
      expect(
        container
          .querySelector("button[data-provider-handoff-fold]")
          ?.getAttribute("aria-expanded"),
      ).toBe("false");
      // The user's instruction keeps its normal bubble; the machine block does not.
      expect(text()).toContain("Rerun the failing suite and report what broke.");
      expect(text()).not.toContain("Context summary (reference only)");
      expect(text()).not.toContain("ASSISTANT: fixed.");
      expect(text()).not.toContain("handoff_context");
      await click(button(/Handed off to/));
      expect(button(/Handed off to/).getAttribute("aria-expanded")).toBe("true");
      expect(text()).toContain("ASSISTANT: fixed.");
      await click(button(/Handed off to/));
      expect(button(/Handed off to/).getAttribute("aria-expanded")).toBe("false");
      expect(text()).not.toContain("ASSISTANT: fixed.");
      expect(text()).toContain("Rerun the failing suite and report what broke.");
    });
    it("renders enabled skills as badges without leaking server transport markup", async () => {
      await using _fixture = setupFixture();
      const messageText = appendEnabledSkillsContext("Fix the flaky test", [
        {
          name: "focus-mode",
          path: "/home/test/.agents/skills/focus-mode/SKILL.md",
        },
        {
          name: "security-review",
          path: "/home/test/.agents/skills/security-review/SKILL.md",
          scope: "session",
        },
      ]);
      await renderElement(
        <MessagesTimeline {...baseProps()} timelineEntries={[message(messageText)]} />,
      );

      expect(text()).toContain("Global: focus-mode");
      expect(text()).toContain("Chat: security-review");
      expect(text()).not.toContain("<enabled_skills");
      expect(text()).not.toContain("/home/test/.agents/skills");
    });
  });
});
