"""抖音热搜采集（TECH 4.1 官方直连 · T2.5）。

端点：``https://www.douyin.com/aweme/v1/web/hot/search/list/``
必要头：浏览器 UA + ``Referer: https://www.douyin.com/``
字段映射：

============  ==================================================
内部字段        来源
============  ==================================================
title         ``data.word_list[].word``
rank          ``data.word_list[].position``（**1 起**）
hot_value     ``data.word_list[].hot_value``（如 12114007）
url           ``word`` 拼 ``https://www.douyin.com/search/<词>?type=general``
============  ==================================================

2026-11-30 实测要点：

* 未带签名参数（``a_bogus`` / ``X-Bogus``）时，该接口目前仍返回全量 50 条，
  结构为 ``{status_code, data: {word_list: [...]}}``；``position`` 从 1 连续。
* 响应体里还有 ``banner_dark`` / ``banner_light`` / ``trending_list`` 等大字段
  （单次响应 60KB+），解析只取 ``data.word_list``，其余忽略。
* 抖音风控最常见的是 ``status_code`` 非 0 或 ``word_list`` 为空；两种情况都按
  「记 warning + 返回 []」处理，由 main 计入 errors，不中断整轮。

其余约定同 zhihu.py：``fetch()`` 单次 GET（失败抛 ``SourceError``）、``parse()``
纯函数不抛异常、``collect()`` 全吞并返回 ``[]``。
"""

from __future__ import annotations

import logging
from typing import Any
from urllib.parse import quote

from .base import RawItem, SourceError, coerce_hot_value

logger = logging.getLogger(__name__)

PLATFORM_CODE = "douyin"
ENDPOINT = "https://www.douyin.com/aweme/v1/web/hot/search/list/"
DEFAULT_LIMIT = 30
REQUEST_TIMEOUT = 10.0

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Referer": "https://www.douyin.com/",
}

SEARCH_URL_TEMPLATE = "https://www.douyin.com/search/{keyword}?type=general"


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
        logger.warning("douyin: 响应不是 JSON 对象，返回空列表")
        return []

    status_code = payload.get("status_code")
    if status_code not in (0, "0", None):
        logger.warning("douyin: 接口返回 status_code=%s，疑似风控", status_code)
        return []

    data = payload.get("data")
    entries = data.get("word_list") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        logger.warning("douyin: 未找到 data.word_list，返回空列表")
        return []

    ordered = _ordered_by_position(entries)

    items: list[RawItem] = []
    seen_titles: set[str] = set()

    for entry in ordered:
        if not isinstance(entry, dict):
            continue

        title = _clean_text(entry.get("word"))
        if not title or title in seen_titles:
            continue
        seen_titles.add(title)

        items.append(
            RawItem(
                platform_code=PLATFORM_CODE,
                rank=len(items) + 1,
                title=title,
                hot_value=coerce_hot_value(entry.get("hot_value")),
                url=SEARCH_URL_TEMPLATE.format(keyword=quote(title, safe="")),
                collected_at=collected_at,
            )
        )
        if len(items) >= limit:
            break

    if not items:
        logger.warning("douyin: 解析后没有可用条目")
    return items


def collect(collected_at: str = "", timeout: float = REQUEST_TIMEOUT) -> list[RawItem]:
    """fetch + parse 的兜底入口：任何失败都返回 ``[]`` 并记 error，绝不抛出。"""
    try:
        return parse(fetch(timeout=timeout), collected_at=collected_at)
    except Exception as exc:  # 合同要求：单平台失败不得阻断整轮
        logger.error("douyin: 采集失败：%s", exc)
        return []


def _ordered_by_position(entries: list[Any]) -> list[Any]:
    """按 ``position`` 升序；缺 position 时保持原始顺序。"""
    ranked: list[tuple[int, int, Any]] = []
    for order, entry in enumerate(entries):
        if not isinstance(entry, dict):
            continue
        position = entry.get("position")
        if isinstance(position, int) and position > 0:
            ranked.append((position, order, entry))
        else:
            ranked.append((10**9, order, entry))
    ranked.sort(key=lambda row: (row[0], row[1]))
    return [entry for _, _, entry in ranked]


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    return " ".join(str(value).replace("\xa0", " ").split()).strip()
