import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";

export function ScheduledTasksButton({ large }: { large: boolean }) {
  const navigation = useNavigation();
  const gt = useGT();
  return (
    <Pressable
      accessibilityLabel={gt`Scheduled tasks`}
      accessibilityRole="button"
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70"
      onPress={() => navigation.navigate("SettingsScheduledTasks")}
    >
      <SymbolView
        name="calendar.badge.clock"
        size={large ? 24 : 20}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );
}
