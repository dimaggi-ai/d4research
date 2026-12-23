import { T, useGT, useMessages } from "gt-react";
import { formatRelativeTimeLabel } from "@d4research/client-runtime/relative-time";
import { ChatViewComposerSlot } from "../chat/ChatViewComposerSlot";
import { niaChatItems } from "@d4research/client-runtime/d4-agent-timeline";
import type { D4AgentState } from "@d4research/contracts/d4Agent";
import type { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { useRef, useState, type ReactNode } from "react";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useEnvironmentQuery } from "../../state/query";
import { useThreadHistory, useQuietThreadShell } from "../../state/entities";
import { environmentUnreachableAtom, useEnvironmentConnection } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentThread } from "../../state/threads";
import ChatView from "../ChatView";
import type { ChatViewComposerHandle, ChatViewTimelineHandle } from "../ChatView";
import { D4AgentPanel } from "./D4Agent";
import { useD4AgentState } from "./useD4AgentState";
import { agentActivityLabel, agentWatchLabel, niaPresence } from "./d4AgentPresentation";
import { NiaAvatar } from "./NiaAvatar";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { ChatActionsMenu } from "../chat/ChatActionsMenu";
import { ChatWorkspaceHeader } from "../chat/ChatWorkspaceHeader";
import { NiaTasksSheet } from "./NiaRoutines";
import { useNiaRoutineDraft } from "./useNiaRoutineDraft";
import { D4AgentComposer } from "./D4AgentComposer";

export function D4AgentRoute({
  environmentId,
  threadId,
  children,
}: {
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  children: ReactNode;
}) {
  const gt = useGT();
  const environmentUnreachable = useAtomValue(environmentUnreachableAtom(environmentId));
  const connected = useEnvironmentConnection(environmentId).connection?.phase === "connected";
  const identity = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.d4AgentIdentity({ environmentId, input: {} }),
  );
  // A request interrupted by a server restart never settles on its own; refetch until it answers.
  useLiveRefresh(identity.refresh, {
    enabled: environmentId !== null && identity.data === null && !identity.isSuccess,
    key: `d4-agent-identity:${environmentId}`,
    intervalMs: 5_000,
  });
  const shell = useQuietThreadShell(
    environmentId !== null && threadId !== null ? { environmentId, threadId } : null,
  );
  // Read while the shell has no row, so the thread loads alongside the shell instead of after it.
  const unlistedDetail = useEnvironmentThread(
    shell === null ? environmentId : null,
    shell === null ? threadId : null,
  );
  const projectId =
    shell === null
      ? (Option.getOrNull(unlistedDetail.data)?.thread.projectId ?? null)
      : shell.projectId;
  const isAgentProject =
    environmentId !== null &&
    threadId !== null &&
    identity.data !== null &&
    (identity.data.threadId === threadId || projectId === identity.data.projectId);
  // Without an identity, only Nia's state still lists the chats she closed.
  const resolveArchivedRoute =
    environmentId !== null &&
    threadId !== null &&
    shell === null &&
    (identity.data === null || projectId === null);
  const query = useD4AgentState(environmentId, isAgentProject || resolveArchivedRoute);
  const state = query.data;
  const isAgentRoute =
    isAgentProject || (threadId !== null && state?.chatThreadIds?.includes(threadId) === true);
  // Ordinary chats never wait on Nia's identity: when that request did not settle, every route
  // stayed on this placeholder.
  if (isAgentProject && !state && query.error === null)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Loading Nia…
      </p>
    );
  // The ordinary composer would send Nia's thread a plain turn, so a connected machine keeps the
  // error here. While it is offline, the ordinary chat shows the cached messages.
  if (isAgentProject && !state && connected)
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>
            <T>Could not load this thread</T>
          </EmptyTitle>
          <EmptyDescription role="alert">{query.error}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button size="sm" onClick={query.refresh}>
            {gt`Try again`}
          </Button>
        </EmptyContent>
      </Empty>
    );
  if (resolveArchivedRoute && !state && query.error === null && !environmentUnreachable)
    return null;
  return isAgentRoute && state && environmentId !== null ? (
    <D4AgentChat
      environmentId={environmentId}
      state={state}
      refresh={query.refresh}
      threadId={threadId}
    />
  ) : (
    children
  );
}

