import {
  buildProviderHandoffPromptText,
  appendProviderHandoffContext,
} from "@d4research/shared/providerHandoffPrompt";
import { appendEnabledSkillsContext } from "@d4research/shared/enabledSkillsContext";
import { RegistryProvider } from "@effect/atom-react";
import { ApprovalRequestId } from "@d4research/contracts";
import { type Screen } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { PullRequestLinkPreview } from "../pullRequest/PullRequestLinkPreview";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";
import { readTimelinePosition } from "./timelineScrollAnchoring";
import { useComposerFocusState } from "./useComposerFocusState";
import { injectHtmlRenderBootstrap } from "@d4research/shared/htmlRender";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { AudioPreview } from "../files/AudioPreview";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { RegistryContext } from "@effect/atom-react";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Subagent,
  DEFAULT_CLIENT_SETTINGS,
} from "@d4research/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import {
  createRef,
  Profiler,
  StrictMode,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import * as DateTime from "effect/DateTime";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { observeResize } from "~/lib/observeResize";
import { RevertConfirmHost, openRevertConfirm } from "./ChatOverlayHosts";
import { MessagesTimeline } from "./MessagesTimeline";
import { createWorkspaceFocusController, workspaceAreaProps } from "../../lib/workspaceFocus";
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
import { searchableMessageSegments } from "@d4research/shared/threadFindText";
import { countThreadSearchOccurrences } from "@d4research/shared/threadSearch";
import { collectThreadFindRanges } from "./threadFindHighlights";
import { toastManager } from "../ui/toast";
import type { CitedHistory } from "./citationProcedure";
import type { TimelineNavigation } from "./timelineViewport";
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

function openThreadsAtLastUserMessage(): Disposable {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, openThreadsAtLastUserMessage: true });
  return { [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS) };
}

function setup({ scheduledTasks = [] as ReadonlyArray<{ id: string; title: string }> } = {}) {
  environmentQuery.error = "Pull request not found";
  environmentQuery.data = { tasks: scheduledTasks };
}

const TASK_ID = ScheduledTaskId.make("task-1");
const AUTOMATION_PROMPT = "Triage the inbox\n\nLabel every new issue and close duplicates.";

