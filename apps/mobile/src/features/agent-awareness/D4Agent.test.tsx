import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { serializeAssistantCitation } from "@d4research/shared/assistantCitations";
import {
  type ThreadComposerSlotProps,
  ThreadFeedItemsMapContext,
  ThreadScreenSlotsContext,
} from "../threads/threadScreenSlots";
import * as DateTime from "effect/DateTime";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@d4research/client-runtime/state/threads";
import { IDLE_THREAD_SELECTION } from "@d4research/client-runtime/state/thread-selection";
import type { ThreadFeedProps } from "../threads/ThreadFeed";
import { environmentProjects } from "../../state/projects";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ThreadSelectionParamsContext } from "../../state/use-thread-selection";
import { makeRawThreadShell, makeThreadShellFixture } from "../../test-fixtures";
import { HomeScreen } from "../home/HomeScreen";
import { D4AgentComposer, D4AgentRoute } from "./D4AgentChat";
import { act, use } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { D4AgentEntry, D4AgentHomeHeader, D4AgentPanel } from "./D4Agent";
import { D4AgentSessions } from "./D4AgentSessions";
import * as Cause from "effect/Cause";
import {
  D4AgentError,
  DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
  type D4AgentSettings,
  type D4AgentActionRecord,
  type D4AgentState,
} from "@d4research/contracts/d4Agent";
import { DEFAULT_SERVER_SETTINGS } from "@d4research/contracts/settings";
import {
  EnvironmentId,
  ThreadId,
  MessageId,
  TurnItemId,
  ProjectId,
} from "@d4research/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@d4research/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ModelSelection } from "@d4research/contracts/modelSelection";
import type { ServerProvider } from "@d4research/contracts/server";
import { latestNiaNotice } from "./d4AgentPresentation";

