/**
 * 零号热搜（ZoneHot）· 前端逻辑
 * 单页静态应用：平台榜、日期回溯、条目详情、趋势图与主题设置。
 *
 * 零构建：原生 ES Module + 原生 CSS，直接跑在 GitHub Pages；
 * Chart.js 只在第一次打开条目详情时按需加载（CDN 依次回退）。
 *
 * 页面结构：
 *   顶部：品牌 / 日期 / 轮次 / 数据更新时间 / 设置
 *   标签：综合榜（默认）→ 9 个平台 → 全部平台
 *   综合榜：点击条目查看跨平台趋势
 *   平台榜：点击条目查看该词条在本平台的历史排名/热度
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
 * 当前版本：v1.1.5
 * 规则：除非用户在指令中明确要求升级版本号，否则禁止修改这个值。
 *      页面上所有版本展示（页脚、设置页）都从这里注入。
 */
export const APP_VERSION = "v1.1.5";

/** 9 个平台（顺序固定；code 必须与 D1 platforms.code 相同） */
export const PLATFORMS = [
  { code: "weibo", name: "微博" },
  { code: "douyin", name: "抖音" },
  { code: "baidu", name: "百度" },
  { code: "zhihu", name: "知乎" },
  { code: "bilibili", name: "B站" },
  { code: "toutiao", name: "今日头条" },
  { code: "tieba", name: "百度贴吧" },
  { code: "kuaishou", name: "快手" },
  { code: "hupu", name: "虎扑" },
];

const PLATFORM_NAMES = new Map(PLATFORMS.map((item) => [item.code, item.name]));

const TABS = [
  { id: "combined", label: "综合榜" },
  ...PLATFORMS.map((platform) => ({ id: platform.code, label: platform.name })),
  { id: "all", label: "全部平台" },
];

/* ICONS_START */
/*
 * 平台图标：官方品牌图形（路径来自 Simple Icons），透明背景、无底色；
 * 找不到官方图形的平台使用同尺寸极简线性图标。
 * 全部内联 SVG，不发起外部图片请求；统一 16×16，颜色跟随标签文字（随主题变化）。
 */