it("opens Edit on the first destination prompt and only offers a conversation rewind", async () => {
  const props = baseProps();
  const runs = ["failed", "destination", "later"].map((id) => RunId.make(id));
  const entries = runs.map((runId) => message(runId, { runId, inputIntent: "turn_start" }, runId));
  const onConfirm = vi.fn();
  const capturedAt = DateTime.makeUnsafe(CREATED_AT);
  const projection = {
    checkpointScopes: [],
    checkpoints: [
      {
        id: CheckpointId.make("before-destination"),
        scopeId: CheckpointScopeId.make("root"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: NodeId.make("destination"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: null,
        ref: CheckpointRef.make("refs/t3/baseline"),
        status: "ready" as const,
        files: [],
        capturedAt,
        conversationOnly: true as const,
      },
    ],
  };
  await using screen = await renderElement(
    <RegistryContext value={appAtomRegistry}>
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        supportsConversationRollback
        availableRevertTurnCounts={new Map(runs.map((id, index) => [id, index + 1]))}
        onRevertToTurnCount={(turnCount, messageId) =>
          openRevertConfirm(props.routeThreadKey, { turnCount, messageId })
        }
      />
      <RevertConfirmHost
        threadKey={props.routeThreadKey}
        environmentId={ENVIRONMENT_ID}
        projection={projection}
        worktreePath="/worktree"
        taskFolderPath={null}
        onConfirm={onConfirm}
      />
    </RegistryContext>,
  );
  const edits = screen.getByRole("button", { name: "Edit from here" });
  await expect.element(edits.nth(1)).toBeEnabled();
  await edits.first().click();
  await expect.element(page.getByRole("button", { name: "Revert files too" })).toBeDisabled();
  await page.getByRole("button", { name: "Revert and keep changes" }).click();
  expect(onConfirm).toHaveBeenCalledWith(1, MessageId.make("destination"), false);
});

describe("MessagesTimeline work rows", () => {
  it("keeps a tall HTML preview in place when its last accordion opens at the bottom", async () => {
    const props = baseProps();
    const html = injectHtmlRenderBootstrap(`<div style="height:1400px">Earlier preview content</div>
      <details><summary>More rows</summary><div style="height:900px">More rows</div></details>
      <script>addEventListener('message', e => { if(e.data === 'toggle') document.querySelector('details').open = !document.querySelector('details').open; }); parent.postMessage('listening', '*');</script>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    // The frame loads on its own clock, and a toggle posted before its script runs is lost.
    const listening = new Promise<void>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        if (event.data !== "listening") return;
        window.removeEventListener("message", onMessage);
        resolve();
      };
      window.addEventListener("message", onMessage);
    });
    function Preview() {
      const [height, setHeight] = useState(1437);
      return (
        <div style={{ height }}>
          <HtmlRenderDocument
            src={src}
            title="Tall preview"
            className="size-full"
            onContentHeight={setHeight}
          />
        </div>
      );
    }
    const container = document.createElement("div");
    container.style.cssText = "height:600px;width:900px;display:flex;flex-direction:column";
    await using screen = await render(
      <MessagesTimeline
        {...props}
        renderHtmlRender={() => <Preview />}
        timelineEntries={[
          {
            id: "preview",
            kind: "html-render",
            createdAt: CREATED_AT,
            runId: RunId.make("preview-run"),
            htmlRender: { attachmentId: "preview", title: "Tall preview", height: 1450 },
          },
          message("Done", { role: "assistant" }, "preview-done"),
        ]}
      />,
      { container },
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    const frame = screen.getByTitle("Tall preview").element() as HTMLIFrameElement;
    await vi.waitFor(() => {
      expect(frame.clientHeight).toBe(1437);
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
    });
    await listening;
    const top = frame.getBoundingClientRect().top;
    frame.focus();
    frame.contentWindow!.postMessage("toggle", "*");
    await vi.waitFor(() => {
      expect(frame.clientHeight).toBe(2337);
      expect(frame.getBoundingClientRect().top).toBeCloseTo(top, 0);
    });
    frame.contentWindow!.postMessage("toggle", "*");
    await vi.waitFor(() => {
      expect(frame.clientHeight).toBe(1437);
      expect(frame.getBoundingClientRect().top).toBeCloseTo(top, 0);
    });
  });

  it("keeps the worked-for heading in place when expanded at the bottom", async () => {
    const props = baseProps();
    const runId = RunId.make("completed-run");
    const container = document.createElement("div");
    // Keep the heading on screen so Playwright does not scroll it before clicking.
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    await using screen = await render(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          ...Array.from({ length: 12 }, (_, index) =>
            message(`Earlier context ${index}`, {}, `context-${index}`),
          ),
          message("Progress details\n\n".repeat(50), { role: "assistant", runId }, "progress"),
          message("Done", { role: "assistant", runId }, "final"),
        ]}
      />,
      { container },
    );
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    // LegendList keeps rows click-through until its initial scroll settles on animation
    // frames, which the fake clock below would freeze.
    await expect.element(heading).toHaveStyle({ pointerEvents: "auto" });
    const viewport = props.listRef.current!.getScrollableNode()!;
    // Legend keeps rows transparent and unclickable until its initial scroll settles.
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
      expect(heading.element().checkVisibility({ opacityProperty: true })).toBe(true);
    });
    expect(viewport.scrollTop).toBeGreaterThan(0);
    const top = heading.element().getBoundingClientRect().top;
    const height = viewport.scrollHeight;
    using _timers = fakeTimers();
    await heading.click();
    await act(() => vi.advanceTimersByTime(1000));
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(height + 500);
      expect(heading.element().getBoundingClientRect().top).toBeCloseTo(top, 0);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
        500,
      );
    });
  });
  it("stays at the end when a shorter question reveals an unmeasured earlier reply", async () => {
    setup();
    const props = baseProps();
    const runId = RunId.make("active");
    const entries = [
      message("Run the checks.", {}, "earlier-prompt"),
      message("Previous result.\n\n".repeat(36), { role: "assistant" }, "earlier-reply"),
      message("Start another run.", { runId }, "prompt"),
      ...Array.from({ length: 12 }, (_, i) =>
        message(`Checking ${i}.`, { role: "assistant", runId }, `check-${i}`),
      ),
      work("question", {
        runId,
        label: "Input requested",
        itemType: "user_input_request",
        tone: "tool",
      }),
      message("Still working.", { role: "assistant", runId }, "last"),
    ];
    const initialInset = 500;
    const shrunkInset = 275;
    const timeline = (inset: number) => (
      <div style={{ height: 748, width: 900, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          timelineEntries={entries}
          isWorking
          runningRunId={runId}
          awaitingUser="input"
          contentInsetEndAdjustment={inset}
        />
      </div>
    );
    await using screen = await render(timeline(initialInset));
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distance = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Still working.");
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    const shortfalls: number[] = [];
    // Scroll events dispatch a frame late, so one can read the content after the revealed reply
    // grew it but before Legend pins the end. Skip the two positions that were the end when set:
    // the initial pin, and the browser's clamp when the shrinking inset shortens the content.
    const settledScrollTop = viewport.scrollTop;
    const clampedScrollTop = settledScrollTop - (initialInset - shrunkInset);
    viewport.addEventListener("scroll", () => {
      const top = viewport.scrollTop;
      if (top !== settledScrollTop && top !== clampedScrollTop) shortfalls.push(distance());
    });

    await screen.rerender(timeline(shrunkInset));
    await vi.waitFor(() => {
      expect(viewport.textContent).toContain("Previous result.");
      expect(shortfalls.length).toBeGreaterThan(0);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    expect(Math.max(...shortfalls)).toBeLessThanOrEqual(1);
  });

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
      // Two tools keep the long progress message folded so the heading is visible at the bottom.
      work("work-step", { runId, label: "Ran check", tone: "tool" }),
      work("work-test", { runId, label: "Ran tests", tone: "tool" }),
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

  it("keeps expanded tool output outside the row's toggle button", async () => {
    setup();
    await using screen = await renderTimeline([
      work("tool-command", {
        label: "Ran command",
        tone: "tool",
        itemType: "command_execution",
        command: "npm test",
        detail: "TOOL_OUTPUT_MARKER",
      }),
    ]);
    const toggle = screen.button(/npm test/);
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const output = [...document.querySelectorAll("pre")].find((pre) =>
      pre.textContent?.includes("TOOL_OUTPUT_MARKER"),
    );
    expect(output).toBeDefined();
    expect(output!.closest('[role="button"]')).toBeNull();
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")).toContain(output);
  });

  it("pins the live end immediately when the timeline narrows or shrinks during a turn", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const wrappedParagraph =
      "Narrowing the chat column during an active turn rewraps every mounted paragraph onto more lines and pushes the latest output below the viewport unless end pinning snaps instead of smooth scrolling. ".repeat(
        8,
      );
    const reply = (id: string) =>
      message(`${wrappedParagraph}\n\n${wrappedParagraph}`, { role: "assistant", runId }, id);
    const entries = [
      ...Array.from({ length: 6 }, (_, index) =>
        message(`Earlier context ${index}: ${wrappedParagraph}`, {}, `context-${index}`),
      ),
      reply("progress"),
    ];
    // The app shell subscribes to the shared resize observer before any list mounts, so it is
    // notified before Legend measures the resized viewport and rewrapped rows.
    const shell = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => shell.remove());
    onTestFinished(observeResize(shell, () => {}));
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
    using scrollTo = vi.spyOn(viewport, "scrollTo");
    const pinnedEnd = (behavior: ScrollBehavior) =>
      vi.waitFor(() => {
        expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior }));
        expect(distanceFromEnd()).toBeLessThan(2);
      });

    // Read after Legend's resize observers and their microtasks, before the frame paints.
    const distanceAfterResize = (change: () => void) =>
      new Promise<number>((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve(distanceFromEnd());
        });
        observer.observe(viewport);
        change();
      });

    // Start a smooth streaming pin, then narrow the viewport while it is running.
    await screen.rerender(
      <MessagesTimeline {...props} timelineEntries={[...entries, reply("first")]} />,
    );
    await vi.waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" })),
    );
    expect(
      await distanceAfterResize(() => {
        container.style.width = "380px";
      }),
    ).toBeLessThan(2);
    await pinnedEnd("instant");

    // Normal streaming growth with a steady viewport still scrolls smoothly.
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[...entries, reply("first"), reply("second")]}
      />,
    );
    await pinnedEnd("smooth");

    // Shrinking height (terminal drawer) pins immediately, including concurrent row growth
    // and while scrollToOffset temporarily clears Legend's isFollowingEnd.
    const newestRow = viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]");
    const lastRow = newestRow[newestRow.length - 1]!;
    expect(
      await distanceAfterResize(() => {
        lastRow.style.paddingBottom = "180px";
        container.style.height = "300px";
      }),
    ).toBeLessThan(2);
    expect(
      await distanceAfterResize(() => {
        void props.listRef.current!.scrollToOffset({
          offset: viewport.scrollHeight - viewport.clientHeight,
          animated: false,
        });
        expect(props.listRef.current!.getState().isFollowingEnd).toBe(false);
        container.style.width = "320px";
      }),
    ).toBeLessThan(2);

    // A reader scrolled up in history is never pulled back to the end on resize.
    viewport.scrollTop = 0;
    await vi.waitFor(() => expect(props.listRef.current!.getState().isFollowingEnd).toBe(false));
    scrollTo.mockClear();
    expect(
      await distanceAfterResize(() => {
        container.style.width = "640px";
      }),
    ).toBeGreaterThan(500);
    expect(scrollTo).not.toHaveBeenCalled();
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
        task(
          "follow-up",
          "completed",
          "## Follow-up\n**Result:** `#` starts a comment in <Config>",
        ),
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
        // A result is Markdown: the row shows its text, and text that is not syntax stays.
        expect(screen.text()).toContain("Follow-up Result: # starts a comment in <Config>");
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

  it("keeps the work disclosure per thread when a fork shares its agents", async () => {
    setup();
    using _threadAtom = vi
      .spyOn(environmentThreadDetails, "threadAtom")
      .mockReturnValue(Atom.make({ projection: { subagents: [] } }) as never);
    const subagent = (id: string) =>
      ({
        id,
        kind: "event",
        createdAt: CREATED_AT,
        projectedItem: v2Item("subagent", {
          id,
          status: "running",
          subagentId: id,
          origin: "app_owned",
          driver: "codex",
          providerInstanceId: "codex",
          childThreadId: `${id}-thread`,
          prompt: `Inspect ${id}`,
          result: null,
        }),
      }) as Entry;
    const props = baseProps();
    const parent = props.routeThreadKey;
    const fork = `${parent}-fork`;
    const timeline = (routeThreadKey: string) => (
      <MessagesTimeline
        {...props}
        routeThreadKey={routeThreadKey}
        isWorking
        runningRunId={RunId.make("run-1")}
        timelineEntries={[
          subagent("child-a"),
          subagent("child-b"),
          subagent("child-c"),
          subagent("child-d"),
        ]}
      />
    );
    await using screen = await renderElement(timeline(parent));
    const work = screen.getByRole("button", { name: /Working/ });
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(3));
    await screen.getByRole("button", { name: "Show 1 more" }).click();
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(4));
    await screen.getByRole("button", { name: "Show less" }).click();
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(3));
    await work.click();
    await expect.element(work).toHaveAttribute("aria-expanded", "false");
    await vi.waitFor(() => {
      expect(screen.text()).toContain("4 active agents");
      expect(screen.buttons("Open Subagent")).toHaveLength(0);
    });

    await screen.rerender(timeline(fork));
    await expect.element(work).toHaveAttribute("aria-expanded", "true");

    await screen.rerender(timeline(parent));
    await expect.element(work).toHaveAttribute("aria-expanded", "false");
  });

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

  it("toggles an answered feedback report from the keyboard", async () => {
    setup();
    using consoleError = vi.spyOn(console, "error");
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("feedback_request", {
            feedbackStatus: "sent",
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
            preview: {
              kind: "bug",
              subject: "Sample subject",
              expected: "",
              actual: "",
              workaround: "",
              trace: null,
            },
          }),
        ],
        optimisticMessages: [],
      }),
    );
    const toggle = screen.getByRole("button", { name: /Feedback for the T3 team/ });
    toggle.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard(" ");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("shows empty answers to a question in the row and its details", async () => {
    setup();
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("user_input_request", {
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
            requestId: "question",
            questions: [
              {
                id: "target",
                header: "Target",
                question: "Which target?",
                options: [{ label: "Submit empty value", description: "", value: "" }],
              },
              {
                id: "extras",
                header: "Extras",
                question: "Which extras?",
                options: [],
                multiSelect: true,
              },
            ],
            questionAnswer: {
              requestId: "question",
              answers: { target: "", extras: [] },
              attachmentsByQuestionId: {},
              questionTextById: { target: "Which target?", extras: "Which extras?" },
            },
          }),
        ],
        optimisticMessages: [],
      }),
    );
    const row = screen.button(/Which target\?/);
    expect(row.textContent).toContain("Submit empty value · None selected");
    await click(row);
    await vi.waitFor(() => expect(screen.text()).toContain("Which extras?None selected"));
  });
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

  it("folds a user message only when the fold hides at least as much as it shows", async () => {
    setup();
    const lines = (count: number) =>
      Array.from({ length: count }, (_, index) => `Line ${index}`).join("\n");
    await using screen = await renderTimeline([
      message(lines(12), {}, "medium"),
      message(lines(60), {}, "long"),
    ]);
    await vi.waitFor(() => expect(screen.buttons("Show full message")).toHaveLength(1));
    const [medium, long] = [
      ...screen.container.querySelectorAll<HTMLElement>("[data-user-message-body]"),
    ];
    expect(medium!.dataset.userMessageCollapsible).toBe("false");
    expect(medium!.textContent).toContain("Line 11");
    const foldedHeight = long!.offsetHeight;
    await click(screen.button("Show full message"));
    expect(long!.offsetHeight).toBeGreaterThanOrEqual(foldedHeight * 2);
  });

  it("keeps the first and last message headings reachable from either end", async () => {
    setup();
    const props = baseProps();
    // Folded messages at both ends: their headings must not live inside the fold.
    const entries = Array.from({ length: 120 }, (_, index) =>
      index === 0
        ? message("First turn", { scheduledTaskId: TASK_ID }, "turn-0")
        : index === 119
          ? message(
              "Last turn",
              { createdBy: "agent", senderThreadId: ThreadId.make("thread-sender") },
              "turn-119",
            )
          : message(
              `Turn ${index}:\n\n${"x ".repeat(200)}`,
              { role: index % 2 === 0 ? "user" : "assistant" },
              `turn-${index}`,
            ),
    );
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={entries} />,
    );
    const headings = () => [...screen.container.querySelectorAll("h3")];
    const headingFor = (text: string) =>
      headings().find((heading) => heading.parentElement?.textContent?.includes(text));
    const viewport = props.listRef.current!.getScrollableNode()!;
    // A screen reader scrolls the heading it moves to into view.
    const expectHeadingInView = async (text: string, neighbour: string) => {
      await act(() => headingFor(text)!.scrollIntoView({ block: "start" }));
      await vi.waitFor(() => expect(screen.text()).toContain(neighbour));
      const row = headingFor(text)!.parentElement!.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      expect(row.top).toBeLessThan(view.bottom);
      expect(row.bottom).toBeGreaterThan(view.top);
    };

    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    expect(screen.text()).not.toContain("Turn 60:");
    // Wrapping follows DOM order, so the ends must also sit first and last.
    await vi.waitFor(() => {
      expect(headings()[0]).toBe(headingFor("First turn"));
      expect(headings().at(-1)).toBe(headingFor("Last turn"));
    });

    await expectHeadingInView("First turn", "Turn 1:");
    expect(headingFor("Last turn")).toBeDefined();
    await expectHeadingInView("Last turn", "Turn 118:");
  });

  it("scrolls from the keyboard once F6 moves into the conversation", async () => {
    setup();
    const props = baseProps();
    const entries = Array.from({ length: 40 }, (_, index) =>
      message(`Turn ${index}:\n\n${"x ".repeat(200)}`, {}, `turn-${index}`),
    );
    await using _screen = await renderElement(
      <>
        <div
          {...workspaceAreaProps("conversation", 1, "Conversation")}
          className="relative flex min-h-0 flex-1 flex-col"
        >
          <MessagesTimeline {...props} timelineEntries={entries} />
        </div>
        <div {...workspaceAreaProps("composer", 2, "Message input")}>
          <button type="button">Send</button>
        </div>
      </>,
    );
    const focus = createWorkspaceFocusController(document);
    using _focus = { [Symbol.dispose]: focus.dispose };
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(0));
    const atEnd = viewport.scrollTop;
    page.getByRole("button", { name: "Send" }).element().focus();
    await userEvent.keyboard("{F6}");
    focus.move(-1);
    expect(viewport).toHaveAttribute("data-workspace-keyboard-focus");
    await userEvent.keyboard("{PageUp}");
    await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(atEnd));
  });

  it("disables the minimap's next turn button at the bottom of the thread", async () => {
    setup();
    const props = baseProps();
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `assistant-${index}`),
    ]).flat();
    await using screen = await renderTimeline(entries, props);
    const viewport = props.listRef.current!.getScrollableNode()!;
    const strips = () => [
      ...screen.container.querySelectorAll<HTMLElement>("[data-minimap-strip]"),
    ];
    // Several final turns share the last screen, so the current turn is not the last one.
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
      expect(strips()[0]?.dataset.inView).toBe("false");
      expect(
        strips()
          .slice(-2)
          .map((strip) => strip.dataset.inView),
      ).toEqual(["true", "true"]);
      expect(screen.button("Previous turn")).not.toBeDisabled();
    });

    expect(screen.button("Next turn")).toBeDisabled();

    viewport.scrollTop -= 30;
    await vi.waitFor(() => expect(screen.button("Next turn")).not.toBeDisabled());
    // Legend keeps its initial end anchor until a scroll leaves the end, and re-pins on resize.
    viewport.scrollTop = 0;
    await vi.waitFor(() => expect(strips()[0]?.dataset.inView).toBe("true"));

    // Shrinking a detached viewport moves the bottom away without a scroll event.
    await screen.rerender(
      <MessagesTimeline {...props} timelineEntries={entries} liveFollowEnabled={false} />,
    );
    viewport.scrollTop = viewport.scrollHeight;
    await vi.waitFor(() => expect(screen.button("Next turn")).toBeDisabled());
    screen.container.style.height = "600px";
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
        500,
      );
      expect(screen.button("Next turn")).not.toBeDisabled();
    });

    // So does a footer that grows below a detached bottom.
    viewport.scrollTop = viewport.scrollHeight;
    await vi.waitFor(() => expect(screen.button("Next turn")).toBeDisabled());
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        liveFollowEnabled={false}
        footer={<div style={{ height: 400 }} />}
      />,
    );
    await vi.waitFor(() => {
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(
        300,
      );
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
  });

  it("enables the minimap's next turn button on a thread restored above its bottom", async () => {
    setup();
    const base = baseProps();
    const turns = (prefix: string) =>
      Array.from({ length: 16 }, (_, index) => [
        message(`${prefix} question ${index}`, {}, `${prefix}-user-${index}`),
        message(`${prefix} answer ${index}`, { role: "assistant" }, `${prefix}-assistant-${index}`),
      ]).flat();
    const other = "environment-local:thread-minimap-restored";
    rememberTimelinePosition(
      other,
      { rowId: "entry-b-user-4", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={turns("a")} />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(screen.button("Next turn")).toBeDisabled();
    });

    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={turns("b")}
        liveFollowEnabled={false}
      />,
    );
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-b-user-4"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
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

  it("puts rows back in item order soon after a continuous scroll stops", async () => {
    setup();
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        timelineEntries={Array.from({ length: 120 }, (_, index) =>
          message(
            `Turn ${index}:\n\n${"x ".repeat(200)}`,
            { role: index % 2 === 0 ? "user" : "assistant" },
            `turn-${index}`,
          ),
        )}
      />,
    );
    await vi.waitFor(() => expect(screen.text()).toContain("Turn 118:"));
    using _timers = fakeTimers();
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/Turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const viewport = props.listRef.current!.getScrollableNode()!;

    const scroll = async (by: number) => {
      for (let step = 0; step < 40; step++) {
        await act(() => {
          viewport.scrollTop += by;
          viewport.dispatchEvent(new Event("scroll"));
          vi.advanceTimersByTime(16);
        });
      }
      // Wrapping right after a scroll must still reach the first and last message.
      expect(turnsInDomOrder()[0]).toBe(0);
      expect(turnsInDomOrder().at(-1)).toBe(119);
    };

    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(300);
    });
    await scroll(300);
    expect(turnsInDomOrder().filter((turn) => turn > 0 && turn < 100).length).toBeGreaterThan(0);
    await scroll(-300);

    await act(() => vi.advanceTimersByTime(300));
    const turns = turnsInDomOrder();
    expect(turns).toEqual(turns.toSorted((a, b) => a - b));
  });

  it("steps the minimap's next turn past two adjacent user messages", async () => {
    const props = baseProps();
    const reply = (id: string) => message("Reply.\n\n".repeat(120), { role: "assistant" }, id);
    const userIds = ["turn-0", "turn-1", "turn-2", "pair-a", "pair-b", "turn-3", "turn-4"];
    const entries = [
      ...["turn-0", "turn-1", "turn-2"].flatMap((id) => [message(id, {}, id), reply(`${id}-r`)]),
      message("pair-a", {}, "pair-a"),
      message("pair-b", {}, "pair-b"),
      reply("pair-b-r"),
      ...["turn-3", "turn-4"].flatMap((id) => [message(id, {}, id), reply(`${id}-r`)]),
    ];
    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await using screen = await renderTimeline(entries, props);
      const viewport = props.listRef.current!.getScrollableNode()!;
      const strips = () => [...screen.container.querySelectorAll("[data-minimap-strip]")];
      const turnAtTop = () =>
        userIds.find((id) => {
          const row = screen.container.querySelector(`[data-message-id="${id}"]`);
          if (!row) return false;
          const offset = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
          return offset >= 0 && offset < 100;
        });
      await act(() => {
        void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
      });
      await vi.waitFor(() => expect(strips()[0]?.getAttribute("data-in-view")).toBe("true"));

      // Clicks again while the view has not moved, as a user would.
      for (const id of userIds.slice(1)) {
        const from = turnAtTop();
        await vi.waitFor(async () => {
          if (turnAtTop() === from) await click(screen.button("Next turn"));
          expect(turnAtTop(), "turn at the top after Next turn").toBe(id);
        });
      }
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  it("preserves XML-like tags and comparisons in user messages as text", async () => {
    const source = [
      'Without reading a file, do you have <global-agent-instructions scope="workspace">',
      'Before <nested data-value="a&b">inside</nested> after',
      "</global-agent-instructions> in your context?",
      "Comparison: 2 < 3 and 5 > 4.",
    ];
    await using screen = await renderTimeline([message(source.join("\n"))]);
    for (const line of source) expect(screen.text()).toContain(line);
    expect(screen.container.querySelector("global-agent-instructions, nested")).toBeNull();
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
      expect(shortfalls.length).toBeGreaterThan(0);
    });

    expect(shortfalls).toEqual(shortfalls.map(() => 0));
  });

  it("opens at the last user message and lets go of the end when the reply overflows", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    const onIsAtEndChange = vi.fn();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        onIsAtEndChange={onIsAtEndChange}
        timelineEntries={[
          message("Earlier question.", {}, "question-0"),
          message("Earlier answer.\n\n".repeat(40), { role: "assistant" }, "answer-0"),
          message("Latest question.", {}, "question-1"),
          message("Latest answer.\n\n".repeat(80), { role: "assistant" }, "answer-1"),
        ]}
      />,
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const question = page.getByText("Latest question.").element();
      const offset = question.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(80);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(1);
      expect(onIsAtEndChange).toHaveBeenLastCalledWith(false);
    });
    expect(screen.text()).toContain("Latest answer.");
  });

  it("renders unsafe user HTML as inert source text", async () => {
    const source =
      '<script>globalThis.__t3Xss = 1</script><img src="x" onerror="globalThis.__t3Xss = 2">';
    await using screen = await renderTimeline([message(source)]);
    expect(screen.text()).toContain(source);
    expect(screen.container.querySelector("script, img")).toBeNull();
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  it("shows the spaces typed at the start of user lines, where find also matches them", async () => {
    const source = "Plan\n   Step one\n\tDetail";
    await using screen = await renderTimeline([
      message(source),
      message(source, { role: "assistant" }, "assistant-1"),
    ]);
    const [user, assistant] = screen.container.querySelectorAll<HTMLElement>(
      "[data-timeline-row-kind=message]",
    );
    expect(user?.querySelector<HTMLElement>("[data-user-message-body]")?.innerText).toBe(source);
    expect(assistant?.querySelector<HTMLElement>(".chat-markdown")?.innerText).toBe(
      "Plan Step one Detail",
    );
    const query = "   Step one";
    const indexed = searchableMessageSegments({ role: "user", text: source, streaming: false });
    const ranges = collectThreadFindRanges(screen.container, query);
    expect(ranges.map(({ rowId, range }) => [rowId, range.toString()])).toEqual([
      [user?.closest("[data-timeline-row-id]")?.getAttribute("data-timeline-row-id"), query],
    ]);
    expect(
      indexed?.reduce((count, segment) => count + countThreadSearchOccurrences(segment, query), 0),
    ).toBe(ranges.length);
  });

  it("keeps single tildes in user paths literal without changing double tildes or assistant text", async () => {
    const source =
      "Install the skill as ~/folder-a/skills/x, then follow the guide (~/folder-a/guide.md).";
    await using screen = await renderTimeline([
      message(source),
      message("Drop ~~the old plan~~", {}, "message-2"),
      message(source, { role: "assistant" }, "assistant-1"),
    ]);
    const [user, doubleTilde, assistant] = screen.container.querySelectorAll<HTMLElement>(
      "[data-timeline-row-kind=message]",
    );
    expect(user?.textContent).toContain(source);
    expect(user?.querySelector("del")).toBeNull();
    expect(doubleTilde?.querySelector("del")?.textContent).toBe("the old plan");
    expect(assistant?.querySelector("del")?.textContent).toBe(
      "/folder-a/skills/x, then follow the guide (",
    );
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

function usageLimitEntries(resetAt: string) {
  const threadId = ThreadId.make("usage-limit-thread");
  const at = DateTime.makeUnsafe(CREATED_AT);
  return deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      {
        position: 0,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: TurnItemId.make("usage-limit"),
        item: {
          id: TurnItemId.make("usage-limit"),
          threadId,
          runId: RunId.make("usage-limit-run"),
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          type: "error",
          status: "failed",
          failure: {
            class: "usage_limit",
            message: "You've hit your usage limit.",
            code: null,
            retryable: true,
            resetAt,
          },
        },
      },
    ],
    optimisticMessages: [],
  });
}

describe("MessagesTimeline usage limit notice", () => {
  it("labels the retry time with the viewer's timezone", async () => {
    await using screen = await renderTimeline(usageLimitEntries("2026-03-17T19:30:00.000Z"));
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(screen.text()).toMatch(/Usage limit reached\. Retry after .+\./);
    expect(screen.text()).toContain(`(${timeZone})`);
  });

  it("keeps the retry time in the named zone after the viewer's timezone changes", async () => {
    const resetAt = "2026-07-01T19:30:00.000Z";
    const session = cdp();
    await session.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Madrid" });
    try {
      {
        await using _madrid = await renderTimeline(usageLimitEntries(resetAt));
      }
      await session.send("Emulation.setTimezoneOverride", { timezoneId: "America/New_York" });
      await using screen = await renderTimeline(usageLimitEntries(resetAt));
      const newYorkTime = new Date(resetAt).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/New_York",
      });
      expect(screen.text()).toContain(`${newYorkTime} (America/New_York)`);
    } finally {
      await session.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    }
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
  it("offers Cite for text an agent sent with send_to_user", async () => {
    const text = "The draft the next question refers to";
    await using screen = await renderTimeline(
      [
        {
          id: "sent",
          kind: "sent-message",
          createdAt: CREATED_AT,
          runId: RunId.make("run-sent"),
          text,
        },
      ],
      { onCiteAssistantText: () => true },
    );
    await expect.element(screen.getByText(text)).toHaveStyle({ pointerEvents: "auto" });
    await userEvent.tripleClick(screen.getByText(text));
    await expect
      .element(page.getByRole("button", { name: "Cite selection in composer" }))
      .toBeVisible();
  });

  it("lands a citation present at mount under StrictMode", async () => {
    await using _screen = await renderElement(
      <StrictMode>
        <MessagesTimeline
          {...baseProps()}
          timelineEntries={[
            message("A question", {}, "question"),
            message("the cited answer", { role: "assistant" }, "cited"),
          ]}
          citationRequest={CITATION_REQUEST}
          citationHistory={{ _tag: "found" }}
        />
      </StrictMode>,
      // The test router mounts route content without StrictMode's effect replay.
      { router: false },
    );
    // StrictMode replays effect cleanups on mount; the activation must survive them.
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });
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

  it("opens the superseded attempt that folds the cited response", async () => {
    const runId = RunId.make("run-steered");
    const attempt = (id: string, ordinal: number, status: "superseded" | "running") => ({
      id: RunAttemptId.make(id),
      runId,
      attemptOrdinal: ordinal,
      rootNodeId: `node-${id}` as never,
      status,
      completedAt: null,
    });
    const superseded = attempt("attempt-1", 1, "superseded");
    const active = attempt("attempt-2", 2, "running");
    const inAttempt = (entry: Entry, entryAttempt: typeof superseded): Entry => ({
      ...entry,
      attempt: entryAttempt,
    });
    await using _screen = await renderTimeline(
      [
        inAttempt(message("Build it", { runId }, "question"), superseded),
        inAttempt(message("the cited answer", { role: "assistant", runId }, "cited"), superseded),
        inAttempt(message("Change direction", { runId }, "steer"), active),
        inAttempt(message("Current response", { role: "assistant", runId }, "current"), active),
      ],
      {
        latestRun: { runId, status: "running", startedAt: CREATED_AT, completedAt: null },
        citationRequest: CITATION_REQUEST,
        citationHistory: { _tag: "found" },
      },
    );
    await vi.waitFor(() =>
      expect(document.querySelector("[data-citation-highlighted]")?.textContent).toContain(
        "the cited answer",
      ),
    );
  });

  it("waits for cited history to load before giving up on a response outside the window", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const props = baseProps();
    const citationRequest = CITATION_REQUEST;
    const recent = message("A recent question", {}, "recent");
    const timeline = (entries: Entry[], citationHistory: CitedHistory) => (
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        citationRequest={citationRequest}
        citationHistory={citationHistory}
      />
    );
    await using screen = await renderElement(timeline([recent], { _tag: "loading" }));
    await expect.element(screen.getByText("A recent question")).toBeVisible();

    await screen.rerender(
      timeline([message("the cited answer", { role: "assistant" }, "cited"), recent], {
        _tag: "found",
      }),
    );
    await expect.element(screen.getByText("the cited answer")).toBeVisible();
    expect(toast).not.toHaveBeenCalled();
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

  it("shows Scroll to end after a text selection drag scrolls the timeline up", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-select-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `select-user-${index}`),
      message(`Answer ${index} `.repeat(40), { role: "assistant" }, `select-assistant-${index}`),
    ]).flat();
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 3);
      expect(distanceFromEnd()).toBeLessThanOrEqual(2);
    });
    const lastAnswer = screen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="entry-select-assistant-15"]',
    )!;
    const answerBox = lastAnswer.getBoundingClientRect();
    const box = viewport.getBoundingClientRect();
    const x = Math.round(answerBox.left + 60);
    const startY = Math.round(Math.min(answerBox.bottom, box.bottom) - 30);
    const mouse = (
      type: "mousePressed" | "mouseMoved" | "mouseReleased",
      y: number,
      buttons: number,
    ) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    await mouse("mousePressed", startY, 1);
    await mouse("mouseMoved", startY - 20, 1);
    // Holding the drag above the viewport makes the browser scroll the selection into history.
    let step = 0;
    await vi.waitFor(
      async () => {
        step += 1;
        await mouse("mouseMoved", Math.max(1, Math.round(box.top) - 30 - (step % 2)), 1);
        expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight * 2);
      },
      { timeout: 5_000, interval: 50 },
    );
    await mouse("mouseReleased", Math.max(1, Math.round(box.top) - 30), 0);
    expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight);
    expect(String(getSelection()).length).toBeGreaterThan(0);

    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();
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

  it("falls back to the prompt's first line without a task title", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    expect(screen.button(/^Automation/).textContent).toContain("Triage the inbox");
  });

  it("leaves ordinary user messages as full bubbles", async () => {
    setup();
    await using screen = await renderTimeline([message(AUTOMATION_PROMPT)]);
    expect(screen.buttons(/^Automation/)).toHaveLength(0);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
  });

  it("reveals a find match beyond the folded automation prompt's initial viewport", async () => {
    setup();
    const prompt = `${"Inspect the next item.\n\n".repeat(16)}Close duplicates.`;
    await using screen = await renderTimeline([message(prompt, { scheduledTaskId: TASK_ID })], {
      findExpanded: true,
      findQuery: "duplicates",
      activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
    });
    await vi.waitFor(() =>
      expect(screen.button(/^Automation/).getAttribute("aria-expanded")).toBe("true"),
    );
    const { range } = collectThreadFindRanges(screen.container, "duplicates")[0]!;
    const details = screen.container.querySelector("[data-thread-find-text]")!;
    expect(range.getBoundingClientRect().top - details.getBoundingClientRect().top).toBeGreaterThan(
      384,
    );
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      details.getBoundingClientRect().bottom,
    );
  });

  it("shows edit-from-here once an automation prompt is expanded", async () => {
    setup();
    const runId = RunId.make("run-1");
    await using screen = await renderTimeline(
      [
        message(
          AUTOMATION_PROMPT,
          { scheduledTaskId: TASK_ID, runId, inputIntent: "turn_start" },
          "user-1",
        ),
        message("Done", { role: "assistant", runId }, "assistant-1"),
      ],
      {
        supportsConversationRollback: true,
        threadStartCheckpointAvailable: true,
        turnDiffSummaries: [
          {
            runId,
            checkpointTurnCount: 1,
            checkpointRef: "checkpoint-1" as never,
            status: "ready",
            files: [],
            assistantMessageId: MessageId.make("assistant-1"),
            completedAt: CREATED_AT,
          },
        ],
      },
    );
    expect(screen.buttons("Edit from here")).toHaveLength(0);
    await click(screen.button(/^Automation/));
    expect(screen.buttons("Edit from here")).toHaveLength(1);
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

  it("leaves messages sent by T3 Code as full bubbles", async () => {
    setup();
    await using screen = await renderTimeline([
      message(AGENT_MESSAGE, { createdBy: "agent", creationSource: "server" }),
    ]);
    expect(screen.buttons(/^Agent/)).toHaveLength(0);
    expect(screen.text()).toContain("drops the index");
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
    // The find ::highlight rules match only under this marker.
    expect(
      range.startContainer.parentElement?.closest("[data-thread-find-highlights]"),
    ).not.toBeNull();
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

  it("opens an image from an expanded tool row as a gallery of the turn's viewed images", async () => {
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    const read = (name: string) =>
      work(`read-${name}`, {
        label: `Read ${name}`,
        toolTitle: "Read",
        tone: "tool",
        itemType: "dynamic_tool",
        toolLifecycleStatus: "completed",
        viewedImagePath: `/repo/${name}`,
      });
    await using screen = await renderTimeline(
      [read("first.png"), read("second.png"), read("third.png")],
      { onImageExpand, workspaceRoot: "/repo" },
    );
    await click(screen.button(/^Read 3 files/));
    await vi.waitFor(() => expect(screen.buttons("Read")).toHaveLength(3));
    await click(screen.buttons("Read")[1]!);
    const inRow = await vi.waitFor(() => {
      const image = [...screen.container.querySelectorAll("img")].find(
        (img) => img.alt === "second.png" && !img.closest("[data-image-gallery]"),
      );
      expect(image).toBeTruthy();
      return image!;
    });
    await click(inRow.closest<HTMLElement>("button, [role=button]")!);
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });

  it("opens a file reference whose attachment also previews as an image", async () => {
    const file = {
      version: 1 as const,
      kind: "file" as const,
      contextId: ComposerContextId.make("file_photo"),
      label: "photo.jfif",
      attachmentId: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const attachment = {
      type: "file" as const,
      id: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const onFileOpen = vi.fn();
    await using screen = await renderTimeline(
      [
        message(`Look at ${formatComposerContextReference(file)} please`, {
          attachments: [attachment],
          context: { version: 1, records: [file] },
        }),
      ],
      { onFileOpen },
    );
    await click(screen.button(/^File attachment, photo\.jfif,/));
    expect(onFileOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "photo" }));
  });

  it("expands a photo sent as a generic file beside an image attachment", async () => {
    const previewUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderTimeline(
      [
        message("Compare Photo.jpg and Photo.jfif", {
          attachments: [
            {
              type: "image",
              id: "jpg",
              name: "Photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 70,
              previewUrl,
            },
            {
              type: "file",
              id: "jfif",
              name: "Photo.jfif",
              mimeType: "application/octet-stream",
              sizeBytes: 70,
              previewUrl,
            },
          ],
        }),
      ],
      { onImageExpand },
    );
    await click(screen.button("Preview Photo.jfif"));
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: [
          expect.objectContaining({ name: "Photo.jpg" }),
          expect.objectContaining({ name: "Photo.jfif", mimeType: "image/jpeg" }),
        ],
      }),
    );
  });

  it("shows the quoted lines of a file comment on a .diff file", async () => {
    const comment = {
      version: 1 as const,
      kind: "review-comment" as const,
      contextId: ComposerContextId.make("review-comment_patch"),
      label: "patches/fix.diff:L5 to L6",
      sectionId: "file:patches/fix.diff",
      sectionTitle: "File comment",
      filePath: "patches/fix.diff",
      startIndex: 4,
      endIndex: 5,
      rangeLabel: "L5 to L6",
      text: "Is this still needed?",
      diff: "-const retries = 1;\n+const retries = 3;",
      fenceLanguage: "diff",
    };
    await using screen = await renderTimeline([
      message(`Please check\n\n${formatComposerContextReference(comment)}`, {
        context: { version: 1, records: [comment] },
      }),
    ]);
    await click(screen.button(/^Review comment,/));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Is this still needed?")).toBeVisible();
    await vi.waitFor(() =>
      expect(dialog.element().textContent).toContain("-const retries = 1;\n+const retries = 3;"),
    );
  });
});

