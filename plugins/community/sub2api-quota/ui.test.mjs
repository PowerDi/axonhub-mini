import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
const require = createRequire(new URL("../../../frontend/package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const root = import.meta.dirname;

async function openUI(browser, { locale = "zh-CN", owner = true, dark = false, uncertain = false, width = 1050, gateway = "192.168.1.20:8080", clock = false, interval = 60, holdSnapshot = false, touch = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 830 }, hasTouch: touch });
  if (clock) { await page.clock.install({ time: new Date("2026-11-29T00:00:00Z") }); await page.clock.pauseAt(new Date("2026-11-29T00:00:01Z")); }
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({ locale, owner, dark, uncertain, gateway, interval, holdSnapshot }) => {
    const now = new Date().toISOString();
    const make = (id, name, platform, five, seven) => ({ id, name, platform, type: "oauth", resetSupported: true, fiveHour: { remaining: five, used: five == null ? null : 100 - five, resetsAt: new Date(Date.now() + 7200000).toISOString() }, sevenDay: { remaining: seven, used: seven == null ? null : 100 - seven, resetsAt: new Date(Date.now() + 259200000).toISOString() }, reset: { count: 2, canReset: true, checkedAt: now }, updatedAt: now });
    window.snapshot = { version: 1, gateway: "http://192.168.1.20:8080", updatedAt: now, accounts: [make(7, "Codex · Team account", "openai", 68, 42), make(8, "Claude · Primary", "anthropic", 12, 83), make(9, "Codex · Secondary", "openai", null, null)] };
    window.snapshot.accounts[0].fiveHour.stats = { tokens: 123456, requests: 12 };
    window.snapshot.accounts[0].sevenDay.stats = { tokens: 7654321, requests: 123 };
    window.snapshot.accounts[1].fiveHour.stats = { tokens: 0, requests: 0 };
    window.taskCalls = []; window.lastAction = null; window.preference = interval; window.preferenceWrites = [];
    const tokens = dark ? { "--background": "#09090b", "--foreground": "#fafafa", "--card": "#18181b", "--border": "#27272a", "--muted": "#27272a", "--muted-foreground": "#a1a1aa", "--primary": "#fafafa", "--primary-foreground": "#18181b", "--accent": "#27272a" } : {};
    const applyTokens = () => Object.entries(tokens).forEach(([key, value]) => document.documentElement.style.setProperty(key, value));
    if (document.documentElement) applyTokens(); else document.addEventListener("DOMContentLoaded", applyTokens, { once: true });
    let firstRead = true;
    window.axonhub = {
      ready: async () => ({ locale, canRunTasks: owner, canWriteKV: owner, config: { gateway, enableReset: true } }),
      onTheme(fn) { fn({ theme: dark ? "dark" : "light" }); },
      graphql: async (query, variables) => {
        if (query.startsWith("mutation")) {
          window.preference = JSON.parse(variables.value); window.preferenceWrites.push(window.preference);
          return { data: { setPluginKV: { key: "quota.refresh-seconds.v1" } } };
        }
        if (firstRead && holdSnapshot) await new Promise(resolve => { window.releaseSnapshot = resolve; });
        firstRead = false;
        return { data: { snapshot: { value: JSON.stringify(window.snapshot) }, action: window.lastAction ? { value: JSON.stringify(window.lastAction) } : null, preference: { value: JSON.stringify(window.preference) } } };
      },
      navigate: async () => {},
      runTask: async (key, input) => {
        window.taskCalls.push({ key, input });
        if (input.action === "refresh") {
          if (window.holdRefresh) await new Promise(resolve => { window.releaseRefresh = resolve; });
          if (window.failRefresh) throw { code: "NETWORK_ERROR" };
        }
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
  }, { locale, owner, dark, uncertain, gateway, interval, holdSnapshot });
  await page.route("http://quota.test/**", async route => {
    const file = new URL(route.request().url()).pathname.replace(/^\//, "") || "index.html";
    if (file === "_axonhub/bridge.js") return route.fulfill({ contentType: "text/javascript", body: "" });
    const extension = path.extname(file);
    await route.fulfill({ body: await readFile(path.join(root, "ui", file)), contentType: ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[extension] });
  });
  await page.goto("http://quota.test/index.html");
  if (holdSnapshot) { await page.waitForFunction(() => typeof releaseSnapshot === "function"); return { page, errors }; }
  if (gateway === "192.168.1.20:8080") await page.locator(".card:not(.skeleton-card)").first().waitFor();
  else await page.locator("#empty").waitFor();
  if (owner && gateway) await page.waitForFunction(() => taskCalls.some(call => call.input.action === "refresh") && document.getElementById("accounts").getAttribute("aria-busy") === "false");
  return { page, errors };
}

test("quota UI: search, confirmation, single reset and mobile dark layout", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const { page, errors } = await openUI(browser);
    assert.equal(await page.locator(".card").count(), 3);
    assert.match(await page.locator(".card").first().innerText(), /68\.0\s*%/);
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
    assert.match(await page.locator(".card").first().innerText(), /100\.0\s*%/);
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


test("auto refresh loads immediately, follows each interval, remembers selection and pauses when hidden", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const { page, errors } = await openUI(browser, { clock: true, interval: 30 });
    const refreshes = () => page.evaluate(() => taskCalls.filter(call => call.input.action === "refresh").length);
    assert.equal(await refreshes(), 1);
    assert.equal(await page.locator("#auto-refresh").inputValue(), "30");
    assert.deepEqual(await page.locator("#auto-refresh option").evaluateAll(options => options.map(o => o.value)), ["0", "5", "10", "30", "60"]);
    let expected = 1;
    for (const seconds of [5, 10, 30, 60]) {
      await page.locator("#auto-refresh").selectOption(String(seconds));
      await page.clock.runFor(seconds * 1000 - 1);
      assert.equal(await refreshes(), expected);
      await page.clock.runFor(1);
      await page.waitForFunction(expected => taskCalls.filter(call => call.input.action === "refresh").length === expected && document.getElementById("accounts").getAttribute("aria-busy") === "false", ++expected);
    }
    assert.deepEqual(await page.evaluate(() => preferenceWrites), [5, 10, 30, 60]);
    await page.locator("#auto-refresh").selectOption("5");
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, value: true }); document.dispatchEvent(new Event("visibilitychange")); });
    await page.clock.runFor(15000); assert.equal(await refreshes(), expected);
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, value: false }); document.dispatchEvent(new Event("visibilitychange")); });
    await page.waitForFunction(expected => taskCalls.filter(call => call.input.action === "refresh").length === expected && document.getElementById("accounts").getAttribute("aria-busy") === "false", ++expected);
    await page.locator("#auto-refresh").selectOption("0");
    await page.clock.runFor(120000); assert.equal(await refreshes(), expected);
    await page.locator("#refresh").click();
    await page.waitForFunction(expected => taskCalls.filter(call => call.input.action === "refresh").length === expected && document.getElementById("accounts").getAttribute("aria-busy") === "false", ++expected);
    await page.locator("#auto-refresh").selectOption("5");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await page.clock.runFor(15000); assert.equal(await refreshes(), expected);
    assert.equal(await page.evaluate(() => taskCalls.some(call => call.input.action === "reset")), false);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("automatic refresh never overlaps a request or a reset confirmation; failures retain data", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const { page, errors } = await openUI(browser, { clock: true, interval: 5 });
    await page.evaluate(() => { window.holdRefresh = true; });
    await page.clock.runFor(5000);
    await page.waitForFunction(() => typeof window.releaseRefresh === "function");
    await page.clock.runFor(30000);
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "refresh").length), 2);
    await page.evaluate(() => { window.holdRefresh = false; window.releaseRefresh(); });
    await page.waitForFunction(() => document.getElementById("accounts").getAttribute("aria-busy") === "false");
    await page.locator(".card").first().getByRole("button", { name: "重置额度", exact: true }).click();
    await page.locator("dialog[open]").waitFor();
    await page.clock.runFor(30000);
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "refresh").length), 2);
    await page.evaluate(() => document.getElementById("confirm").addEventListener("close", () => { window.confirmClosed = true; }, { once: true }));
    await page.locator("#cancel").click();
    await page.clock.runFor(50);
    await page.waitForFunction(() => window.confirmClosed);
    await page.evaluate(() => { window.failRefresh = true; });
    await page.clock.runFor(5000);
    await page.waitForFunction(() => document.getElementById("status").dataset.error === "true");
    assert.equal(await page.locator(".card").count(), 3);
    assert.match(await page.locator(".card").first().innerText(), /68\.0\s*%/);
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "reset").length), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("each quota window renders its own token count, zero stays zero and missing statistics stay unknown", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const { page, errors } = await openUI(browser);
    const windows = page.locator(".card").first().locator(".window-stats");
    assert.match(await windows.nth(0).innerText(), /123\.5K/);
    assert.match(await windows.nth(1).innerText(), /7\.7M/);
    assert.match(await page.locator(".card").nth(1).locator(".window-stats").first().innerText(), /窗口 token\s+0/);
    assert.match(await page.locator(".card").nth(2).locator(".window-stats").first().innerText(), /未提供/);
    assert.match(await page.locator("#stats-hint").innerText(), /缓存延迟/);
    const token = windows.first().getByRole("button", { name: /窗口 token/ });
    await token.hover();
    assert.match(await page.getByRole("tooltip").innerText(), /123,456/);
    await page.locator("h1").hover();
    assert.equal(await page.getByRole("tooltip").count(), 0);
    await token.focus();
    assert.equal(await token.getAttribute("aria-expanded"), "true");
    await token.press("Escape");
    assert.equal(await page.getByRole("tooltip").count(), 0);
    await token.press("Enter");
    assert.match(await page.getByRole("tooltip").innerText(), /123,456/);
    await page.locator("h1").click();
    assert.equal(await page.getByRole("tooltip").count(), 0);
    const reset = page.locator(".card").first().locator(".reset-time button").first();
    assert.match(await reset.innerText(), /2 小时后重置/);
    await reset.click();
    assert.match(await page.getByRole("tooltip").innerText(), /重置 ·/);
    assert.equal(await page.evaluate(() => taskCalls.filter(call => call.input.action === "reset").length), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});


