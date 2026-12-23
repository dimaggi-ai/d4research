import { useGT } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { View, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { SettingsScreen } from "./components/SettingsScreen";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  applyShowcaseLocalEnvironmentDisplayUrls,
  resolveShowcaseEnvironmentUpdateDisplayUrl,
} from "../showcase/showcaseEnvironmentRows";
import { NativeHeaderToolbar } from "../../native/NativeHeaderToolbar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ConnectionEnvironmentRow } from "../connection/ConnectionEnvironmentRow";
import { cn } from "../../lib/cn";

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";

export function SettingsEnvironmentsRouteScreen() {
  const gt = useGT();
  const {
    connectedEnvironments,
    onReconnectEnvironment,
    onRemoveEnvironmentPress,
    onSetEnvironmentEnabled,
    onSetEnvironmentPinned,
    onUpdateEnvironment,
  } = useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const localEnvironments = SHOWCASE_ENABLED
    ? applyShowcaseLocalEnvironmentDisplayUrls(connectedEnvironments)
    : connectedEnvironments;
  const hasLocalEnvironments = localEnvironments.length > 0;
  const pinnedEnvironments = localEnvironments.filter((environment) => environment.isPinned);
  const unpinnedEnvironments = localEnvironments.filter((environment) => !environment.isPinned);
  const renderEnvironmentRows = (environments: typeof localEnvironments) => (
    <View collapsable={false} className="overflow-hidden rounded-[24px] bg-card">
      {environments.map((environment, index) => (
        <View
          key={environment.environmentId}
          collapsable={false}
          className={cn(index !== 0 && "border-t border-border")}
        >
          <ConnectionEnvironmentRow
            environment={environment}
            expanded={false}
            opensDetails
            onToggle={() => openEnvironment(environment.environmentId)}
            onReconnect={onReconnectEnvironment}
            onRemove={onRemoveEnvironmentPress}
            onSetEnabled={onSetEnvironmentEnabled}
            onSetPinned={onSetEnvironmentPinned}
            onUpdate={handleUpdateEnvironment}
          />
        </View>
      ))}
    </View>
  );
  const headerIconColor = useUniwindTheme()["--color-icon"];

  const openEnvironment = (environmentId: EnvironmentId) => {
    navigation.navigate("SettingsEnvironmentDetail", { environmentId });
  };
  const handleUpdateEnvironment = (
    environmentId: EnvironmentId,
    updates: { readonly displayUrl: string },
  ) => {
    if (!SHOWCASE_ENABLED) return onUpdateEnvironment(environmentId, updates);
    const actualEnvironment = connectedEnvironments.find(
      (environment) => environment.environmentId === environmentId,
    );
    const presentedEnvironment = localEnvironments.find(
      (environment) => environment.environmentId === environmentId,
    );
    return onUpdateEnvironment(environmentId, {
      ...updates,
      displayUrl:
        actualEnvironment && presentedEnvironment
          ? resolveShowcaseEnvironmentUpdateDisplayUrl({
              actualDisplayUrl: actualEnvironment.displayUrl,
              presentedDisplayUrl: presentedEnvironment.displayUrl,
              submittedDisplayUrl: updates.displayUrl,
            })
          : updates.displayUrl,
    });
  };

  return (
    <SettingsScreen
      title={gt`Environments`}
      actions={[
        {
          accessibilityLabel: gt`Add environment`,
          icon: "plus",
          onPress: () => navigation.navigate("SettingsEnvironmentNew"),
        },
      ]}
    >
      {Platform.OS !== "android" ? (
        <NativeHeaderToolbar placement="right">
          <NativeHeaderToolbar.Button
            icon="plus"
            onPress={() => navigation.navigate("SettingsEnvironmentNew")}
            separateBackground
            tintColor={headerIconColor}
          />
        </NativeHeaderToolbar>
      ) : null}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        {hasLocalEnvironments ? (
          <>
            {pinnedEnvironments.length > 0 ? (
              <View collapsable={false} className="mb-5 gap-3">
                <View className="px-1">
                  <Text className="text-sm font-t3-bold text-foreground-muted">
                    {gt({
                      context: "section heading for pinned environments",
                    })`Pinned`.toUpperCase()}
                  </Text>
                </View>
                {renderEnvironmentRows(pinnedEnvironments)}
              </View>
            ) : null}
            {unpinnedEnvironments.length > 0 ? (
              <View
                collapsable={false}
                className={pinnedEnvironments.length > 0 ? "gap-3" : undefined}
              >
                {pinnedEnvironments.length > 0 ? (
                  <View className="px-1">
                    <Text className="text-sm font-t3-bold text-foreground-muted">
                      {gt({
                        context: "section heading for unpinned environments",
                      })`Other environments`.toUpperCase()}
                    </Text>
                  </View>
                ) : null}
                {renderEnvironmentRows(unpinnedEnvironments)}
              </View>
            ) : null}
          </>
        ) : (
          <View collapsable={false} className="items-center gap-3 rounded-[24px] bg-card px-6 py-8">
            <View className="h-12 w-12 items-center justify-center rounded-[16px] bg-subtle">
              <SymbolView
                name="point.3.connected.trianglepath.dotted"
                size={20}
                tintColorClassName={"accent-icon-muted"}
                type="monochrome"
              />
            </View>
            <Text className="text-center text-sm leading-normal text-foreground-muted">
              No environments connected yet.{"\n"}Tap{" "}
              <Text className="font-t3-bold text-foreground">+</Text> to add one.
            </Text>
          </View>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
