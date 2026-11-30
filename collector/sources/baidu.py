"""百度热搜采集（TECH 4.1 官方直连 · T2.4）。

端点：``https://top.baidu.com/api/board?platform=wise&tab=realtime``
必要头：iPhone UA（PC UA 拿到的结构不同）
字段映射：

============  ==================================================
内部字段        来源
============  ==================================================
title         ``data.cards[].content[].content[].word``
rank          ``...content[].index``（官方名次，1-50）
hot_value     ``...content[].hotScore``
url           ``...content[].url``
============  ==================================================

两点与 TECH 4.1 的偏差，已在 2026-11-30 用真实响应核对：

1. **``hotScore`` 实测已不存在**：整份响应里没有该字段（只有 ``hotTag``
   ``newHotTag``/``newHotName`` 这类角标）。所以百度的 ``hot_value`` 目前恒为
   ``None``，TXT 里留空——不是解析失败，是平台没给。将来若恢复该字段，
   ``RawItem`` 会自动接收，无需改代码。
2. **置顶条目不参与排名**：首条带 ``isTop: true`` 且没有 ``index``（不是榜单名次），
   直接跳过，避免把 1-50 名整体挤位。若某天全部条目都没有 ``index``（结构变化），
   则退回按响应顺序编号，保证仍有数据。

其余约定同 zhihu.py：``fetch()`` 单次 GET（失败抛 ``SourceError``）、``parse()``
纯函数不抛异常、``collect()`` 全吞并返回 ``[]``。
"""

from __future__ import annotations

import html
import logging
from typing import Any

from .base import RawItem, SourceError, coerce_hot_value

logger = logging.getLogger(__name__)

PLATFORM_CODE = "baidu"
ENDPOINT = "https://top.baidu.com/api/board?platform=wise&tab=realtime"
DEFAULT_LIMIT = 30
REQUEST_TIMEOUT = 10.0

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 "
        "Mobile/15E148 Safari/604.1"
    ),
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://top.baidu.com/board?tab=realtime",
}


def fetch(timeout: float = REQUEST_TIMEOUT, session: Any = None) -> Any:
    """请求一次热榜接口并返回解析后的 JSON。失败抛 :class:`SourceError`。"""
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
        logger.warning("baidu: 响应不是 JSON 对象，返回空列表")
        return []

    if payload.get("success") is False:
        logger.warning("baidu: 接口 success=false，返回空列表")
        return []

    data = payload.get("data")
    cards = data.get("cards") if isinstance(data, dict) else None
    if not isinstance(cards, list):
        logger.warning("baidu: 未找到 data.cards，返回空列表")
        return []

    flat = _flatten(cards)
    if not flat:
        logger.warning("baidu: cards 展平后没有条目")
        return []

    ordered = _ordered_by_index(flat)

    items: list[RawItem] = []
    seen_titles: set[str] = set()

    for entry in ordered:
        title = _clean_text(entry.get("word"))
        if not title or title in seen_titles:
            continue
        seen_titles.add(title)

        items.append(
            RawItem(
                platform_code=PLATFORM_CODE,
                rank=len(items) + 1,
                title=title,
                hot_value=coerce_hot_value(entry.get("hotScore")),
                url=str(entry.get("url") or "").strip(),
                collected_at=collected_at,
            )
        )
        if len(items) >= limit:
            break

    if not items:
        logger.warning("baidu: 解析后没有可用条目")
    return items


def collect(collected_at: str = "", timeout: float = REQUEST_TIMEOUT) -> list[RawItem]:
    """fetch + parse 的兜底入口：任何失败都返回 ``[]`` 并记 error，绝不抛出。"""
    try:
        return parse(fetch(timeout=timeout), collected_at=collected_at)
    except Exception as exc:  # 合同要求：单平台失败不得阻断整轮
        logger.error("baidu: 采集失败：%s", exc)
        return []


def _flatten(cards: list[Any]) -> list[dict[str, Any]]:
    """``cards[].content[].content[]`` 两层展平；任何一层缺失都跳过而不是报错。"""
    flat: list[dict[str, Any]] = []
    for card in cards:
        if not isinstance(card, dict):
            continue
        sections = card.get("content")
        if not isinstance(sections, list):
            continue
        for section in sections:
            if not isinstance(section, dict):
                continue
            entries = section.get("content")
            if not isinstance(entries, list):
                continue
            flat.extend(item for item in entries if isinstance(item, dict))
    return flat


def _ordered_by_index(flat: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按官方 ``index`` 排序并丢弃置顶条目；全都缺 index 时退回原始顺序。"""
    ranked: list[tuple[int, int, dict[str, Any]]] = []
    for order, entry in enumerate(flat):
        index = entry.get("index")
        if isinstance(index, bool):
            continue
        if isinstance(index, int):
            ranked.append((index, order, entry))
        elif isinstance(index, str) and index.strip().isdigit():
            ranked.append((int(index.strip()), order, entry))

    if not ranked:
        logger.warning("baidu: 所有条目都缺少 index，退回响应顺序编号")
        return flat

    ranked.sort(key=lambda row: (row[0], row[1]))
    return [entry for _, _, entry in ranked]


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    text = html.unescape(str(value)).replace("\xa0", " ")
    return " ".join(text.split()).strip()