const mocks = vi.hoisted(() => ({
  projection: null as OrchestrationV2ThreadProjection | null,
  feed: vi.fn(),
  composerSent: vi.fn(),
  loadEarlier: vi.fn(async () => ({ _tag: "Success" })),
  threadTarget: vi.fn(),
  resolve: vi.fn(async () => ({
    _tag: "Success",
    value: { threadId: "agent-thread" as ThreadId },
  })),
  switchContext: vi.fn(async () => ({
    _tag: "Success",
    value: { threadId: "new-agent-thread" as ThreadId },
  })),
  openExternal: vi.fn(async () => true),
  newSession: vi.fn(async () => ({
    _tag: "Success",
    value: { threadId: "fresh-agent-thread" as ThreadId },
  })),
  send: vi.fn(async () => ({ _tag: "Success", value: { threadId: "agent-thread" as ThreadId } })),
  undo: vi.fn(async () => ({ _tag: "Success" })),
  closeSession: vi.fn(async () => ({ _tag: "Success" })),
  updateSettings: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  navigationProjects: [] as Array<{ id: ProjectId; title: string }>,
  identityAtom: null as unknown,
  configAtom: null as unknown,
  projects: [] as Array<{ id: ProjectId; title: string; environmentId: EnvironmentId }>,
  projectContexts: {} as D4AgentSettings["projectContexts"],
  refresh: vi.fn(),
  threadShells: vi.fn(),
  stateQuery: vi.fn(),
  detail: null as D4AgentActionRecord | null,
  identityMissing: false,
  identityPending: false,
  routeShellMissing: false,
  lastVisitedAt: null as string | null,
  stateUnavailable: false,
  statePending: false,
  nativeRoute: vi.fn(),
  allowed: true,
  enabled: true,
  configLoaded: true,
  connectionPhase: "connected",
  monitorEnabled: true,
  taskModelSelection: null as ModelSelection | null,
  dictatedText: "Dictated request",
  providers: [] as ServerProvider[],
  threads: [] as Array<{
    id: ThreadId;
    projectId: ProjectId;
    title: string;
    environmentId: EnvironmentId;
    archivedAt: null;
    deletedAt: null;
    source: { agentMonitor: { attentionRequired: boolean; classification: string } };
  }>,
  navigate: vi.fn(async (_path?: string) => undefined),
  threadTitles: {} as Record<string, string>,
  state: null as D4AgentState | null,
}));
vi.mock("@d4research/client-runtime/state/server", async () => {
  const Effect = await import("effect/Effect");
  return { waitForD4AgentThreadShell: () => Effect.succeed(true) };
});
vi.mock("../../state/environments", () => ({
  useEnvironmentConnectionState: () => ({ data: { phase: mocks.connectionPhase } }),
}));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: { historyAtom: () => "history" },
  environmentThreadShells: { threadShellAtom: () => "shell" },
  threadEnvironment: { visit: { kind: "visit" }, loadEarlierHistory: { kind: "load-earlier" } },
  useEnvironmentThread: (environmentId: EnvironmentId, threadId: ThreadId) => {
    mocks.threadTarget(environmentId, threadId);
    return {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: mocks.projection === null ? Option.none() : Option.some(mocks.projection),
      status: "live",
    };
  },
  olderSettledThreads: { shelfAtom: () => "older-settled" },
}));
vi.mock("../../components/ComposerSurface", () => ({
  INLINE_EDITOR_MIN_WIDTH: "40%",
  useCompactComposerEditor: () => ({ isExpanded: false, editorProps: {} }),
}));
vi.mock("../settings/appearance/useScaledTextRole", () => ({
  useComposerTextRole: () => ({ lineHeight: 20 }),
}));
vi.mock("../../components/ui/GlassSurface", () => ({
  GlassSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ComposerModelControl", () => ({
  ComposerModelControl: ({ onPress }: { onPress: () => void }) => (
    <button onClick={onPress}>Chat model</button>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children: React.ReactNode }) => <div>{children}</div> },
  useSharedValue: (value: unknown) => ({ value }),
  useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
}));
vi.mock("../../state/preferences", () => ({
  loadResizeImageAttachments: async () => true,
  mobilePreferencesAtom: "preferences",
  saveMobilePreferences: "save-preferences",
}));
vi.mock("../threads/WorkspaceMutationIdProvider", () => ({
  WorkspaceMutationIdProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../threads/ThreadFeed", () => ({
  ThreadFeed: (props: ThreadFeedProps) => {
    mocks.feed(props);
    return (
      <div data-testid="ordinary-thread-feed">
        {props.feed.map((entry) => (
          <div key={entry.id} data-row-type={entry.type}>
            {entry.type === "message"
              ? entry.message.text
              : entry.type === "html-render"
                ? entry.render.title
                : entry.type === "activity-group"
                  ? entry.activities.map((activity) => activity.summary).join("\n")
                  : entry.type}
          </div>
        ))}
      </div>
    );
  },
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAtomValue: (value: string) =>
    value === "history"
      ? EMPTY_ENVIRONMENT_THREAD_STATE.history
      : value === "preferences"
        ? { _tag: "Success", value: { toolCallVisibility: "showAll" } }
        : value === "older-settled" || value === "row-permissions"
          ? new Map()
          : value === "list-environments"
            ? {
                providersByEnvironmentId: new Map(),
                machineByEnvironmentId: new Map(),
                settlementEnvironmentIds: new Set(),
                snoozeEnvironmentIds: new Set(),
                snoozePresetsByEnvironmentId: new Map(),
                pinningEnvironmentIds: new Set(),
                autoSettleOptOutEnvironmentIds: new Set(),
                pinReorderEnvironmentIds: new Set(),
                activeReorderEnvironmentIds: new Set(),
                titleRegenerationEnvironmentIds: new Set(),
              }
            : value === mocks.configAtom
              ? mocks.configLoaded
                ? {
                    settings: {
                      ...DEFAULT_SERVER_SETTINGS,
                      providerInstances: {
                        "native-worker": {
                          driver: ProviderDriverKind.make("codex"),
                          enabled: true,
                        },
                      },
                      d4Agent: {
                        ...DEFAULT_SERVER_SETTINGS.d4Agent,
                        enabled: mocks.enabled,
                        projectContexts: mocks.projectContexts,
                        taskModelSelection: mocks.taskModelSelection,
                      },
                      agentMonitor: { enabled: mocks.monitorEnabled },
                    },
                    providers: mocks.providers,
                  }
                : null
              : mocks.allowed,
}));
vi.mock("../../state/presentation", () => ({
  threadListEnvironmentsAtom: "list-environments",
  useEnvironmentPresentation: () => ({
    isReady: true,
    presentation: { entry: { enabled: true }, connection: { phase: "connected" } },
  }),
}));
vi.mock("../../state/thread-row-permissions-atom", () => ({
  threadRowPermissionsAtom: "row-permissions",
}));
vi.mock("../../state/server", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  mocks.identityAtom = Atom.make(
    AsyncResult.success({ projectId: "agent-project", threadId: "agent-thread" }),
  );
  mocks.configAtom = Atom.make(null);
  return {
    threadListEnvironmentsAtom: "list-environments",
    serverEnvironment: {
      configValueAtom: () => mocks.configAtom,
      d4AgentState: () => "state",
      d4AgentIdentity: () => mocks.identityAtom,
      d4AgentAction: () => "detail",
      ensureD4AgentThread: { permissionAtom: () => "permission" },
      sendD4AgentMessage: { permissionAtom: () => "permission", kind: "send" },
      undoD4AgentArchive: { permissionAtom: () => "permission", kind: "undo-archive" },
      closeD4AgentSession: { permissionAtom: () => "permission", kind: "close-session" },
      newD4AgentSession: { permissionAtom: () => "permission", kind: "new-session" },
      switchD4AgentContext: { permissionAtom: () => "permission", kind: "switch" },
      resolveD4AgentAction: { permissionAtom: () => "permission" },
      updateSettings: { permissionAtom: () => "permission", kind: "update-settings" },
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { kind?: string }) =>
    command.kind === "update-settings"
      ? mocks.updateSettings
      : command.kind === "load-earlier"
        ? mocks.loadEarlier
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
                  : mocks.resolve,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: string | null) => ({
    data:
      atom === mocks.identityAtom
        ? mocks.identityMissing
          ? null
          : { threadId: mocks.state?.threadId, projectId: mocks.state?.projectId }
        : atom === "detail"
          ? mocks.detail
          : atom
            ? mocks.state
            : null,
    refresh: mocks.refresh,
    isPending: atom === mocks.identityAtom && mocks.identityPending,
    error: null,
  }),
}));
vi.mock("../../state/entities", async () => {
  const { relabelThreadLinks } = await import("@d4research/shared/threadLinksCopy");
  return {
    useLiveThreadLinkLabels: (markdown: string, environment: EnvironmentId) =>
      relabelThreadLinks(markdown, environment, (ref) => mocks.threadTitles[ref.threadId]),
    useThreadChipIcons: () => new Map(),
    resolveThreadLink: (
      _read: unknown,
      link: { environmentId: EnvironmentId | null; threadId: ThreadId },
      messageEnvironmentId: EnvironmentId,
    ) => ({ environmentId: link.environmentId ?? messageEnvironmentId, threadId: link.threadId }),
    useThreadShell: () =>
      mocks.routeShellMissing
        ? null
        : {
            projectId: mocks.state?.projectId,
            id: mocks.state?.threadId,
            updatedAt: "2026-10-24T12:00:00.000Z",
            lastVisitedAt: mocks.lastVisitedAt,
          },
    useQuietThreadShell: () =>
      mocks.routeShellMissing
        ? null
        : {
            projectId: mocks.state?.projectId,
            id: mocks.state?.threadId,
            updatedAt: "2026-10-24T12:00:00.000Z",
            lastVisitedAt: mocks.lastVisitedAt,
          },
    useProjects: () => mocks.projects,
    useProject: (ref: { projectId: string } | null) =>
      mocks.projects.find((project) => project.id === ref?.projectId) ?? null,
    useThreadShells: () => mocks.threads,
    useEnvironmentServerConfig: () => ({
      environment: {
        capabilities: { attachmentUploads: true, fileAttachments: { maxUploadBytes: 4096 } },
      },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          "native-worker": { driver: ProviderDriverKind.make("codex"), enabled: true },
        },
        d4Agent: {
          ...DEFAULT_SERVER_SETTINGS.d4Agent,
          enabled: mocks.enabled,
          projectContexts: mocks.projectContexts,
          taskModelSelection: mocks.taskModelSelection,
        },
        agentMonitor: { enabled: mocks.monitorEnabled },
      },
      providers: mocks.providers,
    }),
  };
});
vi.mock("./useD4AgentState", () => ({
  useD4AgentState: (_environmentId: EnvironmentId, enabled = true) => ({
    data: enabled && !mocks.statePending && !mocks.stateUnavailable ? mocks.state : null,
    refresh: mocks.refresh,
    isPending: mocks.statePending,
    error: null,
  }),
  useD4AgentIdentity: (_environmentId: EnvironmentId, enabled = true) => ({
    data:
      enabled && mocks.state && !mocks.statePending && !mocks.identityMissing
        ? {
            threadId: mocks.state.threadId,
            projectId: mocks.state.projectId,
            latestNoticeAt: latestNiaNotice(mocks.state),
          }
        : null,
    refresh: mocks.refresh,
  }),
}));
// Home and thread routes now reach native-only dependencies: the Expo runtime (needs Metro's
// __DEV__), Uniwind's web build, and packages that require Flow-typed React Native directly.
vi.mock("../threads/CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Light: "light" },
  impactAsync: async () => {},
  selectionAsync: async () => {},
}));
vi.mock("expo-glass-effect", () => ({
  GlassView: () => null,
  isLiquidGlassAvailable: () => false,
}));
vi.mock("expo-blur", () => ({ BlurView: () => null }));
vi.mock("uniwind", () => ({ withUniwind: <T,>(component: T) => component }));
vi.mock("../threads/ThreadListSelectionBar", () => ({
  useThreadListSelection: () => ({
    selectionMode: false,
    selectedThreadKeys: new Set<string>(),
    startSelection: () => {},
    toggleSelection: () => {},
    cancelSelection: () => {},
    selectionBar: null,
  }),
}));
vi.mock("@react-navigation/elements", async () => {
  const { createContext } = await import("react");
  return { HeaderHeightContext: createContext<number | undefined>(undefined) };
});
vi.mock("expo-linking", () => ({ createURL: (path: string) => `t3code://${path}` }));
vi.mock("react-native-svg", () => ({
  Svg: () => null,
  Path: () => null,
  G: () => null,
  Defs: () => null,
  LinearGradient: () => null,
  Stop: () => null,
}));
vi.mock("../home/ThreadUndoNotice", () => ({ ThreadUndoNotice: () => null }));
vi.mock("../threads/ThreadAgentsSheet", () => ({
  ThreadAgentsSheet: () => null,
  useThreadHasSubagents: () => false,
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("@react-navigation/native-stack", () => ({ useHeaderHeight: () => 0 }));
vi.mock("../../components/ui/useBarInset", () => ({ useContentTopInset: () => 0 }));
vi.mock("@react-navigation/native", () => ({
  createNavigationContainerRef: () => ({ current: null }),
  useLinkTo: () => mocks.navigate,
  useNavigation: () => ({ navigate: mocks.navigate }),
  useFocusEffect: () => undefined,
}));
vi.mock("../../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  return { layer: Layer.empty, runtime: {} };
});
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: mocks.openExternal }));
vi.mock("../../lib/useUniwindTheme", () => ({
  useUniwindTheme: () => new Proxy<Record<string, string>>({}, { get: () => "#222222" }),
}));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: ({
    markdown,
    onLinkPress,
  }: {
    markdown: string;
    onLinkPress?: (href: string) => void;
  }) => (
    <div>
      {markdown}
      {[...markdown.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map((match) => (
        <button key={match[2]} onClick={() => onLinkPress?.(match[2]!)}>
          {match[1]}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ComposerEditor", () => ({
  ComposerEditor: ({
    value,
    onChangeText,
    placeholder,
    editable = true,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    placeholder: string;
    editable?: boolean;
  }) => (
    <textarea
      aria-label={placeholder}
      disabled={!editable}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ComposerToolbar", () => ({
  ComposerInlineControl: ({
    accessibilityLabel,
    disabled,
    label,
    onPress,
  }: {
    disabled?: boolean;
    accessibilityLabel?: string;
    label: string;
    onPress?: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {accessibilityLabel ?? label}
    </button>
  ),
  ComposerToolbarRow: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ComposerToolbarScroller: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ComposerActionButton: ({
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    accessibilityLabel: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {accessibilityLabel}
    </button>
  ),
}));
vi.mock("../voice-input/useVoiceInputController", () => ({
  useVoiceInputController: (input: { onChangeDraftMessage: (text: string) => void }) => ({
    isAvailable: true,
    state: { phase: "idle", error: null, errorAction: null },
    audioLevels: [],
    elapsedSeconds: 0,
    isBusy: false,
    freezesEditor: false,
    blocksSubmission: false,
    start: () => input.onChangeDraftMessage(mocks.dictatedText),
    stop: () => undefined,
    cancel: () => undefined,
  }),
}));
vi.mock("../voice-input/ComposerDictationControl", () => ({
  ComposerDictationButton: ({
    isAvailable,
    disabled,
    onStart,
  }: {
    isAvailable: boolean;
    disabled?: boolean;
    onStart: () => void;
  }) =>
    isAvailable ? (
      <button disabled={disabled} onClick={onStart}>
        Start dictation
      </button>
    ) : null,
  ComposerDictationLevelPill: () => null,
  ComposerDictationError: () => null,
}));
vi.mock("../threads/ComposerAttachmentButton", () => ({
  ComposerAttachmentButton: ({
    disabled,
    onPickFiles,
  }: {
    disabled: boolean;
    onPickFiles: () => Promise<void>;
  }) => (
    <button disabled={disabled} onClick={onPickFiles}>
      Choose Files
    </button>
  ),
}));
vi.mock("../../components/ComposerAttachmentStrip", () => ({
  ComposerAttachmentStrip: ({
    attachments,
    onRemove,
  }: {
    attachments: { id: string; name: string }[];
    onRemove: (id: string) => void;
  }) =>
    attachments.map((file) => (
      <button key={file.id} onClick={() => onRemove(file.id)}>
        {file.name}
      </button>
    )),
}));
vi.mock("../../lib/composerImages", () => ({
  pickComposerFiles: async () => ({
    files: [{ id: "local", name: "event.ics", type: "file" }],
    error: null,
  }),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  scheduleUnusedComposerAttachmentCleanup: async () => {},
}));
vi.mock("../../lib/attachmentUpload", () => ({
  uploadComposerAttachment: () => Effect.succeed("uploaded"),
  uploadedReference: (file: { name: string }, id: string) => ({
    name: file.name,
    id,
    type: "file",
  }),
}));
vi.mock("../threads/ThreadComposer", () => ({
  SendActionButton: ({
    accessibilityLabel,
    disabled,
    onSend,
  }: {
    accessibilityLabel: string;
    disabled: boolean;
    onSend: () => void;
  }) => (
    <button disabled={disabled} onClick={() => onSend()}>
      {accessibilityLabel}
    </button>
  ),
  COMPOSER_COLLAPSED_CHROME: 0,
  COMPOSER_EXPANDED_CHROME: 0,
  COMPOSER_LAYOUT_TRANSITION: undefined,
  COMPOSER_TRANSITION_DURATION_MS: 0,
  THREAD_COMPOSER_BOTTOM_GUTTER: 0,
  useComposerSurfaceShape: () => ({
    usesLargeControls: false,
    borderRadius: 27,
    borderCurve: "circular",
    paddingVertical: 2,
  }),
  ComposerSurface: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ThreadComposer: () => null,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  KeyboardAvoidingView: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
    editable = true,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    accessibilityLabel: string;
    editable?: boolean;
  }) => (
    <textarea
      aria-label={accessibilityLabel}
      disabled={!editable}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
  View: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  ScrollView: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Modal: ({ children, visible }: { children: React.ReactNode; visible: boolean }) =>
    visible ? <div>{children}</div> : null,
  Pressable: ({
    accessibilityLabel,
    children,
    disabled,
    onPress,
  }: {
    accessibilityLabel?: string;
    children: React.ReactNode | (() => React.ReactNode);
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {typeof children === "function" ? children() : children}
    </button>
  ),
}));

vi.mock("@legendapp/list/reanimated", () => ({
  AnimatedLegendList: ({
    ListHeaderComponent,
    ListEmptyComponent,
  }: {
    ListHeaderComponent: React.ReactNode;
    ListEmptyComponent: React.ReactNode;
  }) => (
    <div>
      {ListHeaderComponent}
      {ListEmptyComponent}
    </div>
  ),
}));
vi.mock("react-native-screens", () => ({ ScrollViewMarker: () => null }));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({ default: () => null }));
vi.mock("../../lib/useHoverGesture", () => ({
  useHoverGesture: () => ({ hovered: false, hoverGesture: {} }),
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  useNativeGesture: () => ({}),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../../native/v5-workspace-context", async () => {
  const { createContext } = await import("react");
  return {
    NativePrimaryColumnContext: createContext(null),
    NativeWorkspaceTabActivityContext: createContext(null),
  };
});

vi.mock("../../native/native-layout-metrics", () => ({
  useNativeColumnLayoutMetrics: () => null,
  useNativeLayoutMetrics: () => null,
}));
vi.mock("../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: false }));
vi.mock("../../native/NativeWorkspaceColumns", () => ({
  useNativeWorkspaceColumnsSupported: () => false,
}));
vi.mock("../../state/queries", () => ({
  useThreadSearch: (_environmentIds: unknown, query: string) => ({
    matches: [],
    query,
    isPending: false,
  }),
}));
vi.mock("../keyboard/threadKeyboardShortcuts", () => ({ useThreadJumpShortcuts: () => undefined }));
vi.mock("../../state/thread-order", () => ({ usePendingThreadOrder: () => null }));
vi.mock("../../state/use-thread-outbox", () => ({ useQueuedThreadKeys: () => new Set() }));
vi.mock("../threads/thread-list-items", () => ({
  ThreadListPendingRow: () => null,
  ThreadListRow: () => null,
  ThreadListSettledShelfHeader: () => null,
  ThreadListShowMoreRow: () => null,
  ThreadListSnoozedShelfHeader: () => null,
  ThreadListWorkingShelfHeader: () => null,
}));
vi.mock("../threads/threadListAnimations", () => ({
  THREAD_SIDEBAR_ROW_LAYOUT: undefined,
  THREAD_LIST_ROW_LAYOUT: undefined,
}));
vi.mock("../threads/thread-provider-instance", () => ({
  useThreadRowProviderInstanceResolver: () => () => null,
}));
vi.mock("../threads/use-open-thread-pull-requests", () => ({
  useOpenThreadPullRequests: () => () => undefined,
}));
vi.mock("../threads/use-thread-list-shelf-preferences", () => ({
  useThreadListShelfPreferences: () => ({
    loaded: true,
    settledShelfExpanded: false,
    snoozedShelfExpanded: false,
    workingShelfEnabled: false,
    workingShelfExpanded: false,
  }),
}));
vi.mock("../home/thread-swipe-actions", () => ({
  SwipeableScrollGateProvider: ({ children }: { children: React.ReactNode }) => children,
  useSwipeableScrollGate: () => ({ swipeEnabled: false, scrollGateHandlers: {} }),
}));
vi.mock("../home/FabScrollContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../home/FabScrollContext")>()),
  useFabScroll: () => null,
}));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => ({ getScrollOffset: () => 0 }),
  useWorkspaceTabsSelector: () => ({}),
}));
vi.mock("../layout/workspace/ListFilterMenu", () => ({
  ListFilterMenu: ({ label, actions }: { label: string; actions: Array<{ title: string }> }) => (
    <div>
      <button>{label}</button>
      {actions.map((action) => (
        <span key={action.title}>{action.title}</span>
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => <span>{title}</span>,
}));
vi.mock("../../components/ui/FloatingActionButton", () => ({ FloatingActionButton: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ fabClearance: 0 }),
}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../native/useOpenPullRequest", () => ({ useOpenPullRequest: vi.fn() }));
vi.mock("../../lib/commandMetadata", () => ({ makeTurnCommandMetadata: vi.fn() }));
vi.mock("../../lib/projectThreadStartTurn", () => ({ buildProjectThreadStartTurnInput: vi.fn() }));
vi.mock("../threads/useRememberThreadProject", () => ({ useRememberThreadProject: vi.fn() }));
vi.mock("../threads/use-worktree-setup", () => ({ useWorktreeSetup: vi.fn() }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: ({ title }: { title: string }) => <div>{title}</div>,
}));
vi.mock("../../state/workspace", () => ({
  useConnectionsReady: () => {
    mocks.nativeRoute();
    throw new Error("Agent route reached ordinary native controls");
  },
}));
vi.mock("../../state/shell", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    useEnvironmentShellReadiness: vi.fn(),
    environmentSnapshotAtom: Atom.family(() =>
      Atom.make({
        projects: mocks.navigationProjects.map((project) => ({
          ...project,
          workspaceRoot: `/synthetic/${project.id}`,
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-10-24T00:00:00Z",
          updatedAt: "2026-10-24T00:00:00Z",
        })),
      }),
    ),
  };
});
vi.mock("../../connection/catalog", async () => ({
  environmentCatalog: {
    catalogValueAtom: (await import("effect/reactivity")).Atom.make({
      isReady: true,
      entries: new Map([["test-environment", { enabled: true }]]),
    }),
  },
}));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("@d4research/client-runtime/state/projects", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  createProjectEnvironmentAtoms: () => ({}),
}));
vi.mock("../threads/thread-inspector-preview", () => ({
  ThreadInspectorPreview: () => {
    mocks.nativeRoute();
    throw new Error("Agent route reached ordinary preview controls");
  },
}));
vi.mock("../threads/NewTaskDraftRouteScreen", () => ({
  NewTaskDraftRouteScreen: () => {
    mocks.nativeRoute();
    throw new Error("Agent route reached ordinary draft controls");
  },
}));
vi.mock("../../state/new-task-draft-key", () => ({ restoredNewTaskDraftKey: vi.fn() }));
vi.mock("../../state/pending-thread-creation", () => ({
  clearPendingThreadCreationOutcome: vi.fn(),
}));
vi.mock("../../state/recover-failed-thread-draft", () => ({ recoverFailedThreadDraft: vi.fn() }));
vi.mock("../../state/use-vcs-action-state", () => ({
  dismissGitActionResult: vi.fn(),
  useGitActionProgress: vi.fn(),
}));
vi.mock("../../state/vcs", () => ({ vcsEnvironment: vi.fn() }));
vi.mock("../../components/LoadingScreen", () => ({ LoadingScreen: vi.fn() }));
vi.mock("../connection/connectionTone", () => ({ connectionTone: vi.fn() }));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useRemoteConnections: vi.fn(),
  useRemoteConnectionStatus: vi.fn(),
  useRemoteEnvironmentRuntime: vi.fn(),
  useSavedEnvironmentLabels: () => new Map(),
}));
vi.mock("../../state/use-terminal-session", () => ({ useKnownTerminalSessions: vi.fn() }));
vi.mock("../../lib/uuid", () => ({ uuidv4: vi.fn() }));
vi.mock("../../state/assets", () => ({ useAssetUrl: () => null }));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: vi.fn(),
  useEnvironmentScope: vi.fn(),
}));
vi.mock("../../state/use-thread-detail", () => ({
  useSelectedThreadDetailState: vi.fn(),
  useQuietThreadStructure: () => (mocks.projection ? { projection: mocks.projection } : null),
  useThreadOutline: (ref: { environmentId: EnvironmentId; threadId: ThreadId }) => {
    mocks.threadTarget(ref.environmentId, ref.threadId);
    return mocks.projection ? { projection: mocks.projection } : null;
  },
  useThreadDetailState: ({
    environmentId,
    threadId,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
  }) => {
    mocks.threadTarget(environmentId, threadId);
    return {
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.fromNullishOr(mocks.projection),
      status: "live",
    };
  },
  useTimelineTurnItems: () => mocks.projection?.visibleTurnItems ?? [],
}));
vi.mock("../../state/use-thread-selection", async () => ({
  ThreadSelectionParamsContext: (await import("react")).createContext(null),
  useThreadSelection: vi.fn(),
}));
vi.mock("../threads/GitActionProgressOverlay", () => ({ GitActionProgressOverlay: vi.fn() }));
vi.mock("../terminal/terminalMenu", () => ({
  buildTerminalMenuSessions: vi.fn(),
  nextOpenTerminalId: vi.fn(),
  resolveProjectScriptTerminalId: vi.fn(),
}));
vi.mock("../terminal/terminalLaunchContext", () => ({
  resolvePreferredThreadWorktreePath: vi.fn(),
  stagePendingTerminalLaunch: vi.fn(),
}));
vi.mock("../terminal/terminalDebugLog", () => ({ terminalDebugLog: vi.fn() }));
vi.mock("../threads/NewTaskDraftRouteScreen", () => ({ NewTaskDraftRouteScreen: vi.fn() }));
vi.mock("../threads/ThreadDetailScreen", () => ({ ThreadDetailScreen: vi.fn() }));
vi.mock("../threads/git/GitOverviewSheet", () => ({ GitOverviewSheet: vi.fn() }));
vi.mock("../../state/use-selected-thread-git-actions", () => ({
  useSelectedThreadGitActions: vi.fn(),
}));
vi.mock("../../state/use-selected-thread-git-state", () => ({
  useSelectedThreadGitState: vi.fn(),
}));
vi.mock("../../state/use-selected-thread-requests", () => ({
  useSelectedThreadRequests: vi.fn(),
  useThreadRequests: () => ({ activePendingApproval: null, activePendingUserInput: null }),
}));
vi.mock("../threads/PendingApprovalCard", () => ({ PendingApprovalCard: () => null }));
vi.mock("../threads/PendingUserInputCard", () => ({ PendingUserInputCard: () => null }));
vi.mock("../../state/use-selected-thread-worktree", () => ({ useSelectedThreadWorktree: vi.fn() }));
vi.mock("../../state/use-thread-composer-state", () => ({ useThreadComposerState: vi.fn() }));
vi.mock("../threads/threadContentPresentation", () => ({
  projectThreadContentPresentation: vi.fn(),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: vi.fn(() => ({ appearance: { baseFontSize: 14 } })),
  useAndroidFloatingTabs: () => false,
}));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: vi.fn(),
  useAdaptiveWorkspacePaneRole: vi.fn(),
  useRegisterWorkspaceInspector: vi.fn(),
}));
vi.mock("../files/thread-file-navigator-pane", () => ({ ThreadFileNavigatorPane: vi.fn() }));
vi.mock("../threads/thread-inspector-preview", () => ({
  InspectorContentScope: vi.fn(),
  ThreadInspectorHeader: vi.fn(),
  ThreadInspectorPreview: vi.fn(),
}));
vi.mock("../layout/workspace-inspector-sheet", async () => ({
  InspectorSheetContext: (await import("react")).createContext(null),
}));
vi.mock("../threads/thread-inspector-content-stack", () => ({
  ThreadInspectorContentStack: vi.fn(),
}));
vi.mock("../threads/thread-route-hydration", () => ({ threadRouteIsHydrating: vi.fn() }));
vi.mock("../threads/ThreadHeader", () => ({ ThreadHeader: vi.fn() }));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useAndroidWorkspaceBack: vi.fn(),
  useWorkspaceListNavigation: vi.fn(),
}));
let root: Root;
let container: HTMLDivElement;
const environmentId = EnvironmentId.make("test-environment");
const threadId = ThreadId.make("agent-thread");
function itemBase(id: string, targetThreadId = threadId) {
  const timestamp = DateTime.makeUnsafe("2026-10-24T12:00:00.000Z");
  return {
    id: TurnItemId.make(id),
    threadId: targetThreadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed" as const,
    title: null,
    startedAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
  };
}
function threadProjection(
  targetThreadId = threadId,
  items: OrchestrationV2TurnItem[] = [],
): OrchestrationV2ThreadProjection {
  return {
    thread: { ...makeRawThreadShell({ id: targetThreadId }), lastVisitedAt: null },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: items,
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: items.map((item, position) => ({
      item,
      position,
      visibility: "local",
      sourceThreadId: targetThreadId,
      sourceItemId: item.id,
    })),
    updatedAt: DateTime.makeUnsafe("2026-10-24T12:00:00.000Z"),
  };
}
// Stands in for the ordinary thread screen: it reads what Nia's route supplies through context.
function ThreadScreenProbe({ shownThreadId }: { shownThreadId: ThreadId | null }) {
  const slots = use(ThreadScreenSlotsContext);
  const mapFeedItems = use(ThreadFeedItemsMapContext);
  const selection = use(ThreadSelectionParamsContext);
  const rows = mocks.projection?.visibleTurnItems ?? [];
  if (slots === null) return <p>Ordinary thread screen</p>;
  return (
    <div data-shown={shownThreadId} data-selected={String(selection?.threadId)}>
      <h1>{slots.title}</h1>
      {(mapFeedItems === null ? rows : mapFeedItems(rows, null)).map((row) => (
        <div key={row.item.id} data-item-id={row.item.id}>
          {row.item.type === "assistant_message" || row.item.type === "user_message"
            ? row.item.text
            : row.item.type}
        </div>
      ))}
      <slots.Composer
        bottomInset={0}
        contentMaxWidth={undefined}
        onHeightChange={() => undefined}
        onEditorFocusChange={() => undefined}
        onSent={mocks.composerSent}
      />
    </div>
  );
}
const renderNiaRoute = (routeThreadId: ThreadId) =>
  root.render(
    <D4AgentRoute environmentId={environmentId} threadId={routeThreadId}>
      {(shown) => <ThreadScreenProbe shownThreadId={shown} />}
    </D4AgentRoute>,
  );
