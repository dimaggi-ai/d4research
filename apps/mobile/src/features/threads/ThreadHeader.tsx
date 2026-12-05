import { useGT, useMessages } from "gt-react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export type ThreadBrowserHeaderControl = {
  readonly openTabs: number;
  readonly onOpen: () => void;
};

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly browser?: ThreadBrowserHeaderControl | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const items: AppBarMenuItem[] = [
    ...(props.browser
      ? [
          {
            id: "browser",
            title: gt("Browser"),
            icon: "globe",
            subtitle:
              props.browser.openTabs > 0
                ? gt("{count} open", { count: props.browser.openTabs })
                : gt("Opens the server browser"),
            onPress: props.browser.onOpen,
          },
        ]
      : []),
    ...(props.hasThreadCwd
      ? [
          {
            id: "files",
            title: filesVisible ? gt("Close files") : gt("Open files"),
            icon: "folder",
            selected: filesVisible,
            disabled: !props.gitControls.canOpenFiles,
            onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
          },
        ]
      : []),
    ...(terminalMenu
      ? [
          {
            id: "terminal-menu",
            title: terminalMenu.title,
            icon: "terminal",
            items: terminalMenu.items,
          },
        ]
      : []),
    ...(gitMenu
      ? [
          {
            id: "git-menu",
            title: gitMenu.title,
            icon: "point.topleft.down.curvedto.point.bottomright.up",
            items: gitMenu.items,
          },
        ]
      : []),
  ];
  const menus: AppBarMenu[] = items.length
    ? [{ title: gt("Thread controls"), icon: "ellipsis", separateBackground: false, items }]
    : [];

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt("Return to chat"),
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      menus={menus}
      hideBottomBorder
    />
  );
}
