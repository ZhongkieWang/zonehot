/**
 * 零号热搜（ZoneHot）· 设置页逻辑
 *
 * 负责三件事：读取/保存偏好、应用主题、左侧导航与右侧内容联动。
 * 偏好存 localStorage（键 zonehot.settings.v1），首页读取同一份数据。
 */

const SETTINGS_KEY = "zonehot.settings.v1";
const DEFAULT_SETTINGS = { chartStyle: "smooth", metric: "rank", theme: "light" };

/** 版本号：必须与 web/app.js 的 APP_VERSION 保持一致（锁定 v1.1.1） */
const APP_VERSION = "v1.1.1";

let settings = loadSettings();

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

function bindNavigation() {
  const body = document.getElementById("settingsBody");
  const buttons = [...document.querySelectorAll("[data-target]")];
  const sections = [...document.querySelectorAll("[data-section]")];

  const setActive = (id) => {
    for (const button of buttons) {
      const active = button.dataset.target === id;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-current", active ? "true" : "false");
    }
  };

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const target = document.getElementById(button.dataset.target);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      setActive(button.dataset.target);
    });
  }

  // 右侧滚动时自动高亮对应菜单（桌面滚内容区，手机滚整页）
  const updateActive = () => {
    if (!sections.length) return;
    let current = sections[0].id;
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= 120) current = section.id;
    }
    setActive(current);
  };

  if (body) body.addEventListener("scroll", updateActive, { passive: true });
  window.addEventListener("scroll", updateActive, { passive: true });
}

function init() {
  applyVersion();
  applyTheme();
  renderControls();
  bindSettingButtons();
  bindNavigation();
}

init();