const renderComposer = (
  state: D4AgentState,
  options: Pick<ThreadComposerSlotProps, "running" | "insertQuoteRef"> & {
    readonly onOpenApprovals?: () => void;
  } = {},
) =>
  root.render(
    <D4AgentComposer
      environmentId={environmentId}
      state={state}
      refresh={mocks.refresh}
      onSessionSent={() => undefined}
      bottomInset={0}
      contentMaxWidth={undefined}
      onHeightChange={() => undefined}
      onEditorFocusChange={() => undefined}
      onSent={mocks.composerSent}
      {...options}
    />,
  );
const shownThread = () =>
  container.querySelector<HTMLElement>("[data-shown]")?.dataset.shown ?? null;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.projection = threadProjection();
  mocks.feed.mockClear();
  mocks.composerSent.mockClear();
  mocks.threadTarget.mockClear();
  mocks.resolve.mockClear();
  mocks.connectionPhase = "connected";
  mocks.send.mockClear();
  mocks.updateSettings.mockClear();
  mocks.undo.mockClear();
  mocks.switchContext.mockClear();
  mocks.newSession.mockClear();
  mocks.closeSession.mockClear();
  mocks.projects = [];
  mocks.projectContexts = {};
  mocks.refresh.mockClear();
  mocks.threadShells.mockClear();
  mocks.stateQuery.mockClear();
  mocks.detail = null;
  mocks.identityMissing = false;
  mocks.identityPending = false;
  mocks.routeShellMissing = false;
  mocks.lastVisitedAt = null;
  mocks.stateUnavailable = false;
  mocks.statePending = false;
  mocks.nativeRoute.mockClear();
  mocks.allowed = true;
  mocks.enabled = true;
  mocks.configLoaded = true;
  mocks.monitorEnabled = true;
  mocks.taskModelSelection = null;
  mocks.providers = [];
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("refreshes an open CTO result after completion without collapsing its details", async () => {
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Hide action details");
  expect(container.textContent).toContain("Action log only: First line\nSecond line");
  expect(container.textContent).not.toContain("First line\\nSecond line");
  expect(container.textContent).toContain("Review slow question");
});

