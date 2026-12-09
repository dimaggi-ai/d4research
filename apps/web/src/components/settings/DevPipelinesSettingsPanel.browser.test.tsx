import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const settings = { dev: { scenarios: [], activeScenario: "" } };
const renders = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: () => {
    renders.count += 1;
    // The real hook merges server and client settings into a new object on every render.
    return { ...settings };
  },
  useUpdatePrimarySettings: () => () => Promise.resolve(),
}));
vi.mock("../../providerInstances", () => ({ providerInstanceEntriesFor: () => [] }));
vi.mock("../../state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original<typeof import("../../state/server")>()),
    primaryServerProvidersAtom: Atom.make([]),
  };
});

import { DevPipelinesSettingsPanel } from "./DevPipelinesSettingsPanel";

it("settles when no pipeline has been saved", async () => {
  await using screen = await render(<DevPipelinesSettingsPanel />);
  await expect.element(screen.getByRole("textbox").first()).toBeVisible();

  // Before the fix this rerender never returned: each render set a new default array.
  await screen.rerender(<DevPipelinesSettingsPanel />);

  expect(renders.count).toBeLessThan(10);
});
