import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  installed: false,
  published: [] as unknown[],
  presenceListeners: new Set<() => void>(),
  setInstalled(next: boolean) {
    if (next === this.installed) return;
    this.installed = next;
    for (const listener of this.presenceListeners) listener();
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("expo-linking", () => ({
  createURL: (path: string) => `t3://${path}`,
}));

vi.mock("../connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make({ isReady: true }),
    },
  };
});

vi.mock("../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentPresentations: {
      presentationsWithProvidersAtom: Atom.make(new Map()),
    },
  };
});

// The fork's quota polling reaches the live server runtime; this test covers widget presence only.
vi.mock("./useSubscriptionUsage", () => ({ useSubscriptionUsage: () => {} }));

vi.mock("./publishSubscriptionUsage", () => ({
  publishSubscriptionUsage: async (snapshot: unknown) => {
    harness.published.push(snapshot);
  },
}));

vi.mock("./subscriptionUsageWidgetPresence", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSubscriptionUsageWidgetInstalled: () =>
      useSyncExternalStore(
        (listener) => {
          harness.presenceListeners.add(listener);
          return () => harness.presenceListeners.delete(listener);
        },
        () => harness.installed,
      ),
  };
});

import { SubscriptionUsageCoordinator } from "./SubscriptionUsageCoordinator";

describe("SubscriptionUsageCoordinator", () => {
  it("skips publishing while no widget is installed and publishes immediately when presence transitions false -> true", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    harness.installed = false;
    harness.published = [];

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<SubscriptionUsageCoordinator />);
      });
      await Promise.resolve();
      expect(harness.published).toEqual([]);

      // Newly adding the widget mounts the publisher and immediately publishes a snapshot.
      await act(async () => {
        harness.setInstalled(true);
      });
      await Promise.resolve();
      expect(harness.published).toHaveLength(1);

      // Removing and re-adding the widget publishes immediately again on false -> true.
      await act(async () => {
        harness.setInstalled(false);
      });
      await Promise.resolve();
      expect(harness.published).toHaveLength(1);

      await act(async () => {
        harness.setInstalled(true);
      });
      await Promise.resolve();
      expect(harness.published).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
