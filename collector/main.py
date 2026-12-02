"""采集调度入口。

一轮完整流程：

1. **采集**：按 ``platforms.source_type`` 分派（official / dailyhot），
   并发上限 5、单次超时 10s、失败重试 2 次（指数退避），单平台失败只进 errors；
2. **合并**：``merge.merge_round`` 做归一化 → 关键词 → 跨平台聚类 →
   跨轮回连 → 综合分排名（参数读 D1 ``config``，缺省与 seed 一致）；
3. **落库**：``batches``(pending) → ``raw_items`` → ``events``/``event_members`` →
   ``event_scores`` → ``batches``(success/partial)；任一步失败都会把批次标成
   ``failed`` 并保留已写数据；
4. **展示**：命令行打印综合榜，``--json-out`` 导出整轮结果。

用法::

    # 只看合并结果，不写库
    python -m collector.main --from-json round.json --dry-run --top 20

    # 真实采集 + 写 D1（需要 D1_* 三个环境变量）
    python -m collector.main --limit 30

    # 只跑指定平台
    python -m collector.main --platforms weibo,douyin,baidu

环境变量：
    D1_ACCOUNT_ID / D1_DATABASE_ID / D1_API_TOKEN   三者齐全才会读写 D1
    DAILYHOT_BASE                                   DailyHotApi Base URL
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional
from zoneinfo import ZoneInfo

if __package__ in (None, ""):  # 支持 `python collector/main.py` 直接跑
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from collector import archive, merge
from collector.d1 import D1Client, D1Error
from collector.merge import MergeParams, MergedEvent
from collector.sources import baidu, bilibili, dailyhot, douyin, weibo, zhihu
from collector.sources.base import COLUMNS, RawItem, SourceError

logger = logging.getLogger("zonehot.collector")

try:  # Linux / macOS 与 Actions runner 自带 tzdata
    TZ = ZoneInfo("Asia/Shanghai")
except Exception:  # Windows 未装 tzdata 包时退回固定 +08:00（中国无夏令时）
    TZ = timezone(timedelta(hours=8))

ROUND_SLOT_HOURS = 1          # 轮次槽位宽度；运行时以 config.ROUND_SLOT_HOURS 为准
DEFAULT_WORKERS = 5           # 并发上限
DEFAULT_TIMEOUT = 10.0        # 单平台超时
DEFAULT_RETRIES = 2           # 失败后再试 2 次，合计最多 3 次
DEFAULT_BACKOFF = 1.0         # 指数退避基数：1s、2s
DEFAULT_TOP = 20              # 命令行展示条数

#: 官方直连的 5 个平台。DailyHotApi 的 8 个走 sources/dailyhot.py。
OFFICIAL_MODULES = {
    "weibo": weibo,
    "douyin": douyin,
    "zhihu": zhihu,
    "bilibili": bilibili,
    "baidu": baidu,
}

#: D1 config 不可用时的兜底参数，必须与 sql/seed.sql 保持一致
DEFAULT_CONFIG: dict[str, str] = {
    "KEY_OVERLAP_MIN": "2",
    "TITLE_SIM_MIN": "0.5",
    "SIMILARITY_METRIC": "difflib",
    "COOC_BONUS": "0.1",
    "TOP_N_SHOW": "50",
    "KEYWORD_TOP_K": "8",
    "EVENT_MATCH_WINDOW_HOURS": "48",
    "ROUND_SLOT_HOURS": "1",
    "TIMEZONE": "Asia/Shanghai",
    "TITLE_STRIP_SUFFIXES": '["热搜","热榜","爆","新"]',
    "SCHEMA_VERSION": "1",
}


@dataclass(frozen=True)
class Platform:
    """``platforms`` 表的一行（只取采集需要的字段）。"""

    code: str
    name: str
    weight: float
    source_type: str          # official | dailyhot | disabled
    endpoint: str = ""
    route: str = ""
    max_items: int = 30
    sort_order: int = 0


#: D1 不可用时的兜底平台表，必须与 sql/seed.sql 保持一致。
DEFAULT_PLATFORMS: tuple[Platform, ...] = (
    Platform("weibo", "微博", 1.00, "official", "https://weibo.com/ajax/side/hotSearch", "", 30, 1),
    Platform("douyin", "抖音", 0.95, "official", "https://www.douyin.com/aweme/v1/web/hot/search/list/", "", 30, 2),
    Platform("baidu", "百度", 0.90, "official", "https://top.baidu.com/api/board?platform=wise&tab=realtime", "", 30, 3),
    Platform("zhihu", "知乎", 0.80, "official", "https://api.zhihu.com/topstory/hot-list?limit=30", "", 30, 4),
    Platform("bilibili", "B站", 0.80, "official", "https://api.bilibili.com/x/web-interface/search/square?limit=20", "", 20, 5),
    Platform("toutiao", "今日头条", 0.75, "dailyhot", "", "/toutiao", 30, 6),
    Platform("tieba", "百度贴吧", 0.70, "dailyhot", "", "/tieba", 30, 7),
    Platform("newsqq", "腾讯新闻", 0.70, "dailyhot", "", "/newsqq", 30, 8),
    Platform("netease", "网易新闻", 0.70, "dailyhot", "", "/netease-news", 30, 9),
    Platform("sina", "新浪新闻", 0.70, "dailyhot", "", "/sina-news", 30, 10),
    Platform("thepaper", "澎湃新闻", 0.70, "dailyhot", "", "/thepaper", 30, 11),
    Platform("kuaishou", "快手", 0.65, "dailyhot", "", "/kuaishou", 30, 12),
    Platform("hupu", "虎扑", 0.55, "dailyhot", "", "/hupu", 30, 13),
)


@dataclass
class PlatformResult:
    code: str
    name: str
    source_type: str
    ok: bool
    items: list[RawItem] = field(default_factory=list)
    error: str = ""
    attempts: int = 0
    elapsed: float = 0.0

    def summary(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "name": self.name,
            "source_type": self.source_type,
            "ok": self.ok,
            "count": len(self.items),
            "attempts": self.attempts,
            "elapsed": round(self.elapsed, 2),
            "error": self.error,
        }

    def as_dict(self) -> dict[str, Any]:
        payload = self.summary()
        payload["items"] = [item.as_dict() for item in self.items]
        return payload


@dataclass
class RoundResult:
    round_key: str
    collected_at: str
    started_at: str
    finished_at: str
    duration: float
    results: list[PlatformResult] = field(default_factory=list)

    @property
    def ok_count(self) -> int:
        return sum(1 for item in self.results if item.ok)

    @property
    def total_items(self) -> int:
        return sum(len(item.items) for item in self.results)

    @property
    def errors(self) -> list[dict[str, Any]]:
        return [
            {"platform": item.code, "attempts": item.attempts, "error": item.error}
            for item in self.results
            if not item.ok
        ]

    def items_by_platform(self) -> dict[str, list[RawItem]]:
        return {item.code: item.items for item in self.results}

    def as_dict(self) -> dict[str, Any]:
        return {
            "round_key": self.round_key,
            "collected_at": self.collected_at,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "duration": round(self.duration, 2),
            "summary": {
                "platforms": len(self.results),
                "ok": self.ok_count,
                "failed": len(self.results) - self.ok_count,
                "items": self.total_items,
            },
            "platforms": [item.as_dict() for item in self.results],
            "errors": self.errors,
        }


class RoundExists(RuntimeError):
    """本轮 round_key 已写入过（同一槽位不重复写入）。"""


# ---------------------------------------------------------------------------
# 平台清单 / 配置：D1 优先，内置表兜底
# ---------------------------------------------------------------------------
def load_platforms(client: Optional[D1Client] = None) -> list[Platform]:
    """读取启用中的平台清单；D1 读不到时退回 :data:`DEFAULT_PLATFORMS`。"""
    if client is not None and client.configured:
        try:
            rows = client.query(
                "SELECT code, name, weight, enabled, source_type, endpoint, route, "
                "max_items, sort_order FROM platforms WHERE enabled = 1 ORDER BY sort_order"
            )
            platforms = [_row_to_platform(row) for row in rows]
            platforms = [item for item in platforms if item.source_type != "disabled"]
            if platforms:
                logger.info("平台清单来自 D1（%d 个）", len(platforms))
                return platforms
            logger.warning("D1 里没有启用中的平台，改用内置平台表")
        except Exception as exc:
            logger.error("从 D1 读取 platforms 失败，改用内置平台表：%s", exc)

    return [platform for platform in DEFAULT_PLATFORMS if platform.source_type != "disabled"]


def _row_to_platform(row: dict[str, Any]) -> Platform:
    return Platform(
        code=str(row["code"]),
        name=str(row.get("name") or row["code"]),
        weight=float(row.get("weight") or 0),
        source_type=str(row.get("source_type") or ""),
        endpoint=str(row.get("endpoint") or ""),
        route=str(row.get("route") or ""),
        max_items=int(row.get("max_items") or 30),
        sort_order=int(row.get("sort_order") or 0),
    )


def load_config(client: Optional[D1Client] = None) -> dict[str, str]:
    """读 ``config`` 表；D1 不可用时用 :data:`DEFAULT_CONFIG`。"""
    config = dict(DEFAULT_CONFIG)
    if client is not None and client.configured:
        try:
            rows = client.query("SELECT key, value FROM config")
            for row in rows:
                if row.get("key"):
                    config[str(row["key"])] = str(row.get("value") or "")
            logger.info("参数来自 D1（%d 项）", len(rows))
        except Exception as exc:
            logger.error("读取 config 失败，使用内置默认值：%s", exc)
    return config


def load_existing_events(
    client: D1Client,
    window_hours: int,
    *,
    now: Optional[datetime] = None,
) -> list[dict[str, Any]]:
    """取跨轮回连候选：最近 ``window_hours`` 小时内出现过的事件。"""
    moment = now or datetime.now(TZ)
    cutoff = (moment - timedelta(hours=window_hours)).replace(microsecond=0).isoformat()
    return client.query(
        "SELECT id, event_key, rep_title_norm, first_seen, last_seen FROM events "
        "WHERE last_seen >= ? ORDER BY last_seen DESC",
        [cutoff],
    )


# ---------------------------------------------------------------------------
# 采集
# ---------------------------------------------------------------------------
def collect_one(
    platform: Platform,
    collected_at: str,
    *,
    timeout: float = DEFAULT_TIMEOUT,
    retries: int = DEFAULT_RETRIES,
    backoff: float = DEFAULT_BACKOFF,
    limit_cap: int = 0,
) -> PlatformResult:
    """采集单个平台，失败按指数退避重试；无论如何都返回结果对象，不抛异常。"""
    started = time.monotonic()
    last_error = ""
    attempts = 0

    for attempt in range(1, retries + 2):
        attempts = attempt
        try:
            items = _collect_platform(platform, collected_at, timeout, limit_cap)
            if not items:
                raise SourceError(platform.code, "解析后没有条目")
            return PlatformResult(
                code=platform.code,
                name=platform.name,
                source_type=platform.source_type,
                ok=True,
                items=items,
                attempts=attempt,
                elapsed=time.monotonic() - started,
            )
        except Exception as exc:
            last_error = str(exc)
            logger.warning("%s 第 %d/%d 次尝试失败：%s", platform.code, attempt, retries + 1, exc)
            if attempt <= retries:
                time.sleep(backoff * (2 ** (attempt - 1)))

    logger.error("%s 采集失败，已重试 %d 次：%s", platform.code, retries, last_error)
    return PlatformResult(
        code=platform.code,
        name=platform.name,
        source_type=platform.source_type,
        ok=False,
        attempts=attempts,
        error=last_error,
        elapsed=time.monotonic() - started,
    )


def _collect_platform(platform: Platform, collected_at: str, timeout: float, limit_cap: int = 0) -> list[RawItem]:
    """按 source_type 分派到官方模块或 DailyHotApi，返回 ``list[RawItem]``。"""
    limit = platform.max_items
    if limit_cap and limit_cap > 0:
        limit = min(limit, limit_cap)

    if platform.source_type == "dailyhot":
        route = platform.route or dailyhot.ROUTES.get(platform.code)
        if not route:
            raise SourceError(platform.code, "缺少 DailyHotApi 路由")
        payload = dailyhot.fetch(route, timeout=timeout)
        return dailyhot.parse(payload, platform.code, collected_at, limit=limit)

    module = OFFICIAL_MODULES.get(platform.code)
    if module is None:
        raise SourceError(platform.code, f"没有对应的官方采集模块（source_type={platform.source_type}）")

    payload = module.fetch(timeout=timeout)
    return module.parse(payload, collected_at, limit=limit)


def round_clock(
    now: Optional[datetime] = None,
    slot_hours: int = ROUND_SLOT_HOURS,
) -> tuple[str, str]:
    """返回 ``(round_key, collected_at)``：round_key 按 ``slot_hours`` 小时槽位取整。

    1 小时一轮时就是「整点」，2 小时一轮时是「偶数整点」；
    小时数从 D1 的 ``config.ROUND_SLOT_HOURS`` 读，改频率不用改代码。
    """
    now = now or datetime.now(TZ)
    try:
        width = max(1, min(24, int(slot_hours)))
    except (TypeError, ValueError):
        width = ROUND_SLOT_HOURS
    slot_hour = now.hour - (now.hour % width)
    slot = now.replace(hour=slot_hour, minute=0, second=0, microsecond=0)
    return slot.strftime("%y%m%d%H"), now.replace(microsecond=0).isoformat()


def collect_all(
    platforms: list[Platform],
    *,
    workers: int = DEFAULT_WORKERS,
    timeout: float = DEFAULT_TIMEOUT,
    retries: int = DEFAULT_RETRIES,
    limit_cap: int = 0,
    slot_hours: int = ROUND_SLOT_HOURS,
    now: Optional[datetime] = None,
) -> RoundResult:
    """并发采集全部平台，单平台失败不影响整轮。"""
    started = now or datetime.now(TZ)
    round_key, collected_at = round_clock(started, slot_hours)
    started_at = started.replace(microsecond=0).isoformat()
    begin = time.monotonic()

    targets = [p for p in platforms if p.source_type != "disabled"]
    results: list[Optional[PlatformResult]] = [None] * len(targets)

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = {
            pool.submit(
                collect_one,
                platform,
                collected_at,
                timeout=timeout,
                retries=retries,
                limit_cap=limit_cap,
            ): index
            for index, platform in enumerate(targets)
        }
        for future in as_completed(futures):
            index = futures[future]
            try:
                results[index] = future.result()
            except Exception as exc:  # 理论上 collect_one 不抛，兜底
                platform = targets[index]
                results[index] = PlatformResult(
                    code=platform.code,
                    name=platform.name,
                    source_type=platform.source_type,
                    ok=False,
                    error=f"调度异常：{exc}",
                )

    finished = datetime.now(TZ)
    return RoundResult(
        round_key=round_key,
        collected_at=collected_at,
        started_at=started_at,
        finished_at=finished.replace(microsecond=0).isoformat(),
        duration=time.monotonic() - begin,
        results=[item for item in results if item is not None],
    )


# ---------------------------------------------------------------------------
# 输入：live 采集或 --from-json 回放
# ---------------------------------------------------------------------------
@dataclass
class RoundInput:
    round_key: str
    collected_at: str
    started_at: str
    finished_at: str
    duration: float
    platforms: list[Platform]
    items_by_platform: dict[str, list[RawItem]]
    errors: list[dict[str, Any]]


def input_from_live(
    platforms: list[Platform],
    *,
    workers: int,
    timeout: float,
    retries: int,
    limit_cap: int,
    slot_hours: int = ROUND_SLOT_HOURS,
) -> RoundInput:
    result = collect_all(
        platforms,
        workers=workers,
        timeout=timeout,
        retries=retries,
        limit_cap=limit_cap,
        slot_hours=slot_hours,
    )
    items = {code: list(items) for code, items in result.items_by_platform().items() if items}
    return RoundInput(
        round_key=result.round_key,
        collected_at=result.collected_at,
        started_at=result.started_at,
        finished_at=result.finished_at,
        duration=result.duration,
        platforms=platforms,
        items_by_platform=items,
        errors=result.errors,
    )


def input_from_json(path: Path, platforms: list[Platform]) -> RoundInput:
    """回放 ``--json-out`` 导出的整轮结果，不重新抓取。"""
    payload = json.loads(path.read_text(encoding="utf-8"))
    round_key = str(payload.get("round_key") or round_clock()[0])
    collected_at = str(payload.get("collected_at") or round_clock()[1])

    items_by_platform: dict[str, list[RawItem]] = {}
    for entry in payload.get("platforms") or []:
        code = str(entry.get("code") or "")
        if not code:
            continue
        raw_items: list[RawItem] = []
        for row in entry.get("items") or []:
            values = {column: row.get(column) for column in COLUMNS}
            values["platform_code"] = code
            values["collected_at"] = values.get("collected_at") or collected_at
            raw_items.append(RawItem(**values))
        if raw_items:
            items_by_platform[code] = raw_items

    errors = list(payload.get("errors") or [])
    return RoundInput(
        round_key=round_key,
        collected_at=collected_at,
        started_at=str(payload.get("started_at") or collected_at),
        finished_at=str(payload.get("finished_at") or collected_at),
        duration=float(payload.get("duration") or 0.0),
        platforms=platforms,
        items_by_platform=items_by_platform,
        errors=errors,
    )


# ---------------------------------------------------------------------------
# 合并 + 写库
# ---------------------------------------------------------------------------
def build_weights(platforms: list[Platform]) -> dict[str, float]:
    weights = {item.code: item.weight for item in DEFAULT_PLATFORMS}
    weights.update({item.code: item.weight for item in platforms})
    return weights


def build_names(platforms: list[Platform]) -> dict[str, str]:
    names = {item.code: item.name for item in DEFAULT_PLATFORMS}
    names.update({item.code: item.name for item in platforms})
    return names


def merge_input(
    data: RoundInput,
    *,
    params: MergeParams,
    existing: Optional[list[dict[str, Any]]] = None,
) -> list[MergedEvent]:
    """按平台顺序拼接条目后合并评分（顺序稳定，便于复现）。"""
    weights = build_weights(data.platforms)
    order = [platform.code for platform in data.platforms]
    order += [code for code in data.items_by_platform if code not in order]

    items: list[RawItem] = []
    counts: dict[str, int] = {}
    for code in order:
        platform_items = data.items_by_platform.get(code) or []
        if not platform_items:
            continue
        counts[code] = len(platform_items)
        items.extend(platform_items)

    logger.info(
        "合并输入：%d 条 / %d 个平台；历史候选 %d 个事件",
        len(items),
        len(counts),
        len(existing or []),
    )
    return merge.merge_round(
        items,
        weights=weights,
        platform_counts=counts,
        existing=existing or [],
        round_key=data.round_key,
        collected_at=data.collected_at,
        params=params,
    )


def write_round(
    client: D1Client,
    data: RoundInput,
    events: list[MergedEvent],
) -> dict[str, Any]:
    """把一轮结果写入 D1。

    写入顺序固定：batches(pending) → raw_items → events → event_members →
    event_scores → batches(终态)。中途失败不回滚已写数据，只把批次标记为 failed。
    """
    if client.query("SELECT id FROM batches WHERE round_key = ?", [data.round_key]):
        raise RoundExists(f"round_key={data.round_key} 已存在")

    platform_codes = [code for code, rows in data.items_by_platform.items() if rows]
    raw_total = sum(len(rows) for rows in data.items_by_platform.values())
    batch_id = client.insert_row(
        "batches",
        {
            "round_key": data.round_key,
            "collected_at": data.collected_at,
            "status": "pending",
            "error_count": len(data.errors),
            "platform_ok": len(platform_codes),
            "raw_count": raw_total,
            "event_count": len(events),
            "started_at": data.started_at,
            "finished_at": None,
            "note": None,
        },
    )
    logger.info("批次已创建：id=%s round_key=%s", batch_id, data.round_key)

    step = "raw_items"
    try:
        raw_rows = [(batch_id, *item.to_row()) for rows in data.items_by_platform.values() for item in rows]
        client.insert_rows("raw_items", ("batch_id",) + COLUMNS, raw_rows)

        step = "raw_items:id"
        raw_ids = {
            (str(row["platform_code"]), int(row["rank"])): int(row["id"])
            for row in client.query(
                "SELECT id, platform_code, rank FROM raw_items WHERE batch_id = ?", [batch_id]
            )
        }

        step = "events"
        new_events = [event for event in events if event.is_new]
        if new_events:
            client.insert_rows(
                "events",
                (
                    "event_key",
                    "rep_title",
                    "rep_title_norm",
                    "first_seen",
                    "last_seen",
                    "platform_count",
                    "last_batch_id",
                    "last_score",
                    "last_rank",
                    "created_at",
                ),
                [
                    (
                        event.event_key,
                        event.rep_title,
                        event.rep_title_norm,
                        event.first_seen,
                        event.last_seen,
                        event.platform_count,
                        batch_id,
                        event.score,
                        event.rank,
                        event.last_seen,
                    )
                    for event in new_events
                ],
            )

        step = "events:id"
        for chunk in _chunks([event.event_key for event in new_events], 90):
            placeholders = ",".join("?" for _ in chunk)
            rows = client.query(
                f"SELECT id, event_key FROM events WHERE event_key IN ({placeholders})", chunk
            )
            ids = {str(row["event_key"]): int(row["id"]) for row in rows}
            for event in new_events:
                if event.event_key in ids and event.event_id is None:
                    event.event_id = ids[event.event_key]

        missing = [event.event_key for event in new_events if event.event_id is None]
        if missing:
            raise D1Error(f"新事件回查 id 失败：{missing[:3]}")

        step = "events:update"
        for event in events:
            if event.is_new:
                continue
            client.execute(
                "UPDATE events SET rep_title = ?, rep_title_norm = ?, last_seen = ?, "
                "platform_count = ?, last_batch_id = ?, last_score = ?, last_rank = ? WHERE id = ?",
                [
                    event.rep_title,
                    event.rep_title_norm,
                    event.last_seen,
                    event.platform_count,
                    batch_id,
                    event.score,
                    event.rank,
                    event.event_id,
                ],
            )

        step = "event_members"
        member_rows = []
        for event in events:
            for member in event.members:
                raw_id = raw_ids.get((member.platform_code, member.rank))
                if raw_id is None:
                    raise D1Error(f"找不到 raw_item：{member.platform_code}#{member.rank}")
                member_rows.append(
                    (
                        event.event_id,
                        raw_id,
                        batch_id,
                        member.platform_code,
                        member.rank,
                        member.score_p,
                    )
                )
        client.insert_rows(
            "event_members",
            ("event_id", "raw_id", "batch_id", "platform_code", "rank", "score_p"),
            member_rows,
        )

        step = "event_scores"
        client.insert_rows(
            "event_scores",
            ("event_id", "batch_id", "score", "rank", "platform_count", "base_score", "bonus"),
            [
                (
                    event.event_id,
                    batch_id,
                    event.score,
                    event.rank,
                    event.platform_count,
                    event.base_score,
                    event.bonus,
                )
                for event in events
            ],
        )

        status = "success" if not data.errors else "partial"
        client.execute(
            "UPDATE batches SET status = ?, finished_at = ?, raw_count = ?, event_count = ?, note = ? "
            "WHERE id = ?",
            [
                status,
                datetime.now(TZ).replace(microsecond=0).isoformat(),
                raw_total,
                len(events),
                "失败平台：" + ",".join(error["platform"] for error in data.errors) if data.errors else None,
                batch_id,
            ],
        )
        return {
            "batch_id": batch_id,
            "status": status,
            "raw": raw_total,
            "events": len(events),
            "new_events": len(new_events),
            "members": len(member_rows),
        }

    except Exception as exc:
        logger.error("写入失败（步骤 %s），批次标记为 failed：%s", step, exc)
        try:
            client.execute(
                "UPDATE batches SET status = ?, finished_at = ?, note = ? WHERE id = ?",
                [
                    "failed",
                    datetime.now(TZ).replace(microsecond=0).isoformat(),
                    f"{step}: {str(exc)[:300]}",
                    batch_id,
                ],
            )
        except Exception as update_exc:  # 终态更新也失败，只能记日志
            logger.error("更新批次终态失败：%s", update_exc)
        raise


def _run_archive(args: argparse.Namespace, data: RoundInput) -> dict[str, Any]:
    """按参数决定是否归档；密钥缺失只警告不视为失败（本地没配 key 也能跑合并）。"""
    if args.dry_run:
        return {"written": False, "reason": "--dry-run"}
    if args.no_archive:
        return {"written": False, "reason": "--no-archive"}

    try:
        key = archive.load_key()
    except archive.ArchiveError as exc:
        logger.warning("跳过归档：%s", exc)
        return {"written": False, "reason": str(exc)}

    try:
        report = archive.archive_round(
            data.items_by_platform,
            data.round_key,
            errors=data.errors,
            root=args.archive_root,
            key=key,
        )
    except Exception as exc:
        logger.error("归档失败：%s", exc)
        return {"written": False, "failed": True, "reason": str(exc)}

    if not report.files and report.errors_path is None:
        return {"written": False, "reason": "本轮没有可归档的数据"}

    return {
        "written": True,
        "files": len(report.files),
        "bytes": report.total_bytes,
        "directory": str(report.directory),
        "errors_path": str(report.errors_path) if report.errors_path else "",
        "skipped": report.skipped,
    }


def _chunks(values: list[Any], size: int) -> list[list[Any]]:
    return [values[index : index + size] for index in range(0, len(values), size)]


# ---------------------------------------------------------------------------
# 命令行
# ---------------------------------------------------------------------------
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m collector.main",
        description="零号热搜：采集 → 合并 → 写 D1",
    )
    parser.add_argument("--platforms", default="", help="只跑指定平台，逗号分隔，如 weibo,douyin")
    parser.add_argument("--limit", type=int, default=0, help="每平台最多取几条（0=按 platforms.max_items）")
    parser.add_argument("--workers", type=int, default=DEFAULT_WORKERS, help="并发上限，默认 5")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT, help="单次请求超时秒数，默认 10")
    parser.add_argument("--retries", type=int, default=DEFAULT_RETRIES, help="失败重试次数，默认 2")
    parser.add_argument("--from-json", default="", help="回放之前 --json-out 导出的结果，不再联网")
    parser.add_argument("--json-out", default="", help="把整轮结果（含合并后事件）写成 JSON")
    parser.add_argument("--dry-run", action="store_true", help="只算不写：完成合并与排名，但不碰 D1 写入")
    parser.add_argument("--no-d1", action="store_true", help="完全不碰 D1：不读平台表/配置/历史事件，也不写库")
    parser.add_argument("--no-archive", action="store_true", help="不生成加密归档（默认会写 data/）")
    parser.add_argument("--archive-root", default="data", help="归档根目录，默认仓库内的 data/")
    parser.add_argument("--top", type=int, default=DEFAULT_TOP, help="命令行展示前几名事件，默认 20")
    parser.add_argument("--check-d1", action="store_true", help="只测 D1 连通性后退出")
    parser.add_argument("--show", type=int, default=1, help="采集明细里每平台打印几条标题，默认 1")
    parser.add_argument("--verbose", action="store_true", help="输出 DEBUG 日志")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s | %(message)s",
    )

    client = D1Client.from_env()
    if args.no_d1:
        client = D1Client(None, None, None)  # 完全离线：不读也不写

    if args.check_d1:
        if not client.configured:
            print("D1 未配置：缺少 D1_ACCOUNT_ID / D1_DATABASE_ID / D1_API_TOKEN", file=sys.stderr)
            return 2
        try:
            print(f"D1 连通性 OK：{client.ping()}")
            return 0
        except D1Error as exc:
            print(f"D1 连通性失败：{exc}", file=sys.stderr)
            return 1

    platforms = load_platforms(client)
    wanted = [code.strip() for code in args.platforms.split(",") if code.strip()]
    if wanted:
        by_code = {platform.code: platform for platform in platforms}
        missing = [code for code in wanted if code not in by_code]
        if missing:
            print(f"未知平台：{', '.join(missing)}（可选：{', '.join(by_code)}）", file=sys.stderr)
            return 2
        platforms = [by_code[code] for code in wanted]

    if not platforms:
        print("没有可采集的平台", file=sys.stderr)
        return 2

    config = load_config(client)
    params = MergeParams.from_config(config)
    try:
        slot_hours = max(1, min(24, int(config.get("ROUND_SLOT_HOURS", "1"))))
    except (TypeError, ValueError):
        slot_hours = ROUND_SLOT_HOURS
    logger.info("轮次间隔：%d 小时（config.ROUND_SLOT_HOURS）", slot_hours)

    if args.from_json:
        path = Path(args.from_json)
        if not path.exists():
            print(f"找不到文件：{path}", file=sys.stderr)
            return 2
        data = input_from_json(path, platforms)
    else:
        data = input_from_live(
            platforms,
            workers=args.workers,
            timeout=args.timeout,
            retries=args.retries,
            limit_cap=args.limit,
            slot_hours=slot_hours,
        )

    existing: list[dict[str, Any]] = []
    if client.configured:
        try:
            existing = load_existing_events(client, params.event_match_window_hours)
        except Exception as exc:
            logger.error("读取历史事件失败，本轮按全新事件处理：%s", exc)

    events = merge_input(data, params=params, existing=existing)

    _print_collection(data, show=args.show)
    _print_events(events, params=params, platforms=data.platforms, top=args.top)

    write_summary: dict[str, Any] = {"written": False, "reason": ""}
    if not client.configured:
        write_summary["reason"] = "未配置 D1 凭据"
    elif args.dry_run:
        write_summary["reason"] = "--dry-run"
    else:
        try:
            write_summary = {"written": True, **write_round(client, data, events)}
        except RoundExists as exc:
            write_summary.update({"written": False, "reason": str(exc)})
            logger.warning("%s，跳过写库", exc)
        except Exception as exc:
            logger.error("写库失败：%s", exc)
            write_summary.update({"written": False, "failed": True, "reason": f"写库失败：{exc}"})

    archive_summary = _run_archive(args, data)

    print()
    if write_summary.get("written"):
        print(
            f"已写入 D1：batch #{write_summary['batch_id']}，"
            f"raw {write_summary['raw']}，事件 {write_summary['events']}"
            f"（新 {write_summary['new_events']}），成员 {write_summary['members']}，"
            f"状态 {write_summary['status']}"
        )
    else:
        print(f"未写库：{write_summary.get('reason') or '未配置'}")

    if archive_summary.get("written"):
        print(
            f"已归档：{archive_summary['files']} 个文件 / {archive_summary['bytes']} 字节 → "
            f"{archive_summary['directory']}"
        )
        if archive_summary.get("errors_path"):
            print(f"错误日志：{archive_summary['errors_path']}")
    else:
        print(f"未归档：{archive_summary.get('reason') or '未配置'}")

    if args.json_out:
        path = Path(args.json_out)
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = _serialize(data, events)
        payload["write"] = write_summary
        payload["archive"] = archive_summary
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"已写出：{path}")

    ok_platforms = sum(1 for items in data.items_by_platform.values() if items)
    if write_summary.get("failed") or archive_summary.get("failed"):
        return 1
    if write_summary.get("written"):
        return 0
    if ok_platforms == 0:
        return 1
    return 0


def _serialize(data: RoundInput, events: list[MergedEvent]) -> dict[str, Any]:
    return {
        "round_key": data.round_key,
        "collected_at": data.collected_at,
        "started_at": data.started_at,
        "finished_at": data.finished_at,
        "duration": round(data.duration, 2),
        "summary": {
            "platforms": len(data.platforms),
            "ok": sum(1 for items in data.items_by_platform.values() if items),
            "items": sum(len(items) for items in data.items_by_platform.values()),
            "events": len(events),
            "new_events": sum(1 for event in events if event.is_new),
        },
        "platforms": [
            {
                "code": code,
                "count": len(items),
                "items": [item.as_dict() for item in items],
            }
            for code, items in data.items_by_platform.items()
        ],
        "errors": data.errors,
        "events": [
            {
                "rank": event.rank,
                "event_key": event.event_key,
                "title": event.rep_title,
                "title_norm": event.rep_title_norm,
                "score": round(event.score, 6),
                "base_score": round(event.base_score, 6),
                "bonus": round(event.bonus, 6),
                "platform_count": event.platform_count,
                "is_new": event.is_new,
                "event_id": event.event_id,
                "members": [
                    {
                        "platform": member.platform_code,
                        "rank": member.rank,
                        "score_p": round(member.score_p, 6),
                        "title": member.item.raw.title,
                    }
                    for member in event.members
                ],
            }
            for event in events
        ],
    }


def _print_collection(data: RoundInput, show: int = 1) -> None:
    print()
    print(f"轮次 {data.round_key}　采集时间 {data.collected_at}　用时 {data.duration:.1f}s")
    print("-" * 78)
    for platform in data.platforms:
        items = data.items_by_platform.get(platform.code) or []
        if not items:
            continue
        print(f"{platform.code:<10}{platform.source_type:<10}{len(items):>3} 条")
        for row in items[:show]:
            hot = f"{row.hot_value}" if row.hot_value is not None else "-"
            print(f"    {row.rank:>2}. {row.title[:44]:<44} hot={hot}")
    if data.errors:
        print(f"失败 {len(data.errors)} 个平台：" + "、".join(error["platform"] for error in data.errors))


def _print_events(
    events: list[MergedEvent],
    *,
    params: MergeParams,
    platforms: list[Platform],
    top: int,
) -> None:
    weights = build_weights(platforms)
    names = build_names(platforms)
    new_count = sum(1 for event in events if event.is_new)

    print()
    print(
        f"综合榜（共 {len(events)} 个事件，新 {new_count} 个，命中历史 {len(events) - new_count} 个；"
        f"展示前 {min(top, len(events))}）"
    )
    print("-" * 78)
    print(f"{'#':>3}  {'综合分':>7}  {'平台':>3}  覆盖")
    for event in events[:top]:
        badges = event.badges(weights, names)
        marker = "*" if event.is_new else " "
        print(f"{event.rank:>3}  {event.score:>7.3f}  {event.platform_count:>3}  {marker}{badges}")
        print(f"       {event.rep_title}")
    if not events:
        print("（没有可展示的事件）")


if __name__ == "__main__":
    raise SystemExit(main())
