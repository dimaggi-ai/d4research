import { d4ActionFailureMessage } from "@d4research/client-runtime/d4-agent-action-feedback";
import {
  niaConversationItems,
  niaTrackingNotices,
} from "@d4research/client-runtime/d4-agent-timeline";
import { squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { waitForD4AgentThreadShell } from "@d4research/client-runtime/state/server";
import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { environmentThreadShells, useEnvironmentThread } from "../../state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useD4AgentState } from "./useD4AgentState";
import {
  agentOpenFailureMessage,
  agentUnavailableMessage,
  actionFullText,
  approveLabel,
  guardNotice,
  agentActivityLabel,
  agentWatchLabel,
  niaPresence,
} from "./d4AgentPresentation";
import { NiaAvatar } from "./NiaAvatar";
import { routineScheduleLabel } from "./niaRoutines.logic";
import { useAtomValue } from "@effect/atom-react";
import {
  actionHeading,
  actionTargetThread,
  launchTag,
} from "@d4research/client-runtime/d4-agent-action";
import { scopeProjectRef } from "@d4research/client-runtime/environment";
import { ProjectId, type EnvironmentId, type ThreadId } from "@d4research/contracts/baseSchemas";
import type {
  D4AgentActionSummary,
  D4AgentScopeReview,
  D4AgentScopeReviewer,
} from "@d4research/contracts/d4Agent";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { HistoryIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { useEnvironment, useEnvironments } from "../../state/environments";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useProject, useThreadShell, useQuietThreadShell } from "../../state/entities";
import { formatModelSelectionLabel } from "@d4research/client-runtime/state/provider-instance-display";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SheetHeader, SheetTitle } from "../ui/sheet";
import { RightPanelSheet } from "../RightPanelSheet";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useClientSettings } from "../../hooks/useSettings";
import { formatDayAwareTimestamp, formatUpcomingTimestamp } from "../../timestampFormat";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarVisibility,
} from "../ui/sidebar";

// The route resolves Nia from server state, so a late shell only delays opening.
const AGENT_SHELL_WAIT_MS = 3_000;

function waitForAgentThread(environmentId: EnvironmentId, threadId: ThreadId) {
  return Effect.runPromise(
    waitForD4AgentThreadShell(
      appAtomRegistry,
      environmentThreadShells.threadShellAtom({ environmentId, threadId }),
      AGENT_SHELL_WAIT_MS,
    ),
  );
}