describe("MessagesTimeline thread find", () => {
  // Opening find is navigation; on a list already showing the thread the open
  // action navigates, so the list itself releases follow only when it starts
  // showing a thread whose find is already open.
  function renderObserved() {
    const navigations: TimelineNavigation[] = [];
    const base = baseProps();
    const element = (next: Partial<TimelineProps>) => (
      <MessagesTimeline
        {...base}
        timelineEntries={[message("Where is the sidebar fix?")]}
        onViewportAttach={(viewport) =>
          viewport.subscribe((navigation) => navigations.push(navigation))
        }
        {...next}
      />
    );
    return { navigations, element };
  }
  const released = { source: "command", releasesFollow: true };

  it("reveals the previous match in a table without scrolling a sibling table", async () => {
    setup();
    const columns = Array.from({ length: 24 }, (_, index) => `DiagnosticsColumn${index}`);
    const cells = ["needle", ...columns.slice(1, -1), "needle"];
    const table = [columns, columns.map(() => "---"), cells]
      .map((row) => `| ${row.join(" | ")} |`)
      .join("\n");
    const entry = message(`${table}\n\n${table}`);
    const props = {
      ...baseProps(),
      timelineEntries: [entry],
      liveFollowEnabled: false,
      findOpen: true,
      findExpanded: true,
      findQuery: "needle",
    };
    const element = (occurrence: number, navigationId: number) => (
      <MessagesTimeline
        {...props}
        activeFindMatch={{ entryId: entry.id, runId: null, occurrence }}
        findNavigationId={navigationId}
      />
    );
    await using screen = await renderElement(element(1, 1));
    const [viewport, sibling] = await vi.waitFor(() => {
      const tables = screen.container.querySelectorAll<HTMLElement>(
        '.chat-markdown-table-container [data-slot="scroll-area-viewport"]',
      );
      expect(tables).toHaveLength(2);
      return [tables[0]!, tables[1]!] as const;
    });
    viewport.scrollLeft = viewport.scrollWidth;
    sibling.scrollLeft = sibling.scrollWidth;
    const siblingOffset = sibling.scrollLeft;
    const clip = viewport.getBoundingClientRect();
    expect(viewport.querySelector("td")!.getBoundingClientRect().right).toBeLessThan(clip.left);
    expect(siblingOffset).toBeGreaterThan(0);

    await screen.rerender(element(0, 2));
    await vi.waitFor(() => {
      const [match] = CSS.highlights.get("t3-thread-find-active") ?? [];
      if (!(match instanceof Range)) throw new Error("Missing active match range");
      expect(match.startContainer.parentElement?.closest("td")).toBe(viewport.querySelector("td"));
      expect(match.getBoundingClientRect().left).toBeGreaterThanOrEqual(clip.left - 1);
    });
    expect(sibling.scrollLeft).toBe(siblingOffset);
  });

  it("reveals a match in a nested table clipped by the outer table", async () => {
    setup();
    const columns = Array.from({ length: 24 }, (_, index) => `<td>DiagnosticsColumn${index}</td>`);
    const entry = message(
      `<table><tbody><tr>${columns.join("")}<td><table><tbody><tr><td>needle</td></tr></tbody></table></td></tr></tbody></table>`,
      { role: "assistant" },
    );
    const props = {
      ...baseProps(),
      timelineEntries: [entry],
      liveFollowEnabled: false,
      findOpen: true,
      findExpanded: true,
      findQuery: "needle",
    };
    await using screen = await renderElement(<MessagesTimeline {...props} />);
    const outerViewport = await vi.waitFor(() => {
      const viewport = screen.container.querySelector(
        '.chat-markdown-table-container [data-slot="scroll-area-viewport"]',
      );
      const nestedCell = viewport?.querySelector("table table td");
      expect(nestedCell?.textContent).toBe("needle");
      expect(nestedCell!.getBoundingClientRect().left).toBeGreaterThan(
        viewport!.getBoundingClientRect().right,
      );
      return viewport!;
    });

    await screen.rerender(
      <MessagesTimeline
        {...props}
        activeFindMatch={{ entryId: entry.id, runId: null, occurrence: 0 }}
        findNavigationId={1}
      />,
    );
    await vi.waitFor(() => {
      const [match] = CSS.highlights.get("t3-thread-find-active") ?? [];
      if (!(match instanceof Range)) throw new Error("Missing active match range");
      const bounds = match.getBoundingClientRect();
      const clip = outerViewport.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(clip.left - 1);
      expect(bounds.right).toBeLessThanOrEqual(clip.right + 1);
    });
  });

  it("releases follow once when it starts showing a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({}));
    expect(navigations).toEqual([]);

    const other = "environment-local:thread-find-open";
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
    await screen.rerender(element({ routeThreadKey: other, findOpen: false }));
    await screen.rerender(element({ routeThreadKey: other, findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("releases follow once when it mounts on a thread whose find is open", async () => {
    setup();
    const { navigations, element } = renderObserved();
    await using screen = await renderElement(element({ findOpen: true }));
    await screen.rerender(element({ findOpen: true }));
    expect(navigations).toEqual([released]);
  });

  it("still restores the position of a thread it switches to whose find is open", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-positioned";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(`Reply ${index}\n\n${"line\n\n".repeat(8)}`, { role: "assistant" }, `r-${index}`),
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
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-20"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
    });
  });
  it("shows every gap at its history boundary when message times go backwards", async () => {
    setup();
    const entries = [
      { id: "before-gap", ordinal: 1, date: "2026-09-27T12:00:00Z", text: "Earlier in history" },
      { id: "after-gap", ordinal: 9, date: "2026-09-27T11:00:00Z", text: "Later in history" },
    ].map(({ id, ordinal, date, text }) =>
      v2Item("user_message", {
        id,
        messageId: MessageId.make(id),
        ordinal,
        text,
        startedAt: DateTime.makeUnsafe(date),
        updatedAt: DateTime.makeUnsafe(date),
        createdBy: "user",
        inputIntent: "turn_start",
      }),
    );
    const onLoadGap = vi.fn(async () => {});
    await using screen = await renderElement(
      <MessagesTimeline
        {...baseProps()}
        timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: entries,
          optimisticMessages: [],
        })}
        historyControls={{
          hasMoreHistory: false,
          loading: false,
          error: null,
          onLoadEarlier: () => {},
          gaps: [
            { seamItemId: "hidden-row", ordinal: 8 },
            { seamItemId: "after-gap", ordinal: 9 },
          ],
          onLoadGap,
        }}
      />,
    );
    const buttons = await vi.waitFor(() => {
      const controls = screen.buttons("Load skipped items");
      expect(controls).toHaveLength(2);
      return controls;
    });
    const before = screen.getByText("Earlier in history", { exact: true }).element();
    const after = screen.getByText("Later in history", { exact: true }).element();
    for (const button of buttons) {
      expect(
        before.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(button.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await click(button);
    }
    expect(onLoadGap.mock.calls).toEqual([["hidden-row"], ["after-gap"]]);
  });
  it("prefetches earlier turns when scrolling up toward the top without clicking Load earlier turns", async () => {
    setup();
    const replies = Array.from({ length: 16 }, (_, index) =>
      message(
        `Turn ${index + 1}\n\n${"body line\n\n".repeat(4)}`,
        { role: index % 2 === 0 ? "user" : "assistant" },
        `auto-top-${index}`,
      ),
    );
    const onLoadEarlier = vi.fn();
    await using screen = await renderElement(
      <div style={{ height: 480, width: 720 }}>
        <MessagesTimeline
          {...baseProps()}
          routeThreadKey="environment-local:thread-auto-top"
          timelineEntries={replies}
          historyControls={{
            hasMoreHistory: true,
            loading: false,
            error: null,
            onLoadEarlier,
          }}
        />
      </div>,
    );
    const scroller = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
      expect(node).not.toBeNull();
      expect(node!.scrollTop).toBeGreaterThan(200);
      expect(screen.container.querySelector('[data-in-view="true"]')).not.toBeNull();
      return node!;
    });
    expect(onLoadEarlier).not.toHaveBeenCalled();

    // Scroll upward into the prefetch zone while staying well below the top wall.
    const nextTop = Math.max(120, Math.min(scroller.scrollTop - 300, 500));
    await act(() => {
      scroller.scrollTop = nextTop;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    });
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });
  it("prefetches a detached history gap when scrolling down toward it", async () => {
    setup();
    const entries = Array.from({ length: 16 }, (_, index) =>
      v2Item("user_message", {
        id: `gap-scroll-${index}`,
        messageId: MessageId.make(`gap-scroll-${index}`),
        ordinal: index < 12 ? index + 1 : index + 100,
        text: `Message ${index + 1}\n\n${"detail line\n\n".repeat(4)}`,
        startedAt: DateTime.makeUnsafe(new Date(Date.UTC(2026, 8, 27, 12, index, 0)).toISOString()),
        updatedAt: DateTime.makeUnsafe(new Date(Date.UTC(2026, 8, 27, 12, index, 0)).toISOString()),
        createdBy: "user",
        inputIntent: "turn_start",
      }),
    );
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: entries,
      optimisticMessages: [],
    });
    const threadKey = "environment-local:thread-auto-gap-down";
    const rememberedRowId = timelineEntries[2]!.id;
    const gapRowId = timelineEntries[12]!.id;
    rememberTimelinePosition(
      threadKey,
      { rowId: rememberedRowId, offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    const onLoadGap = vi.fn(async () => {});
    const onIsAtEndChange = vi.fn();
    const listRef = createRef<LegendListRef | null>();
    await using screen = await renderElement(
      <div style={{ height: 480, width: 720 }}>
        <MessagesTimeline
          {...baseProps()}
          listRef={listRef}
          routeThreadKey={threadKey}
          liveFollowEnabled={false}
          onIsAtEndChange={onIsAtEndChange}
          timelineEntries={timelineEntries}
          historyControls={{
            hasMoreHistory: false,
            loading: false,
            error: null,
            onLoadEarlier: () => {},
            gaps: [{ seamItemId: "gap-scroll-12", ordinal: 112 }],
            onLoadGap,
          }}
        />
      </div>,
    );
    const { scroller, gapOffset } = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
      const row = screen.container.querySelector(`[data-timeline-row-id="${rememberedRowId}"]`);
      const measuredGapOffset = listRef.current?.getState().positionByKey(gapRowId);
      expect(node).not.toBeNull();
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - node!.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.container.querySelector('[data-in-view="true"]')).not.toBeNull();
      expect(measuredGapOffset).toBeGreaterThan(node!.scrollTop + node!.clientHeight);
      return { scroller: node!, gapOffset: measuredGapOffset! };
    });
    expect(onLoadGap).not.toHaveBeenCalled();

    // Scroll once into the prefetch range before the gap seam and assert it triggers without reaching it.
    const targetTop = Math.max(scroller.scrollTop + 40, gapOffset - scroller.clientHeight - 200);
    expect(targetTop + scroller.clientHeight).toBeLessThan(gapOffset);
    await act(() => {
      scroller.scrollTop = targetTop;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      expect(onLoadGap).toHaveBeenCalledWith("gap-scroll-12");
    });
  });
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

