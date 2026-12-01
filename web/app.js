/**
 * 零号热搜（ZoneHot）· 前端逻辑
 * 文号：【ZONE O2026 第13号】 规格：TECH 第 11 节 · WBS T8.1-T8.6
 *
 * 零构建：原生 ES Module + 原生 CSS，直接跑在 GitHub Pages；
 * Chart.js 只在第一次打开条目详情时按需加载（CDN 依次回退）。
 *
 * 页面结构：
 *   顶部：品牌 / 日期（默认北京时间今天）/ 轮次 / 数据更新时间
 *   标签：综合榜（默认）→ 13 个平台 → 全部平台
 *   综合榜：排名 + 标题 + 平台角标 + 综合分 + 涨跌；点击弹详情与趋势
 *   平台榜：排名 + 标题 + 热度值 + 涨跌
 *   全部平台：桌面多列、手机单列
 */

/* ============================================================================
 * ★★★★★ 需要改动的地方只有下面这一行：后端 API 地址（结尾不要带斜杠 /）★★★★★
 *   现在（Worker 默认域名）：https://zonehot-api.<你的子域>.workers.dev
 *   绑定自定义域名后：      https://api.zonehot.top
 * ========================================================================== */
export const API_BASE = "https://api.zonehot.top";

/**
 * 版本号（锁定）
 * ---------------------------------------------------------------------------
 * 当前版本：v1.0.1（2026-12-01）
 * 规则：除非用户在指令中明确要求升级版本号，否则禁止修改这个值。
 *      页面上所有版本展示（页脚、设置页）都从这里注入，不要在 HTML 里另写一份。
 */
export const APP_VERSION = "v1.0.1";

/** 13 个平台（顺序与 PRD 第 3 节一致；code 必须与 D1 platforms.code 相同） */
export const PLATFORMS = [
  { code: "weibo", name: "微博" },
  { code: "douyin", name: "抖音" },
  { code: "baidu", name: "百度" },
  { code: "zhihu", name: "知乎" },
  { code: "bilibili", name: "B站" },
  { code: "toutiao", name: "今日头条" },
  { code: "tieba", name: "百度贴吧" },
  { code: "newsqq", name: "腾讯新闻" },
  { code: "netease", name: "网易新闻" },
  { code: "sina", name: "新浪新闻" },
  { code: "thepaper", name: "澎湃新闻" },
  { code: "kuaishou", name: "快手" },
  { code: "hupu", name: "虎扑" },
];

const PLATFORM_NAMES = new Map(PLATFORMS.map((item) => [item.code, item.name]));

const TABS = [
  { id: "combined", label: "综合榜" },
  ...PLATFORMS.map((platform) => ({ id: platform.code, label: platform.name })),
  { id: "all", label: "全部平台" },
];

const CHART_SOURCES = [
  "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js",
  "https://unpkg.com/chart.js@4.4.1/dist/chart.umd.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js",
];

const state = {
  dates: [],       // [{ date, batches: [...] }]
  date: "",        // YYMMDD
  batch: "latest", // latest | round_key
  tab: "combined",
  board: null,
};

let ui = null;
let chart = null;
let chartLoader = null;

const modalCtx = {
  id: null,
  key: null,
  days: 7,
  dimension: "combined",
  event: null,
  trend: null,
  lastFocus: null,
};

const itemCtx = { lastFocus: null };
const settingsCtx = { lastFocus: null };

// ---------------------------------------------------------------------------
// 小工具（导出是为了本地跑单测，浏览器里不影响）
// ---------------------------------------------------------------------------
export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

