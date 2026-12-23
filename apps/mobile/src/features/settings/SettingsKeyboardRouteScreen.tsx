import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import {
  DEFAULT_COMPOSER_ENTER_BEHAVIOR,
  type ComposerEnterBehavior,
} from "../../lib/composerEnterBehavior";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { usePromptTidyAvailability } from "../prompt-tidy/nativePromptTidy";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const SEND_MODIFIER = Platform.OS === "android" ? "Ctrl" : "Command";

const ENTER_BEHAVIOR_OPTIONS: ReadonlyArray<{
  readonly behavior: ComposerEnterBehavior;
  readonly label: string;
  readonly description: string | Msg;
}> = [
  {
    behavior: "send",
    label: msg("Send message"),
    description: msg`${{ returnKey: "Return" }} sends the message. ${{ shiftReturn: "Shift-Return" }} inserts a new line.`,
  },
  {
    behavior: "newline",
    label: msg("Insert new line"),
    description: msg`${{ returnKey: "Return" }} inserts a new line. ${{ sendKeys: `${SEND_MODIFIER}-Return` }} sends the message.`,
  },
];

export function SettingsKeyboardRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const selectedBehavior = AsyncResult.isSuccess(preferencesResult)
    ? (preferencesResult.value.composerEnterBehavior ?? DEFAULT_COMPOSER_ENTER_BEHAVIOR)
    : null;
  const promptTidyAvailable = usePromptTidyAvailability();
  const promptTidyEnabled =
    AsyncResult.isSuccess(preferencesResult) && preferencesResult.value.promptTidyEnabled === true;

  return (
    <SettingsScreen title={gt`Keyboard`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={gt`Return key`}>
          {ENTER_BEHAVIOR_OPTIONS.map((option, index) => (
            <SettingsChoiceRow
              key={option.behavior}
              label={m(option.label)}
              description={m(option.description)}
              selected={selectedBehavior === option.behavior}
              separated={index > 0}
              disabled={!preferencesReady}
              onPress={() => {
                void savePreferences({ composerEnterBehavior: option.behavior });
              }}
            />
          ))}
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          <T>Applies to the composer when a hardware keyboard is connected.</T>
        </Text>
        <SettingsSection title="Apple Intelligence">
          <SettingsSwitchRow
            icon={{ ios: "pencil.and.scribble", android: "edit" }}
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
