"""DailyHotApi 统一封装（TECH 4.2 · T2.6）。

自部署 / 公共镜像的 DailyHotApi，一条路由对应一个平台::

    GET {BASE}/toutiao          → 今日头条
    GET {BASE}/tieba            → 百度贴吧
    GET {BASE}/newsqq           → 腾讯新闻
    GET {BASE}/netease-news     → 网易新闻
    GET {BASE}/sina-news        → 新浪新闻
    GET {BASE}/thepaper         → 澎湃新闻
    GET {BASE}/kuaishou         → 快手
    GET {BASE}/hupu             → 虎扑

返回结构（以实际为准）::

    {"code": 200, "name": "toutiao", "title": "今日头条", "total": 50,
     "data": [{"id": "...", "title": "...", "hot": 1234567,
               "url": "https://...", "mobileUrl": "https://...", ...}]}

BASE 取值优先级：函数参数 > 环境变量 ``DAILYHOT_BASE`` > :data:`DEFAULT_BASE`。
路由从 ``platforms.route`` 读（D1 为准），本模块的 :data:`ROUTES` 只是本地兜底。

**关于公共镜像（2026-11-30 实测）**：``api-hot.imsyy.top`` 在权威 DNS 里
没有 A 记录（NXDOMAIN），``https://hot.imsyy.top`` 只是前端页面不是 API。
也就是说文档里的公共镜像地址当前不可用；正式跑之前请 Fork DailyHotApi
部署到 Vercel，把 ``https://<你的项目>.vercel.app`` 写进 ``DAILYHOT_BASE``。
在修好之前，这 8 个平台会以 ``SourceError`` 的形式进入本轮 errors，不影响另外 5 个。
"""

from __future__ import annotations

import logging
import os
from typing import Any

from .base import RawItem, SourceError, coerce_hot_value

logger = logging.getLogger(__name__)

DEFAULT_BASE = "https://api-hot.imsyy.top"
BASE_ENV_VAR = "DAILYHOT_BASE"
DEFAULT_LIMIT = 30
REQUEST_TIMEOUT = 10.0

#: 平台 code → DailyHotApi 路由（与 sql/seed.sql 的 platforms.route 一致）
ROUTES: dict[str, str] = {
    "toutiao": "/toutiao",
    "tieba": "/tieba",
    "newsqq": "/newsqq",
    "netease": "/netease-news",
    "sina": "/sina-news",
    "thepaper": "/thepaper",
    "kuaishou": "/kuaishou",
    "hupu": "/hupu",
}

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
}


def resolve_base(base: str | None = None) -> str:
    """按 参数 > 环境变量 > 默认值 的顺序取 Base URL，并去掉尾部斜杠。"""
    value = (base or os.environ.get(BASE_ENV_VAR) or DEFAULT_BASE).strip()
    return value.rstrip("/")


def build_url(route: str, base: str | None = None) -> str:
    return f"{resolve_base(base)}/{route.lstrip('/')}"


def fetch(
    route: str,
    base: str | None = None,
    timeout: float = REQUEST_TIMEOUT,
    session: Any = None,
) -> Any:
    """请求一条 DailyHotApi 路由并返回解析后的 JSON。失败抛 :class:`SourceError`。"""
    try:
        import requests  # 延迟导入：解析层测试不需要装 requests
    except ImportError as exc:  # pragma: no cover - 环境问题
        raise SourceError(route.strip("/"), "requests 未安装") from exc

    url = build_url(route, base)
    client = session or requests
    try:
        resp = client.get(url, headers=HEADERS, timeout=timeout)
    except Exception as exc:
        raise SourceError(route.strip("/"), f"请求失败（{url}）：{exc}") from exc

    if getattr(resp, "status_code", 0) != 200:
        raise SourceError(
            route.strip("/"),
            f"HTTP {getattr(resp, 'status_code', '?')}（{url}）",
            status_code=getattr(resp, "status_code", None),
        )

    try:
        return resp.json()
    except ValueError as exc:
        raise SourceError(route.strip("/"), f"响应不是合法 JSON（{url}）") from exc


def parse(
    payload: Any,
    platform_code: str,
    collected_at: str = "",
    limit: int = DEFAULT_LIMIT,
) -> list[RawItem]:
    """把 DailyHotApi JSON 转成 ``list[RawItem]``；结构不符时返回空列表，不抛异常。"""
    if not isinstance(payload, dict):
        logger.warning("%s: 响应不是 JSON 对象，返回空列表", platform_code)
        return []

    code = payload.get("code")
    if code not in (200, 0, "200", None):
        logger.warning("%s: DailyHotApi 返回 code=%s，返回空列表", platform_code, code)
        return []

    entries = payload.get("data")
    if not isinstance(entries, list):
        logger.warning("%s: DailyHotApi 未返回 data 列表，返回空列表", platform_code)
        return []

    items: list[RawItem] = []
    seen_titles: set[str] = set()

    for entry in entries:
        if not isinstance(entry, dict):
            continue

        title = _clean_text(entry.get("title"))
        if not title or title in seen_titles:
            continue
        seen_titles.add(title)

        url = _clean_text(entry.get("url")) or _clean_text(entry.get("mobileUrl"))
        items.append(
            RawItem(
                platform_code=platform_code,
                rank=len(items) + 1,
                title=title,
                hot_value=coerce_hot_value(entry.get("hot")),
                url=url,
                collected_at=collected_at,
            )
        )
        if len(items) >= limit:
            break

    if not items:
        logger.warning("%s: DailyHotApi 解析后没有可用条目", platform_code)
    return items


def collect(
    platform_code: str,
    route: str,
    collected_at: str = "",
    base: str | None = None,
    timeout: float = REQUEST_TIMEOUT,
) -> list[RawItem]:
    """fetch + parse 的兜底入口：任何失败都返回 ``[]`` 并记 error，绝不抛出。"""
    try:
        return parse(fetch(route, base=base, timeout=timeout), platform_code, collected_at)
    except Exception as exc:  # 合同要求：单平台失败不得阻断整轮
        logger.error("%s: 采集失败：%s", platform_code, exc)
        return []


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    return " ".join(str(value).replace("\xa0", " ").split()).strip()
