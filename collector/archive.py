"""TXT 归档与 Fernet 加密（TECH 第 10 节 · T5.1-T5.4）。

一轮归档产出：

::

    data/2026/2611/261130/26113010/26113010_weibo.txt     # Fernet 密文，后缀仍是 .txt
    data/2026/2611/261130/_errors.json                     # 明文，按天合并

约定：

* 目录层级 ``20YY / YYMM / YYMMDD / YYMMDDHH`` 全部从 ``round_key`` 推导，
  hour 为北京时间（Q3 的偶数槽位），跨日/跨月/跨年自动正确；
* 文件内容（加密前）是 5 列 TSV，首行表头：
  ``rank / title / hot_value / url / collected_at``，空值留空（连制表符保留）；
* 加密密钥只从环境变量 ``FERNET_KEY`` 读，绝不落盘、绝不打印；
* ``_errors.json`` 只在**本轮有失败平台**时写：按天读旧文件、合并本轮条目、
  整体写回（同一天 12 轮不会互相覆盖，Q10）；
* 写文件用「临时文件 + 原子替换」，避免半截密文。

与 TECH 10.3 的一处实现差异：文档写「先写明文再原地加密」，这里**直接写密文**。
原因是不让明文在两个系统调用之间出现在磁盘上——崩溃时宁可少一个文件，
也不要往公开仓库提交明文；对外表现（后缀 .txt、打开是乱码、解密后一致）完全相同。
"""

from __future__ import annotations

import json
import logging
import os
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional, Sequence

from .sources.base import RawItem

logger = logging.getLogger(__name__)

ARCHIVE_ROOT = "data"
KEY_ENV_VAR = "FERNET_KEY"

#: TXT 表头（TECH 10.2）
COLUMNS = ("rank", "title", "hot_value", "url", "collected_at")
HEADER_LINE = "\t".join(COLUMNS)

_ROUND_KEY_RE = re.compile(r"^(\d{2})(\d{2})(\d{2})(\d{2})$")
_PLATFORM_RE = re.compile(r"^[a-z0-9_]+$")

ERRORS_FILENAME = "_errors.json"


class ArchiveError(RuntimeError):
    """归档失败：密钥缺失/非法、round_key 非法、目录不可写等。"""


@dataclass
class ArchiveReport:
    round_key: str
    root: Path
    files: list[Path] = field(default_factory=list)
    total_bytes: int = 0
    errors_path: Optional[Path] = None
    skipped: list[str] = field(default_factory=list)

    @property
    def directory(self) -> Path:
        return round_dir(self.round_key, self.root)


# ---------------------------------------------------------------------------
# 路径规则（T5.2）
# ---------------------------------------------------------------------------
def parse_round_key(round_key: str) -> tuple[str, str, str, str]:
    """把 ``YYMMDDHH`` 拆成 (yy, mm, dd, hh) 并做范围校验。"""
    match = _ROUND_KEY_RE.match(str(round_key or ""))
    if not match:
        raise ArchiveError(f"round_key 必须是 8 位数字 YYMMDDHH，收到：{round_key!r}")

    yy, mm, dd, hh = match.groups()
    if not 1 <= int(mm) <= 12:
        raise ArchiveError(f"round_key 月份非法：{round_key!r}")
    if not 1 <= int(dd) <= 31:
        raise ArchiveError(f"round_key 日期非法：{round_key!r}")
    if not 0 <= int(hh) <= 23:
        raise ArchiveError(f"round_key 小时非法：{round_key!r}")
    return yy, mm, dd, hh


def day_dir(round_key: str, root: str | Path = ARCHIVE_ROOT) -> Path:
    """``data/20YY/YYMM/YYMMDD``"""
    yy, mm, dd, _ = parse_round_key(round_key)
    return Path(root) / f"20{yy}" / f"{yy}{mm}" / f"{yy}{mm}{dd}"


def round_dir(round_key: str, root: str | Path = ARCHIVE_ROOT) -> Path:
    """``data/20YY/YYMM/YYMMDD/YYMMDDHH``"""
    yy, mm, dd, hh = parse_round_key(round_key)
    return day_dir(round_key, root) / f"{yy}{mm}{dd}{hh}"


def build_path(round_key: str, platform_code: str, root: str | Path = ARCHIVE_ROOT) -> Path:
    """``data/20YY/YYMM/YYMMDD/YYMMDDHH/YYMMDDHH_<platform>.txt``"""
    if not _PLATFORM_RE.match(str(platform_code or "")):
        raise ArchiveError(f"平台标识非法：{platform_code!r}")
    return round_dir(round_key, root) / f"{round_key}_{platform_code}.txt"


def errors_path(round_key: str, root: str | Path = ARCHIVE_ROOT) -> Path:
    return day_dir(round_key, root) / ERRORS_FILENAME


# ---------------------------------------------------------------------------
# TXT 内容（T5.1）
# ---------------------------------------------------------------------------
def render_txt(items: Iterable[RawItem]) -> str:
    """生成 5 列 TSV 文本（含表头、末尾换行）。"""
    ordered = sorted(items, key=lambda item: item.rank)
    lines = [HEADER_LINE]
    for item in ordered:
        lines.append(
            "\t".join(
                (
                    str(int(item.rank)),
                    _clean_cell(item.title),
                    "" if item.hot_value is None else str(int(item.hot_value)),
                    _clean_cell(item.url),
                    _clean_cell(item.collected_at),
                )
            )
        )
    return "\n".join(lines) + "\n"


