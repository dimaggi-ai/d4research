import { describe, expect, it, vi, afterEach, beforeEach } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ServerProvider } from "@d4research/contracts/server";
import { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import { act, createElement, useEffect } from "react";
import { RegistryContext } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createRoot, type Root } from "react-dom/client";

const refreshProviders = vi.hoisted(() =>
  vi.fn<
    (input: unknown) => Promise<{
      _tag: "Success";
      value: { providers: readonly ServerProvider[] };
    }>
  >(),
);
const atoms = vi.hoisted(() => ({
  providers: undefined as Atom.Writable<ReadonlyArray<ServerProvider> | null> | undefined,
}));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));

vi.mock("../../state/queries", () => ({
  useComposerPathSearch: () => ({ entries: [], isPending: false }),
  useComposerPullRequestSearch: () => ({ entries: [], isPending: false, error: null }),
  useThreadSearch: () => {},
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: vi.fn(),
  useComposerDraftSelection: () => null,
  composerContextImportsAtom: undefined,
  setComposerContextImporting: vi.fn(),
  setComposerDraftContext: vi.fn(),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "context-id" }));
vi.mock("../../state/projects", () => ({ projectEnvironment: { readFile: vi.fn() } }));
vi.mock("../../state/server", async () => {
  const Effect = await import("effect/Effect");
  return {
    serverEnvironment: {
      providersValueAtom: () => atoms.providers,
      refreshProviders: {
        label: "refresh",
        run: (registry: AtomRegistry.AtomRegistry, input: unknown) =>
          Effect.promise(() => refreshProviders(input)).pipe(
            Effect.map((result) => {
              registry.set(atoms.providers!, result.value.providers);
              return result.value;
            }),
          ),
      },
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => refreshProviders,
}));

import type { ModelOption } from "../../lib/modelOptions";
import { makeThreadShellFixture } from "../../test-fixtures";
import { getComposerDraftSnapshot, setComposerDraftContext } from "../../state/use-composer-drafts";
import {
  buildComposerModelItems,
  buildComposerSlashCommandItems,
  detectComposerMenuTrigger,
  resolveComposerCommandSelection,
  useComposerCommandMenu,
} from "./use-composer-command-menu";

describe("detectComposerMenuTrigger", () => {
  it.each([
    { text: "`see #4 more`", cursor: 7, suppressed: true },
    { text: "see #4 more", cursor: 6, suppressed: false },
    { text: "```c\n#4", cursor: 7, suppressed: true },
  ])("suppresses triggers inside code in $text", ({ text, cursor, suppressed }) => {
    const trigger = detectComposerMenuTrigger(text, cursor);
    expect(trigger === null).toBe(suppressed);
    if (!suppressed) expect(trigger).toMatchObject({ kind: "pull-request", query: "4" });
  });
});

describe("mobile slash commands", () => {
  it.each([false, true])(
    "keeps a provider's native /plan with legacy mode enabled=%s",
    (allowInteractionMode) => {
      const items = buildComposerSlashCommandItems({
        query: "pl",
        allowInteractionMode,
        atMessageStart: true,
        hasThread: true,
        selectedProviderStatus: {
          driver: ProviderDriverKind.make("antigravity"),
          showInteractionModeToggle: false,
          slashCommands: [{ name: "plan", description: "Plan with Antigravity" }],
        },
      });

      expect(items).toHaveLength(1);
      expect(items[0]?.type).toBe("provider-slash-command");
      const item = items[0];
      if (!item) throw new Error("Expected the native plan command");
      expect(
        resolveComposerCommandSelection({
          draftMessage: "/pl",
          allowInteractionMode,
          trigger: { rangeStart: 0, rangeEnd: 3 },
          item,
        }),
      ).toEqual({ text: "/plan ", cursor: 6, interactionMode: null });
    },
  );

  it("does not offer a native command inside the message", () => {
    expect(
      buildComposerSlashCommandItems({
        query: "plan",
        atMessageStart: false,
        hasThread: false,
        selectedProviderStatus: {
          driver: ProviderDriverKind.make("antigravity"),
          slashCommands: [{ name: "plan", description: "Plan with Antigravity" }],
        },
      }),
    ).toEqual([]);
  });

  it("offers T3's /clear in place of the provider's, only at the message start", () => {
    const claude = {
      driver: ProviderDriverKind.make("claudeAgent"),
      slashCommands: [{ name: "clear", description: "Clear conversation history" }],
    };
    const build = (offersFreshSession: boolean, atMessageStart = true) =>
      buildComposerSlashCommandItems({
        query: "cle",
        atMessageStart,
        hasThread: true,
        offersFreshSession,
        selectedProviderStatus: claude,
      }).map((item) => item.id);
    expect(build(true)).toEqual(["cmd:clear"]);
    expect(build(false)).toEqual(["pcmd:clear"]);
    expect(build(true, false)).toEqual([]);
  });
  it("still applies the T3 plan command for supported providers", () => {
    const items = buildComposerSlashCommandItems({
      query: "plan",
      atMessageStart: true,
      hasThread: true,
      allowInteractionMode: true,
      selectedProviderStatus: {
        driver: ProviderDriverKind.make("codex"),
        slashCommands: [],
      },
    });
    const item = items[0];
    if (!item) throw new Error("Expected the T3 plan command");
    expect(
      resolveComposerCommandSelection({
        draftMessage: "/plan",
        trigger: { rangeStart: 0, rangeEnd: 5 },
        item,
        allowInteractionMode: true,
      }),
    ).toEqual({ text: "", cursor: 0, interactionMode: "plan" });

    expect(
      resolveComposerCommandSelection({
        draftMessage: "/plan",
        trigger: { rangeStart: 0, rangeEnd: 5 },
        item,
        allowInteractionMode: false,
      }),
    ).toEqual({ text: "/plan ", cursor: 6, interactionMode: null });
  });
});

describe("mobile model mentions", () => {
  const provider = (
    instanceId: string,
    overrides: Partial<ServerProvider> = {},
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  });
  const option = (key: string, overrides: Partial<ModelOption> = {}): ModelOption => {
    const [instanceId = "", model = ""] = key.split(":");
    return {
      key,
      slug: model,
      label: "GPT-6.1",
      subtitle: "",
      providerKey: instanceId,
      providerLabel: "Traex",
      providerDriver: "codex",
      isDefault: false,
      isLegacy: false,
      capabilities: null,
      selection: { instanceId: ProviderInstanceId.make(instanceId), model },
      ...overrides,
    };
  };

  it("offers current, visible models labelled with their provider", () => {
    const items = buildComposerModelItems(
      [
        option("traex:gpt-6.1"),
        option("opencode:traex/gpt-6.1", {
          subtitle: "Traex",
          providerLabel: "OpenCode",
          providerDriver: "opencode",
        }),
        option("hidden:gpt-6.1", { isHidden: true }),
        option("gone:gpt-6.1", { isUnavailable: true }),
        option("old:gpt-5", { label: "GPT-5", isLegacy: true }),
      ],
      "gpt",
      ["traex", "opencode", "hidden", "gone", "old"].map((id) => provider(id)),
    );
    expect(items.map((item) => [item.id, item.description]).toSorted()).toEqual([
      ["model:opencode:traex/gpt-6.1", "OpenCode · Traex"],
      ["model:traex:gpt-6.1", "Traex"],
    ]);
  });

  it("finds a catalog slug even when the saved selection uses its default alias", () => {
    const instanceId = ProviderInstanceId.make("opencode");
    const slug = "moonshotai/kimi-k2.5";
    const saved = option(`opencode:${slug}`, {
      label: "Kimi K2.5",
      selection: { instanceId, model: "default" },
    });
    const items = buildComposerModelItems([saved], slug, [provider(instanceId)]);

    expect(items.map((item) => item.id)).toEqual([`model:${saved.key}`]);
  });

  it.each([
    ["missing", []],
    ["signed out", [provider("traex", { auth: { status: "unauthenticated" } })]],
  ] as const)("does not suggest a preserved selection whose provider is %s", (_, providers) => {
    expect(buildComposerModelItems([option("traex:gpt-6.1")], "gpt", providers)).toEqual([]);
  });
});