export function safeUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  try {
    const base = typeof location !== "undefined" ? location.href : "https://example.com/";
    const url = new URL(text, base);
    return /^https?:$/.test(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

export function fmtHot(value) {
  if (value === null || value === undefined || value === "") return "";
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  if (number >= 1e8) return (number / 1e8).toFixed(1).replace(/\.0$/, "") + "亿";
  if (number >= 1e4) return (number / 1e4).toFixed(1).replace(/\.0$/, "") + "万";
  return String(number);
}

export function fmtScore(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(2) : "—";
}

export function fmtTime(iso) {
  if (!iso) return "—";
  return String(iso).slice(0, 16).replace("T", " ");
}

function fmtShort(iso) {
  if (!iso) return "";
  return `${String(iso).slice(5, 10)} ${String(iso).slice(11, 16)}`;
}

export function todayISO() {
  // 一律按北京时间取「今天」，不依赖访问者时区
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function todayYYMMDD() {
  return toYYMMDD(todayISO());
}

export function toYYMMDD(iso) {
  return String(iso).replace(/-/g, "").slice(2);
}

export function fromYYMMDD(value) {
  return `20${value.slice(0, 2)}-${value.slice(2, 4)}-${value.slice(4, 6)}`;
}

export function roundLabel(roundKey) {
  const hour = String(roundKey).slice(6, 8);
  return `${hour}:00 轮`;
}

export function rankClass(rank) {
  return rank <= 3 ? ` is-top is-top-${rank}` : "";
}

export function renderChange(change) {
  if (change === null || change === undefined) {
    return '<span class="change is-new" title="上一轮未上榜">新</span>';
  }
  if (change > 0) return `<span class="change is-up" title="较上一轮上升 ${change} 位">↑${change}</span>`;
  if (change < 0) return `<span class="change is-down" title="较上一轮下降 ${-change} 位">↓${-change}</span>`;
  return '<span class="change is-flat" title="与上一轮持平">—</span>';
}

function platformName(code) {
  return PLATFORM_NAMES.get(code) || code;
}

function setBusy(busy) {
  ui.view.setAttribute("aria-busy", busy ? "true" : "false");
}

// ---------------------------------------------------------------------------
// 弹层基础（事件详情 / 单平台详情 / 设置 共用一个滚动锁）
// ---------------------------------------------------------------------------
function updateBodyLock() {
  const anyOpen = !ui.modal.hidden || !ui.itemModal.hidden || !ui.settings.hidden;
  document.body.classList.toggle("modal-open", anyOpen);
}

function showOverlay(element) {
  element.hidden = false;
  updateBodyLock();
}

function hideOverlay(element) {
  element.hidden = true;
  updateBodyLock();
}

// ---------------------------------------------------------------------------
// 数据请求
// ---------------------------------------------------------------------------
async function api(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(API_BASE + path, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
      // 只读公开接口，不带任何凭据
      credentials: "omit",
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = payload && payload.message ? payload.message : `HTTP ${response.status}`;
      throw new Error(detail);
    }
    return payload;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("请求超时，请检查网络或 API 地址");
    if (error.name === "TypeError") throw new Error("无法连接数据服务（可能是 API 地址或 CORS 配置问题）");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
async function boot() {
  ui = {
    tabs: document.getElementById("tabs"),
    view: document.getElementById("view"),
    datePicker: document.getElementById("datePicker"),
    roundWrap: document.getElementById("roundWrap"),
    roundSelect: document.getElementById("roundSelect"),
    updateTime: document.getElementById("updateTime"),
    modal: document.getElementById("modal"),
    modalBody: document.getElementById("modalBody"),
    modalClose: document.getElementById("modalClose"),
    itemModal: document.getElementById("itemModal"),
    itemBody: document.getElementById("itemBody"),
    itemClose: document.getElementById("itemClose"),
    settings: document.getElementById("settings"),
    settingsBtn: document.getElementById("settingsBtn"),
    settingsClose: document.getElementById("settingsClose"),
  };

  applyVersion();
  ui.datePicker.max = todayISO();
  buildTabs();
  bindEvents();
  await refreshDates();
}

/** 把锁定版本号写到页面上所有带 data-app-version 的位置 */
function applyVersion() {
  for (const node of document.querySelectorAll("[data-app-version]")) {
    node.textContent = APP_VERSION;
  }
}

function buildTabs() {
  ui.tabs.innerHTML = TABS.map((tab) => {
    const active = tab.id === state.tab;
    return `<button type="button" class="tab${active ? " is-active" : ""}" data-tab="${esc(tab.id)}"
      role="tab" aria-selected="${active}">${esc(tab.label)}</button>`;
  }).join("");
}

function bindEvents() {
  ui.tabs.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tab]");
    if (button) selectTab(button.dataset.tab);
  });

  ui.datePicker.addEventListener("change", () => {
    if (!ui.datePicker.value) return;
    selectDate(toYYMMDD(ui.datePicker.value));
  });

  ui.roundSelect.addEventListener("change", () => {
    state.batch = ui.roundSelect.value || "latest";
    loadBoard();
  });

  ui.view.addEventListener("click", (event) => {
    const retry = event.target.closest("[data-retry]");
    if (retry) {
      if (state.dates.length) loadBoard();
      else refreshDates();
      return;
    }
    const goto = event.target.closest("[data-goto-platform]");
    if (goto) {
      selectTab(goto.dataset.gotoPlatform);
      return;
    }
    const eventRow = event.target.closest("[data-event-id]");
    if (eventRow) {
      openEvent(eventRow.dataset.eventId, eventRow.dataset.eventKey);
      return;
    }
    const itemRow = event.target.closest("[data-item-index]");
    if (itemRow) openItem(Number(itemRow.dataset.itemIndex));
  });

  ui.view.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const eventRow = event.target.closest("[data-event-id]");
    if (eventRow) {
      event.preventDefault();
      openEvent(eventRow.dataset.eventId, eventRow.dataset.eventKey);
      return;
    }
    const itemRow = event.target.closest("[data-item-index]");
    if (itemRow) {
      event.preventDefault();
      openItem(Number(itemRow.dataset.itemIndex));
    }
  });

  // 综合榜详情
  ui.modalClose.addEventListener("click", closeModal);
  ui.modal.addEventListener("click", (event) => {
    if (event.target.dataset.close) closeModal();
  });
  ui.modalBody.addEventListener("click", (event) => {
    const button = event.target.closest("[data-days]");
    if (button) changeDays(Number(button.dataset.days));
  });
  ui.modalBody.addEventListener("change", (event) => {
    if (event.target.id === "dimSelect") {
      modalCtx.dimension = event.target.value;
      drawTrend();
    }
  });

  // 单平台详情
  ui.itemClose.addEventListener("click", closeItem);
  ui.itemModal.addEventListener("click", (event) => {
    if (event.target.dataset.itemClose) closeItem();
  });

  // 设置
  ui.settingsBtn.addEventListener("click", openSettings);
  ui.settingsClose.addEventListener("click", closeSettings);
  ui.settings.addEventListener("click", (event) => {
    if (event.target.dataset.settingsClose) closeSettings();
  });

  // Esc：按打开顺序逐层关闭
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!ui.itemModal.hidden) {
      closeItem();
      return;
    }
    if (!ui.settings.hidden) {
      closeSettings();
      return;
    }
    if (!ui.modal.hidden) closeModal();
  });
}

