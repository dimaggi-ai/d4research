import { useEffect, useLayoutEffect, useRef } from "react";
import * as Notifications from "expo-notifications";
import { useLinkTo } from "@react-navigation/native";

import { whenRootNavigationReady } from "../../lib/rootNavigation";
import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import { setAndroidThreadOnScreen } from "./androidNotifications";
import { foregroundNotificationBehavior } from "./foregroundNotificationBehavior";
import { routeAgentNotificationResponseOnce, threadDeepLinkOnScreen } from "./notificationPayload";
import { consumeLastAgentNotificationResponse } from "./notificationResponseConsumer";

export function useAgentNotificationNavigation(pathname: string): void {
  const linkTo = useLinkTo();
  const handledResponseIds = useRef(new Set<string>());
  const deepLinkOnScreen = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep Android notification suppression aligned with the thread currently shown by navigation.
  useLayoutEffect(() => {
    const thread = threadDeepLinkOnScreen(pathname);
    deepLinkOnScreen.current = thread;
    setAndroidThreadOnScreen(thread);
  }, [pathname]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Install the native foreground-notification handler for this mounted navigator.
  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: (notification) =>
        Promise.resolve(foregroundNotificationBehavior(notification, deepLinkOnScreen.current)),
    });
    return () => {
      Notifications.setNotificationHandler(null);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Route native notification responses and remove the listener when the navigator unmounts.
  useEffect(
    () => installAgentNotificationResponseRouting(linkTo, handledResponseIds.current),
    [linkTo],
  );
}

/**
 * Routes notification taps, including the cold-start tap, through `navigate`
 * and then consumes the Android launch intent once root navigation is ready.
 */
export function installAgentNotificationResponseRouting(
  navigate: (href: string) => void,
  handledResponseIds: Set<string> = new Set(),
): () => void {
  let disposed = false;
  const handleResponse = (response: Notifications.NotificationResponse): void => {
    routeAgentNotificationResponseOnce({ handledResponseIds, response, navigate });
  };

  const subscription = Notifications.addNotificationResponseReceivedListener(handleResponse);
  void consumeLastAgentNotificationResponse({
    getLastResponse: () => Notifications.getLastNotificationResponseAsync(),
    clearLastResponse: async () => {
      await Notifications.clearLastNotificationResponseAsync();
      if (disposed) return;
      // Wait for root navigation readiness so Android's ReactContext has an attached currentActivity.
      whenRootNavigationReady(() => {
        if (disposed) return;
        void consumeAndroidLaunchIntent("notification").catch((error: unknown) => {
          console.warn("[notifications] failed to consume launch notification intent", error);
        });
      });
    },
    handleResponse,
  });

  return () => {
    disposed = true;
    subscription.remove();
  };
}