it("shows the routed Nia session on the ordinary thread screen with Nia's composer", async () => {
  const oldThreadId = ThreadId.make("old-global-session");
  mocks.state = {
    ...mocks.state!,
    chatThreadIds: [oldThreadId, threadId],
    transcript: [
      {
        id: "stale",
        role: "assistant",
        context: "Global",
        text: "State transcript must not render",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
    ],
  };
  mocks.projection = threadProjection(oldThreadId, [
    {
      ...itemBase("reply", oldThreadId),
      type: "assistant_message",
      messageId: MessageId.make("reply"),
      text: "Ordinary projected reply",
      streaming: false,
    },
    {
      ...itemBase("d4-overview:1", oldThreadId),
      title: "Overview",
      type: "notification",
      source: { kind: "system" },
      outcome: "completed",
      summary: "Overview",
      detail: "Server overview line",
    },
    {
      ...itemBase("html", oldThreadId),
      type: "dynamic_tool",
      toolName: "html_render",
      input: {},
      output: { htmlRender: { attachmentId: "nia-chart", title: "Nia chart", height: 320 } },
    },
    {
      ...itemBase("command", oldThreadId),
      type: "command_execution",
      input: "pwd",
      output: "/workspace",
      exitCode: 0,
    },
  ]);
  await act(() => renderNiaRoute(oldThreadId));
  expect(mocks.threadTarget).toHaveBeenCalledWith(environmentId, oldThreadId);
  expect(shownThread()).toBe(oldThreadId);
  expect(container.querySelector<HTMLElement>("[data-selected]")?.dataset.selected).toBe(
    oldThreadId,
  );
  expect(container.querySelector("h1")?.textContent).toBe("Nia");
  expect(container.textContent).toContain("Ordinary projected reply");
  // Overviews are system notifications on the thread; the chat leaves them to History.
  expect(container.querySelector('[data-item-id="d4-overview:1"]')).toBeNull();
  expect(container.querySelector('[data-item-id="html"]')).not.toBeNull();
  expect(container.querySelector('[data-item-id="command"]')).not.toBeNull();
  expect(container.textContent).not.toContain("State transcript must not render");
  expect(container.querySelector('textarea[aria-label="Message Nia"]')).not.toBeNull();
});

it("keeps current-context reports in History and out of the chat feed", async () => {
  mocks.state = {
    ...mocks.state!,
    transcript: [
      {
        id: "report:global",
        role: "system",
        context: "Global",
        text: "Research report is ready",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
      {
        id: "report:other",
        role: "system",
        context: "Dimaggi",
        text: "Other context report",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
      {
        id: "duplicate",
        role: "assistant",
        context: "Global",
        text: "Duplicate state reply",
        createdAt: "2026-10-24T12:00:00.000Z",
        links: [],
      },
    ],
  };
  await act(() => renderNiaRoute(threadId));
  expect(container.textContent).not.toContain("Research report is ready");
  expect(container.textContent).not.toContain("Other context report");
  expect(container.textContent).not.toContain("Duplicate state reply");
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
  expect(container.textContent).toContain("Research report is ready");
  expect(container.textContent).not.toContain("Other context report");
  expect(container.textContent).not.toContain("Duplicate state reply");
});

it("highlights a new reply until visited and keeps task controls out of the composer", async () => {
  mocks.projection = threadProjection(threadId, [
    {
      ...itemBase("reply"),
      type: "assistant_message",
      messageId: MessageId.make("reply"),
      text: "Ready",
      streaming: false,
    },
  ]);
  const home = () => root.render(<D4AgentEntry environmentId={environmentId} />);
  await act(home);
  expect(container.textContent).not.toContain("Updates");
  expect(container.querySelector('button[aria-label$="Updates"]')).not.toBeNull();
  expect(container.querySelector(".bg-blue-500")).not.toBeNull();
  mocks.lastVisitedAt = "2026-10-24T12:00:00.000Z";
  await act(home);
  expect(container.querySelector('button[aria-label$="Updates"]')).toBeNull();
  expect(container.querySelector(".bg-blue-500")).toBeNull();
  await act(() => renderComposer(mocks.state!));
  expect(container.querySelector('button[aria-label="Scheduled tasks"]')).toBeNull();
  const onOpenApprovals = vi.fn();
  await act(() =>
    renderComposer(
      {
        ...mocks.state!,
        actionLog: [
          {
            id: "send-1",
            type: "send",
            targetId: ThreadId.make("target-thread"),
            preview: "Continue the interrupted run",
            status: "pending",
            createdAt: "2026-10-24T12:00:00.000Z",
            resolvedAt: null,
          },
        ],
      },
      { onOpenApprovals },
    ),
  );
  const reviewButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="1 approval waiting for you"]',
  );
  expect(reviewButton).not.toBeNull();
  await act(async () => reviewButton!.click());
  expect(onOpenApprovals).toHaveBeenCalledOnce();
});

it("shows the earlier conversation while a new Nia session is still empty", async () => {
  const waitingNotice = {
    ...itemBase("forgotten:1"),
    type: "notification" as const,
    source: { kind: "system" as const },
    outcome: "completed" as const,
    summary: "Waiting",
    detail: "Waiting",
  };
  mocks.state = {
    ...mocks.state!,
    chatThreadIds: [ThreadId.make("previous-nia"), threadId],
    transcript: [
      {
        id: "older-reply",
        role: "assistant",
        context: "Global",
        text: "Said two sessions ago",
        createdAt: "2020-01-01T00:00:00.000Z",
        links: [],
      },
    ],
    waitingThreads: [
      {
        threadId: ThreadId.make("disk"),
        title: "Disk",
        completedAt: "2026-10-26T12:30:00.000Z",
      },
    ],
  };
  for (const items of [[], [waitingNotice]]) {
    mocks.projection = threadProjection(threadId, items);
    await act(() => renderNiaRoute(threadId));
    expect(shownThread()).toBe(threadId);
    expect(container.textContent).toContain("Said two sessions ago");
    expect(container.textContent).toContain("Waiting on you");
  }
});

it("follows Nia's active session after context changes while retaining an explicit historical route", async () => {
  const historical = ThreadId.make("historical-nia");
  mocks.state = { ...mocks.state!, chatThreadIds: [historical, threadId] };
  const renderRoute = () => renderNiaRoute(historical);
  await act(renderRoute);
  expect(shownThread()).toBe(historical);
  mocks.state = { ...mocks.state!, threadId: ThreadId.make("rotated-global") };
  await act(renderRoute);
  expect(shownThread()).toBe(historical);
  mocks.state = { ...mocks.state!, brainContext: "YB", threadId: ThreadId.make("yb-session") };
  await act(renderRoute);
  expect(shownThread()).toBe("yb-session");
  mocks.state = { ...mocks.state!, threadId: ThreadId.make("rotated-yb") };
  await act(renderRoute);
  expect(shownThread()).toBe("rotated-yb");
});

it("shows the active Nia session after sending from an archived route", async () => {
  const historical = ThreadId.make("historical-nia");
  mocks.state = { ...mocks.state!, chatThreadIds: [historical, threadId] };
  await act(() => renderNiaRoute(historical));
  expect(shownThread()).toBe(historical);
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Show the current work",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  mocks.threadTarget.mockClear();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Send")!
      .click(),
  );
  expect(shownThread()).toBe(threadId);
  // The screen follows its feed to the end so the reply shows as it arrives.
  expect(mocks.composerSent).toHaveBeenCalledOnce();
});

