/**
 * 零号热搜（ZoneHot）· 只读 API Worker
 *
 * 职责：把 Cloudflare D1 包成只读 JSON 接口给静态站前端使用，
 * 前端因此不持有任何数据库凭据。
 *
 * 硬约束：
 *   * 只允许 SELECT；
 *   * D1 通过 Binding 访问（变量名 DB），不使用任何 Token；
 *   * CORS 白名单来自环境变量 ALLOWED_ORIGINS（逗号分隔）；
 *   * 参数非法返回 400、找不到返回 404、内部异常返回 500 且不泄露堆栈。
 *
 * 接口一览（snake_case，与 D1 列名一致）：
 *
 *   GET /                                  服务信息 + 接口清单
 *   GET /api/dates?from=YYMMDD&to=YYMMDD
 *   GET /api/board?date=&batch=&platform=
 *   GET /api/event?id= 或 ?event_key=
 *   GET /api/trend?event_key=&days=        事件维度
 *   GET /api/trend?platform=&title=&days=  单平台词条维度
 *
 * change：与上一轮批次比较，正数=名次上升，负数=下降，0=持平，null=新上榜。
 */

const JSON_TYPE = "application/json; charset=utf-8";
const CACHE_SECONDS = 120;        // 浏览器缓存 120 秒
const DEFAULT_TOP_N = 50;         // config.TOP_N_SHOW 的兜底值
const MAX_BATCH_ROWS = 500;       // /api/dates 单次最多返回的轮次数
const ROUND_KEY_RE = /^\d{8}$/;
const DATE_RE = /^\d{6}$/;
const ALLOWED_DAYS = new Set([1, 7, 30]);

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);

    // 预检请求
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "GET") {
      return fail(cors, 405, "method_not_allowed", "只支持 GET");
    }
    if (!env.DB) {
      return fail(cors, 500, "d1_binding_missing", "Worker 没有绑定 D1，请检查变量名是否为 DB");
    }

    const url = new URL(request.url);
    try {
      switch (url.pathname) {
        case "/":
        case "/api":
          return ok(serviceInfo(), cors);
        case "/api/dates":
          return ok(await handleDates(url, env), cors);
        case "/api/board":
          return ok(await handleBoard(url, env), cors);
        case "/api/event":
          return ok(await handleEvent(url, env), cors);
        case "/api/trend":
          return ok(await handleTrend(url, env), cors);
        default:
          return fail(cors, 404, "not_found", "未知路径");
      }
    } catch (err) {
      if (err instanceof HttpError) {
        return fail(cors, err.status, err.code, err.message);
      }
      // 不把堆栈返回给浏览器，只打 Worker 日志
      console.error("unhandled", err && err.stack ? err.stack : err);
      return fail(cors, 500, "internal_error", "服务内部错误，请查看 Worker 日志");
    }
  },
};

// ---------------------------------------------------------------------------
// 响应与 CORS
// ---------------------------------------------------------------------------
function ok(data, cors) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      ...cors,
      "content-type": JSON_TYPE,
      // 数据每小时更新一次，120 秒缓存足够，也能挡住异常高频刷新
      "cache-control": `public, max-age=${CACHE_SECONDS}`,
    },
  });
}

