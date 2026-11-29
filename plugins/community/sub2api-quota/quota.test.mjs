import assert from "node:assert/strict";
import test from "node:test";
import { onTask } from "./plugin.js";
import { accountSummary, gatewayURL, quotaWindow, codexWindows, snapshotStale, windowStats, compactCount, SNAPSHOT_KEY } from "./ui/format.js";

function fixture({ platform = "openai", failReset = false, resetOutcome, count = 2, accounts = null, missingUsage = false } = {}) {
  const records = new Map(); const calls = []; let writes = 0;
  const account = { id: 7, name: "Demo", platform, type: "oauth", credentials: { access_token: "MUST_NOT_LEAK" }, extra: { secret: "MUST_NOT_LEAK" } };
  const usage = { five_hour: { utilization: 32, resets_at: "2027-01-01T12:00:00Z", window_stats: { tokens: 123456, requests: 12, secret: "MUST_NOT_LEAK" } }, seven_day: { utilization: 80, resets_at: "2027-01-07T12:00:00Z", window_stats: { tokens: 7654321, requests: 123 } } };
  const creditPayload = () => platform === "openai" ? { rate_limit_reset_credits: { available_count: count }, rate_limit: { primary_window: { used_percent: 32, limit_window_seconds: 18000 }, secondary_window: { used_percent: 80, limit_window_seconds: 604800 } } } : { eligible: true, available_count: count, credits: [{ redeemable: true, clears: ["five_hour", "seven_day"], expires_at: "2027-01-01" }] };
  const ctx = {
    config: { gateway: "192.168.1.2:8080", adminKey: "admin-secret", enableReset: true, maxAccounts: 200 },
    kv: { get: key => records.get(key) ?? null, set(key, value) { assert.ok(++writes <= 10, "host per-call write limit"); records.set(key, value); }, delete(key) { assert.ok(++writes <= 10); return records.delete(key); } },
    ui: { setBadge() { assert.ok(++writes <= 10); } },
    async fetch(url, options) {
      calls.push({ url, ...options });
      assert.equal(options.headers["x-api-key"], "admin-secret");
      const path = new URL(url).pathname.replace("/api/v1/admin", "");
      let data;
      if (path === "/accounts") {
        const page = Number(new URL(url).searchParams.get("page"));
        const rows = accounts ?? [account];
        data = { items: rows.slice((page - 1) * 100, page * 100), pages: Math.ceil(rows.length / 100) };
      } else if (path === "/accounts/usage/batch") {
        const ids = JSON.parse(options.body).account_ids;
        data = { usage: Object.fromEntries(ids.filter(id => !missingUsage || id !== 7).map(id => [id, usage])), errors: missingUsage ? { 7: "SENSITIVE_UPSTREAM_ERROR" } : {} };
      } else if (/\/accounts\/\d+$/.test(path)) data = { ...account, id: Number(path.split("/").at(-1)) };
      else if (/\/usage$/.test(path)) data = usage;
      else if (path.endsWith("/quota") || path.endsWith("/reset-credits")) data = creditPayload();
      else if (path.endsWith("/reset-quota") || path.endsWith("/redeem")) {
        assert.ok(records.has("reset.guard.7"), "durable marker precedes outbound reset");
        if (failReset) throw new Error("NETWORK_WITH_SECRET");
        data = resetOutcome ?? (platform === "openai" ? { code: "ok", windows_reset: 2 } : { outcome: "reset", cleared: ["five_hour", "seven_day"] });
      } else throw new Error("unexpected URL " + url);
      return { status: 200, body: JSON.stringify({ code: 0, data }) };
    },
  };
  return { ctx, records, calls, account, read: key => JSON.parse(records.get(key) ?? "null"), async run(input = {}, trigger = "manual") { writes = 0; return onTask(ctx, { key: "sync", trigger, input: { ...input, requestId: "request_1234567890" } }); } };
}
const resetInput = () => ({ action: "reset", gateway: "http://192.168.1.2:8080", accountId: 7, operationId: "operation_1234567890", confirmedAt: Date.now() });
const resetCalls = fx => fx.calls.filter(call => /\/(reset-quota|redeem)$/.test(call.url));

