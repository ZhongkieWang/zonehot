"""Cloudflare D1 写入封装（TECH 第 7 节 · T4.3）。

设计要点：

1. **绑定参数上限 100 是硬约束**。D1 的 REST 接口单条语句最多 100 个绑定参数，
   所以「每批 100 条」不能直接照搬——按 ``100 // 列数`` 自动切分
   （``raw_items`` 9 列 → 11 行/语句，``event_members`` 6 列 → 16 行/语句）；
2. **失败重试 3 次**，指数退避；4xx（除 429）不重试，直接抛 :class:`D1Error`；
3. **Token 只走 Authorization 头**，本模块不打印任何凭据，异常信息里也不带 token；
4. 传输层可注入（``transport=callable(sql, params) -> dict``），
   便于用内存 SQLite 复刻 D1 的 REST 返回结构做离线测试。

D1 REST 返回结构（本模块依赖的部分）::

    {"success": true,
     "result": [{"results": [...], "meta": {"changes": 3, "last_row_id": 42}}],
     "errors": []}
"""

from __future__ import annotations

import logging
import os
import re
import time
from typing import Any, Callable, Iterable, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

D1_QUERY_URL = (
    "https://api.cloudflare.com/client/v4/accounts/{account_id}"
    "/d1/database/{database_id}/query"
)

#: D1 单语句绑定参数上限
MAX_BOUND_PARAMS = 100

_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class D1Error(RuntimeError):
    """D1 调用失败。``retryable`` 表示是否值得重试（5xx / 429 / 网络错误）。"""

    def __init__(self, message: str, *, status_code: Optional[int] = None, retryable: bool = False) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.retryable = retryable