export function D4AgentEntries({ children }: { children?: ReactNode }) {
  const { environments } = useEnvironments();
  const visible = useSidebarVisibility();
  if (!visible) return children;
  return (
    <>
      <SidebarMenu>
        {environments
          .filter((environment) => environment.entry.enabled)
          .map((environment) => (
            <D4AgentEntry
              key={environment.environmentId}
              environmentId={environment.environmentId}
              label={environments.length > 1 ? environment.label : null}
            />
          ))}
      </SidebarMenu>
      {children}
    </>
  );
}
export function D4AgentEntry({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string | null;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const environment = useEnvironment(environmentId);
  const enabled = config?.settings.d4Agent.enabled === true;
  const identity = useEnvironmentQuery(
    enabled ? serverEnvironment.d4AgentIdentity({ environmentId, input: {} }) : null,
  );
  useLiveRefresh(identity.refresh, {
    // Servers that push the identity over the config stream need no polling.
    enabled: enabled && config?.d4AgentIdentity === undefined,
    key: `d4-agent-identity:${environmentId}`,
    intervalMs: 15_000,
  });
  const ensure = useAtomCommand(serverEnvironment.ensureD4AgentThread);
  const allowed = useAtomValue(serverEnvironment.ensureD4AgentThread.permissionAtom(environmentId));
  const navigate = useNavigate();
  const route = useThreadRouteRef();
  const threadId = identity.data?.threadId;
  const routeShell = useQuietThreadShell(route);
  const selected =
    !!threadId &&
    route?.environmentId === environmentId &&
    (route.threadId === threadId || routeShell?.projectId === identity.data?.projectId);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agentShell = useThreadShell(threadId ? { environmentId, threadId } : null);
  const visited = Date.parse(agentShell?.lastVisitedAt ?? "") || 0;
  const detail = useEnvironmentThread(
    environmentId,
    threadId && agentShell && Date.parse(agentShell.updatedAt) > visited ? threadId : null,
  );
  const visibleRows = Option.getOrNull(detail.data)?.visibleTurnItems ?? [];
  const unread = !!(
    threadId &&
    agentShell &&
    !(route?.environmentId === environmentId && route.threadId === threadId) &&
    ((identity.data?.latestNoticeAt && Date.parse(identity.data.latestNoticeAt) > visited) ||
      niaConversationItems(visibleRows, agentShell.runtime?.activeRunId ?? null).some(
        ({ item }) =>
          item.type === "assistant_message" &&
          !item.streaming &&
          item.text.trim().length > 0 &&
          DateTime.toEpochMillis(item.completedAt ?? item.updatedAt) > visited,
      ))
  );
  // Environment settings are authoritative. Do not advertise Nia while that environment's
  // configuration is unavailable, because a disconnected machine may have Nia disabled.
  if (config?.settings.d4Agent.enabled !== true) return null;
  const presence = config?.settings.d4Agent.enabled
    ? niaPresence(
        agentActivityLabel({
          runtime: agentShell?.runtime ?? null,
          latestRun: agentShell?.latestRun ?? null,
          formatTime: () => "",
        }),
        agentWatchLabel({
          heartbeatMinutes: config.settings.d4Agent.heartbeatMinutes,
          monitorEnabled: config.settings.agentMonitor.enabled,
        }),
      )
    : undefined;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip="Nia"
        isActive={selected}
        aria-current={selected ? "page" : undefined}
        className="any-hover:bg-sidebar-row-hover"
        disabled={
          !config ||
          opening ||
          (config.settings.d4Agent.enabled === true &&
            (allowed ? environment?.connection.phase !== "connected" : !identity.data?.threadId))
        }
        onClick={async () => {
          if (!config) return;
          if (identity.data?.threadId && !allowed) {
            await waitForAgentThread(environmentId, identity.data.threadId);
            await navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: identity.data.threadId },
            });
            return;
          }
          setOpening(true);
          setError(null);
          await ensure({ environmentId, input: {} })
            .then(async (result) => {
              if (result._tag !== "Success") {
                setError(agentOpenFailureMessage(squashAtomCommandFailure(result)));
                return;
              }
              await waitForAgentThread(environmentId, result.value.threadId);
              await navigate({
                to: "/$environmentId/$threadId",
                params: { environmentId, threadId: result.value.threadId },
              });
            })
            .catch((failure: unknown) => setError(agentOpenFailureMessage(failure)))
            .finally(() => setOpening(false));
        }}
      >
        <NiaAvatar presence={presence} className="size-5" />
        <span>{`Nia${label ? ` · ${label}` : ""}`}</span>
        {unread && (
          <span
            role="img"
            aria-label="Unread messages"
            className="ml-auto size-2 shrink-0 rounded-full bg-blue-500"
          />
        )}
      </SidebarMenuButton>
      {error ? (
        <p role="alert" className="px-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </SidebarMenuItem>
  );
}
type AgentPanelLayout = (parts: { approvals: ReactNode; activity: ReactNode }) => ReactNode;

/** Reminders and past updates, opened from the title bar so the chat holds only the conversation. */
function NiaActivitySheet({ children }: { children: ReactNode }) {
  const gt = useGT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={trigger}
        className="[-webkit-app-region:no-drag]"
        variant="ghost"
        size="icon-sm"
        aria-label={gt`Activity`}
        onClick={() => setOpen(true)}
      >
        <HistoryIcon className="size-4" />
      </Button>
      <RightPanelSheet
        finalFocus={trigger}
        animationDurationMs={180}
        open={open}
        onClose={() => setOpen(false)}
        showCloseButton
        belowTitlebar
      >
        <SheetHeader>
          <SheetTitle>
            <T>Activity</T>
          </SheetTitle>
        </SheetHeader>
        {open ? (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 [overflow-wrap:anywhere]">
            {children}
          </div>
        ) : null}
      </RightPanelSheet>
    </>
  );
}

