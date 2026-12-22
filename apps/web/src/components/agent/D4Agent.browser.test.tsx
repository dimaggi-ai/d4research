import { useRef, type ComponentProps } from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import type { Editor } from "@tiptap/core";
import { serializeEditorDoc } from "../../composer-rich-text-doc";
import { ThreadRouteView } from "../ThreadRouteView";
import { D4AgentChat, D4AgentRoute } from "./D4AgentChat";
import { expect, it, vi } from "vite-plus/test";
import { act, render, type Screen } from "../../../test/render";
import * as Option from "effect/Option";
import { D4AgentEntries, D4AgentEntry, D4AgentPanel } from "./D4Agent";
import { D4AgentSessions } from "./D4AgentSessions";
import * as Cause from "effect/Cause";
import {
  D4AgentError,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ThreadId,
  RuntimeRequestId,
  DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  type ServerProvider,
  type ModelSelection,
  type D4AgentSettings,
  type D4AgentActionRecord,
  type D4AgentState,
  type OrchestrationV2ProjectedTurnItem,
} from "@d4research/contracts";

const mocks = vi.hoisted(() => ({
  insertionText: "Timeline citation",
  insertionResult: undefined as boolean | undefined,
  turnItemsByThread: {} as Record<string, OrchestrationV2ProjectedTurnItem[]>,
  resolve: vi.fn(async () => ({
    _tag: "Success",
    value: { threadId: "agent-thread" as ThreadId },
  })),
  switchContext: vi.fn(async () => ({
    _tag: "Success",
    value: { threadId: "new-agent-thread" as ThreadId },
  })),
  newSession: vi.fn(async () => ({
    _tag: "Success",
    value: { threadId: "fresh-agent-thread" as ThreadId },
  })),
  send: vi.fn(async () => ({ _tag: "Success", value: { threadId: "agent-thread" as ThreadId } })),
  undo: vi.fn(async () => ({ _tag: "Success" })),
  closeSession: vi.fn(async () => ({ _tag: "Success" })),
  routeProjectId: undefined as ProjectId | undefined,
  projects: [] as Array<{ id: ProjectId; title: string; environmentId: EnvironmentId }>,
  projectContexts: {} as D4AgentSettings["projectContexts"],
  refresh: vi.fn(),
  threadShells: vi.fn(),
  stateQuery: vi.fn(),
  detail: null as D4AgentActionRecord | null,
  identityMissing: false,
  identityPending: false,
  routeShellMissing: false,
  route: {} as { environmentId?: string; threadId?: string },
  visitedAt: null as string | null,
  shellCreatedAt: undefined as string | undefined,
  stateUnavailable: false,
  statePending: false,
  nativeRoute: vi.fn(),
  providers: [] as ServerProvider[],
  modelSelection: null as ModelSelection | null,
  taskModelSelection: null as ModelSelection | null,
  updateSettings: vi.fn(async () => ({ _tag: "Success" })),
  running: false,
  interrupt: vi.fn(async () => ({ _tag: "Success", value: undefined })),
  respondToApproval: vi.fn(async (_input: unknown) => ({ _tag: "Success", value: undefined })),
  pendingRequests: null as null | {
    approvals: ReadonlyArray<{
      requestId: string;
      requestKind: "command";
      createdAt: string;
      detail: string;
      responseCapability: "live";
    }>;
    userInputs: ReadonlyArray<never>;
  },
  allowed: true,
  enabled: true,
  configLoaded: true,
  environmentEnabled: true,
  connectionPhase: "connected",
  monitorEnabled: true,
  threads: [] as Array<{
    id: ThreadId;
    projectId: ProjectId;
    title: string;
    environmentId: EnvironmentId;
    archivedAt: null;
    deletedAt: null;
    source: { agentMonitor: { attentionRequired: boolean; classification: string } };
  }>,
  navigate: vi.fn(async () => undefined),
  stateListeners: new Set<() => void>(),
  stateValue: null as D4AgentState | null,
  // Nia's panel is compiler-memoized; like the real atom, a state change must notify readers.
  get state() {
    return this.stateValue;
  },
  set state(value) {
    this.stateValue = value;
    for (const listener of this.stateListeners) listener();
  },
}));
vi.mock("@d4research/client-runtime/state/server", async (importOriginal) => {
  const Effect = await import("effect/Effect");
  return {
    ...(await importOriginal<object>()),
    waitForD4AgentThreadShell: () => Effect.succeed(true),
  };
});
vi.mock("../../state/threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/threads")>()),
  environmentThreadShells: { threadShellAtom: () => "shell" },
  environmentThreadDetails: {
    pendingRequestsAtom: () => "pending-requests",
    assistantMessageTextAtom: () => "assistant-text",
  },
  threadEnvironment: {
    ...(await importOriginal<typeof import("../../state/threads")>()).threadEnvironment,
    interruptTurn: { kind: "interrupt" },
    respondToApproval: { kind: "respond-approval" },
  },
  useEnvironmentThread: () => ({ data: Option.none() }),
}));
vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.interrupt,
}));
vi.mock("../../lib/attachmentUploadQueue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/attachmentUploadQueue")>()),
  useAttachmentUploadStore: (selector: (store: { uploadsByImageId: object }) => unknown) =>
    selector({ uploadsByImageId: {} }),
  startAttachmentUpload: vi.fn(),
  retryAttachmentUpload: vi.fn(),
  releaseDraftAttachments: vi.fn(),
  awaitAttachmentUploads: async () => undefined,
  getUploadedAttachments: ({
    images,
  }: {
    images: Array<{ id: string; type: string; name: string; mimeType: string; sizeBytes: number }>;
  }) =>
    images.map(({ id, type, name, mimeType, sizeBytes }) => ({
      id,
      type,
      name,
      mimeType,
      sizeBytes,
    })),
}));
vi.mock("../../assets/assetUrls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../assets/assetUrls")>()),
  useAssetUrlState: vi.fn(),
  useAssetUrlRefresh: vi.fn(),
  resolveAssetUrl: vi.fn(),
  useAssetUrl: (environmentId: string, asset: { attachmentId: string }) =>
    `/${environmentId}/attachments/${asset.attachmentId}`,
}));
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  updateClientSettings: vi.fn(async () => undefined),
  getClientSettings: vi.fn(),
  ensureClientSettingsHydrated: vi.fn(),
  isClientSettingsHydrated: () => true,
  useClientSettingsHydrated: () => true,
  useEnvironmentSettings: () => ({ ...DEFAULT_CLIENT_SETTINGS, ...DEFAULT_SERVER_SETTINGS }),
  useEnvironmentIdentificationMode: () => "none",
  useMergedSettings: (settings: object) => ({ ...DEFAULT_CLIENT_SETTINGS, ...settings }),
  useClientSettings: (selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS,
  useUpdateClientSettings: () => vi.fn(),
  useUpdateEnvironmentSettings: () => vi.fn(),
  useEnvironmentModelPreferences: () => ({ favorites: [], hiddenModels: [] }),
  useToggleEnvironmentModelFavorite: () => vi.fn(),
}));
vi.mock("../../rpc/atomRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../rpc/atomRegistry")>()),
  appAtomRegistry: { get: () => [] },
}));
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAtomValue: (value: string) =>
    value === "keybindings"
      ? []
      : value === "config"
        ? mocks.configLoaded
          ? {
              environment: {
                capabilities: {
                  attachmentUploads: true,
                  fileAttachments: { maxUploadBytes: 10000000 },
                },
              },
              settings: {
                ...DEFAULT_SERVER_SETTINGS,
                d4Agent: {
                  ...DEFAULT_SERVER_SETTINGS.d4Agent,
                  enabled: mocks.enabled,
                  modelSelection: mocks.modelSelection,
                  taskModelSelection: mocks.taskModelSelection,
                  projectContexts: mocks.projectContexts,
                },
                agentMonitor: { enabled: mocks.monitorEnabled },
              },
            }
          : null
        : value === "pending-requests"
          ? mocks.pendingRequests
          : value === "assistant-text"
            ? null
            : mocks.allowed,
}));
vi.mock("../../state/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/server")>()),
  primaryServerEnvironmentThemesAtom: (await import("effect/reactivity")).Atom.make([]),
  environmentServerConfigsAtom: vi.fn(),
  EMPTY_SERVER_PROVIDERS: [],
  primaryServerKeybindingsAtom: "keybindings",
  primaryServerConfigAtom: "config",
  serverEnvironment: {
    updateSettings: { permissionAtom: () => "permission", kind: "settings" },
    configValueAtom: () => "config",
    d4AgentState: () => "state",
    d4AgentIdentity: () => "identity",
    d4AgentAction: () => "detail",
    ensureD4AgentThread: { permissionAtom: () => "permission" },
    sendD4AgentMessage: { permissionAtom: () => "permission", kind: "send" },
    undoD4AgentArchive: { permissionAtom: () => "permission", kind: "undo-archive" },
    closeD4AgentSession: { permissionAtom: () => "permission", kind: "close-session" },
    newD4AgentSession: { permissionAtom: () => "permission", kind: "new-session" },
    switchD4AgentContext: { permissionAtom: () => "permission", kind: "switch" },
    resolveD4AgentAction: { permissionAtom: () => "permission" },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { kind?: string }) =>
    command.kind === "settings"
      ? mocks.updateSettings
      : command.kind === "undo-archive"
        ? mocks.undo
        : command.kind === "send"
          ? mocks.send
          : command.kind === "close-session"
            ? mocks.closeSession
            : command.kind === "switch"
              ? mocks.switchContext
              : command.kind === "new-session"
                ? mocks.newSession
                : command.kind === "respond-approval"
                  ? mocks.respondToApproval
                  : mocks.resolve,
}));
vi.mock("../../state/query", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    formatEnvironmentQueryError: vi.fn(),
    useEnvironmentQuerySelector: (
      _atom: unknown,
      select: (result: ReturnType<typeof AsyncResult.initial>) => unknown,
    ) => select(AsyncResult.initial()),
    useEnvironmentQuery: (atom: string | null) => ({
      data:
        atom === "identity"
          ? mocks.identityMissing
            ? null
            : {
                threadId: mocks.state?.threadId,
                projectId: mocks.state?.projectId,
                latestNoticeAt: mocks.state?.transcript?.at(-1)?.createdAt,
              }
          : atom === "detail"
            ? mocks.detail
            : atom
              ? mocks.state
              : null,
      refresh: mocks.refresh,
      isPending: atom === "identity" && mocks.identityPending,
      isSuccess: true,
      error: null,
    }),
  };
});
vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useServerConfigs: () => new Map(),
  useEnvironmentSupportsServerBrowser: vi.fn(),
  readEnvironmentSupportsServerBrowser: vi.fn(),
  useEnvironmentThreadRefs: () => [],
  useAnyEnvironmentHiding: () => false,
  useThreadRefs: () => [],
  useAssistantMessageText: () => null,
  useThreadHistory: () => ({ hasMoreHistory: false }),
  useQuietThreadShell: (ref: unknown) =>
    !ref || mocks.routeShellMissing
      ? null
      : {
          title: "Thread",
          projectId: mocks.routeProjectId ?? mocks.state?.projectId,
          runtime: mocks.running ? { status: "running" } : null,
          createdAt: mocks.shellCreatedAt,
        },
  useThreadShell: () =>
    mocks.routeShellMissing
      ? null
      : {
          projectId: mocks.routeProjectId ?? mocks.state?.projectId,
          runtime: mocks.running ? { status: "running" } : null,
          hasPendingApprovals: mocks.pendingRequests !== null,
          createdAt: mocks.shellCreatedAt,
          lastVisitedAt: mocks.visitedAt,
        },
  useProjects: () => mocks.projects,
  readProjects: () => mocks.projects,
  readThreadShell: (ref: { threadId: string }) =>
    mocks.threads.find((thread) => thread.id === ref.threadId) ?? null,
  readThreadShells: () => mocks.threads,
  readProject: (ref: { projectId: string } | null) =>
    mocks.projects.find((project) => project.id === ref?.projectId) ?? null,
  useProject: (ref: { projectId: string } | null) =>
    mocks.projects.find((project) => project.id === ref?.projectId) ?? null,
  useThreadShells: () => {
    mocks.threadShells();
    return mocks.threads;
  },
}));
vi.mock("./useD4AgentState", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useD4AgentState: (_environmentId: EnvironmentId, enabled = true) => {
      mocks.stateQuery(enabled);
      const state = useSyncExternalStore(
        (listener) => {
          mocks.stateListeners.add(listener);
          return () => mocks.stateListeners.delete(listener);
        },
        () => mocks.state,
      );
      return {
        data: enabled && !mocks.statePending && !mocks.stateUnavailable ? state : null,
        refresh: mocks.refresh,
        isPending: mocks.statePending,
        error: null,
      };
    },
  };
});
vi.mock("../ui/sidebar", () => ({
  useSidebarVisibility: () => true,
  SidebarInset: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SidebarMenu: ({ children }: { children: React.ReactNode }) => <ul>{children}</ul>,
  SidebarMenuItem: ({ children }: { children: React.ReactNode }) => <li>{children}</li>,
  SidebarMenuButton: ({
    children,
    isActive,
    ...props
  }: React.ComponentProps<"button"> & { isActive?: boolean }) => (
    <button data-active={isActive} {...props}>
      {children}
    </button>
  ),
}));
vi.mock("../ChatView", () => ({
  default: (props: ComponentProps<typeof import("../ChatView").default>) => (
    <ProjectedChatView {...props} />
  ),
}));
vi.mock("../../assets/longLivedAssetUrls", () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: "about:blank",
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));
vi.mock("../ChatMarkdown", () => ({
  MarkdownCodeBlockFrame: vi.fn(),
  default: ({ text }: { text: string }) => <div className="chat-markdown">{text}</div>,
}));
vi.mock("../chat/ProviderModelPicker", () => ({
  ProviderModelPicker: ({
    triggerAriaLabel,
    onInstanceModelChange,
  }: {
    triggerAriaLabel?: string;
    onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  }) => (
    <button
      aria-label={triggerAriaLabel}
      onClick={() =>
        onInstanceModelChange(ProviderInstanceId.make("worker-explicit"), "worker-model")
      }
    >
      {triggerAriaLabel}
    </button>
  ),
}));
vi.mock("../ChatView.logic", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ChatView.logic")>()),
  resolveDraftPromotionNavigationTarget: () => null,
  threadHasStarted: () => false,
}));
vi.mock("../chat/draftHeroTransition", () => ({
  waitForDraftHeroTransition: async () => undefined,
}));
vi.mock("./NiaRoutines", () => ({ NiaRoutines: () => null, NiaTasksSheet: () => null }));
vi.mock("../../composerDraftStore", async () => ({
  composerFileNeedsReattach: vi.fn(),
  DraftId: (await import("effect/Schema")).String.pipe(
    (await import("effect/Schema")).brand("DraftId"),
  ),
  useComposerDraftStore: (
    selector: (store: { setProviderModelOptions: ReturnType<typeof vi.fn> }) => unknown,
  ) => {
    if (mocks.providers.length) return selector({ setProviderModelOptions: vi.fn() });
    mocks.nativeRoute();
    throw new Error("Archived agent route reached native draft/missing guard");
  },
  finalizePromotedDraftThreadByRef: vi.fn(),
  markPromotedDraftThreadByRef: vi.fn(),
  useBackgroundDraftSubmissionPending: () => false,
  clearComposerDraftsEnvironment: vi.fn(),
}));
vi.mock("../../sidebarPendingFileDropStore", () => ({ useSidebarPendingFileDropStore: {} }));
vi.mock("../../state/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/shell")>()),
  environmentSnapshotAtom: vi.fn(),
  useEnvironmentShellStatus: () => "live",
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: vi.fn(),
  readPrimaryEnvironmentId: () => environmentId,
  useEnvironmentIdentities: () => [],
  usePrimaryEnvironment: () => null,
  useEnvironmentProviders: () => new Map([[environmentId, mocks.providers]]),
  useEnvironment: () => ({ connection: { phase: mocks.connectionPhase } }),
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "test-environment",
        label: "Local",
        entry: { enabled: mocks.environmentEnabled },
      },
    ],
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    params,
  }: {
    children: React.ReactNode;
    params?: { environmentId: string; threadId: string };
  }) => (
    <a href={params ? `/${params.environmentId}/${params.threadId}` : "/settings/general"}>
      {children}
    </a>
  ),
  useNavigate: () => mocks.navigate,
  useLocation: () => ({ pathname: "/test-environment" }),
  useParams: ({ select }: { select: (params: typeof mocks.route) => unknown }) =>
    select(mocks.route),
}));
function ProjectedChatView({
  environmentId,
  threadId,
  header,
  composer,
  composerHandle,
  mapTimelineItems,
}: ComponentProps<typeof import("../ChatView").default>) {
  const listRef = useRef<LegendListRef | null>(null);
  return (
    <>
      {typeof header === "function" ? header() : header}
      <button
        aria-label="Insert timeline citation"
        onClick={() => {
          mocks.insertionResult = composerHandle?.current?.insertTextAtEnd(mocks.insertionText);
        }}
      >
        Insert timeline citation
      </button>
      <div style={{ height: 500, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
            visibleTurnItems:
              mapTimelineItems?.(mocks.turnItemsByThread[threadId] ?? []) ??
              mocks.turnItemsByThread[threadId] ??
              [],
            optimisticMessages: [],
          })}
          isWorking={mocks.running}
          listRef={listRef}
          latestRun={null}
          turnDiffSummaries={[]}
          runs={[]}
          routeThreadKey={`${environmentId}:${threadId}`}
          onOpenTurnDiff={() => {}}
          onOpenThread={() => {}}
          onForkFromRun={async () => {}}
          supportsConversationRollback={false}
          onRevertToTurnCount={() => {}}
          isRevertingCheckpoint={false}
          onImageExpand={() => {}}
          activeThreadEnvironmentId={environmentId}
          markdownCwd={undefined}
          resolvedTheme="light"
          timestampFormat="locale"
          workspaceRoot={undefined}
          anchorMessageId={null}
          onAnchorReady={() => {}}
          onAnchorSizeChanged={() => {}}
          contentInsetEndAdjustment={0}
          liveFollowEnabled
          onIsAtEndChange={() => {}}
          canOperateThread={mocks.allowed}
          pendingApprovals={(mocks.pendingRequests?.approvals ?? []).map((approval) => ({
            ...approval,
            requestId: RuntimeRequestId.make(approval.requestId),
          }))}
          onRespondToApproval={async (requestId, decision) =>
            mocks.respondToApproval({ environmentId, input: { threadId, requestId, decision } })
          }
        />
      </div>
      {composer}
    </>
  );
}