it("keeps open sessions out of the chat panel", async () => {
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
  expect(container.textContent).not.toContain("New session");
  expect(container.textContent).not.toContain("Open sessions");
});

it("settings show session usage and close only the selected context after an explicit click", async () => {
  await act(() =>
    root.render(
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
    ),
  );
  expect(container.textContent).toContain("Open sessions · 1/4");
  expect(mocks.closeSession).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent?.includes("Open sessions"))!
      .click(),
  );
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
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

it("keeps the live waiting message inside the thread feed until the last thread clears", async () => {
  const row = {
    threadId: ThreadId.make("run:disk"),
    title: "Fix Data Disk Errors",
    completedAt: "2026-10-26T12:30:00.000Z",
  };
  mocks.state = { ...mocks.state!, waitingThreads: [row] };
  await act(() => renderNiaRoute(threadId));
  const message = container.querySelector("[data-item-id]");
  expect(message?.textContent).toContain("Waiting on you");
  expect(message?.textContent).toContain(
    `[Fix Data Disk Errors](t3-thread://v2/${environmentId}/run:disk)`,
  );
  mocks.state = { ...mocks.state!, waitingThreads: [] };
  await act(() => renderNiaRoute(threadId));
  expect(container.textContent).not.toContain("Waiting on you");
  expect(container.textContent).not.toContain(row.title);
});