it("renders automatic compaction as one live divider that finishes with its reason and token delta", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const prompt = fixture.visibleTurnItems[3]!;
  const assistant = fixture.visibleTurnItems[5]!;
  if (prompt.item.type !== "user_message" || assistant.item.type !== "assistant_message") {
    throw new Error("Expected streaming fixture messages");
  }
  const promptItem = prompt.item;
  const compaction = {
    ...assistant,
    item: {
      ...assistant.item,
      type: "compaction" as const,
      driver: null,
      beforeTokenCount: 899_000,
    },
  };
  const entries = (completed: boolean) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        {
          ...prompt,
          item: { ...promptItem, text: "/compact", idleCompaction: "beforeCacheExpires" },
        },
        {
          ...compaction,
          item: {
            ...compaction.item,
            status: completed ? "completed" : "running",
            afterTokenCount: completed ? 19_000 : undefined,
          },
        },
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const ui = (completed: boolean) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries(completed)}
      isWorking={!completed}
      isCompacting={!completed}
      activeTurnStartedAt={fixture.time(5)}
      latestRun={{
        runId: fixture.runId,
        status: completed ? "completed" : "running",
        startedAt: fixture.time(5),
        completedAt: completed ? fixture.time(9) : null,
      }}
    />
  );
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(ui(false), { container });
  await expect
    .element(screen.getByRole("separator", { name: "Compacting before the cache expires…" }))
    .toBeVisible();
  expect(container.textContent).not.toContain("/compact");
  expect(container.textContent).not.toContain("Thinking");
  expect(container.textContent).not.toContain("Working");
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  await screen.rerender(ui(true));
  await expect
    .element(
      screen.getByRole("separator", {
        name: "Auto-compacted before cache expiry 899K → 19K tokens",
      }),
    )
    .toBeVisible();
  expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
  expect(container.textContent).not.toContain("Compacting before");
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