const ICON_MARKUP = {
  "combined": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\"><path d=\"M5 20v-8M12 20V4M19 20v-5\"/></svg>",
  "weibo": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" d=\"M10.098 20.323c-3.977.391-7.414-1.406-7.672-4.02-.259-2.609 2.759-5.047 6.74-5.441 3.979-.394 7.413 1.404 7.671 4.018.259 2.6-2.759 5.049-6.737 5.439l-.002.004zM9.05 17.219c-.384.616-1.208.884-1.829.602-.612-.279-.793-.991-.406-1.593.379-.595 1.176-.861 1.793-.601.622.263.82.972.442 1.592zm1.27-1.627c-.141.237-.449.353-.689.253-.236-.09-.313-.361-.177-.586.138-.227.436-.346.672-.24.239.09.315.36.18.601l.014-.028zm.176-2.719c-1.893-.493-4.033.45-4.857 2.118-.836 1.704-.026 3.591 1.886 4.21 1.983.64 4.318-.341 5.132-2.179.8-1.793-.201-3.642-2.161-4.149zm7.563-1.224c-.346-.105-.57-.18-.405-.615.375-.977.42-1.804 0-2.404-.781-1.112-2.915-1.053-5.364-.03 0 0-.766.331-.571-.271.376-1.217.315-2.224-.27-2.809-1.338-1.337-4.869.045-7.888 3.08C1.309 10.87 0 13.273 0 15.348c0 3.981 5.099 6.395 10.086 6.395 6.536 0 10.888-3.801 10.888-6.82 0-1.822-1.547-2.854-2.915-3.284v.01zm1.908-5.092c-.766-.856-1.908-1.187-2.96-.962-.436.09-.706.511-.616.932.09.42.511.691.932.602.511-.105 1.067.044 1.442.465.376.421.466.977.316 1.473-.136.406.089.856.51.992.405.119.857-.105.992-.512.33-1.021.12-2.178-.646-3.035l.03.045zm2.418-2.195c-1.576-1.757-3.905-2.419-6.054-1.968-.496.104-.812.587-.706 1.081.104.496.586.813 1.082.707 1.532-.331 3.185.15 4.296 1.383 1.112 1.246 1.429 2.943.947 4.416-.165.48.106 1.007.586 1.157.479.165.991-.104 1.157-.586.675-2.088.241-4.478-1.338-6.235l.03.045z\"/></svg>",
  "douyin": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" d=\"M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z\"/></svg>",
  "baidu": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" d=\"M9.154 0C7.71 0 6.54 1.658 6.54 3.707c0 2.051 1.171 3.71 2.615 3.71 1.446 0 2.614-1.659 2.614-3.71C11.768 1.658 10.6 0 9.154 0zm7.025.594C14.86.58 13.347 2.589 13.2 3.927c-.187 1.745.25 3.487 2.179 3.735 1.933.25 3.175-1.806 3.422-3.364.252-1.555-.995-3.364-2.362-3.674a1.218 1.218 0 0 0-.261-.03zM3.582 5.535a2.811 2.811 0 0 0-.156.008c-2.118.19-2.428 3.24-2.428 3.24-.287 1.41.686 4.425 3.297 3.864 2.617-.561 2.262-3.68 2.183-4.362-.125-1.018-1.292-2.773-2.896-2.75zm16.534 1.753c-2.308 0-2.617 2.119-2.617 3.616 0 1.43.121 3.425 2.988 3.362 2.867-.063 2.553-3.238 2.553-3.988 0-.745-.62-2.99-2.924-2.99zm-8.264 2.478c-1.424.014-2.708.925-3.323 1.947-1.118 1.868-2.863 3.05-3.112 3.363-.25.309-3.61 2.116-2.864 5.42.746 3.301 3.365 3.237 3.365 3.237s1.93.19 4.171-.31c2.24-.495 4.17.123 4.17.123s5.233 1.748 6.665-1.616c1.43-3.364-.808-5.109-.808-5.109s-2.99-2.306-4.736-4.798c-1.072-1.665-2.348-2.268-3.528-2.257zm-2.234 3.84l1.542.024v8.197H7.758c-1.47-.291-2.055-1.292-2.13-1.462-.072-.173-.488-.976-.268-2.343.635-2.049 2.447-2.196 2.447-2.196h1.81zm3.964 2.39v3.881c.096.413.612.488.612.488h1.614v-4.343h1.689v5.782h-3.915c-1.517-.39-1.59-1.465-1.59-1.465v-4.317zm-5.458 1.147c-.66.197-.978.708-1.05.928-.076.22-.247.78-.1 1.269.294 1.095 1.248 1.144 1.248 1.144h1.37v-3.34z\"/></svg>",
  "zhihu": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" d=\"M5.721 0C2.251 0 0 2.25 0 5.719V18.28C0 21.751 2.252 24 5.721 24h12.56C21.751 24 24 21.75 24 18.281V5.72C24 2.249 21.75 0 18.281 0zm1.964 4.078c-.271.73-.5 1.434-.68 2.11h4.587c.545-.006.445 1.168.445 1.171H9.384a58.104 58.104 0 01-.112 3.797h2.712c.388.023.393 1.251.393 1.266H9.183a9.223 9.223 0 01-.408 2.102l.757-.604c.452.456 1.512 1.712 1.906 2.177.473.681.063 2.081.063 2.081l-2.794-3.382c-.653 2.518-1.845 3.607-1.845 3.607-.523.468-1.58.82-2.64.516 2.218-1.73 3.44-3.917 3.667-6.497H4.491c0-.015.197-1.243.806-1.266h2.71c.024-.32.086-3.254.086-3.797H6.598c-.136.406-.158.447-.268.753-.594 1.095-1.603 1.122-1.907 1.155.906-1.821 1.416-3.6 1.591-4.064.425-1.124 1.671-1.125 1.671-1.125zM13.078 6h6.377v11.33h-2.573l-2.184 1.373-.401-1.373h-1.219zm1.313 1.219v8.86h.623l.263.937 1.455-.938h1.456v-8.86z\"/></svg>",
  "bilibili": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" d=\"M17.813 4.653h.854c1.51.054 2.769.578 3.773 1.574 1.004.995 1.524 2.249 1.56 3.76v7.36c-.036 1.51-.556 2.769-1.56 3.773s-2.262 1.524-3.773 1.56H5.333c-1.51-.036-2.769-.556-3.773-1.56S.036 18.858 0 17.347v-7.36c.036-1.511.556-2.765 1.56-3.76 1.004-.996 2.262-1.52 3.773-1.574h.774l-1.174-1.12a1.234 1.234 0 0 1-.373-.906c0-.356.124-.658.373-.907l.027-.027c.267-.249.573-.373.92-.373.347 0 .653.124.92.373L9.653 4.44c.071.071.134.142.187.213h4.267a.836.836 0 0 1 .16-.213l2.853-2.747c.267-.249.573-.373.92-.373.347 0 .662.151.929.4.267.249.391.551.391.907 0 .355-.124.657-.373.906zM5.333 7.24c-.746.018-1.373.276-1.88.773-.506.498-.769 1.13-.786 1.894v7.52c.017.764.28 1.395.786 1.893.507.498 1.134.756 1.88.773h13.334c.746-.017 1.373-.275 1.88-.773.506-.498.769-1.129.786-1.893v-7.52c-.017-.765-.28-1.396-.786-1.894-.507-.497-1.134-.755-1.88-.773zM8 11.107c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c0-.373.129-.689.386-.947.258-.257.574-.386.947-.386zm8 0c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c.017-.391.15-.711.4-.96.249-.249.56-.373.933-.373Z\"/></svg>",
  "toutiao": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" rx=\"2\"/><path d=\"M8 9h8M8 13h8M8 17h5\"/></svg>",
  "tieba": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 11.5a8.4 8.4 0 0 1-9 8.4 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.2A8.4 8.4 0 0 1 12 3h.5a8.5 8.5 0 0 1 8.5 8.5Z\"/></svg>",
  "kuaishou": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" d=\"M18.315 12.264c2.33 0 4.218 1.88 4.218 4.2V19.8c0 2.32-1.888 4.2-4.218 4.2h-6.202a4.218 4.218 0 0 1-4.023-2.938l-3.676 1.833a2.04 2.04 0 0 1-2.731-.903 2.015 2.015 0 0 1-.216-.907v-5.94a2.03 2.03 0 0 1 2.035-2.024 2.044 2.044 0 0 1 .919.218l3.673 1.85a4.218 4.218 0 0 1 4.02-2.925zm-.062 2.162h-6.078c-1.153 0-2.09.921-2.108 2.065v3.247c0 1.148.925 2.081 2.073 2.1h6.113c1.153 0 2.09-.922 2.109-2.065v-3.247a2.104 2.104 0 0 0-2.074-2.1zM4.18 15.72a.554.554 0 0 0-.555.542v3.734a.556.556 0 0 0 .798.496l.01-.004 3.463-1.756V17.51l-3.467-1.73a.557.557 0 0 0-.249-.06zM9.28 0a5.667 5.667 0 0 1 4.98 2.965 4.921 4.921 0 0 1 3.36-1.317c2.714 0 4.913 2.177 4.913 4.863 0 2.686-2.2 4.863-4.912 4.863a4.921 4.921 0 0 1-3.996-2.034 5.651 5.651 0 0 1-4.345 2.034c-3.131 0-5.67-2.546-5.67-5.687C3.61 2.546 6.149 0 9.28 0Zm8.34 3.926c-1.441 0-2.61 1.157-2.61 2.585s1.169 2.585 2.61 2.585c1.443 0 2.612-1.157 2.612-2.585s-1.169-2.585-2.611-2.585zM9.28 2.287a3.395 3.395 0 0 0-3.39 3.4c0 1.877 1.518 3.4 3.39 3.4a3.395 3.395 0 0 0 3.39-3.4c0-1.878-1.518-3.4-3.39-3.4z\"/></svg>",
  "hupu": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"8\"/><path d=\"M4.6 9.5c4.8 1.2 10 1.2 14.8 0M4.6 14.5c4.8-1.2 10-1.2 14.8 0M12 4v16\"/></svg>",
  "all": "<svg class=\"tab-icon\" viewBox=\"0 0 24 24\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linejoin=\"round\"><rect x=\"4\" y=\"4\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"13\" y=\"4\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"4\" y=\"13\" width=\"7\" height=\"7\" rx=\"1.5\"/><rect x=\"13\" y=\"13\" width=\"7\" height=\"7\" rx=\"1.5\"/></svg>",
};
/* ICONS_END */