def _clean_cell(value: Any) -> str:
    """制表符/换行会把 TSV 撑坏，统一压成空格。"""
    if value is None:
        return ""
    text = str(value).replace("\t", " ").replace("\r", " ").replace("\n", " ")
    return " ".join(text.split()).strip()


# ---------------------------------------------------------------------------
# 加密（T5.3）
# ---------------------------------------------------------------------------
def load_key(env: Optional[Mapping[str, str]] = None) -> str:
    """从环境变量读 FERNET_KEY；缺失或明显非法时抛 :class:`ArchiveError`。"""
    source = env if env is not None else os.environ
    key = (source.get(KEY_ENV_VAR) or "").strip()
    if not key:
        raise ArchiveError(
            f"未设置 {KEY_ENV_VAR}：请从 GitHub Secrets 或本地密码管理器取出密钥后注入环境变量"
        )
    _fernet(key)  # 提前校验，避免跑到一半才发现 key 错了
    return key


def _fernet(key: str | bytes):
    try:
        from cryptography.fernet import Fernet
    except ImportError as exc:  # pragma: no cover - 环境问题
        raise ArchiveError("cryptography 未安装，无法加密归档") from exc

    raw = key if isinstance(key, bytes) else str(key).strip().encode("utf-8")
    try:
        return Fernet(raw)
    except (ValueError, TypeError) as exc:
        raise ArchiveError(f"{KEY_ENV_VAR} 不合法（应为 Fernet.generate_key() 生成的 Base64 串）") from exc


def encrypt_text(text: str, key: str | bytes) -> bytes:
    return _fernet(key).encrypt(text.encode("utf-8"))


def decrypt_bytes(data: bytes, key: str | bytes) -> str:
    """解密用（本地校验/T9.2 的解密脚本会复用同一套逻辑）。"""
    try:
        return _fernet(key).decrypt(data).decode("utf-8")
    except ArchiveError:
        raise
    except Exception as exc:  # InvalidToken
        raise ArchiveError(f"解密失败：密钥不匹配或密文损坏（{type(exc).__name__}）") from exc


def write_encrypted(path: Path, text: str, key: str | bytes) -> int:
    """加密后原子写入，返回字节数。"""
    payload = encrypt_text(text, key)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(payload)
    os.replace(tmp, path)  # Windows POSIX 都支持覆盖式替换
    return len(payload)


# ---------------------------------------------------------------------------
# 错误日志（T5.4 / Q10）
# ---------------------------------------------------------------------------
def merge_errors(
    round_key: str,
    errors: Sequence[Mapping[str, Any]],
    root: str | Path = ARCHIVE_ROOT,
    *,
    now: Optional[datetime] = None,
) -> Optional[Path]:
    """把本轮失败平台合并进当天的 ``_errors.json``；本轮全成功则不写、不建文件。"""
    if not errors:
        return None

    path = errors_path(round_key, root)
    document = _read_errors(path)
    stamp = (now or datetime.now()).isoformat(timespec="seconds")

    document[str(round_key)] = [
        {
            "platform": str(error.get("platform") or ""),
            "attempts": int(error.get("attempts") or 0),
            "error": str(error.get("error") or "")[:500],
            "ts": stamp,
        }
        for error in errors
    ]

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)
    return path


def _read_errors(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        # 文件坏掉时不要直接覆盖历史：挪到旁边留证，再从空文档开始
        backup = path.with_name(f"{path.stem}.corrupt-{datetime.now():%Y%m%d%H%M%S}.json")
        try:
            path.replace(backup)
            logger.warning("_errors.json 解析失败（%s），已备份为 %s", exc, backup.name)
        except OSError:
            logger.error("_errors.json 解析失败且无法备份：%s", exc)
        return {}
    return document if isinstance(document, dict) else {}


# ---------------------------------------------------------------------------
# 一轮归档
# ---------------------------------------------------------------------------
def archive_round(
    items_by_platform: Mapping[str, Sequence[RawItem]],
    round_key: str,
    *,
    errors: Optional[Sequence[Mapping[str, Any]]] = None,
    root: str | Path = ARCHIVE_ROOT,
    key: Optional[str] = None,
    now: Optional[datetime] = None,
) -> ArchiveReport:
    """为每个有数据的平台写一个加密 TXT，并把错误合并进当天日志。"""
    parse_round_key(round_key)  # 先校验，别写一半才发现路径非法
    fernet_key = key or load_key()

    report = ArchiveReport(round_key=round_key, root=Path(root))
    for platform_code, items in items_by_platform.items():
        if not items:
            report.skipped.append(platform_code)
            continue
        path = build_path(round_key, platform_code, root)
        size = write_encrypted(path, render_txt(items), fernet_key)
        report.files.append(path)
        report.total_bytes += size
        logger.info("归档 %s（%d 条，%d 字节）", path, len(items), size)

    report.errors_path = merge_errors(round_key, errors or [], root, now=now)
    return report
