"""标题归一化、关键词、合并判定与综合分（TECH 第 6 节 · T3.1-T3.4）。

本模块是**纯计算**：不联网、不碰 D1、不写文件，输入 ``list[RawItem]``，
输出可直接落库的事件结构。所有阈值来自 :class:`MergeParams`，
线上由 ``config`` 表注入（T3.5），本地缺省值与 ``sql/seed.sql`` 一致。

四个阶段：

1. :func:`normalize_title` —— 去空白 / 全角转半角 / 小写 / 去话题符号 /
   去标点与 emoji / 合并空格 / 去可配置后缀（TECH 6.1）；
2. :func:`extract_keywords` —— jieba 分词，只留名词/动词/形容词，
   过滤停用词、单字、纯数字，取 Top K（TECH 6.2）；
3. :func:`cluster_events` —— 同轮内**跨平台**两两比较，
   ``关键词交集 >= KEY_OVERLAP_MIN`` 且 ``相似度 >= TITLE_SIM_MIN`` 才并查集合并；
   同平台内部不合并；并查集带「一个簇内每个平台最多一条」的约束，
   避免 A 平台一条同时连到 B 平台两条、把 B 平台两条也并进同一事件的传递性错误（TECH 6.3）；
4. :func:`score_events` —— ``norm=(N_p-rank+1)/N_p``、``score_p=norm×weight``、
   ``base=Σscore_p``、``bonus=COOC_BONUS×(k-1)``、``score=base+bonus``（TECH 6.4）。

跨轮身份（Q1）在 :func:`build_events`：簇先与最近 ``EVENT_MATCH_WINDOW_HOURS``
内的既有事件按同一双阈值比对，命中就复用 ``event_key`` 只更新 ``last_seen``；
只有未能命中的簇才生成新 ``event_key``。``event_key`` 一旦生成永不重算。
"""

from __future__ import annotations

import hashlib
import logging
import math
import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Any, Iterable, Mapping, Optional, Sequence

from .sources.base import RawItem

logger = logging.getLogger(__name__)

#: TECH 6.1 的默认可去后缀；线上以 config.TITLE_STRIP_SUFFIXES 为准
DEFAULT_STRIP_SUFFIXES: tuple[str, ...] = ("热搜", "热榜", "爆", "新")

#: 高频虚词/泛词，命中后不作为关键词。
#: 目标不是做完整停用词表，而是避免「是/了/这个/问题」这类词把两条无关标题凑够交集。
DEFAULT_STOPWORDS: frozenset[str] = frozenset(
    """
    的 了 是 在 我 你 他 她 它 我们 你们 他们 自己 这 那 这个 那个 这些 那些
    什么 怎么 为什么 如何 哪些 哪个 多少 是否 有没有 可以 应该 需要 可能 已经
    因为 所以 但是 如果 虽然 不过 而且 并且 或者 还是 就是 不是 没有 只是 这样
    那样 一样 一直 一定 非常 真的 有点 有些 一些 一个 一下 一起 以及 以上 以下
    通过 对于 关于 由于 然后 现在 今天 昨天 明天 目前 此前 之后 之前 时候 时间
    问题 情况 事情 方面 方式 地方 东西 状态 过程 结果 原因 影响 意义 价值
    表示 认为 觉得 应该 能够 进行 出现 发生 成为 作为 存在 包括 属于 具有 带来
    提出 指出 强调 介绍 报道 消息 据悉 记者 网友 大家 很多 更多 最新 相关
    让 来 去 做 被 把 给 从 向 对 与 及 等 更 最 又 再 还 并 或 而 则 其 之
    所 以 于 为 中 后 前 里 外 内 时 年 月 日 上 下 大 小 多 少 高 低 新 老
    """.split()
)

#: 保留的词性（jieba 词性首字母）：名词 n / 动词 v / 形容词 a。
_KEEP_FLAGS = frozenset("nva")

_CHINESE_OR_WORD = re.compile(r"[\u4e00-\u9fff]+|[A-Za-z0-9]+")
_MULTI_SPACE = re.compile(r"\s+")


