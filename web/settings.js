/**
 * 零号热搜（ZoneHot）· 设置页逻辑
 *
 * 负责三件事：读取/保存偏好、应用主题、左侧标签与右侧面板联动。
 * 右侧是真正的标签页：同一时间只显示一个面板，不需要滚动定位。
 * 偏好存 localStorage（键 zonehot.settings.v1），首页读取同一份数据。
 */

const SETTINGS_KEY = "zonehot.settings.v1";
const DEFAULT_SETTINGS = {
  chartStyle: "smooth",
  metric: "rank",
  theme: "light",
  platformIcon: "both",
};

/** 版本号：必须与 web/app.js 的 APP_VERSION 保持一致（锁定 v1.1.3） */
const APP_VERSION = "v1.1.3";

let settings = loadSettings();
let tabs = [];
let panels = new Map();

function loadSettings() {
  const fallback = { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return fallback;
    return {
      chartStyle: parsed.chartStyle === "line" ? "line" : "smooth",
      metric: parsed.metric === "heat" ? "heat" : "rank",
      theme: parsed.theme === "dark" ? "dark" : "light",
      platformIcon: ["text", "icon", "both"].includes(parsed.platformIcon)
        ? parsed.platformIcon
        : "both",
    };
  } catch {
    return fallback;
  }
}

function saveSettings(patch) {
  settings = { ...settings, ...patch };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 隐私模式或容量满：仅当次生效
  }
  applyTheme();
  renderControls();
}

function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.style.colorScheme = settings.theme === "dark" ? "dark" : "light";
  try {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", settings.theme === "dark" ? "#171a20" : "#ffffff");
  } catch {
    // 忽略
  }
}

function renderControls() {
  for (const button of document.querySelectorAll("[data-setting]")) {
    const active = settings[button.dataset.setting] === button.dataset.value;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

function applyVersion() {
  for (const node of document.querySelectorAll("[data-app-version]")) {
    node.textContent = APP_VERSION;
  }
}

function bindSettingButtons() {
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-setting]");
    if (!button) return;
    saveSettings({ [button.dataset.setting]: button.dataset.value });
  });
}

function collectPanels() {
  panels = new Map();
  for (const node of document.querySelectorAll("[data-panel]")) {
    panels.set(node.dataset.panel, node);
  }
  // 兼容没有 data-panel 的旧结构：按标签目标去找对应面板
  if (!panels.size) {
    for (const tab of tabs) {
      const id = tab.dataset.target;
      const panel =
        document.getElementById(`panel-${id}`) || document.getElementById(id);
      if (panel) panels.set(id, panel);
    }
  }
}

/** 只显示一个面板，其余全部隐藏；不滚动、不改变布局高度 */
function activateTab(id, { focus = false, syncHash = false } = {}) {
  if (!tabs.length) return;
  const target = panels.has(id) ? id : tabs[0].dataset.target;

  for (const tab of tabs) {
    const active = tab.dataset.target === target;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active && focus) tab.focus();
  }

  for (const [name, panel] of panels) {
    const active = name === target;
    panel.hidden = !active;
    // 双保险：即使外部样式表没加载或命中旧缓存，也能真正隐藏
    panel.style.display = active ? "" : "none";
    panel.classList.toggle("is-active", active);
  }

  if (syncHash && location.hash !== `#${target}`) {
    try {
      history.replaceState(null, "", `#${target}`);
    } catch {
      // file:// 等场景可能被浏览器拒绝，忽略即可，不影响切换
    }
  }
}

function moveTab(step) {
  const current = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  if (current < 0) return;
  let next = current;
  if (step === "home") next = 0;
  else if (step === "end") next = tabs.length - 1;
  else next = (current + step + tabs.length) % tabs.length;
  activateTab(tabs[next].dataset.target, { focus: true, syncHash: true });
}

function bindNavigation() {
  tabs = [...document.querySelectorAll("[data-target]")];
  if (!tabs.length) return;
  collectPanels();

  // 事件委托：即使按钮被重绘，点击依然有效
  document.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-target]");
    if (!tab || !tabs.includes(tab)) return;
    activateTab(tab.dataset.target, { syncHash: true });
  });

  // 标签上的方向键 / Home / End 切换，符合 tablist 的无障碍习惯
  const nav = document.querySelector('[role="tablist"]');
  if (nav) {
    nav.addEventListener("keydown", (event) => {
      const map = {
        ArrowDown: 1,
        ArrowRight: 1,
        ArrowUp: -1,
        ArrowLeft: -1,
        Home: "home",
        End: "end",
      };
      if (!(event.key in map)) return;
      event.preventDefault();
      moveTab(map[event.key]);
    });
  }

  // 支持 settings.html#personal 这类直达链接，浏览器前进后退也能跟着切
  const syncFromHash = () => {
    let id = "";
    try {
      id = decodeURIComponent(location.hash.replace(/^#/, ""));
    } catch {
      id = "";
    }
    activateTab(id);
  };

  window.addEventListener("hashchange", syncFromHash);
  syncFromHash();
}

function init() {
  applyVersion();
  applyTheme();
  renderControls();
  bindSettingButtons();
  bindNavigation();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
