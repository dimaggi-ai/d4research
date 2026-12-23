import { EnvironmentId } from "@d4research/contracts/baseSchemas";
import {
  DEFAULT_READ_ALOUD_SETTINGS,
  EMPTY_SPEECH_SYNTHESIS_CATALOG,
  type ReadAloudSettings,
} from "@d4research/contracts/readAloud";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ReadAloudSection } from "./ReadAloudSection";

const mocks = vi.hoisted(() => ({
  settings: null as ReadAloudSettings | null,
  failures: 0,
  catalogError: "",
  connection: { environmentId: "voice-host" },
  playback: { id: null, status: "idle" },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => AsyncResult.success({ readAloud: mocks.settings }),
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: {},
  saveMobilePreferences: {},
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async (patch: { readAloud: ReadAloudSettings }) => {
    mocks.settings = patch.readAloud;
  },
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId: "voice-host", label: "Voice host" }] }),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
  usePreparedConnection: () => Option.some(mocks.connection),
}));
vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  ScrollView: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  TextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
  }: {
    value: string;
    onChangeText(value: string): void;
    accessibilityLabel: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onInput={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("expo-speech", () => ({ getAvailableVoicesAsync: async () => [] }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityRole,
  }: {
    children?: ReactNode;
    accessibilityRole?: "alert";
  }) => <p role={accessibilityRole}>{children}</p>,
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: (props: { children?: ReactNode }) => <section>{props.children}</section>,
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress(): void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({ label, onPress }: { label: string; onPress(): void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/ListToggleRow", () => ({ ListToggleRow: () => null }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("../read-aloud/playback", () => ({
  readAloudController: { subscribe: () => () => {}, getSnapshot: () => mocks.playback, stop() {} },
}));
vi.mock("@d4research/client-runtime/voice-input", () => ({
  getSpeechSynthesisModels: () => "catalog",
  downloadSpeechSynthesisModel: () => "download",
  isSpeechModelBusyError: () => false,
  speechModelDownloadErrorDetail: () => null,
}));
vi.mock("../voice-input/voiceDestination", () => ({
  runSpeech: async (operation: string) => {
    if (operation === "catalog")
      return {
        ...EMPTY_SPEECH_SYNTHESIS_CATALOG,
        defaultModel: "voice",
        models: [{ id: "voice", name: "Voice", install: { state: "downloadable", size: 1 } }],
        error: mocks.catalogError,
      };
    if (mocks.failures-- > 0) throw new Error("download failed");
  },
}));

async function mount() {
  await using cleanup = new AsyncDisposableStack();
  const reactGlobal = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
  };
  const previous = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  cleanup.defer(() => {
    reactGlobal.IS_REACT_ACT_ENVIRONMENT = previous;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup.defer(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      host.remove();
    }
  });
  await act(async () => root.render(<ReadAloudSection />));
  const owned = cleanup.move();
  return {
    host,
    async [Symbol.asyncDispose]() {
      await owned.disposeAsync();
    },
  };
}

async function click(host: HTMLElement, label: string) {
  const button = [...host.querySelectorAll("button")].find((entry) => entry.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it.each(["retry", "source change"])("clears a failed download after %s", async (action) => {
  mocks.settings = {
    ...DEFAULT_READ_ALOUD_SETTINGS,
    provider: "local",
    environmentId: EnvironmentId.make("voice-host"),
  };
  mocks.failures = 1;
  mocks.catalogError = "";
  await using screen = await mount();
  await click(screen.host, "Download Voice");
  expect(screen.host.querySelector('[role="alert"]')?.textContent).toContain("Could not download");
  if (action === "retry") {
    mocks.catalogError = "Later catalog error";
    await click(screen.host, "Download Voice");
  } else {
    await click(screen.host, "Speech provider");
    await click(screen.host, "Off");
  }
  if (action === "retry")
    expect(screen.host.querySelector('[role="alert"]')?.textContent).toBe("Later catalog error");
  else expect(screen.host.querySelector('[role="alert"]')).toBeNull();
});