function platformIconSvg(id) {
  return ICON_MARKUP[id] || "";
}

const CHART_SOURCES = [
  "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js",
  "https://unpkg.com/chart.js@4.4.1/dist/chart.umd.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js",
];

/*
 * 稳定性参数
 * RETRY_TIMES：失败后最多再试 2 次（合计 3 次请求），只对网络异常 / 5xx / 429 重试。
 * RETRY_DELAY_MS：每次重试前等待 2 秒。
 * CACHE_PREFIX：本地缓存键前缀，命中缓存时页面顶部显示黄色提示条。
 */
const RETRY_TIMES = 2;
const RETRY_DELAY_MS = 2000;
const CACHE_PREFIX = "zonehot.cache.v1.";
/* 浏览状态（平台标签 / 日期 / 轮次）存在 sessionStorage：返回首页时恢复 */
const VIEW_KEY = "zonehot.view.v1";
/*
 * 自动轮询：常规 30 分钟一次；整点后 01–05 分是数据落库窗口，
 * 此时缩短为 2 分钟一次，尽快看到新轮次。
 */
const POLL_INTERVAL_MS = 30 * 60 * 1000;
const POLL_BURST_MS = 2 * 60 * 1000;
const POLL_BURST_FROM = 1;
const POLL_BURST_TO = 5;

/* 用户偏好：曲线样式、默认指标、主题色 */
const SETTINGS_KEY = "zonehot.settings.v1";
const DEFAULT_SETTINGS = {
  chartStyle: "smooth",
  metric: "rank",
  theme: "light",
  platformIcon: "both",
};

const state = {
  dates: [],        // [{ date, batches: [...] }]
  date: "",         // YYMMDD
  batch: "latest",  // latest | round_key
  tab: "combined",
  board: null,
  roundPeriod: null, // 0 = 00:00-12:00，1 = 12:00-24:00
};

let ui = null;
let chart = null;
let itemChart = null;
let chartLoader = null;
let settings = loadSettings();

const modalCtx = {
  id: null,
  key: null,
  days: 7,
  dimension: "combined",
  event: null,
  trend: null,
  lastFocus: null,
};

const itemCtx = {
  item: null,
  platform: "",
  days: 7,
  metric: "rank",
  trend: null,
  lastFocus: null,
};

// ---------------------------------------------------------------------------
// 偏好设置
// ---------------------------------------------------------------------------
function loadSettings() {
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

function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.style.colorScheme = settings.theme === "dark" ? "dark" : "light";
  try {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", settings.theme === "dark" ? "#171a20" : "#ffffff");
  } catch {
    // 忽略
  }
  redrawCharts();
}

function redrawCharts() {
  if (ui && !ui.modal.hidden && modalCtx.trend) drawTrend();
  if (ui && !ui.itemModal.hidden && itemCtx.trend) drawItemTrend();
}

function cssVar(name, fallback) {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// 小工具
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
  return `${String(roundKey).slice(6, 8)}:00`;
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
  return '<span class="change is-flat" title="与上一轮排名相同">持平</span>';
}

function platformName(code) {
  return PLATFORM_NAMES.get(code) || code;
}

function setBusy(busy) {
  ui.view.setAttribute("aria-busy", busy ? "true" : "false");
}

// ---------------------------------------------------------------------------
// 弹层基础
// ---------------------------------------------------------------------------
function updateBodyLock() {
  const anyOpen = !ui.modal.hidden || !ui.itemModal.hidden;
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

/**
 * 拖拽：按住 [data-drag-handle]（标题栏）拖动卡片。
 * 位移以 CSS 变量体现，居中布局不变；限制在可视范围内。
 */
const dragOffsets = new WeakMap();

function resetDrag(card) {
  if (!card) return;
  dragOffsets.set(card, { x: 0, y: 0 });
  card.style.setProperty("--drag-x", "0px");
  card.style.setProperty("--drag-y", "0px");
}

function enableDrag(overlay, card) {
  overlay.addEventListener("pointerdown", (event) => {
    // 移动端禁用拖拽，避免与页面滑动、误触冲突；桌面端保持原样
    if (window.matchMedia("(max-width: 767px)").matches) return;
    const handle = event.target.closest("[data-drag-handle]");
    if (!handle || !overlay.contains(handle)) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;

    event.preventDefault();
    const rect = card.getBoundingClientRect();
    const offset = dragOffsets.get(card) || { x: 0, y: 0 };
    const startX = event.clientX;
    const startY = event.clientY;
    const baseX = offset.x;
    const baseY = offset.y;

    const untransformedLeft = rect.left - baseX;
    const untransformedTop = rect.top - baseY;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minX = 8 - untransformedLeft;
    const maxX = vw - 8 - (untransformedLeft + rect.width);
    const minY = 8 - untransformedTop;
    const maxY = vh - 8 - (untransformedTop + rect.height);
    const clamp = (value, low, high) => (high < low ? 0 : Math.min(high, Math.max(low, value)));

    const move = (moveEvent) => {
      const nextX = clamp(baseX + moveEvent.clientX - startX, minX, maxX);
      const nextY = clamp(baseY + moveEvent.clientY - startY, minY, maxY);
      dragOffsets.set(card, { x: nextX, y: nextY });
      card.style.setProperty("--drag-x", `${nextX}px`);
      card.style.setProperty("--drag-y", `${nextY}px`);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };

    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  });
}

// ---------------------------------------------------------------------------
// 网络错误 / 自动重试 / 本地缓存 / 顶部提示
// ---------------------------------------------------------------------------
class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status; // 0 = 网络异常或超时（没有 HTTP 状态码）
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 只对“过一会儿可能自己好”的错误重试：网络异常、超时、5xx、429 */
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

/**
 * 带自动重试的请求：失败后等 2 秒再试，最多 3 次（1 次原始 + 2 次重试）。
 */
async function api(path, options = {}) {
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

function readCache(name) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + name);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.data ? parsed : null;
  } catch {
    return null;
  }
}

