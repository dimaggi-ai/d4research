import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@d4research/client-runtime/errors";
import { scopeProjectRef } from "@d4research/client-runtime/environment";
import { squashAtomCommandFailure } from "@d4research/client-runtime/state/runtime";
import type { ProjectId } from "@d4research/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { m } from "../../i18n/messages";
import { useProject, useProjects, useThreadShell } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import {
  closeThreadWorkspaceDialog,
  threadWorkspaceDialogAtom,
  type ThreadWorkspaceDialogRequest,
} from "../../state/threadWorkspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";

export function ThreadWorkspaceDialogHost() {
  const request = useAtomValue(threadWorkspaceDialogAtom);
  return request === null ? null : (
    <ThreadWorkspaceDialog key={request.thread.threadId + request.mode} request={request} />
  );
}

function ThreadWorkspaceDialog({ request }: { readonly request: ThreadWorkspaceDialogRequest }) {
  const { thread, mode } = request;
  const gt = useGT();
  const shell = useThreadShell(thread);
  const current = useProject(shell ? scopeProjectRef(thread.environmentId, shell.projectId) : null);
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === thread.environmentId &&
      !project.archivedAt &&
      !project.isScratch &&
      (project.id !== shell?.projectId || shell.worktreePath !== null),
  );
  const move = useAtomCommand(projectEnvironment.moveThreadWorkspace, { reportFailure: false });
  const [selection, setSelection] = useState<ProjectId | "scratch" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = shell?.worktreePath ?? current?.workspaceRoot;
  const close = () => closeThreadWorkspaceDialog(request);
  const submit = async () => {
    const target =
      mode === "scratch" || selection === "scratch"
        ? ({ type: "scratch" } as const)
        : selection === null
          ? null
          : ({ type: "project", projectId: selection } as const);
    if (!target || pending) return;
    setPending(true);
    setError(null);
    const result = await move({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, target },
    });
    setPending(false);
    if (result._tag === "Failure") {
      setError(
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not change the workspace.`,
      );
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Thread workspace updated`,
    });
    close();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>
            {mode === "scratch" ? <T>Continue without project</T> : <T>Move thread to project</T>}
          </DialogTitle>
          <DialogDescription>
            {mode === "scratch" ? (
              <T>This thread will continue in an empty folder. Its conversation stays here.</T>
            ) : (
              <T>The conversation stays with the thread. Files stay in their current folder.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="thread-workspace-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            className="space-y-4"
          >
            {mode === "project" && source ? (
              <div className="space-y-1 text-sm">
                <div className="font-medium">
                  <T>Current folder</T>
                </div>
                <code className="block break-all text-xs text-muted-foreground">{source}</code>
              </div>
            ) : null}
            {mode === "project" ? (
              <RadioGroup
                aria-label={gt`Destination project`}
                value={selection ?? ""}
                onValueChange={(value) => setSelection(value as ProjectId | "scratch")}
                disabled={pending}
              >
                {projects.map((project) => (
                  <label
                    key={project.id}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3"
                  >
                    <Radio value={project.id} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{project.title}</span>
                      <span className="block break-all font-mono text-xs text-muted-foreground">
                        {project.workspaceRoot}
                      </span>
                    </span>
                  </label>
                ))}
                {!current?.isScratch ? (
                  <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3">
                    <Radio value="scratch" />
                    <span className="text-sm font-medium">
                      <T>No project</T>
                    </span>
                  </label>
                ) : null}
              </RadioGroup>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={pending}>
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form="thread-workspace-form"
            disabled={pending || (mode === "project" && selection === null)}
          >
            {pending ? <T>Saving…</T> : mode === "scratch" ? <T>Continue</T> : <T>Move thread</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