// ---------------------------------------------------------------------------
// 日期与轮次
// ---------------------------------------------------------------------------
async function refreshDates() {
  try {
    const data = await api("/api/dates");
    state.dates = Array.isArray(data.dates) ? data.dates : [];
    if (!state.dates.length) {
      ui.updateTime.textContent = "暂无数据";
      renderEmpty("还没有采集数据。系统每 2 小时跑一轮，稍后再来看看。");
      return;
    }
    const today = todayYYMMDD();
    const hasToday = state.dates.some((day) => day.date === today);
    // 今天还没数据时退回最近有数据的一天，避免一进来就是空页
    await selectDate(hasToday ? today : state.dates[0].date);
  } catch (error) {
    renderFatal(error);
  }
}

async function selectDate(date) {
  state.date = date;
  state.batch = "latest";
  ui.datePicker.value = fromYYMMDD(date);
  fillRoundSelect(null);
  await loadBoard();
}

function fillRoundSelect(currentRoundKey) {
  const day = state.dates.find((item) => item.date === state.date);
  const batches = day ? day.batches || [] : [];
  if (batches.length <= 1) {
    ui.roundWrap.hidden = true;
    return;
  }
  ui.roundWrap.hidden = false;
  ui.roundSelect.innerHTML = batches
    .map((batch) => `<option value="${esc(batch.round_key)}">${esc(roundLabel(batch.round_key))}</option>`)
    .join("");
  if (currentRoundKey) ui.roundSelect.value = currentRoundKey;
}