class D1Client:
    """极简 D1 REST 客户端：只做 query / execute / insert。"""

    def __init__(
        self,
        account_id: Optional[str],
        database_id: Optional[str],
        token: Optional[str],
        *,
        transport: Optional[Callable[[str, Sequence[Any]], Mapping[str, Any]]] = None,
        timeout: float = 30.0,
        retries: int = 3,
        backoff: float = 1.0,
    ) -> None:
        self.account_id = (account_id or "").strip()
        self.database_id = (database_id or "").strip()
        self._token = (token or "").strip()
        self.timeout = timeout
        self.retries = max(0, retries)
        self.backoff = backoff
        self._transport = transport

    # -- 构造 -------------------------------------------------------------
    @classmethod
    def from_env(cls, **kwargs: Any) -> "D1Client":
        return cls(
            os.environ.get("D1_ACCOUNT_ID"),
            os.environ.get("D1_DATABASE_ID"),
            os.environ.get("D1_API_TOKEN"),
            **kwargs,
        )

    @property
    def configured(self) -> bool:
        return bool(self.account_id and self.database_id and self._token)

    def __repr__(self) -> str:  # 不泄漏 token
        return f"D1Client(account={self.account_id!r}, database={self.database_id!r}, configured={self.configured})"

    # -- 基础调用 ---------------------------------------------------------
    def query(self, sql: str, params: Optional[Sequence[Any]] = None) -> list[dict[str, Any]]:
        """执行 SQL 并返回 rows（非 SELECT 语句返回空列表）。"""
        return list(self.execute(sql, params)["results"])

    def execute(self, sql: str, params: Optional[Sequence[Any]] = None) -> dict[str, Any]:
        """执行一条 SQL，返回 ``{"results": [...], "meta": {...}}``。"""
        payload = self._call(sql, list(params or []))
        results = (payload.get("result") or [{}])[0]
        return {
            "results": results.get("results") or [],
            "meta": results.get("meta") or {},
        }

    def ping(self) -> bool:
        """``SELECT 1``，用于验证账号/库/Token 是否可用。"""
        rows = self.query("SELECT 1 AS ok")
        return bool(rows) and int(rows[0].get("ok", 0)) == 1

    # -- 写入 -------------------------------------------------------------
    def insert_row(self, table: str, data: Mapping[str, Any]) -> int:
        """插入一行，返回自增 id（``meta.last_row_id``）。"""
        columns = list(data.keys())
        _validate_ident(table)
        for column in columns:
            _validate_ident(column)
        placeholders = ",".join("?" for _ in columns)
        sql = f"INSERT INTO {table} ({','.join(columns)}) VALUES ({placeholders})"
        meta = self.execute(sql, [data[column] for column in columns])["meta"]
        return int(meta.get("last_row_id") or 0)

    def insert_rows(
        self,
        table: str,
        columns: Sequence[str],
        rows: Iterable[Sequence[Any]],
        *,
        max_params: int = MAX_BOUND_PARAMS,
    ) -> int:
        """批量插入：按 ``max_params // 列数`` 自动切分，返回写入行数。

        不返回自增 id——批量插入后如需 id，请再 ``SELECT``（调用方按业务键映射）。
        """
        _validate_ident(table)
        for column in columns:
            _validate_ident(column)

        width = len(columns)
        if width == 0:
            raise ValueError("columns 不能为空")

        chunk: list[Sequence[Any]] = []
        written = 0
        per_statement = max(1, max_params // width)
        head = f"INSERT INTO {table} ({','.join(columns)}) VALUES "
        single = "(" + ",".join("?" for _ in range(width)) + ")"

        def flush() -> None:
            nonlocal written
            if not chunk:
                return
            sql = head + ",".join(single for _ in chunk)
            params = [value for row in chunk for value in row]
            self.execute(sql, params)
            written += len(chunk)
            chunk.clear()

        for row in rows:
            if len(row) != width:
                raise ValueError(f"{table}: 行宽 {len(row)} 与列数 {width} 不一致")
            chunk.append(tuple(row))
            if len(chunk) >= per_statement:
                flush()
        flush()
        return written

    # -- 传输层 -----------------------------------------------------------
    def _call(self, sql: str, params: Sequence[Any]) -> Mapping[str, Any]:
        last_error: Optional[Exception] = None
        attempts = self.retries + 1
        for attempt in range(1, attempts + 1):
            try:
                return self._send(sql, params)
            except D1Error as exc:
                last_error = exc
                if not exc.retryable or attempt >= attempts:
                    raise
                logger.warning(
                    "D1 调用失败（第 %d/%d 次，可重试）：%s", attempt, attempts, exc
                )
            except Exception as exc:  # 网络异常等，一律按可重试处理
                last_error = exc
                if attempt >= attempts:
                    raise D1Error(f"D1 请求异常：{exc}", retryable=True) from exc
                logger.warning("D1 请求异常（第 %d/%d 次）：%s", attempt, attempts, exc)
            time.sleep(self.backoff * (2 ** (attempt - 1)))

        raise D1Error(f"D1 调用失败：{last_error}", retryable=True)

    def _send(self, sql: str, params: Sequence[Any]) -> Mapping[str, Any]:
        if self._transport is not None:
            return self._transport(sql, params)

        if not self.configured:
            raise D1Error("D1 未配置（缺少 D1_ACCOUNT_ID / D1_DATABASE_ID / D1_API_TOKEN）")

        try:
            import requests
        except ImportError as exc:  # pragma: no cover
            raise D1Error("requests 未安装") from exc

        url = D1_QUERY_URL.format(account_id=self.account_id, database_id=self.database_id)
        response = requests.post(
            url,
            headers={
                "Authorization": f"Bearer {self._token}",
                "Content-Type": "application/json",
            },
            json={"sql": sql, "params": list(params)},
            timeout=self.timeout,
        )

        if response.status_code == 429:
            raise D1Error("D1 限流（429）", status_code=429, retryable=True)
        if response.status_code >= 500:
            raise D1Error(
                f"D1 服务端错误（HTTP {response.status_code}）",
                status_code=response.status_code,
                retryable=True,
            )
        if response.status_code != 200:
            raise D1Error(
                f"D1 拒绝请求（HTTP {response.status_code}）：{_short(response.text)}",
                status_code=response.status_code,
            )

        try:
            payload = response.json()
        except ValueError as exc:
            raise D1Error("D1 返回的不是合法 JSON", retryable=True) from exc

        if not payload.get("success"):
            raise D1Error(f"D1 执行失败：{_short(str(payload.get('errors')))}")
        return payload


def _validate_ident(value: str) -> None:
    if not _IDENT_RE.match(value or ""):
        raise ValueError(f"非法标识符：{value!r}")


def _short(text: str, limit: int = 200) -> str:
    text = (text or "").replace("\n", " ").strip()
    return text[:limit]
