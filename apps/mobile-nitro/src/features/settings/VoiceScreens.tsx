import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { connectionCatalogDisplayUrl } from "@d4research/client-runtime/connection";
import { errorDisplayMessage } from "@d4research/client-runtime/errors";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@d4research/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type EnvironmentSpeechModel,
} from "@d4research/contracts";
import { formatBytes } from "@d4research/shared/formatBytes";
import { speechModelDownloadPercent } from "@d4research/shared/speech";
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural, type Msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import {
  cancelVoiceModelDownload,
  chooseVoiceDestination,
  getNativeVoice,
  installVoiceModel,
  selectVoiceModel,
  voiceConnectionAtom,
  voiceGrantAtom,
  voiceModelsAtom,
  voiceStatusAtom,
} from "../../state/voice.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { SwipeActions } from "../../ui/SwipeActions.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, confirmAlert } from "../../ui/uikit.ts";
import {
  isMicrophoneDevice,
  type MicrophoneEntry,
  type MicrophoneKind,
  microphoneEntryKey,
  rememberMicrophones,
} from "../voice/microphonePriority.ts";
import { deviceMicrophoneOrder, useLocalSpeechAvailable } from "../voice/voiceSession.ts";
import { ActionRow, ChoiceRow, ConfirmRow, Note, SettingsPage, TextBlock } from "./controls.tsx";

const isDownloading = (model: EnvironmentSpeechModel) =>
  model.state === "downloading" || model.state === "verifying";

const MICROPHONE_KINDS: Record<
  MicrophoneKind,
  {
    readonly label: string | Msg;
    readonly row: string;
    readonly rowDescription: string;
    readonly icon: string;
  }
> = {
  wired: {
    label: msg({ context: "microphone connection type" })`Wired`,
    row: msg("Other wired"),
    rowDescription: msg("Headsets and USB microphones not listed here"),
    icon: "cable.connector",
  },
  bluetooth: {
    label: msg("Bluetooth"),
    row: msg("Other Bluetooth"),
    rowDescription:
      Platform.OS === "android"
        ? msg("Earbuds, headsets, and cars, including Android Auto, not listed here")
        : msg("AirPods, headsets, and cars not listed here"),
    icon: "headphones",
  },
  builtIn: {
    label: msg({ context: "microphone connection type" })`Built-in`,
    row: msg("Built-in microphone"),
    rowDescription: msg("The microphone on this device"),
    icon: "iphone",
  },
  carPlay: {
    label: "CarPlay",
    row: "CarPlay",
    rowDescription: msg("The car’s microphone"),
    icon: "car",
  },
};

function readMicPermission(): string {
  try {
    return getNativeVoice().microphonePermission();
  } catch {
    return "undetermined";
  }
}

async function saveVoiceDestination(
  environmentId: EnvironmentId | null,
  m: ReturnType<typeof useMessages>,
) {
  try {
    await chooseVoiceDestination(environmentId);
  } catch {
    alert(
      m(msg("Could not save transcription choice")),
      m(
        msg(
          "Dictation on an environment is off for this session. Save again before closing the app, or your previous choice may return when it restarts.",
        ),
      ),
    );
  }
}

function EnvironmentDestinationRow(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl: string | null;
  readonly connected: boolean;
  readonly selected: boolean;
}) {
  const m = useMessages();
  const local = useAtomValue(voiceConnectionAtom(props.environmentId)) !== null;

  return (
    <ChoiceRow
      title={props.label}
      selected={props.selected}
      disabled={!local}
      description={
        !props.connected
          ? m(msg("Not connected"))
          : !local
            ? m(msg("Transcription unavailable"))
            : (props.displayUrl ?? m(msg("Send finished recordings to this environment.")))
      }
      onPress={() => {
        if (props.selected) return;
        void confirmAlert({
          title: m(msg`Send microphone audio to ${{ environment: props.label }}?`),
          message: m(
            msg`Finished recordings will be sent to ${{ destination: props.displayUrl ?? props.label }} for transcription. You can switch back to This device at any time.`,
          ),
          confirmTitle: m(msg("Use environment")),
        }).then((confirmed) => {
          if (confirmed) void saveVoiceDestination(props.environmentId, m);
        });
      }}
    />
  );
}