# ---------------------------------------------------------------------------
# 参数
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class MergeParams:
    """合并与评分参数；默认值与 ``sql/seed.sql`` 的 config 初始值一致。"""

    key_overlap_min: int = 2
    title_sim_min: float = 0.5
    similarity_metric: str = "difflib"      # difflib | jaccard（Q2 定 difflib）
    cooc_bonus: float = 0.1
    top_n_show: int = 50
    keyword_top_k: int = 8
    event_match_window_hours: int = 48
    title_strip_suffixes: tuple[str, ...] = DEFAULT_STRIP_SUFFIXES
    stopwords: frozenset[str] = DEFAULT_STOPWORDS

    @classmethod
    def from_config(cls, config: Mapping[str, Any]) -> "MergeParams":
        """从 ``config`` 表的 ``{key: value}`` 构造；缺项用默认值，坏值记 warning 后忽略。"""
        params = cls()

        def _int(key: str, default: int) -> int:
            raw = config.get(key)
            if raw is None:
                return default
            try:
                return int(str(raw).strip())
            except (TypeError, ValueError):
                logger.warning("config.%s=%r 不是整数，用默认值 %s", key, raw, default)
                return default

        def _float(key: str, default: float) -> float:
            raw = config.get(key)
            if raw is None:
                return default
            try:
                return float(str(raw).strip())
            except (TypeError, ValueError):
                logger.warning("config.%s=%r 不是数字，用默认值 %s", key, raw, default)
                return default

        suffixes = params.title_strip_suffixes
        raw_suffixes = config.get("TITLE_STRIP_SUFFIXES")
        if raw_suffixes:
            try:
                import json

                parsed = json.loads(raw_suffixes) if isinstance(raw_suffixes, str) else raw_suffixes
                if isinstance(parsed, list) and parsed:
                    suffixes = tuple(str(item) for item in parsed if str(item).strip())
            except ValueError:
                logger.warning("config.TITLE_STRIP_SUFFIXES=%r 不是合法 JSON，用默认值", raw_suffixes)

        return cls(
            key_overlap_min=max(1, _int("KEY_OVERLAP_MIN", params.key_overlap_min)),
            title_sim_min=_float("TITLE_SIM_MIN", params.title_sim_min),
            similarity_metric=str(config.get("SIMILARITY_METRIC") or params.similarity_metric).strip().lower(),
            cooc_bonus=_float("COOC_BONUS", params.cooc_bonus),
            top_n_show=max(1, _int("TOP_N_SHOW", params.top_n_show)),
            keyword_top_k=max(1, _int("KEYWORD_TOP_K", params.keyword_top_k)),
            event_match_window_hours=max(1, _int("EVENT_MATCH_WINDOW_HOURS", params.event_match_window_hours)),
            title_strip_suffixes=suffixes,
        )


# ---------------------------------------------------------------------------
# 数据结构
# ---------------------------------------------------------------------------
@dataclass
class PreparedItem:
    """进入合并层的条：原始条目 + 归一化标题 + 关键词。"""

    raw: RawItem
    title_norm: str
    keywords: tuple[str, ...]

    @property
    def platform_code(self) -> str:
        return self.raw.platform_code

    @property
    def rank(self) -> int:
        return self.raw.rank


@dataclass
class EventCluster:
    """同轮内聚到一起的一组条目。"""

    members: list[PreparedItem]
    rep: PreparedItem                      # 代表条目（权重最高平台里名次最好的）
    title_norm: str                        # 代表标题的归一化值，跨轮回连用它

    @property
    def platform_codes(self) -> tuple[str, ...]:
        # 每个平台最多一条（并查集里已保证），保持稳定顺序
        seen: list[str] = []
        for member in self.members:
            if member.platform_code not in seen:
                seen.append(member.platform_code)
        return tuple(seen)

    @property
    def platform_count(self) -> int:
        return len(self.platform_codes)


@dataclass
class EventMember:
    item: PreparedItem
    score_p: float = 0.0

    @property
    def platform_code(self) -> str:
        return self.item.platform_code

    @property
    def rank(self) -> int:
        return self.item.rank


@dataclass
class MergedEvent:
    """可直接落库的事件；字段与 ``events`` / ``event_scores`` 对齐。"""

    event_key: str
    rep_title: str
    rep_title_norm: str
    first_seen: str
    last_seen: str
    platform_count: int
    members: list[EventMember]
    event_id: Optional[int] = None
    is_new: bool = True
    base_score: float = 0.0
    bonus: float = 0.0
    score: float = 0.0
    rank: int = 0

    @property
    def platform_codes(self) -> tuple[str, ...]:
        return tuple(member.platform_code for member in self.members)

    def badges(self, weights: Mapping[str, float], names: Mapping[str, str]) -> str:
        """形如「微博#3 百度#7」，按平台权重降序、名次升序。"""
        ordered = sorted(
            self.members,
            key=lambda m: (-weights.get(m.platform_code, 0.0), m.rank),
        )
        return " ".join(f"{names.get(m.platform_code, m.platform_code)}#{m.rank}" for m in ordered)


