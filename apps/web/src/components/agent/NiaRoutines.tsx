import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import { DEFAULT_SERVER_SETTINGS } from "@d4research/contracts/settings";
import { resolveD4AgentTaskModelSelection, type D4AgentState } from "@d4research/contracts/d4Agent";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import type { ScheduledTask } from "@d4research/contracts/scheduledTask";
import { createModelSelection } from "@d4research/shared/model";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ListTodoIcon } from "lucide-react";
import { useState } from "react";
import { useStore } from "zustand";
import type { useNiaRoutineDraft } from "./useNiaRoutineDraft";
import { formatModelSelectionLabel } from "@d4research/client-runtime/state/provider-instance-display";
import { useEnvironment, useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useMergedSettings } from "../../hooks/useSettings";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { SheetHeader, SheetTitle, SheetDescription } from "../ui/sheet";
import { RightPanelSheet } from "../RightPanelSheet";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { d4AgentTaskFailureMessage } from "./d4AgentTaskFeedback";
import { routineScheduleLabel, routineInContext } from "./niaRoutines.logic";

type NiaRoutinesProps = {
  environmentId: EnvironmentId;
  state: D4AgentState;
  draft: ReturnType<typeof useNiaRoutineDraft>;
};

export function NiaTasksSheet(props: NiaRoutinesProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div>
        <Button variant="ghost" size="sm" aria-label="Open Tasks" onClick={() => setOpen(true)}>
          <ListTodoIcon className="size-4" /> Tasks
        </Button>
      </div>
      <RightPanelSheet
        animationDurationMs={180}
        open={open}
        onClose={() => setOpen(false)}
        showCloseButton
        belowTitlebar
      >
        <SheetHeader>
          <SheetTitle>Tasks</SheetTitle>
          <SheetDescription>Scheduled jobs and preparation progress.</SheetDescription>
        </SheetHeader>
        {open ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <NiaRoutines {...props} />
          </div>
        ) : null}
      </RightPanelSheet>
    </>
  );
}