function writeCache(name, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + name, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // 隐私模式 / 容量已满 / 被浏览器禁用：静默忽略
  }
}

/** 只保留最近 3 天的缓存，避免长期浏览把本地空间占满 */
const CACHE_MAX_AGE_MS = 3 * 24 * 3600 * 1000;

function pruneCache() {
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

function boardCacheName() {
  return `board.${state.date}.${state.batch}.${state.tab}`;
}

function showCacheBanner() {
  if (ui.cacheBanner) ui.cacheBanner.hidden = false;
}

function hideCacheBanner() {
  if (ui.cacheBanner) ui.cacheBanner.hidden = true;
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
    roundTrigger: document.getElementById("roundTrigger"),
    roundPanel: document.getElementById("roundPanel"),
    roundPeriods: document.getElementById("roundPeriods"),
    roundHours: document.getElementById("roundHours"),
    roundCurrent: document.getElementById("roundCurrent"),
    roundClose: document.getElementById("roundClose"),
    updateTime: document.getElementById("updateTime"),
    toast: document.getElementById("toast"),
    modal: document.getElementById("modal"),
    modalCard: document.querySelector("#modal .modal-card"),
    modalBody: document.getElementById("modalBody"),
    modalClose: document.getElementById("modalClose"),
    itemModal: document.getElementById("itemModal"),
    itemCard: document.querySelector("#itemModal .modal-card"),
    itemBody: document.getElementById("itemBody"),
    itemClose: document.getElementById("itemClose"),
    cacheBanner: document.getElementById("cacheBanner"),
  };

  applyVersion();
  pruneCache();
  applySettings();
  ui.datePicker.max = todayISO();
  buildTabs();
  bindEvents();
  enableDrag(ui.modal, ui.modalCard);
  enableDrag(ui.itemModal, ui.itemCard);
  await refreshDates();
  startPolling();
}

function applyVersion() {
  for (const node of document.querySelectorAll("[data-app-version]")) {
    node.textContent = APP_VERSION;
  }
}

function buildTabs() {
  const mode = settings.platformIcon;
  const showIcon = mode === "icon" || mode === "both";
  const showText = mode === "text" || mode === "both";
  ui.tabs.innerHTML = TABS.map((tab) => {
    const active = tab.id === state.tab;
    const icon = showIcon ? platformIconSvg(tab.id) : "";
    // 图标缺失时始终保留文字，避免出现空白标签
    const text = showText || !icon ? `<span class="tab-text">${esc(tab.label)}</span>` : "";
    return `<button type="button" class="tab${active ? " is-active" : ""}" data-tab="${esc(tab.id)}"
      role="tab" aria-selected="${active}" aria-label="${esc(tab.label)}"
      title="${esc(tab.label)}">${icon}${text}</button>`;
  }).join("");
  ui.tabs.dataset.iconMode = mode;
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

  // 跳转设置页前先记住当前浏览状态，返回首页时再恢复
  document.addEventListener("click", (event) => {
    if (event.target && event.target.closest && event.target.closest('a[href*="settings.html"]')) {
      saveViewState();
    }
  });

  // 轮次：两栏级联
  ui.roundTrigger.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleRoundPicker();
  });
  // 面板内的点击不要冒泡到 document：
  // 选项重渲染后原节点会脱离 DOM，document 上的“点外面关闭”会误判。
  ui.roundPanel.addEventListener("click", (event) => event.stopPropagation());
  ui.roundPeriods.addEventListener("click", (event) => {
    const option = event.target.closest("[data-period]");
    if (!option) return;
    state.roundPeriod = Number(option.dataset.period);
    renderRoundPanel();
  });
  ui.roundHours.addEventListener("click", (event) => {
    const option = event.target.closest("[data-round]");
    if (!option) return;
    state.batch = option.dataset.round;
    closeRoundPicker();
    loadBoard();
  });
  ui.roundClose.addEventListener("click", closeRoundPicker);
  document.addEventListener("click", (event) => {
    if (ui.roundPanel.hidden) return;
    const target = event.target;
    if (target && target.closest && target.closest("#roundWrap")) return;
    closeRoundPicker();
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
  ui.itemBody.addEventListener("click", (event) => {
    const dayButton = event.target.closest("[data-item-days]");
    if (dayButton) {
      itemCtx.days = Number(dayButton.dataset.itemDays);
      updateItemControls();
      loadItemTrend();
      return;
    }
    const metricButton = event.target.closest("[data-item-metric]");
    if (metricButton) {
      itemCtx.metric = metricButton.dataset.itemMetric;
      updateItemControls();
      drawItemTrend();
    }
  });

  // Esc：按打开顺序逐层关闭
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!ui.roundPanel.hidden) {
      closeRoundPicker();
      return;
    }
    if (!ui.itemModal.hidden) {
      closeItem();
      return;
    }
    if (!ui.modal.hidden) closeModal();
  });

  // 视口变化时把弹窗拉回居中，避免拖到屏幕外
  if (typeof window !== "undefined") {
    window.addEventListener("resize", () => {
      resetDrag(ui.modalCard);
      resetDrag(ui.itemCard);
      closeRoundPicker();
    });
    // 从设置页返回（含浏览器后退缓存）时重新读取偏好，立刻生效
    window.addEventListener("pageshow", () => {
      settings = loadSettings();
      applySettings();
      buildTabs();
      startPolling();
    });
    // 离开页面时再存一次，兜住刷新、后退等没有点击链接的情况
    window.addEventListener("pagehide", () => {
      saveViewState();
      stopPolling();
    });
    // 从后台切回页面时立刻补查一次，避免错过整点更新窗口
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) pollForUpdates();
    });
  }
  bindSwipeNavigation();
}