function projectedReply(text: string): OrchestrationV2ProjectedTurnItem[] {
  const fixture = makeStreamingTimelineFixture(text);
  return [fixture.visibleTurnItems[5]!];
}

function niaEditor() {
  const input = container.querySelector<HTMLElement & { editor: Editor }>(
    '[data-testid="composer-editor"][aria-label="Message Nia"]',
  );
  if (!input) throw new Error("Nia editor is missing");
  return input;
}
function writeNiaDraft(text: string) {
  niaEditor().editor.commands.setContent({
    type: "doc",
    content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
  });
}
function niaDraftText() {
  return serializeEditorDoc(niaEditor().editor.state.doc).value;
}
function niaSubmit() {
  const button = container.querySelector<HTMLButtonElement>(
    '[data-chat-composer-actions="right"] button[type="submit"]',
  );
  if (!button) throw new Error("Nia submit button is missing");
  return button;
}
let screen: Screen;
let container: HTMLDivElement;
const environmentId = EnvironmentId.make("test-environment");
const threadId = ThreadId.make("agent-thread");
// Tests share one fixture and helpers read `container`, so each test acquires it first.
async function setupNia() {
  mocks.insertionText = "Timeline citation";
  mocks.insertionResult = undefined;
  mocks.turnItemsByThread = {};
  mocks.resolve.mockClear();
  mocks.connectionPhase = "connected";
  mocks.send.mockClear();
  mocks.undo.mockClear();
  mocks.switchContext.mockClear();
  mocks.newSession.mockClear();
  mocks.closeSession.mockClear();
  mocks.projects = [];
  mocks.projectContexts = {};
  mocks.routeProjectId = undefined;
  mocks.refresh.mockClear();
  mocks.threadShells.mockClear();
  mocks.stateQuery.mockClear();
  mocks.detail = null;
  mocks.identityMissing = false;
  mocks.identityPending = false;
  mocks.routeShellMissing = false;
  mocks.route = {};
  mocks.visitedAt = null;
  mocks.shellCreatedAt = undefined;
  mocks.stateUnavailable = false;
  mocks.statePending = false;
  mocks.nativeRoute.mockClear();
  mocks.providers = [];
  mocks.modelSelection = null;
  mocks.taskModelSelection = null;
  mocks.updateSettings.mockClear();
  mocks.running = false;
  mocks.interrupt.mockClear();
  mocks.respondToApproval.mockClear();
  mocks.pendingRequests = null;
  mocks.allowed = true;
  mocks.enabled = true;
  mocks.configLoaded = true;
  mocks.environmentEnabled = true;
  mocks.monitorEnabled = true;
  mocks.threads = [];
  mocks.navigate.mockClear();
  mocks.state = {
    brainContext: "Global",
    contextChangedAt: null,
    sessionChangeReason: null,
    ctoAskInFlight: false,
    brainIndexes: [],
    threadId,
    projectId: null,
    modelAvailable: false,
    unavailableReason: "model-unavailable",
    actionLog: [],
    systemHealth: [],
    usage: [],
  };
  screen = await render(null, { router: false });
  container = screen.container as HTMLDivElement;
  return screen;
}
it("updates one inline waiting message and removes it when all threads are addressed", async () => {
  await using _nia = await setupNia();
  const first = {
    threadId: ThreadId.make("disk"),
    title: "Fix Data Disk Errors",
    completedAt: "2026-10-26T12:30:00.000Z",
  };
  const second = { ...first, threadId: ThreadId.make("speed"), title: "Speed up the d4 app" };
  const update = async (waitingThreads: NonNullable<D4AgentState["waitingThreads"]>) => {
    mocks.state = { ...mocks.state!, waitingThreads };
    await screen.rerender(
      <ThreadRouteView target={{ kind: "server", threadRef: { environmentId, threadId } }} />,
    );
  };
  await update([first, second]);
  await vi.waitFor(() =>
    expect(container.querySelector(".chat-markdown")?.textContent).toContain("Waiting on you"),
  );
  expect(container.querySelectorAll(".chat-markdown")).toHaveLength(1);
  expect(container.textContent).toContain(
    `[Fix Data Disk Errors](t3-thread://v2/${environmentId}/disk)`,
  );
  expect(container.textContent).not.toContain("Synthetic");
  await update([second]);
  expect(container.textContent).not.toContain(first.title);
  expect(container.textContent).toContain(second.title);
  await update([]);
  expect(container.textContent).not.toContain("Waiting on you");
  expect(container.textContent).not.toContain(second.title);
});

