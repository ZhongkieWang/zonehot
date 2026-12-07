/**
 * 趋势范围与事件生命周期计算
 * 首页详情弹窗和搜索页共用，避免两处各写一份。
 */

// 30 天暂不开放：数据积累满 30 天后再加回该数组
export const TREND_RANGES = [1, 7];

export function normalizeRange(days) {
  const value = Number(days);
  return TREND_RANGES.includes(value) ? value : 7;
}

/** 7 天视图按天聚合：每天取排名最好的那一轮；1 天保持小时点 */
export function aggregatePoints(points, days) {
  const list = Array.isArray(points) ? points : [];
  if (days < 7) return list;
  const byDay = new Map();
  for (const point of list) {
    const day = String(point.collected_at || "").slice(0, 10);
    if (!day) continue;
    const current = byDay.get(day);
    const rank = Number.isFinite(point.rank) ? point.rank : Number.POSITIVE_INFINITY;
    const currentRank = current && Number.isFinite(current.rank)
      ? current.rank
      : Number.POSITIVE_INFINITY;
    if (!current || rank < currentRank) byDay.set(day, point);
  }
  return [...byDay.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([, point]) => point);
}

/** 实际覆盖天数：从最早数据到最晚数据 */
export function coverageDays(points, firstSeen) {
  const dates = (points || [])
    .map((point) => String(point.collected_at || "").slice(0, 10))
    .filter(Boolean);
  if (firstSeen) dates.push(String(firstSeen).slice(0, 10));
  if (!dates.length) return 0;
  dates.sort();
  const first = Date.parse(dates[0]);
  const last = Date.parse(dates[dates.length - 1]);
  if (!Number.isFinite(first) || !Number.isFinite(last)) return 0;
  return Math.max(1, Math.round((last - first) / 86400000) + 1);
}

/** 横轴标签：1 天 HH:00，7 天 MM-DD */
export function rangeLabel(iso, days) {
  const text = String(iso || "");
  return days >= 7 ? text.slice(5, 10) : `${text.slice(11, 13)}:00`;
}

/**
 * 生命周期四项：首现 / 累计在榜 / 最高排名 / 当前状态。
 * 拿不到的字段返回 null，由调用方显示「暂无」。
 */
export function computeLifecycle(data, points, currentBatchAt) {
  const event = (data && data.event) || {};
  const list = Array.isArray(points) ? points : [];

  const firstSeen = event.first_seen || null;
  const durationHours = Number.isFinite(data && data.duration_hours)
    ? data.duration_hours
    : null;

  const ranks = list.map((point) => point.rank).filter((rank) => Number.isFinite(rank));
  if (Number.isFinite(event.last_rank)) ranks.push(event.last_rank);
  const peakRank = ranks.length ? Math.min(...ranks) : null;

  let status = null;
  if (event.last_seen && currentBatchAt) {
    status = event.last_seen === currentBatchAt ? "在榜" : "已掉出";
  } else if (event.last_seen) {
    const age = Date.now() - Date.parse(event.last_seen);
    status = Number.isFinite(age) && age >= 0 && age <= 2 * 3600 * 1000 ? "在榜" : "已掉出";
  }

  return { firstSeen, durationHours, peakRank, status };
}