// ---------------------------------------------------------------------------
// 日期与轮次
// ---------------------------------------------------------------------------
async function refreshDates() {
  try {
    const data = await api("/api/dates", {
      onRetry: () => {
        ui.updateTime.textContent = "网络波动，正在重试…";
      },
    });
    state.dates = Array.isArray(data.dates) ? data.dates : [];
    writeCache("dates", state.dates);
    if (!state.dates.length) {
      ui.updateTime.textContent = "暂无数据";
      renderEmpty("还没有采集数据。系统每小时跑一轮，稍后再来看看。");
      return;
    }
    await loadInitialSelection();
  } catch (error) {
    const cached = readCache("dates");
    if (cached && Array.isArray(cached.data) && cached.data.length) {
      state.dates = cached.data;
      showCacheBanner();
      ui.updateTime.textContent = "网络不佳，已载入缓存";
      await loadInitialSelection();
      return;
    }
    renderFatal(error);
  }
}

async function selectDate(date) {
  state.date = date;
  state.batch = "latest";
  state.roundPeriod = null;
  ui.datePicker.value = fromYYMMDD(date);
  closeRoundPicker();
  renderRoundPicker(null);
  await loadBoard();
}

/** 记录当前浏览状态，跳转设置页或离开页面时写入 sessionStorage */
function saveViewState() {
  if (!state.date) return;
  try {
    sessionStorage.setItem(VIEW_KEY, JSON.stringify({
      date: state.date,
      tab: state.tab,
      batch: state.batch,
      roundPeriod: state.roundPeriod,
      savedAt: Date.now(),
    }));
  } catch {
    // 隐私模式下存不了就跳过，不影响正常浏览
  }
}