it("shows an unavailable model without sending a request or selecting a fallback", async () => {
  await using _nia = await setupNia();
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).toContain("The selected model is unavailable.");
  expect(mocks.resolve).not.toHaveBeenCalled();
});
it("shows the full message, why and effect, and a live Send without a review step", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "action-1",
        type: "send",
        targetId: "target-thread",
        preview: "Run the focused regression tests.",
        note: {
          why: "The System thread stalled on a failing test.",
          effect: "Sends one prompt to target-thread, which runs with full access.",
        },
        status: "pending",
        createdAt: "2026-10-24T12:00:00.000Z",
        resolvedAt: null,
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).toContain("target-thread");
  expect(container.textContent).toContain("Run the focused regression tests.");
  const approve = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Send",
  )!;
  expect(approve.disabled).toBe(true);
  mocks.detail = {
    context: "Global",
    sessionId: threadId,
    id: "action-1",
    action: {
      type: "send",
      threadId: ThreadId.make("target-thread"),
      text: "Run the focused regression tests. Full text.",
    },
    status: "pending",
    createdAt: "2026-10-24T12:00:00.000Z",
    resolvedAt: null,
  };
  // The details query resolves on the next mount; the compiler memoizes an identical re-render.
  await screen.rerender(
    <D4AgentPanel key="loaded" environmentId={environmentId} threadId={threadId} />,
  );
  const send = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Send",
  )!;
  expect(container.textContent).toContain("Run the focused regression tests. Full text.");
  expect(container.textContent).toContain("The System thread stalled on a failing test.");
  expect(container.textContent).toContain("which runs with full access.");
  expect(container.textContent).not.toContain("Review action");
  expect(send.disabled).toBe(false);
  await act(async () => send.click());
  expect(mocks.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { actionId: "action-1", decision: "approve" },
  });
  expect(mocks.refresh).toHaveBeenCalledOnce();
});
it("keeps the decision buttons in view above a long task description", async () => {
  await using _nia = await setupNia();
  const longPrompt = Array.from({ length: 120 }, (_, line) => `Step ${line + 1} of the task.`).join(
    "\n",
  );
  mocks.detail = {
    context: "Global",
    sessionId: threadId,
    id: "long-research",
    action: {
      type: "research",
      projectId: ProjectId.make("project"),
      pipelineId: "default",
      text: longPrompt,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "chosen" },
    },
    note: {
      why: "The service crashed after the config change.",
      effect: "Restarts caddy-auth.service on the desktop.",
    },
    status: "pending",
    createdAt: "2026-10-27T12:00:00.000Z",
    resolvedAt: null,
  };
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "long-research",
        type: "research",
        targetId: "project",
        preview: longPrompt.slice(0, 256),
        note: mocks.detail.note!,
        status: "pending",
        createdAt: "2026-10-27T12:00:00.000Z",
        resolvedAt: null,
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  const banner = container.querySelector<HTMLElement>('section[aria-label="Waiting for you"]')!;
  // Browser tests load no Tailwind, so cap the banner the way its max-h class does on a phone.
  Object.assign(banner.style, { maxHeight: "320px", overflowY: "auto" });
  const buttons = [...banner.querySelectorAll("button")];
  const approve = buttons.find((button) => button.textContent === "Create thread")!;
  const deny = buttons.find((button) => button.textContent === "Deny")!;
  expect(banner.textContent).toContain("Step 120 of the task.");
  expect(banner.textContent).toContain("Restarts caddy-auth.service on the desktop.");
  expect(banner.scrollHeight).toBeGreaterThan(banner.clientHeight);
  expect(banner.scrollTop).toBe(0);
  for (const button of [approve, deny])
    expect(button.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      banner.getBoundingClientRect().bottom,
    );
  expect(approve.disabled).toBe(false);
});
it("archives a thread from one card and restores it with Undo archive", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-27T12:00:00.000Z";
  mocks.detail = {
    context: "Global",
    sessionId: threadId,
    id: "archive-1",
    action: { type: "archive", threadId: ThreadId.make("target-thread") },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "archive-1",
        type: "archive",
        targetId: "target-thread",
        preview: "",
        status: "pending",
        createdAt,
        resolvedAt: null,
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Archive")!
      .click(),
  );
  expect(mocks.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { actionId: "archive-1", decision: "approve" },
  });
  mocks.state = {
    ...mocks.state!,
    actionLog: [{ ...mocks.state!.actionLog[0]!, status: "executed", resolvedAt: createdAt }],
  };
  await screen.rerender(
    <D4AgentPanel key="archived" environmentId={environmentId} threadId={threadId} />,
  );
  await act(async () =>
    container.querySelector<HTMLDetailsElement>("details")!.setAttribute("open", ""),
  );
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Undo archive")!
      .click(),
  );
  expect(mocks.undo).toHaveBeenCalledWith({ environmentId, input: { actionId: "archive-1" } });
});
it("keeps action approval unavailable for a client without operate permission", async () => {
  await using _nia = await setupNia();
  mocks.allowed = false;
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "action-2",
        type: "interrupt",
        targetId: "target-thread",
        preview: "interrupt",
        status: "pending",
        createdAt: "2026-10-24T12:00:00.000Z",
        resolvedAt: null,
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  const approve = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Approve",
  )!;
  await act(async () => approve.click());
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it("scopes Nia selection to its environment and clears the unread dot on visit", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    transcript: [
      {
        id: "report:complete",
        role: "system",
        context: "Global",
        text: "Ready",
        createdAt: "2026-09-04T00:00:08.000Z",
        links: [],
      },
    ],
  };
  const renderEntry = () =>
    screen.rerender(<D4AgentEntry environmentId={environmentId} label={null} />);
  mocks.route = { environmentId: "another", threadId };
  await renderEntry();
  expect(mocks.stateQuery).not.toHaveBeenCalledWith(true);
  expect(container.querySelector('[aria-current="page"]')).toBeNull();
  expect(container.querySelector('[aria-label="Unread messages"]')).not.toBeNull();
  mocks.route = { environmentId, threadId };
  await renderEntry();
  expect(container.querySelector('[aria-current="page"][data-active="true"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Unread messages"]')).toBeNull();
  mocks.visitedAt = "2026-09-04T00:00:09.000Z";
  mocks.route = {};
  await renderEntry();
  expect(container.querySelector('[aria-label="Unread messages"]')).toBeNull();
});

