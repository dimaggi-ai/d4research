import { useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_TERMINAL_ID,
  EnvironmentId,
} from "@d4research/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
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
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly browser?: ThreadBrowserHeaderControl | null;
  /** Nia exposes only the default terminal and scheduled tasks. */
  readonly workspaceTools?: boolean;
  readonly actions?: ReadonlyArray<AppBarAction> | undefined;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu =
    props.workspaceTools === false ? null : threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const items: AppBarMenuItem[] =
    props.workspaceTools === false
      ? []
      : [
          ...(props.browser
            ? [
                {
                  id: "browser",
                  title: gt`Browser`,
                  icon: "globe",
                  subtitle:
                    props.browser.openTabs > 0
                      ? gt`${{ count: props.browser.openTabs }} open`
                      : gt`Opens the server browser`,
                  onPress: props.browser.onOpen,
                },
              ]
            : []),
          ...(props.hasThreadCwd
            ? [
                {
                  id: "files",
                  title: filesVisible ? gt`Close files` : gt`Open files`,
                  icon: "folder",
                  selected: filesVisible,
                  disabled: !props.gitControls.canOpenFiles,
                  onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
                },
              ]
            : []),
          ...(props.cwd && serverConfig?.availableEditors.includes("devin")
            ? [
                {
                  id: "open-in-devin",
                  title: gt`Open in ${{ editor: "Devin" }}`,
                  icon: "desktopcomputer",
                  subtitle: serverConfig.environment.label,
                  disabled: !canOperate,
                  onPress: async () => {
                    if (
                      !props.cwd ||
                      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
                    )
                      return;
                    const result = await openInEditor({
                      environmentId,
                      input: { cwd: props.cwd, editor: "devin" },
                    });
                    if (AsyncResult.isFailure(result)) {
                      Dialog.alert(
                        gt`Open in ${{ editor: "Devin" }}`,
                        String(Cause.squash(result.cause)),
                      );
                    }
                  },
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
  if (
    props.workspaceTools === false &&
    props.gitControls.canOpenTerminal &&
    (props.gitControls.canOperateTerminal || props.gitControls.terminalSessions.length > 0)
  ) {
    items.push({
      id: "default-terminal",
      title: m(msg("Terminal")),
      icon: "terminal",
      onPress: () => {
        if (props.gitControls.canOperateTerminal) {
          props.gitControls.onOpenTerminal(DEFAULT_TERMINAL_ID);
        } else {
          // Resolve the live session on arrival in case the default has exited.
          props.gitControls.onOpenTerminal();
        }
      },
    });
  }
  items.push({
    id: "scheduled-tasks",
    title: gt`Scheduled tasks`,
    icon: "calendar.badge.clock",
    onPress: () => navigation.navigate("SettingsScheduledTasks"),
  });
  const menus: AppBarMenu[] = [
    { title: gt`Thread controls`, icon: "ellipsis", separateBackground: false, items },
  ];

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={props.actions ?? []}
      menus={menus}
      hideBottomBorder
    />
  );
}
