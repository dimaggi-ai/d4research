import { D4AgentSettings } from "@d4research/contracts";
import * as Schema from "effect/Schema";
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { openProject } from "./harness.mjs";
import { DEFAULT_D4_AGENT_SETTINGS } from "@d4research/contracts";

async function savedChange(
  app,
  label,
  change,
  matches,
  section = "agentMonitor",
  decode = (value) => value,
) {
  const directory = NodePath.join(app.baseDir, "userdata");
  let watcher;
  let timer;
  let lastValue = null;
  const saved = new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const settings = JSON.parse(
          await NodeFSP.readFile(NodePath.join(directory, "settings.json"), "utf8"),
        );
        lastValue = decode(
          section === "d4Agent"
            ? { ...DEFAULT_D4_AGENT_SETTINGS, ...settings[section] }
            : (settings[section] ?? {}),
        );
        if (matches(lastValue)) resolve(lastValue);
      } catch {}
    };
    watcher = NodeFS.watch(directory, () => {
      void check();
    });
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- The filesystem watcher resolves on persistence; this timeout only rejects a stalled external browser/server check.
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `${label}: ${section} was not saved within 10s; persisted ${JSON.stringify(lastValue)}`,
          ),
        ),
      10_000,
    );
    void check();
  });
  try {
    const [, settings] = await Promise.all([change(), saved]);
    return settings;
  } finally {
    clearTimeout(timer);
    watcher.close();
  }
}

const chooseEnvironment = (page) =>
  page
    .getByText("Choose one environment to configure Nia.", { exact: true })
    .locator("..")
    .getByRole("button")
    .click();