function LocalModelMethodRow(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onOpenModels: () => void;
}) {
  const m = useMessages();
  const connection = useAtomValue(voiceConnectionAtom(props.environmentId));
  const status = AsyncResult.getOrElse(
    useAtomValue(voiceStatusAtom(props.environmentId)),
    () => null,
  );
  const models =
    AsyncResult.getOrElse(useAtomValue(voiceModelsAtom(props.environmentId)), () => null)?.models ??
    [];
  const canManage = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);

  if (!connection || !status || !status.supported) {
    return (
      <ChoiceRow
        title={m(msg("Local model"))}
        description={
          !connection
            ? m(msg("Not available on this environment"))
            : status?.supported === false
              ? status.reason
              : m(msg("Checking…"))
        }
        selected={props.selected}
        disabled
        onPress={() => {}}
      />
    );
  }

  const active = status.state === "missing-model" ? null : status;
  const pending = models.find(isDownloading);
  const description = pending
    ? pending.state === "verifying"
      ? m(msg`Verifying ${{ model: pending.name }}…`)
      : m(
          msg`Downloading ${{ model: pending.name }} · ${{ percent: speechModelDownloadPercent(pending.downloaded ?? 0, pending.size) }}%`,
        )
    : active
      ? m(msg`Local model · ${{ size: formatBytes(active.size) }}`)
      : canManage
        ? m(msg("No model installed · Choose one to download"))
        : m(
            msg`No model installed · Add one using ${{ product: "T3 Code" }} on ${{ environment: props.label }}`,
          );

  return (
    <GroupedRow
      icon="waveform"
      title={active?.model ?? m(msg("Local model"))}
      subtitle={description}
      detail={props.selected ? m(msg("Selected")) : undefined}
      chevron
      onPress={() => {
        if (!props.selected) props.onSelect();
        if (props.selected || !active) props.onOpenModels();
      }}
    />
  );
}