it("renders lone in-progress tools on settled failed turns in WorkGroupSection", async () => {
  setup();
  const threadId = ThreadId.make("failed-lone-running-thread");
  const at = (second: number) => DateTime.makeUnsafe(`2026-09-20T12:00:0${second}.000Z`);
  const makeItem = (runId: RunId, id: string, ordinal: number, fields: Record<string, unknown>) =>
    ({
      position: ordinal,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at(ordinal),
        completedAt: at(ordinal),
        updatedAt: at(ordinal),
        ...fields,
      },
    }) as never;

  const foldedRunId = RunId.make("failed-folded-run");
  const foldedEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(foldedRunId, "prompt-1", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-1"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Check workspace",
        attachments: [],
      }),
      makeItem(foldedRunId, "cmd-before-error", 1, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "pwd",
        output: "",
      }),
      makeItem(foldedRunId, "failure-1", 2, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  const props = baseProps();
  await using screen = await renderElement(
    <MessagesTimeline
      {...props}
      timelineEntries={foldedEntries}
      latestRun={{
        runId: foldedRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(2)),
      }}
      isWorking={false}
    />,
  );
  await expect.element(screen.getByText("The provider stopped this turn.")).toBeVisible();
  expect(screen.container.querySelector('[data-work-entry-id="cmd-before-error"]')).toBeNull();

  await click(screen.button(/^Worked/));
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-work-entry-id="cmd-before-error"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("pwd");
  });

  const trailingRunId = RunId.make("failed-trailing-run");
  const trailingEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(trailingRunId, "prompt-2", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-2"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Inspect status",
        attachments: [],
      }),
      makeItem(trailingRunId, "cmd-preceding", 1, {
        type: "command_execution",
        status: "completed",
        input: "echo start",
        output: "",
        exitCode: 0,
      }),
      makeItem(trailingRunId, "reply-2", 2, {
        type: "assistant_message",
        messageId: MessageId.make("reply-2"),
        text: "Checking status.",
        streaming: false,
      }),
      makeItem(trailingRunId, "cmd-trailing-running", 3, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "git status",
        output: "",
      }),
      makeItem(trailingRunId, "failure-2", 4, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  await screen.rerender(
    <MessagesTimeline
      {...props}
      routeThreadKey={`${props.routeThreadKey}-trailing`}
      timelineEntries={trailingEntries}
      latestRun={{
        runId: trailingRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(4)),
      }}
      isWorking={false}
    />,
  );
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-work-entry-id="cmd-trailing-running"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("git status");
  });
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
      const toggle = button("Show full message");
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
      expect(buttons("Show full message")).toHaveLength(1);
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
            input: { projectId: "project-1" as never, repository: "pingdotgg/t3code", number: 1 },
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
