import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
const require = createRequire(new URL("../../../frontend/package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const root = import.meta.dirname;

async function openUI(browser, { locale = "zh-CN", owner = true, dark = false, uncertain = false, width = 1050, gateway = "192.168.1.20:8080" } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 830 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({ locale, owner, dark, uncertain, gateway }) => {
    const now = new Date().toISOString();
    const make = (id, name, platform, five, seven) => ({ id, name, platform, type: "oauth", resetSupported: true, fiveHour: { remaining: five, used: five == null ? null : 100 - five, resetsAt: new Date(Date.now() + 7200000).toISOString() }, sevenDay: { remaining: seven, used: seven == null ? null : 100 - seven, resetsAt: new Date(Date.now() + 259200000).toISOString() }, reset: { count: 2, canReset: true, checkedAt: now }, updatedAt: now });
    window.snapshot = { version: 1, gateway: "http://192.168.1.20:8080", updatedAt: now, accounts: [make(7, "Codex · Team account", "openai", 68, 42), make(8, "Claude · Primary", "anthropic", 12, 83), make(9, "Codex · Secondary", "openai", null, null)] };
    window.taskCalls = []; window.lastAction = null;
    const tokens = dark ? { "--background": "#09090b", "--foreground": "#fafafa", "--card": "#18181b", "--border": "#27272a", "--muted": "#27272a", "--muted-foreground": "#a1a1aa", "--primary": "#fafafa", "--primary-foreground": "#18181b", "--accent": "#27272a" } : {};
    const applyTokens = () => Object.entries(tokens).forEach(([key, value]) => document.documentElement.style.setProperty(key, value));
    if (document.documentElement) applyTokens(); else document.addEventListener("DOMContentLoaded", applyTokens, { once: true });
    window.axonhub = {
      ready: async () => ({ locale, canRunTasks: owner, config: { gateway, enableReset: true } }),
      onTheme(fn) { fn({ theme: dark ? "dark" : "light" }); },
      graphql: async () => ({ data: { snapshot: { value: JSON.stringify(window.snapshot) }, action: window.lastAction ? { value: JSON.stringify(window.lastAction) } : null } }),
      navigate: async () => {},
      runTask: async (key, input) => {
        window.taskCalls.push({ key, input });
        const row = window.snapshot.accounts.find(row => row.id === input.accountId);
        if (input.action === "reset") {
          row.lastReset = { status: uncertain ? "unknown" : "succeeded", operationId: input.operationId, startedAt: now };
          if (uncertain) row.resetPending = row.lastReset;
          else { row.fiveHour.remaining = 100; row.sevenDay.remaining = 100; row.reset.count--; }
        }
        if (input.action === "resolve") row.resetPending = null;
        window.lastAction = { requestId: input.requestId, status: "succeeded" };
        return { id: 1, status: "succeeded" };
      },
    };
  }, { locale, owner, dark, uncertain, gateway });
  await page.route("http://quota.test/**", async route => {
    const file = new URL(route.request().url()).pathname.replace(/^\//, "") || "index.html";
    if (file === "_axonhub/bridge.js") return route.fulfill({ contentType: "text/javascript", body: "" });
    const extension = path.extname(file);
    await route.fulfill({ body: await readFile(path.join(root, "ui", file)), contentType: ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[extension] });
  });
  await page.goto("http://quota.test/index.html");
  if (gateway === "192.168.1.20:8080") await page.locator(".card").first().waitFor();
  else await page.locator("#empty").waitFor();
  return { page, errors };
}

test("quota UI: search, confirmation, single reset and mobile dark layout", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const { page, errors } = await openUI(browser);
    assert.equal(await page.locator(".card").count(), 3);
    assert.match(await page.locator(".card").first().innerText(), /68\.0%/);
    await page.locator("#search").fill("Claude"); assert.equal(await page.locator(".card").count(), 1);
    await page.locator("#search").fill("");
    await page.locator(".card").first().getByRole("button", { name: "重置额度", exact: true }).click();
    await page.locator("dialog[open]").waitFor();
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "reset").length), 0);
    await page.locator("#cancel").click();
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "reset").length), 0);
    await page.locator(".card").first().getByRole("button", { name: "重置额度", exact: true }).click();
    await page.locator("#confirm-button").click();
    await page.waitForFunction(() => document.getElementById("status").textContent.includes("重置完成"));
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "reset").length), 1);
    assert.match(await page.locator(".card").first().innerText(), /100\.0%/);
    assert.equal(await page.evaluate(() => taskCalls.every(call => call.input.gateway === "http://192.168.1.20:8080")), true);
    assert.deepEqual(errors, []);
    if (process.env.QUOTA_SCREENSHOT_DIR) {
      await mkdir(process.env.QUOTA_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.QUOTA_SCREENSHOT_DIR, "sub2api-quota-light.png"), fullPage: true });
    }
    await page.close();
    const mobile = await openUI(browser, { dark: true, width: 390 });
    assert.equal(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(mobile.errors, []);
    if (process.env.QUOTA_SCREENSHOT_DIR) await mobile.page.screenshot({ path: path.join(process.env.QUOTA_SCREENSHOT_DIR, "sub2api-quota-mobile-dark.png"), fullPage: true });
    await mobile.page.close();
  } finally { await browser.close(); }
});

test("quota UI: non-Owner cannot trigger tasks; uncertain reset stays locked", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const reader = await openUI(browser, { locale: "en", owner: false });
    assert.equal(await reader.page.locator("#refresh").isDisabled(), true);
    assert.equal(await reader.page.getByRole("button", { name: "Reset quota", exact: true }).first().isDisabled(), true);
    assert.equal(await reader.page.evaluate(() => taskCalls.length), 0);
    assert.deepEqual(reader.errors, []);
    await reader.page.close();
    const { page, errors } = await openUI(browser, { uncertain: true });
    await page.locator(".card").first().getByRole("button", { name: "重置额度", exact: true }).click();
    await page.locator("#confirm-button").click();
    await page.waitForFunction(() => document.getElementById("status").textContent.includes("待核实"));
    assert.equal(await page.locator(".card").first().getByRole("button", { name: "重置额度", exact: true }).isDisabled(), true);
    await page.getByRole("button", { name: "已在上游核实", exact: true }).click();
    await page.locator("#confirm-button").click();
    await page.waitForFunction(() => document.getElementById("status").textContent.includes("已解除"));
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "reset").length), 1);
    assert.deepEqual(errors, []);
    await page.close();
  } finally { await browser.close(); }
});

test("universal package UI handles missing gateway and hides previous gateway data", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const missing = await openUI(browser, { gateway: "" });
    assert.match(await missing.page.locator("#gateway").innerText(), /尚未配置网关/);
    assert.equal(await missing.page.locator("#refresh").isDisabled(), true);
    assert.equal(await missing.page.locator("#settings").isEnabled(), true);
    assert.equal(await missing.page.locator(".card").count(), 0);
    assert.deepEqual(missing.errors, []);
    await missing.page.close();
    const changed = await openUI(browser, { gateway: "192.168.1.99:9090" });
    assert.equal(await changed.page.locator("#gateway").innerText(), "http://192.168.1.99:9090");
    assert.equal(await changed.page.locator("#refresh").isEnabled(), true);
    assert.equal(await changed.page.locator(".card").count(), 0);
    assert.deepEqual(changed.errors, []);
    await changed.page.close();
  } finally { await browser.close(); }
});