export function D4AgentPanel({
  environmentId,
  threadId,
  render,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId | null;
  render?: AgentPanelLayout | undefined;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const identity = useEnvironmentQuery(
    config?.settings.d4Agent.enabled
      ? serverEnvironment.d4AgentIdentity({ environmentId, input: {} })
      : null,
  );
  const available =
    config?.settings.d4Agent.enabled === true &&
    threadId !== null &&
    identity.data?.threadId === threadId;
  return render || available ? (
    <D4AgentPanelContent
      environmentId={environmentId}
      threadId={threadId}
      render={render}
      available={available}
    />
  ) : null;
}
function D4AgentPanelContent({
  environmentId,
  threadId,
  render,
  available,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId | null;
  render?: AgentPanelLayout | undefined;
  available: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const query = useD4AgentState(environmentId);
  const resolve = useAtomCommand(serverEnvironment.resolveD4AgentAction);
  const allowed = useAtomValue(
    serverEnvironment.resolveD4AgentAction.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const resolving = useRef(false);
  const [decisionState, setDecisionState] = useState<{
    id: string;
    message: string;
    error: boolean;
  } | null>(null);
  const state = query.data;
  if (!available || !state || state.threadId !== threadId)
    return render ? render({ approvals: null, activity: null }) : null;
  const pendingActions = state.actionLog.filter((record) => record.status === "pending").length;
  const updates = niaTrackingNotices(state).slice(0, 20);
  const reminders = state.reminders ?? [];
  const resolvedActions = state.actionLog
    .filter((record) => record.status !== "pending")
    .slice(0, 20);
  const activity =
    reminders.length + updates.length + resolvedActions.length > 0 ? (
      <NiaActivitySheet>
        {reminders.length > 0 ? (
          <SettingsSection title={gt`Reminders`}>
            {reminders.map((reminder) => (
              <SettingsRow
                key={reminder.id}
                title={reminder.text}
                description={formatUpcomingTimestamp(
                  reminder.at,
                  timestampFormat,
                  undefined,
                  undefined,
                  messages,
                )}
              />
            ))}
          </SettingsSection>
        ) : null}
        {updates.length > 0 || resolvedActions.length > 0 ? (
          <SettingsSection title={gt`History`}>
            {updates.map((update) => (
              <SettingsRow
                key={update.id}
                title={<span className="whitespace-pre-wrap">{update.text}</span>}
                description={formatDayAwareTimestamp(
                  update.createdAt,
                  timestampFormat,
                  undefined,
                  undefined,
                  messages,
                )}
              >
                {update.links.map((link) =>
                  link.threadId === null ? null : (
                    <Link
                      key={link.threadId}
                      className="block text-sm underline"
                      to="/$environmentId/$threadId"
                      params={{ environmentId, threadId: link.threadId }}
                    >
                      {link.label}
                    </Link>
                  ),
                )}
              </SettingsRow>
            ))}
            {resolvedActions.length > 0 ? (
              <div className="divide-y divide-border/60 px-4 text-sm">
                {resolvedActions.map((record) => (
                  <AgentActionRecord
                    key={record.id}
                    environmentId={environmentId}
                    record={record}
                    allowed={allowed}
                    busy={busy !== null}
                    onResolve={async () => undefined}
                  />
                ))}
              </div>
            ) : null}
          </SettingsSection>
        ) : null}
      </NiaActivitySheet>
    ) : null;
  const hasApprovals =
    pendingActions > 0 || !state.modelAvailable || decisionState?.error || query.error;
  const approvals = hasApprovals ? (
    <section
      aria-label="Waiting for you"
      // Focusable so the keyboard can scroll a long request; the decision buttons stay pinned.
      tabIndex={0}
      className="max-h-[min(70dvh,48rem)] overflow-y-auto overscroll-contain px-4 py-3 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      {!state.modelAvailable ? (
        <p role="status" className="py-1 text-muted-foreground">
          {agentUnavailableMessage(state.unavailableReason)}
        </p>
      ) : null}
      <div className="divide-y divide-border/60">
        {state.actionLog
          .filter((record) => record.status === "pending")
          .map((record) => (
            <AgentActionRecord
              key={record.id}
              environmentId={environmentId}
              record={record}
              allowed={allowed}
              busy={busy !== null}
              onRefresh={query.refresh}
              feedback={decisionState?.id === record.id ? decisionState : null}
              onResolve={async (decision, options) => {
                if (resolving.current) return;
                resolving.current = true;
                setBusy(record.id);
                setDecisionState({
                  id: record.id,
                  message: decision === "approve" ? "Approving…" : "Denying…",
                  error: false,
                });
                await (async () => {
                  const result = await resolve({
                    environmentId,
                    input: { actionId: record.id, decision, ...options },
                  });
                  setDecisionState(
                    result._tag === "Failure"
                      ? {
                          id: record.id,
                          message: d4ActionFailureMessage(squashAtomCommandFailure(result)),
                          error: true,
                        }
                      : null,
                  );
                })()
                  .catch(() => {
                    setDecisionState({
                      id: record.id,
                      message: d4ActionFailureMessage(null),
                      error: true,
                    });
                  })
                  .finally(() => {
                    resolving.current = false;
                    setBusy(null);
                    query.refresh();
                  });
              }}
            />
          ))}
      </div>
      {decisionState?.error &&
      !state.actionLog.some(
        (record) => record.id === decisionState.id && record.status === "pending",
      ) ? (
        <p role="alert">{decisionState.message}</p>
      ) : null}
      {query.error ? <p role="alert">{query.error}</p> : null}
    </section>
  ) : null;
  return render ? (
    render({ approvals, activity })
  ) : (
    <div className="shrink-0 border-b text-sm">
      {approvals}
      {activity}
    </div>
  );
}

/**
 * The optional design-reduction step. Fable or Astra runs only when the user asks here; ordinary
 * task creation never calls them.
 */
function ScopeReviewPanel({
  environmentId,
  actionId,
  review,
  pending,
  onReviewed,
}: {
  environmentId: EnvironmentId;
  actionId: string;
  review: D4AgentScopeReview | undefined;
  pending: boolean;
  onReviewed: () => void;
}) {
  const reviewScope = useAtomCommand(serverEnvironment.reviewD4AgentActionScope);
  const allowed = useAtomValue(
    serverEnvironment.reviewD4AgentActionScope.permissionAtom(environmentId),
  );
  const [running, setRunning] = useState<D4AgentScopeReviewer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (reviewer: D4AgentScopeReviewer) => {
    setRunning(reviewer);
    setError(null);
    try {
      const result = await reviewScope({ environmentId, input: { actionId, reviewer } });
      if (result._tag === "Failure")
        setError(d4ActionFailureMessage(squashAtomCommandFailure(result)));
      else onReviewed();
    } catch {
      setError("The scope review failed.");
    }
    setRunning(null);
  };
  return (
    <div className="space-y-1">
      {pending && allowed ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">Review scope</span>
          <Button
            size="sm"
            variant="outline"
            disabled={running !== null}
            onClick={() => void run("fable")}
          >
            {running === "fable" ? "Asking Fable…" : "Fable"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={running !== null}
            onClick={() => void run("astra")}
          >
            {running === "astra" ? "Asking Astra…" : "Astra"}
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {review ? (
        <div className="space-y-1 rounded border p-2">
          <p className="text-xs text-muted-foreground">
            Scope review · {review.modelSelection.model}
          </p>
          {review.questions.length > 0 ? (
            <ul className="list-disc pl-4">
              {review.questions.map((question) => (
                <li key={question}>{question}</li>
              ))}
            </ul>
          ) : null}
          {review.cuts.length > 0 ? (
            <>
              <p className="text-xs text-muted-foreground">Suggested cuts</p>
              <ul className="list-disc pl-4">
                {review.cuts.map((cut) => (
                  <li key={cut}>{cut}</li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="text-xs text-muted-foreground">Reduced brief</p>
          <p className="whitespace-pre-wrap break-words">{review.reducedBrief}</p>
          <p className="text-xs text-muted-foreground">
            To use it, ask Nia to redraft the card with the reduced brief.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function AgentActionRecord({
  environmentId,
  record,
  allowed,
  busy,
  onResolve,
  feedback,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  record: D4AgentActionSummary;
  allowed: boolean;
  busy: boolean;
  onRefresh?: () => void;
  feedback?: { message: string; error: boolean } | null;
  onResolve: (
    decision: "approve" | "deny",
    options?: { editedText?: string; sendOriginal?: boolean },
  ) => Promise<void>;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const undoArchive = useAtomCommand(serverEnvironment.undoD4AgentArchive);
  const canUndoArchive = useAtomValue(
    serverEnvironment.undoD4AgentArchive.permissionAtom(environmentId),
  );
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState<string | null>(null);
  const tag = launchTag(record.type);
  const project = useProject(
    tag === null && record.type !== "schedule"
      ? null
      : scopeProjectRef(environmentId, ProjectId.make(record.targetId)),
  );
  const targetThreadId = actionTargetThread(record);
  const targetThread = useThreadShell(
    targetThreadId === null ? null : { environmentId, threadId: targetThreadId },
  );
  // Launch cards link the thread they created; thread actions link the thread they act on.
  const linkedThreadId = record.threadId ?? (targetThread ? targetThreadId : null);
  // A pending card shows the full action up front, so it can be approved in place.
  const pending = record.status === "pending";
  const open = reviewing || pending;
  const detail = useEnvironmentQuery(
    open
      ? serverEnvironment.d4AgentAction({ environmentId, input: { actionId: record.id } })
      : null,
  );
  const refreshDetail = useEffectEvent(detail.refresh);
  const previousResolution = useRef({ status: record.status, resolvedAt: record.resolvedAt });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetches action detail when its resolution changes on the server
  useEffect(() => {
    if (
      reviewing &&
      (previousResolution.current.status !== record.status ||
        previousResolution.current.resolvedAt !== record.resolvedAt)
    )
      refreshDetail();
    previousResolution.current = { status: record.status, resolvedAt: record.resolvedAt };
  }, [record.status, record.resolvedAt, reviewing]);
  const canApprove =
    allowed && !busy && detail.data?.id === record.id && detail.data.status === "pending";
  const sendAction = detail.data?.action.type === "send" ? detail.data.action : null;
  const switchAction = detail.data?.action.type === "switch-context" ? detail.data.action : null;
  const heading = actionHeading(record, project?.title, targetThread?.title);
  const fullText = detail.data ? actionFullText(detail.data.action) : null;
  const guard = guardNotice(record.guard);
  const finalText = editedText ?? sendAction?.text ?? "";
  const launchAction =
    detail.data &&
    (detail.data.action.type === "research" ||
      detail.data.action.type === "pipeline" ||
      detail.data.action.type === "start" ||
      detail.data.action.type === "schedule" ||
      detail.data.action.type === "prepare-routine")
      ? detail.data.action
      : null;
  return (
    <div className="space-y-2 py-2">
      <p className="flex min-w-0 items-center gap-2">
        {tag ? (
          <Badge variant="info" size="sm">
            {tag}
          </Badge>
        ) : null}
        <span className="min-w-0 break-words">{heading.title}</span>
      </p>
      {record.note ? (
        <dl className="space-y-1">
          <div>
            <dt className="inline text-muted-foreground">Why · </dt>
            <dd className="inline">{record.note.why}</dd>
          </div>
          <div>
            <dt className="inline text-muted-foreground">Effect · </dt>
            <dd className="inline">{record.note.effect}</dd>
          </div>
        </dl>
      ) : null}
      {pending ? (
        <div className="sticky -top-3 z-10 -mx-1 flex flex-wrap gap-2 bg-card px-1 py-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!canApprove || (sendAction !== null && !finalText.trim())}
            onClick={() =>
              void onResolve(
                "approve",
                sendAction && editedText !== null ? { editedText } : undefined,
              )
            }
          >
            {approveLabel(record.type)}
          </Button>
          {sendAction?.originalText ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!canApprove}
              onClick={() => void onResolve("approve", { sendOriginal: true })}
            >
              Send original
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={!allowed || busy}
            onClick={() => void onResolve("deny")}
          >
            Deny
          </Button>
        </div>
      ) : null}
      {feedback ? <p role={feedback.error ? "alert" : "status"}>{feedback.message}</p> : null}
      {pending && !allowed ? (
        <p role="alert">This connection cannot approve or deny actions.</p>
      ) : null}
      {pending && allowed && !detail.data && detail.isPending && !detail.error ? (
        <p role="status">Loading action details…</p>
      ) : null}
      {pending && detail.data && detail.data.status !== "pending" ? (
        <p role="status">This action is no longer pending. Refresh its status.</p>
      ) : null}
      {pending && !detail.data && detail.isSuccess ? (
        <p role="status">This action is no longer pending or available. Refresh its status.</p>
      ) : null}
      {pending &&
      (feedback?.error ||
        detail.error ||
        (detail.isSuccess && (!detail.data || detail.data.status !== "pending"))) ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            detail.refresh();
            onRefresh?.();
          }}
        >
          Refresh status
        </Button>
      ) : null}
      {heading.detail && !(open && (sendAction || launchAction)) ? (
        <p className="whitespace-pre-wrap break-words text-muted-foreground">
          {(pending ? fullText : null) ?? heading.detail}
        </p>
      ) : null}
      {guard ? <p className="text-xs text-muted-foreground">{guard.title}</p> : null}
      {record.failure ? <p className="break-words">Failed · {record.failure}</p> : null}
      {pending ? null : (
        <Button size="sm" variant="ghost" onClick={() => setReviewing(!reviewing)}>
          {reviewing ? "Hide action details" : "Review action"}
        </Button>
      )}
      {reviewing && detail.data && !sendAction && !launchAction && !switchAction ? (
        <pre className="overflow-auto whitespace-pre-wrap break-words text-xs">
          {JSON.stringify(
            {
              context: detail.data.context,
              action: detail.data.action,
              ...(typeof detail.data.result === "string" ? {} : { result: detail.data.result }),
            },
            null,
            2,
          )}
        </pre>
      ) : null}
      {reviewing && typeof detail.data?.result === "string" ? (
        <pre className="overflow-auto whitespace-pre-wrap break-words text-xs">
          {detail.data.result}
        </pre>
      ) : null}
      {open && launchAction ? (
        <div className="space-y-2 rounded border p-3">
          <p className="text-xs text-muted-foreground">
            Target project · {project?.title ?? launchAction.projectId}
          </p>
          {"pipelineId" in launchAction && launchAction.pipelineId ? (
            <p className="text-xs text-muted-foreground">Pipeline · {launchAction.pipelineId}</p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Model · {formatModelSelectionLabel(config?.providers, launchAction.modelSelection)}
          </p>
          {launchAction.modelSelection.options?.map((option) => (
            <p key={option.id} className="text-xs text-muted-foreground">
              Task model option · {option.id}: {String(option.value)}
            </p>
          ))}
          {"schedule" in launchAction ? (
            <p className="text-xs text-muted-foreground">
              Schedule · {routineScheduleLabel(launchAction.schedule)}
            </p>
          ) : null}
          {detail.data?.launch ? (
            <>
              <p className="text-xs text-muted-foreground">
                Mode ·{" "}
                {detail.data.launch.mode === "loop"
                  ? launchAction.type === "start" && launchAction.maxIterations !== undefined
                    ? `Loop until the completion criteria hold, within your budget of ${launchAction.maxIterations} iterations`
                    : "Loop until the completion criteria hold"
                  : "Single task, settles after a verified completion"}
              </p>
              <p className="text-xs text-muted-foreground">
                Folder · {detail.data.launch.workspaceRoot || "Project root"}
                {detail.data.launch.workspace === "worktree" ? " (new worktree)" : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                Runtime · {detail.data.launch.runtimeMode}
              </p>
              <p className="text-xs text-muted-foreground">Exact prompt</p>
              <p className="whitespace-pre-wrap break-words">{detail.data.launch.prompt}</p>
              {detail.data.plan?.notes.map((note) => (
                <p key={note} className="text-xs text-muted-foreground">
                  Planning · {note}
                </p>
              ))}
              {launchAction.type === "start" ? (
                <ScopeReviewPanel
                  environmentId={environmentId}
                  actionId={record.id}
                  review={detail.data.scopeReview}
                  pending={pending}
                  onReviewed={refreshDetail}
                />
              ) : null}
            </>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {launchAction.type === "start" ? "Prompt" : "Request"}
              </p>
              <p className="whitespace-pre-wrap break-words">{launchAction.text}</p>
              {launchAction.type === "research" ||
              launchAction.type === "pipeline" ||
              launchAction.type === "prepare-routine" ? (
                <p className="text-xs text-muted-foreground">
                  The run adds its pipeline or setup instructions to this request.
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {open && switchAction ? (
        <div className="space-y-2 rounded border p-3">
          <p className="text-xs text-muted-foreground">
            {switchAction.originalText
              ? `Request to resend in ${switchAction.targetContext ?? "the new context"}`
              : "No request will be resent."}
          </p>
          {switchAction.originalText ? (
            <p className="whitespace-pre-wrap break-words">{switchAction.originalText}</p>
          ) : null}
        </div>
      ) : null}
      {open && sendAction ? (
        <div className="space-y-2 rounded border p-3">
          {sendAction.originalText !== undefined ? (
            <>
              <p className="text-xs text-muted-foreground">Original</p>
              <p className="whitespace-pre-wrap break-words">{sendAction.originalText}</p>
            </>
          ) : null}
          <p className="text-xs text-muted-foreground">Rewritten prompt</p>
          {editing ? (
            <textarea
              aria-label="Edit rewritten prompt"
              value={finalText}
              onChange={(event) => setEditedText(event.target.value)}
              className="min-h-24 w-full rounded border border-input bg-background p-2 focus-visible:outline focus-visible:outline-ring"
            />
          ) : (
            <p className="whitespace-pre-wrap break-words">{finalText}</p>
          )}
          {record.status === "pending" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={!canApprove}
              onClick={() => setEditing(!editing)}
            >
              {editing ? "Done editing" : "Edit"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {detail.error ? <p role="alert">{detail.error}</p> : null}
      {linkedThreadId ? (
        <Button
          size="sm"
          variant="ghost"
          render={
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: linkedThreadId }}
            />
          }
        >
          Open thread
        </Button>
      ) : null}
      {(record.type === "auto-archive" || record.type === "archive") &&
      record.status === "executed" ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!canUndoArchive || undoing}
          onClick={async () => {
            setUndoing(true);
            setUndoError(false);
            try {
              const result = await undoArchive({ environmentId, input: { actionId: record.id } });
              if (result._tag === "Failure") setUndoError(true);
              else refreshDetail();
            } catch {
              setUndoError(true);
            }
            setUndoing(false);
          }}
        >
          {undoing ? "Restoring…" : "Undo archive"}
        </Button>
      ) : null}
      {undoError ? <p role="alert">Could not restore this thread.</p> : null}
    </div>
  );
}
