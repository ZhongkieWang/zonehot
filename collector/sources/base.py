"""采集源统一数据结构与契约（TECH 4.3「统一内部结构」）。

所有 ``collector/sources/*.py`` 必须产出同一种结构：

    { platform_code, rank, title, title_norm, hot_value, url, collected_at }

本模块只做**数据结构 + 轻量清洗**，不发起网络请求，也不做标题归一化——
归一化属于 ``collector/merge.py``（T3.1），放在这里会让 sources 层反向依赖合并层。
``title_norm`` 因此默认留空，由 main.py 在写库前统一填充。

对平台模块的契约（T2.2-T2.6 实现时逐条遵守）：

1. 成功返回 ``list[RawItem]``，顺序与平台榜单一致，``rank`` 从 1 连续递增；
2. 单平台失败时抛 :class:`SourceError`（网络异常、非 200、结构不符），
   由 ``main.py`` 捕获并计入本轮 errors —— 单平台失败不得影响其他平台
   （PRD 非功能需求「可用性」）；
3. 返回前过滤掉 ``is_usable`` 为 False 的条目（标题为空 / rank 非法），
   可用 :func:`usable_items` 一行处理；
4. 本层不接触任何凭据，也不得打印/记录 token（TECH 9「注意」）。

字段缺失一律用空值（``""`` / ``None``），不抛异常（T1.2 验收项）。
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any, Final, Iterable, Optional

__all__ = [
    "BING_CODE",
    "COLUMNS",
    "PLATFORM_CODES",
    "RawItem",
    "SourceError",
    "coerce_hot_value",
    "usable_items",
]

#: 本期启用采集的 13 个平台，顺序与 PRD 第 3 节一致。
#: 注意：这是**代码侧常量**，仅用于校验与测试；运行时以 D1 ``platforms`` 表为准
#: （权重、开关、条数上限都在库里改，见 Q9 / T3.5）。
PLATFORM_CODES: Final[tuple[str, ...]] = (
    "weibo",
    "douyin",
    "baidu",
    "zhihu",
    "bilibili",
    "toutiao",
    "tieba",
    "newsqq",
    "netease",
    "sina",
    "thepaper",
    "kuaishou",
    "hupu",
)

#: 观察项：保留占位，默认不采集（Q11）。
BING_CODE: Final[str] = "bing"

#: RawItem 落到 ``raw_items`` 表时的列顺序（不含自增 id 与 batch_id，由 d1.py 补）。
#: 顺序必须与 sql/schema.sql 的列定义一致，T4.3 的批量 INSERT 直接依赖它。
COLUMNS: Final[tuple[str, ...]] = (
    "platform_code",
    "rank",
    "title",
    "title_norm",
    "hot_value",
    "url",
    "collected_at",
)


class SourceError(RuntimeError):
    """单平台采集失败。

    ``main.py`` 捕获后写入本轮 errors（并落 ``_errors.json``），随后继续其他平台；
    绝不向上冒泡成全局异常（TECH 4.1「单平台失败不抛全局异常」）。
    """

    def __init__(
        self,
        platform_code: str,
        message: str,
        *,
        status_code: Optional[int] = None,
    ) -> None:
        super().__init__(f"[{platform_code}] {message}")
        self.platform_code = platform_code
        self.message = message
        self.status_code = status_code


#: 热度值的单位换算表；中文平台常见「1.2万」「3亿」写法。
_HOT_UNITS: Final[dict[str, int]] = {
    "亿": 100_000_000,
    "万": 10_000,
    "w": 10_000,
    "W": 10_000,
}


def coerce_hot_value(value: Any) -> Optional[int]:
    """把各平台五花八门的热度值收敛成 ``int`` 或 ``None``。

    支持 ``1234567`` / ``"1,234,567"`` / ``"1.2万"`` / ``"10w+"`` 等形式；
    无法解析（如微博的「热」「新」、抖音的空值、``"-"``）一律返回 ``None``，
    对应 TXT 里的 ``hot_value`` 留空（TECH 10.2）。
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, float):
        return int(value) if value >= 0 else None

    text = str(value).strip().replace(",", "").replace(" ", "").rstrip("+")
    if not text:
        return None

    for unit, factor in _HOT_UNITS.items():
        if text.endswith(unit):
            number = text[: -len(unit)].strip()
            if not number:
                return None
            try:
                return int(float(number) * factor)
            except ValueError:
                return None

    try:
        number = int(text)
    except ValueError:
        try:
            number = int(float(text))
        except ValueError:
            return None
    return number if number >= 0 else None


@dataclass(slots=True)
class RawItem:
    """一条原始榜单条目（TECH 4.3）。

    构造时只做类型收敛与去空白，不做业务校验、不抛异常；
    是否可用看 :attr:`is_usable`。

    ``hot_value`` 允许外部传字符串（如 ``"123.4万"``），构造时自动转 ``int``。
    ``collected_at`` 若留空，由 main.py 用本轮统一的 ISO 时间补齐，
    保证同一轮 13 个平台的 ``collected_at`` 完全一致。
    """

    platform_code: str
    rank: int
    title: str
    title_norm: str = ""
    hot_value: Optional[int] = None
    url: str = ""
    collected_at: str = ""

    def __post_init__(self) -> None:
        self.platform_code = str(self.platform_code or "").strip()
        self.title = str(self.title or "").strip()
        self.title_norm = str(self.title_norm or "").strip()
        self.url = str(self.url or "").strip()
        self.collected_at = str(self.collected_at or "").strip()
        self.hot_value = coerce_hot_value(self.hot_value)

        try:
            self.rank = int(self.rank)
        except (TypeError, ValueError):
            self.rank = 0

    @property
    def is_usable(self) -> bool:
        """能落库的最小条件：有平台标识、有标题、排名合法。"""
        return bool(self.platform_code) and bool(self.title) and self.rank >= 1

    def to_row(self) -> tuple:
        """按 :data:`COLUMNS` 顺序返回一行，供 d1.py 组装 INSERT。"""
        return (
            self.platform_code,
            self.rank,
            self.title,
            self.title_norm,
            self.hot_value,
            self.url,
            self.collected_at,
        )

    def as_dict(self) -> dict[str, Any]:
        """调试/日志用（注意：不要把它整体打进 Actions 日志刷屏）。"""
        return {
            "platform_code": self.platform_code,
            "rank": self.rank,
            "title": self.title,
            "title_norm": self.title_norm,
            "hot_value": self.hot_value,
            "url": self.url,
            "collected_at": self.collected_at,
        }

    def with_norm(self, title_norm: str) -> "RawItem":
        """返回带归一化标题的副本（merge 层不就地改原始对象，便于测试对比）。"""
        return replace(self, title_norm=title_norm)


def usable_items(items: Iterable[RawItem]) -> list[RawItem]:
    """过滤不可用条目，平台模块返回前调用一次即可（契约第 3 条）。"""
    return [item for item in items if item.is_usable]
