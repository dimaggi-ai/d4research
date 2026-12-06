import { MenuView } from "@react-native-menu/menu";
import {
  cloneElement,
  isValidElement,
  useMemo,
  useRef,
  type ComponentProps,
  type ReactElement,
} from "react";
import type { ColorValue, PressableProps } from "react-native";
import { withUniwind } from "uniwind";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import { withMenuActionIconColors } from "../../lib/menu-action-colors";
import { perfProbe } from "../../features/development/perf-probe-hooks";
import type { MenuProps } from "./Menu.types";

const ThemedMenuView = withUniwind(
  function NativeMenuView({
    iconColor,
    destructiveIconColor,
    ...props
  }: ComponentProps<typeof MenuView> & {
    readonly iconColor?: ColorValue;
    readonly destructiveIconColor?: ColorValue;
  }) {
    const actions = useMemo(
      () =>
        withMenuActionIconColors(props.actions, {
          icon: iconColor,
          destructiveIcon: destructiveIconColor,
        }),
      [props.actions, iconColor, destructiveIconColor],
    );
    return <MenuView {...props} actions={actions} />;
  },
  {
    iconColor: { fromClassName: "iconColorClassName", styleProperty: "accentColor" },
    destructiveIconColor: {
      fromClassName: "destructiveIconColorClassName",
      styleProperty: "accentColor",
    },
  },
);

function LongPressMenuTrigger(props: {
  readonly child: ReactElement<Pick<PressableProps, "onTouchStart" | "onPress">>;
  readonly onTouchStart: NonNullable<PressableProps["onTouchStart"]>;
  readonly onPress: NonNullable<PressableProps["onPress"]>;
}) {
  return cloneElement(props.child, { onTouchStart: props.onTouchStart, onPress: props.onPress });
}

export function Menu(props: MenuProps) {
  const { themeAppearance } = useAppearancePreferences();
  const isDarkMode = themeAppearance === "dark";
  const menuPress = useRef({ isPreparing: false, isOpen: false, suppressPress: false });
  const pendingPress = useRef<(() => void) | null>(null);

  const { className: _className, ...menuProps } = props;
  const originalChildren = props.children;
  let children = originalChildren;
  if (props.shouldOpenOnLongPress && isValidElement(originalChildren)) {
    const child = originalChildren as ReactElement<
      Pick<PressableProps, "onTouchStart" | "onPress">
    >;
    const handleTouchStart: NonNullable<PressableProps["onTouchStart"]> = (event) => {
      // Reset for a new touch, not onPressIn, which also fires when a
      // finger moves out of the row and back during the same gesture.
      menuPress.current.isPreparing = false;
      menuPress.current.suppressPress = menuPress.current.isOpen;
      pendingPress.current = null;
      child.props.onTouchStart?.(event);
    };
    const handlePress: NonNullable<PressableProps["onPress"]> = (event) => {
      // Accessibility clicks have no touch identifier and must not inherit
      // cancellation from a previous physical gesture.
      const isTouch = typeof event.nativeEvent.identifier === "number";
      if (isTouch ? menuPress.current.suppressPress : menuPress.current.isOpen) {
        return;
      }
      if (isTouch && menuPress.current.isPreparing) {
        // A release can arrive between native menu preparation and display.
        // Let UIKit's display/cancel callback decide this press's outcome.
        event.persist();
        pendingPress.current = () => child.props.onPress?.(event);
        return;
      }
      child.props.onPress?.(event);
    };
    children = (
      <LongPressMenuTrigger child={child} onTouchStart={handleTouchStart} onPress={handlePress} />
    );
    menuProps.onMenuInteractionStart = () => {
      menuPress.current.isPreparing = true;
      props.onMenuInteractionStart?.();
    };
    menuProps.onOpenMenu = () => {
      menuPress.current.isPreparing = false;
      menuPress.current.isOpen = true;
      menuPress.current.suppressPress = true;
      pendingPress.current = null;
      props.onOpenMenu?.();
    };
    menuProps.onCloseMenu = () => {
      menuPress.current.isPreparing = false;
      menuPress.current.isOpen = false;
      // Keep this gesture cancelled even if dismissal precedes finger-up.
      // A separate JS long-press timer would also swallow holds that never
      // open the native menu.
      const press = pendingPress.current;
      pendingPress.current = null;
      props.onCloseMenu?.();
      if (!menuPress.current.suppressPress) {
        press?.();
      }
    };
  }
  const { onPressAction } = props;
  const probe = perfProbe;
  if (probe && onPressAction)
    menuProps.onPressAction = (event) => {
      probe.menuAction();
      onPressAction(event);
    };
  return (
    <ThemedMenuView
      {...menuProps}
      iconColorClassName="accent-icon"
      destructiveIconColorClassName="accent-danger-foreground"
      themeVariant={isDarkMode ? "dark" : "light"}
    >
      {children}
    </ThemedMenuView>
  );
}
