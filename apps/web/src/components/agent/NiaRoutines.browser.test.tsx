import { act, render as renderComponent, type Screen } from "../../../test/render";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import type { D4AgentState } from "@d4research/contracts/d4Agent";
import { NiaTasksSheet } from "./NiaRoutines";
import { useNiaRoutineDraft } from "./useNiaRoutineDraft";

const mocks = vi.hoisted(() => ({
  allowed: true,
  connected: true,
  toggle: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  send: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  updateSettings: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
  defaultWorker: { instanceId: "codex", model: "gpt-default" },
  explicitWorker: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) =>
    atom === "config"
      ? {
          settings: {
            d4Agent: {
              projectContexts: {},
              taskModelSelection: mocks.defaultWorker,
            },
          },
        }
      : mocks.allowed,
}));
vi.mock("../../state/environments", () => ({
  useEnvironment: () => ({ connection: { phase: mocks.connected ? "connected" : "disconnected" } }),
  useEnvironmentProviders: () => new Map([["env:synthetic", []]]),
}));
vi.mock("../../hooks/useSettings", () => ({
  useMergedSettings: (settings: unknown) => settings,
}));
vi.mock("../../providerInstances", () => ({
  deriveProviderInstanceEntries: () => [],
  applyProviderInstanceSettings: (entries: unknown) => entries,
  sortProviderInstanceEntries: (entries: unknown) => entries,
  providerInstanceEntriesFor: () => [],
}));
vi.mock("../../modelSelection", () => ({
  resolveAppModelSelectionState: () => mocks.defaultWorker,
  getCustomModelOptionsByInstance: () => new Map(),
}));
vi.mock("../../state/server", () => ({
  EMPTY_SERVER_PROVIDERS: [],
  serverEnvironment: {
    configValueAtom: () => "config",
    scheduledTasksLive: () => "tasks",
    setScheduledTaskEnabled: { permissionAtom: () => "allowed", kind: "toggle" },
    sendD4AgentMessage: { permissionAtom: () => "allowed", kind: "send" },
    updateSettings: { permissionAtom: () => "allowed", kind: "update-settings" },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { kind: string }) =>
    command.kind === "toggle"
      ? mocks.toggle
      : command.kind === "update-settings"
        ? mocks.updateSettings
        : mocks.send,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      tasks: [
        {
          id: "job:synthetic",
          title: "Example routine",
          projectId: "project:synthetic",
          enabled: true,
          schedule: { type: "interval", everyMs: 60000 },
          nextRunAt: null,
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunThreadId: "thread:synthetic",
        },
      ],
    },
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children, params }: { children: ReactNode; params: { threadId: string } }) => (
    <a href={`#${params.threadId}`}>{children}</a>
  ),
}));
vi.mock("../ui/button", () => ({
  Button: ({
    children,
    render,
    variant: _variant,
    size: _size,
    ...props
  }: {
    children: ReactNode;
    render?: ReactElement<{ children?: ReactNode }>;
    variant?: string;
    size?: string;
  }) => (render ? cloneElement(render, {}, children) : <button {...props}>{children}</button>),
}));
vi.mock("../RightPanelSheet", () => ({
  RightPanelSheet: ({
    children,
    open,
    onClose,
  }: {
    children: ReactNode;
    open: boolean;
    onClose: () => void;
  }) =>
    open ? (
      <div>
        <button onClick={onClose}>Close tasks</button>
        {children}
      </div>
    ) : null,
}));
vi.mock("../ui/sheet", () => ({
  Sheet: ({ children, open }: { children: ReactNode; open: boolean }) =>
    open ? <div>{children}</div> : null,
  SheetPopup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  SheetDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));
vi.mock("../settings/settingsLayout", () => ({
  SettingsSection: ({
    children,
    title,
    hideTitle,
  }: {
    children: ReactNode;
    title: string;
    hideTitle?: boolean;
  }) => (
    <section>
      <h2 className={hideTitle ? "sr-only" : undefined}>{title}</h2>
      {children}
    </section>
  ),
  SettingsRow: ({
    children,
    control,
    description,
    title,
    ...props
  }: {
    children?: ReactNode;
    control?: ReactNode;
    description?: ReactNode;
    title: ReactNode;
  } & React.ComponentProps<"div">) => (
    <div {...props}>
      <div>{title}</div>
      {description ? <p>{description}</p> : null}
      {control}
      {children}
    </div>
  ),
}));
vi.mock("../chat/ProviderModelPicker", () => ({
  ProviderModelPicker: ({
    onInstanceModelChange,
    triggerAriaLabel,
  }: {
    onInstanceModelChange: (instanceId: string, model: string) => void;
    triggerAriaLabel?: string;
  }) => (
    <button
      type="button"
      onClick={() =>
        onInstanceModelChange(mocks.explicitWorker.instanceId, mocks.explicitWorker.model)
      }
    >
      {triggerAriaLabel === "Nia task model" ? triggerAriaLabel : "Worker picker"}
    </button>
  ),
}));

let host: HTMLDivElement;
let root: Screen;
const state = {
  brainContext: "Global",
  threadId: "nia:synthetic",
  routines: [],
} as unknown as D4AgentState;
async function setupFixture() {
  mocks.allowed = true;
  mocks.connected = true;
  mocks.toggle.mockClear();
  mocks.send.mockClear();
  mocks.updateSettings.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = await renderComponent(null, { container: host, router: false });
  return {
    async [Symbol.asyncDispose]() {
      await root[Symbol.asyncDispose]();
      host.remove();
    },
  };
}

function Session({ inputState }: { inputState: D4AgentState }) {
  const environmentId = EnvironmentId.make("env:synthetic");
  const draft = useNiaRoutineDraft(environmentId, inputState);
  return <NiaTasksSheet environmentId={environmentId} state={inputState} draft={draft} />;
}

async function open(inputState = state) {
  await act(async () => await root.rerender(<Session inputState={inputState} />));
  await act(async () =>
    (host.querySelector('[aria-label="Open Tasks"]') as HTMLButtonElement).click(),
  );
}
function button(text: string) {
  return [...host.querySelectorAll("button")].find((node) => node.textContent === text)!;
}
it("saves the picked task model on the server", async () => {
  await using _fixture = await setupFixture();
  await open();
  await act(async () => button("Nia task model").click());
  expect(mocks.updateSettings).toHaveBeenCalledWith({
    environmentId: "env:synthetic",
    input: {
      patch: { d4Agent: { projectContexts: {}, taskModelSelection: mocks.explicitWorker } },
    },
  });
  expect(mocks.send).not.toHaveBeenCalled();
});

it("lists status, next run and latest execution link; disables the exact selected job", async () => {
  await using _fixture = await setupFixture();
  await open();
  expect(host.textContent).toContain("Example routine");
  expect(host.textContent).toContain("Next: No next run");
  expect(host.querySelector('a[href="#thread:synthetic"]')).not.toBeNull();
  await act(async () => button("Disable").click());
  expect(mocks.toggle).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env:synthetic",
    input: { id: "job:synthetic", enabled: false },
  });
});
it("keeps pending toggles and failures across panel changes until a successful retry", async () => {
  await using _fixture = await setupFixture();
  const request = Promise.withResolvers<{ _tag: string }>();
  mocks.toggle.mockReturnValueOnce(request.promise);
  await open();
  await act(async () => button("Disable").click());
  await act(async () => button("Close tasks").click());
  await open();
  expect(button("Saving…")?.disabled).toBe(true);
  await act(async () => button("Close tasks").click());
  await act(async () => request.resolve({ _tag: "Failure" }));
  await open();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not update");
  await act(async () => button("Disable").click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(mocks.toggle).toHaveBeenCalledTimes(2);
});
it("keeps read-only access visible while disabling mutations", async () => {
  await using _fixture = await setupFixture();
  mocks.allowed = false;
  await open();
  expect(button("Disable").disabled).toBe(true);
  expect(button("Prepare job").disabled).toBe(true);
  expect(host.textContent).toContain("Read-only access");
  expect(mocks.toggle).not.toHaveBeenCalled();
});
it("does not expose cached rows while disconnected", async () => {
  await using _fixture = await setupFixture();
  mocks.connected = false;
  await open();
  expect(host.textContent).toContain("Connect to view routines.");
  expect(host.textContent).not.toContain("Example routine");
});

it("preserves the brief after failure and retries in the bound session", async () => {
  await using _fixture = await setupFixture();
  mocks.send.mockResolvedValueOnce({ _tag: "Failure" });
  await open();
  await act(async () => button("Worker picker").click());
  const input = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Check example releases every morning",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Prepare job").click());
  expect(input.value).toBe("Check example releases every morning");
  expect(host.textContent).toContain("Your brief is preserved.");
  await act(async () => button("Close tasks").click());
  await open();
  expect(host.querySelector("textarea")!.value).toBe("Check example releases every morning");
  await act(async () => button("Prepare job").click());
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(mocks.send.mock.calls[1]![0]).toMatchObject({
    environmentId: "env:synthetic",
    input: {
      expectedContext: "Global",
      expectedThreadId: "nia:synthetic",
      followUpBehavior: "queue",
      taskModelSelection: mocks.explicitWorker,
    },
  });
  expect(host.querySelector("textarea")!.value).toBe("");
});