test("quota unknown/null/overuse and reset window classification", () => {
  assert.equal(quotaWindow(null), null);
  for (const value of [undefined, null, -1, "20", NaN]) assert.equal(quotaWindow({ utilization: value }).remaining, null);
  assert.equal(quotaWindow({ utilization: 0, utilization_unknown: true }).remaining, null);
  assert.equal(quotaWindow({ utilization: 130 }).remaining, 0);
  assert.equal(quotaWindow({ utilization: 0 }).remaining, 100);
  const windows = codexWindows({ rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 604800 }, secondary_window: { used_percent: 70, limit_window_seconds: 18000 } } });
  assert.equal(windows.fiveHour.remaining, 30); assert.equal(windows.sevenDay.remaining, 80);
  assert.equal(snapshotStale({ updatedAt: "2020-01-01" }), true);
});
test("gateway origins and shadow account reset restrictions", () => {
  assert.equal(gatewayURL("192.168.1.2:8080/"), "http://192.168.1.2:8080");
  assert.equal(gatewayURL("https://example.com:8443"), "https://example.com:8443");
  for (const invalid of ["http://localhost:8080", "http://192.168.1.2", "https://user:pw@example.com", "https://example.com/abc", "https://example.com?q=1"]) assert.throws(() => gatewayURL(invalid));
  assert.equal(accountSummary({ id: 7, platform: "openai", type: "oauth", parent_account_id: 3 }).resetSupported, false);
});
test("scheduled refresh does not probe credits or send resets; sanitizes persisted data", async () => {
  const fx = fixture(); await fx.run(resetInput(), "scheduled");
  const snapshot = fx.read(SNAPSHOT_KEY);
  assert.equal(snapshot.accounts[0].fiveHour.remaining, 68);
  assert.equal(resetCalls(fx).length, 0);
  assert.equal(fx.calls.length, 2);
  assert.doesNotMatch(JSON.stringify([...fx.records]), /MUST_NOT_LEAK|admin-secret/);
});
test("partial batch failure retains last successful windows and marks stale", async () => {
  const fx = fixture({ missingUsage: true });
  fx.records.set(SNAPSHOT_KEY, JSON.stringify({ version: 1, gateway: "http://192.168.1.2:8080", accounts: [{ id: 7, fiveHour: { remaining: 50 }, updatedAt: "2020-01-01" }] }));
  await fx.run({}, "scheduled");
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].fiveHour.remaining, 50);
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].error, "usage_failed");
  assert.doesNotMatch(JSON.stringify([...fx.records]), /SENSITIVE/);
});
test("200 account collection stays within host write budget and 100-ID batches", async () => {
  const accounts = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, platform: "openai", type: "oauth", name: "Account " + i }));
  const fx = fixture({ accounts }); await fx.run({}, "scheduled");
  assert.equal(fx.read(SNAPSHOT_KEY).accounts.length, 200);
  assert.equal(fx.calls.filter(call => call.body).length, 2);
});
test("manual refresh reads active usage and window tokens without querying reset credits", async () => {
  const fx = fixture(); await fx.run();
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].reset, undefined);
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].fiveHour.stats.tokens, 123456);
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].sevenDay.stats.tokens, 7654321);
  assert.ok(fx.calls.some(call => call.url.endsWith("/accounts/7/usage?source=active")));
  assert.equal(fx.calls.filter(call => /quota$|reset-credits$|usage\/batch$/.test(call.url)).length, 0);
  fx.ctx.config.enableReset = false;
  await assert.rejects(fx.run(resetInput()), /reset_disabled/);
  assert.equal(resetCalls(fx).length, 0);
});
test("Codex reset is sent once, records result, refreshes quota and uses bounded writes", async () => {
  const fx = fixture(); const input = resetInput();
  await fx.run(input); await fx.run(input);
  assert.equal(resetCalls(fx).length, 1);
  assert.equal(fx.read("reset.operation." + input.operationId).status, "succeeded");
  assert.equal(fx.read("reset.guard.7"), null);
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].lastReset.windowsReset, 2);
});
test("Claude reset sends an idempotency key and honors upstream outcome", async () => {
  const fx = fixture({ platform: "anthropic" }); const input = resetInput();
  await fx.run(input);
  assert.equal(resetCalls(fx)[0].headers["Idempotency-Key"], input.operationId);
  assert.deepEqual(fx.read(SNAPSHOT_KEY).accounts[0].lastReset.cleared, ["five_hour", "seven_day"]);
});
test("unknown reset blocks retries, survives refresh, and requires explicit verification", async () => {
  const fx = fixture({ failReset: true }); const input = resetInput();
  await fx.run(input); await fx.run(input);
  await fx.run({}, "scheduled");
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].resetPending.status, "unknown");
  await assert.rejects(fx.run({ ...input, operationId: "another_operation_123" }), /pending_reset/);
  assert.equal(resetCalls(fx).length, 1);
  await assert.rejects(fx.run({ ...input, action: "resolve", verified: false }), /invalid_operation/);
  await fx.run({ ...input, action: "resolve", verified: true });
  assert.equal(fx.read("reset.guard.7"), null);
  assert.equal(resetCalls(fx).length, 1);
});
test("unexpected successful HTTP payload remains unknown, never treated as a successful reset", async () => {
  const fx = fixture({ resetOutcome: { windows_reset: 0 } }); await fx.run(resetInput());
  assert.equal(fx.read("reset.guard.7").status, "unknown");
});
test("stale confirmation, out-of-scope ID, and empty credits prevent consumption", async () => {
  const fx = fixture();
  await assert.rejects(fx.run({ ...resetInput(), confirmedAt: Date.now() - 90000 }), /confirmation_expired/);
  fx.ctx.config.accountIds = ["9"];
  await assert.rejects(fx.run(resetInput()), /scope/);
  assert.equal(resetCalls(fx).length, 0);
  const empty = fixture({ count: 0 }); await assert.rejects(empty.run(resetInput()), /no_credits/);
  assert.equal(resetCalls(empty).length, 0);
});
test("failure writing the guard prevents upstream consumption", async () => {
  const fx = fixture(); const original = fx.ctx.kv.set;
  fx.ctx.kv.set = (key, value) => { if (key === "reset.guard.7") throw new Error("database unavailable"); original(key, value); };
  await assert.rejects(fx.run(resetInput())); assert.equal(resetCalls(fx).length, 0);
});