it("opens the existing agent thread for a client without operate permission", async () => {
  await using _nia = await setupNia();
  mocks.allowed = false;
  await screen.rerender(<D4AgentEntry environmentId={environmentId} label={null} />);
  await act(async () => container.querySelector("button")!.click());
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId, threadId },
  });
  expect(mocks.resolve).not.toHaveBeenCalled();
});
it("removes Nia from the sidebar when agent chat is disabled", async () => {
  await using _nia = await setupNia();
  mocks.enabled = false;
  await screen.rerender(<D4AgentEntry environmentId={environmentId} label={null} />);
  expect(container.querySelector("button")).toBeNull();
  expect(container.textContent).toBe("");
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it("does not show Nia before the environment configuration is available", async () => {
  await using _nia = await setupNia();
  mocks.configLoaded = false;
  await screen.rerender(<D4AgentEntry environmentId={environmentId} label="MacBook" />);
  expect(container.querySelector("button")).toBeNull();
  expect(container.textContent).toBe("");
});

it("removes Nia when its saved connection is disabled and restores it on re-enable", async () => {
  await using _nia = await setupNia();
  await screen.rerender(<D4AgentEntries />);
  expect(container.textContent).toContain("Nia");
  mocks.environmentEnabled = false;
  await screen.rerender(<D4AgentEntries />);
  expect(container.textContent).not.toContain("Nia");
  mocks.environmentEnabled = true;
  await screen.rerender(<D4AgentEntries />);
  expect(container.textContent).toContain("Nia");
});

it("waits for a connection before opening Nia with cached configuration", async () => {
  await using _nia = await setupNia();
  mocks.state = { ...mocks.state!, threadId: null, projectId: null };
  mocks.connectionPhase = "connecting";
  await screen.rerender(<D4AgentEntry environmentId={environmentId} label={null} />);
  await act(async () => container.querySelector("button")!.click());
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();

  mocks.connectionPhase = "connected";
  await screen.rerender(<D4AgentEntry environmentId={environmentId} label={null} />);
  await act(async () => container.querySelector("button")!.click());
  expect(mocks.resolve).toHaveBeenCalledOnce();
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId, threadId },
  });
});

it("waits for configuration before allowing the first pinned-entry click", async () => {
  await using _nia = await setupNia();
  mocks.configLoaded = false;
  await screen.rerender(<D4AgentEntry environmentId={environmentId} label={null} />);
  const pending = container.querySelector("button")!;
  expect(pending).toBeNull();
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.resolve).not.toHaveBeenCalled();
  mocks.configLoaded = true;
  await screen.rerender(<D4AgentEntry environmentId={environmentId} label={null} />);
  const loaded = container.querySelector("button")!;
  expect(loaded.disabled).toBe(false);
  await act(async () => loaded.click());
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId, threadId },
  });
  expect(mocks.resolve).toHaveBeenCalledWith({ environmentId, input: {} });
});

it("keeps ordinary threads free of agent-state and thread-shell subscriptions", async () => {
  await using _nia = await setupNia();
  await screen.rerender(
    <D4AgentPanel environmentId={environmentId} threadId={ThreadId.make("ordinary-thread")} />,
  );
  expect(mocks.stateQuery).not.toHaveBeenCalled();
  expect(mocks.threadShells).not.toHaveBeenCalled();
  expect(container.textContent).toBe("");
});
it("keeps pending approvals older than the latest twenty actions accessible", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    actionLog: Array.from({ length: 25 }, (_, index) => ({
      id: `action-${index}`,
      type: "interrupt" as const,
      targetId: `target-${index}`,
      preview: "interrupt",
      status: "pending" as const,
      createdAt: "2026-10-24T12:00:00.000Z",
      resolvedAt: null,
    })),
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(
    [...container.querySelectorAll("button")].filter((button) => button.textContent === "Approve"),
  ).toHaveLength(25);
  expect(container.textContent).toContain("target-24");
});

it("loads full details for a completed automatic action only when reviewed", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "completed-1",
        type: "send",
        targetId: "target-completed",
        preview: "Short preview",
        status: "executed",
        createdAt: "2026-10-24T12:00:00.000Z",
        resolvedAt: "2026-10-24T12:00:01.000Z",
      },
    ],
  };
  mocks.detail = {
    context: "Global",
    sessionId: threadId,
    id: "completed-1",
    action: {
      type: "send",
      threadId: ThreadId.make("target-completed"),
      text: "Complete automatic message beyond the truncated preview.",
    },
    status: "executed",
    createdAt: "2026-10-24T12:00:00.000Z",
    resolvedAt: "2026-10-24T12:00:01.000Z",
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  await act(async () => container.querySelector("summary")!.click());
  expect(container.textContent).toContain("target-completed");
  expect(container.textContent).not.toContain("Complete automatic message");
  const review = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Review action",
  )!;
  await act(async () => review.click());
  expect(container.textContent).toContain(
    "Complete automatic message beyond the truncated preview.",
  );
  expect(
    [...container.querySelectorAll("button")].some((button) => button.textContent === "Approve"),
  ).toBe(false);
});

it("keeps monitor reports and session banners out of the chat header", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    brainContext: "YB",
    modelAvailable: true,
    sessionChangeReason: "context",
    ctoAskInFlight: true,
  };
  mocks.threads = [
    {
      id: ThreadId.make("stuck-thread"),
      projectId: ProjectId.make("yb-project"),
      title: "Stuck report",
      environmentId,
      archivedAt: null,
      deletedAt: null,
      source: { agentMonitor: { attentionRequired: true, classification: "wedged" } },
    },
  ];
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).not.toContain("Stuck report");
  expect(container.textContent).not.toContain("need attention");
  expect(container.textContent).not.toContain("New session.");
  expect(container.querySelector('[aria-label="Waiting for you"]')).toBeNull();
});
it("shows the complete CTO request and persisted result when reviewed", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "cto-result",
        type: "cto-ask",
        targetId: "YB",
        preview: "Review request",
        status: "executed",
        createdAt: "2026-10-24T00:00:00.000Z",
        resolvedAt: "2026-10-24T00:00:01.000Z",
      },
    ],
  };
  mocks.detail = {
    id: "cto-result",
    context: "YB",
    sessionId: threadId,
    action: { type: "cto-ask", context: "YB", text: "Review complete context request" },
    result: { answer: "Persisted CTO answer" },
    status: "executed",
    createdAt: "2026-10-24T00:00:00.000Z",
    resolvedAt: "2026-10-24T00:00:01.000Z",
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  await act(async () => container.querySelector("summary")!.click());
  const review = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Review action",
  )!;
  await act(async () => review.click());
  expect(container.textContent).toContain("Review complete context request");
  expect(container.textContent).toContain("Persisted CTO answer");
});

it("refreshes an open CTO result after completion without collapsing its details", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  mocks.state = {
    ...mocks.state!,
    brainContext: "Dimaggi",
    ctoAskInFlight: true,
    actionLog: [
      {
        id: "slow-cto",
        type: "cto-ask",
        targetId: "Dimaggi",
        preview: "Review slow question",
        status: "executed",
        createdAt,
        resolvedAt: createdAt,
      },
    ],
  };
  mocks.detail = {
    id: "slow-cto",
    context: "Dimaggi",
    sessionId: threadId,
    action: { type: "cto-ask", context: "Dimaggi", text: "Review slow question" },
    status: "executed",
    createdAt,
    resolvedAt: createdAt,
    result: "Asked, answer will be posted.",
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  await act(async () => container.querySelector("summary")!.click());
  const review = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Review action",
  )!;
  await act(async () => review.click());
  expect(container.textContent).toContain("Asked, answer will be posted.");
  mocks.refresh.mockClear();
  const completedAt = "2026-10-24T12:00:20.000Z";
  mocks.state = {
    ...mocks.state!,
    ctoAskInFlight: false,
    actionLog: mocks.state!.actionLog.map((record) => ({ ...record, resolvedAt: completedAt })),
  };
  mocks.detail = {
    ...mocks.detail!,
    resolvedAt: completedAt,
    result: "Action log only: First line\nSecond line",
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Hide action details");
  expect(container.textContent).toContain("Action log only: First line\nSecond line");
  expect(container.textContent).not.toContain("First line\\nSecond line");
  expect(container.textContent).toContain("Review slow question");
});

