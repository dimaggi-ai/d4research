import "../../index.css";

import { ProviderDriverKind } from "@d4research/contracts";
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

it("labels a skill row with its source once", async () => {
  await using screen = await render(
    <ComposerCommandMenu
      listId="composer-suggestions"
      items={[
        {
          id: "skill:codex:demo",
          type: "skill",
          provider: ProviderDriverKind.make("codex"),
          skill: { name: "demo", path: "/skills/demo/SKILL.md", scope: "user", enabled: true },
          label: "demo",
          description: "A demo skill",
        },
      ]}
      resolvedTheme="light"
      isLoading={false}
      triggerKind="skill"
      activeItemId={null}
      onHighlightedItemChange={() => {}}
      onSelect={() => {}}
    />,
  );

  const badges = [...screen.container.querySelectorAll("[data-slot='badge']")];
  expect(badges.map((badge) => badge.textContent)).toEqual(["Personal Skill"]);
});
