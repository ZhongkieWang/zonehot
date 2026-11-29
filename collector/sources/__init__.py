"""平台采集模块（每个平台一个文件，统一返回 ``base.RawItem``）。

规划（T2.2-T2.6）::

    official/  zhihu.py  bilibili.py  baidu.py  weibo.py  douyin.py
    dailyhot.py            # 统一封装 DailyHotApi 的 8 个平台

目前仅提供 ``base.py``（R1），具体采集器在 WP2 实现。
"""

from __future__ import annotations