it("renders the selected Nia thread's projected history instead of the side transcript", async () => {
  await using _nia = await setupNia();
  const oldThreadId = ThreadId.make("old-global-session");
  mocks.state = {
    ...mocks.state!,
    brainContext: "YB",
    chatThreadIds: [oldThreadId, threadId],
    transcript: [
      {
        id: "stale",
        role: "assistant",
        context: "Global",
        text: "Stale side transcript",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
      {
        id: "earlier",
        role: "user",
        context: "YB",
        text: "Asked in an earlier YB session",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
    ],
  };
  mocks.shellCreatedAt = "2026-10-25T00:00:00.000Z";
  mocks.turnItemsByThread[oldThreadId] = projectedReply("Global projected history");
  mocks.turnItemsByThread[threadId] = projectedReply("YB projected history");
  await screen.rerender(
    <D4AgentRoute environmentId={environmentId} threadId={oldThreadId}>
      <p>Native route fallback</p>
    </D4AgentRoute>,
  );
  expect(container.textContent).toContain("Global projected history");
  expect(container.textContent).not.toContain("YB projected history");
  expect(container.textContent).not.toContain("Stale side transcript");
  expect(container.textContent).not.toContain("Asked in an earlier YB session");
  expect(container.textContent).not.toContain("Native route fallback");
  await screen.rerender(
    <D4AgentRoute environmentId={environmentId} threadId={threadId}>
      <p>Native route fallback</p>
    </D4AgentRoute>,
  );
  // The active session continues its context's earlier sessions, oldest first.
  await vi.waitFor(() =>
    expect(container.textContent).toMatch(
      /Asked in an earlier YB session[\s\S]*YB projected history/,
    ),
  );
  expect(container.textContent).not.toContain("Stale side transcript");
  expect(container.textContent).not.toContain("Global projected history");
  expect(mocks.send).not.toHaveBeenCalled();
});

it.each(["Global", "YB"] as const)(
  "follows an active Nia session rotation into %s",
  async (context) => {
    await using _nia = await setupNia();
    const nextThreadId = ThreadId.make("rotated-session");
    mocks.turnItemsByThread[threadId] = projectedReply("Original active history");
    mocks.turnItemsByThread[nextThreadId] = projectedReply("Rotated active history");
    await screen.rerender(
      <D4AgentChat
        environmentId={environmentId}
        threadId={threadId}
        state={mocks.state!}
        refresh={mocks.refresh}
      />,
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Original active history"));
    mocks.state = { ...mocks.state!, threadId: nextThreadId, brainContext: context };
    await screen.rerender(
      <D4AgentChat
        environmentId={environmentId}
        threadId={threadId}
        state={mocks.state!}
        refresh={mocks.refresh}
      />,
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Rotated active history"));
    expect(container.textContent).not.toContain("Original active history");
  },
);

it("keeps an explicitly viewed archived session through passive rotation and follows its next send", async () => {
  await using _nia = await setupNia();
  const archivedThreadId = ThreadId.make("viewed-archive");
  const nextThreadId = ThreadId.make("rotated-active");
  mocks.turnItemsByThread[archivedThreadId] = projectedReply("Archived projected history");
  mocks.turnItemsByThread[nextThreadId] = projectedReply("New active projected history");
  await screen.rerender(
    <D4AgentChat
      environmentId={environmentId}
      threadId={archivedThreadId}
      state={mocks.state!}
      refresh={mocks.refresh}
    />,
  );
  await vi.waitFor(() => expect(container.textContent).toContain("Archived projected history"));
  mocks.state = { ...mocks.state!, threadId: nextThreadId };
  await screen.rerender(
    <D4AgentChat
      environmentId={environmentId}
      threadId={archivedThreadId}
      state={mocks.state!}
      refresh={mocks.refresh}
    />,
  );
  expect(container.textContent).toContain("Archived projected history");
  expect(container.textContent).not.toContain("New active projected history");
  mocks.send.mockResolvedValueOnce({ _tag: "Success", value: { threadId: nextThreadId } });
  await act(() => writeNiaDraft("Continue the active session"));
  await act(() => niaSubmit().click());
  await vi.waitFor(() => expect(container.textContent).toContain("New active projected history"));
  expect(container.textContent).not.toContain("Archived projected history");
});

it("inserts timeline text into Nia's composer through the shared composer handle", async () => {
  await using _nia = await setupNia();
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  await act(() => writeNiaDraft("Existing draft"));
  await act(() =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Insert timeline citation"]')!
      .click(),
  );
  expect(mocks.insertionResult).toBe(true);
  expect(niaDraftText()).toBe("Existing draft\n\nTimeline citation");
  await act(() => niaSubmit().click());
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: expect.objectContaining({
      text: "Existing draft\n\nTimeline citation",
      expectedThreadId: threadId,
      expectedContext: "Global",
    }),
  });
  mocks.insertionText = "y";
  const insert = () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Insert timeline citation"]')!
      .click();
  await act(() => writeNiaDraft(`${"x".repeat(15997)}  `));
  await act(insert);
  expect(mocks.insertionResult).toBe(true);
  expect(niaDraftText()).toBe(`${"x".repeat(15997)}\n\ny`);
  expect(niaDraftText()).toHaveLength(16000);
  const original = `${"x".repeat(15998)}  `;
  await act(() => writeNiaDraft(original));
  await act(insert);
  expect(mocks.insertionResult).toBe(false);
  expect(niaDraftText()).toBe(original);
});

it("renders a Nia system update once through the same Markdown component as replies", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    transcript: [
      {
        id: "inbox:release",
        role: "system",
        context: "Global",
        text: "**Release ready**",
        createdAt: "2026-10-26T12:30:00.000Z",
        links: [{ label: "Review changes", threadId: ThreadId.make("changes"), projectId: null }],
      },
    ],
  };
  await screen.rerender(
    <ThreadRouteView target={{ kind: "server", threadRef: { environmentId, threadId } }} />,
  );
  await vi.waitFor(() =>
    expect(container.querySelector(".chat-markdown")?.textContent).toContain("**Release ready**"),
  );
  expect(container.querySelector(".chat-markdown")?.textContent).toContain(
    "[Review changes](t3-thread:",
  );
  expect(container.textContent?.split("Release ready")).toHaveLength(2);
  expect(container.textContent).not.toContain("Synthetic");
});

it("renders html_render output and command work through the shared Nia route timeline", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    reminders: [{ id: "r", context: "Global", at: "2026-09-04T00:00:08.000Z", text: "Review" }],
    transcript: [
      {
        id: "report:research",
        role: "system",
        context: "Global",
        text: "Research completed",
        createdAt: "2026-09-04T00:00:08.000Z",
        links: [{ label: "Research thread", threadId: ThreadId.make("research"), projectId: null }],
      },
      {
        id: "archived:other",
        role: "system",
        context: "YB",
        text: "Other context archive",
        createdAt: "2026-09-04T00:00:09.000Z",
        links: [],
      },
    ],
  };
  const fixture = makeStreamingTimelineFixture();
  const tool = fixture.visibleTurnItems[4]!;
  if (tool.item.type !== "dynamic_tool") throw new Error("Expected dynamic tool fixture");
  mocks.turnItemsByThread[threadId] = [
    fixture.visibleTurnItems[1]!,
    {
      ...tool,
      item: {
        ...tool.item,
        toolName: "mcp__t3-code__html_render",
        output: {
          htmlRender: { attachmentId: "nia-chart.html", title: "Nia chart", height: 200 },
        },
      },
    },
  ];
  await screen.rerender(
    <ThreadRouteView target={{ kind: "server", threadRef: { environmentId, threadId } }} />,
  );
  await vi.waitFor(() =>
    expect(container.querySelector('iframe[title="Nia chart"]')).not.toBeNull(),
  );
  const fold = [...container.querySelectorAll<HTMLElement>("button, [role=button]")].find(
    (button) => button.textContent?.startsWith("Worked for"),
  );
  expect(fold).toBeDefined();
  await act(() => fold!.click());
  const work = [...container.querySelectorAll<HTMLElement>("button, [role=button]")].find(
    (button) => button.textContent?.includes("vp test"),
  );
  expect(work).toBeDefined();
  await act(() => work!.click());
  expect(container.textContent).toContain("Test failed");
  expect(niaEditor()).toBeDefined();
  const history = [...container.querySelectorAll("summary")].find(
    (item) => item.textContent === "History",
  );
  expect(history).toBeDefined();
  const reminders = [...container.querySelectorAll("summary")].find((item) =>
    item.textContent?.startsWith("Reminders"),
  )!;
  await act(async () => reminders.click());
  expect(reminders.closest("details")!.open).toBe(true);
  await act(async () => history!.click());
  expect(reminders.closest("details")!.open).toBe(false);
  const details = history!.closest("details")!;
  expect(details.textContent).toContain("Research completed");
  expect(details.textContent).not.toContain("Other context archive");
  expect(details.querySelector("a")?.getAttribute("href")).toBe(`/${environmentId}/research`);
  expect(container.textContent?.split("Research completed")).toHaveLength(2);
  expect(container.textContent).toContain("Nia");
});

it("keeps open sessions out of the chat panel", async () => {
  await using _nia = await setupNia();
  mocks.state = {
    ...mocks.state!,
    openSessions: [
      {
        context: "YB",
        threadId,
        providerSessionId: "native-yb",
        lastActivityAt: "2026-10-24T12:00:00.000Z",
        inputTokens: 1234,
        contextWindow: 200000,
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).not.toContain("New session");
  expect(container.textContent).not.toContain("Open sessions");
  expect(container.querySelector("select[aria-label='Agent context']")).toBeNull();
});

it("settings show session usage and close only the selected context after an explicit click", async () => {
  await using _nia = await setupNia();
  await screen.rerender(
    <D4AgentSessions
      environmentId={environmentId}
      sessions={[
        {
          context: "YB",
          threadId,
          providerSessionId: "native-yb",
          lastActivityAt: "2026-10-24T12:00:00.000Z",
          inputTokens: 1234,
          contextWindow: 200000,
        },
      ]}
      refresh={mocks.refresh}
    />,
  );
  expect(container.textContent).toContain("Open sessions · 1/4");
  expect(mocks.closeSession).not.toHaveBeenCalled();
  expect(container.textContent).toContain("1234 input tokens");
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Close YB session")!
      .click(),
  );
  expect(mocks.closeSession).toHaveBeenCalledWith({ environmentId, input: { context: "YB" } });
  expect(mocks.refresh).toHaveBeenCalled();
});

it("shows the rewrite without a review step and allows sending the original", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "rewrite",
        type: "send",
        targetId: "target-thread",
        preview: "Detailed rewritten request",
        status: "pending",
        createdAt,
        resolvedAt: null,
      },
    ],
  };
  mocks.detail = {
    id: "rewrite",
    context: "Global",
    sessionId: threadId,
    action: {
      type: "send",
      threadId: ThreadId.make("target-thread"),
      originalText: "Check this",
      text: "Detailed rewritten request",
    },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Original");
  expect(container.textContent).toContain("Check this");
  expect(container.textContent).toContain("Rewritten prompt");
  expect(container.textContent).toContain("Detailed rewritten request");
  await act(async () =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === "Edit")!.click(),
  );
  expect(container.querySelector('textarea[aria-label="Edit rewritten prompt"]')).not.toBeNull();
  expect(mocks.resolve).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Send original")!
      .click(),
  );
  expect(mocks.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { actionId: "rewrite", decision: "approve", sendOriginal: true },
  });
});

