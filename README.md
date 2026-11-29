# 零号热搜 / ZoneHot

> 文号：【ZONE O2026 第13号】　当前阶段：**R1（基础设施与数据结构）**

7×24 小时运行的全网热搜聚合站：每 2 小时采集 13 个国内平台热榜，合并成跨平台「综合榜」，全量存入 Cloudflare D1，每轮数据加密归档回仓库，前端是 GitHub Pages 上的纯静态页面。

## 架构

```
GitHub Actions（cron 0 */2 * * *，UTC → 北京偶数整点）
  ├─ Python 采集 13 平台
  ├─ 归一化 → 关键词 → 跨平台合并 → 综合分
  ├─ 写入 Cloudflare D1（全量，只增不删）
  └─ 每平台 TXT → Fernet 加密 → commit 回 data/20YY/YYMM/YYMMDD/YYMMDDHH/

Cloudflare D1
  ▲ 只读（Worker 绑定，Token 不出后端）
Cloudflare Worker → 只读 JSON API（CORS 白名单）
  ▲ fetch
GitHub Pages（原生 HTML/CSS/JS + Chart.js CDN，无构建）

所有者：GitHub 上按日期下载加密 TXT → 本地 decrypt.bat 解密阅读
```

## 目录

| 路径 | 用途 | 状态 |
|---|---|---|
| `collector/sources/base.py` | 采集源统一数据结构 `RawItem` 与契约 | ✅ R1 |
| `collector/sources/` | 各平台采集器（5 官方 + 1 DailyHotApi 封装） | WP2 |
| `collector/merge.py` | 标题归一化、关键词、合并、综合分 | WP3 |
| `collector/d1.py` | D1 REST 写入封装 | WP4 |
| `collector/archive.py` | TXT 生成 + Fernet 加密 + 路径规则 | WP5 |
| `sql/schema.sql` | D1 七张表与索引 | ✅ R1 |
| `sql/seed.sql` | 13 平台权重 + 参数默认值 | ✅ R1 |
| `data/` | 加密归档（`20YY/YYMM/YYMMDD/YYMMDDHH/`） | 运行期产生 |
| `web/` | GitHub Pages 前端 | WP8 |
| `worker/src/` | 只读 API | WP7 |
| `tests/fixtures/` | 采集响应样本，供离线单测 | WP2 起 |
| `docs/` | PRD / TECH / WBS 正式文档 | T9.4 迁入 |

## 关键约定

- **轮次标识**：`round_key = YYMMDDHH`（北京时间，向下取整到 2 小时槽位）。目录名、commit message、D1 `batches.round_key` 三处必须一致。
- **时间格式**：一律 ISO 8601 带 `+08:00`，如 `2026-11-29T14:00:00+08:00`；Actions runner 默认 UTC，脚本内需显式用 `Asia/Shanghai`。
- **参数外置**：权重在 `platforms` 表，阈值/条数在 `config` 表；改配置下一轮生效，代码不硬编码。
- **只增不删**：任何表都不做删除；网站 30 天是默认展示窗口，不是保留期。

## 部署前置：Secrets 与 Variables

| 名称 | 类型 | 用途 |
|---|---|---|
| `D1_ACCOUNT_ID` | Secret | Cloudflare 账号 ID |
| `D1_DATABASE_ID` | Secret | D1 数据库 ID |
| `D1_API_TOKEN` | Secret | D1 **写**权限 Token（仅 Actions 使用） |
| `FERNET_KEY` | Secret | 归档加密密钥 |
| `DAILYHOT_BASE` | Variable | DailyHotApi Base URL（当前为公共镜像，后续切自部署） |

> 值只存在于 GitHub Secrets / Variables 与所有者本地，**不入库、不进日志、不写进 README**。

## 安全红线

1. 前端源码中不得出现任何 Cloudflare Token；浏览器只访问 Worker 只读接口。
2. Worker 内不得包含 `INSERT / UPDATE / DELETE`，CORS 只允许站点域名。
3. `FERNET_KEY` 必须存两处（GitHub Secrets + 本地密码管理器/离线笔记）；**丢失不可恢复**。
4. 仓库公开：加密只保证「看不懂」，不保证「不可下载」，不要在归档里放任何额外敏感信息。

## 本地开发

- Python 3.11+（Actions 固定 3.11）
- 采集/归档依赖：`requests`、`cryptography`、`jieba`
- 本地运行需注入环境变量：`D1_ACCOUNT_ID`、`D1_DATABASE_ID`、`D1_API_TOKEN`、`FERNET_KEY`、`DAILYHOT_BASE`
- 本地解密脚本 `decrypt.py` / `decrypt.bat` 在 T9.2 交付，密钥从本地配置或环境变量读取，不联网

```bash
python -m pip install requests cryptography jieba
```

## 文档索引

- `项目文档/项目文档（PRD）.txt` — 需求与验收
- `项目文档/技术文档.txt` — 架构、接口、数据、部署
- `项目文档/零号热搜（ZoneHot）开发任务分解 WBS.txt` — WP1–WP9 任务分解
- `项目文档/交接说明.txt` — 账号与密钥存放位置（所有者维护）

## 里程碑

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M1 | 采集跑通：24h 内 ≥11 平台稳定 | 待 WP2/WP6 |
| M2 | 存储跑通：D1 可查原始条目与综合榜 | 待 WP4 |
| M3 | 网站跑通：综合榜/平台/全部平台/日历/趋势 | 待 WP7/WP8 |
| M4 | 归档跑通：路径合规 + 本地可解密 | 待 WP5 |
| M5 | 验收：关机 48h 后数据连续 | 待 WP9 |

## 变更记录

- **2026-11-29 · R1**：交付 `sql/schema.sql`、`sql/seed.sql`、`collector/sources/base.py`、仓库骨架与本 README。跨轮事件匹配字段与索引按 Q1 落地。

---

本项目文档与代码归零号（Zone）所有。
