import * as Haptics from "expo-haptics";
import { cloneElement, isValidElement, type ReactElement } from "react";
import type { PressableProps } from "react-native";

import { isHeldPress } from "../../lib/heldPress";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import type { MenuProps } from "./Menu.types";

/** Uses the same actions as iOS menus, with Android appearance and editor anchoring. */
export function Menu(props: MenuProps) {
  // Long-press menus keep their child interactive: the child element gets
  // an injected onLongPress (mirroring the iOS context-menu interaction)
  // so its own tap handling still works.
  if (props.shouldOpenOnLongPress && isValidElement(props.children)) {
    const child = props.children as ReactElement<
      Pick<PressableProps, "android_disableSound" | "onLongPress" | "onPress">
    >;
    return (
      <AndroidAnchoredMenu
        actions={props.actions}
        className={props.className}
        title={props.title}
        style={props.style}
        onPressAction={props.onPressAction}
      >
        {(open) => {
          const { onPress } = child.props;
          const openFromHold = () => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            open();
          };
          return cloneElement(child, {
            // A child without a press of its own stays silent when tapped.
            android_disableSound: onPress ? child.props.android_disableSound : true,
            onLongPress: openFromHold,
            onPress: (event) => {
              if (isHeldPress(event)) openFromHold();
              else onPress?.(event);
            },
          });
        }}
      </AndroidAnchoredMenu>
    );
  }
  return (
    <AndroidAnchoredMenu
      actions={props.actions}
      accessibilityLabel={props.accessibilityLabel}
      className={props.className}
      title={props.title}
      style={props.style}
      onPressAction={props.onPressAction}
    >
      {props.children}
    </AndroidAnchoredMenu>
  );
}