# ---------------------------------------------------------------------------
# T3.1 归一化
# ---------------------------------------------------------------------------
def normalize_title(title: str, params: MergeParams | None = None) -> str:
    """TECH 6.1 的七步归一化。"""
    params = params or MergeParams()
    text = unicodedata.normalize("NFKC", str(title or "")).lower()

    # 去话题符号：微博/抖音的 #话题#，NFKC 后全角＃已变半角
    text = text.replace("#", " ")

    # 只保留文字（含 CJK）、数字与空白；标点、emoji（So）、控制符全部丢弃
    kept: list[str] = []
    for char in text:
        category = unicodedata.category(char)
        if category[0] in ("L", "N"):
            kept.append(char)
        elif category in ("Zs", "Zl", "Zp") or char.isspace():
            kept.append(" ")
    text = _MULTI_SPACE.sub(" ", "".join(kept)).strip()

    # 去常见后缀（可能叠加，如「…爆」「…热搜」）
    for _ in range(2):
        for suffix in params.title_strip_suffixes:
            if suffix and text.endswith(suffix) and len(text) > len(suffix) + 1:
                text = text[: -len(suffix)].strip()
                break

    return text


# ---------------------------------------------------------------------------
# T3.2 关键词
# ---------------------------------------------------------------------------
_ENGINE_STATE = {"jieba": None, "posseg": None, "warned": False}


def _load_jieba() -> tuple[Any, Any]:
    """延迟加载 jieba；缺失时返回 (None, None)，由 :func:`_fallback_keywords` 兜底。"""
    if _ENGINE_STATE["jieba"] is not None or _ENGINE_STATE["warned"]:
        return _ENGINE_STATE["jieba"], _ENGINE_STATE["posseg"]

    try:
        import jieba
        import jieba.posseg as posseg

        jieba.setLogLevel(logging.WARNING)
        _ENGINE_STATE["jieba"] = jieba
        _ENGINE_STATE["posseg"] = posseg
    except ImportError:
        _ENGINE_STATE["warned"] = True
        logger.warning("jieba 未安装，关键词提取退回简易分词（合并精度会下降）")
    return _ENGINE_STATE["jieba"], _ENGINE_STATE["posseg"]


def extract_keywords(
    title: str,
    params: MergeParams | None = None,
    top_k: int | None = None,
) -> list[str]:
    """TECH 6.2：jieba 分词 → 词性过滤 → 停用词/单字/纯数字过滤 → Top K。"""
    params = params or MergeParams()
    limit = top_k or params.keyword_top_k
    text = str(title or "").strip()
    if not text:
        return []

    _, posseg = _load_jieba()
    if posseg is None:
        return _fallback_keywords(text, params, limit)

    keywords: list[str] = []
    seen: set[str] = set()
    for pair in posseg.cut(text):
        word = pair.word.strip()
        if len(word) < 2 or len(keywords) >= limit:
            continue
        flag = pair.flag or ""
        if not flag or flag[0] not in _KEEP_FLAGS:
            continue
        lowered = word.lower()
        if lowered in params.stopwords or word.isdigit() or lowered in seen:
            continue
        seen.add(lowered)
        keywords.append(word)
    return keywords


def _fallback_keywords(text: str, params: MergeParams, limit: int) -> list[str]:
    """无 jieba 时的降级分词：按中文串/英文数字串切，长中文串补二元组。"""
    tokens: list[str] = []
    for chunk in _CHINESE_OR_WORD.findall(text):
        if chunk[0].isascii():
            if len(chunk) >= 2:
                tokens.append(chunk)
            continue
        if 2 <= len(chunk) <= 4:
            tokens.append(chunk)
        elif len(chunk) > 4:
            tokens.extend(chunk[i : i + 2] for i in range(len(chunk) - 1))

    keywords: list[str] = []
    seen: set[str] = set()
    for token in tokens:
        lowered = token.lower()
        if lowered in params.stopwords or token.isdigit() or lowered in seen:
            continue
        seen.add(lowered)
        keywords.append(token)
        if len(keywords) >= limit:
            break
    return keywords


