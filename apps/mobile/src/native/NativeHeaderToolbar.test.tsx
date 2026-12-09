import type { NativeStackHeaderItem } from "@react-navigation/native-stack";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

type HeaderOptions = {
  unstable_headerLeftItems?: () => NativeStackHeaderItem[];
  unstable_headerRightItems?: () => NativeStackHeaderItem[];
  unstable_headerToolbarItems?: () => NativeStackHeaderItem[];
};

const harness = vi.hoisted(() => ({
  params: { path: ["first", "guide.pdf"] },
  appliedOptions: {} as HeaderOptions,
  renderedItems: [] as NativeStackHeaderItem[],
  setOptionsCalls: 0,
}));

// Native headers retain the actions materialized when navigation applies options. Like React
// Navigation, the header renders again only when the options are no longer shallowly equal.
vi.mock("@react-navigation/native", async () => {
  // vi.mock factories run before the file's imports.
  const { createContext, use } = await vi.importActual<typeof import("react")>("react");
  const navigation = {
    setOptions(options: HeaderOptions) {
      harness.setOptionsCalls += 1;
      const previous: Record<string, unknown> = harness.appliedOptions;
      const next: Record<string, unknown> = { ...previous, ...options };
      harness.appliedOptions = next;
      if (
        Object.keys(next).length === Object.keys(previous).length &&
        Object.keys(next).every((key) => next[key] === previous[key])
      )
        return;
      harness.renderedItems =
        options.unstable_headerLeftItems?.() ??
        options.unstable_headerRightItems?.() ??
        options.unstable_headerToolbarItems?.() ??
        [];
    },
  };
  const navigationContext = createContext<typeof navigation | undefined>(navigation);
  return {
    // Outside a workspace tab slot the header writes to the route's navigation.
    NavigationRouteContext: createContext(undefined),
    NavigationContext: navigationContext,
    useNavigation: () =>
      use(navigationContext) ?? {
        setOptions() {
          throw new Error("Cannot call setOptions outside a screen");
        },
      },
    useRoute: () => ({ key: "file", name: "ThreadFile", params: harness.params }),
  };
});

import { NavigationRouteContext } from "@react-navigation/native";

import { NativeHeaderToolbar } from "./NativeHeaderToolbar";
import {
  slotScreenOptions,
  WorkspaceSlotOptionsContext,
  type WorkspaceSlotOptions,
} from "./v5-workspace-context";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  harness.appliedOptions = {};
  harness.renderedItems = [];
  harness.setOptionsCalls = 0;
  vi.unstubAllGlobals();
});

it.each(["left"] as const)(
  "dispatches retained %s actions to the latest committed handlers without registering again",
  (placement) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    const onPress = vi.fn();
    const render = (path: string) =>
      act(() =>
        root!.render(
          <NativeHeaderToolbar placement={placement}>
            <NativeHeaderToolbar.Button label="Open" onPress={() => onPress("button", path)} />
            <NativeHeaderToolbar.Menu title="File">
              <NativeHeaderToolbar.MenuAction onPress={() => onPress("menu", path)}>
                Open
              </NativeHeaderToolbar.MenuAction>
              <NativeHeaderToolbar.Menu title="More">
                <NativeHeaderToolbar.MenuAction onPress={() => onPress("nested", path)}>
                  Open
                </NativeHeaderToolbar.MenuAction>
              </NativeHeaderToolbar.Menu>
            </NativeHeaderToolbar.Menu>
          </NativeHeaderToolbar>,
        ),
      );

    render("first/guide.pdf");
    const [button, menu] = harness.renderedItems;
    if (button?.type !== "button" || menu?.type !== "menu") {
      throw new Error("Expected the native button and menu");
    }
    const [action, submenu] = menu.menu.items;
    if (action?.type !== "action" || submenu?.type !== "submenu") {
      throw new Error("Expected the direct action and submenu");
    }
    const nested = submenu.items[0];
    if (nested?.type !== "action") throw new Error("Expected the nested action");
    const press = () => {
      button.onPress?.();
      action.onPress?.();
      nested.onPress?.();
    };
    press();
    expect(onPress.mock.calls).toEqual([
      ["button", "first/guide.pdf"],
      ["menu", "first/guide.pdf"],
      ["nested", "first/guide.pdf"],
    ]);
    onPress.mockClear();
    const registrations = harness.setOptionsCalls;
    expect(registrations).toBeGreaterThan(0);

    render("second/guide.pdf");

    expect(harness.setOptionsCalls).toBe(registrations);
    expect(harness.renderedItems).toEqual([button, menu]);
    press();
    expect(onPress.mock.calls).toEqual([
      ["button", "second/guide.pdf"],
      ["menu", "second/guide.pdf"],
      ["nested", "second/guide.pdf"],
    ]);
  },
);

it("isolates toolbar handlers and ignores retained actions after their toolbar unmounts", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  const onPress = vi.fn();
  const toolbar = (id: string, value: string) => (
    <NativeHeaderToolbar key={id}>
      <NativeHeaderToolbar.Button label={id} onPress={() => onPress(id, value)} />
    </NativeHeaderToolbar>
  );
  act(() => root!.render([toolbar("first", "initial")]));
  const first = harness.renderedItems[0];
  if (first?.type !== "button") throw new Error("Expected the first native button");
  act(() => root!.render([toolbar("first", "initial"), toolbar("second", "initial")]));
  const second = harness.renderedItems[0];
  if (second?.type !== "button") throw new Error("Expected the second native button");

  act(() => root!.render([toolbar("first", "updated"), toolbar("second", "updated")]));
  first.onPress?.();
  second.onPress?.();
  expect(onPress.mock.calls).toEqual([
    ["first", "updated"],
    ["second", "updated"],
  ]);

  onPress.mockClear();
  act(() => root!.render([toolbar("second", "remaining")]));
  first.onPress?.();
  second.onPress?.();
  expect(onPress.mock.calls).toEqual([["second", "remaining"]]);

  onPress.mockClear();
  act(() => root!.render(null));
  second.onPress?.();
  expect(onPress).not.toHaveBeenCalled();
});

it("shows a toolbar mounted in a workspace slot after an earlier one for the same route unmounted", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  const byRoute = new Map<string, object>();
  const slot: WorkspaceSlotOptions = {
    byRoute,
    set: (routeKey, options) => byRoute.set(routeKey, { ...byRoute.get(routeKey), ...options }),
  };
  // The iPad detail column keeps one route key while its screens swap.
  const screen = (label: string | null) => (
    <WorkspaceSlotOptionsContext value={slot}>
      <NavigationRouteContext value={{ key: "detail", name: "Thread" }}>
        {label === null ? null : (
          <NativeHeaderToolbar key={label} placement="left">
            <NativeHeaderToolbar.Button label={label} onPress={() => undefined} />
          </NativeHeaderToolbar>
        )}
      </NavigationRouteContext>
    </WorkspaceSlotOptionsContext>
  );
  const shownLabels = () =>
    slotScreenOptions<HeaderOptions>(slot, "detail", harness.appliedOptions)
      .unstable_headerLeftItems?.()
      .map((item) => (item.type === "button" ? item.label : item.type));

  act(() => root!.render(screen("Opening thread")));
  expect(shownLabels()).toEqual(["Opening thread"]);
  act(() => root!.render(screen(null)));
  act(() => root!.render(screen("New thread")));

  expect(shownLabels()).toEqual(["New thread"]);
});