it("keeps Nia's literal draft bounded and permits edits after reaching the limit", async () => {
  await using _nia = await setupNia();
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  const draft = "x".repeat(16000);
  await act(() => writeNiaDraft(draft));
  await act(() => {
    const editor = niaEditor().editor;
    editor.commands.setTextSelection(16001);
    editor.commands.insertContent("overflow");
  });
  expect(niaDraftText()).toBe(draft);
  await act(() => writeNiaDraft("[[thread:stable-target]] **literal**"));
  expect(niaDraftText()).toBe("[[thread:stable-target]] **literal**");
  expect(mocks.send).not.toHaveBeenCalled();
});

it("sends an agent draft only on explicit submit and preserves the single-chat route", async () => {
  await using _nia = await setupNia();
  await screen.rerender(
    <D4AgentRoute environmentId={environmentId} threadId={threadId}>
      <p>Native content</p>
    </D4AgentRoute>,
  );
  await act(async () => writeNiaDraft("Research the question"));
  expect(mocks.send).not.toHaveBeenCalled();
  // With no saved task model, the picker shows the task default and there is no way to clear it.
  expect(container.textContent).not.toContain("No task model");
  expect(container.querySelector('button[aria-label="Nia task model"]')?.textContent).not.toContain(
    "Choose task model",
  );
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find(
        (item) =>
          item.getAttribute("aria-label") === "Submit message" || item.textContent === "Send",
      )!
      .click(),
  );
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      attachments: [],
      followUpBehavior: "queue",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      text: "Research the question",
      expectedContext: mocks.state!.brainContext,
      expectedThreadId: mocks.state!.threadId,
    },
  });
  expect(niaDraftText()).toBe("");
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("saves the picked task model on the server without changing Nia's chat model", async () => {
  await using _nia = await setupNia();
  const manager = {
    instanceId: ProviderInstanceId.make("manager-instance"),
    model: "manager-model",
  };
  mocks.modelSelection = manager;
  mocks.providers = [
    {
      instanceId: manager.instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-28T00:00:00.000Z",
      models: [{ slug: manager.model, name: "Manager", isCustom: false, capabilities: null }],
      skills: [],
      slashCommands: [],
    },
  ];
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Nia task model"]')!.click(),
  );
  // Every client reads the task model from the server, so picking one saves it there.
  expect(mocks.updateSettings).toHaveBeenCalledWith({
    environmentId,
    input: {
      patch: {
        d4Agent: expect.objectContaining({
          modelSelection: manager,
          taskModelSelection: {
            instanceId: ProviderInstanceId.make("worker-explicit"),
            model: "worker-model",
          },
        }),
      },
    },
  });
  expect(mocks.send).not.toHaveBeenCalled();
});

it("sends the human-edited rewrite only after explicit Send", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "edited",
        type: "send",
        targetId: "target-thread",
        preview: "Draft rewrite",
        status: "pending",
        createdAt,
        resolvedAt: null,
      },
    ],
  };
  mocks.detail = {
    id: "edited",
    context: "Global",
    sessionId: threadId,
    action: {
      type: "send",
      threadId: ThreadId.make("target-thread"),
      originalText: "Check this",
      text: "Draft rewrite",
    },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  await act(async () =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === "Edit")!.click(),
  );
  const input = container.querySelector(
    'textarea[aria-label="Edit rewritten prompt"]',
  ) as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Human-edited instruction",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(mocks.resolve).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find(
        (item) =>
          item.getAttribute("aria-label") === "Submit message" || item.textContent === "Send",
      )!
      .click(),
  );
  expect(mocks.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { actionId: "edited", decision: "approve", editedText: "Human-edited instruction" },
  });
});

it.each(["research", "pipeline"] as const)(
  "shows the final %s prompt, target, pipeline and model before approval",
  async (type) => {
    await using _nia = await setupNia();
    const createdAt = "2026-10-24T12:00:00.000Z";
    mocks.state = {
      ...mocks.state!,
      actionLog: [
        {
          id: "launch",
          type,
          targetId: "target-project",
          preview: "Research the topic",
          status: "pending",
          createdAt,
          resolvedAt: null,
        },
      ],
    };
    mocks.projects = [
      { id: ProjectId.make("target-project"), title: "Research lab", environmentId },
    ];
    mocks.detail = {
      id: "launch",
      context: "Global",
      sessionId: threadId,
      action: {
        type,
        projectId: ProjectId.make("target-project"),
        text: "Detailed approved research prompt",
        pipelineId: "research:focused",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex-instance"),
          model: "gpt-test",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
      status: "pending",
      createdAt,
      resolvedAt: null,
    };
    await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
    expect(mocks.resolve).not.toHaveBeenCalled();
    // A pending launch shows its details without a separate review step.
    expect(container.textContent).toContain(type === "research" ? "Research" : "Pipeline");
    expect(container.textContent).toContain("Target project · Research lab");
    expect(container.textContent).toContain("Pipeline · research:focused");
    expect(container.textContent).toContain("Model · codex-instance · gpt-test");
    expect(container.textContent).toContain("Task model option · reasoningEffort: high");
    expect(container.textContent).toContain("Detailed approved research prompt");
    expect(mocks.resolve).not.toHaveBeenCalled();
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((item) => item.textContent === "Create thread")!
        .click(),
    );
    expect(mocks.resolve).toHaveBeenCalledWith({
      environmentId,
      input: { actionId: "launch", decision: "approve" },
    });
  },
);

it("shows the immutable worker options and schedule before approval and in history", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  const summary = {
    id: "scheduled-launch",
    type: "schedule" as const,
    targetId: "target-project",
    preview: "Run the saved task",
    createdAt,
  };
  mocks.taskModelSelection = {
    instanceId: ProviderInstanceId.make("different-manager"),
    model: "changed-after-proposal",
    options: [{ id: "reasoningEffort", value: "low" }],
  };
  mocks.state = {
    ...mocks.state!,
    actionLog: [{ ...summary, status: "pending", resolvedAt: null }],
  };
  mocks.detail = {
    id: summary.id,
    context: "Global",
    sessionId: threadId,
    action: {
      type: "schedule",
      projectId: ProjectId.make("target-project"),
      title: "Morning check",
      text: "Inspect the queue and report blockers.",
      modelSelection: {
        instanceId: ProviderInstanceId.make("worker-at-proposal"),
        model: "worker-model",
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "sandbox", value: true },
        ],
      },
      schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 3] },
    },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).toContain("Model · worker-at-proposal · worker-model");
  expect(container.textContent).toContain("Task model option · reasoningEffort: high");
  expect(container.textContent).toContain("Task model option · sandbox: true");
  expect(container.textContent).toContain("Schedule · Mon, Wed at 09:30 (server time)");
  expect(container.textContent).not.toContain("changed-after-proposal");

  mocks.state = {
    ...mocks.state,
    actionLog: [{ ...summary, status: "executed", resolvedAt: createdAt }],
  };
  mocks.detail = { ...mocks.detail, status: "executed", resolvedAt: createdAt };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Review action")!
      .click(),
  );
  expect(container.textContent).toContain("Task model option · reasoningEffort: high");
  expect(container.textContent).toContain("Schedule · Mon, Wed at 09:30 (server time)");
});

it("restores an automatically archived thread only after Undo archive", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "archived",
        type: "auto-archive",
        targetId: "target-thread",
        preview: "Archived completed agent thread",
        status: "executed",
        createdAt,
        resolvedAt: createdAt,
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(mocks.undo).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Undo archive")!
      .click(),
  );
  expect(mocks.undo).toHaveBeenCalledWith({ environmentId, input: { actionId: "archived" } });
});

it("keeps ordinary threads on the native surface without polling full agent state", async () => {
  await using _nia = await setupNia();
  mocks.state = { ...mocks.state!, projectId: ProjectId.make("agent-project") };
  mocks.routeProjectId = ProjectId.make("user-project");
  await screen.rerender(
    <D4AgentRoute environmentId={environmentId} threadId={ThreadId.make("user-thread")}>
      <p>Ordinary thread transcript</p>
    </D4AgentRoute>,
  );
  expect(container.textContent).toContain("Ordinary thread transcript");
  expect(container.textContent).not.toContain("Message Nia");
  expect(mocks.stateQuery).toHaveBeenLastCalledWith(false);
});

it("opens ordinary threads while the agent identity request has not settled", async () => {
  await using _nia = await setupNia();
  mocks.identityMissing = true;
  mocks.identityPending = true;
  mocks.routeProjectId = ProjectId.make("user-project");
  await screen.rerender(
    <D4AgentRoute environmentId={environmentId} threadId={ThreadId.make("user-thread")}>
      <p>Ordinary thread transcript</p>
    </D4AgentRoute>,
  );
  expect(container.textContent).toContain("Ordinary thread transcript");
  expect(container.textContent).not.toContain("Loading Nia");
});