# ---------------------------------------------------------------------------
# 相似度
# ---------------------------------------------------------------------------
def similarity(a: str, b: str, params: MergeParams | None = None, keywords: Optional[Sequence[str]] = None) -> float:
    """标题相似度：默认 difflib；``SIMILARITY_METRIC=jaccard`` 时用关键词 Jaccard。"""
    params = params or MergeParams()
    if params.similarity_metric == "jaccard":
        set_a = set(keywords or extract_keywords(a, params))
        set_b = set(keywords or extract_keywords(b, params))
        if not set_a or not set_b:
            return 0.0
        return len(set_a & set_b) / len(set_a | set_b)

    if not a or not b:
        return 0.0
    matcher = SequenceMatcher(None, a, b)
    if matcher.real_quick_ratio() < params.title_sim_min:
        return 0.0
    if matcher.quick_ratio() < params.title_sim_min:
        return 0.0
    return matcher.ratio()


# ---------------------------------------------------------------------------
# 准备
# ---------------------------------------------------------------------------
def prepare(items: Iterable[RawItem], params: MergeParams | None = None) -> list[PreparedItem]:
    """计算归一化标题与关键词，并把 ``title_norm`` 写回 ``RawItem``（落库要用）。"""
    params = params or MergeParams()
    prepared: list[PreparedItem] = []
    for item in items:
        title_norm = normalize_title(item.title, params)
        item.title_norm = title_norm
        prepared.append(
            PreparedItem(
                raw=item,
                title_norm=title_norm,
                keywords=tuple(extract_keywords(item.title, params)),
            )
        )
    return prepared


# ---------------------------------------------------------------------------
# T3.3 合并
# ---------------------------------------------------------------------------
def cluster_events(
    prepared: Sequence[PreparedItem],
    params: MergeParams | None = None,
    weights: Mapping[str, float] | None = None,
) -> list[EventCluster]:
    """同轮跨平台合并。返回按「覆盖平台数、最优名次」排序的簇列表。"""
    params = params or MergeParams()
    weights = weights or {}
    count = len(prepared)
    if count == 0:
        return []

    parent = list(range(count))
    members = [{index} for index in range(count)]
    platforms = [{prepared[index].platform_code} for index in range(count)]

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    def union(left: int, right: int) -> bool:
        root_l, root_r = find(left), find(right)
        if root_l == root_r:
            return False
        # 同一平台在一个事件里最多出现一次，避免传递性把同一平台两条并进同一事件
        if platforms[root_l] & platforms[root_r]:
            return False
        if len(members[root_l]) < len(members[root_r]):
            root_l, root_r = root_r, root_l
        parent[root_r] = root_l
        members[root_l] |= members[root_r]
        platforms[root_l] |= platforms[root_r]
        return True

    for i in range(count):
        for j in range(i + 1, count):
            left, right = prepared[i], prepared[j]
            if left.platform_code == right.platform_code:
                continue
            overlap = len(set(left.keywords) & set(right.keywords))
            if overlap < params.key_overlap_min:
                continue
            if similarity(left.title_norm, right.title_norm, params, keywords=left.keywords) < params.title_sim_min:
                continue
            union(i, j)

    grouped: dict[int, list[int]] = {}
    for index in range(count):
        grouped.setdefault(find(index), []).append(index)

    clusters: list[EventCluster] = []
    for indexes in grouped.values():
        cluster_members = [prepared[index] for index in indexes]
        rep = max(
            cluster_members,
            key=lambda item: (weights.get(item.platform_code, 0.0), -item.rank),
        )
        clusters.append(
            EventCluster(
                members=cluster_members,
                rep=rep,
                title_norm=rep.title_norm,
            )
        )

    clusters.sort(key=lambda cluster: (-cluster.platform_count, cluster.rep.rank))
    return clusters


def make_event_key(round_key: str, platform_code: str, title_norm: str) -> str:
    """新事件的稳定身份：首次生成后永不重算（Q1）。"""
    seed = f"{round_key}|{platform_code}|{title_norm}".encode("utf-8")
    return hashlib.sha256(seed).hexdigest()[:16]