it("sends an agent draft only on explicit submit and preserves the single-chat route", async () => {
  await act(() => renderNiaRoute(threadId));
  const input = container.querySelector(
    'textarea[aria-label="Message Nia"]',
  ) as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Research the question",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(mocks.send).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === "Send")!.click(),
  );
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      text: "Research the question",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      expectedContext: mocks.state!.brainContext,
      expectedThreadId: mocks.state!.threadId,
    },
  });
  expect(input.value).toBe("");
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("saves the picked task model on the server without changing Nia's chat model", async () => {
  const worker = {
    instanceId: ProviderInstanceId.make("native-worker"),
    model: "alternate-worker",
  };
  mocks.providers = [
    {
      instanceId: worker.instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-28T00:00:00.000Z",
      models: [
        {
          slug: worker.model,
          name: "Alternate worker",
          isCustom: false,
          capabilities: null,
        },
      ],
      skills: [],
      slashCommands: [],
    },
  ];
  await act(() => renderComposer(mocks.state!));
  const press = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
  await act(async () => press("Chat model").click());
  await act(async () =>
    press(
      `Task · ${DEFAULT_D4_AGENT_TASK_MODEL_SELECTION.instanceId} · ${DEFAULT_D4_AGENT_TASK_MODEL_SELECTION.model}`,
    ).click(),
  );
  expect(document.body.textContent).toContain("Alternate worker");
  const workerLabel = [...document.querySelectorAll<HTMLElement>("*")]
    .reverse()
    .find((item) => item.textContent === "Alternate worker")!;
  await act(async () => workerLabel.closest<HTMLElement>("button, [role='radio']")!.click());
  expect(mocks.updateSettings).toHaveBeenCalledWith({
    environmentId,
    input: {
      patch: {
        d4Agent: expect.objectContaining({
          modelSelection: DEFAULT_SERVER_SETTINGS.d4Agent.modelSelection,
          taskModelSelection: worker,
        }),
      },
    },
  });
  expect(mocks.send).not.toHaveBeenCalled();
});

it("removes a picked file and preserves an attachment-only draft across a failed send", async () => {
  await act(() => renderComposer(mocks.state!));
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
  await act(async () => button("Choose Files").click());
  await act(async () => button("event.ics").click());
  expect(button("Send").disabled).toBe(true);
  await act(async () => button("Choose Files").click());
  mocks.send.mockRejectedValueOnce(new Error("offline"));
  await act(async () => button("Send").click());
  expect(button("event.ics")).toBeDefined();
  await act(async () => button("Send").click());
  expect(mocks.send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        text: "",
        attachments: [{ id: "uploaded", name: "event.ics", type: "file" }],
      }),
    }),
  );
  expect(button("event.ics")).toBeUndefined();
});

