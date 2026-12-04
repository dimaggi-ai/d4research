import { d4ActionFailureMessage } from "@d4research/client-runtime/d4-agent-action-feedback";
import { squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import * as Clipboard from "expo-clipboard";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { waitForD4AgentThreadShell } from "@d4research/client-runtime/state/server";
import { environmentThreadShells, useEnvironmentThread } from "../../state/threads";
import { appAtomRegistry } from "../../state/atom-registry";
import { useD4AgentState } from "./useD4AgentState";
import {
  agentOpenFailureMessage,
  agentUnavailableMessage,
  actionFullText,
  actionHeading,
  approveLabel,
  launchTag,
  niaTrackingNotices,
} from "./d4AgentPresentation";
import { scopeProjectRef } from "@d4research/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { useLinkTo, useNavigation } from "@react-navigation/native";
import { openSettings } from "../settings/settings-navigation";
import {
  ProjectId,
  type D4AgentActionSummary,
  type EnvironmentId,
  type ThreadId,
} from "@d4research/contracts";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Pressable, View, ScrollView, TextInput, useWindowDimensions } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { RequestActionButton } from "../threads/RequestActionButton";
import { formatModelSelectionLabel } from "@d4research/client-runtime/state/provider-instance-display";
import { cn } from "../../lib/cn";
import { useEnvironmentServerConfig, useProject } from "../../state/entities";
import { useEnvironmentConnectionState } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { formatScheduledTaskInterval } from "../settings/scheduledTaskPresentation";

function actionScheduleLabel(
  schedule:
    | { readonly type: "interval"; readonly everyMs: number }
    | {
        readonly type: "fixed_time";
        readonly timeOfDay: string;
        readonly weekdays?: ReadonlyArray<number>;
      },
): string {
  if (schedule.type === "interval") return formatScheduledTaskInterval(schedule.everyMs);
  const days = schedule.weekdays?.length
    ? schedule.weekdays
        .map((day) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day])
        .join(", ")
    : "Daily";
  return `${days} at ${schedule.timeOfDay} (server time)`;
}

// Nia's cards follow the thread approval card (PendingApprovalCard).
const CARD = "gap-2.5 rounded-[20px] border border-border bg-card-alt p-4";
const ROW_CARD = "gap-2 rounded-[14px] border border-border bg-card-alt p-3";
const DETAIL_BOX = "gap-2 rounded-[14px] border border-border bg-card p-3";
const EYEBROW = "font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary";
const LABEL = "font-sans text-xs text-foreground-muted";
const BODY = "font-sans text-sm leading-normal text-foreground";
const NOTE = "font-sans text-sm leading-5 text-foreground-muted";
const ALERT = "font-sans text-sm leading-5 text-danger-foreground";
const LINK = "font-t3-bold text-sm text-primary-text";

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

export function D4AgentHomeHeader({
  environments,
  selectedEnvironmentId,
  children,
}: {
  environments: ReadonlyArray<{ environmentId: EnvironmentId; label: string }>;
  selectedEnvironmentId: EnvironmentId | null;
  children?: ReactNode;
}) {
  const visible = environments.filter(
    (environment) =>
      selectedEnvironmentId === null || environment.environmentId === selectedEnvironmentId,
  );
  return (
    <>
      <View className={visible.length > 1 ? "flex-row flex-wrap gap-2 px-4 py-2" : "px-4 py-2"}>
        {visible.map((environment) => (
          <D4AgentEntry
            key={environment.environmentId}
            compact={visible.length > 1}
            environmentId={environment.environmentId}
            label={environments.length > 1 ? environment.label : undefined}
          />
        ))}
      </View>
      {children}
    </>
  );
}

