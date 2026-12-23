import { ClientSettingsSchema, type ClientSettings } from "@d4research/contracts/settings";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

function restoreLegacyWordWrap(settings: ClientSettings): ClientSettings {
  const rawSettings = window.localStorage.getItem(CLIENT_SETTINGS_STORAGE_KEY);
  if (rawSettings === null) {
    return settings;
  }

  const persistedSettings: unknown = JSON.parse(rawSettings);
  if (
    typeof persistedSettings !== "object" ||
    persistedSettings === null ||
    Array.isArray(persistedSettings) ||
    "wordWrap" in persistedSettings ||
    typeof (persistedSettings as { diffWordWrap?: unknown }).diffWordWrap !== "boolean"
  ) {
    return settings;
  }

  return {
    ...settings,
    wordWrap: (persistedSettings as { diffWordWrap: boolean }).diffWordWrap,
  };
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  const settings = getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, ClientSettingsSchema);
  return settings === null ? null : restoreLegacyWordWrap(settings);
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
