import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export async function onboardingBranding({ page, webUrl, screenshotDir }) {
  await page.goto(`${webUrl}/welcome`, { waitUntil: "domcontentloaded" });
  // First run is one Welcome page; the logo lives in the boot shell, which `branding` covers.
  await page
    .getByRole("heading", { level: 1, name: /^(You're set\.|Set up your agents)/ })
    .waitFor();
  NodeAssert.equal(await page.getByText(/T3 Code/).count(), 0);
  await page.screenshot({ path: NodePath.join(screenshotDir, "onboarding-d4-branding.png") });
}

export async function branding({ page, webUrl, screenshotDir }) {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  // Let the document entry finish so fonts.ready can resolve for screenshots.
  // The dynamic app chunk stays pending, keeping the real boot shell mounted.
  await page.route("**/assets/main-*.js", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  try {
    await page.goto(webUrl, { waitUntil: "commit" });
    await page.locator("#boot-shell-logo").waitFor();
    await page.waitForFunction(() => document.querySelector("#boot-shell-logo")?.naturalWidth > 0);
    NodeAssert.equal(await page.title(), "d4[Research]");
    await page.locator("#boot-shell-card").getByText("[Research]", { exact: true }).waitFor();
    NodeAssert.equal(await page.locator("#boot-shell-logo").getAttribute("src"), "/d4-mark.svg");
    await page.screenshot({
      path: NodePath.join(screenshotDir, "branding-loading.png"),
      timeout: 10000,
    });
    for (const name of ["d4-mark.svg", "favicon.ico", "apple-touch-icon.png"]) {
      const response = await page.request.get(`${webUrl}/${name}`);
      NodeAssert.equal(response.status(), 200);
      NodeAssert.deepEqual(
        await response.body(),
        await NodeFSP.readFile(new URL(`../public/${name}`, import.meta.url)),
      );
    }
    const manifest = await (await page.request.get(`${webUrl}/manifest.webmanifest`)).json();
    NodeAssert.equal(manifest.name, "d4[Research]");
    NodeAssert.equal(manifest.short_name, "d4[Research]");
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
}