function TaskModelSection({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useMergedSettings(config?.settings ?? DEFAULT_SERVER_SETTINGS)!;
  const canConfigure = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const selection = resolveD4AgentTaskModelSelection(settings.d4Agent);
  return (
    <SettingsSection title={gt`Task model`} hideTitle>
      <SettingsRow
        title={gt`Task model`}
        description={gt`Runs the tasks Nia starts.`}
        control={
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={selection.instanceId}
            model={selection.model}
            lockedProvider={null}
            instanceEntries={providerInstanceEntriesFor(providers, settings, null)}
            modelOptionsByInstance={getCustomModelOptionsByInstance(
              settings,
              providers,
              selection.instanceId,
              selection.model,
            )}
            triggerAriaLabel="Nia task model"
            disabled={config === null || !canConfigure || saving}
            onInstanceModelChange={(instanceId, model) => {
              setSaving(true);
              setFailed(false);
              void updateSettings({
                environmentId,
                input: {
                  patch: {
                    d4Agent: {
                      ...settings.d4Agent,
                      taskModelSelection: createModelSelection(instanceId, model),
                    },
                  },
                },
              })
                .then(
                  (result) => setFailed(result._tag === "Failure"),
                  () => setFailed(true),
                )
                .finally(() => setSaving(false));
            }}
          />
        }
      >
        {failed ? (
          <p role="alert" className="text-destructive">
            Could not save Nia settings.
          </p>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

function NiaRoutines({ environmentId, state, draft }: NiaRoutinesProps) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providersByEnvironment = useEnvironmentProviders();
  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useMergedSettings(config?.settings ?? DEFAULT_SERVER_SETTINGS)!;
  const { brief, taskModelOverride, busy, error, sent } = useStore(draft);
  // The worker defaults to the task model, never to Nia's or the app's picker default.
  const taskModel = taskModelOverride ?? resolveD4AgentTaskModelSelection(settings.d4Agent);
  const taskPickerModel = taskModel;
  const taskEntries = providerInstanceEntriesFor(providers, settings, null);
  const taskModelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    taskPickerModel.instanceId,
    taskPickerModel.model,
  );
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  const tasks = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const canSend = useAtomValue(serverEnvironment.sendD4AgentMessage.permissionAtom(environmentId));
  const send = useAtomCommand(serverEnvironment.sendD4AgentMessage);
  const visible = tasks.data?.tasks.filter((task) =>
    routineInContext(
      task.projectId,
      state.brainContext,
      config?.settings.d4Agent.projectContexts ?? {},
    ),
  );
  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <TaskModelSection environmentId={environmentId} />
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (
            draft.getState().busy ||
            !brief.trim() ||
            !canSend ||
            !connected ||
            state.threadId === null
          )
            return;
          draft.setState({ busy: true, error: null, sent: false });
          try {
            const result = await send({
              environmentId,
              input: {
                text: `Prepare a new routine from this brief. Use prepare-routine to open a new visible setup thread, prepare prerequisites with bounded coding agents, and keep activation separate for review. Brief:\n${brief.trim()}`,
                taskModelSelection: taskModel,
                expectedContext: state.brainContext,
                expectedThreadId: state.threadId,
                followUpBehavior: "queue",
              },
            });
            if (result._tag === "Failure")
              draft.setState({
                busy: false,
                error: d4AgentTaskFailureMessage({
                  failure: squashAtomCommandFailure(result),
                  preserved: "Your brief is preserved.",
                  providers,
                  selection: taskModel,
                }),
              });
            else {
              draft.setState({ busy: false, brief: "", taskModelOverride: null, sent: true });
            }
          } catch {
            // No `finally`: React Compiler skips components whose handlers use one.
            draft.setState({
              busy: false,
              error: "Could not send this message. Your brief is preserved.",
            });
          }
        }}
      >
        <SettingsSection title="Scheduled jobs">
          <SettingsRow
            title="Worker"
            control={
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={taskPickerModel.instanceId}
                model={taskPickerModel.model}
                lockedProvider={null}
                instanceEntries={taskEntries}
                modelOptionsByInstance={taskModelOptions}
                triggerAriaLabel="Routine worker model"
                disabled={busy}
                onInstanceModelChange={(instanceId, model) =>
                  draft.setState({
                    taskModelOverride: createModelSelection(instanceId, model),
                    sent: false,
                  })
                }
              />
            }
          />
          <SettingsRow
            title={<label htmlFor="nia-routine-brief">New job</label>}
            description="Nia proposes the selected worker for approval. Scheduling starts after preparation finishes and you approve activation."
          >
            <textarea
              id="nia-routine-brief"
              value={brief}
              readOnly={busy}
              onChange={(event) => draft.setState({ brief: event.target.value, sent: false })}
              maxLength={12000}
              className="min-h-24 w-full rounded-md border border-input bg-background p-2 text-sm"
              placeholder="What should run, and when?"
            />
            <div className="mt-2 flex items-center gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={
                  !canSend || !connected || busy || !brief.trim() || state.threadId === null
                }
              >
                {busy ? "Sending…" : "Prepare job"}
              </Button>
              {sent ? <p role="status">Request sent. Review Nia’s proposal in the chat.</p> : null}
            </div>
            {error ? (
              <p role="alert" className="mt-2 text-destructive">
                {error}
              </p>
            ) : null}
          </SettingsRow>
        </SettingsSection>
      </form>
      <SettingsSection title="Routines" hideTitle>
        {(state.routines ?? [])
          .filter((routine) => routine.context === state.brainContext)
          .map((routine) => (
            <SettingsRow
              key={routine.id}
              title={routine.draft.title}
              description={`Preparation: ${routine.status}`}
              control={
                <Button
                  size="sm"
                  variant="ghost"
                  render={
                    <Link
                      to="/$environmentId/$threadId"
                      params={{ environmentId, threadId: routine.threadId }}
                    />
                  }
                >
                  Open preparation
                </Button>
              }
            >
              <details>
                <summary className="cursor-pointer">Proposed job</summary>
                <p>{routineScheduleLabel(routine.draft.schedule)}</p>
                <p>{formatModelSelectionLabel(providers, routine.draft.modelSelection)}</p>
                {routine.draft.pipelineId ? <p>{routine.draft.pipelineId}</p> : null}
                <p className="whitespace-pre-wrap break-words">{routine.draft.text}</p>
              </details>
              {routine.readiness ? <p>{routine.readiness.summary}</p> : null}
            </SettingsRow>
          ))}
        {!connected ? (
          <SettingsRow title="Connect to view routines." role="status" />
        ) : tasks.error ? (
          <SettingsRow
            title="Routines are unavailable."
            role="alert"
            control={
              <Button size="sm" variant="ghost" onClick={tasks.refresh}>
                Retry
              </Button>
            }
          />
        ) : visible === undefined ? (
          <SettingsRow title="Loading routines…" role="status" />
        ) : visible.length === 0 ? (
          <SettingsRow title="No scheduled jobs in this context." />
        ) : (
          visible.map((task) => (
            <RoutineRow
              key={task.id}
              draft={draft}
              task={task}
              environmentId={environmentId}
              connected={connected}
            />
          ))
        )}
      </SettingsSection>
      <SettingsSection title="Host routines" hideTitle>
        <SettingsRow
          title="Host routines"
          description="Read-only snapshots from local configuration. System timers and cron jobs are managed by the host."
        />
        {connected && state.hostRoutines?.status === "available" ? (
          state.hostRoutines.routines.map((routine) => (
            <SettingsRow
              key={routine.id}
              title={routine.title}
              description={`${routine.source} · Read-only`}
            >
              <p>
                {routine.enabled === null
                  ? "State unknown"
                  : routine.enabled
                    ? "Enabled"
                    : "Disabled"}{" "}
                · {routine.schedule} · {routine.timeZone}
              </p>
              <p>
                Next at snapshot:{" "}
                {routine.nextRunAt ? new Date(routine.nextRunAt).toLocaleString() : "Unknown"}
              </p>
              <p>
                Latest: {routine.lastRunStatus}
                {routine.lastRunAt ? ` · ${new Date(routine.lastRunAt).toLocaleString()}` : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                Observed: {new Date(routine.observedAt).toLocaleString()}
              </p>
            </SettingsRow>
          ))
        ) : (
          <SettingsRow
            title={
              state.hostRoutines?.status === "unavailable"
                ? "Host inventory could not be read."
                : "No host inventory available."
            }
          />
        )}
      </SettingsSection>
    </div>
  );
}

