import { SNAPSHOT_KEY, REFRESH_KEY, REFRESH_INTERVALS, refreshInterval, compactCount, gatewayURL, remainingTone, snapshotStale } from "./format.js";

const $ = id => document.getElementById(id);
const copy = {
  zh: {
    details: "查看详情", refreshing: "正在刷新额度", resetsIn: value => `${value}后重置`, days: value => `${value} 天`, hours: value => `${value} 小时`, minutes: value => `${value} 分钟`,
    autoRefresh: "自动刷新", off: "关闭", seconds: value => `${value} 秒`, windowTokens: "窗口 token", requests: "请求", notProvided: "未提供", statsHint: "统计来自 Sub2API，仅包含经过该网关的调用。上游额度和窗口统计可能有缓存延迟。", saveFailed: "刷新间隔未能保存，本次选择仍然有效。", taskBusy: "已有查询或重置任务正在运行，稍后再试。",
    unconfigured: "尚未配置网关，请先打开插件设置。", title: "上游账号额度", refresh: "刷新额度", settings: "插件设置", search: "搜索账号名称或 ID", all: "全部平台", total: "账号", healthy: "额度充足", low: "额度偏低", unknown: "未知 / 查询异常",
    loading: "正在读取额度…", working: "正在查询上游，请稍候…", resetting: "正在提交重置并核查额度，请勿重复操作…", updated: "最近检查", empty: "暂无额度快照。请在插件设置填写网关和管理密钥，然后刷新。", noMatch: "没有匹配的账号。",
    stale: "部分数据已过期或查询失败，当前展示最近一次快照。", truncated: "已达到账号显示上限，可在插件设置调整或指定账号 ID。", remaining: "剩余", used: "已用", resetAt: "重置", unknownQuota: "未知", pendingWindow: "重置时间已到，等待上游更新", noTime: "未提供重置时间",
    credits: "重置次数", inspect: "查询次数", reset: "重置额度", disabled: "已关闭手动重置", ownerOnly: "仅 Owner 可刷新和重置；当前展示定时采集结果。", unsupported: "该账号不支持额度重置", cancel: "取消", confirm: "消耗 1 次并重置",
    confirmTitle: "重置账号额度", confirmCopy: name => `即将为「${name}」消耗 1 次上游重置次数，此操作不可撤销。`, confirmDetail: "实际恢复的窗口由上游决定，完成后会重新查询额度。", success: "重置完成，已重新查询额度。", unknownReset: "重置结果待核实，已阻止再次提交。请先到 Sub2API 查看额度和重置记录。", verify: "已在上游核实", verifyTitle: "确认上游操作结果", verifyCopy: "请确认已在 Sub2API 核实这笔操作。此操作仅解除插件的待核实状态，不会发送新的重置请求。", verifyConfirm: "已核实，解除锁定", cooldown: "冷却至", expires: "最早到期", windows: "可恢复窗口", noCredits: "暂无可用重置次数", failed: "操作未完成，请查看插件任务记录。", hostRequired: "需要安装支持页面任务调用的 AxonHub mini 宿主版本。", timeout: "请求未返回确定结果。任务可能仍在运行，请先读取最新状态，不要再次提交重置。", resolved: "已解除待核实状态。", staleCredits: "次数来自上次查询；重置前会再次核验。",
    errors: { gateway_changed: "网关设置已变化，请重新打开页面后操作。", auth: "上游管理密钥无效", permission: "上游密钥权限不足", network: "无法访问上游，请核对网关地址和插件网络授权", not_found: "账号或接口不存在", rate_limited: "上游请求过于频繁", invalid_response: "上游返回格式不符合预期", invalid_gateway: "网关地址格式错误", http_requires_ip_port: "HTTP 地址必须使用 IP:端口", missing_key: "请先填写管理密钥", invalid_account: "账号 ID 格式错误", invalid_account_limit: "账号上限或 ID 数量无效", scope: "账号不在配置范围内", unsupported: "账号不支持重置", no_credits: "暂无可用重置次数或尚未满足重置条件", reset_disabled: "手动重置已关闭", confirmation_expired: "确认已过期，请重新查询后确认", invalid_operation: "操作参数无效", pending_reset: "该账号有待核实的重置操作", usage_failed: "本次额度查询失败", refresh_failed: "重置后刷新失败，请重新查询", already_used: "该次重置已使用", not_limited: "尚未达到可重置条件", cooldown: "账号处于重置冷却中", ineligible: "账号不符合重置条件" },
  },
  en: {
    details: "View details", refreshing: "Refreshing quota", resetsIn: value => `Resets in ${value}`, days: value => `${value}d`, hours: value => `${value}h`, minutes: value => `${value}m`,
    autoRefresh: "Auto refresh", off: "Off", seconds: value => `${value}s`, windowTokens: "Window tokens", requests: "Requests", notProvided: "Not provided", statsHint: "Statistics cover calls recorded by Sub2API only. Quota and window statistics may be delayed by upstream caches.", saveFailed: "Could not save the refresh interval. Your selection still applies to this page.", taskBusy: "Another query or reset is running. Try again shortly.",
    unconfigured: "Gateway not configured. Open plugin settings first.", title: "Upstream account quota", refresh: "Refresh quota", settings: "Plugin settings", search: "Search account name or ID", all: "All platforms", total: "Accounts", healthy: "Healthy", low: "Low quota", unknown: "Unknown / unavailable",
    loading: "Loading quota…", working: "Querying the upstream gateway…", resetting: "Submitting reset and checking quota. Please do not repeat this action…", updated: "Last checked", empty: "No snapshot yet. Configure the gateway and admin key, then refresh.", noMatch: "No matching accounts.",
    stale: "Some data is stale or unavailable. Showing the last snapshot.", truncated: "Account display limit reached. Increase the limit or specify account IDs in settings.", remaining: "remaining", used: "used", resetAt: "Resets", unknownQuota: "Unknown", pendingWindow: "Reset is due; awaiting upstream data", noTime: "No reset time provided",
    credits: "Reset credits", inspect: "Check credits", reset: "Reset quota", disabled: "Manual resets disabled", ownerOnly: "Only Owners can refresh or reset. Scheduled snapshots remain visible.", unsupported: "Reset unavailable for this account", cancel: "Cancel", confirm: "Use 1 credit and reset",
    confirmTitle: "Reset account quota", confirmCopy: name => `Use one upstream reset credit for “${name}”? This cannot be undone.`, confirmDetail: "The upstream service decides which windows reset. Quota will be queried afterwards.", success: "Reset completed; quota queried again.", unknownReset: "Reset outcome is uncertain. Further resets are blocked. Check quota and reset records in Sub2API first.", verify: "Verified in Sub2API", verifyTitle: "Confirm upstream verification", verifyCopy: "Confirm you have checked this operation in Sub2API. This only clears the pending state; it does not send another reset.", verifyConfirm: "Verified, unlock", cooldown: "Cooldown until", expires: "Earliest expiry", windows: "Reset windows", noCredits: "No available reset credits", failed: "Operation did not complete. Check plugin task history.", hostRequired: "Install the AxonHub mini host with plugin page task support.", timeout: "No confirmed response. The task may still be running. Check the latest state before another reset.", resolved: "Pending state cleared.", staleCredits: "Cached credit count; eligibility is checked again before resetting.",
    errors: { gateway_changed: "Gateway settings changed. Reopen this page before continuing.", auth: "Invalid upstream admin key", permission: "Upstream key lacks permission", network: "Gateway unavailable; check its address and plugin network grants", not_found: "Account or endpoint not found", rate_limited: "Upstream rate limited", invalid_response: "Unexpected upstream response", invalid_gateway: "Invalid gateway address", http_requires_ip_port: "HTTP requires a literal IP and explicit port", missing_key: "Configure an admin key first", invalid_account: "Invalid account ID", invalid_account_limit: "Invalid account limit or ID count", scope: "Account outside configured scope", unsupported: "Reset unsupported", no_credits: "No usable reset credit or reset conditions unmet", reset_disabled: "Manual resets disabled", confirmation_expired: "Confirmation expired; check again", invalid_operation: "Invalid operation", pending_reset: "An earlier reset needs verification", usage_failed: "Quota query failed", refresh_failed: "Post-reset refresh failed; check again", already_used: "Reset already used", not_limited: "Reset conditions not met", cooldown: "Reset is cooling down", ineligible: "Account is ineligible" },
  },
};
let init, text, snapshot = null, busy = false, stopped = false, pollTimer, intervalSeconds = 60, initializing = true;
let preferenceSave = Promise.resolve();
let activeDetail = null, detailId = 0;
const language = () => init?.locale?.startsWith("zh") ? "zh-CN" : "en-US";
function el(tag, cls, content) {
  const node = document.createElement(tag); if (cls) node.className = cls; if (content != null) node.textContent = content; return node;
}
function configuredGateway() { try { return gatewayURL(init?.config?.gateway); } catch { return null; } }
function canRefresh() { return !!init?.canRunTasks && !!configuredGateway() && typeof axonhub.runTask === "function"; }
function count(value) { return Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString(language()) : text.notProvided; }
function date(value) { return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(language(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—"; }
function message(code) { return text.errors[code] ?? (String(code).startsWith("http_") ? `HTTP ${code.slice(5)}` : text.failed); }
function status(value = "", error = false) { $("status").textContent = value; $("status").dataset.error = String(error); }
function id() { return "op_" + Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join(""); }
function duration(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  if (minutes >= 1440) return [text.days(Math.floor(minutes / 1440)), minutes % 1440 >= 60 ? text.hours(Math.floor(minutes % 1440 / 60)) : ""].filter(Boolean).join(" ");
  if (minutes >= 60) return [text.hours(Math.floor(minutes / 60)), minutes % 60 ? text.minutes(minutes % 60) : ""].filter(Boolean).join(" ");
  return text.minutes(minutes);
}
function icon(name) {
  const paths = {
    accounts: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M16 3a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
    healthy: "M22 11.08V12a10 10 0 1 1-5.93-9.14 M22 4 12 14.01l-3-3",
    low: "M10.3 3.9 1.8 18.1A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.9L13.7 3.9a2 2 0 0 0-3.4 0 M12 9v4 M12 17h.01",
    unknown: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3 M12 17h.01",
    info: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 11v6 M12 7h.01",
    clock: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M12 6v6l4 2",
    refresh: "M3 12a9 9 0 0 1 15.4-6.4L21 8 M21 3v5h-5 M21 12a9 9 0 0 1-15.4 6.4L3 16 M3 21v-5h5",
  };
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false", class: "icon" })) node.setAttribute(key, value);
  const path = document.createElementNS(node.namespaceURI, "path"); path.setAttribute("d", paths[name]); node.append(path);
  return node;
}
function closeDetail() { activeDetail?.close(); activeDetail = null; }
function reveal(content, description, label) {
  const wrapper = el("span", "detail");
  const trigger = el("button", "detail-trigger"); trigger.type = "button"; trigger.append(content);
  const panel = el("span", "detail-panel", description); panel.id = `quota-detail-${++detailId}`; panel.hidden = true; panel.setAttribute("role", "tooltip");
  trigger.setAttribute("aria-label", label + " · " + text.details);
  trigger.setAttribute("aria-describedby", panel.id); trigger.setAttribute("aria-expanded", "false");
  let pinned = false;
  const close = () => { panel.hidden = true; pinned = false; trigger.setAttribute("aria-expanded", "false"); };
  const show = () => {
    if (activeDetail?.trigger !== trigger) closeDetail();
    activeDetail = { trigger, wrapper, close }; panel.hidden = false; trigger.setAttribute("aria-expanded", "true");
    panel.style.transform = "";
    const bounds = panel.getBoundingClientRect(), edge = document.documentElement.clientWidth - 8;
    const shift = bounds.left < 8 ? 8 - bounds.left : bounds.right > edge ? edge - bounds.right : 0;
    if (shift) panel.style.transform = `translateX(${shift}px)`;
  };
  wrapper.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") show(); });
  wrapper.addEventListener("pointerleave", () => { if (!pinned && document.activeElement !== trigger) close(); });
  trigger.addEventListener("focus", show);
  trigger.addEventListener("blur", () => { if (!pinned) close(); });
  trigger.addEventListener("click", () => { if (pinned) close(); else { show(); pinned = true; } });
  trigger.addEventListener("keydown", event => { if (event.key === "Escape") { closeDetail(); event.stopPropagation(); } });
  wrapper.append(trigger, panel);
  return wrapper;
}
function metric(label, value) {
  const node = el("div", "metric"); node.append(el("span", "metric-label", label));
  const compact = compactCount(value);
  if (compact === null) node.append(el("span", "metric-missing", text.notProvided));
  else {
    const display = el("span", "metric-value", compact); display.append(icon("info"));
    node.append(reveal(display, `${label} · ${count(value)}`, `${label}: ${count(value)}`));
  }
  return node;
}
function windowView(label, window) {
  const node = el("div", "quota " + remainingTone(window, init.config.warningPercent ?? 20));
  const heading = el("div", "quota-label");
  const value = el("span", "value");
  if (window?.remaining == null) value.append(el("span", "value-unknown", text.unknownQuota));
  else value.append(el("strong", "", window.remaining.toFixed(1)), el("span", "value-unit", "%"), el("span", "value-label", text.remaining));
  heading.append(el("strong", "window-label", label), value);
  const track = el("div", "track");
  if (window?.remaining != null) { const fill = el("div", "fill"); fill.style.width = `${Math.min(100, Math.max(0, window.remaining))}%`; track.append(fill); track.setAttribute("role", "progressbar"); track.setAttribute("aria-label", label + " " + text.remaining); track.setAttribute("aria-valuenow", window.remaining); track.setAttribute("aria-valuemin", "0"); track.setAttribute("aria-valuemax", "100"); }
  const until = Date.parse(window?.resetsAt) - Date.now();
  const reset = el("div", "reset-time");
  if (Number.isFinite(until)) {
    const display = el("span", "reset-label"); display.append(icon("clock"), el("span", "", until > 0 ? text.resetsIn(duration(until)) : text.pendingWindow));
    reset.append(reveal(display, `${text.resetAt} · ${date(window.resetsAt)}`, label + " " + text.resetAt));
  } else reset.append(el("span", "", text.noTime));
  const stats = el("div", "window-stats");
  stats.append(metric(text.windowTokens, window?.stats?.tokens), metric(text.requests, window?.stats?.requests));
  node.append(heading, track, reset, stats);
  return node;
}
function loadingCards() {
  $("summary").replaceChildren(...Array.from({ length: 4 }, () => {
    const card = el("div", "stat"); card.setAttribute("aria-hidden", "true"); card.append(el("span", "skeleton skeleton-label"), el("span", "skeleton skeleton-value")); return card;
  }));
  $("accounts").replaceChildren(...Array.from({ length: 3 }, () => {
    const card = el("article", "card skeleton-card"); card.setAttribute("aria-hidden", "true");
    card.append(el("div", "skeleton skeleton-label"));
    for (let index = 0; index < 2; index++) {
      const window = el("div", "quota"); window.append(el("div", "skeleton skeleton-value"), el("div", "skeleton skeleton-track"), el("div", "skeleton skeleton-label"), el("div", "skeleton skeleton-stats")); card.append(window);
    }
    return card;
  }));
  $("accounts").setAttribute("aria-busy", "true");
}
function button(label, action, disabled = false) {
  const node = el("button", "", label); node.type = "button"; node.disabled = busy || disabled;
  node.addEventListener("click", () => { Promise.resolve().then(action).catch(error => status(error.message || text.failed, true)); });
  return node;
}
function card(row) {
  const node = el("article", "card");
  const heading = el("div", "card-heading");
  const identity = el("div", "identity"); identity.append(el("h2", "", row.name), el("span", "muted", `#${row.id} · ${row.type}`));
  heading.append(identity, el("span", "tag", row.platform === "openai" ? "Codex" : row.platform === "anthropic" ? "Claude" : row.platform));
  node.append(heading, windowView("5h", row.fiveHour), windowView("7day", row.sevenDay));
  const footer = el("div", "card-footer");
  footer.append(el("span", "credit", `${text.credits} · ${row.reset?.count ?? "—"}`));
  const actions = el("div", "tools");
  actions.append(button(text.inspect, () => perform({ action: "inspect", accountId: row.id }), !init.canRunTasks || !row.resetSupported));
  actions.append(button(text.reset, () => confirmReset(row.id), !init.canRunTasks || init.config.enableReset === false || !row.resetSupported || !!row.resetPending));
  footer.append(actions); node.append(footer);
  if (!row.resetSupported) node.append(el("p", "card-note", text.unsupported));
  if (row.reset?.cooldownUntil) node.append(el("p", "card-note", text.cooldown + " " + date(row.reset.cooldownUntil)));
  if (row.reset?.expiresAt) node.append(el("p", "card-note", text.expires + " " + date(row.reset.expiresAt)));
  if (row.reset?.windows?.length) node.append(el("p", "card-note", text.windows + " · " + row.reset.windows.map(w => w === "five_hour" ? "5h" : w === "seven_day" ? "7day" : "7day overage").join(" / ")));
  if (row.checkedAt ?? row.updatedAt) node.append(el("p", "card-note", text.updated + " " + date(row.checkedAt ?? row.updatedAt)));
  if (row.error || row.reset?.error) node.append(el("p", "card-note error", message(row.error || row.reset.error)));
  else if (row.reset?.checkedAt) node.append(el("p", "card-note", text.staleCredits));
  if (row.resetPending) {
    node.append(el("p", "card-note error", text.unknownReset));
    if (init.canRunTasks) node.append(button(text.verify, () => verify(row)));
  }
  return node;
}
function render() {
  const rows = snapshot?.accounts ?? [];
  const threshold = init.config.warningPercent ?? 20;
  const low = rows.filter(row => !row.error && [row.fiveHour, row.sevenDay].every(w => w?.remaining != null) && [row.fiveHour, row.sevenDay].some(w => w.remaining <= threshold)).length;
  const unknown = rows.filter(row => row.error || [row.fiveHour, row.sevenDay].some(w => w?.remaining == null)).length;
  const healthy = rows.filter(row => !row.error && [row.fiveHour, row.sevenDay].every(w => w?.remaining != null && w.remaining > threshold)).length;
  $("summary").replaceChildren(...[[text.total, rows.length, "accounts"], [text.healthy, healthy, "healthy"], [text.low, low, "low"], [text.unknown, unknown, "unknown"]].map(([label, value, tone]) => {
    const node = el("div", "stat " + (tone === "accounts" ? "total" : tone)), heading = el("div", "stat-heading"), badge = el("span", "stat-icon");
    badge.append(icon(tone)); heading.append(badge, el("span", "", label)); node.append(heading, el("strong", "", count(value))); return node;
  }));
  const query = $("search").value.trim().toLowerCase();
  const filtered = rows.filter(row => (row.name.toLowerCase().includes(query) || String(row.id).includes(query)) && ($("platform").value === "all" || row.platform === $("platform").value));
  closeDetail();
  $("accounts").replaceChildren(...filtered.map(card));
  $("accounts").setAttribute("aria-busy", String(busy));
  $("empty").hidden = filtered.length > 0;
  $("empty").textContent = rows.length ? text.noMatch : text.empty;
  $("updated").textContent = (snapshot?.checkedAt ?? snapshot?.updatedAt) ? text.updated + " " + date(snapshot.checkedAt ?? snapshot.updatedAt) : "";
  const notes = [];
  if (!init.canRunTasks) notes.push(text.ownerOnly);
  if (snapshot?.error) notes.push(message(snapshot.error));
  if (rows.length && (snapshotStale(snapshot, init.config.staleMinutes ?? 10) || rows.some(row => row.error || snapshotStale(row, init.config.staleMinutes ?? 10)))) notes.push(text.stale);
  if (snapshot?.truncated) notes.push(text.truncated);
  $("notice").textContent = notes.join(" "); $("notice").hidden = !notes.length;
  $("refresh").disabled = busy || !canRefresh();
  $("refresh").setAttribute("aria-busy", String(busy));
  $("refresh").setAttribute("aria-label", busy ? text.refreshing : text.refresh);
  $("auto-refresh").disabled = !configuredGateway();
}
async function load(withPreference = false) {
  const gateway = configuredGateway();
  if (!gateway) { snapshot = null; render(); return null; }
  const result = await axonhub.graphql(`query { snapshot: pluginKV(key: "${SNAPSHOT_KEY}") { value } action: pluginKV(key: "quota.action.v1") { value } ${withPreference ? `preference: pluginKV(key: "${REFRESH_KEY}") { value }` : ""} }`);
  if (result.errors?.length) throw new Error(text.failed);
  if (withPreference) {
    try { intervalSeconds = refreshInterval(JSON.parse(result.data?.preference?.value ?? "60")); } catch { intervalSeconds = 60; }
    $("auto-refresh").value = String(intervalSeconds);
  }
  const value = result.data?.snapshot?.value;
  const next = value ? JSON.parse(value) : null;
  snapshot = next?.version === 1 && next.gateway === gateway ? next : null;
  render();
  return result.data?.action?.value ? JSON.parse(result.data.action.value) : null;
}
async function perform(input) {
  if (busy || stopped) return false;
  if (typeof axonhub.runTask !== "function") { status(text.hostRequired, true); return false; }
  clearTimeout(pollTimer);
  busy = true; render(); status(input.action === "reset" ? text.resetting : input.action === "refresh" ? "" : text.working);
  const requestId = id();
  try {
    const result = await axonhub.runTask("sync", { ...input, gateway: configuredGateway(), requestId });
    const action = await load();
    if (action?.requestId === requestId && action.status === "failed") throw new Error(message(action.error));
    if (result?.status !== "succeeded" || action?.requestId !== requestId) throw new Error(text.timeout);
    status(); return true;
  } catch (error) {
    status(error.code === "INVALID_STATE" ? text.taskBusy : error.code ? text.timeout : error.message, true);
    try { await load(); } catch { /* Keep the last snapshot and the operation error. */ }
    return false;
  } finally { busy = false; render(); schedulePoll(); }
}
function confirm(title, body, detail, label) {
  $("confirm-title").textContent = title; $("confirm-copy").textContent = body; $("confirm-detail").textContent = detail; $("confirm-button").textContent = label;
  const dialog = $("confirm"); dialog.returnValue = "cancel"; clearTimeout(pollTimer);
  return new Promise(resolve => { dialog.addEventListener("close", () => { resolve(dialog.returnValue === "confirm"); schedulePoll(); }, { once: true }); dialog.showModal(); $("cancel").focus(); });
}
async function confirmReset(accountId) {
  if (!await perform({ action: "inspect", accountId })) return;
  const row = snapshot?.accounts.find(item => item.id === accountId);
  if (!row || row.resetPending) { status(text.unknownReset, true); return; }
  if (!row.reset?.canReset) { status(row.reset?.error ? message(row.reset.error) : text.noCredits, true); return; }
  if (!await confirm(text.confirmTitle, text.confirmCopy(row.name), `${text.credits}: ${row.reset.count}. ${text.confirmDetail}`, text.confirm)) return;
  if (!await perform({ action: "reset", accountId, operationId: id(), confirmedAt: Date.now() })) return;
  const fresh = snapshot?.accounts.find(item => item.id === accountId);
  const outcome = fresh?.lastReset?.status;
  status(outcome === "succeeded" ? text.success : outcome && outcome !== "unknown" ? message(outcome) : text.unknownReset, outcome !== "succeeded");
}
async function verify(row) {
  if (!await confirm(text.verifyTitle, text.verifyCopy, row.name + " · " + date(row.resetPending.startedAt), text.verifyConfirm)) return;
  if (await perform({ action: "resolve", accountId: row.id, operationId: row.resetPending.operationId, verified: true, confirmedAt: Date.now() })) status(text.resolved);
}
function schedulePoll() {
  clearTimeout(pollTimer);
  if (stopped || document.hidden || busy || $("confirm").open || !configuredGateway() || intervalSeconds === 0) return;
  pollTimer = setTimeout(poll, intervalSeconds * 1000);
}
async function poll() {
  if (stopped || document.hidden || busy || $("confirm").open) return;
  if (canRefresh()) await perform({ action: "refresh" });
  else {
    busy = true;
    try { await load(); } catch { status(text.failed, true); }
    finally { busy = false; render(); schedulePoll(); }
  }
}
function saveInterval() {
  intervalSeconds = refreshInterval(Number($("auto-refresh").value));
  schedulePoll();
  if (!init.canWriteKV || !init.canRunTasks) return;
  const value = JSON.stringify(intervalSeconds);
  // Plugin frames have an opaque origin; use the host KV instead of browser storage.
  preferenceSave = preferenceSave.then(async () => {
    const result = await axonhub.graphql(`mutation($value: String!) { setPluginKV(key: "${REFRESH_KEY}", value: $value) { key } }`, { value });
    if (result.errors?.length) throw new Error(text.saveFailed);
  }).catch(() => { if (!stopped) status(text.saveFailed, true); });
}

try {
  init = await axonhub.ready(); text = init.locale.startsWith("zh") ? copy.zh : copy.en;
  document.documentElement.lang = language();
  axonhub.onTheme(({ theme }) => { document.documentElement.dataset.theme = theme; });
  for (const key of ["title", "refresh", "settings", "cancel"]) $(key).textContent = text[key];
  $("refresh").prepend(icon("refresh"));
  document.addEventListener("pointerdown", event => { if (activeDetail && !activeDetail.wrapper.contains(event.target)) closeDetail(); });
  $("auto-refresh-label").textContent = text.autoRefresh;
  $("auto-refresh").replaceChildren(...REFRESH_INTERVALS.map(value => { const option = el("option", "", value ? text.seconds(value) : text.off); option.value = value; return option; }));
  $("auto-refresh").value = String(intervalSeconds);
  $("auto-refresh").addEventListener("change", saveInterval);
  $("stats-hint").textContent = text.statsHint;
  $("search").placeholder = text.search; $("search").setAttribute("aria-label", text.search);
  $("platform").options[0].textContent = text.all; $("platform").setAttribute("aria-label", text.all);
  $("gateway").textContent = configuredGateway() ?? text.unconfigured;
  $("settings").addEventListener("click", () => axonhub.navigate("/plugins").catch(() => status(text.failed, true)));
  $("refresh").addEventListener("click", () => perform({ action: "refresh" }));
  $("search").addEventListener("input", render); $("platform").addEventListener("change", render);
  window.addEventListener("pagehide", () => { stopped = true; clearTimeout(pollTimer); }, { once: true });
  document.addEventListener("visibilitychange", () => {
    clearTimeout(pollTimer);
    if (!initializing && !document.hidden && intervalSeconds > 0) void poll();
  });
  busy = true; status(text.loading); loadingCards();
  try { await load(true); status(); } catch { status(text.failed, true); }
  finally { busy = false; initializing = false; render(); }
  if (canRefresh() && !document.hidden) await perform({ action: "refresh" });
  else schedulePoll();
} catch (error) { $("status").textContent = text ? message(error.message) : "Plugin initialization failed"; $("status").dataset.error = "true"; }