function fail(cors, status, code, message) {
  return new Response(JSON.stringify({ error: code, message }), {
    status,
    headers: { ...cors, "content-type": JSON_TYPE, "cache-control": "no-store" },
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const headers = {
    "access-control-allow-methods": "GET,OPTIONS",
    "access-control-allow-headers": "Content-Type",
    "access-control-max-age": "86400",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    vary: "Origin",
  };

  // 白名单为空时不下发 ACAO：浏览器跨域会被拦，但直接打开 URL 仍可调试
  if (origin && (allowed.includes(origin) || allowed.includes("*"))) {
    headers["access-control-allow-origin"] = origin;
  }
  return headers;
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function badRequest(code, message) {
  return new HttpError(400, code, message);
}

// ---------------------------------------------------------------------------
// D1 小工具
// ---------------------------------------------------------------------------
async function all(env, sql, params = []) {
  const statement = params.length ? env.DB.prepare(sql).bind(...params) : env.DB.prepare(sql);
  const result = await statement.all();
  return result.results || [];
}

async function first(env, sql, params = []) {
  const statement = params.length ? env.DB.prepare(sql).bind(...params) : env.DB.prepare(sql);
  return (await statement.first()) || null;
}

async function loadPlatforms(env) {
  const rows = await all(
    env,
    "SELECT code, name, weight, max_items, sort_order FROM platforms WHERE enabled = 1 ORDER BY sort_order",
  );
  const map = new Map();
  for (const row of rows) map.set(row.code, row);
  return { rows, map };
}

async function readTopN(env) {
  const row = await first(env, "SELECT value FROM config WHERE key = 'TOP_N_SHOW'");
  const parsed = Number.parseInt(row?.value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TOP_N;
  return Math.min(parsed, 100);
}

/** 每轮间隔（小时）：1 = 每小时一轮，2 = 每两小时一轮；用于计算在榜时长 */
async function readSlotHours(env) {
  const row = await first(env, "SELECT value FROM config WHERE key = 'ROUND_SLOT_HOURS'");
  const parsed = Number.parseInt(row?.value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------
function requireDate(url) {
  const date = url.searchParams.get("date");
  if (!date) throw badRequest("missing_date", "缺少 date 参数（YYMMDD）");
  if (!DATE_RE.test(date)) throw badRequest("invalid_date", "date 必须是 6 位数字 YYMMDD");
  return date;
}

async function resolveBatch(env, date, batchParam) {
  if (batchParam && batchParam !== "latest") {
    if (!ROUND_KEY_RE.test(batchParam)) {
      throw badRequest("invalid_batch", "batch 只能是 latest 或 8 位 round_key（YYMMDDHH）");
    }
    if (batchParam.slice(0, 6) !== date) {
      throw badRequest("batch_date_mismatch", "batch 与 date 不属于同一天");
    }
    return await first(
      env,
      `SELECT id, round_key, collected_at, status, event_count, platform_ok
         FROM batches WHERE round_key = ?`,
      [batchParam],
    );
  }
  return await first(
    env,
    `SELECT id, round_key, collected_at, status, event_count, platform_ok
       FROM batches WHERE substr(round_key, 1, 6) = ?
       ORDER BY round_key DESC LIMIT 1`,
    [date],
  );
}

async function previousBatch(env, roundKey) {
  return await first(
    env,
    "SELECT id, round_key FROM batches WHERE round_key < ? ORDER BY round_key DESC LIMIT 1",
    [roundKey],
  );
}

/** 北京时间 ISO 串（与 D1 里 collected_at 的格式保持一致，便于字符串比较） */
function beijingIso(timestamp) {
  const shifted = new Date(timestamp + 8 * 3600 * 1000);
  const pad = (value) => String(value).padStart(2, "0");
  const y = shifted.getUTCFullYear();
  const m = pad(shifted.getUTCMonth() + 1);
  const d = pad(shifted.getUTCDate());
  const hh = pad(shifted.getUTCHours());
  const mm = pad(shifted.getUTCMinutes());
  const ss = pad(shifted.getUTCSeconds());
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`;
}

function changeOf(currentRank, previousRank) {
  if (previousRank === undefined || previousRank === null) return null; // 新上榜
  return previousRank - currentRank;
}

// ---------------------------------------------------------------------------
// GET /api/dates
// ---------------------------------------------------------------------------
async function handleDates(url, env) {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (from && !DATE_RE.test(from)) throw badRequest("invalid_from", "from 必须是 6 位数字 YYMMDD");
  if (to && !DATE_RE.test(to)) throw badRequest("invalid_to", "to 必须是 6 位数字 YYMMDD");
  if (from && to && from > to) throw badRequest("invalid_range", "from 不能晚于 to");

  const where = [];
  const params = [];
  if (from) {
    where.push("substr(round_key, 1, 6) >= ?");
    params.push(from);
  }
  if (to) {
    where.push("substr(round_key, 1, 6) <= ?");
    params.push(to);
  }

  let sql =
    "SELECT round_key, collected_at, status, event_count, platform_ok FROM batches";
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY round_key DESC LIMIT ?";
  params.push(MAX_BATCH_ROWS);

  const rows = await all(env, sql, params);

  const byDate = new Map();
  for (const row of rows) {
    const date = row.round_key.slice(0, 6);
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push({
      round_key: row.round_key,
      collected_at: row.collected_at,
      status: row.status,
      event_count: row.event_count,
      platform_ok: row.platform_ok,
    });
  }

  return {
    dates: [...byDate.entries()].map(([date, batches]) => ({ date, batches })),
    from: from || null,
    to: to || null,
  };
}

// ---------------------------------------------------------------------------
// GET /api/board
// ---------------------------------------------------------------------------
async function handleBoard(url, env) {
  const date = requireDate(url);
  const batchParam = url.searchParams.get("batch") || "latest";
  const platform = url.searchParams.get("platform") || "combined";

  const batch = await resolveBatch(env, date, batchParam);
  if (!batch) throw new HttpError(404, "batch_not_found", "没有找到该日期的批次数据");

  const { rows: platforms, map: platformMap } = await loadPlatforms(env);
  const base = {
    batch: {
      round_key: batch.round_key,
      collected_at: batch.collected_at,
      status: batch.status,
      event_count: batch.event_count,
      platform_ok: batch.platform_ok,
    },
    platform,
  };

  if (platform === "combined") {
    return { ...base, ...(await boardCombined(env, batch, platforms, platformMap)) };
  }
  if (platform === "all") {
    return { ...base, ...(await boardAll(env, batch, platforms)) };
  }
  if (!platformMap.has(platform)) {
    throw badRequest("unknown_platform", "未知平台（可用 combined / all / 平台 code）");
  }
  return { ...base, ...(await boardPlatform(env, batch, platform, platformMap)) };
}

async function boardCombined(env, batch, platforms, platformMap) {
  const topN = await readTopN(env);
  const rows = await all(
    env,
    `SELECT s.rank, s.score, s.platform_count, e.id AS event_id, e.event_key, e.rep_title
       FROM event_scores s
       JOIN events e ON e.id = s.event_id
      WHERE s.batch_id = ?
      ORDER BY s.rank
      LIMIT ?`,
    [batch.id, topN],
  );

  const members = await all(
    env,
    "SELECT event_id, platform_code, rank FROM event_members WHERE batch_id = ?",
    [batch.id],
  );
  const badges = new Map();
  for (const member of members) {
    if (!badges.has(member.event_id)) badges.set(member.event_id, []);
    badges.get(member.event_id).push({
      platform: member.platform_code,
      name: platformMap.get(member.platform_code)?.name || member.platform_code,
      rank: member.rank,
      weight: platformMap.get(member.platform_code)?.weight || 0,
    });
  }

  const prev = await previousBatch(env, batch.round_key);
  const prevRanks = new Map();
  if (prev) {
    const prevRows = await all(env, "SELECT event_id, rank FROM event_scores WHERE batch_id = ?", [
      prev.id,
    ]);
    for (const row of prevRows) prevRanks.set(row.event_id, row.rank);
  }

  const items = rows.map((row) => ({
    rank: row.rank,
    score: row.score,
    platform_count: row.platform_count,
    event_id: row.event_id,
    event_key: row.event_key,
    title: row.rep_title,
    change: changeOf(row.rank, prevRanks.get(row.event_id)),
    badges: (badges.get(row.event_id) || [])
      .sort((a, b) => b.weight - a.weight || a.rank - b.rank)
      .map(({ weight, ...rest }) => rest),
  }));

  return { top_n: topN, previous_batch: prev ? prev.round_key : null, items };
}

async function boardPlatform(env, batch, platformCode, platformMap) {
  const maxItems = platformMap.get(platformCode)?.max_items || 30;
  const rows = await all(
    env,
    `SELECT rank, title, hot_value, url, title_norm
       FROM raw_items
      WHERE batch_id = ? AND platform_code = ?
      ORDER BY rank
      LIMIT ?`,
    [batch.id, platformCode, maxItems],
  );

  const prev = await previousBatch(env, batch.round_key);
  const prevRanks = new Map();
  if (prev) {
    const prevRows = await all(
      env,
      "SELECT title_norm, rank FROM raw_items WHERE batch_id = ? AND platform_code = ?",
      [prev.id, platformCode],
    );
    for (const row of prevRows) prevRanks.set(row.title_norm, row.rank);
  }

  return {
    previous_batch: prev ? prev.round_key : null,
    items: rows.map((row) => ({
      rank: row.rank,
      title: row.title,
      title_norm: row.title_norm,
      hot_value: row.hot_value,
      url: row.url,
      change: changeOf(row.rank, prevRanks.get(row.title_norm)),
    })),
  };
}

async function boardAll(env, batch, platforms) {
  const rows = await all(
    env,
    `SELECT r.platform_code, r.rank, r.title, r.hot_value, r.url, r.title_norm
       FROM raw_items r
       JOIN platforms p ON p.code = r.platform_code
      WHERE r.batch_id = ?
      ORDER BY p.sort_order, r.rank`,
    [batch.id],
  );

  const prev = await previousBatch(env, batch.round_key);
  const prevRanks = new Map();
  if (prev) {
    const prevRows = await all(
      env,
      "SELECT platform_code, title_norm, rank FROM raw_items WHERE batch_id = ?",
      [prev.id],
    );
    for (const row of prevRows) prevRanks.set(`${row.platform_code}|${row.title_norm}`, row.rank);
  }

  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.platform_code)) grouped.set(row.platform_code, []);
    grouped.get(row.platform_code).push({
      rank: row.rank,
      title: row.title,
      title_norm: row.title_norm,
      hot_value: row.hot_value,
      url: row.url,
      change: changeOf(row.rank, prevRanks.get(`${row.platform_code}|${row.title_norm}`)),
    });
  }

  return {
    previous_batch: prev ? prev.round_key : null,
    platforms: platforms
      .filter((platform) => grouped.has(platform.code))
      .map((platform) => ({
        code: platform.code,
        name: platform.name,
        items: grouped.get(platform.code),
      })),
  };
}

// ---------------------------------------------------------------------------
// GET /api/event
// ---------------------------------------------------------------------------
async function handleEvent(url, env) {
  const idParam = url.searchParams.get("id");
  const keyParam = url.searchParams.get("event_key");
  if (!idParam && !keyParam) {
    throw badRequest("missing_event", "需要 id 或 event_key 之一");
  }

  let event;
  if (idParam) {
    const id = Number.parseInt(idParam, 10);
    if (!Number.isFinite(id) || id <= 0) throw badRequest("invalid_id", "id 必须是正整数");
    event = await first(env, "SELECT * FROM events WHERE id = ?", [id]);
  } else {
    event = await first(env, "SELECT * FROM events WHERE event_key = ?", [keyParam]);
  }
  if (!event) throw new HttpError(404, "event_not_found", "事件不存在");

  const countRow = await first(
    env,
    "SELECT COUNT(DISTINCT batch_id) AS total FROM event_scores WHERE event_id = ?",
    [event.id],
  );
  const batchesOnList = Number(countRow?.total || 0);
  const slotHours = await readSlotHours(env);

  const latest = await first(
    env,
    "SELECT batch_id, rank, score FROM event_scores WHERE event_id = ? ORDER BY batch_id DESC LIMIT 1",
    [event.id],
  );

  const members = latest
    ? await all(
        env,
        `SELECT m.platform_code, m.rank, r.title, r.url, r.hot_value
           FROM event_members m
           JOIN raw_items r ON r.id = m.raw_id
          WHERE m.event_id = ? AND m.batch_id = ?
          ORDER BY m.rank`,
        [event.id, latest.batch_id],
      )
    : [];

  return {
    event: {
      id: event.id,
      event_key: event.event_key,
      title: event.rep_title,
      first_seen: event.first_seen,
      last_seen: event.last_seen,
      platform_count: event.platform_count,
      last_rank: latest?.rank ?? event.last_rank,
      last_score: latest?.score ?? event.last_score,
    },
    // 在榜时长 = 上榜批次数 × 每轮间隔（1 小时或 2 小时，取自 config）
    batches_on_list: batchesOnList,
    duration_hours: batchesOnList * slotHours,
    members: members.map((member) => ({
      platform: member.platform_code,
      rank: member.rank,
      title: member.title,
      url: member.url,
      hot_value: member.hot_value,
    })),
  };
}

// ---------------------------------------------------------------------------
// GET /api/trend
// ---------------------------------------------------------------------------
async function handleTrend(url, env) {
  const daysParam = Number.parseInt(url.searchParams.get("days") || "7", 10);
  if (!ALLOWED_DAYS.has(daysParam)) {
    throw badRequest("invalid_days", "days 只能是 1 / 7 / 30");
  }

  // 单平台词条维度：?platform=weibo&title=...
  const platformCode = url.searchParams.get("platform");
  const title = url.searchParams.get("title");
  if (platformCode && title) {
    return await trendByItem(env, platformCode, title, url.searchParams.get("title_norm"), daysParam);
  }
  if (platformCode || title) {
    throw badRequest("incomplete_item", "platform 与 title 需要同时提供");
  }

  const key = url.searchParams.get("event_key");
  if (!key) throw badRequest("missing_event_key", "缺少 event_key（或 platform + title）");

  const event = await first(
    env,
    "SELECT id, event_key, rep_title, first_seen, last_seen FROM events WHERE event_key = ?",
    [key],
  );
  if (!event) throw new HttpError(404, "event_not_found", "事件不存在");

  const cutoff = beijingIso(Date.now() - daysParam * 24 * 3600 * 1000);

  const rows = await all(
    env,
    `SELECT s.batch_id, s.rank, s.score, s.platform_count, b.round_key, b.collected_at
       FROM event_scores s
       JOIN batches b ON b.id = s.batch_id
      WHERE s.event_id = ? AND b.collected_at >= ?
      ORDER BY b.collected_at`,
    [event.id, cutoff],
  );

  const memberRows = await all(
    env,
    `SELECT m.batch_id, m.platform_code, m.rank
       FROM event_members m
       JOIN batches b ON b.id = m.batch_id
      WHERE m.event_id = ? AND b.collected_at >= ?
      ORDER BY m.batch_id, m.rank`,
    [event.id, cutoff],
  );

  const platformByBatch = new Map();
  for (const member of memberRows) {
    if (!platformByBatch.has(member.batch_id)) platformByBatch.set(member.batch_id, {});
    platformByBatch.get(member.batch_id)[member.platform_code] = member.rank;
  }

  return {
    event: {
      event_key: event.event_key,
      title: event.rep_title,
      first_seen: event.first_seen,
      last_seen: event.last_seen,
    },
    days: daysParam,
    points: rows.map((row) => ({
      round_key: row.round_key,
      collected_at: row.collected_at,
      rank: row.rank,
      score: row.score,
      platform_count: row.platform_count,
      platforms: platformByBatch.get(row.batch_id) || {},
    })),
  };
}

/**
 * 单平台词条历史：同一平台、同一标题（优先用归一化标题）在各轮的名次与热度。
 * 同一轮里若出现多条同名，只取名次最好的那条。
 */
async function trendByItem(env, platformCode, title, titleNorm, days) {
  const { map } = await loadPlatforms(env);
  if (!map.has(platformCode)) {
    throw badRequest("unknown_platform", "未知平台");
  }

  const cleanTitle = String(title).trim();
  if (!cleanTitle || cleanTitle.length > 200) {
    throw badRequest("invalid_title", "title 长度需在 1-200 之间");
  }

  const norm = titleNorm ? String(titleNorm).trim().slice(0, 300) : "";
  const cutoff = beijingIso(Date.now() - days * 24 * 3600 * 1000);

  const rows = norm
    ? await all(
        env,
        `SELECT r.batch_id, r.rank, r.hot_value, b.round_key, b.collected_at
           FROM raw_items r
           JOIN batches b ON b.id = r.batch_id
          WHERE r.platform_code = ? AND r.title_norm = ? AND b.collected_at >= ?
          ORDER BY b.collected_at`,
        [platformCode, norm, cutoff],
      )
    : await all(
        env,
        `SELECT r.batch_id, r.rank, r.hot_value, b.round_key, b.collected_at
           FROM raw_items r
           JOIN batches b ON b.id = r.batch_id
          WHERE r.platform_code = ? AND r.title = ? AND b.collected_at >= ?
          ORDER BY b.collected_at`,
        [platformCode, cleanTitle, cutoff],
      );

  const byBatch = new Map();
  for (const row of rows) {
    const previous = byBatch.get(row.batch_id);
    if (!previous || row.rank < previous.rank) byBatch.set(row.batch_id, row);
  }

  return {
    platform: platformCode,
    days,
    points: [...byBatch.values()].map((row) => ({
      round_key: row.round_key,
      collected_at: row.collected_at,
      rank: row.rank,
      hot_value: row.hot_value,
    })),
  };
}

// ---------------------------------------------------------------------------
// GET /
// ---------------------------------------------------------------------------
function serviceInfo() {
  return {
    service: "zonehot-api",
    version: "v1.1.7",
    note: "只读接口；数据来自 Cloudflare D1，默认每小时更新一轮",
    endpoints: [
      "/api/dates?from=YYMMDD&to=YYMMDD",
      "/api/board?date=YYMMDD&batch=latest&platform=combined|all|<code>",
      "/api/event?id=<int> 或 ?event_key=<key>",
      "/api/trend?event_key=<key>&days=1|7|30",
      "/api/trend?platform=<code>&title=<文本>&days=1|7|30",
    ],
  };
}