function RoutineRow({
  draft,
  task,
  environmentId,
  connected,
}: {
  task: ScheduledTask;
  draft: NiaRoutinesProps["draft"];
  environmentId: EnvironmentId;
  connected: boolean;
}) {
  const allowed = useAtomValue(
    serverEnvironment.setScheduledTaskEnabled.permissionAtom(environmentId),
  );
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled);
  const status = useStore(draft, (state) => state.toggles.get(task.id));
  const busy = status === "saving";
  function setStatus(next: "saving" | "failed" | null) {
    draft.setState(({ toggles }) => {
      const updated = new Map(toggles);
      if (next) updated.set(task.id, next);
      else updated.delete(task.id);
      return { toggles: updated };
    });
  }
  return (
    <SettingsRow
      title={task.title}
      description={`${task.enabled ? "Enabled" : "Disabled"} · ${routineScheduleLabel(task.schedule)}`}
    >
      <p>Next: {task.nextRunAt ? new Date(task.nextRunAt).toLocaleString() : "No next run"}</p>
      <p>
        Latest: {task.lastRunStatus}
        {task.lastRunAt ? ` · ${new Date(task.lastRunAt).toLocaleString()}` : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!allowed || !connected || busy}
          onClick={async () => {
            if (!allowed || !connected || draft.getState().toggles.get(task.id) === "saving")
              return;
            setStatus("saving");
            try {
              const result = await toggle({
                environmentId,
                input: { id: task.id, enabled: !task.enabled },
              });
              setStatus(result._tag === "Failure" ? "failed" : null);
            } catch {
              setStatus("failed");
            }
          }}
        >
          {busy ? "Saving…" : task.enabled ? "Disable" : "Enable"}
        </Button>
        {task.lastRunThreadId ? (
          <Button
            size="sm"
            variant="ghost"
            render={
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: task.lastRunThreadId }}
              />
            }
          >
            Latest run
          </Button>
        ) : null}
      </div>
      {!allowed ? <p className="text-xs text-muted-foreground">Read-only access</p> : null}
      {status === "failed" ? (
        <p role="alert" className="text-destructive">
          Could not update this job.
        </p>
      ) : null}
    </SettingsRow>
  );
}