function selectTab(tab) {
  state.tab = tab;
  for (const button of ui.tabs.querySelectorAll("[data-tab]")) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  }
  loadBoard();
}

// ---------------------------------------------------------------------------
// 榜单加载与渲染
// ---------------------------------------------------------------------------
async function loadBoard() {
  const params = new URLSearchParams({
    date: state.date,
    batch: state.batch,
    platform: state.tab,
  });
  renderSkeleton();
  setBusy(true);
  try {
    const data = await api(`/api/board?${params.toString()}`);
    state.board = data;
    ui.updateTime.textContent = `数据更新于 ${fmtTime(data.batch && data.batch.collected_at)}`;
    fillRoundSelect(data.batch ? data.batch.round_key : null);
    renderBoard(data);
  } catch (error) {
    ui.updateTime.textContent = "数据加载失败";
    renderError(error);
  } finally {
    setBusy(false);
  }
}

function renderBoard(data) {
  if (state.tab === "combined") renderCombined(data.items || []);
  else if (state.tab === "all") renderAll(data.platforms || []);
  else renderPlatform(data.items || [], state.tab);
}

function renderCombined(items) {
  if (!items.length) {
    renderEmpty("这一轮没有合并出事件（可能是本轮所有平台都失败了）。");
    return;
  }
  ui.view.innerHTML = `<ol class="rank-list">${items.map(combinedRow).join("")}</ol>`;
}

function combinedRow(item) {
  const badges = (item.badges || [])
    .map((badge) => `<span class="badge">${esc(badge.name)}#${badge.rank}</span>`)
    .join("");
  return `<li class="rank-row" role="button" tabindex="0"
      data-event-id="${esc(item.event_id)}" data-event-key="${esc(item.event_key)}"
      aria-label="${esc(item.title)}，第 ${item.rank} 名，点击查看趋势">
    <span class="rank-num${rankClass(item.rank)}">${item.rank}</span>
    <div class="rank-main">
      <p class="rank-title">${esc(item.title)}</p>
      <div class="rank-meta">${badges}<span class="score">综合分 <b>${fmtScore(item.score)}</b></span></div>
    </div>
    ${renderChange(item.change)}
  </li>`;
}

function renderPlatform(items, platformCode) {
  if (!items.length) {
    renderEmpty(`这一轮「${platformName(platformCode)}」没有数据。`);
    return;
  }
  ui.view.innerHTML = `<ol class="rank-list">${items.map((item, index) => platformRow(item, index)).join("")}</ol>`;
}

/**
 * 单平台条目：整行可点，点击打开详情弹层（不再直接跳转原网页）。
 * “前往平台查看原网页”的入口放在弹层底部，保留原来的跳转能力。
 */
function platformRow(item, index) {
  const hot = fmtHot(item.hot_value);
  return `<li class="rank-row is-static is-clickable" role="button" tabindex="0"
      data-item-index="${index}"
      aria-label="${esc(item.title)}，第 ${item.rank} 名，点击查看详情">
    <span class="rank-num${rankClass(item.rank)}">${item.rank}</span>
    <div class="rank-main"><p class="rank-title">${esc(item.title)}</p></div>
    <span class="hot${hot ? "" : " is-empty"}">${esc(hot || "—")}</span>
    ${renderChange(item.change)}
  </li>`;
}

