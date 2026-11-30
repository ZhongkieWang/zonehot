"""采集调度入口（T2.7）——本轮只抓取、归一化到 ``RawItem``，不写 D1。

职责（对应 TECH 第 5 节「采集流程」1-3 步）：

1. 从 D1 ``platforms`` 表读平台清单与接入方式（``source_type`` 决定走官方还是
   DailyHotApi）；D1 不可用时退回内置表，保证本地能离线调试；
2. 最多 5 个平台并发，单平台超时 10s，失败重试 2 次（指数退避 1s / 2s）；
3. 单平台失败只进 ``errors``，不影响其他平台（PRD 非功能需求「可用性」）；
4. 计算本轮 ``round_key``（北京时间，向下取整到 2 小时槽位，Q3）与 ``collected_at``；
5. 通过命令行打印结果，或用 ``--json-out`` 导出原始条目，供下一轮写库/归档使用。

**本轮不做**：D1 写入、合并与综合分、TXT 归档、Actions 编排。

用法::

    python -m collector.main                         # 13 平台全量
    python -m collector.main --platforms weibo,douyin   # 只跑指定平台
    python -m collector.main --limit 5 --json-out round.json
    python -m collector.main --no-d1                 # 强制用内置平台表（离线调试）

环境变量：
    DAILYHOT_BASE   DailyHotApi 的 Base URL（缺省见 sources/dailyhot.py）
    D1_ACCOUNT_ID / D1_DATABASE_ID / D1_API_TOKEN
                    三者齐全时才去 D1 读 platforms；缺任意一个就用内置表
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

from collector.sources import baidu, bilibili, dailyhot, douyin, weibo, zhihu
from collector.sources.base import RawItem, SourceError

logger = logging.getLogger("zonehot.collector")

try:  # Linux / macOS 与 Actions runner 自带 tzdata
    TZ = ZoneInfo("Asia/Shanghai")
except Exception:  # Windows 未装 tzdata 包时退回固定 +08:00（中国无夏令时）
    TZ = timezone(timedelta(hours=8))
ROUND_SLOT_HOURS = 2          # 与 config.ROUND_SLOT_HOURS 一致（Q3）
DEFAULT_WORKERS = 5           # 并发上限（TECH 第 5 节）
DEFAULT_TIMEOUT = 10.0        # 单平台超时
DEFAULT_RETRIES = 2           # 失败后再试 2 次，合计最多 3 次
DEFAULT_BACKOFF = 1.0         # 指数退避基数：1s、2s

D1_QUERY_URL = (
    "https://api.cloudflare.com/client/v4/accounts/{account_id}"
    "/d1/database/{database_id}/query"
)

#: 官方直连的 5 个平台。DailyHotApi 的 8 个走 sources/dailyhot.py。
OFFICIAL_MODULES = {
    "weibo": weibo,
    "douyin": douyin,
    "zhihu": zhihu,
    "bilibili": bilibili,
    "baidu": baidu,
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
#: 运行时以 D1 为准；这里只是为了让本地在没配 Secrets 的情况下也能跑通调度。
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
            {
                "platform": item.code,
                "attempts": item.attempts,
                "error": item.error,
            }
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


# ---------------------------------------------------------------------------
# 平台清单：D1 优先，内置表兜底
# ---------------------------------------------------------------------------
def load_platforms(use_d1: bool = True) -> list[Platform]:
    """读取启用中的平台清单；D1 读不到时退回 :data:`DEFAULT_PLATFORMS`。"""
    if use_d1:
        try:
            rows = _load_platforms_from_d1()
        except Exception as exc:
            logger.error("从 D1 读取 platforms 失败，改用内置平台表：%s", exc)
            rows = None
        if rows:
            logger.info("平台清单来自 D1（%d 个）", len(rows))
            return rows
        logger.warning("D1 未配置或没有启用中的平台，改用内置平台表（仅本地调试）")

    return [platform for platform in DEFAULT_PLATFORMS if platform.source_type != "disabled"]


def _load_platforms_from_d1() -> Optional[list[Platform]]:
    account_id = os.environ.get("D1_ACCOUNT_ID")
    database_id = os.environ.get("D1_DATABASE_ID")
    token = os.environ.get("D1_API_TOKEN")
    if not (account_id and database_id and token):
        return None

    rows = _d1_query(
        "SELECT code, name, weight, enabled, source_type, endpoint, route, "
        "max_items, sort_order FROM platforms WHERE enabled = 1 ORDER BY sort_order",
        account_id=account_id,
        database_id=database_id,
        token=token,
    )

    platforms: list[Platform] = []
    for row in rows:
        source_type = str(row.get("source_type") or "")
        if source_type == "disabled":
            continue
        platforms.append(
            Platform(
                code=str(row["code"]),
                name=str(row.get("name") or row["code"]),
                weight=float(row.get("weight") or 0),
                source_type=source_type,
                endpoint=str(row.get("endpoint") or ""),
                route=str(row.get("route") or ""),
                max_items=int(row.get("max_items") or 30),
                sort_order=int(row.get("sort_order") or 0),
            )
        )
    return platforms


def _d1_query(sql: str, *, account_id: str, database_id: str, token: str) -> list[dict[str, Any]]:
    """执行一条只读 SQL（D1 REST）。Token 只走 Header，绝不打印。"""
    try:
        import requests
    except ImportError as exc:  # pragma: no cover - 环境问题
        raise RuntimeError("requests 未安装") from exc

    url = D1_QUERY_URL.format(account_id=account_id, database_id=database_id)
    resp = requests.post(
        url,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json={"sql": sql, "params": []},
        timeout=15,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"D1 HTTP {resp.status_code}")

    payload = resp.json()
    if not payload.get("success"):
        raise RuntimeError(f"D1 返回失败：{payload.get('errors')}")

    result = payload.get("result") or []
    return result[0].get("results") if result else []


# ---------------------------------------------------------------------------
# 单平台采集（含重试）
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
        except Exception as exc:  # 单平台隔离：捕获所有异常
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


def _collect_platform(
    platform: Platform,
    collected_at: str,
    timeout: float,
    limit_cap: int = 0,
) -> list[RawItem]:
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


# ---------------------------------------------------------------------------
# 整轮采集
# ---------------------------------------------------------------------------
def round_clock(now: Optional[datetime] = None) -> tuple[str, str]:
    """返回 ``(round_key, collected_at)``：round_key 按 2 小时槽位取整（Q3）。"""
    now = now or datetime.now(TZ)
    slot_hour = now.hour - (now.hour % ROUND_SLOT_HOURS)
    slot = now.replace(hour=slot_hour, minute=0, second=0, microsecond=0)
    return slot.strftime("%y%m%d%H"), now.replace(microsecond=0).isoformat()


def collect_all(
    platforms: list[Platform],
    *,
    workers: int = DEFAULT_WORKERS,
    timeout: float = DEFAULT_TIMEOUT,
    retries: int = DEFAULT_RETRIES,
    limit_cap: int = 0,
    now: Optional[datetime] = None,
) -> RoundResult:
    """并发采集全部平台，单平台失败不影响整轮。"""
    started = now or datetime.now(TZ)
    round_key, collected_at = round_clock(started)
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
# 命令行
# ---------------------------------------------------------------------------
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m collector.main",
        description="零号热搜采集调度（只抓取，不写 D1）",
    )
    parser.add_argument("--platforms", default="", help="只跑指定平台，逗号分隔，如 weibo,douyin")
    parser.add_argument("--limit", type=int, default=0, help="每平台最多取几条（0=按 platforms.max_items）")
    parser.add_argument("--workers", type=int, default=DEFAULT_WORKERS, help="并发上限，默认 5")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT, help="单次请求超时秒数，默认 10")
    parser.add_argument("--retries", type=int, default=DEFAULT_RETRIES, help="失败重试次数，默认 2")
    parser.add_argument("--json-out", default="", help="把整轮结果（含原始条目）写成 JSON 文件")
    parser.add_argument("--no-d1", action="store_true", help="不读 D1，直接用内置平台表")
    parser.add_argument("--show", type=int, default=2, help="每个平台打印前几条标题，默认 2")
    parser.add_argument("--verbose", action="store_true", help="输出 DEBUG 日志")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s | %(message)s",
    )

    platforms = load_platforms(use_d1=not args.no_d1)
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

    result = collect_all(
        platforms,
        workers=args.workers,
        timeout=args.timeout,
        retries=args.retries,
        limit_cap=args.limit,
    )

    _print_report(result, show=args.show)

    if args.json_out:
        path = Path(args.json_out)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(result.as_dict(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print(f"\n已写出：{path}")

    return 0 if result.ok_count else 1


def _print_report(result: RoundResult, show: int = 2) -> None:
    print()
    print(f"轮次 {result.round_key}　采集时间 {result.collected_at}")
    print(f"用时 {result.duration:.1f}s　成功 {result.ok_count}/{len(result.results)}　共 {result.total_items} 条")
    print("-" * 78)
    print(f"{'平台':<10}{'来源':<10}{'条数':>4}{'尝试':>4}{'耗时':>7}  状态")
    print("-" * 78)

    for item in result.results:
        status = "OK" if item.ok else "FAIL"
        print(
            f"{item.code:<10}{item.source_type:<10}{len(item.items):>4}{item.attempts:>4}"
            f"{item.elapsed:>6.1f}s  {status}"
        )
        for row in item.items[:show]:
            hot = f"{row.hot_value}" if row.hot_value is not None else "-"
            print(f"    {row.rank:>2}. {row.title[:34]:<34} hot={hot}")
        if not item.ok:
            print(f"    ! {item.error[:150]}")

    if result.errors:
        print("-" * 78)
        print(f"失败 {len(result.errors)} 个平台：")
        for error in result.errors:
            print(f"  - {error['platform']}: {error['error'][:120]}")


if __name__ == "__main__":
    raise SystemExit(main())
