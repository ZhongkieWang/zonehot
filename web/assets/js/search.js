/**
 * 零号热搜（ZoneHot）· 搜索页
 *
 * 只过滤当前最新一轮综合榜，不新增搜索接口。
 * 优先使用首页写入的榜单缓存，缓存不存在时请求一次已有的 /api/board。
 */

import { api, applyTheme, applyVersion, loadSettings, readCache } from "./shared.js?v=1170";
import { computeLifecycle } from "./lifecycle.js?v=1170";

const HISTORY_KEY = "zonehot.search.history.v1";
const MAX_RESULTS = 50;
const MAX_HISTORY = 10;

const input = document.getElementById("searchInput");
const form = document.getElementById("searchForm");
const clearButton = document.getElementById("searchClear");
const suggestions = document.getElementById("suggestions");
const suggestionList = document.getElementById("suggestionList");
const historyBox = document.getElementById("history");
const historyList = document.getElementById("historyList");
const historyClear = document.getElementById("historyClear");
const results = document.getElementById("results");
const status = document.getElementById("searchStatus");

let items = [];
let keyword = "";

function todayYYMMDD() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, "").slice(2);
}

function normalize(text) {
  return String(text || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function readHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeHistory(list) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)));
  } catch {
    // 忽略
  }
}

function addHistory(text) {
  const value = text.trim();
  if (!value) return;
  const next = [value, ...readHistory().filter((item) => item !== value)].slice(0, MAX_HISTORY);
  writeHistory(next);
}

async function loadBoard() {
  const date = todayYYMMDD();
  const cached = readCache(`board.${date}.latest.combined`);
  if (cached && cached.data && Array.isArray(cached.data.items)) return cached.data;

  const data = await api(`/api/board?date=${date}&batch=latest&platform=combined`);
  if (data && Array.isArray(data.items) && data.items.length) return data;

  const dates = await api("/api/dates");
  const latestDate = dates && Array.isArray(dates.dates) && dates.dates[0] ? dates.dates[0].date : date;
  return api(`/api/board?date=${latestDate}&batch=latest&platform=combined`);
}

function renderSuggestions() {
  const top = items.slice(0, 10);
  suggestionList.innerHTML = top
    .map((item) => `<button type="button" class="search-chip">${escapeHtml(item.title)}</button>`)
    .join("");
  suggestions.hidden = !top.length;
  for (const button of suggestionList.querySelectorAll(".search-chip")) {
    button.addEventListener("click", () => {
      input.value = button.textContent;
      keyword = button.textContent;
      addHistory(keyword);
      runSearch();
      renderHistory();
      input.focus();
    });
  }
}

function renderHistory() {
  const list = readHistory();
  historyBox.hidden = !list.length;
  historyList.innerHTML = list
    .map((text) => `<span class="history-item">
      <button type="button" class="history-text">${escapeHtml(text)}</button>
      <button type="button" class="history-remove" aria-label="删除这条历史">×</button>
    </span>`)
    .join("");

  const texts = historyList.querySelectorAll(".history-text");
  const removes = historyList.querySelectorAll(".history-remove");
  texts.forEach((button, index) => {
    button.addEventListener("click", () => {
      input.value = list[index];
      keyword = list[index];
      runSearch();
      input.focus();
    });
  });
  removes.forEach((button, index) => {
    button.addEventListener("click", () => {
      const next = readHistory().filter((_, position) => position !== index);
      writeHistory(next);
      renderHistory();
    });
  });
}

function optionalMeta(label, value, suffix = "") {
  if (value === null || value === undefined || value === "") return "";
  return `<span>${label} <b>${escapeHtml(String(value))}${suffix}</b></span>`;
}

function renderResults(list, total) {
  if (!list.length) {
    results.innerHTML = `<div class="result-empty">
      <p class="result-empty-title">没有找到相关热搜</p>
      <p class="result-empty-desc">当前仅搜索最新一轮榜单，历史搜索即将上线</p>
    </div>`;
    status.hidden = true;
    return;
  }

  results.innerHTML = `<div class="result-list">${list.map((item) => {
    const life = computeLifecycle(
      {
        event: {
          first_seen: item.first_seen,
          last_seen: item.last_seen,
          last_rank: item.peak_rank,
        },
        duration_hours: item.duration_hours,
      },
      [],
      null,
    );
    const badges = (item.badges || [])
      .filter((badge) => badge && badge.name)
      .map((badge) => `<span class="result-badge">${escapeHtml(badge.name)} #${escapeHtml(badge.rank)}</span>`)
      .join("");
    return `<button type="button" class="result-card"
        data-event-id="${escapeHtml(item.event_id || "")}"
        data-event-key="${escapeHtml(item.event_key || "")}">
      <h3 class="result-title">${escapeHtml(item.title)}</h3>
      ${badges ? `<div class="result-badges">${badges}</div>` : ""}
      <div class="result-meta">
        ${Number.isFinite(item.score) ? `<span>综合分 <b>${item.score.toFixed(2)}</b></span>` : ""}
        ${optionalMeta("首现", life.firstSeen)}
        ${life.durationHours === null ? "" : optionalMeta("在榜", life.durationHours, " 小时")}
        ${life.peakRank === null ? "" : `<span>最高 <b>#${life.peakRank}</b></span>`}
      </div>
    </button>`;
  }).join("")}</div>`;

  status.hidden = total <= MAX_RESULTS;
  status.textContent = total > MAX_RESULTS ? "结果过多，请补充关键词" : "";

  for (const card of results.querySelectorAll(".result-card")) {
    card.addEventListener("click", () => {
      const id = card.dataset.eventId;
      const key = card.dataset.eventKey;
      if (!key) return;
      const query = new URLSearchParams({ event_key: key });
      if (id) query.set("event_id", id);
      location.href = `../index.html?${query.toString()}`;
    });
  }
}

function runSearch() {
  keyword = input.value.trim();
  const needle = normalize(keyword);
  if (needle.length < 2) {
    results.innerHTML = "";
    status.hidden = true;
    suggestions.hidden = false;
    renderSuggestions();
    renderHistory();
    return;
  }

  const list = items
    .filter((item) => normalize(item.title).includes(needle))
    .sort((left, right) => (right.score || 0) - (left.score || 0));

  renderResults(list.slice(0, MAX_RESULTS), list.length);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  keyword = input.value.trim();
  if (normalize(keyword).length >= 2) {
    addHistory(keyword);
    renderHistory();
  }
  runSearch();
});

input.addEventListener("input", () => {
  runSearch();
});

clearButton.addEventListener("click", () => {
  input.value = "";
  keyword = "";
  runSearch();
  input.focus();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  input.value = "";
  keyword = "";
  runSearch();
  input.focus();
});

historyClear.addEventListener("click", () => {
  writeHistory([]);
  renderHistory();
});

async function init() {
  const settings = loadSettings();
  applyTheme(settings.theme);
  applyVersion();

  try {
    const data = await loadBoard();
    items = Array.isArray(data.items) ? data.items : [];
  } catch {
    items = [];
  }

  renderSuggestions();
  renderHistory();
  input.focus();
}

init();

