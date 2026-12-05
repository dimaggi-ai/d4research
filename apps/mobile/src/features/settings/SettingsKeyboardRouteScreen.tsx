import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import {
  DEFAULT_COMPOSER_ENTER_BEHAVIOR,
  type ComposerEnterBehavior,
} from "../../lib/composerEnterBehavior";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "../../state/preferences";
import { usePromptTidyAvailability } from "../prompt-tidy/nativePromptTidy";
import { SettingsChoiceRow } from "./components/SettingsChoiceRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const SEND_MODIFIER = Platform.OS === "android" ? "Ctrl" : "Command";

const ENTER_BEHAVIOR_OPTIONS: ReadonlyArray<{
  readonly behavior: ComposerEnterBehavior;
  readonly label: string;
  readonly description: string;
}> = [
  {
    behavior: "send",
    label: "Send message",
    description: "Return sends the message. Shift-Return inserts a new line.",
  },
  {
    behavior: "newline",
    label: "Insert new line",
    description: `Return inserts a new line. ${SEND_MODIFIER}-Return sends the message.`,
  },
];

export function SettingsKeyboardRouteScreen() {
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);
  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const selectedBehavior = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.composerEnterBehavior ?? DEFAULT_COMPOSER_ENTER_BEHAVIOR)
    : null;
  const promptTidyAvailable = usePromptTidyAvailability();
  const promptTidyEnabled =
    AsyncResult.isSuccess(preferencesResult) && preferencesResult.value.promptTidyEnabled === true;

  return (
    <SettingsScreen title="Keyboard">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title="Return key">
          {ENTER_BEHAVIOR_OPTIONS.map((option, index) => (
            <SettingsChoiceRow
              key={option.behavior}
              label={option.label}
              description={option.description}
              selected={selectedBehavior === option.behavior}
              separated={index > 0}
              disabled={!preferencesReady}
              onPress={() => savePreferences({ composerEnterBehavior: option.behavior })}
            />
          ))}
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          Applies to the composer when a hardware keyboard is connected.
        </Text>
        <SettingsSection title="Apple Intelligence">
          <SettingsSwitchRow
            icon={{ ios: "wand.and.sparkles", android: "auto_awesome" }}
            label="Tidy button"
            value={promptTidyEnabled && promptTidyAvailable}
            disabled={!preferencesReady || !promptTidyAvailable}
            onValueChange={(value) => savePreferences({ promptTidyEnabled: value })}
          />
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          {promptTidyAvailable
            ? "Adds a composer button that fixes typos and dictation filler on this device before you send. Code, paths, and references stay as written."
            : "Requires Apple Intelligence on iOS 26 or later. Turn it on in the Settings app, then return here."}
        </Text>
      </ScrollView>
    </SettingsScreen>
  );
}
