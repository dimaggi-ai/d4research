import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import { createPairingUrl, openProject } from "./harness.mjs";

export async function reconnectBanner({ page, context, app, screenshotDir }) {
  await context.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    window.__reconnectTestSockets = [];
    window.WebSocket = class extends NativeWebSocket {
      constructor(...args) {
        super(...args);
        window.__reconnectTestSockets.push(this);
      }
    };
  });
  await page.goto(createPairingUrl(app, "reconnect-banner"), {
    waitUntil: "domcontentloaded",
  });
  await openProject(page, app.baseDir);
  const banner = page.getByText(/ is (?:reconnecting|offline)$/);
  const retry = page.getByRole("button", { name: /^(?:Retry now|Reconnect)$/ });
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const expand = page.getByRole("button", { name: "Expand composer", exact: true });
      if (await expand.isVisible()) await expand.click();
      await page.locator('[data-chat-composer-form="true"]').waitFor({ state: "visible" });
      await context.setOffline(true);
      await page.evaluate(() => {
        for (const socket of window.__reconnectTestSockets) socket.close();
      });
      await retry.first().waitFor({ state: "visible" });
      NodeAssert.equal(await banner.count(), 1, "Only one reconnect banner is rendered");
      NodeAssert.equal(await retry.count(), 1, "Only one reconnect action is rendered");
      await page.screenshot({ path: NodePath.join(screenshotDir, `reconnect-${width}.png`) });
      await context.setOffline(false);
      await retry.waitFor({ state: "hidden", timeout: 30000 });
    }
  } finally {
    await context.setOffline(false);
  }
}
