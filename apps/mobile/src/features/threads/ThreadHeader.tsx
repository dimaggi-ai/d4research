import { useGT, useMessages, msg } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";
import type { EnvironmentThreadShell } from "@d4research/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@d4research/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@d4research/contracts/auth";
import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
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
import { useNavigation } from "@react-navigation/native";
import { DEFAULT_TERMINAL_ID } from "@d4research/contracts/terminal";

export type ThreadBrowserHeaderControl = {
  readonly openTabs: number;
  readonly onOpen: () => void;
};

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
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
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu =
    props.workspaceTools === false ? null : threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
  }
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const items: AppBarMenuItem[] = [];
  if (props.workspaceTools !== false) {
    if (props.browser) {
      items.push({
        id: "browser",
        title: gt`Browser`,
        icon: "globe",
        subtitle:
          props.browser.openTabs > 0
            ? gt`${{ count: props.browser.openTabs }} open`
            : gt`Opens the server browser`,
        onPress: props.browser.onOpen,
      });
    }
    if (props.hasThreadCwd) {
      items.push({
        id: "files",
        title: filesVisible ? gt`Close files` : gt`Open files`,
        icon: "folder",
        selected: filesVisible,
        disabled: !props.gitControls.canOpenFiles,
        onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
      });
    }
    if (terminalMenu) {
      items.push({
        id: "terminal-menu",
        title: terminalMenu.title,
        icon: "terminal",
        items: terminalMenu.items,
      });
    }
    if (gitMenu) {
      items.push({
        id: "git-menu",
        title: gitMenu.title,
        icon: "point.topleft.down.curvedto.point.bottomright.up",
        items: gitMenu.items,
      });
    }
    const devinCwd = props.cwd;
    if (devinCwd && serverConfig?.availableEditors.includes("devin")) {
      items.push({
        id: "open-in-devin",
        title: gt`Open in ${{ editor: "Devin" }}`,
        icon: "desktopcomputer",
        subtitle: serverConfig.environment.label,
        disabled: !canOperate,
        onPress: () => {
          if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
          void openInEditor({ environmentId, input: { cwd: devinCwd, editor: "devin" } }).then(
            (result) => {
              if (AsyncResult.isFailure(result)) {
                Dialog.alert(
                  gt`Open in ${{ editor: "Devin" }}`,
                  String(Cause.squash(result.cause)),
                );
              }
            },
          );
        },
      });
    }
  }
  if (props.activityMenu) {
    const activityIcon = props.activityMenu.icon;
    items.push({
      id: "activity-menu",
      title: props.activityMenu.title,
      // Menu items take SF Symbol names; Android maps them like the bar's own icons.
      icon: typeof activityIcon === "string" ? activityIcon : activityIcon.ios,
      items: props.activityMenu.items,
    });
  }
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

  const bar = (
    <AppBar
      title={props.title}
      titleMenu={{ items: titleMenu, paneWidth: panes.contentPaneWidth }}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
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
  if (!thread || !customFor || customFor !== snoozeKey) return bar;
  return (
    <>
      {bar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
  );
}
