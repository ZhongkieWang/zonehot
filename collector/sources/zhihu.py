"""知乎热榜采集（TECH 4.1 官方直连 · T2.2）。

端点：``https://api.zhihu.com/topstory/hot-list?limit=30``
必要头：普通浏览器 UA
字段映射：

============  ==================================================
内部字段        来源
============  ==================================================
title         ``data[].target.title``
hot_value     ``data[].detail_text``，实测形如 ``"917 万热度"``
url           ``data[].target.url``（见下方「URL 修正」）
============  ==================================================

URL 修正：接口返回的 ``target.url`` 实测是 ``https://api.zhihu.com/questions/<id>``
（API 地址，浏览器打不开），这里统一换成 ``https://www.zhihu.com/question/<id>``，
缺 url 时用 ``target.id`` 兜底。TECH 4.1 只写了「取 url」，未料到是 API 域名。

实现约定（R2）：

* ``fetch()`` 只发一次 GET，默认超时 10s，失败抛 :class:`~.base.SourceError`；
  重试与并发属于 T2.7（main.py）的职责，本模块不做；
* ``parse()`` 是纯函数：只吃 JSON，不联网、不抛异常，结构不符时记 warning 返回 ``[]``；
* ``collect()`` = fetch + parse，吞掉一切异常并记 error，返回 ``[]``，绝不阻断整轮；
* main.py 若需要把失败原因写进 ``_errors.json``，请直接调 ``fetch()`` / ``parse()``
  以拿到 ``SourceError`` 的 message，``collect()`` 只是单平台自测和兜底用的便捷入口。
"""

from __future__ import annotations

import html
import logging
import re
from typing import Any, Optional

from .base import RawItem, SourceError

logger = logging.getLogger(__name__)

PLATFORM_CODE = "zhihu"
ENDPOINT = "https://api.zhihu.com/topstory/hot-list?limit=30"
DEFAULT_LIMIT = 30
REQUEST_TIMEOUT = 10.0

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.zhihu.com/hot",
}

#: 「917 万热度」/「57 万热度」/ 纯数字 都吃
_HOT_RE = re.compile(r"([\d.]+)\s*(万|亿)?")
_HOT_UNITS = {"万": 10_000, "亿": 100_000_000}
_ZHIHU_QUESTION_RE = re.compile(r"^https?://api\.zhihu\.com/questions/(\d+)/?$")


def fetch(timeout: float = REQUEST_TIMEOUT, session: Any = None) -> Any:
    """请求一次热榜接口并返回解析后的 JSON。失败抛 :class:`SourceError`。"""
    try:
        import requests  # 延迟导入：解析层测试不需要装 requests
    except ImportError as exc:  # pragma: no cover - 环境问题，不是业务分支
        raise SourceError(PLATFORM_CODE, "requests 未安装") from exc

    client = session or requests
    try:
        resp = client.get(ENDPOINT, headers=HEADERS, timeout=timeout)
    except Exception as exc:  # requests.RequestException 及其子类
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
    entries = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(entries, list):
        logger.warning("zhihu: 响应结构不符合预期（data 不是列表），返回空列表")
        return []

    items: list[RawItem] = []
    seen_titles: set[str] = set()

    for entry in entries:
        if not isinstance(entry, dict):
            continue

        target = entry.get("target")
        if not isinstance(target, dict):
            target = {}

        title = _clean_text(target.get("title") or entry.get("title") or "")
        if not title or title in seen_titles:
            continue
        seen_titles.add(title)

        items.append(
            RawItem(
                platform_code=PLATFORM_CODE,
                rank=len(items) + 1,
                title=title,
                hot_value=_parse_hot(entry.get("detail_text")),
                url=_web_url(target.get("url"), target.get("id")),
                collected_at=collected_at,
            )
        )
        if len(items) >= limit:
            break

    if not items:
        logger.warning("zhihu: 解析后没有可用条目")
    return items


def collect(collected_at: str = "", timeout: float = REQUEST_TIMEOUT) -> list[RawItem]:
    """fetch + parse 的兜底入口：任何失败都返回 ``[]`` 并记 error，绝不抛出。"""
    try:
        return parse(fetch(timeout=timeout), collected_at=collected_at)
    except Exception as exc:  # 合同要求：单平台失败不得阻断整轮
        logger.error("zhihu: 采集失败：%s", exc)
        return []


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    text = html.unescape(str(value)).replace("\xa0", " ")
    return " ".join(text.split()).strip()


def _parse_hot(value: Any) -> Optional[int]:
    """把「917 万热度」这类文本转成整数热度；无法解析返回 None。"""
    if value is None:
        return None
    match = _HOT_RE.search(str(value))
    if not match:
        return None
    try:
        number = float(match.group(1))
    except (TypeError, ValueError):
        return None
    factor = _HOT_UNITS.get(match.group(2) or "", 1)
    return int(number * factor)


def _web_url(url: Any, target_id: Any = None) -> str:
    """把 api.zhihu.com 的问题接口地址换成可点击的网页地址。"""
    text = str(url or "").strip()
    if not text:
        return f"https://www.zhihu.com/question/{target_id}" if target_id else ""

    match = _ZHIHU_QUESTION_RE.match(text)
    if match:
        return f"https://www.zhihu.com/question/{match.group(1)}"
    if text.startswith("//"):
        return f"https:{text}"
    return text