it("removes project-only actions when entering the dedicated agent chat", async () => {
  await using _nia = await setupNia();
  await screen.rerender(
    <ThreadRouteView target={{ kind: "server", threadRef: { environmentId, threadId } }} />,
  );
  expect(container.textContent).toContain("Nia");
  for (const label of ["Initialize Git", "Add project script", "Open in Files"])
    expect(container.textContent).not.toContain(label);
});

it("keeps a disabled historical agent route on the special chat surface with sending disabled", async () => {
  await using _nia = await setupNia();
  mocks.enabled = false;
  mocks.state = {
    ...mocks.state!,
    projectId: ProjectId.make("agent-project"),
    threadId: null,
    chatThreadIds: [threadId],
  };
  await screen.rerender(
    <ThreadRouteView target={{ kind: "server", threadRef: { environmentId, threadId } }} />,
  );
  expect(container.textContent).toContain("Nia");
  for (const label of ["Initialize Git", "Add project script", "Open in Files"])
    expect(container.textContent).not.toContain(label);
  expect(niaEditor().getAttribute("contenteditable")).toBe("false");
  expect(mocks.send).not.toHaveBeenCalled();
});

it("reloads an idle-closed archived agent chat without mounting the native missing-thread fallback", async () => {
  await using _nia = await setupNia();
  mocks.identityMissing = true;
  mocks.routeShellMissing = true;
  mocks.stateUnavailable = true;
  mocks.statePending = false;
  mocks.state = {
    ...mocks.state!,
    projectId: ProjectId.make("agent-project"),
    threadId: null,
    chatThreadIds: [threadId],
    openSessions: [],
    transcript: [
      {
        id: "closed",
        role: "assistant",
        context: "Global",
        text: "Retained conversation",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
    ],
  };
  mocks.turnItemsByThread[threadId] = projectedReply("Retained conversation");
  function NativeMissingRoute() {
    mocks.nativeRoute();
    return <button>Initialize Git</button>;
  }
  await screen.rerender(
    <D4AgentRoute environmentId={environmentId} threadId={threadId}>
      <NativeMissingRoute />
    </D4AgentRoute>,
  );
  expect(mocks.nativeRoute).not.toHaveBeenCalled();
  mocks.stateUnavailable = false;
  mocks.statePending = false;
  await screen.rerender(
    <D4AgentRoute environmentId={environmentId} threadId={threadId}>
      <NativeMissingRoute />
    </D4AgentRoute>,
  );
  await vi.waitFor(() => expect(container.textContent).toContain("Retained conversation"));
  expect(container.textContent).not.toContain("Initialize Git");
  expect(mocks.nativeRoute).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("keeps the actual web route on an archived idle-closed agent conversation after reload", async () => {
  await using _nia = await setupNia();
  mocks.turnItemsByThread[threadId] = projectedReply("Retained conversation");
  mocks.routeShellMissing = true;
  mocks.state = {
    ...mocks.state!,
    projectId: ProjectId.make("agent-project"),
    threadId: null,
    chatThreadIds: [threadId],
    openSessions: [],
    transcript: [
      {
        id: "closed",
        role: "assistant",
        context: "Global",
        text: "Retained conversation",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
    ],
  };
  await screen.rerender(
    <ThreadRouteView target={{ kind: "server", threadRef: { environmentId, threadId } }} />,
  );
  await vi.waitFor(() => expect(container.textContent).toContain("Retained conversation"));
  expect(container.textContent).not.toContain("Initialize Git");
  expect(mocks.nativeRoute).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("inserts a scoped stable mention and sends its id after the target is renamed", async () => {
  await using _nia = await setupNia();
  const targetProject = ProjectId.make("yb-project");
  const otherProject = ProjectId.make("other-project");
  mocks.projectContexts = { [targetProject]: "YB", [otherProject]: "Dimaggi" };
  mocks.projects = [
    { id: targetProject, title: "YB work", environmentId },
    { id: otherProject, title: "Hidden project", environmentId },
  ];
  mocks.threads = [
    {
      id: ThreadId.make("stable-target"),
      projectId: targetProject,
      environmentId,
      title: "Original title",
      archivedAt: null,
      deletedAt: null,
      source: { agentMonitor: { attentionRequired: false, classification: "working" } },
    },
    {
      id: ThreadId.make("secret-target"),
      projectId: otherProject,
      environmentId,
      title: "Hidden title",
      archivedAt: null,
      deletedAt: null,
      source: { agentMonitor: { attentionRequired: false, classification: "working" } },
    },
  ];
  mocks.state = { ...mocks.state!, brainContext: "YB" };
  const renderChat = () =>
    screen.rerender(
      <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
    );
  await act(renderChat);
  await act(() => writeNiaDraft("@"));
  expect(container.textContent).toContain("Original title");
  expect(container.textContent).not.toContain("Hidden title");
  expect(container.innerHTML).not.toContain("secret-target");
  expect(container.textContent).not.toContain("Hidden project");
  await act(() =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "thread · Original title")!
      .click(),
  );
  expect(niaDraftText()).toBe("[[thread:stable-target]] ");
  mocks.threads[0] = { ...mocks.threads[0]!, title: "Renamed target" };
  await act(renderChat);
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find(
        (button) =>
          button.getAttribute("aria-label") === "Submit message" || button.textContent === "Send",
      )!
      .click(),
  );
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      attachments: [],
      followUpBehavior: "queue",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      text: "[[thread:stable-target]]",
      expectedContext: "YB",
      expectedThreadId: mocks.state!.threadId,
    },
  });
});

it("keeps the draft and says why when another client changed Nia's context first", async () => {
  await using _nia = await setupNia();
  mocks.refresh.mockClear();
  mocks.send.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new D4AgentError({ reason: "stale" })),
  } as never);
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  await act(() => writeNiaDraft("Global-only draft"));
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find(
        (button) =>
          button.getAttribute("aria-label") === "Submit message" || button.textContent === "Send",
      )!
      .click(),
  );
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      attachments: [],
      followUpBehavior: "queue",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      text: "Global-only draft",
      expectedContext: "Global",
      expectedThreadId: threadId,
    },
  });
  expect(niaDraftText()).toBe("Global-only draft");
  expect(container.textContent).toContain("Nia's context or session changed");
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("keeps a draft bound to its context until the user reassigns it", async () => {
  await using _nia = await setupNia();
  const render = (state: typeof mocks.state) =>
    act(() =>
      screen.rerender(
        <D4AgentChat environmentId={environmentId} state={state!} refresh={mocks.refresh} />,
      ),
    );
  await render(mocks.state);
  await act(() => writeNiaDraft("Global-only draft"));
  const moved = {
    ...mocks.state!,
    brainContext: "Dimaggi" as const,
    threadId: ThreadId.make("dimaggi-session"),
  };
  await render(moved);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (item) => item.textContent === label || item.getAttribute("aria-label") === label,
    )!;
  expect(niaDraftText()).toBe("Global-only draft");
  expect(container.textContent).toContain(
    "You wrote this draft while Nia was in Global. Nia is now in Dimaggi.",
  );
  expect(niaSubmit().disabled).toBe(true);
  await act(async () => button("Use in Dimaggi").click());
  await act(async () => niaSubmit().click());
  expect(mocks.send).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      attachments: [],
      followUpBehavior: "queue",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      text: "Global-only draft",
      expectedContext: "Dimaggi",
      expectedThreadId: "dimaggi-session",
    },
  });
});

it("does not invent an original message for a heartbeat action", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "rewrite",
        type: "send",
        targetId: "target-thread",
        preview: "Detailed rewritten request",
        status: "pending",
        createdAt,
        resolvedAt: null,
      },
    ],
  };
  mocks.detail = {
    id: "rewrite",
    context: "Global",
    sessionId: threadId,
    action: {
      type: "send",
      threadId: ThreadId.make("target-thread"),
      text: "Detailed rewritten request",
    },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Original");
  expect(container.textContent).not.toContain("Send original");
  expect(container.textContent).toContain("Detailed rewritten request");
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it("shows the request a pending context switch will resend without expanding the card", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "switch",
        type: "switch-context",
        targetId: "target-thread",
        preview: "Switch to Dimaggi: [Private](https://example.test)",
        status: "pending",
        createdAt,
        resolvedAt: null,
      },
    ],
  };
  mocks.detail = {
    id: "switch",
    context: "Global",
    sessionId: threadId,
    action: {
      type: "switch-context",
      threadId: ThreadId.make("target-thread"),
      targetContext: "Dimaggi",
      title: "[Private](https://example.test)",
      originalText: "Add local DeepSeek to the CTO provider list",
    },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).toContain("Request to resend in Dimaggi");
  expect(container.textContent).toContain("Add local DeepSeek to the CTO provider list");
  expect(container.textContent).toContain("Switch to Dimaggi: [Private](https://example.test)");
  expect(container.querySelector('a[href="https://example.test"]')).toBeNull();
  expect(container.textContent).not.toContain("Review action");
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Switch")!
      .click(),
  );
  expect(mocks.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { actionId: "switch", decision: "approve" },
  });
});

it("keeps an attachment-only draft bound to its context and sends it only after reassignment", async () => {
  await using _nia = await setupNia();
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  const upload = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const transfer = new DataTransfer();
  transfer.items.add(new File(["research notes"], "notes.txt", { type: "text/plain" }));
  await act(async () => {
    upload.files = transfer.files;
    upload.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.textContent).toContain("notes.txt");
  mocks.state = {
    ...mocks.state!,
    brainContext: "Dimaggi",
    threadId: ThreadId.make("dimaggi-session"),
  };
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  expect(container.textContent).toContain("You wrote this draft while Nia was in Global.");
  const send = niaSubmit;
  expect(send().disabled).toBe(true);
  expect(mocks.send).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Use in Dimaggi")!
      .click(),
  );
  await act(async () => send().click());
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      text: "",
      expectedContext: "Dimaggi",
      expectedThreadId: "dimaggi-session",
      followUpBehavior: "queue",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      attachments: [
        {
          type: "file",
          id: expect.any(String),
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 14,
        },
      ],
    },
  });
  expect(container.textContent).not.toContain("notes.txt");
});