export function D4AgentChat({
  environmentId,
  threadId,
  state,
  refresh,
}: {
  environmentId: EnvironmentId;
  threadId?: ThreadId | null;
  state: D4AgentState;
  refresh: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const identity = useEnvironmentQuery(
    serverEnvironment.d4AgentIdentity({ environmentId, input: {} }),
  );
  const [selection, setSelection] = useState({
    routeId: threadId,
    activeId: state.threadId,
    context: state.brainContext,
    visibleId: threadId ?? state.threadId,
  });
  let conversationThreadId = selection.visibleId;
  if (selection.routeId !== threadId) {
    conversationThreadId = threadId ?? state.threadId;
  } else if (
    state.threadId !== null &&
    (selection.context !== state.brainContext ||
      (selection.activeId !== state.threadId && selection.visibleId === selection.activeId))
  ) {
    conversationThreadId = state.threadId;
  }
  if (
    selection.routeId !== threadId ||
    selection.activeId !== state.threadId ||
    selection.context !== state.brainContext
  ) {
    setSelection({
      routeId: threadId,
      activeId: state.threadId,
      context: state.brainContext,
      visibleId: conversationThreadId,
    });
  }
  const composerHandle = useRef<ChatViewComposerHandle>(null);
  const timelineHandle = useRef<ChatViewTimelineHandle>(null);
  const routineDraft = useNiaRoutineDraft(environmentId, state);
  const [toolCallsShown, setToolCallsShown] = useState(false);
  const conversationContext =
    conversationThreadId === state.threadId
      ? state.brainContext
      : state.openSessions?.find((session) => session.threadId === conversationThreadId)?.context;
  const agentRef = state.threadId ? { environmentId, threadId: state.threadId } : null;
  const agentShell = useQuietThreadShell(agentRef);
  const agentHistory = useThreadHistory(agentRef);
  // Earlier sessions sit above the thread's first item, so they wait until it is loaded.
  const earlierSessionsEnd =
    conversationThreadId === state.threadId && !agentHistory.hasMoreHistory && agentShell
      ? Date.parse(agentShell.createdAt)
      : undefined;
  const activity = agentActivityLabel({
    runtime: agentShell?.runtime ?? null,
    latestRun: agentShell?.latestRun ?? null,
    formatTime: (iso) =>
      new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  });
  const watch = agentWatchLabel({
    heartbeatMinutes: config?.settings.d4Agent.heartbeatMinutes ?? null,
    monitorEnabled: config?.settings.agentMonitor.enabled === true,
  });
  return (
    <D4AgentPanel
      environmentId={environmentId}
      threadId={state.threadId}
      render={({ approvals, activity: activitySheet }) => {
        const header = (onToggleTerminal?: () => void) => (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <WorkspaceBreadcrumb ariaLabel="Active thread">
              <WorkspaceBreadcrumbItem current>
                <span className="mr-2">
                  <NiaAvatar presence={niaPresence(activity, watch)} />
                </span>
                <WorkspaceBreadcrumbText>Nia</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            <NiaTasksSheet draft={routineDraft} environmentId={environmentId} state={state} />
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {activitySheet}
              <ChatActionsMenu
                onToggleTerminal={onToggleTerminal}
                toolCalls={{ shown: toolCallsShown, onChange: setToolCallsShown }}
              />
            </div>
          </div>
        );
        const composer = (
          <D4AgentComposer
            key={environmentId}
            ref={composerHandle}
            environmentId={environmentId}
            state={state}
            active={activity.tone === "working"}
            refresh={refresh}
            banner={approvals}
            onSending={() => timelineHandle.current?.followNewTurn()}
            onSent={(visibleId) => setSelection((current) => ({ ...current, visibleId }))}
          />
        );
        return (
          <ChatViewComposerSlot composer={composer}>
            {(composerSlot) => (
              <section
                aria-label="Nia chat"
                className="flex h-full min-h-0 min-w-0 flex-col overflow-x-hidden bg-background"
              >
                {conversationThreadId ? (
                  <ChatView
                    environmentId={environmentId}
                    threadId={conversationThreadId}
                    routeKind="server"
                    header={header}
                    composer={composerSlot}
                    composerHandle={composerHandle}
                    timelineHandle={timelineHandle}
                    conversationOnly
                    toolCallVisibility={toolCallsShown ? undefined : "zen"}
                    noticeAt={
                      conversationThreadId === state.threadId ? identity.data?.latestNoticeAt : null
                    }
                    mapTimelineItems={(rows, activeRunId) =>
                      niaChatItems(
                        rows,
                        state.transcript ?? [],
                        environmentId,
                        conversationThreadId,
                        conversationContext,
                        earlierSessionsEnd,
                        activeRunId,
                        conversationThreadId === state.threadId && state.waitingThreads?.length
                          ? {
                              threads: state.waitingThreads,
                              title: gt`Waiting on you`,
                              relativeTime: (at) => formatRelativeTimeLabel(at, messages),
                            }
                          : undefined,
                      )
                    }
                  />
                ) : (
                  <>
                    <ChatWorkspaceHeader>{header()}</ChatWorkspaceHeader>
                    <div className="mt-auto chat-composer-lane">{composerSlot}</div>
                  </>
                )}
              </section>
            )}
          </ChatViewComposerSlot>
        );
      }}
    />
  );
}