def build_events(
    clusters: Sequence[EventCluster],
    existing: Optional[Sequence[Mapping[str, Any]]] = None,
    *,
    round_key: str = "",
    collected_at: str = "",
    params: MergeParams | None = None,
) -> list[MergedEvent]:
    """把簇转成事件：先与 ``existing`` 回连，命中复用 ``event_key``，否则新建。

    ``existing`` 每项至少包含 ``id`` / ``event_key`` / ``rep_title_norm`` / ``first_seen``，
    由 main 从 ``events`` 表按 ``last_seen >= now-window`` 查出。
    """
    params = params or MergeParams()
    candidates = list(existing or [])

    # 一对一匹配：先算全部候选对，再按相似度从高到低贪心分配
    scored_pairs: list[tuple[float, int, int]] = []
    existing_keywords = [
        set(extract_keywords(str(record.get("rep_title_norm") or ""), params)) for record in candidates
    ]
    for cluster_index, cluster in enumerate(clusters):
        for existing_index, record in enumerate(candidates):
            other = str(record.get("rep_title_norm") or "")
            if not other:
                continue
            # 归一化标题完全相同是最强信号，直接命中；
            # 否则关键词极少的短标题（如「XX访华」）永远凑不够交集，每轮都会新建事件、趋势断线
            if cluster.title_norm and cluster.title_norm == other:
                scored_pairs.append((1.0, cluster_index, existing_index))
                continue
            overlap = len(set(cluster.rep.keywords) & existing_keywords[existing_index])
            if overlap < params.key_overlap_min:
                continue
            score = similarity(cluster.title_norm, other, params)
            if score < params.title_sim_min:
                continue
            scored_pairs.append((score, cluster_index, existing_index))

    scored_pairs.sort(reverse=True)
    matched_clusters: dict[int, Mapping[str, Any]] = {}
    used_existing: set[int] = set()
    for _, cluster_index, existing_index in scored_pairs:
        if cluster_index in matched_clusters or existing_index in used_existing:
            continue
        matched_clusters[cluster_index] = candidates[existing_index]
        used_existing.add(existing_index)

    events: list[MergedEvent] = []
    for index, cluster in enumerate(clusters):
        record = matched_clusters.get(index)
        if record is not None:
            event_key = str(record["event_key"])
            event_id = int(record["id"]) if record.get("id") is not None else None
            first_seen = str(record.get("first_seen") or collected_at)
            is_new = False
        else:
            event_key = make_event_key(round_key, cluster.rep.platform_code, cluster.title_norm)
            event_id = None
            first_seen = collected_at
            is_new = True

        events.append(
            MergedEvent(
                event_key=event_key,
                rep_title=cluster.rep.raw.title,
                rep_title_norm=cluster.title_norm,
                first_seen=first_seen,
                last_seen=collected_at,
                platform_count=cluster.platform_count,
                members=[EventMember(item=member) for member in cluster.members],
                event_id=event_id,
                is_new=is_new,
            )
        )
    return events


# ---------------------------------------------------------------------------
# T3.4 综合分
# ---------------------------------------------------------------------------
def score_events(
    events: Sequence[MergedEvent],
    weights: Mapping[str, float],
    platform_counts: Mapping[str, int],
    params: MergeParams | None = None,
) -> list[MergedEvent]:
    """按 TECH 6.4 计分并排名（返回同一批对象，按 rank 升序）。"""
    params = params or MergeParams()

    for event in events:
        total = 0.0
        for member in event.members:
            total_platform = max(1, int(platform_counts.get(member.platform_code, 0)))
            norm = (total_platform - member.rank + 1) / total_platform
            norm = max(0.0, norm)
            member.score_p = norm * float(weights.get(member.platform_code, 0.0))
            total += member.score_p
        event.base_score = total
        event.bonus = params.cooc_bonus * (event.platform_count - 1) if event.platform_count > 1 else 0.0
        event.score = event.base_score + event.bonus

    ordered = sorted(
        events,
        key=lambda event: (
            -event.score,
            -event.platform_count,
            min((member.rank for member in event.members), default=math.inf),
            event.event_key,
        ),
    )
    for position, event in enumerate(ordered, start=1):
        event.rank = position
    return ordered


def top_events(events: Sequence[MergedEvent], limit: int | None = None) -> list[MergedEvent]:
    """按 rank 截断（展示层用，默认前 TOP_N_SHOW 条）。"""
    return list(events[:limit] if limit else events)


# ---------------------------------------------------------------------------
# 一站式入口（方便测试与 main 复用）
# ---------------------------------------------------------------------------
def merge_round(
    items: Sequence[RawItem],
    *,
    weights: Mapping[str, float],
    platform_counts: Mapping[str, int],
    existing: Optional[Sequence[Mapping[str, Any]]] = None,
    round_key: str = "",
    collected_at: str = "",
    params: MergeParams | None = None,
) -> list[MergedEvent]:
    """prepare → cluster → build → score 一次跑完。"""
    params = params or MergeParams()
    prepared = prepare(items, params)
    clusters = cluster_events(prepared, params, weights)
    events = build_events(
        clusters,
        existing,
        round_key=round_key,
        collected_at=collected_at,
        params=params,
    )
    return score_events(events, weights, platform_counts, params)
