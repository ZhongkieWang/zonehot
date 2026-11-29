"""零号热搜（ZoneHot）采集端。

入口：``collector/main.py``（T2.7 实现），串起 采集 → 归一化/合并/综合分 →
写 D1 → 生成加密 TXT 归档。
"""

from __future__ import annotations

__all__ = ["__version__"]

__version__ = "0.1.0"
