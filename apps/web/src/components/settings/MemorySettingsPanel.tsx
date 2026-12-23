import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { useContext, useEffect, useState } from "react";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { almanac } from "../../state/almanac";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Input } from "../ui/input";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { MemoryLibrary } from "./MemoryLibrary";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";

type Tab = "library" | "settings";

// Settings search links to the Almanac section inside the Settings tab.
const TAB_FOR_HASH: Readonly<Record<string, Tab>> = { "memory-almanac": "settings" };

export function MemorySettingsPanel() {
  const { target } = useSettingsScope();
  return target ? (
    <MemoryPanel key={target.environmentId} environmentId={target.environmentId} />
  ) : (
    <SettingsPageContainer>
      <p>Select a connected environment.</p>
    </SettingsPageContainer>
  );
}

export function MemoryPanel({ environmentId }: { environmentId: EnvironmentId }) {
  const registry = useContext(RegistryContext);
  const almanacStatus = useEnvironmentQuery(almanac.almanacStatusQuery(environmentId));
  const hash = useLocation({ select: (location) => location.hash.replace(/^#/, "") });
  const linkedTab = TAB_FOR_HASH[hash];
  const [chosenTab, setChosenTab] = useState<Tab>("library");
  // The settings container clears the hash once it finds the target, so the choice must outlive it.
  if (linkedTab && linkedTab !== chosenTab) setChosenTab(linkedTab);
  const tab = linkedTab ?? chosenTab;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the window focus listener; Almanac changes outside this client.
  useEffect(() => {
    const refresh = () => almanac.refreshListings(environmentId, registry);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [environmentId, registry]);
  const almanacConnected = almanacStatus.data?.connected ?? false;
  const summary = !almanacStatus.data
    ? (almanacStatus.error ?? "Checking Almanac…")
    : almanacConnected
      ? "Almanac connected"
      : almanacStatus.data.configured
        ? "Almanac unreachable"
        : "Almanac not set up";
  return (
    <SettingsPageContainer width={tab === "library" ? "expanded" : "wide"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ToggleGroup
          aria-label="Memory view"
          variant="segmented"
          value={[tab]}
          onValueChange={(next) => {
            if (next[0] === "library" || next[0] === "settings") setChosenTab(next[0]);
          }}
        >
          <ToggleGroupItem value="library">Library</ToggleGroupItem>
          <ToggleGroupItem value="settings">Settings</ToggleGroupItem>
        </ToggleGroup>
        <p className="text-sm text-muted-foreground">{summary}</p>
      </div>
      {tab === "library" ? (
        <MemoryLibrary
          environmentId={environmentId}
          almanacEnabled={almanacStatus.data?.configured !== false}
        />
      ) : (
        <AlmanacConfiguration environmentId={environmentId} almanacConnected={almanacConnected} />
      )}
    </SettingsPageContainer>
  );
}

function AlmanacConfiguration({
  environmentId,
  almanacConnected,
}: {
  environmentId: EnvironmentId;
  almanacConnected: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const registry = useContext(RegistryContext);
  const command = useEnvironmentSettings(environmentId).almanac.command;
  const update = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A committed command change invalidates the Almanac connection and its derived queries.
  useEffect(() => {
    almanac.refresh(environmentId, registry);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A committed command change invalidates the Almanac connection.
  }, [environmentId, registry, command]);
  return (
    <SettingsSection {...searchableSetting("memory-almanac")}>
      <fieldset disabled={!canWrite}>
        <SettingsRow
          title="Connection command"
          description="Starts Almanac's MCP server over stdio, for example through ssh. Leave empty to use this server's default."
          status={almanacConnected ? "Connected" : "Not connected"}
          control={
            <Input
              aria-label="Almanac connection command"
              key={command}
              defaultValue={command}
              onBlur={(e) => update({ almanac: { command: e.target.value.trim() } })}
            />
          }
        />
      </fieldset>
    </SettingsSection>
  );
}