it("queues a readable quote in Nia's own draft while a turn is running", async () => {
  const insertQuoteRef: NonNullable<ThreadComposerSlotProps["insertQuoteRef"]> = { current: null };
  await act(() => renderComposer(mocks.state!, { running: true, insertQuoteRef }));
  const quote = serializeAssistantCitation({
    version: 1,
    environmentId,
    threadId,
    messageId: MessageId.make("response"),
    text: "Sunnyvale",
    start: 0,
    end: 9,
    prefix: "",
    suffix: "",
  });
  await act(() => {
    expect(insertQuoteRef.current?.(quote)).toBe(true);
  });
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')!;
  expect(input.value.trim()).toBe("> Sunnyvale");
  const queue = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Queue",
  );
  await act(async () => queue!.click());
  expect(mocks.send).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        text: "> Sunnyvale",
        followUpBehavior: "queue",
      }),
    }),
  );
});

it("always shows a concrete task model and dictates into the Nia draft", async () => {
  await act(() => renderComposer(mocks.state!));
  const press = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  expect(container.textContent).not.toContain("Task ·");
  await act(async () => press("Chat model")!.click());
  expect(
    press(
      `Task · ${DEFAULT_D4_AGENT_TASK_MODEL_SELECTION.instanceId} · ${DEFAULT_D4_AGENT_TASK_MODEL_SELECTION.model}`,
    ),
  ).toBeDefined();
  await act(async () => press("Start dictation")!.click());
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')!;
  expect(input.value).toBe("Dictated request");
  await act(async () => press("Send")!.click());
  expect(mocks.send).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      text: "Dictated request",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      expectedContext: mocks.state!.brainContext,
      expectedThreadId: mocks.state!.threadId,
    },
  });
});

it("sends the human-edited rewrite only after explicit Send", async () => {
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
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
    [...container.querySelectorAll("button")].find((item) => item.textContent === "Send")!.click(),
  );
  expect(mocks.resolve).toHaveBeenCalledWith({
    environmentId,
    input: { actionId: "edited", decision: "approve", editedText: "Human-edited instruction" },
  });
});

it.each(["research", "pipeline"] as const)(
  "shows the final %s prompt, target, pipeline and model before approval",
  async (type) => {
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
      ...(type === "research"
        ? {
            launch: {
              projectId: ProjectId.make("target-project"),
              workspaceRoot: "/work/research",
              workspace: "worktree" as const,
              runtimeMode: "approval-required",
              mode: "single" as const,
              modelSelection: {
                instanceId: ProviderInstanceId.make("codex-instance"),
                model: "gpt-test",
                options: [{ id: "reasoningEffort", value: "high" }],
              },
              prompt: "Resolved research instructions",
            },
          }
        : {}),
      status: "pending",
      createdAt,
      resolvedAt: null,
    };
    await act(() =>
      root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />),
    );
    expect(mocks.resolve).not.toHaveBeenCalled();
    // A pending launch shows its details without a separate review step.
    expect(container.textContent).toContain(type === "research" ? "Research" : "Pipeline");
    expect(container.textContent).toContain("Target project · Research lab");
    expect(container.textContent).toContain("Pipeline · research:focused");
    expect(container.textContent).toContain("Model · codex-instance · gpt-test");
    expect(container.textContent).toContain("Task model option · reasoningEffort: high");
    if (type === "research") {
      expect(container.textContent).toContain("Folder · /work/research (new worktree)");
      expect(container.textContent).toContain("Runtime · approval-required");
      expect(container.textContent).toContain("Resolved research instructions");
      expect(container.textContent).not.toContain("Detailed approved research prompt");
    } else {
      expect(container.textContent).toContain("Detailed approved research prompt");
    }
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Review action")!
      .click(),
  );
  expect(container.textContent).toContain("Task model option · reasoningEffort: high");
  expect(container.textContent).toContain("Schedule · Mon, Wed at 09:30 (server time)");
});

it("restores an automatically archived thread only after Undo archive", async () => {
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
  expect(mocks.undo).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Undo archive")!
      .click(),
  );
  expect(mocks.undo).toHaveBeenCalledWith({ environmentId, input: { actionId: "archived" } });
});

