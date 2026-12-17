import { redirect, useLocation } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../test/render";
import { useCommitOnBlur } from "../hooks/useCommitOnBlur";
import { AppRouteModal } from "./AppRouteModal";

vi.mock("./chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

function CommitOnBlurField({ onCommit }: { onCommit: (next: string) => void }) {
  return <input aria-label="Instructions" {...useCommitOnBlur("", onCommit)} />;
}

describe("AppRouteModal", () => {
  it("keeps navigation outside the pane accessible without dismissing settings", async () => {
    const onNavigate = vi.fn();
    await using _screen = await render(
      <>
        <button onClick={onNavigate}>Open navigation</button>
        <AppRouteModal label="Settings">
          <input aria-label="Instructions" />
        </AppRouteModal>
      </>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep this draft");
    await page.getByRole("button", { name: "Open navigation" }).click();
    expect(onNavigate).toHaveBeenCalledOnce();
    await expect
      .element(page.getByRole("textbox", { name: "Instructions" }))
      .toHaveValue("Keep this draft");
  });

  it("keeps the settings pane inside the app content lane", async () => {
    await using screen = await render(
      <div style={{ display: "flex", width: 600, height: 400, marginTop: 80 }}>
        <nav aria-label="Main navigation" style={{ width: 200, flexShrink: 0 }}>
          Navigation
        </nav>
        <AppRouteModal label="Settings">
          <input aria-label="Instructions" />
        </AppRouteModal>
      </div>,
      { router: "/settings/general" },
    );

    await expect.element(page.getByRole("textbox", { name: "Instructions" })).toBeVisible();
    const navigation = screen.container.querySelector("nav")!.getBoundingClientRect();
    const pane = page.getByRole("dialog", { name: "Settings" }).element().getBoundingClientRect();
    expect(pane.left).toBeGreaterThanOrEqual(navigation.right);
    expect(pane.top).toBeGreaterThanOrEqual(navigation.top);
    expect(pane.width).toBeLessThanOrEqual(400);
  });

  it("commits a focused field when Esc closes it", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    await userEvent.keyboard("{Escape}");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  // regression: #42075. Navigation: Back (mod+[) leaves the Settings route without closing the dialog.
  it("commits a focused field when the route goes back", async () => {
    const onCommit = vi.fn();
    function SettingsRoute() {
      const pathname = useLocation({ select: (location) => location.pathname });
      return pathname.startsWith("/settings") ? (
        <AppRouteModal label="Settings">
          <CommitOnBlurField onCommit={onCommit} />
        </AppRouteModal>
      ) : null;
    }
    await using screen = await render(<SettingsRoute />, { router: "/" });
    // The app redirects /settings, and the router skips onBeforeNavigate after a redirect.
    screen.router!.routeTree.update({
      beforeLoad: ({ location }: { location: { pathname: string } }) => {
        if (location.pathname === "/settings") throw redirect({ to: "/settings/general" });
      },
    });
    await screen.router!.navigate({ to: "/settings" });

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    screen.router!.history.back();

    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });
});
