"""B站热搜采集（TECH 4.1 官方直连 · T2.3）。

端点：``https://api.bilibili.com/x/web-interface/search/square?limit=20``
必要头：浏览器 UA + ``Referer: https://www.bilibili.com``（缺 Referer 会被拒）
字段映射：

============  ==================================================
内部字段        来源
============  ==================================================
title         ``data.trending.list[].show_name``，为空时退回 ``keyword``
hot_value     ``data.trending.list[].heat_score``（实测存在，如 1245782）
url           ``keyword`` 拼搜索页地址（接口的 ``uri``/``goto`` 实测为空）
============  ==================================================

关于 hot_value：TECH 4.1 只写了「取 keyword、show_name」，但真实响应里每条都带
``heat_score``。PRD 第 5 节要求「热度值（有则显示）」，有就不该丢，故映射之；
字段缺失时 ``RawItem`` 自动落 ``None``，TXT 里留空。

B站接口固定只返回 20 条，对应 ``platforms.max_items = 20``（Q9），
所以默认 ``limit`` 是 20 而不是 30。

其余约定同 zhihu.py：``fetch()`` 单次 GET（失败抛 ``SourceError``）、``parse()``
纯函数不抛异常、``collect()`` 全吞并返回 ``[]``。
"""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import quote

from .base import RawItem, SourceError

logger = logging.getLogger(__name__)

PLATFORM_CODE = "bilibili"
ENDPOINT = "https://api.bilibili.com/x/web-interface/search/square?limit=20"
DEFAULT_LIMIT = 20
REQUEST_TIMEOUT = 10.0

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.bilibili.com",
}

SEARCH_URL_TEMPLATE = "https://search.bilibili.com/all?keyword={keyword}"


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
        logger.warning("bilibili: 响应不是 JSON 对象，返回空列表")
        return []

    code = payload.get("code")
    if code not in (0, "0", None):
        logger.warning(
            "bilibili: 接口返回 code=%s message=%s，返回空列表",
            code,
            payload.get("message"),
        )
        return []

    data = payload.get("data")
    trending = data.get("trending") if isinstance(data, dict) else None
    entries = trending.get("list") if isinstance(trending, dict) else None
    if entries is None and isinstance(data, dict):
        entries = data.get("list")  # 结构变动时的兜底路径
    if not isinstance(entries, list):
        logger.warning("bilibili: 未找到 data.trending.list，返回空列表")
        return []

    items: list[RawItem] = []
    seen_titles: set[str] = set()

    for entry in entries:
        if not isinstance(entry, dict):
            continue

        title = _clean_text(entry.get("show_name") or entry.get("keyword") or "")
        if not title or title in seen_titles:
            continue
        seen_titles.add(title)

        keyword = _clean_text(entry.get("keyword") or title)
        items.append(
            RawItem(
                platform_code=PLATFORM_CODE,
                rank=len(items) + 1,
                title=title,
                hot_value=entry.get("heat_score"),
                url=SEARCH_URL_TEMPLATE.format(keyword=quote(keyword, safe="")),
                collected_at=collected_at,
            )
        )
        if len(items) >= limit:
            break

    if not items:
        logger.warning("bilibili: 解析后没有可用条目")
    return items


def collect(collected_at: str = "", timeout: float = REQUEST_TIMEOUT) -> list[RawItem]:
    """fetch + parse 的兜底入口：任何失败都返回 ``[]`` 并记 error，绝不抛出。"""
    try:
        return parse(fetch(timeout=timeout), collected_at=collected_at)
    except Exception as exc:  # 合同要求：单平台失败不得阻断整轮
        logger.error("bilibili: 采集失败：%s", exc)
        return []


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    return " ".join(str(value).replace("\xa0", " ").split()).strip()
