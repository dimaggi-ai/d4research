import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext, useRef, useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { almanac } from "../../state/almanac";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsMemoryLibrary } from "./SettingsMemoryLibrary";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsChoiceRow } from "./components/SettingsChoiceRow";
import { SettingsTextField } from "./components/SettingsTextField";
import {
  AndroidSettingsEnvironmentFilter,
  SettingsEnvironmentFilterHeader,
} from "./components/SettingsEnvironmentFilterHeader";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";

export function SettingsMemoryRouteScreen() {
  const { selectedTargets, selectedProjectKey } = useSettingsEnvironmentFilter();
  return (
    <>
      <SettingsEnvironmentFilterHeader />
      <SettingsScreen title="Memory" trailing={<AndroidSettingsEnvironmentFilter />}>
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-6 px-5 py-4"
          contentContainerStyle={{ paddingBottom: 48 }}
        >
          {selectedProjectKey !== null ? (
            <Text>Select All projects to open environment-wide memory.</Text>
          ) : selectedTargets.length === 0 ? (
            <Text>Select a connected environment.</Text>
          ) : (
            selectedTargets.map((target) => (
              <EnvironmentMemory key={target.environmentId} target={target} />
            ))
          )}
        </ScreenScrollView>
      </SettingsScreen>
    </>
  );
}

function EnvironmentMemory({ target }: { target: SettingsTarget }) {
  const environmentId = target.environmentId;
  const [view, setView] = useState<"library" | "settings">("library");
  const almanacStatus = useEnvironmentQuery(almanac.almanacStatusQuery(environmentId));
  return (
    <View className="gap-6">
      <SettingsSection title={target.label}>
        <SettingsChoiceRow
          label="Library"
          selected={view === "library"}
          onPress={() => setView("library")}
        />
        <SettingsChoiceRow
          label="Settings"
          selected={view === "settings"}
          onPress={() => setView("settings")}
        />
      </SettingsSection>
      {view === "library" ? (
        <SettingsMemoryLibrary
          environmentId={environmentId}
          almanacEnabled={almanacStatus.data?.configured ?? false}
        />
      ) : (
        <AlmanacSettings
          target={target}
          almanacConnected={almanacStatus.data?.connected ?? false}
        />
      )}
    </View>
  );
}

function AlmanacSettings({
  target,
  almanacConnected,
}: {
  target: SettingsTarget;
  almanacConnected: boolean;
}) {
  const environmentId = target.environmentId;
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const registry = useContext(RegistryContext);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (command: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: { patch: { almanac: { command: command.trim() } } },
    }).finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
    if (result._tag !== "Success") setError("Could not save the Almanac command.");
    almanac.refresh(environmentId, registry);
  };
  return (
    <View className="gap-6">
      <SettingsSection title="Almanac">
        <SettingsTextField
          label="Connection command"
          value={target.serverConfig.settings.almanac.command}
          disabled={!canWrite || busy}
          placeholder="Leave empty to use this server's default"
          onSave={(command) => void save(command)}
        />
        <Text>{almanacConnected ? "Connected" : "Not connected"}</Text>
      </SettingsSection>
      {error ? <Text accessibilityRole="alert">{error}</Text> : null}
    </View>
  );
}
