import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Option from "effect/Option";
import * as Speech from "expo-speech";
import { plural, part, T, useGT } from "gt-react-native";
import { ScrollView, TextInput, View } from "react-native";
import { AuthSettingsWriteScope } from "@d4research/contracts/auth";
import {
  READ_ALOUD_SPEEDS,
  EMPTY_SPEECH_SYNTHESIS_CATALOG,
  WORD_TIMING_MODEL_ID,
  type ReadAloudSettings,
  type SpeechSynthesisCatalog,
} from "@d4research/contracts/readAloud";
import {
  cancelSpeechSynthesisModelDownload,
  downloadSpeechSynthesisModel,
  getSpeechSynthesisModels,
  isSpeechModelBusyError,
  removeSpeechSynthesisModel,
  speechModelDownloadErrorDetail,
} from "@d4research/client-runtime/voice-input";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Sheet } from "../../components/ui/Sheet";
import { CatalogPicker } from "./CatalogPicker";
import { runSpeech } from "../voice-input/voiceDestination";
import { readAloudController } from "../read-aloud/playback";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";

export function ReadAloudSection() {
  const gt = useGT();
  const speedFormat = new Intl.NumberFormat(useFormattingLocale());
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const settings = useReadAloudSettings();
  const enabled = settings.provider;
  const prepared = Option.getOrNull(usePreparedConnection(settings.environmentId));
  const canManage = useEnvironmentScope(settings.environmentId, AuthSettingsWriteScope);
  const { environments } = useEnvironments();

  const [sheet, setSheet] = useState<"source" | "model" | "voice" | "speed" | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The preview belongs to this screen, so leaving it stops the sample.
  useEffect(
    () => () => {
      if (readAloudController.getSnapshot().id === "preview") readAloudController.stop();
    },
    [],
  );
  const [catalogVersion, setCatalogVersion] = useState(0);
  const catalogKey = JSON.stringify([settings.environmentId, settings.provider]);
  const [catalogState, setCatalogState] = useState<{
    key: string;
    version: number;
    catalog: SpeechSynthesisCatalog;
    failed: boolean;
  }>({
    key: "",
    version: -1,
    catalog: EMPTY_SPEECH_SYNTHESIS_CATALOG,
    failed: false,
  });
  const catalog =
    catalogState.key === catalogKey ? catalogState.catalog : EMPTY_SPEECH_SYNTHESIS_CATALOG;
  const catalogError =
    catalogState.key === catalogKey && catalogState.version === catalogVersion
      ? catalogState.failed
        ? gt`Could not load speech models. Check the environment connection and speech server setup.`
        : catalog.error || ""
      : "";
  const model = settings.model || catalog.defaultModel;
  const [voices, setVoices] = useState<Speech.Voice[]>([]);
  const [error, setError] = useState("");
  const installSourceVersion = useRef(0);
  const state = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  const change = (patch: Partial<ReadAloudSettings>) => {
    readAloudController.stop();
    const readAloud = { ...settings, ...patch };
    if (
      readAloud.provider !== settings.provider ||
      readAloud.environmentId !== settings.environmentId
    ) {
      installSourceVersion.current++;
      setError("");
    }
    void savePreferences({ readAloud });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read installed system voices from the native speech engine.
  useEffect(() => {
    let mounted = true;
    void Speech.getAvailableVoicesAsync().then(
      (value) => {
        if (mounted) setVoices(value);
      },
      () => {},
    );
    return () => {
      mounted = false;
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load models when their environment or provider changes.
  useEffect(() => {
    if (!prepared || enabled !== "local") return;
    const abort = new AbortController();
    void runSpeech(getSpeechSynthesisModels(prepared, "local"), abort.signal).then(
      (value) => {
        if (!abort.signal.aborted)
          setCatalogState({
            key: catalogKey,
            version: catalogVersion,
            catalog: value,
            failed: false,
          });
      },
      () => {
        if (!abort.signal.aborted)
          setCatalogState({
            key: catalogKey,
            version: catalogVersion,
            catalog: EMPTY_SPEECH_SYNTHESIS_CATALOG,
            failed: true,
          });
      },
    );
    return () => abort.abort();
  }, [prepared, enabled, catalogKey, catalogVersion]);
  const selectedModel = catalog.models.find((entry) => entry.id === model);
  const install = settings.provider === "local" ? selectedModel?.install : undefined;
  // Keyed by environment and model, so switching models mid-download doesn't move the spinner.
  const installKey = JSON.stringify([settings.environmentId, selectedModel?.id]);
  const [installing, setInstalling] = useState<string | null>(null);
  const downloading =
    installing === installKey || install?.state === "downloading" || install?.state === "verifying";
  const wordTiming = catalog.wordTimingModel;
  const wordTimingKey = JSON.stringify([settings.environmentId, WORD_TIMING_MODEL_ID]);
  const timingDownloading =
    installing === wordTimingKey ||
    wordTiming?.state === "downloading" ||
    wordTiming?.state === "verifying";
  // Waits for the catalog request in flight; refreshing again would abort it.
  const refreshing = catalogState.version !== catalogVersion;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll the environment's download progress while it runs.
  useEffect(() => {
    if ((!downloading && !timingDownloading) || refreshing) return;
    const timer = setTimeout(() => setCatalogVersion((value) => value + 1), 1_000);
    return () => clearTimeout(timer);
  }, [downloading, timingDownloading, refreshing]);
  const selectedTarget = selectedModel ? { id: selectedModel.id, key: installKey } : undefined;
  const changeInstall = (action: "download" | "cancel" | "remove", target = selectedTarget) => {
    if (!prepared || !target) return;
    const requestKey = target.key;
    const sourceVersion = installSourceVersion.current;
    if (action === "download") setInstalling(requestKey);
    setError("");
    void runSpeech(
      action === "download"
        ? downloadSpeechSynthesisModel(prepared, target.id)
        : action === "cancel"
          ? cancelSpeechSynthesisModelDownload(prepared, target.id)
          : removeSpeechSynthesisModel(prepared, target.id),
    )
      .catch((cause) => {
        if (sourceVersion !== installSourceVersion.current) return;
        if (isSpeechModelBusyError(cause)) {
          const busy = gt`Only one model can be downloaded or changed at a time. Wait for the current one to finish, then try again.`;
          setError((current) => current || busy);
          return;
        }
        setError(
          action === "download"
            ? (speechModelDownloadErrorDetail(cause) ??
                gt`Could not download the model. Check the environment’s connection and disk space.`)
            : gt`Could not change the model. Try again.`,
        );
      })
      .finally(() => {
        if (action === "download")
          setInstalling((current) => (current === requestKey ? null : current));
        setCatalogVersion((value) => value + 1);
      });
  };
  const installProgress =
    install?.downloaded === undefined ? 0 : Math.round((install.downloaded / install.size) * 100);
  const voiceChoices =
    settings.provider === "system"
      ? voices.map((voice) => ({ id: voice.identifier, name: voice.name }))
      : (selectedModel?.voices ?? []).map((voice) => ({
          id: voice,
          name: selectedModel?.voiceNames?.[voice] ?? voice,
        }));
  const providerEnvironment = environments.find(
    (environment) => environment.environmentId === settings.environmentId,
  );
  // Only the preview's failure belongs here; a reply's shows where it was read.
  const previewError = state.id === "preview" ? state.error : undefined;
  return (
    <>
      <ListSection
        title={gt`Read aloud`}
        footer={gt`A local model runs on the selected environment. Playback stops when you leave the thread.`}
      >
        <ListActionRow
          label={gt`Speech provider`}
          detail={
            enabled === "local"
              ? (providerEnvironment?.label ?? gt`Unavailable environment`)
              : enabled === "system"
                ? gt`System voices`
                : gt({ context: "read aloud disabled" })`Off`
          }
          onPress={() => {
            setSheet("source");
          }}
        />
        {enabled !== "off" && (
          <>
            {enabled !== "system" &&
              catalog.supportsModelSelection &&
              catalog.models.length > 0 && (
                <ListActionRow
                  label={gt({ context: "text-to-speech model setting" })`Model`}
                  detail={selectedModel?.name || model || gt`Choose a model`}
                  onPress={() => setSheet("model")}
                />
              )}
            {(settings.provider === "system" ||
              (catalog.supportsVoiceSelection && catalog.models.length > 0)) && (
              <ListActionRow
                label={gt({ context: "the speaker voice used to read text aloud" })`Voice`}
                detail={
                  voiceChoices.find((voice) => voice.id === settings.voice)?.name ||
                  settings.voice ||
                  gt({ context: "default voice" })`Default`
                }
                onPress={() => setSheet("voice")}
              />
            )}
            <ListActionRow
              label={gt`Speed`}
              detail={gt`${{ speed: speedFormat.format(settings.speed) }}×`}
              onPress={() => setSheet("speed")}
            />
            <ListToggleRow
              label={gt`Background playback`}
              value={settings.backgroundPlayback}
              onValueChange={(backgroundPlayback) => change({ backgroundPlayback })}
            />
            <ListToggleRow
              label={gt`Skip code blocks`}
              value={settings.skipCodeBlocks}
              onValueChange={(skipCodeBlocks) => change({ skipCodeBlocks })}
            />
            <ListActionRow
              label={
                state.id === "preview" && state.status !== "error"
                  ? gt`Stop preview`
                  : gt`Play preview`
              }
              onPress={() =>
                state.id === "preview" && state.status !== "error"
                  ? readAloudController.stop()
                  : void readAloudController.start(
                      "preview",
                      gt`This is d4research. Your agent’s response is ready to read aloud.`,
                      settings,
                    )
              }
            />
          </>
        )}
      </ListSection>
      {install && prepared && selectedModel && (
        <ListSection
          title={gt`Local model`}
          footer={gt`Runs on the selected environment, so replies are read without leaving it.`}
        >
          {downloading ? (
            <ListActionRow
              label={gt`Cancel ${{ name: selectedModel.name }} download`}
              detail={
                install.state === "verifying"
                  ? gt`Verifying…`
                  : gt`${{ percent: installProgress }}% downloaded`
              }
              disabled={!canManage}
              onPress={() => changeInstall("cancel")}
            />
          ) : install.state === "installed" ? (
            <ListActionRow
              label={gt`Remove ${{ name: selectedModel.name }}`}
              detail={gt`Installed`}
              tone="danger"
              disabled={!canManage}
              onPress={() => changeInstall("remove")}
            />
          ) : (
            <ListActionRow
              label={gt`Download ${{ name: selectedModel.name }}`}
              detail={gt`${{ size: Math.round(install.size / 1024 / 1024) }} MB`}
              disabled={!canManage}
              onPress={() => changeInstall("download")}
            />
          )}
        </ListSection>
      )}
      {wordTiming && prepared && enabled !== "off" && (
        <ListSection
          title={gt`Word timing`}
          footer={gt`Follows each spoken word exactly and starts reading right at the word you pick. Without it, the highlight is estimated. The model is for non-commercial use only.`}
        >
          {timingDownloading ? (
            <ListActionRow
              label={gt`Cancel word timing download`}
              detail={
                wordTiming.state === "verifying"
                  ? gt`Verifying…`
                  : gt`${{
                      percent:
                        wordTiming.downloaded === undefined
                          ? 0
                          : Math.round((wordTiming.downloaded / wordTiming.size) * 100),
                    }}% downloaded`
              }
              disabled={!canManage}
              onPress={() =>
                changeInstall("cancel", { id: WORD_TIMING_MODEL_ID, key: wordTimingKey })
              }
            />
          ) : wordTiming.state === "installed" ? (
            <ListActionRow
              label={gt`Delete the word timing model`}
              detail={gt`Installed`}
              tone="danger"
              disabled={!canManage}
              onPress={() =>
                changeInstall("remove", { id: WORD_TIMING_MODEL_ID, key: wordTimingKey })
              }
            />
          ) : (
            <ListActionRow
              label={gt`Download the word timing model`}
              detail={gt`${{ size: Math.round(wordTiming.size / 1024 / 1024) }} MB`}
              disabled={!canManage}
              onPress={() =>
                changeInstall("download", { id: WORD_TIMING_MODEL_ID, key: wordTimingKey })
              }
            />
          )}
        </ListSection>
      )}
      {(error || catalogError || previewError) && (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error || catalogError || previewError}
        </Text>
      )}
      {sheet && (
        <Sheet
          title={
            sheet === "source"
              ? gt`Speech provider`
              : sheet === "model"
                ? gt({ context: "text-to-speech model setting" })`Model`
                : sheet === "speed"
                  ? gt`Speed`
                  : gt({ context: "the speaker voice used to read text aloud" })`Voice`
          }
          onClose={() => setSheet(null)}
        >
          {/* Starts below the sheet's translucent header, which otherwise covers the first row. */}
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-3 px-5 pt-2 pb-8"
          >
            {sheet === "source" ? (
              <>
                <ListSection>
                  {(["off", "system"] as const).map((provider) => (
                    <ListChoiceRow
                      key={provider}
                      label={
                        provider === "off"
                          ? gt({ context: "read aloud disabled" })`Off`
                          : gt`System voices`
                      }
                      selected={enabled === provider}
                      onPress={() => {
                        change({ provider, model: "", voice: "", environmentId: null });
                        setSheet(null);
                      }}
                    />
                  ))}
                </ListSection>
                {environments.length > 0 && (
                  <ListSection title={gt`On an environment`}>
                    {environments.map((environment) => (
                      <ListChoiceRow
                        key={environment.environmentId}
                        label={environment.label}
                        selected={
                          settings.provider === "local" &&
                          settings.environmentId === environment.environmentId
                        }
                        onPress={() => {
                          change({
                            provider: "local",
                            environmentId: environment.environmentId,
                            model: "",
                            voice: "",
                          });
                          setSheet(null);
                        }}
                      />
                    ))}
                  </ListSection>
                )}
              </>
            ) : sheet === "speed" ? (
              <ListSection>
                {READ_ALOUD_SPEEDS.map((speed) => (
                  <ListChoiceRow
                    key={speed}
                    label={gt`${{ speed: speedFormat.format(speed) }}×`}
                    selected={settings.speed === speed}
                    onPress={() => {
                      change({ speed });
                      setSheet(null);
                    }}
                  />
                ))}
              </ListSection>
            ) : sheet === "model" ? (
              <CatalogPicker
                items={catalog.models}
                value={settings.model || catalog.defaultModel}
                onChange={(model) => {
                  change({ model: model.id, voice: "" });
                  setSheet(null);
                }}
                searchLabel={gt`Search speech models`}
                placeholder={gt`Search speech models`}
                empty={<T>No speech model matches.</T>}
                showAllLabel={(count) =>
                  gt`${plural({ count }, { one: part`Show all ${{ count }} models`, other: part`Show all ${{ count }} models` })}`
                }
                describe={(model) =>
                  model.install ? (model.recommended ? gt`Recommended` : undefined) : model.id
                }
              />
            ) : voiceChoices.length === 0 ? (
              <ListSection>
                <View className="p-4">
                  <TextInput
                    accessibilityLabel={gt`Read-aloud voice`}
                    placeholder={gt`Default voice`}
                    value={settings.voice}
                    onChangeText={(voice) => change({ voice })}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="rounded-lg border border-border-subtle px-3 py-2 text-foreground"
                  />
                </View>
                <ListChoiceRow
                  label={gt({ context: "default voice" })`Default`}
                  selected={!settings.voice}
                  onPress={() => {
                    change({ voice: "" });
                    setSheet(null);
                  }}
                />
              </ListSection>
            ) : (
              <CatalogPicker
                items={[
                  { id: "", name: gt({ context: "default voice" })`Default` },
                  ...voiceChoices,
                ]}
                value={settings.voice}
                onChange={(voice) => {
                  change({ voice: voice.id });
                  setSheet(null);
                }}
                searchLabel={gt`Search voices`}
                placeholder={gt`Search voices`}
                empty={<T>No voice matches.</T>}
                showAllLabel={(count) =>
                  gt`${plural({ count }, { one: part`Show all ${{ count }} voices`, other: part`Show all ${{ count }} voices` })}`
                }
                describe={() => undefined}
              />
            )}
          </ScrollView>
        </Sheet>
      )}
    </>
  );
}
