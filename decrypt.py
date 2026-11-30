#!/usr/bin/env python3
"""零号热搜（ZoneHot）· 本地解密脚本
文号：【ZONE O2026 第13号】 规格：TECH 10.4 · WBS T9.2

把仓库里下载下来的加密 TXT 还原成可读的制表符文本。

用法（二选一）：

1. 拖拽：把加密的 .txt 文件拖到 decrypt.bat 上（可一次拖多个，也可以整轮 13 个一起拖）；
2. 命令行：``python decrypt.py 文件1.txt 文件2.txt``

密钥读取顺序（找到就用，不会打印密钥本身）：

1. ``--key-file`` 指定的文件；
2. 环境变量 ``FERNET_KEY``；
3. 本脚本同目录下的 ``key.txt``（第一行有效内容）。

输出：与输入同目录、同名的 ``<原名>_decrypted.txt``（覆盖同名旧结果）。
退出码：0 全部成功；1 有文件失败；2 环境/密钥问题（没动手）。

安全提醒：``key.txt`` 千万不要提交到仓库，也不要放进截图或聊天记录。
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

try:
    from cryptography.fernet import Fernet, InvalidToken
except ImportError:  # pragma: no cover - 只在本机缺库时触发
    print("[错误] 缺少 cryptography 库。")
    print("       请在命令行执行：python -m pip install cryptography")
    raise SystemExit(2)

ENV_KEY = "FERNET_KEY"
KEY_FILENAME = "key.txt"
OUTPUT_SUFFIX = "_decrypted.txt"


class KeyError_(Exception):
    """密钥相关的可预期错误（名字避开内置 KeyError，方便区分）。"""


def _configure_stdout() -> None:
    """Windows 的 cmd 默认是 GBK，统一成 UTF-8 避免中文乱码。"""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):  # 非 TextIOWrapper 时忽略
            pass


def _clean_key(text: str) -> str:
    return text.strip().strip('"').strip("'").strip()


def _read_key_file(path: Path) -> str:
    try:
        content = path.read_text(encoding="utf-8-sig", errors="ignore")
    except OSError as exc:
        raise KeyError_(f"读取密钥文件失败：{path}（{exc}）") from exc

    for line in content.splitlines():
        candidate = _clean_key(line)
        if candidate and not candidate.startswith("#"):
            return candidate
    raise KeyError_(f"密钥文件是空的：{path}")


def _validate_key(key: str) -> None:
    try:
        Fernet(key.encode("utf-8"))
    except (ValueError, TypeError) as exc:
        raise KeyError_(
            "密钥格式不正确（应为 Fernet.generate_key() 生成的 44 位 Base64 串，"
            "以 = 结尾）"
        ) from exc


def resolve_key(explicit: str | None = None) -> tuple[str, str]:
    """返回 (密钥, 来源描述)；找不到就抛 KeyError_。"""
    if explicit:
        path = Path(explicit).expanduser()
        if not path.is_file():
            raise KeyError_(f"指定的密钥文件不存在：{path}")
        key = _read_key_file(path)
        _validate_key(key)
        return key, f"密钥文件 {path}"

    env_key = _clean_key(os.environ.get(ENV_KEY, ""))
    if env_key:
        _validate_key(env_key)
        return env_key, f"环境变量 {ENV_KEY}（值已隐藏）"

    local = Path(__file__).resolve().parent / KEY_FILENAME
    if local.is_file():
        key = _read_key_file(local)
        _validate_key(key)
        return key, f"密钥文件 {local}"

    raise KeyError_(
        "没有找到密钥。三种办法任选一种：\n"
        f"   1) 把密钥保存成 {local}（第一行，纯文本）；\n"
        f"   2) 设置环境变量 {ENV_KEY}；\n"
        "   3) 运行时加参数 --key-file <密钥文件路径>。"
    )


def decrypt_file(path: Path, fernet: Fernet, *, open_after: bool = False) -> Path:
    """解密单个文件并写出 ``*_decrypted.txt``，返回输出路径。"""
    if path.is_dir():
        raise ValueError("这是一个文件夹，请拖拽其中的 .txt 文件")

    name = path.name.lower()
    if name == KEY_FILENAME.lower():
        raise ValueError("这是密钥文件，不是加密归档")
    if name.endswith(OUTPUT_SUFFIX):
        raise ValueError("这个文件看起来已经是解密后的文本了")

    try:
        payload = path.read_bytes()
    except OSError as exc:
        raise ValueError(f"读取失败：{exc}") from exc

    if not payload:
        raise ValueError("文件是空的")

    try:
        plain = fernet.decrypt(payload)
    except InvalidToken as exc:
        raise ValueError(
            "解密失败：密钥不匹配，或这个文件不是本项目的加密 TXT（也可能文件损坏）"
        ) from exc

    try:
        text = plain.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("解密成功但内容不是 UTF-8 文本，可能不是本项目的归档") from exc

    output = path.with_name(path.stem + OUTPUT_SUFFIX)
    try:
        output.write_text(text, encoding="utf-8", newline="")
    except OSError as exc:
        raise ValueError(f"写不进去：{output}（{exc}）") from exc

    lines = text.splitlines()
    print(f"   行数：{len(lines)}（含表头）")
    for line in lines[:3]:
        print(f"   | {line}")

    if open_after and os.name == "nt":
        try:
            os.startfile(str(output))  # type: ignore[attr-defined]
        except OSError:
            pass  # 打不开就用编辑器手动打开，不影响解密结果

    return output


def main(argv: list[str] | None = None) -> int:
    _configure_stdout()

    parser = argparse.ArgumentParser(
        description="零号热搜归档解密：把加密 TXT 还原为明文",
    )
    parser.add_argument("files", nargs="*", help="要解密的 .txt 文件（可多个）")
    parser.add_argument("--key-file", default="", help="指定密钥文件（默认环境变量或同目录 key.txt）")
    parser.add_argument("--open", action="store_true", help="解密后用默认程序打开（仅单文件、仅 Windows）")
    args = parser.parse_args(argv)

    print("零号热搜 · 归档解密")
    print("-" * 56)

    if not args.files:
        print("用法：把加密的 .txt 拖到 decrypt.bat 上，或执行")
        print("      python decrypt.py 文件.txt [更多文件...]")
        return 2

    try:
        key, source = resolve_key(args.key_file or None)
    except KeyError_ as exc:
        print(f"[错误] {exc}")
        return 2

    print(f"密钥来源：{source}")
    print(f"待处理：{len(args.files)} 个文件")
    print("-" * 56)

    fernet = Fernet(key.encode("utf-8"))
    open_after = bool(args.open) and len(args.files) == 1

    ok = 0
    failed = 0
    for raw in args.files:
        path = Path(raw).expanduser()
        print(f"[处理] {path}")
        if not path.exists():
            print("   [失败] 文件不存在")
            failed += 1
            continue
        try:
            output = decrypt_file(path, fernet, open_after=open_after)
        except ValueError as exc:
            print(f"   [失败] {exc}")
            failed += 1
            continue
        print(f"   [完成] → {output}")
        ok += 1

    print("-" * 56)
    print(f"成功 {ok} 个，失败 {failed} 个。")
    if failed and not ok:
        print("提示：确认使用的是生成归档时那一次 FERNET_KEY（换过密钥就解不开旧文件）。")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
