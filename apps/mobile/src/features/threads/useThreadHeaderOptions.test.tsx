import { DEFAULT_TERMINAL_ID } from "@d4research/contracts/terminal";
import { VcsStatusResult } from "@d4research/contracts/git";
import { act } from "react";
import * as Schema from "effect/Schema";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  renderedMenus: [] as ReadonlyArray<AppBarMenu>,
  navigatedRoutes: [] as string[],
}));

vi.mock("@react-navigation/native", () => {
  const navigation = {
    canGoBack: () => true,
    dispatch: () => {},
    goBack: () => {},
    navigate: (route: string) => {
      harness.navigatedRoutes.push(route);
    },
    addListener: () => () => {},
  };
  return {
    StackActions: { replace: () => ({}) },
    useNavigation: () => navigation,
  };
});
vi.mock("../../components/ui/ScreenHeaderButton", () => ({
  ScreenHeaderButton: "ScreenHeaderButton",
}));
vi.mock("../workspace/useAndroidWorkspaceNavigation", () => ({
  useWorkspaceBackNavigation: () => () => {},
}));
vi.mock("../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => () => {} }));

vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
  useEnvironmentScopeDenied: () => false,
}));
// The title menu and PR links reach the connection runtime, which loads Expo native modules.
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { serverEnvironment: { configValueAtom: () => Atom.make(null) } };
});
vi.mock("../../state/shell", () => ({ shellEnvironment: { openInEditor: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => () => {} }));
vi.mock("../../state/entities", () => ({ useThreadShell: () => null }));
vi.mock("../../state/pull-request-observations", () => ({
  useReconciledThreadPullRequests: () => [],
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useRemoteEnvironmentRuntime: () => null,
}));
vi.mock("../home/useThreadListActions", () => ({ useThreadListActions: () => ({}) }));
vi.mock("./CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: import("../../components/ui/AppBar.types").AppBarProps) => {
    harness.renderedMenus = props.menus ?? [];
    return null;
  },
}));
vi.mock("../../components/ui/ScreenHeaderButton", () => ({ ScreenHeaderButton: () => null }));
vi.mock("../layout/workspace/useAndroidWorkspaceNavigation", () => ({
  useWorkspaceBackNavigation: () => () => {},
}));
vi.mock("react-native", () => ({ Alert: { alert: () => {} }, Linking: {}, Platform: {} }));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useWorkspacePaneState: () => ({
    panes: { primarySidebarVisible: false, auxiliaryPaneVisible: false },
  }),
  useAdaptiveWorkspaceLayout: () => ({
    layout: { usesSplitView: false },
    panes: { primarySidebarVisible: false, auxiliaryPaneVisible: false },
    togglePrimarySidebar: () => {},
    toggleAuxiliaryPane: () => {},
  }),
}));
vi.mock("../layout/native-mail-search-toolbar", () => ({
  NATIVE_MAIL_SEARCH_TOOLBAR_SUPPORTED: true,
  createNativeMailSearchToolbarItem: () => ({}),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import { ThreadHeader } from "./ThreadHeader";

const projectScripts: never[] = [];
const decodeVcsStatusResult = Schema.decodeSync(VcsStatusResult);

function status(
  files: ReadonlyArray<string>,
  overrides: Partial<VcsStatusResult> = {},
): VcsStatusResult {
  return decodeVcsStatusResult({
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: true,
    refName: "master",
    hasWorkingTreeChanges: files.length > 0,
    workingTree: {
      files: files.map((path) => ({ path, insertions: 0, deletions: 0 })),
      insertions: 0,
      deletions: 0,
    },
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
    ...overrides,
  });
}

function Header(props: {
  readonly workspaceTools?: boolean;
  readonly onOpenTerminal?: (terminalId?: string | null) => void;
  readonly canOpenTerminal?: boolean;
  readonly canOperateTerminal?: boolean;
  readonly terminalId?: string;
  readonly gitStatus: VcsStatusResult | null;
  readonly title?: string;
}) {
  return (
    <ThreadHeader
      workspaceTools={props.workspaceTools ?? true}
      title={props.title ?? "Thread"}
      subtitle=""
      gitControls={{
        environmentId: "environment-1",
        threadId: "thread-1",
        currentBranch: "master",
        gitStatus: props.gitStatus,
        gitOperationLabel: null,
        onPull: async () => {},
        onRunAction: async () => null,
        canOpenTerminal: props.canOpenTerminal ?? true,
        canOperateTerminal: props.canOperateTerminal ?? true,
        canOpenFiles: true,
        projectScripts,
        terminalSessions: props.terminalId
          ? [
              {
                terminalId: props.terminalId,
                cwd: null,
                status: "running",
                hasRunningSubprocess: false,
                displayLabel: "Terminal",
                updatedAt: null,
              },
            ]
          : [],
        onOpenTerminal: props.onOpenTerminal ?? (() => {}),
        onOpenNewTerminal: () => {},
        onRunProjectScript: async () => {},
      }}
      hasThreadCwd
      cwd="/repo"
      inspectorMode={null}
      onOpenFilesInspector={() => {}}
    />
  );
}

function renderedGitMenuItems() {
  const gitMenu = harness.renderedMenus
    .flatMap((menu) => menu.items)
    .find((item) => item.id === "git-menu");
  return gitMenu && "items" in gitMenu ? gitMenu.items : [];
}

function renderedGitStatusDescription() {
  const status = renderedGitMenuItems()[0];
  return status && "subtitle" in status ? status.subtitle : undefined;
}

let root: Root | null = null;

function render(element: React.ReactElement) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root ??= createRoot(document.createElement("div"));
  act(() => root!.render(element));
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  harness.renderedMenus = [];
  harness.navigatedRoutes = [];
});

describe("ThreadHeader", () => {
  it.each([true, false])(
    "opens scheduled tasks from the menu with workspace tools %s",
    (workspaceTools) => {
      const open = vi.fn();
      render(<Header gitStatus={null} workspaceTools={workspaceTools} onOpenTerminal={open} />);
      const items = harness.renderedMenus.flatMap((menu) => menu.items);
      const tasks = items.find((item) => item.id === "scheduled-tasks");
      if (!tasks || !("onPress" in tasks)) throw new Error("Missing scheduled tasks action");
      if (!workspaceTools) {
        expect(items.map((item) => item.id)).toEqual(["default-terminal", "scheduled-tasks"]);
        const terminal = items[0];
        if (!terminal || !("onPress" in terminal)) throw new Error("Missing terminal action");
        terminal.onPress();
        expect(open).toHaveBeenCalledWith(DEFAULT_TERMINAL_ID);
      } else {
        expect(items.some((item) => item.id === "terminal-menu")).toBe(true);
      }
      tasks.onPress();
      expect(harness.navigatedRoutes.at(-1)).toBe("SettingsScheduledTasks");
    },
  );
  it("lets read-only Nia users observe a live session when the default has exited", () => {
    const actions = () =>
      harness.renderedMenus.flatMap((menu) => menu.items.map((item) => item.id));
    const props = { gitStatus: null, workspaceTools: false, canOperateTerminal: false };
    const open = vi.fn();
    render(<Header {...props} />);
    expect(actions()).toEqual(["scheduled-tasks"]);
    render(<Header {...props} terminalId="term-2" onOpenTerminal={open} />);
    expect(actions()).toEqual(["default-terminal", "scheduled-tasks"]);
    const terminal = harness.renderedMenus.flatMap((menu) => menu.items)[0];
    if (!terminal || !("onPress" in terminal)) throw new Error("Missing terminal action");
    terminal.onPress();
    expect(open).toHaveBeenCalledWith();
    render(<Header {...props} terminalId={DEFAULT_TERMINAL_ID} />);
    expect(actions()).toEqual(["default-terminal", "scheduled-tasks"]);
    render(<Header {...props} terminalId={DEFAULT_TERMINAL_ID} canOpenTerminal={false} />);
    expect(actions()).toEqual(["scheduled-tasks"]);
  });
  it("updates the menu status when Git status changes", () => {
    render(<Header gitStatus={status([])} />);
    expect(renderedGitStatusDescription()).toBe("Clean");

    render(<Header gitStatus={status(["audit.txt"])} />);
    expect(renderedGitStatusDescription()).toBe("1 changed");

    render(<Header gitStatus={status([])} />);
    expect(renderedGitStatusDescription()).toBe("Clean");
  });

  it("preserves the menu status and available actions for equivalent header content", () => {
    render(<Header gitStatus={status([])} />);
    const before = renderedGitMenuItems().map(({ id, title }) => ({ id, title }));

    for (let index = 0; index < 20; index += 1) {
      render(<Header gitStatus={status([])} />);
    }
    expect(renderedGitStatusDescription()).toBe("Clean");
    expect(renderedGitMenuItems().map(({ id, title }) => ({ id, title }))).toEqual(before);
  });

  it("updates menu actions when the default ref changes behind the same label", async () => {
    const pushable = (isDefaultRef: boolean) =>
      status([], {
        isDefaultRef,
        aheadCount: 1,
        hasPrimaryRemote: true,
        pr: {
          state: "open",
          number: 1,
          title: "Change",
          url: "https://example.com/pr/1",
          baseRef: "master",
          headRef: "feature",
        },
      });
    render(<Header gitStatus={pushable(false)} />);
    expect(renderedGitMenuItems()[1]?.title).toBe("Push");

    render(<Header gitStatus={pushable(true)} />);
    expect(renderedGitMenuItems()[1]?.title).toBe("Push");
    const quickAction = renderedGitMenuItems()[1];
    if (!quickAction || !("onPress" in quickAction)) throw new Error("Missing quick action");
    await act(async () => quickAction.onPress());
    expect(harness.navigatedRoutes).toEqual(["GitConfirm"]);
  });
});