describe("workspace command discovery retry", () => {
  let root: Root;
  let registry: AtomRegistry.AtomRegistry;
  const environmentId = EnvironmentId.make("test-environment");
  const instanceId = ProviderInstanceId.make("claude");
  const provider = {
    instanceId,
    driver: ProviderDriverKind.make("claude"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    workspaceSnapshots: [
      {
        cwd: "/project-a",
        checkedAt: "2026-01-01T00:00:00.000Z",
        slashCommandsPending: true,
        slashCommands: [{ name: "compact" }],
        skills: [],
      },
    ],
  } satisfies ServerProvider;

  function Probe({ cwd, status = provider }: { cwd: string; status?: ServerProvider }) {
    useComposerCommandMenu({
      draftMessage: "/project",
      ownerKey: null,
      environmentId,
      projectCwd: cwd,
      selectedProviderStatus: status,
      hasThread: false,
      hasCompactableConversation: false,
      onChangeDraftMessage: () => {},
      onOpenModelPicker: () => {},
    });
    return null;
  }

  function renderProbe(props: { cwd: string; status?: ServerProvider }) {
    registry.set(atoms.providers!, [props.status ?? provider]);
    root.render(
      createElement(RegistryContext.Provider, { value: registry }, createElement(Probe, props)),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00.000Z") });
    atoms.providers = Atom.make<ReadonlyArray<ServerProvider> | null>([provider]);
    registry = AtomRegistry.make();
    refreshProviders.mockReset();
    refreshProviders.mockResolvedValue({ _tag: "Success", value: { providers: [provider] } });
    const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
    const container = {
      nodeType: 1,
      tagName: "DIV",
      namespaceURI: "http://www.w3.org/1999/xhtml",
      ownerDocument: document,
      addEventListener() {},
      removeEventListener() {},
    };
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { document, HTMLIFrameElement: EventTarget });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(container as unknown as HTMLElement);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    registry.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("retries partial commands after the cooldown without editing the draft", async () => {
    const recovered = {
      ...provider,
      workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        slashCommandsPending: false,
      })),
    };
    refreshProviders.mockResolvedValueOnce({ _tag: "Success", value: { providers: [provider] } });
    refreshProviders.mockResolvedValue({ _tag: "Success", value: { providers: [recovered] } });
    await act(async () => {
      renderProbe({ cwd: "/project-a" });
    });
    expect(refreshProviders).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(refreshProviders).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(refreshProviders).toHaveBeenCalledTimes(2);
    expect(refreshProviders).toHaveBeenLastCalledWith({
      environmentId,
      input: { instanceId, cwd: "/project-a" },
    });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(refreshProviders).toHaveBeenCalledTimes(2);
  });

  it.each(["pi", "acpRegistry"])(
    "does not poll a healthy %s workspace without discovery",
    async (driver) => {
      const unsupported = {
        ...provider,
        driver: ProviderDriverKind.make(driver),
        workspaceSnapshots: [],
      };
      refreshProviders.mockResolvedValue({ _tag: "Success", value: { providers: [unsupported] } });
      await act(async () => {
        renderProbe({ cwd: "/project-a", status: unsupported });
      });
      expect(refreshProviders).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(refreshProviders).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("arms the remaining cooldown when a concurrent scan publishes partial commands", async () => {
    const missing = { ...provider, workspaceSnapshots: [] };
    const recovered = {
      ...provider,
      workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        slashCommandsPending: false,
      })),
    };
    refreshProviders.mockResolvedValueOnce({ _tag: "Success", value: { providers: [missing] } });
    refreshProviders.mockResolvedValue({ _tag: "Success", value: { providers: [recovered] } });
    await act(async () => {
      renderProbe({ cwd: "/project-a", status: missing });
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(refreshProviders).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      renderProbe({ cwd: "/project-a", status: provider });
    });
    await act(() => vi.advanceTimersByTimeAsync(4_999));
    expect(refreshProviders).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(refreshProviders).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(refreshProviders).toHaveBeenCalledTimes(2);
  });

  it("does not retry when a concurrent scan publishes a complete workspace", async () => {
    const missing = { ...provider, workspaceSnapshots: [] };
    const recovered = {
      ...provider,
      workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        slashCommandsPending: false,
      })),
    };
    refreshProviders.mockResolvedValue({ _tag: "Success", value: { providers: [missing] } });
    await act(async () => {
      renderProbe({ cwd: "/project-a", status: missing });
    });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await act(async () => {
      renderProbe({ cwd: "/project-a", status: recovered });
    });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(refreshProviders).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries a rejected refresh while published discovery remains pending", async () => {
    const recovered = {
      ...provider,
      workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        slashCommandsPending: false,
      })),
    };
    refreshProviders.mockRejectedValueOnce(new Error("Connection lost"));
    refreshProviders.mockResolvedValue({ _tag: "Success", value: { providers: [recovered] } });
    await act(async () => {
      renderProbe({ cwd: "/project-a" });
    });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(refreshProviders).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(refreshProviders).toHaveBeenCalledTimes(2);
  });

  it("cancels the old workspace retry and does not duplicate an in-flight request", async () => {
    await act(async () => {
      renderProbe({ cwd: "/project-a" });
    });
    refreshProviders.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => {
      renderProbe({ cwd: "/project-b" });
    });
    expect(refreshProviders).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(refreshProviders).toHaveBeenCalledTimes(2);
    expect(refreshProviders).toHaveBeenLastCalledWith({
      environmentId,
      input: { instanceId, cwd: "/project-b" },
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a scheduled retry when the composer unmounts", async () => {
    await act(async () => {
      renderProbe({ cwd: "/project-a" });
    });
    await act(async () => {
      root.unmount();
    });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(refreshProviders).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("mobile thread context", () => {
  let root: Root;
  let registry: AtomRegistry.AtomRegistry;
  const captured: { current: ReturnType<typeof useComposerCommandMenu> | null } = {
    current: null,
  };
  const environmentId = EnvironmentId.make("test-environment");
  const shell = makeThreadShellFixture({
    environmentId,
    id: ThreadId.make("thread-1"),
    title: "Fix model picker",
  });

  function Probe(props: { draftMessage: string; onChangeDraftMessage: (text: string) => void }) {
    const value = useComposerCommandMenu({
      draftMessage: props.draftMessage,
      ownerKey: "draft-1",
      environmentId,
      threadShells: [shell],
      projectCwd: null,
      selectedProviderStatus: null,
      hasThread: true,
      hasCompactableConversation: false,
      onChangeDraftMessage: props.onChangeDraftMessage,
      onOpenModelPicker: () => {},
    });
    useEffect(() => {
      captured.current = value;
    });
    return null;
  }

  beforeEach(() => {
    atoms.providers = Atom.make<ReadonlyArray<ServerProvider> | null>([]);
    registry = AtomRegistry.make();
    const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
    const container = {
      nodeType: 1,
      tagName: "DIV",
      namespaceURI: "http://www.w3.org/1999/xhtml",
      ownerDocument: document,
      addEventListener() {},
      removeEventListener() {},
    };
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { document, HTMLIFrameElement: EventTarget });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(container as unknown as HTMLElement);
    vi.mocked(setComposerDraftContext).mockClear();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    registry.dispose();
    vi.unstubAllGlobals();
  });

  function renderMenu(draftMessage: string, onChangeDraftMessage: (text: string) => void) {
    vi.mocked(getComposerDraftSnapshot).mockReturnValue({
      text: draftMessage,
      context: undefined,
    } as unknown as ReturnType<typeof getComposerDraftSnapshot>);
    root.render(
      createElement(
        RegistryContext.Provider,
        { value: registry },
        createElement(Probe, { draftMessage, onChangeDraftMessage }),
      ),
    );
  }

  it("offers matching threads on @ and attaches one as context", async () => {
    const onChangeDraftMessage = vi.fn();
    await act(async () => {
      renderMenu("@fix", onChangeDraftMessage);
    });
    const threadItem = captured.current?.items.find((item) => item.type === "thread");
    expect(threadItem?.label).toBe("Fix model picker");
    if (!threadItem || !captured.current) throw new Error("Expected a thread item");
    act(() => {
      captured.current?.onSelect(threadItem);
    });
    expect(onChangeDraftMessage).toHaveBeenCalledWith(
      expect.stringContaining("[Fix model picker]("),
    );
    expect(setComposerDraftContext).toHaveBeenCalledWith("draft-1", {
      version: 1,
      records: [expect.objectContaining({ kind: "thread", title: "Fix model picker" })],
    });
  });

  it("attaches a picked thread at the caret without an @ mention", async () => {
    const onChangeDraftMessage = vi.fn();
    await act(async () => {
      renderMenu("hello", onChangeDraftMessage);
    });
    act(() => {
      captured.current?.addThreadContext({ environmentId, threadId: ThreadId.make("thread-1") });
    });
    expect(onChangeDraftMessage).toHaveBeenCalledWith(
      expect.stringContaining("hello[Fix model picker]("),
    );
    expect(setComposerDraftContext).toHaveBeenCalledWith("draft-1", {
      version: 1,
      records: [expect.objectContaining({ kind: "thread", title: "Fix model picker" })],
    });
  });
});