export async function agentMonitorSettings({ page, app, screenshotDir }) {
  await page.goto(`${app.webUrl}/settings/general`, { waitUntil: "domcontentloaded" });
  await chooseEnvironment(page);
  const setup = page.locator('summary[aria-label="Threads and system Setup"]');
  await setup.waitFor();
  NodeAssert.equal(await setup.evaluate((element) => element.parentElement.open), false);
  await setup.click();
  NodeAssert.equal(await page.getByLabel("Session idle timeout", { exact: true }).count(), 0);
  NodeAssert.equal(
    await page.getByLabel("Session size budget percent", { exact: true }).count(),
    0,
  );
  const enabled = page.getByRole("switch", { name: "Monitor threads", exact: true });
  await enabled.waitFor();
  NodeAssert.equal(await enabled.getAttribute("aria-checked"), "false");
  await savedChange(
    app,
    "enable monitor",
    () => enabled.click(),
    (value) => value.enabled === true,
  );
  console.log("PASS monitor enable and persistence");
  await page.getByText("No threads need attention.", { exact: true }).waitFor();
  const picker = page.getByRole("button", { name: "Nia model", exact: true });
  await picker.click();
  const selected = await savedChange(
    app,
    "select agent model",
    () =>
      page
        .locator("[data-model-picker-content]")
        .getByRole("option")
        .and(page.locator(':not([aria-disabled="true"])'))
        .first()
        .click(),
    // Saved values merge over the defaults, so a string alone would match before the save lands.
    (value) =>
      typeof value.modelSelection?.model === "string" &&
      value.modelSelection.model !== DEFAULT_D4_AGENT_SETTINGS.modelSelection?.model,
    "d4Agent",
  );
  NodeAssert.ok(selected.modelSelection.instanceId);
  console.log("PASS Nia model persistence");
  const agentEnabled = page.getByRole("switch", { name: "Enable Nia", exact: true });
  await savedChange(
    app,
    "enable agent chat",
    () => agentEnabled.click(),
    (value) => value.enabled === true,
    "d4Agent",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  // The project filter renders only when a project exists.
  const workspace = NodePath.join(app.baseDir, "agent-monitor-workspace");
  await NodeFSP.mkdir(workspace, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspace, "README.md"), "# fixture\n");
  await page.goto(app.webUrl, { waitUntil: "domcontentloaded" });
  await openProject(page, workspace, { create: true });
  await page.goto(app.webUrl, { waitUntil: "domcontentloaded" });
  const sidebar = page.locator('[data-slot="sidebar-inner"]');
  const agent = sidebar.getByRole("button", { name: "Nia", exact: true });
  await agent.waitFor();
  const search = sidebar.getByRole("combobox", { name: "Search threads", exact: true });
  await search.waitFor();
  NodeAssert.ok(
    await agent.evaluate(
      (entry, searchElement) =>
        Boolean(entry.compareDocumentPosition(searchElement) & Node.DOCUMENT_POSITION_FOLLOWING),
      await search.elementHandle(),
    ),
  );
  await agent.click();
  const chat = page.getByRole("region", { name: "Nia chat", exact: true });
  await chat.waitFor();
  NodeAssert.equal(await agent.getAttribute("aria-current"), "page");
  NodeAssert.equal(await agent.getAttribute("data-active"), "true");
  // The real agent-owned project has the same title as its dedicated entry. Count the entry itself:
  // once Nia has a thread, its row repeats the title as text, which is not a duplicate entry.
  NodeAssert.equal(await agent.count(), 1);
  // The accessible name gains ": <project>" while a project filter is active.
  await sidebar.getByRole("combobox", { name: /^Filter threads by project/ }).click();
  const projectSearch = page.getByRole("combobox", { name: "Search projects", exact: true });
  await projectSearch.waitFor();
  await projectSearch.fill("agent-monitor-workspace");
  await page.getByRole("option", { name: /agent-monitor-workspace/ }).waitFor();
  await projectSearch.fill("Nia");
  await page.getByText("No matching projects.", { exact: true }).waitFor();
  NodeAssert.equal(await page.getByRole("option", { name: "Nia", exact: true }).count(), 0);
  await projectSearch.press("Escape");
  for (const name of ["Initialize Git", "Add project script", "Open in Files"])
    NodeAssert.equal(await chat.getByRole("button", { name, exact: true }).count(), 0);
  for (const name of ["Nia model", "Attach files", "Start voice conversation", "Submit message"])
    await chat.getByRole("button", { name, exact: true }).waitFor();
  const composerPicker = chat.getByRole("button", { name: "Nia model", exact: true });
  const attach = chat.getByRole("button", { name: "Attach files", exact: true });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), attach.click()]);
  NodeAssert.ok(chooser.isMultiple());
  await chooser.setFiles([]);
  const previousModelLabel = await composerPicker.innerText();
  await composerPicker.click();
  await savedChange(
    app,
    "select model in Nia composer",
    () =>
      page
        .locator("[data-model-picker-content]")
        .getByRole("option")
        .and(page.locator(':not([aria-disabled="true"]):not([aria-expanded])'))
        .nth(1)
        .click(),
    (value) =>
      typeof value.modelSelection?.model === "string" &&
      (value.modelSelection.model !== selected.modelSelection.model ||
        value.modelSelection.instanceId !== selected.modelSelection.instanceId),
    "d4Agent",
    // The writer omits a model equal to its default; verify the persisted value as the server reads it.
    Schema.decodeUnknownSync(D4AgentSettings),
  );
  await page.waitForFunction((previous) => {
    const picker = document.querySelector(
      'section[aria-label="Nia chat"] button[aria-label="Nia model"]',
    );
    return picker instanceof HTMLButtonElement && !picker.disabled && picker.innerText !== previous;
  }, previousModelLabel);
  await page.locator("[data-model-picker-content]").waitFor({ state: "hidden" });
  const composerModelLabel = await composerPicker.innerText();
  for (const width of [1440, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await chat.getByRole("textbox", { name: "Message Nia", exact: true }).waitFor();
    const taskPicker = chat.getByRole("button", { name: "Nia task model", exact: true });
    const taskPickerBounds = await taskPicker.boundingBox();
    NodeAssert.ok(
      taskPickerBounds &&
        taskPickerBounds.x >= 0 &&
        taskPickerBounds.x + taskPickerBounds.width <= width,
    );
    NodeAssert.ok(taskPickerBounds.width >= 128);
    // Measure all three buttons in the same layout while the footer moves after rotation.
    const [task, ...controls] = await chat.evaluate((root) =>
      ["Nia task model", "Nia model", "Attach files"].map((name) => {
        const rect = root.querySelector(`button[aria-label="${name}"]`).getBoundingClientRect();
        return { x: rect.x, width: rect.width, center: rect.y + rect.height / 2 };
      }),
    );
    for (const bounds of controls) {
      NodeAssert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
      NodeAssert.ok(
        Math.abs(bounds.center - task.center) <= 1,
        `Nia toolbar controls must share a center line at ${width}px`,
      );
    }
    NodeAssert.ok((await taskPicker.innerText()).trim().length > 0);
    if (width === 390) {
      // A task model is always selected: there is no empty "Choose task model" state.
      NodeAssert.notEqual((await taskPicker.innerText()).trim(), "Choose task model");
      NodeAssert.equal(await chat.getByRole("button", { name: "No task model" }).count(), 0);
      await page.screenshot({
        path: NodePath.join(screenshotDir, "nia-composer-390-default-task.png"),
      });
    }
    await taskPicker.click();
    await page.locator("[data-model-picker-content]").waitFor();
    if (width === 390) {
      // The task picker opens on the app default instance, which has no models where its CLI is
      // missing (CI). The stubbed Claude instance is the fixture's ready provider.
      await page
        .locator("[data-model-picker-content]")
        .getByRole("button", { name: "Claude", exact: true })
        .click();
      await page
        .locator("[data-model-picker-content]")
        .getByRole("option")
        .and(page.locator(':not([aria-disabled="true"]):not([aria-expanded])'))
        .first()
        .click();
      NodeAssert.notEqual((await taskPicker.innerText()).trim(), "Choose task model");
      NodeAssert.ok((await taskPicker.innerText()).trim().length > 0);
    } else {
      await page.keyboard.press("Escape");
    }
    await page.locator("[data-model-picker-content]").waitFor({ state: "hidden" });
    const attachBounds = await chat
      .getByRole("button", { name: "Attach files", exact: true })
      .boundingBox();
    NodeAssert.ok(
      attachBounds && attachBounds.x >= 0 && attachBounds.x + attachBounds.width <= width,
    );
    await page.screenshot({ path: NodePath.join(screenshotDir, `nia-composer-${width}.png`) });
    NodeAssert.equal(await chat.getByRole("button", { name: "Scheduled tasks" }).count(), 0);
    await chat
      .locator("[data-chat-header]")
      .getByRole("button", { name: "More", exact: true })
      .click();
    const scheduledTasks = page.getByRole("menuitem", { name: "Scheduled tasks", exact: true });
    await scheduledTasks.waitFor();
    await page.screenshot({ path: NodePath.join(screenshotDir, `nia-menu-${width}.png`) });
    if (width === 1440) {
      const terminal = page.getByRole("menuitem", { name: "Terminal", exact: true });
      await terminal.click();
      const drawer = chat.locator("[data-thread-terminal-drawer]");
      await drawer.waitFor();
      // Terminal setup can move focus and dismiss a freshly reopened menu.
      await drawer.getByRole("textbox", { name: "Terminal input", exact: true }).waitFor();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Terminal input",
      );
      await terminal.waitFor({ state: "detached" });
      await chat.getByRole("button", { name: "More", exact: true }).click();
      await terminal.click();
      await drawer.waitFor({ state: "hidden" });
      await terminal.waitFor({ state: "detached" });
      await chat.getByRole("button", { name: "More", exact: true }).click();
      await scheduledTasks.focus();
      await page.keyboard.press("Enter");
    } else {
      await scheduledTasks.click();
    }
    const dialog = page.getByRole("dialog").filter({ hasText: "Scheduled tasks" });
    await dialog.getByRole("button", { name: "New task", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "More");
    NodeAssert.equal(await page.getByRole("button", { name: "Open routines" }).count(), 0);
    const tasks = page.getByRole("button", { name: "Open Tasks", exact: true });
    await tasks.click();
    const brief = page.locator("#nia-routine-brief");
    await brief.waitFor();
    await brief.click({ trial: true });
    // The input can accept clicks while the Tasks drawer is still sliding into view.
    await page.waitForFunction((width) => {
      const bounds = document.querySelector("#nia-routine-brief")?.getBoundingClientRect();
      return bounds && bounds.width > 0 && bounds.left >= 0 && bounds.right <= width;
    }, width);
    await page.screenshot({ path: NodePath.join(screenshotDir, `nia-routines-${width}.png`) });
    if (width === 1440) {
      await brief.fill("Check releases every morning");
      await page.keyboard.press("Escape");
      await brief.waitFor({ state: "hidden" });
      await tasks.click();
      NodeAssert.equal(await brief.inputValue(), "Check releases every morning");
      await brief.clear();
    }
    await page.keyboard.press("Escape");
    await brief.waitFor({ state: "hidden" });
    await tasks.waitFor();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log(
    "PASS real Sidebar pins Nia above Search, hides its project, and opens the dedicated route",
  );
  await page.goto(`${app.webUrl}/settings/general`, { waitUntil: "domcontentloaded" });
  await chooseEnvironment(page);
  await picker.waitFor();
  NodeAssert.equal(await picker.innerText(), composerModelLabel);
  await picker.click();
  await savedChange(
    app,
    "restore Nia model from Settings",
    () =>
      page
        .locator("[data-model-picker-content]")
        .getByRole("option")
        .and(page.locator(':not([aria-disabled="true"])'))
        .first()
        .click(),
    (value) =>
      value.modelSelection?.model === selected.modelSelection.model &&
      value.modelSelection?.instanceId === selected.modelSelection.instanceId,
    "d4Agent",
  );
  await page.goto(app.webUrl, { waitUntil: "domcontentloaded" });
  await agent.click();
  await composerPicker.waitFor();
  NodeAssert.equal(await composerPicker.innerText(), previousModelLabel);
  await page.goto(`${app.webUrl}/settings/general`, { waitUntil: "domcontentloaded" });
  await chooseEnvironment(page);
  await agentEnabled.waitFor();
  const probes = page.getByRole("switch", { name: "Host access", exact: true });
  await savedChange(
    app,
    "enable system probes",
    () => probes.click(),
    (value) => value.systemProbeEnabled === true,
    "d4Agent",
  );
  console.log("PASS Nia enable and system probe persistence");
  await setup.click();
  const notifications = page.getByRole("switch", {
    name: "Monitor attention notifications",
    exact: true,
  });
  await savedChange(
    app,
    "enable monitor notifications",
    () => notifications.click(),
    (value) => value.notificationsEnabled === true,
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await setup.click();
  await enabled.waitFor();
  NodeAssert.equal(await enabled.getAttribute("aria-checked"), "true");
  NodeAssert.equal(await notifications.getAttribute("aria-checked"), "true");
  NodeAssert.equal(await agentEnabled.getAttribute("aria-checked"), "true");
  NodeAssert.equal(await probes.getAttribute("aria-checked"), "true");
  NodeAssert.notEqual(await picker.innerText(), "Choose model");
  await page.setViewportSize({ width: 390, height: 844 });
  await picker.scrollIntoViewIfNeeded();
  const box = await picker.boundingBox();
  NodeAssert.ok(box && box.x >= 0 && box.x + box.width <= 390);
  await page.screenshot({ path: NodePath.join(screenshotDir, "monitor-mobile.png") });
  await savedChange(
    app,
    "disable monitor notifications",
    () => notifications.click(),
    (value) => (value.notificationsEnabled ?? false) === false,
  );
  // Server persistence omits values equal to defaults; reload checks their effective values.
  await savedChange(
    app,
    "disable system probes",
    () => probes.click(),
    (value) => (value.systemProbeEnabled ?? false) === false,
    "d4Agent",
  );
  await savedChange(
    app,
    "disable agent chat",
    () => agentEnabled.click(),
    (value) => (value.enabled ?? false) === false,
    "d4Agent",
  );
  await savedChange(
    app,
    "disable monitor",
    () => enabled.click(),
    (value) => (value.enabled ?? false) === false,
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await setup.click();
  await enabled.waitFor();
  NodeAssert.equal(await enabled.getAttribute("aria-checked"), "false");
  NodeAssert.equal(await notifications.getAttribute("aria-checked"), "false");
  NodeAssert.equal(await agentEnabled.getAttribute("aria-checked"), "false");
  NodeAssert.equal(await probes.getAttribute("aria-checked"), "false");
  // Turning Nia off keeps its model; Settings has no separate way to clear it.
  NodeAssert.notEqual(await picker.innerText(), "Choose model");
  NodeAssert.equal(
    await page.locator('[data-slot="sidebar-inner"]').getByRole("button", { name: "Nia" }).count(),
    0,
  );
  console.log("PASS monitor and Nia disable persistence after reload");
}
