/**
 * 零号热搜（ZoneHot）· 共享模块
 *
 * 全站只在这里定义一次：API 地址、版本号、请求封装、主题读写、localStorage 读写。
 * 首页与设置页都从这里导入，禁止在页面脚本里再写第二份常量。
 */

export const API_BASE = "https://api.zonehot.top";
export const APP_VERSION = "v1.1.7";

const RETRY_TIMES = 2;
const RETRY_DELAY_MS = 2000;
const CACHE_PREFIX = "zonehot.cache.v1.";
const CACHE_MAX_AGE_MS = 3 * 24 * 3600 * 1000;

const SETTINGS_KEY = "zonehot.settings.v1";
const DEFAULT_SETTINGS = {
  chartStyle: "smooth",
  metric: "rank",
  theme: "light",
  platformIcon: "both",
};

export function loadSettings() {
  const fallback = { ...DEFAULT_SETTINGS };
  try {
    if (typeof localStorage === "undefined") return fallback;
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

/** 写入完整偏好对象；调用方负责维护自己的内存副本 */
export function persistSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // 隐私模式或容量满：仅当次生效
  }
}

/** 主题只改根节点与 theme-color，不依赖任何页面组件 */
export function applyTheme(theme) {
  const root = document.documentElement;
  root.dataset.theme = theme === "dark" ? "dark" : "light";
  root.style.colorScheme = theme === "dark" ? "dark" : "light";
  try {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#171a20" : "#ffffff");
  } catch {
    // 忽略
  }
}

/** 把所有 [data-app-version] 节点同步为当前版本 */
export function applyVersion() {
  for (const node of document.querySelectorAll("[data-app-version]")) {
    node.textContent = APP_VERSION;
  }
}

// ---------------------------------------------------------------------------
// 网络错误 / 自动重试 / 本地缓存
// ---------------------------------------------------------------------------
export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status; // 0 = 网络异常或超时（没有 HTTP 状态码）
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryable(error) {
  if (!(error instanceof ApiError)) return false;
  return error.status === 0 || error.status === 429 || error.status >= 500;
}

async function requestOnce(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(API_BASE + path, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
      credentials: "omit",
    });
    if (!response.ok) {
      throw new ApiError(`HTTP ${response.status}`, response.status);
    }
    try {
      return await response.json();
    } catch {
      throw new ApiError("返回内容不是有效数据", 0);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.name === "AbortError") throw new ApiError("请求超时", 0);
    throw new ApiError("无法连接数据服务", 0);
  } finally {
    clearTimeout(timer);
  }
}

/** 带自动重试的请求：失败后等 2 秒再试，最多 3 次（1 次原始 + 2 次重试）。 */
export async function api(path, options = {}) {
  const attempts = (options.retries ?? RETRY_TIMES) + 1;
  let lastError = new ApiError("请求失败", 0);

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await requestOnce(path);
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt >= attempts) break;
      if (typeof options.onRetry === "function") options.onRetry(attempt, attempts);
      await sleep(RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

export function readCache(name) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + name);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.data ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCache(name, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + name, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // 隐私模式 / 容量已满 / 被浏览器禁用：静默忽略
  }
}

/** 只保留最近 3 天的缓存，避免长期浏览把本地空间占满 */
export function pruneCache() {
  try {
    const now = Date.now();
    const keys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "null");
        if (!parsed || !parsed.savedAt || now - parsed.savedAt > CACHE_MAX_AGE_MS) {
          localStorage.removeItem(key);
        }
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // localStorage 不可用时直接跳过
  }
}
