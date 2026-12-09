import "../../index.css";

import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ComposerCommandMenu } from "./ComposerCommandMenu";

it("draws the suggestion menu on a filled surface, so its rows stay readable over the timeline", async () => {
  await using screen = await render(
    <ComposerCommandMenu
      listId="composer-suggestions"
      items={[
        {
          id: "directive:codex",
          type: "directive",
          label: "codex",
          description: "Delegate to Codex",
          insert: "!codex:",
          complete: false,
        },
      ]}
      resolvedTheme="light"
      isLoading={false}
      triggerKind="directive"
      activeItemId={null}
      onHighlightedItemChange={() => {}}
      onSelect={() => {}}
    />,
  );

  const drawer = screen.container.querySelector<HTMLElement>("[data-composer-command-drawer]");
  expect(drawer).not.toBeNull();
  const fill = getComputedStyle(drawer!, "::before").backgroundColor;
  expect(fill).not.toBe("rgba(0, 0, 0, 0)");
  expect(fill).not.toBe("transparent");
});