it("answers a provider approval raised inside Nia's thread and stops a running turn", async () => {
  await using _nia = await setupNia();
  mocks.running = true;
  mocks.pendingRequests = {
    approvals: [
      {
        requestId: "request-1",
        requestKind: "command",
        createdAt: "2026-11-13T05:30:14.000Z",
        detail: "rm intel.json",
        responseCapability: "live",
      },
    ],
    userInputs: [],
  };
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  const requests = container;
  expect(requests.textContent).toContain("rm intel.json");
  const decline = Array.from(requests.querySelectorAll("button")).find((button) =>
    /decline|deny|reject/i.test(button.textContent ?? ""),
  )!;
  await act(async () => decline.click());
  expect(mocks.respondToApproval).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, requestId: "request-1", decision: "decline" },
  });
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Stop generation"]')!.click(),
  );
  expect(mocks.interrupt).toHaveBeenCalledWith({ environmentId, input: { threadId } });
});

it("sends the selected active-turn queue and steer behavior and preserves rejected attachments", async () => {
  await using _nia = await setupNia();
  mocks.running = true;
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  const write = async (text: string) => act(async () => writeNiaDraft(text));
  await write("Queue this");
  await act(async () => niaSubmit().click());
  expect(mocks.send).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      text: "Queue this",
      attachments: [],
      expectedContext: "Global",
      expectedThreadId: threadId,
      followUpBehavior: "queue",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
    },
  });
  await write("Steer this");
  await act(async () =>
    niaSubmit().dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
    ),
  );
  expect(mocks.send).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      text: "Steer this",
      attachments: [],
      expectedContext: "Global",
      expectedThreadId: threadId,
      followUpBehavior: "steer",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
    },
  });
  const upload = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const transfer = new DataTransfer();
  transfer.items.add(new File(["content"], "keep.txt", { type: "text/plain" }));
  await act(async () => {
    upload.files = transfer.files;
    upload.dispatchEvent(new Event("change", { bubbles: true }));
  });
  mocks.send.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new D4AgentError({ reason: "stale" })),
  } as never);
  await act(async () => niaSubmit().click());
  expect(container.textContent).toContain("keep.txt");
  expect(container.textContent).toContain("Your draft is preserved.");
});

it("persists Nia effort in the environment's Nia model selection", async () => {
  await using _nia = await setupNia();
  const instanceId = ProviderInstanceId.make("codex");
  mocks.modelSelection = {
    instanceId,
    model: "nia-model",
    options: [{ id: "reasoningEffort", value: "low" }],
  };
  mocks.providers = [
    {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-26T00:00:00.000Z",
      models: [
        {
          slug: "nia-model",
          name: "Nia model",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                type: "select",
                currentValue: "low",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ];
  await screen.rerender(
    <D4AgentChat environmentId={environmentId} state={mocks.state!} refresh={mocks.refresh} />,
  );
  const effort = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Low",
  )!;
  expect(effort).toBeDefined();
  await act(async () => effort.click());
  const high = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) =>
    item.textContent?.includes("High"),
  )!;
  expect(high).toBeDefined();
  await act(async () => high.click());
  expect(mocks.updateSettings).toHaveBeenCalledWith({
    environmentId,
    input: {
      patch: {
        d4Agent: expect.objectContaining({
          modelSelection: {
            instanceId,
            model: "nia-model",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
        }),
      },
    },
  });
  expect(mocks.send).not.toHaveBeenCalled();
});

it("asks before creating a thread and then links the thread it created", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-10-24T12:00:00.000Z";
  const card = {
    id: "start-1",
    type: "start" as const,
    targetId: "target-project",
    preview: "Fix the flaky login test",
    createdAt,
  };
  mocks.projects = [{ id: ProjectId.make("target-project"), title: "Web app", environmentId }];
  mocks.state = {
    ...mocks.state!,
    actionLog: [{ ...card, status: "pending", resolvedAt: null }],
  };
  mocks.detail = {
    id: "start-1",
    context: "Global",
    sessionId: threadId,
    action: {
      type: "start",
      projectId: ProjectId.make("target-project"),
      text: "Fix the flaky login test",
      modelSelection: { instanceId: ProviderInstanceId.make("codex-instance"), model: "gpt-test" },
    },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).toContain("New thread");
  expect(container.textContent).toContain("Web app");
  expect(container.textContent).toContain("codex-instance · gpt-test");
  expect(container.textContent).not.toContain("Open thread");
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Create thread")!
      .click(),
  );
  expect(mocks.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { actionId: "start-1", decision: "approve" },
  });
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        ...card,
        status: "executed",
        resolvedAt: createdAt,
        threadId: ThreadId.make("d4-action:start-1"),
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  const history = [...container.querySelectorAll("summary")].find(
    (item) => item.textContent === "History",
  )!;
  await act(async () => history.click());
  const link = [...container.querySelectorAll("a")].find(
    (item) => item.textContent === "Open thread",
  );
  expect(link?.getAttribute("href")).toBe(`/${environmentId}/d4-action:start-1`);
});

it.each(["approve", "deny"] as const)(
  "shows pending %s feedback on the host action card",
  async (decision) => {
    await using _nia = await setupNia();
    const createdAt = "2026-09-09T00:00:00.000Z";
    mocks.detail = {
      id: "synthetic-pc",
      context: "Global",
      sessionId: threadId,
      action: { type: "pc", command: "printf synthetic-approval" },
      status: "pending",
      createdAt,
      resolvedAt: null,
    };
    mocks.state = {
      ...mocks.state!,
      actionLog: [
        {
          id: "synthetic-pc",
          type: "pc",
          targetId: "host",
          preview: "printf synthetic-approval",
          status: "pending",
          createdAt,
          resolvedAt: null,
        },
      ],
    };
    let finish!: (value: { _tag: string; value: { threadId: ThreadId } }) => void;
    mocks.resolve.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
    const button = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === (decision === "approve" ? "Approve" : "Deny"),
    )!;
    await act(() => button.click());
    try {
      expect(mocks.resolve).toHaveBeenCalledOnce();
      expect(container.textContent).toContain(decision === "approve" ? "Approving…" : "Denying…");
      expect(button.disabled).toBe(true);
      await act(() => button.click());
      expect(mocks.resolve).toHaveBeenCalledOnce();
    } finally {
      await act(async () => finish({ _tag: "Success", value: { threadId } }));
    }
  },
);

it("keeps permission failures beside the pending host command", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-09-09T00:00:00.000Z";
  mocks.detail = {
    id: "synthetic-pc",
    context: "Global",
    sessionId: threadId,
    action: { type: "pc", command: "printf synthetic-approval" },
    status: "pending",
    createdAt,
    resolvedAt: null,
  };
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "synthetic-pc",
        type: "pc",
        targetId: "host",
        preview: "printf synthetic-approval",
        status: "pending",
        createdAt,
        resolvedAt: null,
      },
    ],
  };
  mocks.resolve.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new D4AgentError({ reason: "read-only" })),
  } as never);
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  const approve = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Approve",
  )!;
  await act(async () => approve.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("current permissions");
  expect(container.textContent).not.toContain("History shows why");
  expect(
    [...container.querySelectorAll("button")].find((b) => b.textContent === "Deny")!.disabled,
  ).toBe(false);
});

it("distinguishes unavailable action details from loading", async () => {
  await using _nia = await setupNia();
  const createdAt = "2026-09-09T00:00:00.000Z";
  mocks.state = {
    ...mocks.state!,
    actionLog: [
      {
        id: "synthetic-stale",
        type: "pc",
        targetId: "host",
        preview: "printf synthetic-approval",
        status: "pending",
        createdAt,
        resolvedAt: null,
      },
    ],
  };
  await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
  expect(container.textContent).toContain("no longer pending or available");
  expect(container.textContent).not.toContain("Loading action details");
  const refresh = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Refresh status",
  )!;
  await act(() => refresh.click());
  expect(mocks.refresh).toHaveBeenCalled();
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it.each(["transport", "stale"])(
  "handles a %s host action without claiming execution",
  async (mode) => {
    await using _nia = await setupNia();
    const createdAt = "2026-09-09T00:00:00.000Z";
    mocks.detail = {
      id: "synthetic-pc",
      context: "Global",
      sessionId: threadId,
      action: { type: "pc", command: "printf synthetic-approval" },
      status: mode === "stale" ? "denied" : "pending",
      createdAt,
      resolvedAt: null,
    };
    mocks.state = {
      ...mocks.state!,
      actionLog: [
        {
          id: "synthetic-pc",
          type: "pc",
          targetId: "host",
          preview: "printf synthetic-approval",
          status: "pending",
          createdAt,
          resolvedAt: null,
        },
      ],
    };
    await screen.rerender(<D4AgentPanel environmentId={environmentId} threadId={threadId} />);
    const approve = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Approve",
    )!;
    if (mode === "stale") {
      expect(approve.disabled).toBe(true);
      expect(container.textContent).toContain("no longer pending");
      expect(mocks.resolve).not.toHaveBeenCalled();
    } else {
      mocks.resolve.mockRejectedValueOnce(new Error("Synthetic disconnect"));
      await act(async () => approve.click());
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not confirm the result",
      );
      expect(approve.disabled).toBe(false);
      expect(mocks.refresh).toHaveBeenCalled();
      expect(mocks.resolve).toHaveBeenCalledOnce();
    }
  },
);
