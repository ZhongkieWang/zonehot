"""微博热搜采集（TECH 4.1 官方直连 · T2.5）。

端点：``https://weibo.com/ajax/side/hotSearch``
必要头：浏览器 UA + ``Referer: https://weibo.com/``
字段映射：

============  ==================================================
内部字段        来源
============  ==================================================
title         ``data.realtime[].word``（空时退回 ``note``）
rank          ``data.realtime[].realpos``（**1 起**）
hot_value     ``data.realtime[].num``
url           ``word_scheme`` 拼 ``https://s.weibo.com/weibo?q=<话题>``
============  ==================================================

2026-11-30 实测要点：

* ``rank`` 字段是 **0 起**的（首条 ``rank=0``），``realpos`` 才是 1 起的真实名次；
  按 ``rank + 1`` 也能凑合，但只要微博插入置顶条目就会错位，所以一律用 ``realpos``；
* 部分条目带 ``is_ad: 1``（广告位），必须剔除，否则会把广告当热搜写进库；
* 该接口对未登录请求目前仍返回全量 50 条；一旦登录态/风控变化可能返回 ``ok: -100``
  或空 ``realtime``，本模块按「记 warning + 返回 []」处理，由 main 计入 errors。

其余约定同 zhihu.py：``fetch()`` 单次 GET（失败抛 ``SourceError``）、``parse()``
纯函数不抛异常、``collect()`` 全吞并返回 ``[]``。
"""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import quote

from .base import RawItem, SourceError, coerce_hot_value

logger = logging.getLogger(__name__)

PLATFORM_CODE = "weibo"
ENDPOINT = "https://weibo.com/ajax/side/hotSearch"
DEFAULT_LIMIT = 30
REQUEST_TIMEOUT = 10.0

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://weibo.com/",
}

SEARCH_URL_TEMPLATE = "https://s.weibo.com/weibo?q={query}"


def fetch(timeout: float = REQUEST_TIMEOUT, session: Any = None) -> Any:
    """请求一次热搜接口并返回解析后的 JSON。失败抛 :class:`SourceError`。"""
    try:
        import requests  # 延迟导入：解析层测试不需要装 requests
    except ImportError as exc:  # pragma: no cover - 环境问题
        raise SourceError(PLATFORM_CODE, "requests 未安装") from exc

    client = session or requests
    try:
        resp = client.get(ENDPOINT, headers=HEADERS, timeout=timeout)
    except Exception as exc:
        raise SourceError(PLATFORM_CODE, f"请求失败：{exc}") from exc

    if getattr(resp, "status_code", 0) != 200:
        raise SourceError(
            PLATFORM_CODE,
            f"HTTP {getattr(resp, 'status_code', '?')}",
            status_code=getattr(resp, "status_code", None),
        )

    try:
        return resp.json()
    except ValueError as exc:
        raise SourceError(PLATFORM_CODE, "响应不是合法 JSON") from exc


def parse(payload: Any, collected_at: str = "", limit: int = DEFAULT_LIMIT) -> list[RawItem]:
    """把接口 JSON 转成 ``list[RawItem]``；结构不符时返回空列表，不抛异常。"""
    if not isinstance(payload, dict):
        logger.warning("weibo: 响应不是 JSON 对象，返回空列表")
        return []

    if payload.get("ok") not in (1, None):
        logger.warning("weibo: 接口返回 ok=%s，疑似登录态/风控变化", payload.get("ok"))
        return []

    data = payload.get("data")
    entries = data.get("realtime") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        logger.warning("weibo: 未找到 data.realtime，返回空列表")
        return []

    ordered = _ordered_by_realpos(entries)

    items: list[RawItem] = []
    seen_titles: set[str] = set()

    for entry in ordered:
        if not isinstance(entry, dict):
            continue
        if entry.get("is_ad"):  # 广告位不算热搜
            continue

        title = _clean_text(entry.get("word") or entry.get("note") or "")
        if not title or title in seen_titles:
            continue
        seen_titles.add(title)

        query = _clean_text(entry.get("word_scheme")) or f"#{title}#"
        items.append(
            RawItem(
                platform_code=PLATFORM_CODE,
                rank=len(items) + 1,
                title=title,
                hot_value=coerce_hot_value(entry.get("num")),
                url=SEARCH_URL_TEMPLATE.format(query=quote(query, safe="")),
                collected_at=collected_at,
            )
        )
        if len(items) >= limit:
            break

    if not items:
        logger.warning("weibo: 解析后没有可用条目")
    return items


def collect(collected_at: str = "", timeout: float = REQUEST_TIMEOUT) -> list[RawItem]:
    """fetch + parse 的兜底入口：任何失败都返回 ``[]`` 并记 error，绝不抛出。"""
    try:
        return parse(fetch(timeout=timeout), collected_at=collected_at)
    except Exception as exc:  # 合同要求：单平台失败不得阻断整轮
        logger.error("weibo: 采集失败：%s", exc)
        return []


def _ordered_by_realpos(entries: list[Any]) -> list[Any]:
    """按 ``realpos`` 升序；缺 realpos 时保持原始顺序。"""
    ranked: list[tuple[int, int, Any]] = []
    for order, entry in enumerate(entries):
        if not isinstance(entry, dict):
            continue
        realpos = entry.get("realpos")
        if isinstance(realpos, int) and realpos > 0:
            ranked.append((realpos, order, entry))
        else:
            ranked.append((10**9, order, entry))
    ranked.sort(key=lambda row: (row[0], row[1]))
    return [entry for _, _, entry in ranked]


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    return " ".join(str(value).replace("\xa0", " ").split()).strip()