function renderAll(platforms) {
  if (!platforms.length) {
    renderEmpty("这一轮没有平台数据。");
    return;
  }
  ui.view.innerHTML = `<div class="all-grid">${platforms.map(platformCard).join("")}</div>`;
}

function platformCard(platform) {
  const items = platform.items || [];
  const visible = items.slice(0, 10);
  const more = items.length > visible.length
    ? `<button type="button" class="card-more" data-goto-platform="${esc(platform.code)}">查看全部 ${items.length} 条 →</button>`
    : "";
  return `<section class="platform-card">
    <header class="platform-card-head">
      <h2>${esc(platform.name)}</h2>
      <span class="count">${items.length}</span>
    </header>
    <ol class="mini-list">${visible.map(miniRow).join("")}</ol>
    ${more}
  </section>`;
}

function miniRow(item) {
  const href = safeUrl(item.url);
  const title = href
    ? `<a class="mini-title" href="${esc(href)}" target="_blank" rel="noopener noreferrer"
         title="${esc(item.title)}">${esc(item.title)}</a>`
    : `<span class="mini-title" title="${esc(item.title)}">${esc(item.title)}</span>`;
  const hot = fmtHot(item.hot_value);
  return `<li class="mini-row">
    <span class="mini-rank${rankClass(item.rank)}">${item.rank}</span>
    ${title}
    <span class="mini-hot">${esc(hot)}</span>
  </li>`;
}

// ---------------------------------------------------------------------------
// 状态：骨架 / 空 / 错误
// ---------------------------------------------------------------------------
function renderSkeleton() {
  ui.view.innerHTML = `<div class="skeleton" aria-hidden="true">${
    Array.from({ length: 6 }, () => '<div class="skeleton-row"></div>').join("")
  }</div>`;
}

function renderEmpty(message) {
  ui.view.innerHTML = `<div class="state"><p class="state-title">暂无数据</p>
    <p class="state-desc">${esc(message)}</p></div>`;
}

function renderError(error) {
  ui.view.innerHTML = `<div class="state is-error">
    <p class="state-title">数据加载失败，请稍后重试</p>
    <p class="state-desc">${esc(error.message)}</p>
    <button type="button" class="btn" data-retry>重试</button>
  </div>`;
}

function renderFatal(error) {
  ui.updateTime.textContent = "无法连接数据服务";
  ui.view.innerHTML = `<div class="state is-error">
    <p class="state-title">数据加载失败</p>
    <p class="state-desc">${esc(error.message)}</p>
    <p class="state-hint">当前 API 地址：<code>${esc(API_BASE)}</code><br>
      若刚部署，请确认 Worker 的 <code>ALLOWED_ORIGINS</code> 包含本站域名。</p>
    <button type="button" class="btn" data-retry>重试</button>
  </div>`;
}

// ---------------------------------------------------------------------------
// 单平台条目详情
// ---------------------------------------------------------------------------
function openItem(index) {
  const items = (state.board && state.board.items) || [];
  const item = items[index];
  if (!item) return;

  itemCtx.lastFocus = document.activeElement;
  const href = safeUrl(item.url);
  const hot = fmtHot(item.hot_value);

  ui.itemBody.innerHTML = `
    <h2 class="modal-title" id="itemTitle">${esc(item.title)}</h2>
    <p class="modal-meta">${esc(platformName(state.tab))} 热榜 · 第 ${item.rank} 名</p>
    <div class="item-stats">
      <div class="item-stat">
        <span class="item-stat-label">平台内排名</span>
        <strong class="item-stat-value">#${item.rank}</strong>
      </div>
      <div class="item-stat">
        <span class="item-stat-label">热度值</span>
        <strong class="item-stat-value">${esc(hot || "—")}</strong>
      </div>
    </div>
    ${href
      ? `<a class="btn-primary" href="${esc(href)}" target="_blank" rel="noopener noreferrer">前往平台查看原网页</a>`
      : `<span class="btn-primary is-disabled" aria-disabled="true">暂无原网页链接</span>`}
  `;

  showOverlay(ui.itemModal);
  ui.itemClose.focus();
}