test("saved Off still checks once on open; reader polling never starts upstream tasks", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const owner = await openUI(browser, { clock: true, interval: 0 });
    assert.equal(await owner.page.locator("#auto-refresh").inputValue(), "0");
    await owner.page.clock.runFor(120000);
    assert.equal(await owner.page.evaluate(() => taskCalls.length), 1);
    await owner.page.close();
    const reader = await openUI(browser, { clock: true, owner: false, interval: 5 });
    await reader.page.evaluate(() => { window.snapshot.accounts[0].fiveHour.stats.tokens = 4321; });
    await reader.page.clock.runFor(5000);
    assert.match(await reader.page.locator(".card").first().locator(".window-stats").first().innerText(), /4\.3K/);
    assert.equal(await reader.page.evaluate(() => taskCalls.length), 0);
    await reader.page.locator("#auto-refresh").selectOption("10");
    assert.deepEqual(await reader.page.evaluate(() => preferenceWrites), []);
    assert.deepEqual(reader.errors, []);
  } finally { await browser.close(); }
});


test("quota details work on touch screens; initial skeletons do not replace data during refresh", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer"] });
  try {
    const { page, errors } = await openUI(browser, { width: 320, dark: true, touch: true, holdSnapshot: true });
    assert.equal(await page.locator(".skeleton-card").count(), 3);
    assert.equal(await page.locator("#accounts").getAttribute("aria-busy"), "true");
    await page.evaluate(() => releaseSnapshot());
    await page.waitForFunction(() => taskCalls.length === 1 && document.getElementById("accounts").getAttribute("aria-busy") === "false");
    assert.equal(await page.locator(".skeleton-card").count(), 0);
    const token = page.locator(".card").first().getByRole("button", { name: /窗口 token/ }).first();
    await token.tap();
    assert.match(await page.getByRole("tooltip").innerText(), /123,456/);
    const panel = await page.getByRole("tooltip").boundingBox();
    assert.ok(panel.x >= 0 && panel.x + panel.width <= 320);
    await token.tap();
    assert.equal(await page.getByRole("tooltip").count(), 0);
    const request = page.locator(".card").first().getByRole("button", { name: /请求: 12/ }).first();
    await request.tap();
    const rightPanel = await page.getByRole("tooltip").boundingBox();
    assert.ok(rightPanel.x >= 0 && rightPanel.x + rightPanel.width <= 320);
    await page.evaluate(() => { window.holdRefresh = true; });
    await page.locator("#refresh").click();
    await page.waitForFunction(() => typeof releaseRefresh === "function");
    assert.equal(await page.locator(".skeleton-card").count(), 0);
    assert.equal(await page.locator(".card").count(), 3);
    assert.match(await page.locator(".card").first().innerText(), /123\.5K/);
    assert.equal(await page.locator("#refresh").getAttribute("aria-busy"), "true");
    assert.equal(await page.locator("#status").innerText(), "");
    await page.evaluate(() => { window.holdRefresh = false; releaseRefresh(); });
    await page.waitForFunction(() => document.getElementById("refresh").getAttribute("aria-busy") === "false");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
