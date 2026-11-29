import { SNAPSHOT_KEY, isoTime, accountID, accountSummary, usageWindows, codexWindows, resetSummary } from "./ui/format.js";
import { configFor, clientFor, errorCode, mapLimited, loadAccounts } from "./lib/client.js";

function read(ctx, key) {
  // Storage failures and corrupt operation records must stop a reset.
  return JSON.parse(ctx.kv.get(key) ?? "null");
}
function save(ctx, key, value) { ctx.kv.set(key, JSON.stringify(value)); }
function snapshotFor(ctx, config) {
  const old = read(ctx, SNAPSHOT_KEY);
  return old?.gateway === config.gateway && old.version === 1 ? old : { version: 1, gateway: config.gateway, updatedAt: null, accounts: [], error: null };
}
function storeSnapshot(ctx, snapshot) { save(ctx, SNAPSHOT_KEY, snapshot); }
function updateBadge(ctx, snapshot) {
  const count = snapshot.accounts.filter(row => [row.fiveHour, row.sevenDay].some(w => w?.remaining != null && w.remaining <= (ctx.config.warningPercent ?? 20))).length;
  ctx.ui.setBadge({ type: "action", key: "quota" }, count ? { count, tone: "warning" } : null);
}
async function readReset(request, row) {
  if (!row.resetSupported) return { count: null, canReset: false, error: "unsupported" };
  const data = await request("GET", row.platform === "openai" ? `/openai/accounts/${row.id}/quota` : `/accounts/${row.id}/claude/reset-credits`);
  if (row.platform === "openai") {
    const windows = codexWindows(data);
    for (const key of ["fiveHour", "sevenDay"]) {
      if (!windows[key]) continue;
      // A quota probe has no local token totals. Keep them only for the same known window.
      const previous = row[key];
      if (windows[key].resetsAt && windows[key].resetsAt === previous?.resetsAt) windows[key].stats = previous.stats ?? null;
      row[key] = windows[key];
    }
    if (windows.fiveHour || windows.sevenDay) row.updatedAt = isoTime(data.fetched_at) ?? new Date().toISOString();
  }
  row.reset = resetSummary(row.platform, data);
  return row.reset;
}
function applyUsage(row, usage) {
  if (!usage || typeof usage !== "object" || usage.error || usage.error_code) throw new Error("usage_failed");
  Object.assign(row, usageWindows(usage), {
    updatedAt: isoTime(usage.updated_at) ?? new Date().toISOString(),
    checkedAt: new Date().toISOString(), error: null,
  });
}
async function refresh(ctx, config, request, manual) {
  const snapshot = snapshotFor(ctx, config);
  try {
    const { rows, truncated } = await loadAccounts(request, config);
    const previous = new Map(snapshot.accounts.map(row => [row.id, row]));
    snapshot.accounts = rows.map(row => {
      const guard = read(ctx, `reset.guard.${row.id}`);
      return { ...previous.get(row.id), ...row, resetPending: guard?.gateway === config.gateway ? guard : null };
    });
    snapshot.truncated = truncated;
    snapshot.error = null;
    if (manual) {
      // Opening the page, its timer, and the refresh button share this read-only path.
      // Sub2API decides cache freshness; automatic refresh never consumes reset credits.
      await mapLimited(snapshot.accounts, 4, async row => {
        try { applyUsage(row, await request("GET", `/accounts/${row.id}/usage?source=active`)); }
        catch (error) { row.error = errorCode(error); }
      });
    } else {
      for (let start = 0; start < rows.length; start += 100) {
        const batch = snapshot.accounts.slice(start, start + 100);
        const data = await request("POST", "/accounts/usage/batch", { account_ids: batch.map(row => row.id), force: false });
        if (!data.usage || typeof data.usage !== "object") throw new Error("invalid_response");
        for (const row of batch) {
          try {
            if (data.errors?.[String(row.id)]) throw new Error("usage_failed");
            applyUsage(row, data.usage[String(row.id)]);
          } catch (error) { row.error = errorCode(error); }
        }
        storeSnapshot(ctx, snapshot);
      }
    }
    snapshot.updatedAt = snapshot.checkedAt = new Date().toISOString();
    storeSnapshot(ctx, snapshot);
  } catch (error) {
    snapshot.error = errorCode(error);
    snapshot.failedAt = new Date().toISOString();
    storeSnapshot(ctx, snapshot);
    throw new Error(snapshot.error);
  }
}