function closeItem() {
  hideOverlay(ui.itemModal);
  if (itemCtx.lastFocus && itemCtx.lastFocus.focus) itemCtx.lastFocus.focus();
}

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------
function openSettings() {
  settingsCtx.lastFocus = document.activeElement;
  showOverlay(ui.settings);
  ui.settingsClose.focus();
}

function closeSettings() {
  hideOverlay(ui.settings);
  if (settingsCtx.lastFocus && settingsCtx.lastFocus.focus) settingsCtx.lastFocus.focus();
}

// ---------------------------------------------------------------------------
// 综合榜详情弹层
// ---------------------------------------------------------------------------
async function openEvent(eventId, eventKey) {
  modalCtx.id = eventId;
  modalCtx.key = eventKey;
  modalCtx.days = 7;
  modalCtx.dimension = "combined";
  modalCtx.event = null;
  modalCtx.trend = null;
  modalCtx.lastFocus = document.activeElement;

  showOverlay(ui.modal);
  ui.modalClose.focus();
  ui.modalBody.innerHTML = `<div class="modal-loading"><span class="spinner" aria-hidden="true"></span>
    <p>正在加载详情…</p></div>`;

  try {
    const [eventData, trendData] = await Promise.all([
      api(`/api/event?id=${encodeURIComponent(eventId)}`),
      api(`/api/trend?event_key=${encodeURIComponent(eventKey)}&days=7`),
    ]);
    modalCtx.event = eventData;
    modalCtx.trend = trendData;
    renderModal();
  } catch (error) {
    ui.modalBody.innerHTML = `<p class="modal-error">详情加载失败：${esc(error.message)}</p>`;
  }
}

function closeModal() {
  hideOverlay(ui.modal);
  if (chart) {
    chart.destroy();
    chart = null;
  }
  if (modalCtx.lastFocus && modalCtx.lastFocus.focus) modalCtx.lastFocus.focus();
}

function renderModal() {
  const data = modalCtx.event;
  const event = data.event;
  const members = data.members || [];

  const dimensionCodes = new Set(members.map((member) => member.platform));
  for (const point of (modalCtx.trend && modalCtx.trend.points) || []) {
    for (const code of Object.keys(point.platforms || {})) dimensionCodes.add(code);
  }
  const dimensions = ["combined", ...dimensionCodes];

  const chips = members
    .map((member) => `<span class="chip"><b>${esc(platformName(member.platform))}</b>#${member.rank}</span>`)
    .join("");

  const links = members
    .map((member) => {
      const href = safeUrl(member.url);
      if (!href) return "";
      return `<li><a href="${esc(href)}" target="_blank" rel="noopener noreferrer">
        ${esc(platformName(member.platform))}：${esc(member.title)}</a></li>`;
    })
    .join("");

  const daysButtons = [1, 7, 30]
    .map((day) => `<button type="button" class="seg-btn${day === modalCtx.days ? " is-active" : ""}"
      data-days="${day}">${day} 天</button>`)
    .join("");

  const dimOptions = dimensions
    .map((code) => `<option value="${esc(code)}"${code === modalCtx.dimension ? " selected" : ""}>
      ${esc(code === "combined" ? "综合排名" : platformName(code))}</option>`)
    .join("");

  ui.modalBody.innerHTML = `
    <h2 class="modal-title" id="modalTitle">${esc(event.title)}</h2>
    <p class="modal-meta">首次上榜 ${esc(fmtTime(event.first_seen))} ·
      在榜 ${data.duration_hours} 小时 · 覆盖 ${event.platform_count} 个平台</p>
    <div class="chips">${chips}</div>
    <div class="trend-bar">
      <div class="seg" role="group" aria-label="时间范围">${daysButtons}</div>
      <label class="dim-picker">曲线维度
        <select id="dimSelect">${dimOptions}</select>
      </label>
    </div>
    <div class="chart-wrap"><canvas id="trendChart" aria-label="排名趋势图"></canvas></div>
    ${links ? `<ul class="member-links">${links}</ul>` : ""}
  `;

  drawTrend();
}