function MicrophoneOrderRow(props: {
  readonly entry: MicrophoneEntry;
  readonly position: number;
  readonly count: number;
  readonly onMove: (steps: number) => void;
  readonly onForget: (() => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const kind = MICROPHONE_KINDS[props.entry.kind];
  const title = isMicrophoneDevice(props.entry) ? props.entry.name : m(kind.row);
  const subtitle = isMicrophoneDevice(props.entry) ? m(kind.label) : m(kind.rowDescription);
  const canUp = props.position > 1;
  const canDown = props.position < props.count;

  const openActions = () => {
    const actions: Array<{ readonly title: string; readonly run: () => void }> = [];
    if (canUp) actions.push({ title: m(msg("Move up")), run: () => props.onMove(-1) });
    if (canDown) actions.push({ title: m(msg("Move down")), run: () => props.onMove(1) });
    if (props.onForget) {
      actions.push({
        title: m(msg({ context: "verb, forget a microphone" })`Forget`),
        run: props.onForget,
      });
    }
    if (actions.length === 0) return;
    void chooseOption(
      title,
      actions.map((action) => ({ title: action.title, selected: false })),
    ).then((index) => {
      actions[index]?.run();
    });
  };

  const row = (
    <GroupedRow
      icon={kind.icon}
      title={title}
      subtitle={subtitle}
      detail={`#${props.position}`}
      onPress={openActions}
    />
  );

  if (!props.onForget) return row;
  const forgetLabel = m(msg({ context: "verb, forget a microphone" })`Forget`);
  return (
    <SwipeActions
      actions={[
        {
          id: "forget",
          title: forgetLabel,
          accessibilityLabel: m(msg`Forget ${{ title }}`),
          systemImage: "trash",
          tone: "danger",
        },
      ]}
      resetKey={microphoneEntryKey(props.entry)}
      background={theme.groupedCard}
      onAction={(id) => {
        if (id === "forget") props.onForget?.();
      }}
    >
      {row}
    </SwipeActions>
  );
}

function EnvironmentMethodSection(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly selected: boolean;
  readonly onSelectLocal: () => void;
  readonly onOpenModels: () => void;
}) {
  const m = useMessages();

  return (
    <GroupedSection title={m(msg`Method on ${{ environment: props.label }}`)}>
      <LocalModelMethodRow
        environmentId={props.environmentId}
        label={props.label}
        selected={props.selected}
        onSelect={props.onSelectLocal}
        onOpenModels={props.onOpenModels}
      />
    </GroupedSection>
  );
}

export function VoiceScreen() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const presentations = [...useAtomValue(environmentPresentations.presentationsAtom).values()];
  const grant = useAtomValue(voiceGrantAtom);
  const preferences = useAtomValue(preferencesAtom);
  const [permission, setPermission] = useState(readMicPermission);
  const [detectingMics, setDetectingMics] = useState(false);

  const grantEnvironment = grant
    ? presentations.find(
        (entry) => entry.entry.target.environmentId === grant.destination.environmentId,
      )
    : undefined;
  const localSpeechAvailable = useLocalSpeechAvailable();
  const entries = deviceMicrophoneOrder(preferences.microphones);

  const moveMicrophone = (key: string, steps: number) => {
    const current = [...deviceMicrophoneOrder(readPreferences().microphones)];
    const from = current.findIndex((entry) => microphoneEntryKey(entry) === key);
    const to = Math.min(current.length - 1, Math.max(0, from + steps));
    if (from === -1 || from === to) return;
    const [moved] = current.splice(from, 1);
    current.splice(to, 0, moved!);
    void savePreferences({ microphones: current });
  };

  const forgetMicrophone = (key: string) => {
    const next = deviceMicrophoneOrder(readPreferences().microphones).filter(
      (entry) => microphoneEntryKey(entry) !== key,
    );
    void savePreferences({ microphones: next });
  };

  const detectMicrophones = async () => {
    if (detectingMics) return;
    setDetectingMics(true);
    try {
      const voice = getNativeVoice();
      await voice.configureRecordingSession(true);
      const inputs = voice.availableInputs();
      await voice.releaseRecording();
      const current = deviceMicrophoneOrder(readPreferences().microphones);
      const updated = rememberMicrophones(current, inputs);
      if (updated !== current) {
        await savePreferences({ microphones: updated });
      }
    } catch {
      // Ignore probe failures on devices/simulators without audio hardware.
    } finally {
      setDetectingMics(false);
    }
  };

  const grantEnvironmentId = grantEnvironment?.entry.target.environmentId ?? null;

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Transcribe on"))}>
        <ChoiceRow
          title={m(msg("This device"))}
          description={m(msg("Audio stays on this device and is transcribed here."))}
          selected={grant === null}
          onPress={() => void saveVoiceDestination(null, m)}
        />
        {presentations.map((env) => {
          const envId = env.entry.target.environmentId;
          const displayUrl = connectionCatalogDisplayUrl(env.entry);
          return (
            <EnvironmentDestinationRow
              key={envId}
              environmentId={envId}
              label={env.entry.target.label}
              displayUrl={displayUrl}
              connected={env.connection.phase === "connected"}
              selected={grant?.destination.environmentId === envId}
            />
          );
        })}
        {grant !== null && grantEnvironment === undefined ? (
          <ChoiceRow
            title={m(msg("Previously selected environment"))}
            description={m(msg("No longer paired"))}
            selected
            disabled
            onPress={() => {}}
          />
        ) : null}
      </GroupedSection>

      {grantEnvironment !== undefined && grantEnvironmentId !== null ? (
        <EnvironmentMethodSection
          environmentId={grantEnvironmentId}
          label={grantEnvironment.entry.target.label}
          selected={grant?.destination.environmentId === grantEnvironmentId}
          onSelectLocal={() => void saveVoiceDestination(grantEnvironmentId, m)}
          onOpenModels={() => navigation.push("VoiceModels", { environmentId: grantEnvironmentId })}
        />
      ) : null}

      {grant === null && !localSpeechAvailable ? (
        <Note>
          {Platform.OS === "android"
            ? m(
                msg(
                  "On-device transcription is not available on this device. Choose a connected environment above to transcribe with a local server model.",
                ),
              )
            : m(
                msg(
                  "Dictation on this device needs iOS 26 or later, a supported device, and a supported language. Choose a connected environment above to transcribe on a server.",
                ),
              )}
        </Note>
      ) : null}

      {permission === "undetermined" || permission === "denied" ? (
        <GroupedSection
          title={m(msg("Microphone access"))}
          footer={
            permission === "undetermined"
              ? m(msg("Allow microphone access to record and to see your microphones."))
              : m(
                  msg`Turn on microphone access for ${{ product: "T3 Code" }} in Settings to use voice input.`,
                )
          }
        >
          <ActionRow
            icon="mic"
            title={
              permission === "undetermined"
                ? m(msg("Allow microphone access"))
                : m(msg("Open Settings"))
            }
            onPress={() => {
              if (permission === "undetermined") {
                void getNativeVoice()
                  .requestMicrophonePermission()
                  .then(() => setPermission(readMicPermission()));
              } else {
                t3Platform().openAppSettings();
              }
            }}
          />
        </GroupedSection>
      ) : null}

      <GroupedSection
        title={m(msg("Preferred order"))}
        footer={
          Platform.OS === "android"
            ? m(
                msg(
                  "Voice input uses the first connected microphone in this list. Tap a row to reorder it. A wired or Bluetooth microphone is added by name when detected or used; swipe left on a named microphone to forget it.",
                ),
              )
            : m(
                msg(
                  "Voice input uses the first connected microphone in this list. Tap a row to reorder it. A wired or Bluetooth microphone is added by name when detected or used; swipe left on a named microphone to forget it.",
                ),
              )
        }
      >
        {entries.map((entry, index) => {
          const key = microphoneEntryKey(entry);
          return (
            <MicrophoneOrderRow
              key={key}
              entry={entry}
              position={index + 1}
              count={entries.length}
              onMove={(steps) => moveMicrophone(key, steps)}
              onForget={isMicrophoneDevice(entry) ? () => forgetMicrophone(key) : undefined}
            />
          );
        })}
        {permission === "granted" ? (
          <ActionRow
            icon="arrow.clockwise"
            title={m(msg("Detect connected microphones"))}
            busy={detectingMics}
            onPress={() => void detectMicrophones()}
          />
        ) : null}
      </GroupedSection>
    </SettingsPage>
  );
}