it("does not send duplicate preparation requests while one is in flight", async () => {
  await using _fixture = await setupFixture();
  let finish!: (value: { _tag: string }) => void;
  mocks.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await open();
  const input = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Prepare example job",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    const form = host.querySelector("form")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(mocks.send).toHaveBeenCalledTimes(1);
  await act(async () => button("Close tasks").click());
  await open();
  expect(host.querySelector("textarea")!.readOnly).toBe(true);
  expect(button("Sending…").disabled).toBe(true);
  await act(async () => button("Close tasks").click());
  await open({ ...state, brainContext: "YB" });
  const other = host.querySelector("textarea")!;
  expect(other.value).toBe("");
  expect(other.readOnly).toBe(false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      other,
      "Separate job",
    );
    other.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => finish({ _tag: "Success" }));
  expect(other.value).toBe("Separate job");
  expect(host.textContent).not.toContain("Request sent.");
});

it("shows host inventory as dated read-only snapshots", async () => {
  await using _fixture = await setupFixture();
  await open({
    ...state,
    hostRoutines: {
      status: "available",
      routines: [
        {
          id: "host:example",
          title: "Example host timer",
          context: "Global",
          source: "systemd",
          schedule: "Daily at 09:00",
          timeZone: "UTC",
          enabled: true,
          nextRunAt: null,
          lastRunAt: null,
          lastRunStatus: "success",
          observedAt: "2026-01-01T00:00:00Z",
          capability: "read-only",
        },
      ],
    },
  });
  const heading = [...host.querySelectorAll("h2")].find(
    (candidate) => candidate.textContent === "Host routines",
  );
  const region = heading?.closest("section") ?? null;
  expect(region).not.toBeNull();
  if (!region) return;
  expect(region.textContent).toContain("Example host timer");
  expect(region.textContent).toContain("Observed:");
  expect(region.querySelectorAll("button").length).toBe(0);
});