export function D4AgentEntry({
  compact = false,
  environmentId,
  label,
}: {
  compact?: boolean;
  environmentId: EnvironmentId;
  label?: string;
}) {
  const config = useEnvironmentServerConfig(environmentId);
  const connection = useEnvironmentConnectionState(environmentId);
  const connected = connection.data?.phase === "connected";
  const state = useD4AgentState(environmentId, config?.settings.d4Agent.enabled === true);
  const ensure = useAtomCommand(serverEnvironment.ensureD4AgentThread);
  const allowed = useAtomValue(serverEnvironment.ensureD4AgentThread.permissionAtom(environmentId));
  const linkTo = useLinkTo();
  const navigation = useNavigation();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const phaseLabel = connected
    ? ""
    : connection.data?.phase === "connecting"
      ? " · Connecting"
      : " · Offline";
  const title = `Nia${label ? ` · ${label}` : ""}${phaseLabel}`;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        disabled={
          !config ||
          opening ||
          (config.settings.d4Agent.enabled === true
            ? allowed
              ? !connected
              : !state.data?.threadId
            : !connected)
        }
        className={cn(
          "rounded-xl border border-primary/30 bg-primary/10",
          compact ? "px-3 py-1.5" : "px-4 py-3",
          !connected && "opacity-60",
        )}
        onPress={async () => {
          if (!config) return;
          if (!config.settings.d4Agent.enabled) {
            openSettings(navigation, "SettingsThreads");
            return;
          }
          if (state.data?.threadId && !allowed) {
            await waitForAgentThread(environmentId, state.data.threadId);
            linkTo(
              `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(state.data.threadId)}`,
            );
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
              linkTo(
                `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(result.value.threadId)}`,
              );
            })
            .catch((failure: unknown) => setError(agentOpenFailureMessage(failure)))
            .finally(() => setOpening(false));
        }}
      >
        <Text className={cn("font-t3-semibold text-foreground", compact ? "text-sm" : "text-base")}>
          {title}
        </Text>
      </Pressable>
      {error ? (
        <View className="gap-2 py-2">
          <Text accessibilityRole="alert" className="text-sm text-foreground-muted">
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            className="self-start py-2"
            onPress={() => openSettings(navigation, "SettingsThreads")}
          >
            <Text className="text-sm text-primary-text">Settings</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
export function D4AgentPanel({
  environmentId,
  threadId,
  showHistory,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  /** Set when the screen's app bar owns the History button; the panel then shows no button. */
  showHistory?: boolean;
}) {
  const config = useEnvironmentServerConfig(environmentId);
  const identity = useEnvironmentQuery(
    config?.settings.d4Agent.enabled
      ? serverEnvironment.d4AgentIdentity({ environmentId, input: {} })
      : null,
  );
  return config?.settings.d4Agent.enabled && identity.data?.threadId === threadId ? (
    <D4AgentPanelContent
      environmentId={environmentId}
      threadId={threadId}
      showHistory={showHistory}
    />
  ) : null;
}
function D4AgentPanelContent({
  environmentId,
  threadId,
  showHistory: controlledHistory,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  showHistory: boolean | undefined;
}) {
  const query = useD4AgentState(environmentId);
  const resolveProposal = useAtomCommand(serverEnvironment.resolveD4AgentMemoryProposal);
  const canResolveProposal = useAtomValue(
    serverEnvironment.resolveD4AgentMemoryProposal.permissionAtom(environmentId),
  );
  const resolve = useAtomCommand(serverEnvironment.resolveD4AgentAction);
  const allowed = useAtomValue(
    serverEnvironment.resolveD4AgentAction.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const resolving = useRef(false);
  const [decisionState, setDecisionState] = useState<{
    id: string;
    message: string;
    error: boolean;
  } | null>(null);
  const [ownHistory, setShowHistory] = useState(false);
  const showHistory = controlledHistory ?? ownHistory;
  const [showReminders, setShowReminders] = useState(false);
  const liveThread = Option.getOrNull(useEnvironmentThread(environmentId, threadId).data);
  const { height: windowHeight } = useWindowDimensions();
  const linkTo = useLinkTo();
  const state = query.data;
  if (!state || state.threadId !== threadId) return null;
  const proposals = (state.memoryProposals ?? []).filter(
    (proposal) => proposal.context === state.brainContext,
  );
  const shownPendingProposals = proposals.filter(
    (proposal) => proposal.status === "pending",
  ).length;
  const pendingProposals = Math.max(state.memoryProposalCount ?? 0, shownPendingProposals);
  const notices = niaTrackingNotices(state);
  const overviews = (liveThread?.visibleTurnItems ?? [])
    .flatMap((row) =>
      row.item.type === "notification" && row.item.source.kind === "system" ? [row.item] : [],
    )
    .reverse();
  const hasHistory =
    notices.length > 0 ||
    overviews.length > 0 ||
    state.actionLog.some((record) => record.status !== "pending");
  const historyButton = controlledHistory === undefined && hasHistory;
  const hasContent =
    (state.reminders ?? []).length > 0 ||
    state.actionLog.some((record) => record.status === "pending") ||
    historyButton ||
    (hasHistory && showHistory) ||
    !state.modelAvailable ||
    proposals.some((proposal) => proposal.status !== "rejected") ||
    (state.otherContextProposalCounts ?? []).length > 0 ||
    Boolean(query.error || actionError || decisionState?.error);
  if (!hasContent) return null;
  return (
    <View
      className="border-b border-border bg-card"
      // A pending decision needs its reason and full request readable, so it may take most of a
      // short window (iPad split view, the app on a Mac) instead of the 256pt status strip.
      style={{
        maxHeight: state.actionLog.some((record) => record.status === "pending")
          ? Math.max(256, windowHeight * 0.6)
          : 256,
      }}
    >
      <ScrollView contentContainerClassName="gap-2 px-4 py-2">
        {(state.reminders ?? []).length > 0 || historyButton ? (
          <View className="flex-row flex-wrap items-center gap-2">
            {(state.reminders ?? []).length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showReminders }}
                className="self-start rounded-full border border-border px-3 py-2"
                onPress={() => setShowReminders(!showReminders)}
              >
                <Text className="text-sm text-primary-text">
                  Reminders · {state.reminders?.length}
                </Text>
              </Pressable>
            ) : null}
            {historyButton ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showHistory }}
                className="self-start rounded-full border border-border px-3 py-2"
                onPress={() => setShowHistory(!showHistory)}
              >
                <Text className="text-sm text-primary-text">History</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {showReminders
          ? state.reminders?.map((reminder) => (
              <Text key={reminder.id} className="text-sm text-foreground">
                <Text className="text-foreground-muted">
                  {new Date(reminder.at).toLocaleString()}
                </Text>{" "}
                {reminder.text}
              </Text>
            ))
          : null}
        {showHistory
          ? state.actionLog
              .filter((record) => record.status !== "pending")
              .slice(0, 20)
              .map((record) => (
                <AgentActionRecord
                  key={record.id}
                  environmentId={environmentId}
                  record={record}
                  allowed={allowed}
                  busy={busy}
                  onResolve={async () => undefined}
                />
              ))
          : null}
        {showHistory && notices.length > 0 ? (
          <View className="gap-2">
            <Text className={EYEBROW}>Task updates</Text>
            {notices.slice(0, 20).map((notice) => (
              <View key={notice.id} className={ROW_CARD}>
                <Text className={LABEL}>{new Date(notice.createdAt).toLocaleString()}</Text>
                <Text selectable className={BODY}>
                  {notice.text}
                </Text>
                {notice.links.map((link) =>
                  link.threadId === null ? null : (
                    <Pressable
                      key={link.threadId}
                      accessibilityRole="link"
                      className="self-start py-1"
                      onPress={() =>
                        linkTo(
                          `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(link.threadId!)}`,
                        )
                      }
                    >
                      <Text className={LINK}>{link.label}</Text>
                    </Pressable>
                  ),
                )}
              </View>
            ))}
          </View>
        ) : null}
        {showHistory && overviews.length > 0 ? (
          <View className="gap-2">
            <Text className={EYEBROW}>Overview</Text>
            {overviews.slice(0, 10).map((item) => (
              <View key={item.id} className={ROW_CARD}>
                <Text className={LABEL}>
                  {DateTime.toDate(item.startedAt ?? item.updatedAt).toLocaleString()}
                </Text>
                <Text selectable className={BODY}>
                  {item.detail ?? item.summary}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {!state.modelAvailable ? (
          <Text className="text-sm text-foreground-muted">
            {agentUnavailableMessage(state.unavailableReason)}
          </Text>
        ) : null}
        {proposals.some((proposal) => proposal.status !== "rejected") ? (
          <View className="gap-2 py-2">
            <Text className={EYEBROW}>Memory proposals · {pendingProposals} pending</Text>
            {pendingProposals > shownPendingProposals ? (
              <Text className="text-xs text-foreground-muted">
                Showing the oldest {shownPendingProposals}. Review them to see the rest.
              </Text>
            ) : null}
            {proposals
              .filter((proposal) => proposal.status !== "rejected")
              .map((proposal) => (
                <View key={proposal.id} className={CARD}>
                  <Text className={LABEL}>
                    {proposal.context} · {proposal.createdAt ?? "Creation time unavailable"} ·{" "}
                    {proposal.status}
                  </Text>
                  <Text selectable className={BODY}>
                    {proposal.text}
                  </Text>
                  {proposal.status === "pending" ? (
                    <View className="gap-2">
                      {[true, false].map((approve) => (
                        <RequestActionButton
                          key={String(approve)}
                          label={approve ? "Approve" : "Reject"}
                          tone={approve ? "primary" : "danger"}
                          disabled={!canResolveProposal || busy}
                          onPress={async () => {
                            setBusy(true);
                            setActionError(null);
                            await resolveProposal({
                              environmentId,
                              input: { proposalId: proposal.id, approve },
                            })
                              .then((result) => {
                                if (result._tag === "Failure")
                                  setActionError("Could not review this memory proposal.");
                                query.refresh();
                              })
                              .catch(() => setActionError("Could not review this memory proposal."))
                              .finally(() => setBusy(false));
                          }}
                        />
                      ))}
                    </View>
                  ) : proposal.status === "approved" ? (
                    <Pressable
                      accessibilityRole="button"
                      className="self-start py-1"
                      onPress={() => {
                        void Clipboard.setStringAsync(proposal.text).catch(() =>
                          setActionError(
                            "Could not copy this memory proposal. Select the text to copy it.",
                          ),
                        );
                      }}
                    >
                      <Text className={LINK}>Copy text</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
          </View>
        ) : null}
        {(state.otherContextProposalCounts ?? []).map(({ context, count }) => (
          <Text key={context} className={LABEL}>
            Pending memory proposals · {context}: {count}
          </Text>
        ))}
        {state.actionLog
          .filter((record) => record.status === "pending")
          .map((record) => (
            <AgentActionRecord
              key={record.id}
              environmentId={environmentId}
              record={record}
              allowed={allowed}
              busy={busy}
              onRefresh={query.refresh}
              feedback={decisionState?.id === record.id ? decisionState : null}
              onResolve={async (decision, options) => {
                if (resolving.current) return;
                resolving.current = true;
                setBusy(true);
                setDecisionState({
                  id: record.id,
                  message: decision === "approve" ? "Approving…" : "Denying…",
                  error: false,
                });
                // A rejected command reads as null; the React Compiler cannot compile try/finally.
                const result = await resolve({
                  environmentId,
                  input: { actionId: record.id, decision, ...options },
                }).catch(() => null);
                setDecisionState(
                  result === null || result._tag === "Failure"
                    ? {
                        id: record.id,
                        message: d4ActionFailureMessage(
                          result === null ? null : squashAtomCommandFailure(result),
                        ),
                        error: true,
                      }
                    : null,
                );
                resolving.current = false;
                setBusy(false);
                query.refresh();
              }}
            />
          ))}
        {query.error ? (
          <Text accessibilityRole="alert" className={ALERT}>
            {query.error}
          </Text>
        ) : null}
        {actionError ? (
          <Text accessibilityRole="alert" className={ALERT}>
            {actionError}
          </Text>
        ) : null}
        {decisionState?.error &&
        !state.actionLog.some(
          (record) => record.id === decisionState.id && record.status === "pending",
        ) ? (
          <Text accessibilityRole="alert" className={ALERT}>
            {decisionState.message}
          </Text>
        ) : null}
      </ScrollView>
    </View>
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
  const undoArchive = useAtomCommand(serverEnvironment.undoD4AgentArchive);
  const canUndoArchive = useAtomValue(
    serverEnvironment.undoD4AgentArchive.permissionAtom(environmentId),
  );
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState<string | null>(null);
  const linkTo = useLinkTo();
  const { height: windowHeight } = useWindowDimensions();
  const config = useEnvironmentServerConfig(environmentId);
  const tag = launchTag(record.type);
  const project = useProject(
    tag === null ? null : scopeProjectRef(environmentId, ProjectId.make(record.targetId)),
  );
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
  const heading = actionHeading(record, project?.title);
  const fullText = detail.data ? actionFullText(detail.data.action) : null;
  const createdThreadId = record.threadId;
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
  const details = (
    <>
      {heading.detail && !(open && (sendAction || launchAction)) ? (
        <Text selectable className={NOTE}>
          {(pending ? fullText : null) ?? heading.detail}
        </Text>
      ) : null}
      {reviewing && detail.data && !sendAction && !launchAction && !switchAction ? (
        <Text selectable className="font-mono text-xs text-foreground-secondary">
          {JSON.stringify(
            {
              context: detail.data.context,
              action: detail.data.action,
              ...(typeof detail.data.result === "string" ? {} : { result: detail.data.result }),
            },
            null,
            2,
          )}
        </Text>
      ) : null}
      {reviewing && typeof detail.data?.result === "string" ? (
        <Text selectable className={NOTE}>
          {detail.data.result}
        </Text>
      ) : null}
      {open && launchAction ? (
        <View className={DETAIL_BOX}>
          <Text className={LABEL}>Target project · {project?.title ?? launchAction.projectId}</Text>
          {"pipelineId" in launchAction && launchAction.pipelineId ? (
            <Text className={LABEL}>Pipeline · {launchAction.pipelineId}</Text>
          ) : null}
          <Text className={LABEL}>
            Model · {formatModelSelectionLabel(config?.providers, launchAction.modelSelection)}
          </Text>
          {launchAction.modelSelection.options?.map((option) => (
            <Text key={option.id} className={LABEL}>
              Task model option · {option.id}: {String(option.value)}
            </Text>
          ))}
          {"schedule" in launchAction ? (
            <Text className={LABEL}>Schedule · {actionScheduleLabel(launchAction.schedule)}</Text>
          ) : null}
          <Text className={LABEL}>Final prompt</Text>
          <Text selectable className={BODY}>
            {launchAction.text}
          </Text>
        </View>
      ) : null}
      {open && switchAction ? (
        <View className={DETAIL_BOX}>
          <Text className={LABEL}>
            {switchAction.originalText
              ? `Request to resend in ${switchAction.targetContext ?? "the new context"}`
              : "No request will be resent."}
          </Text>
          {switchAction.originalText ? (
            <Text selectable className={BODY}>
              {switchAction.originalText}
            </Text>
          ) : null}
        </View>
      ) : null}
      {open && sendAction ? (
        <View className={DETAIL_BOX}>
          {sendAction.originalText !== undefined ? (
            <>
              <Text className={LABEL}>Original</Text>
              <Text selectable className={BODY}>
                {sendAction.originalText}
              </Text>
            </>
          ) : null}
          <Text className={LABEL}>Rewritten prompt</Text>
          {editing ? (
            <TextInput
              accessibilityLabel="Edit rewritten prompt"
              multiline
              value={finalText}
              onChangeText={setEditedText}
              className="min-h-24 rounded-[14px] border border-border bg-card-alt p-3 font-sans text-sm text-foreground"
            />
          ) : (
            <Text selectable className={BODY}>
              {finalText}
            </Text>
          )}
          {pending ? (
            <Pressable
              accessibilityRole="button"
              className="self-start py-1"
              disabled={!canApprove}
              onPress={() => setEditing(!editing)}
            >
              <Text className={LINK}>{editing ? "Done editing" : "Edit"}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </>
  );
  return (
    <View className={pending ? CARD : ROW_CARD}>
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className={EYEBROW}>{pending ? "Approval needed" : record.status}</Text>
        {tag ? (
          <Text className="rounded-md bg-primary/15 px-1.5 py-0.5 font-t3-bold text-2xs text-primary-text">
            {tag}
          </Text>
        ) : null}
      </View>
      <Text className={cn("font-t3-bold text-foreground", pending ? "text-base" : "text-sm")}>
        {heading.title}
      </Text>
      <Text className={LABEL}>{new Date(record.createdAt).toLocaleString()}</Text>
      {record.failure ? (
        <Text selectable className={ALERT}>
          Failed · {record.failure}
        </Text>
      ) : null}
      {record.note ? (
        <View className="gap-1">
          <Text selectable className={BODY}>
            <Text className="text-foreground-muted">Why · </Text>
            {record.note.why}
          </Text>
          <Text selectable className={BODY}>
            <Text className="text-foreground-muted">Effect · </Text>
            {record.note.effect}
          </Text>
        </View>
      ) : null}
      {pending ? (
        // The full request scrolls inside the card so the decision buttons stay visible.
        <ScrollView style={{ maxHeight: Math.max(140, windowHeight * 0.25) }} nestedScrollEnabled>
          <View className="gap-2">{details}</View>
        </ScrollView>
      ) : (
        details
      )}
      {pending ? (
        <View className="gap-2">
          <RequestActionButton
            label={approveLabel(record.type)}
            tone="primary"
            disabled={!canApprove || (sendAction !== null && !finalText.trim())}
            onPress={() =>
              void onResolve(
                "approve",
                sendAction && editedText !== null ? { editedText } : undefined,
              )
            }
          />
          {sendAction?.originalText ? (
            <RequestActionButton
              label="Send original"
              tone="secondary"
              disabled={!canApprove}
              onPress={() => void onResolve("approve", { sendOriginal: true })}
            />
          ) : null}
          <RequestActionButton
            label="Deny"
            tone="danger"
            disabled={!allowed || busy}
            onPress={() => void onResolve("deny")}
          />
        </View>
      ) : null}
      {feedback ? (
        <Text
          accessibilityRole={feedback.error ? "alert" : "text"}
          className={feedback.error ? ALERT : NOTE}
        >
          {feedback.message}
        </Text>
      ) : null}
      {pending && !allowed ? (
        <Text accessibilityRole="alert" className={NOTE}>
          This connection cannot approve or deny actions.
        </Text>
      ) : null}
      {pending && allowed && !detail.data && detail.isPending && !detail.error ? (
        <Text accessibilityRole="text" className={NOTE}>
          Loading action details…
        </Text>
      ) : null}
      {pending && detail.data && detail.data.status !== "pending" ? (
        <Text accessibilityRole="text" className={NOTE}>
          This action is no longer pending. Refresh its status.
        </Text>
      ) : null}
      {pending && !detail.data && detail.isSuccess ? (
        <Text className={NOTE}>
          This action is no longer pending or available. Refresh its status.
        </Text>
      ) : null}
      {pending &&
      (feedback?.error ||
        detail.error ||
        (detail.isSuccess && (!detail.data || detail.data.status !== "pending"))) ? (
        <Pressable
          accessibilityRole="button"
          className="self-start py-1"
          disabled={busy}
          onPress={() => {
            detail.refresh();
            onRefresh?.();
          }}
        >
          <Text className={LINK}>Refresh status</Text>
        </Pressable>
      ) : null}
      {pending ? null : (
        <Pressable
          accessibilityRole="button"
          className="self-start py-1"
          onPress={() => setReviewing(!reviewing)}
        >
          <Text className={LINK}>{reviewing ? "Hide action details" : "Review action"}</Text>
        </Pressable>
      )}
      {detail.error ? (
        <Text accessibilityRole="alert" className={ALERT}>
          {detail.error}
        </Text>
      ) : null}
      {(record.type === "auto-archive" || record.type === "archive") &&
      record.status === "executed" ? (
        <Pressable
          accessibilityRole="button"
          className="self-start py-1"
          disabled={!canUndoArchive || undoing}
          onPress={async () => {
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
          <Text className={LINK}>{undoing ? "Restoring…" : "Undo archive"}</Text>
        </Pressable>
      ) : null}
      {undoError ? (
        <Text accessibilityRole="alert" className={ALERT}>
          Could not restore this thread.
        </Text>
      ) : null}
      {createdThreadId ? (
        <Pressable
          accessibilityRole="link"
          className="self-start py-1"
          onPress={() =>
            linkTo(
              `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(createdThreadId)}`,
            )
          }
        >
          <Text className={LINK}>Open thread</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