function readViewState() {
  try {
    const raw = sessionStorage.getItem(VIEW_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** 恢复上次的日期 / 平台标签 / 轮次；数据已不存在的部分退回默认值 */
function applyViewState(saved) {
  const date = String(saved.date || "");
  if (!date || !state.dates.some((day) => day.date === date)) return false;

  const day = state.dates.find((item) => item.date === date);
  const batches = (day && day.batches) || [];
  let batch = saved.batch === "latest" ? "latest" : String(saved.batch || "latest");
  if (batch !== "latest" && !batches.some((item) => item.round_key === batch)) {
    batch = "latest";
  }

  state.date = date;
  state.batch = batch;
  state.roundPeriod = saved.roundPeriod === 0 || saved.roundPeriod === 1
    ? saved.roundPeriod
    : null;

  ui.datePicker.value = fromYYMMDD(date);
  closeRoundPicker();

  const tab = TABS.some((item) => item.id === saved.tab) ? saved.tab : "combined";
  selectTab(tab); // 内部会按 state 里的日期与轮次加载榜单
  return true;
}

/** 首次进入：优先恢复上次浏览状态，否则回到今天 */
async function loadInitialSelection() {
  const saved = readViewState();
  if (saved && applyViewState(saved)) return;
  const today = todayYYMMDD();
  const hasToday = state.dates.some((day) => day.date === today);
  await selectDate(hasToday ? today : state.dates[0].date);
}

function dayBatches() {
  const day = state.dates.find((item) => item.date === state.date);
  return day ? day.batches || [] : [];
}

function renderRoundPicker(currentKey) {
  const batches = dayBatches();
  if (batches.length <= 1) {
    ui.roundWrap.hidden = true;
    closeRoundPicker();
    return;
  }
  ui.roundWrap.hidden = false;
  const key = currentKey || (batches[0] && batches[0].round_key) || "";
  ui.roundTrigger.textContent = key ? roundLabel(key) : "--:--";

  const hour = key ? Number(key.slice(6, 8)) : 0;
  if (state.roundPeriod === null) state.roundPeriod = hour <= 12 ? 0 : 1;
  renderRoundPanel();
}

function renderRoundPanel() {
  const batches = dayBatches();
  const periods = [
    { id: 0, label: "00:00 - 12:00" },
    { id: 1, label: "13:00 - 24:00" },
  ];
  ui.roundPeriods.innerHTML = periods
    .map((period) => `<button type="button" class="round-opt${state.roundPeriod === period.id ? " is-active" : ""}"
      data-period="${period.id}" role="option" aria-selected="${state.roundPeriod === period.id}">${period.label}</button>`)
    .join("");

  const currentKey = state.board && state.board.batch ? state.board.batch.round_key : "";
  const hours = batches
    .map((batch) => ({ key: batch.round_key, hour: Number(batch.round_key.slice(6, 8)) }))
    .filter((entry) => (state.roundPeriod === 0 ? entry.hour <= 12 : entry.hour >= 13))
    .sort((left, right) => left.hour - right.hour);

  ui.roundHours.innerHTML = hours.length
    ? hours.map((entry) => `<button type="button" class="round-opt${entry.key === currentKey ? " is-active" : ""}"
        data-round="${esc(entry.key)}" role="option" aria-selected="${entry.key === currentKey}">${roundLabel(entry.key)}</button>`).join("")
    : '<span class="settings-item-desc" style="padding:8px 10px;">该时段暂无数据</span>';

  const selectedKey = state.batch !== "latest" ? state.batch : currentKey;
  ui.roundCurrent.textContent = selectedKey ? `当前：${roundLabel(selectedKey)}` : "当前：--:--";
}

function openRoundPicker() {
  ui.roundPanel.hidden = false;
  ui.roundTrigger.setAttribute("aria-expanded", "true");
  renderRoundPanel();
}

function closeRoundPicker() {
  if (!ui || !ui.roundPanel) return;
  ui.roundPanel.hidden = true;
  ui.roundTrigger.setAttribute("aria-expanded", "false");
}

function toggleRoundPicker() {
  if (ui.roundPanel.hidden) openRoundPicker();
  else closeRoundPicker();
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
// 移动端左右滑动切换平台
// ---------------------------------------------------------------------------
const SWIPE_MIN_X = 50;

/** 只在手机宽度启用；桌面与触屏笔记本保持原有交互 */
function swipeEnabled() {
  return window.matchMedia("(max-width: 768px)").matches;
}

/** 手势起点是否落在横向可滚动区域（标签栏、日期栏等） */
function insideHorizontalScroller(node) {
  for (let el = node; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 2) {
      const overflowX = getComputedStyle(el).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
  }
  return false;
}

function bindSwipeNavigation() {
  const area = document.querySelector(".page");
  if (!area) return;

  let startX = 0;
  let startY = 0;
  let tracking = false;

  area.addEventListener("touchstart", (event) => {
    tracking = false;
    if (!swipeEnabled() || event.touches.length !== 1) return;
    if (!ui.modal.hidden || !ui.itemModal.hidden) return;

    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest("#tabs, .tabs, .modal, input, select, textarea")) return;
    if (insideHorizontalScroller(target)) return;

    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
    tracking = true;
  }, { passive: true });

  area.addEventListener("touchend", (event) => {
    if (!tracking) return;
    tracking = false;
    if (!swipeEnabled()) return;
    if (!ui.modal.hidden || !ui.itemModal.hidden) return;
    if (!event.changedTouches.length) return;

    const dx = event.changedTouches[0].clientX - startX;
    const dy = event.changedTouches[0].clientY - startY;
    if (Math.abs(dx) < SWIPE_MIN_X || Math.abs(dx) <= Math.abs(dy) * 1.5) return;

    const index = TABS.findIndex((tab) => tab.id === state.tab);
    if (index < 0) return;
    const nextIndex = index + (dx < 0 ? 1 : -1);
    // 到达第一个 / 最后一个平台时不循环，也不做切换
    if (nextIndex < 0 || nextIndex >= TABS.length) return;

    event.preventDefault();
    const nextId = TABS[nextIndex].id;
    selectTab(nextId);
    const button = ui.tabs.querySelector(`[data-tab="${nextId}"]`);
    if (button) {
      window.requestAnimationFrame(() => {
        button.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
      });
    }
  }, { passive: false });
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
    const data = await api(`/api/board?${params.toString()}`, {
      onRetry: () => {
        ui.updateTime.textContent = "网络波动，正在重试…";
      },
    });
    state.board = data;
    writeCache(boardCacheName(), data);
    hideCacheBanner();
    ui.updateTime.textContent = `数据更新于 ${fmtTime(data.batch && data.batch.collected_at)}`;
    renderRoundPicker(data.batch ? data.batch.round_key : null);
    renderBoard(data);
  } catch (error) {
    const cached = readCache(boardCacheName());
    if (cached && cached.data) {
      state.board = cached.data;
      showCacheBanner();
      const when = cached.data.batch ? cached.data.batch.collected_at : "";
      ui.updateTime.textContent = `数据更新于 ${fmtTime(when)}（缓存）`;
      renderRoundPicker(cached.data.batch ? cached.data.batch.round_key : null);
      renderBoard(cached.data);
    } else {
      ui.updateTime.textContent = "数据加载失败";
      renderError(error);
    }
  } finally {
    setBusy(false);
  }
}

// ---------------------------------------------------------------------------
// 自动轮询：静默检查最新轮次，只有停留在今天时才替换
// ---------------------------------------------------------------------------
let pollTimer = 0;
let pollBusy = false;

function startPolling() {
  if (pollTimer) return;
  schedulePoll();
}

function stopPolling() {
  if (!pollTimer) return;
  clearTimeout(pollTimer);
  pollTimer = 0;
}

function schedulePoll() {
  pollTimer = window.setTimeout(async () => {
    pollTimer = 0;
    await pollForUpdates();
    schedulePoll();
  }, nextPollDelay());
}

/**
 * 下一次检查的等待时间：
 * - 当前处于整点后 01–05 分：2 分钟后继续检查；
 * - 其他时间：最多等 30 分钟，并尽量对齐到下一个整点后 01 分，
 *   保证每个整点的数据落库窗口都能被覆盖到。
 */
function nextPollDelay() {
  const now = new Date();
  const minute = now.getMinutes();
  if (minute >= POLL_BURST_FROM && minute <= POLL_BURST_TO) return POLL_BURST_MS;

  const next = new Date(now);
  next.setHours(now.getHours() + 1, POLL_BURST_FROM, 0, 0);
  return Math.min(POLL_INTERVAL_MS, next.getTime() - now.getTime());
}

async function pollForUpdates() {
  if (pollBusy || document.hidden) return;
  if (!state.date || state.date !== todayYYMMDD()) return;

  const date = state.date;
  const tab = state.tab;
  pollBusy = true;
  try {
    const datesData = await api("/api/dates", { retries: 0 });
    // 请求期间用户切了日期 / 标签，直接放弃这次刷新
    if (state.date !== date || state.tab !== tab) return;

    const dates = Array.isArray(datesData.dates) ? datesData.dates : [];
    const today = dates.find((day) => day.date === date);
    const batches = (today && today.batches) || [];
    if (!batches.length) return;
    state.dates = dates;

    const latestKey = batches
      .map((batch) => String(batch.round_key))
      .sort()
      .pop();
    const shownKey = state.board && state.board.batch ? state.board.batch.round_key : "";
    if (!latestKey || latestKey === shownKey) return;

    // 有新轮次：先给一个轻提示，再拉取榜单，至少停留 1.5 秒
    const toastStarted = Date.now();
    showToast();
    try {
      const params = new URLSearchParams({ date, batch: "latest", platform: tab });
      const data = await api(`/api/board?${params.toString()}`, { retries: 0 });
      if (state.date !== date || state.tab !== tab) return;
      const nextKey = data.batch ? data.batch.round_key : "";
      if (!nextKey || nextKey === shownKey) return;
      applySilentBoard(data);
    } finally {
      const remain = Math.max(0, 1500 - (Date.now() - toastStarted));
      window.setTimeout(hideToast, remain);
    }
  } catch {
    // 轮询失败静默忽略，不弹窗、不清屏
  } finally {
    pollBusy = false;
  }
}

/** 自动刷新前的轻提示；不遮挡页面，只在底部浮一小条 */
let toastHideTimer = 0;

function showToast(text = "发现最新数据，即将为您刷新…") {
  const toast = ui && ui.toast;
  if (!toast) return;
  if (toastHideTimer) {
    clearTimeout(toastHideTimer);
    toastHideTimer = 0;
  }
  toast.textContent = text;
  toast.hidden = false;
  void toast.offsetWidth;
  toast.classList.add("is-visible");
}

function hideToast() {
  const toast = ui && ui.toast;
  if (!toast) return;
  toast.classList.remove("is-visible");
  toastHideTimer = window.setTimeout(() => {
    toast.hidden = true;
    toastHideTimer = 0;
  }, 240);
}

/** 静默替换榜单：不显示骨架屏，直接重绘当前视图 */
function applySilentBoard(data) {
  state.batch = "latest";
  state.board = data;
  writeCache(boardCacheName(), data);
  hideCacheBanner();
  ui.updateTime.textContent = `数据更新于 ${fmtTime(data.batch && data.batch.collected_at)}`;
  renderRoundPicker(data.batch ? data.batch.round_key : null);
  renderBoard(data);
  if (state.tab !== "combined" && state.tab !== "all") {
    console.log("单平台自动更新成功");
  }
}

function renderBoard(data) {
  const items = Array.isArray(data.items) ? data.items : [];
  const platforms = Array.isArray(data.platforms) ? data.platforms : [];
  if (state.tab === "combined") renderCombined(items);
  else if (state.tab === "all") renderAll(platforms);
  else renderPlatform(items, state.tab);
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
 * 单平台条目：整行可点，打开详情弹层（含该词条历史趋势）。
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
  // 只展示当前启用的 9 个平台，忽略接口里可能残留的停用平台
  const allowed = new Set(PLATFORMS.map((platform) => platform.code));
  const visible = platforms.filter((platform) => allowed.has(platform.code));
  if (!visible.length) {
    renderEmpty("这一轮没有平台数据。");
    return;
  }
  ui.view.innerHTML = `<div class="all-grid">${visible.map(platformCard).join("")}</div>`;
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

function errorTitle(error) {
  const status = error && error.status ? `(状态码: ${error.status})` : "";
  return `数据加载失败${status}`;
}

function errorHint(error) {
  const message = error && error.message ? String(error.message) : "";
  if (!message || /^HTTP \d+$/.test(message)) return "";
  return message;
}

function renderError(error) {
  const hint = errorHint(error);
  ui.view.innerHTML = `<div class="state is-error">
    <p class="state-title">${esc(errorTitle(error))}</p>
    <p class="state-desc">请点击重试</p>
    ${hint ? `<p class="state-hint">${esc(hint)}</p>` : ""}
    <button type="button" class="btn" data-retry>重试</button>
  </div>`;
}

function renderFatal(error) {
  ui.updateTime.textContent = "无法连接数据服务";
  const hint = errorHint(error);
  ui.view.innerHTML = `<div class="state is-error">
    <p class="state-title">${esc(errorTitle(error))}</p>
    <p class="state-desc">请点击重试</p>
    ${hint ? `<p class="state-hint">${esc(hint)}</p>` : ""}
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

  itemCtx.item = item;
  itemCtx.platform = state.tab;
  itemCtx.days = 7;
  itemCtx.metric = settings.metric;
  itemCtx.trend = null;
  itemCtx.lastFocus = document.activeElement;

  resetDrag(ui.itemCard);
  renderItemModal();
  showOverlay(ui.itemModal);
  ui.itemClose.focus();
  loadItemTrend();
}

function renderItemModal() {
  const item = itemCtx.item;
  const href = safeUrl(item.url);
  const hot = fmtHot(item.hot_value);

  ui.itemBody.innerHTML = `
    <h2 class="modal-title" id="itemTitle" data-drag-handle>${esc(item.title)}</h2>
    <p class="modal-meta">${esc(platformName(itemCtx.platform))} 热榜 · 第 ${item.rank} 名</p>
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
    <div class="trend-bar">
      <div class="seg" role="group" aria-label="时间范围">
        ${[1, 7, 30].map((day) => `<button type="button" class="seg-btn${day === itemCtx.days ? " is-active" : ""}"
          data-item-days="${day}">${day} 天</button>`).join("")}
      </div>
      <div class="seg" role="group" aria-label="指标">
        <button type="button" class="seg-btn${itemCtx.metric === "rank" ? " is-active" : ""}"
          data-item-metric="rank">排名</button>
        <button type="button" class="seg-btn${itemCtx.metric === "heat" ? " is-active" : ""}"
          data-item-metric="heat">热度</button>
      </div>
    </div>
    <div class="chart-wrap" id="itemChartWrap"><p class="chart-empty">正在加载趋势…</p></div>
    ${href
      ? `<a class="btn-primary" href="${esc(href)}" target="_blank" rel="noopener noreferrer">前往平台查看原网页</a>`
      : `<span class="btn-primary is-disabled" aria-disabled="true">暂无原网页链接</span>`}
  `;
}

function updateItemControls() {
  for (const button of ui.itemBody.querySelectorAll("[data-item-days]")) {
    button.classList.toggle("is-active", Number(button.dataset.itemDays) === itemCtx.days);
  }
  for (const button of ui.itemBody.querySelectorAll("[data-item-metric]")) {
    button.classList.toggle("is-active", button.dataset.itemMetric === itemCtx.metric);
  }
}

async function loadItemTrend() {
  const wrap = ui.itemBody.querySelector("#itemChartWrap");
  if (!wrap) return;
  wrap.innerHTML = '<p class="chart-empty">正在加载趋势…</p>';

  const params = new URLSearchParams({
    platform: itemCtx.platform,
    title: itemCtx.item.title,
    days: String(itemCtx.days),
  });
  if (itemCtx.item.title_norm) params.set("title_norm", itemCtx.item.title_norm);

  try {
    itemCtx.trend = await api(`/api/trend?${params.toString()}`);
    drawItemTrend();
  } catch (error) {
    wrap.innerHTML = `<p class="chart-empty">趋势加载失败：${esc(error.message)}</p>`;
  }
}

async function drawItemTrend() {
  const wrap = ui.itemBody.querySelector("#itemChartWrap");
  if (!wrap) return;

  const points = (itemCtx.trend && itemCtx.trend.points) || [];
  if (!points.length) {
    wrap.innerHTML = '<p class="chart-empty">暂无历史数据（该词条还没有更早的记录）。</p>';
    return;
  }

  const metric = itemCtx.metric;
  const values = points.map((point) => (metric === "rank" ? point.rank : point.hot_value));
  if (metric === "heat" && values.every((value) => value === null || value === undefined)) {
    wrap.innerHTML = '<p class="chart-empty">该平台没有提供热度值，暂时只能看排名。</p>';
    return;
  }

  try {
    await ensureChart();
  } catch {
    wrap.innerHTML = '<p class="chart-empty">图表库加载失败，请检查网络后刷新重试。</p>';
    return;
  }

  if (itemChart) {
    itemChart.destroy();
    itemChart = null;
  }
  wrap.innerHTML = '<canvas id="itemTrendChart" aria-label="单平台趋势图"></canvas>';
  const canvas = wrap.querySelector("canvas");
  if (!canvas) return;

  const accent = cssVar("--accent", "#e23b3b");
  const grid = cssVar("--chart-grid", "rgba(0,0,0,0.06)");
  const muted = cssVar("--muted", "#71757e");
  const isRank = metric === "rank";

  itemChart = new window.Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels: points.map((point) => fmtShort(point.collected_at)),
      datasets: [{
        label: isRank ? "排名" : "热度",
        data: values,
        borderColor: accent,
        backgroundColor: cssVar("--accent-weak", "rgba(226,59,59,0.1)"),
        borderWidth: 2,
        pointRadius: 3,
        pointBackgroundColor: accent,
        tension: settings.chartStyle === "smooth" ? 0.35 : 0,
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
            label: (context) => {
              if (context.parsed.y === null) return "未上榜";
              return isRank ? `第 ${context.parsed.y} 名` : `热度 ${fmtHot(context.parsed.y)}`;
            },
          },
        },
      },
      scales: {
        y: isRank
          ? {
            reverse: true,
            min: 1,
            ticks: { precision: 0, color: muted, callback: (value) => `#${value}` },
            grid: { color: grid },
          }
          : {
            beginAtZero: true,
            ticks: { color: muted, callback: (value) => fmtHot(value) },
            grid: { color: grid },
          },
        x: {
          grid: { display: false },
          ticks: { color: muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
        },
      },
    },
  });
}

function closeItem() {
  hideOverlay(ui.itemModal);
  if (itemChart) {
    itemChart.destroy();
    itemChart = null;
  }
  if (itemCtx.lastFocus && itemCtx.lastFocus.focus) itemCtx.lastFocus.focus();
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

  resetDrag(ui.modalCard);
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
    <h2 class="modal-title" id="modalTitle" data-drag-handle>${esc(event.title)}</h2>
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
        borderColor: cssVar("--accent", "#e23b3b"),
        backgroundColor: cssVar("--accent-weak", "rgba(226,59,59,0.1)"),
        borderWidth: 2,
        pointRadius: 3,
        pointBackgroundColor: cssVar("--accent", "#e23b3b"),
        tension: settings.chartStyle === "smooth" ? 0.35 : 0,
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
          reverse: true,
          min: 1,
          ticks: {
            precision: 0,
            color: cssVar("--muted", "#71757e"),
            callback: (value) => `#${value}`,
          },
          grid: { color: cssVar("--chart-grid", "rgba(0,0,0,0.06)") },
        },
        x: {
          grid: { display: false },
          ticks: {
            color: cssVar("--muted", "#71757e"),
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: 8,
          },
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