async function changeDays(days) {
  if (!days || days === modalCtx.days) return;
  modalCtx.days = days;
  for (const button of ui.modalBody.querySelectorAll("[data-days]")) {
    button.classList.toggle("is-active", Number(button.dataset.days) === days);
  }
  try {
    modalCtx.trend = await api(
      `/api/trend?event_key=${encodeURIComponent(modalCtx.key)}&days=${days}`,
    );
    drawTrend();
  } catch (error) {
    const wrap = ui.modalBody.querySelector(".chart-wrap");
    if (wrap) wrap.innerHTML = `<p class="chart-empty">趋势加载失败：${esc(error.message)}</p>`;
  }
}

async function drawTrend() {
  const wrap = ui.modalBody.querySelector(".chart-wrap");
  const canvas = ui.modalBody.querySelector("#trendChart");
  if (!wrap || !canvas) return;

  const points = (modalCtx.trend && modalCtx.trend.points) || [];
  if (!points.length) {
    wrap.innerHTML = '<p class="chart-empty">暂无趋势数据（这个事件还没有历史轮次）。</p>';
    return;
  }

  try {
    await ensureChart();
  } catch {
    wrap.innerHTML = '<p class="chart-empty">图表库加载失败，请检查网络后刷新重试。</p>';
    return;
  }

  if (chart) {
    chart.destroy();
    chart = null;
  }

  const labels = points.map((point) => fmtShort(point.collected_at));
  const values = points.map((point) => (
    modalCtx.dimension === "combined"
      ? point.rank
      : (point.platforms && point.platforms[modalCtx.dimension] !== undefined
        ? point.platforms[modalCtx.dimension]
        : null)
  ));

  chart = new window.Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels,
      datasets: [{
        label: modalCtx.dimension === "combined" ? "综合排名" : platformName(modalCtx.dimension),
        data: values,
        borderColor: "#e23b3b",
        backgroundColor: "rgba(226, 59, 59, 0.10)",
        borderWidth: 2,
        pointRadius: 3,
        pointBackgroundColor: "#e23b3b",
        tension: 0.25,
        spanGaps: true,
        fill: true,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (item) => (item.parsed.y === null ? "未上榜" : `第 ${item.parsed.y} 名`),
          },
        },
      },
      scales: {
        y: {
          reverse: true,           // 名次越小越靠上
          min: 1,
          ticks: { precision: 0, callback: (value) => `#${value}` },
          grid: { color: "rgba(0,0,0,0.06)" },
        },
        x: {
          grid: { display: false },
          ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
        },
      },
    },
  });
}

function ensureChart() {
  if (window.Chart) return Promise.resolve();
  if (chartLoader) return chartLoader;
  chartLoader = (async () => {
    for (const source of CHART_SOURCES) {
      try {
        await loadScript(source);
        if (window.Chart) return;
      } catch {
        // 换下一个 CDN
      }
    }
    throw new Error("Chart.js 加载失败");
  })();
  return chartLoader.catch((error) => {
    chartLoader = null;
    throw error;
  });
}

function loadScript(source) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = source;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`加载失败：${source}`));
    setTimeout(() => reject(new Error(`加载超时：${source}`)), 8000);
    document.head.appendChild(script);
  });
}

// 浏览器里直接启动；Node 里 import 只做单测，不触发 DOM
if (typeof document !== "undefined") {
  boot();
}