test("unreadable or corrupt operation state fails closed before any reset", async () => {
  for (const corrupt of [false, true]) {
    const fx = fixture();
    const get = fx.ctx.kv.get;
    fx.ctx.kv.get = key => {
      if (key.startsWith("reset.operation.")) { if (corrupt) return "bad JSON"; throw new Error("storage offline"); }
      return get(key);
    };
    await assert.rejects(fx.run(resetInput()));
    assert.equal(resetCalls(fx).length, 0);
  }
});
test("an unresolved reset cannot be overwritten by switching gateways", async () => {
  const fx = fixture({ failReset: true }); await fx.run(resetInput());
  fx.ctx.config.gateway = "192.168.1.3:8080";
  await assert.rejects(fx.run({ ...resetInput(), gateway: "http://192.168.1.3:8080", operationId: "operation_elsewhere_123" }), /pending_reset/);
  assert.equal(resetCalls(fx).length, 1);
});

test("gateway is required at runtime; no packaged address fallback", async () => {
  const fx = fixture(); delete fx.ctx.config.gateway;
  await assert.rejects(fx.run(), /invalid_gateway/);
  assert.equal(fx.calls.length, 0);
});

test("saving a new gateway switches requests and discards the old gateway snapshot", async () => {
  const fx = fixture(); await fx.run({}, "scheduled");
  const firstCount = fx.calls.length;
  fx.ctx.config.gateway = "192.168.1.99:9090";
  await fx.run({}, "scheduled");
  assert.ok(fx.calls.slice(firstCount).every(call => call.url.startsWith("http://192.168.1.99:9090/")));
  assert.equal(fx.read(SNAPSHOT_KEY).gateway, "http://192.168.1.99:9090");
});


test("an old page confirmation cannot reset or resolve after the gateway changes", async () => {
  for (const action of ["reset", "resolve"]) {
    const fx = fixture();
    const input = { ...resetInput(), action };
    fx.ctx.config.gateway = "192.168.1.99:9090";
    await assert.rejects(fx.run(input), /gateway_changed/);
    assert.equal(fx.calls.length, 0);
    assert.equal(fx.read("quota.action.v1").error, "gateway_changed");
    delete input.gateway;
    await assert.rejects(fx.run(input), /gateway_changed/);
    assert.equal(fx.calls.length, 0);
  }
});


