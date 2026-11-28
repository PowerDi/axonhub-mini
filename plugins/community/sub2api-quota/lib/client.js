import { DEFAULT_GATEWAY } from "./gateway.js";
import { gatewayURL, accountID, accountSummary } from "../ui/format.js";

export function configFor(ctx) {
  const gateway = gatewayURL(ctx.config.gateway ?? DEFAULT_GATEWAY);
  const key = String(ctx.config.adminKey ?? "").trim();
  if (!key || key === "******" || /[\r\n]/.test(key)) throw new Error("missing_key");
  const ids = [...new Set((ctx.config.accountIds ?? []).map(accountID))];
  const maxAccounts = Number(ctx.config.maxAccounts ?? 50);
  if (!Number.isSafeInteger(maxAccounts) || maxAccounts < 1 || maxAccounts > 200 || ids.length > 200) throw new Error("invalid_account_limit");
  return { gateway, key, ids, maxAccounts, enableReset: ctx.config.enableReset !== false };
}
export function errorCode(error) {
  const allowed = ["invalid_gateway", "http_requires_ip_port", "missing_key", "invalid_account", "invalid_account_limit", "auth", "permission", "not_found", "rate_limited", "network", "invalid_response", "too_large", "scope", "unsupported", "no_credits", "reset_disabled", "confirmation_expired", "invalid_operation", "pending_reset"];
  return allowed.includes(error?.message) ? error.message : /^http_[0-9]{3}$/.test(error?.message ?? "") ? error.message : "network";
}
export function clientFor(ctx, config) {
  return async function request(method, path, body, headers = {}) {
    let response;
    try {
      response = await ctx.fetch(config.gateway + "/api/v1/admin" + path, {
        method, headers: { "x-api-key": config.key, "Accept": "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new Error("network"); }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(({ 401: "auth", 403: "permission", 404: "not_found", 429: "rate_limited" })[response.status] ?? `http_${response.status}`);
    }
    let envelope;
    try { envelope = JSON.parse(response.body); } catch { throw new Error("invalid_response"); }
    if (envelope?.code !== 0 || !envelope.data || typeof envelope.data !== "object") throw new Error("invalid_response");
    return envelope.data;
  };
}
export async function mapLimited(values, limit, visit) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) { const index = next++; await visit(values[index], index); }
  });
  await Promise.all(workers);
}
export async function loadAccounts(request, config) {
  const rows = [];
  if (config.ids.length) {
    await mapLimited(config.ids, 4, async id => {
      const account = accountSummary(await request("GET", `/accounts/${id}`));
      rows.push(account);
    });
    return { rows: rows.sort((a, b) => a.id - b.id), truncated: false };
  }
  for (let page = 1; page <= 50; page++) {
    const result = await request("GET", `/accounts?page=${page}&page_size=100`);
    if (!Array.isArray(result.items) || !Number.isSafeInteger(result.pages) || result.pages < 0) throw new Error("invalid_response");
    for (const raw of result.items) {
      if (!["openai", "anthropic"].includes(raw.platform) || !["oauth", "setup-token"].includes(raw.type)) continue;
      if (rows.some(row => row.id === raw.id)) continue;
      if (rows.length >= config.maxAccounts) return { rows, truncated: true };
      rows.push(accountSummary(raw));
    }
    if (page >= result.pages) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}
