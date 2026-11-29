// Shared projections contain display data only, never upstream credentials.
export const SNAPSHOT_KEY = "quota.snapshot.v1";
export const REFRESH_KEY = "quota.refresh-seconds.v1";
export const REFRESH_INTERVALS = [0, 5, 10, 30, 60];
export function refreshInterval(value) { return REFRESH_INTERVALS.includes(value) ? value : 60; }
export function gatewayURL(value) {
  let url = String(value ?? "").trim().replace(/\/+$/, "");
  if (!url.includes("://")) url = "http://" + url;
  if (!/^https?:\/\/(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::[0-9]+)?$/.test(url)) throw new Error("invalid_gateway");
  if (url.startsWith("http://") && !/^http:\/\/(?:\[[0-9a-fA-F:]+\]|(?:[0-9]{1,3}\.){3}[0-9]{1,3}):[0-9]+$/.test(url)) throw new Error("http_requires_ip_port");
  return url;
}
export function accountID(value) {
  if (!/^[1-9][0-9]*$/.test(String(value))) throw new Error("invalid_account");
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw new Error("invalid_account");
  return id;
}
export function isoTime(value) {
  if (value == null || value === 0 || value === "") return null;
  const ms = typeof value === "number" ? value * 1000 : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
export function windowStats(raw) {
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (!raw || typeof raw !== "object") return null;
  return { tokens: count(raw.tokens), requests: count(raw.requests) };
}
export function quotaWindow(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const known = raw.utilization_unknown !== true && typeof raw.utilization === "number" && Number.isFinite(raw.utilization) && raw.utilization >= 0;
  const reset = isoTime(raw.resets_at) ?? (Number.isFinite(raw.remaining_seconds) && raw.remaining_seconds > 0 ? new Date(now + raw.remaining_seconds * 1000).toISOString() : null);
  return { used: known ? raw.utilization : null, remaining: known ? Math.max(0, 100 - raw.utilization) : null, resetsAt: reset, stats: windowStats(raw.window_stats) };
}
export function usageWindows(data, now = Date.now()) {
  return { fiveHour: quotaWindow(data?.five_hour, now), sevenDay: quotaWindow(data?.seven_day, now) };
}
export function codexWindows(data, now = Date.now()) {
  const result = { fiveHour: null, sevenDay: null };
  for (const window of [data?.rate_limit?.primary_window, data?.rate_limit?.secondary_window]) {
    const key = window?.limit_window_seconds === 18000 ? "fiveHour" : window?.limit_window_seconds === 604800 ? "sevenDay" : null;
    if (key) result[key] = quotaWindow({ utilization: window.used_percent, resets_at: isoTime(window.reset_at), remaining_seconds: window.reset_after_seconds }, now);
  }
  return result;
}
export function accountSummary(raw) {
  const platform = String(raw?.platform ?? "");
  const type = String(raw?.type ?? "");
  const shadow = raw?.parent_account_id != null;
  return {
    id: accountID(raw?.id), name: String(raw?.name || `#${raw?.id}`).slice(0, 160),
    platform, type, status: String(raw?.status ?? ""),
    resetSupported: !shadow && type === "oauth" && ["openai", "anthropic"].includes(platform),
  };
}
export function resetSummary(platform, raw, now = Date.now()) {
  const source = platform === "openai" ? raw?.rate_limit_reset_credits : raw;
  const count = Number.isSafeInteger(source?.available_count) && source.available_count >= 0 ? source.available_count : null;
  const credits = Array.isArray(source?.credits) ? source.credits : [];
  return {
    count, canReset: count !== null && count > 0 && (platform === "openai" || (source?.eligible === true && credits.some(c => c.redeemable === true))),
    cooldownUntil: isoTime(source?.cooldown_until),
    expiresAt: credits.map(c => isoTime(c.expires_at)).filter(Boolean).sort()[0] ?? null,
    windows: platform === "anthropic" ? [...new Set(credits.filter(c => c.redeemable).flatMap(c => Array.isArray(c.clears) ? c.clears : []).filter(v => ["five_hour", "seven_day", "seven_day_overage_included"].includes(v)))] : [],
    checkedAt: new Date(now).toISOString(), error: null,
  };
}
export function remainingTone(window, threshold = 20) {
  return window?.remaining == null ? "unknown" : window.remaining <= 0 ? "danger" : window.remaining <= threshold ? "warning" : "healthy";
}
export function snapshotStale(snapshot, minutes = 10, now = Date.now()) {
  const at = Date.parse(snapshot?.updatedAt);
  return !Number.isFinite(at) || now - at > minutes * 60000;
}

// Match the dashboard's K/M/B display; unavailable statistics must not become zero.
export function compactCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  for (const [divisor, suffix] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]]) {
    if (value >= divisor) return (value / divisor).toFixed(1).replace(/\.0$/, "") + suffix;
  }
  return String(value);
}