test("window token projection preserves zero, rejects invalid counts and never copies private fields", () => {
  assert.equal(windowStats(null), null);
  assert.deepEqual(windowStats({ tokens: 0, requests: 0 }), { tokens: 0, requests: 0 });
  for (const [value, expected] of [[0, "0"], [999, "999"], [1000, "1K"], [123456, "123.5K"], [1000000, "1M"], [7654321, "7.7M"], [1000000000, "1B"], [1234567890, "1.2B"]]) assert.equal(compactCount(value), expected);
  for (const value of [null, undefined, NaN, -1, 1.5, Infinity, "1000"]) assert.equal(compactCount(value), null);
  for (const value of [undefined, null, -1, 1.5, "100", Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(windowStats({ tokens: value, requests: value }), { tokens: null, requests: null });
  }
  assert.deepEqual(windowStats({ tokens: 42, requests: 2, secret: "private" }), { tokens: 42, requests: 2 });
});

test("Claude foreground refresh uses the normal active endpoint and leaves cache policy upstream", async () => {
  const fx = fixture({ platform: "anthropic" });
  await fx.run();
  assert.deepEqual(fx.calls.map(call => new URL(call.url).pathname), ["/api/v1/admin/accounts", "/api/v1/admin/accounts/7/usage"]);
  assert.equal(new URL(fx.calls[1].url).search, "?source=active");
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].fiveHour.stats.tokens, 123456);
  assert.equal(fx.read(SNAPSHOT_KEY).accounts[0].sevenDay.stats.requests, 123);
  assert.ok(fx.read(SNAPSHOT_KEY).checkedAt);
  assert.doesNotMatch(JSON.stringify([...fx.records]), /MUST_NOT_LEAK/);
});

test("foreground query failures keep the previous windows and mark the account stale", async () => {
  const fx = fixture(); await fx.run();
  const previous = fx.read(SNAPSHOT_KEY).accounts[0];
  const fetch = fx.ctx.fetch;
  fx.ctx.fetch = async (url, options) => url.includes("/usage?") ? { status: 429, body: "PRIVATE" } : fetch(url, options);
  await fx.run();
  const row = fx.read(SNAPSHOT_KEY).accounts[0];
  assert.deepEqual(row.fiveHour, previous.fiveHour);
  assert.deepEqual(row.sevenDay, previous.sevenDay);
  assert.equal(row.checkedAt, previous.checkedAt);
  assert.equal(row.error, "rate_limited");
  assert.doesNotMatch(JSON.stringify([...fx.records]), /PRIVATE/);
});

test("a later response without statistics drops old token counts instead of presenting them as current", async () => {
  const fx = fixture(); await fx.run();
  const fetch = fx.ctx.fetch;
  fx.ctx.fetch = async (url, options) => url.includes("/usage?") ? { status: 200, body: JSON.stringify({ code: 0, data: { five_hour: { utilization: 2 } } }) } : fetch(url, options);
  await fx.run();
  const row = fx.read(SNAPSHOT_KEY).accounts[0];
  assert.equal(row.fiveHour.stats, null);
  assert.equal(row.sevenDay, null);
});

test("Codex credit queries preserve token statistics only when the quota window still matches", async () => {
  for (const match of [true, false]) {
    const fx = fixture(); const fetch = fx.ctx.fetch;
    fx.ctx.fetch = async (url, options) => url.endsWith("/quota") ? { status: 200, body: JSON.stringify({ code: 0, data: {
      rate_limit_reset_credits: { available_count: 2 },
      rate_limit: { primary_window: { used_percent: 12, limit_window_seconds: 18000, reset_at: Date.parse(match ? "2027-01-01T12:00:00Z" : "2027-01-02T12:00:00Z") / 1000 } },
    } }) } : fetch(url, options);
    await fx.run({ action: "inspect", accountId: 7 });
    const row = fx.read(SNAPSHOT_KEY).accounts[0];
    assert.equal(row.fiveHour.remaining, 88);
    assert.equal(row.fiveHour.stats?.tokens ?? null, match ? 123456 : null);
    assert.equal(row.reset.count, 2);
  }
});