export function VoiceModelsScreen() {
  const m = useMessages();
  const { environmentId } = useRoute().params as SettingsRoutes["VoiceModels"];
  const connection = useAtomValue(voiceConnectionAtom(environmentId));
  const status = AsyncResult.getOrElse(useAtomValue(voiceStatusAtom(environmentId)), () => null);
  const modelsAtom = voiceModelsAtom(environmentId);
  const modelsResult = useAtomValue(modelsAtom);
  const refreshModels = useAtomRefresh(modelsAtom);
  const refreshStatus = useAtomRefresh(voiceStatusAtom(environmentId));
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const models = AsyncResult.getOrElse(modelsResult, () => null)?.models ?? [];
  const downloading = busy !== null || models.some(isDownloading);

  // The environment reports download progress only when asked, so poll while one runs.
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(refreshModels, 1_000);
    return () => clearInterval(timer);
  }, [downloading, refreshModels]);

  const ready = connection !== null && status?.supported === true && canManage;
  const run = async <A, E>(
    key: string,
    command: AtomCommand<
      { readonly prepared: NonNullable<typeof connection>; readonly modelId: string },
      A,
      E
    >,
    modelId: string,
  ) => {
    if (connection === null || busy !== null) return;
    setBusy(key);
    setError(null);
    const result = await runAtomCommand(appAtomRegistry, command, {
      prepared: connection,
      modelId,
    });
    setBusy(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure) ?? failure.message)
          : String(failure),
      );
    }
    refreshModels();
    refreshStatus();
  };

  if (connection === null) {
    return (
      <SettingsPage>
        <Note>
          {m(
            msg(
              "This environment is not connected, or this connection can't use its voice models.",
            ),
          )}
        </Note>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage>
      {status?.supported === false ? <Note>{status.reason}</Note> : null}
      {canManage ? null : (
        <Note>{m(msg("This connection can't change this environment's settings."))}</Note>
      )}
      <GroupedSection
        {...(modelsResult._tag === "Initial"
          ? { footer: m(msg("Loading models…")) }
          : models.length === 0
            ? { footer: m(msg("This environment has no models to list.")) }
            : {})}
      >
        {models.map((model) => {
          const percent =
            model.state === "downloading" || model.state === "verifying"
              ? speechModelDownloadPercent(model.downloaded ?? 0, model.size)
              : null;
          const detail = [
            formatBytes(model.size),
            model.languages.length > 3
              ? m(
                  msg`${plural({ count: model.languages.length }, { one: part`${{ count: model.languages.length }} language`, other: part`${{ count: model.languages.length }} languages` })}`,
                )
              : model.languages.join(", ").toUpperCase(),
            model.recommended ? m(msg("Recommended")) : undefined,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <View key={model.id}>
              <TextBlock
                title={model.active ? m(msg`${{ model: model.name }} (in use)`) : model.name}
                lines={[
                  model.description,
                  detail,
                  percent === null
                    ? undefined
                    : model.state === "verifying"
                      ? m(msg("Verifying…"))
                      : m(msg`Downloading ${{ percent }}%`),
                ]}
              />
              {model.state === "downloadable" ? (
                <ConfirmRow
                  icon="arrow.down.circle"
                  title={m(msg({ context: "verb" })`Download`)}
                  confirmTitle={m(
                    msg`Download ${{ size: formatBytes(model.size) }} and use it for transcription?`,
                  )}
                  disabled={!ready || busy !== null}
                  onConfirm={() => void run(model.id, installVoiceModel, model.id)}
                />
              ) : null}
              {isDownloading(model) ? (
                <ActionRow
                  icon="xmark.circle"
                  title={m(msg("Cancel download"))}
                  disabled={!ready}
                  onPress={() => void run(`cancel:${model.id}`, cancelVoiceModelDownload, model.id)}
                />
              ) : null}
              {model.state === "installed" && !model.active ? (
                <ActionRow
                  icon="checkmark.circle"
                  title={m(msg("Use this model"))}
                  busy={busy === `select:${model.id}`}
                  disabled={!ready}
                  onPress={() => void run(`select:${model.id}`, selectVoiceModel, model.id)}
                />
              ) : null}
            </View>
          );
        })}
      </GroupedSection>
      {error === null ? null : <Note tone="danger">{error}</Note>}
    </SettingsPage>
  );
}