function upsertAccount(snapshot, row) {
  const index = snapshot.accounts.findIndex(item => item.id === row.id);
  if (index < 0) snapshot.accounts.push(row); else snapshot.accounts[index] = row;
}
async function selectedAccount(request, config, id) {
  id = accountID(id);
  if (config.ids.length && !config.ids.includes(id)) throw new Error("scope");
  const row = accountSummary(await request("GET", `/accounts/${id}`));
  if (row.id !== id) throw new Error("invalid_response");
  if (!row.resetSupported) throw new Error("unsupported");
  return row;
}
async function inspect(ctx, config, request, input) {
  const row = await selectedAccount(request, config, input.accountId);
  const snapshot = snapshotFor(ctx, config);
  try {
    const data = await request("GET", `/accounts/${row.id}/usage?source=active`);
    applyUsage(row, data);
    await readReset(request, row);
  } catch (error) { row.reset = { count: null, canReset: false, error: errorCode(error) }; }
  const guard = read(ctx, `reset.guard.${row.id}`);
  row.resetPending = guard?.gateway === config.gateway ? guard : null;
  upsertAccount(snapshot, row);
  storeSnapshot(ctx, snapshot);
}
async function reset(ctx, config, request, input) {
  if (!config.enableReset) throw new Error("reset_disabled");
  const id = accountID(input.accountId);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(input.operationId ?? "")) throw new Error("invalid_operation");
  const key = "reset.operation." + input.operationId;
  const existing = read(ctx, key);
  if (existing) {
    if (existing.gateway !== config.gateway || existing.accountId !== id) throw new Error("invalid_operation");
    return; // A prior attempt, including an uncertain one, must never be sent again.
  }
  if (!Number.isFinite(input.confirmedAt) || Math.abs(Date.now() - input.confirmedAt) > 60000) throw new Error("confirmation_expired");
  const guardKey = `reset.guard.${id}`;
  const guard = read(ctx, guardKey);
  if (guard) throw new Error("pending_reset");
  const row = await selectedAccount(request, config, id);
  const credits = await readReset(request, row);
  if (!credits.canReset) throw new Error("no_credits");
  const operation = { gateway: config.gateway, accountId: id, operationId: input.operationId, startedAt: new Date().toISOString(), status: "pending", previousCount: credits.count };
  // Both markers must be durably written before sending a consumptive request.
  save(ctx, key, operation);
  save(ctx, guardKey, operation);
  const snapshot = snapshotFor(ctx, config);
  row.resetPending = operation;
  upsertAccount(snapshot, row);
  storeSnapshot(ctx, snapshot);
  try {
    const result = await request("POST", row.platform === "openai" ? `/openai/accounts/${id}/reset-quota` : `/accounts/${id}/claude/reset-credits/redeem`, undefined,
      row.platform === "anthropic" ? { "Idempotency-Key": input.operationId } : {});
    if (row.platform === "openai") {
      operation.status = Number.isInteger(result.windows_reset) && result.windows_reset > 0 ? "succeeded" : "unknown";
      operation.windowsReset = Number.isInteger(result.windows_reset) ? result.windows_reset : null;
      operation.warning = result.warning_code ? "refresh_failed" : null;
    } else {
      operation.status = result.outcome === "reset" ? "succeeded" : ["already_used", "not_limited", "cooldown", "ineligible"].includes(result.outcome) ? result.outcome : "unknown";
      operation.cleared = Array.isArray(result.cleared) ? result.cleared.filter(v => ["five_hour", "seven_day", "seven_day_overage_included"].includes(v)) : [];
    }
  } catch (error) {
    operation.status = "unknown";
    operation.error = errorCode(error);
  }
  operation.finishedAt = new Date().toISOString();
  save(ctx, key, operation);
  if (operation.status === "unknown") save(ctx, guardKey, operation);
  else ctx.kv.delete(guardKey);
  row.resetPending = operation.status === "unknown" ? operation : null;
  row.lastReset = operation;
  storeSnapshot(ctx, snapshot);
  try {
    const usage = await request("GET", `/accounts/${id}/usage?source=active&force=true`);
    applyUsage(row, usage);
    await readReset(request, row);
  } catch { row.error = "refresh_failed"; }
  storeSnapshot(ctx, snapshot);
}
async function resolveUnknown(ctx, config, request, input) {
  const id = accountID(input.accountId);
  const guardKey = `reset.guard.${id}`;
  const guard = read(ctx, guardKey);
  if (!guard || guard.gateway !== config.gateway || guard.operationId !== input.operationId || input.verified !== true || !Number.isFinite(input.confirmedAt) || Math.abs(Date.now() - input.confirmedAt) > 60000) throw new Error("invalid_operation");
  const row = await selectedAccount(request, config, id);
  await readReset(request, row);
  const operation = { ...guard, status: "verified", finishedAt: new Date().toISOString() };
  save(ctx, "reset.operation." + guard.operationId, operation);
  ctx.kv.delete(guardKey);
  const snapshot = snapshotFor(ctx, config);
  const prior = snapshot.accounts.find(item => item.id === id);
  upsertAccount(snapshot, { ...prior, ...row, lastReset: operation, resetPending: null });
  storeSnapshot(ctx, snapshot);
}
export async function onTask(ctx, run) {
  if (run.key !== "sync") return;
  const input = run.trigger === "manual" ? run.input ?? {} : {};
  const action = input.action ?? "refresh";
  const requestId = /^[A-Za-z0-9_-]{16,80}$/.test(input.requestId ?? "") ? input.requestId : null;
  try {
    const config = configFor(ctx);
    // A confirmation from an open page must never target a newly configured gateway.
    if ((input.gateway !== undefined || ["reset", "resolve"].includes(action)) && input.gateway !== config.gateway) throw new Error("gateway_changed");
    const request = clientFor(ctx, config);
    if (action === "refresh") await refresh(ctx, config, request, run.trigger === "manual");
    else if (action === "inspect") await inspect(ctx, config, request, input);
    else if (action === "reset") await reset(ctx, config, request, input);
    else if (action === "resolve") await resolveUnknown(ctx, config, request, input);
    else throw new Error("invalid_operation");
    updateBadge(ctx, snapshotFor(ctx, config));
    if (requestId) save(ctx, "quota.action.v1", { requestId, status: "succeeded", at: new Date().toISOString() });
  } catch (error) {
    if (requestId) save(ctx, "quota.action.v1", { requestId, status: "failed", error: errorCode(error), at: new Date().toISOString() });
    throw error;
  }
}
