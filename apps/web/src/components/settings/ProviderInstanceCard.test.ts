import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ServerProvider } from "@d4research/contracts/server";
import { createElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { renderToStaticMarkup } from "../../../test/renderToStaticMarkup";
import { ProviderDetailsButton, ProviderInstanceCard } from "./ProviderInstanceCard";

describe("ProviderDetailsButton", () => {
  it.each([
    { isExpanded: false, next: true, label: "Show Codex details" },
    { isExpanded: true, next: false, label: "Hide Codex details" },
  ])("toggles provider details from $isExpanded", ({ isExpanded, next, label }) => {
    const onExpandedChange = vi.fn();
    const button = ProviderDetailsButton({
      instanceId: "codex" as never,
      displayName: "Codex",
      isExpanded,
      onExpandedChange,
    });

    expect(button.props["aria-expanded"]).toBe(isExpanded);
    expect(button.props["aria-label"]).toBe(label);
    expect(button.props.type).toBe("button");
    button.props.onClick();
    expect(onExpandedChange).toHaveBeenCalledWith(next);
  });
});

describe("ProviderInstanceCard status", () => {
  it("shows a redacted provider email in the editor header status line", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const driver = ProviderDriverKind.make("codex");
    const liveProvider: ServerProvider = {
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "developer@example.com" },
      checkedAt: "2026-08-27T12:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };

    const markup = renderToStaticMarkup(
      createElement(ProviderInstanceCard, {
        instanceId,
        instance: { driver },
        driverOption: undefined,
        liveProvider,
        mode: "editor",
        onUpdate: async () => true,
        hiddenModels: [],
        favoriteModels: [],
        modelOrder: [],
        onHiddenModelsChange: () => undefined,
        onFavoriteModelsChange: () => undefined,
        onToggleFavorite: () => undefined,
        onModelOrderChange: () => undefined,
      }),
    );

    expect(markup).toContain("Authenticated as");
    expect(markup).toContain('aria-label="Toggle account email visibility"');
    expect(markup).toContain("blur-xs");
    expect(markup).not.toContain("developer@example.com");
  });
  it("surfaces a failed probe message in both the list row and the editor", () => {
    const instanceId = ProviderInstanceId.make("codex_work");
    const driver = ProviderDriverKind.make("codex");
    const message =
      "Codex app-server provider probe failed: Cannot create Codex shadow home entry 'auth.json' because '/home/me/.codex-t3/work/auth.json' already exists and is not a symlink.";
    const liveProvider: ServerProvider = {
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      checkedAt: "2026-08-28T12:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      message,
    };
    const props = {
      instanceId,
      instance: { driver },
      driverOption: undefined,
      liveProvider,
      onUpdate: async () => true,
      hiddenModels: [],
      favoriteModels: [],
      modelOrder: [],
      onHiddenModelsChange: () => undefined,
      onFavoriteModelsChange: () => undefined,
      onToggleFavorite: () => undefined,
      onModelOrderChange: () => undefined,
    } as const;

    for (const mode of ["list", "editor"] as const) {
      const markup = renderToStaticMarkup(createElement(ProviderInstanceCard, { ...props, mode }));
      expect(markup).toContain("Unavailable");
      expect(markup).toContain("is not a symlink");
    }
  });
});