it("opens the existing Nia thread with read-only permissions and no full state", async () => {
  mocks.allowed = false;
  mocks.stateUnavailable = true;
  await act(() => root.render(<D4AgentEntry environmentId={environmentId} />));
  await act(async () => container.querySelector("button")!.click());
  expect(mocks.navigate).toHaveBeenCalledWith(`/threads/${environmentId}/${threadId}`);
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it("waits for a connection before opening Nia with cached configuration", async () => {
  mocks.state = { ...mocks.state!, threadId: null, projectId: null };
  mocks.connectionPhase = "connecting";
  await act(() => root.render(<D4AgentEntry environmentId={environmentId} />));
  await act(async () => container.querySelector("button")!.click());
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();

  mocks.connectionPhase = "connected";
  await act(() => root.render(<D4AgentEntry environmentId={environmentId} />));
  await act(async () => container.querySelector("button")!.click());
  expect(mocks.resolve).toHaveBeenCalledOnce();
  expect(mocks.navigate).toHaveBeenCalledWith(`/threads/${environmentId}/${threadId}`);
});

it("does not open Settings from an offline environment with Nia off", async () => {
  mocks.enabled = false;
  mocks.connectionPhase = "disconnected";
  await act(() => root.render(<D4AgentEntry environmentId={environmentId} />));
  const entry = container.querySelector("button")!;
  expect(entry.textContent).toBe("Nia · Offline");
  await act(async () => entry.click());
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("pins the agent above filters in the actual mobile HomeScreen", async () => {
  const noop = vi.fn();
  mocks.navigationProjects = [
    { id: ProjectId.make("agent-project"), title: "Owned agent project" },
    { id: ProjectId.make("ordinary-project"), title: "Ordinary project" },
  ];
  const registry = AtomRegistry.make();
  const projects = registry.get(environmentProjects.normalProjectsAtom);
  expect(registry.get(environmentProjects.projectsAtom)).toHaveLength(2);
  const props = {
    projects,
    threads: [
      makeThreadShellFixture({
        id: ThreadId.make("ordinary"),
        projectId: ProjectId.make("project"),
        environmentId,
        title: "Ordinary thread",
      }),
    ],
    pendingTasks: [],
    visible: true,
    catalogState: {
      hasConnections: true,
      hasReadyEnvironment: true,
      isLoadingConnections: false,
      hasConnectingEnvironment: false,
      hasSyncingConnectedEnvironment: false,
      connectingEnvironments: [],
      connectionState: "connected",
      connectionError: null,
      networkStatus: "online",
      hasLoadedShellSnapshot: true,
      hasPendingShellSnapshot: false,
      shellSnapshotError: null,
    },
    environments: [
      { environmentId, label: "Local", icon: "laptopcomputer", connectionState: "connected" },
    ],
    searchQuery: "",
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    projectSortOrder: "updated_at",
    projectGroupingMode: "separate",
    onSearchQueryChange: noop,
    onEnvironmentChange: noop,
    onProjectChange: noop,
    onAddConnection: noop,
    onOpenSettings: noop,
    onStartNewTask: noop,
    onSelectThread: noop,
    onArchiveThread: noop,
    onDeleteThread: noop,
    onSettleThread: async () => true,
    onSnoozeThread: async () => true,
    onUnsnoozeThread: async () => true,
    onUnsettleThread: noop,
    onPinThread: async () => true,
    onUnpinThread: async () => true,
    onSetThreadAutoSettle: async () => true,
    onMoveThread: async () => true,
    onRenameThread: noop,
    onRegenerateThreadTitle: async () => true,
    onSelectPendingTask: noop,
    onDeletePendingTask: noop,
    onNewThreadOnBranch: noop,
    onNewThreadInProject: noop,
    selection: IDLE_THREAD_SELECTION,
    onSelectionChange: noop,
    bulkActions: {
      settleThreads: async () => 0,
      unsettleThreads: async () => 0,
      snoozeThreads: async () => 0,
      unsnoozeThreads: async () => 0,
      pinThreads: async () => 0,
      unpinThreads: async () => 0,
      regenerateThreadTitles: async () => 0,
      markThreadsUnread: async () => 0,
      archiveThreads: async () => 0,
      confirmDeleteThreads: noop,
    },
    onOpenThread: noop,
  } satisfies React.ComponentProps<typeof HomeScreen>;
  await act(() => root.render(<HomeScreen {...props} />));
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons[0]?.textContent).toBe("Nia");
  expect(container.textContent).toContain("Ordinary project");
  expect(container.textContent).not.toContain("Owned agent project");
  registry.dispose();
  expect(buttons.map((button) => button.textContent)).toContain("All projects");
  await act(() => buttons[0]!.click());
  expect(mocks.navigate).toHaveBeenCalledWith(`/threads/${environmentId}/${threadId}`);
});

it("keeps only the selected environment agent entry at the top of mobile home", async () => {
  const other = EnvironmentId.make("other");
  await act(() =>
    root.render(
      <D4AgentHomeHeader
        environments={[
          { environmentId, label: "Local" },
          { environmentId: other, label: "Remote" },
        ]}
        selectedEnvironmentId={environmentId}
      >
        <button>Projects</button>
      </D4AgentHomeHeader>,
    ),
  );
  expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "Nia · Local",
    "Projects",
  ]);
});

it("puts every environment's Nia entry in one compact row on mobile home", async () => {
  const other = EnvironmentId.make("other");
  await act(() =>
    root.render(
      <D4AgentHomeHeader
        environments={[
          { environmentId, label: "Local" },
          { environmentId: other, label: "Remote" },
        ]}
        selectedEnvironmentId={null}
      />,
    ),
  );
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Nia · Local", "Nia · Remote"]);
  expect(buttons[0]?.parentElement?.parentElement).toBe(buttons[1]?.parentElement?.parentElement);
});

it("opens an ordinary listed thread while Nia identity is pending", async () => {
  mocks.identityMissing = true;
  mocks.identityPending = true;
  await act(() =>
    root.render(
      <D4AgentRoute environmentId={environmentId} threadId={ThreadId.make("ordinary")}>
        {() => <span>Ordinary chat</span>}
      </D4AgentRoute>,
    ),
  );
  expect(container.textContent).toBe("Ordinary chat");
});

it("keeps a disabled historical agent route on Nia's screen with sending disabled", async () => {
  mocks.enabled = false;
  mocks.state = {
    ...mocks.state!,
    projectId: ProjectId.make("agent-project"),
    threadId: null,
    chatThreadIds: [threadId],
  };
  await act(() => renderNiaRoute(threadId));
  expect(shownThread()).toBe(threadId);
  expect(container.querySelector("h1")?.textContent).toBe("Nia");
  expect(
    container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')?.disabled,
  ).toBe(true);
  expect(mocks.send).not.toHaveBeenCalled();
});

it("reloads an idle-closed archived agent chat without mounting the native missing-thread fallback", async () => {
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
  mocks.projection = threadProjection(threadId, [
    {
      ...itemBase("retained"),
      type: "assistant_message",
      messageId: MessageId.make("retained"),
      text: "Retained conversation",
      streaming: false,
    },
  ]);
  function NativeMissingRoute() {
    mocks.nativeRoute();
    return <button>Initialize Git</button>;
  }
  const renderRoute = () =>
    root.render(
      <D4AgentRoute environmentId={environmentId} threadId={threadId}>
        {(shown) =>
          shown === null ? <NativeMissingRoute /> : <ThreadScreenProbe shownThreadId={shown} />
        }
      </D4AgentRoute>,
    );
  await act(renderRoute);
  expect(mocks.nativeRoute).not.toHaveBeenCalled();
  mocks.stateUnavailable = false;
  mocks.statePending = false;
  await act(renderRoute);
  expect(shownThread()).toBe(threadId);
  expect(container.textContent).toContain("Retained conversation");
  expect(container.textContent).not.toContain("Initialize Git");
  expect(mocks.nativeRoute).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("inserts a scoped stable mention and sends its id after the target is renamed", async () => {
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
  const renderChat = () => renderComposer(mocks.state!);
  await act(renderChat);
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(() => {
    setter.call(input, "@");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.textContent).toContain("Original title");
  expect(container.textContent).not.toContain("Hidden title");
  expect(container.innerHTML).not.toContain("secret-target");
  expect(container.textContent).not.toContain("Hidden project");
  await act(() =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Original title"))!
      .click(),
  );
  expect(input.value).toBe("[[thread:stable-target]] ");
  mocks.threads[0] = { ...mocks.threads[0]!, title: "Renamed target" };
  await act(renderChat);
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Send")!
      .click(),
  );
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      text: "[[thread:stable-target]]",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      expectedContext: "YB",
      expectedThreadId: mocks.state!.threadId,
    },
  });
});

it("keeps the draft and says why when another client changed Nia's context first", async () => {
  mocks.refresh.mockClear();
  mocks.send.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new D4AgentError({ reason: "stale" })),
  } as never);
  await act(() => renderComposer(mocks.state!));
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(() => {
    setter.call(input, "Global-only draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Send")!
      .click(),
  );
  expect(mocks.send).toHaveBeenCalledWith({
    environmentId,
    input: {
      text: "Global-only draft",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      expectedContext: "Global",
      expectedThreadId: threadId,
    },
  });
  expect(input.value).toBe("Global-only draft");
  expect(container.textContent).toContain("Nia's context or session changed");
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("keeps a failed draft and distinguishes exhausted worker quota", async () => {
  const worker = {
    instanceId: ProviderInstanceId.make("native-worker"),
    model: "worker-model",
  };
  mocks.taskModelSelection = worker;
  mocks.providers = [
    {
      instanceId: worker.instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-28T00:00:00.000Z",
      models: [{ slug: worker.model, name: "Worker", isCustom: false, capabilities: null }],
      skills: [],
      slashCommands: [],
      usageLimits: {
        checkedAt: "2026-10-28T00:00:00.000Z",
        windows: [
          {
            id: "session",
            kind: "session",
            label: "Session",
            usedPercent: 100,
            resetsAt: "2099-01-01T00:00:00.000Z",
          },
        ],
      },
    },
  ];
  mocks.send.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new D4AgentError({ reason: "provider-unavailable" })),
  } as never);
  await act(() => renderComposer(mocks.state!));
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Keep this draft",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === "Send")!.click(),
  );
  expect(input.value).toBe("Keep this draft");
  expect(container.textContent).toContain("out of quota");
  expect(container.textContent).not.toContain("not authenticated");
});

it("keeps a draft bound to its context until the user reassigns it", async () => {
  const render = (state: typeof mocks.state) => act(() => renderComposer(state!));
  await render(mocks.state);
  const input = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Nia"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(() => {
    setter.call(input, "Global-only draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const moved = {
    ...mocks.state!,
    brainContext: "Dimaggi" as const,
    threadId: ThreadId.make("dimaggi-session"),
  };
  await render(moved);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
  expect(input.value).toBe("Global-only draft");
  expect(container.textContent).toContain(
    "You wrote this draft while Nia was in Global. Nia is now in Dimaggi.",
  );
  expect(button("Send").disabled).toBe(true);
  await act(async () => button("Use in Dimaggi").click());
  await act(async () => button("Send").click());
  expect(mocks.send).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      text: "Global-only draft",
      taskModelSelection: DEFAULT_D4_AGENT_TASK_MODEL_SELECTION,
      expectedContext: "Dimaggi",
      expectedThreadId: "dimaggi-session",
    },
  });
});

it("does not invent an original message for a heartbeat action", async () => {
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Original");
  expect(container.textContent).not.toContain("Send original");
  expect(container.textContent).toContain("Detailed rewritten request");
  expect(mocks.resolve).not.toHaveBeenCalled();
});

it("shows the request a pending context switch will resend without expanding the card", async () => {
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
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

it("asks before creating a thread and then links the thread it created", async () => {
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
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
  await act(() => root.render(<D4AgentPanel environmentId={environmentId} threadId={threadId} />));
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Open thread")!
      .click(),
  );
  expect(mocks.navigate).toHaveBeenCalledWith(
    `/threads/${environmentId}/${encodeURIComponent("d4-action:start-1")}`,
  );
});
