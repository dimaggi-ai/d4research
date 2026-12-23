import "../../index.css";
import { ProviderDriverKind } from "@d4research/contracts/providerInstance";
import { useRef, useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ComposerCommandMenu } from "./ComposerCommandMenu";

it("draws the suggestion menu on a filled surface, so its rows stay readable over the timeline", async () => {
  await using screen = await render(
    <ComposerCommandMenu
      listId="composer-suggestions"
      composerFormRef={{ current: null }}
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
      onDismiss={() => {}}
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
      composerFormRef={{ current: null }}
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
      onDismiss={() => {}}
    />,
  );

  const badges = [...screen.container.querySelectorAll("[data-slot='badge']")];
  expect(badges.map((badge) => badge.textContent)).toEqual(["Personal Skill"]);
});

const UNAVAILABLE = "Pull requests are not available for this project.";

function Composer() {
  const composerFormRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button type="button">Conversation</button>
      <form ref={composerFormRef}>
        <textarea aria-label="Message" defaultValue="#" />
      </form>
      {open && (
        <ComposerCommandMenu
          listId="composer-suggestions"
          composerFormRef={composerFormRef}
          items={[]}
          resolvedTheme="light"
          isLoading={false}
          triggerKind="pull-request"
          emptyStateText={UNAVAILABLE}
          activeItemId={null}
          onHighlightedItemChange={() => {}}
          onSelect={() => {}}
          onDismiss={() => setOpen(false)}
        />
      )}
    </div>
  );
}

it("closes on a click outside the drawer and the composer, and stays open on clicks inside them", async () => {
  await using _ = await render(<Composer />);
  const notice = page.getByText(UNAVAILABLE);

  await notice.click();
  await page.getByRole("textbox", { name: "Message" }).click();
  await expect.element(notice).toBeVisible();

  await page.getByRole("button", { name: "Conversation" }).click();
  await expect.element(notice).not.toBeInTheDocument();
});
