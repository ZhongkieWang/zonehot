# 零号热搜 / ZoneHot

7×24 小时运行的热搜聚合站：定时采集国内主流平台热榜，把同一事件在不同平台的热搜合并成一条「综合榜」，全量数据写入 Cloudflare D1，同时把每轮原始榜单加密归档回仓库。前端是纯静态页面，只通过一个只读 Worker 读取数据，不持有任何数据库凭据。

- 站点：<https://zonehot.top>
- 接口：<https://api.zonehot.top>
- 当前版本：**v1.1.4**
- 更新频率：北京时间每小时一轮

## 功能

- **综合榜**：跨平台合并同一事件，标出它在各平台的名次，并按热度与平台权重计算综合分。
- **平台榜**：每个平台独立的榜单视图，支持日期与轮次切换。
- **全部平台**：一屏浏览各平台当轮 Top 10，可直接跳转到单个平台。
- **历史趋势**：条目详情内查看近 1 / 7 / 30 天的排名或热度曲线。
- **自动刷新**：停留在当天时后台静默检查新轮次，刷新前显示轻提示，不打断浏览；查看历史日期时不强行切换。
- **主题与偏好**：亮 / 暗主题、曲线样式、默认指标、平台图标展示方式，保存在本地。
- **设置页**：独立页面 `/settings/`，按基础设置、个性化、关于我们分栏展示。
- **加密归档**：每轮原始数据加密后按小时归档，可下载到本地解密留存。

## 技术架构

```
GitHub Actions（每小时）
  └─ collector
       ├─ 采集：官方直连接口 + DailyHotApi 路由
       ├─ 合并：归一化 → 关键词 → 跨平台聚类 → 跨轮回连 → 综合分
       ├─ 入库：Cloudflare D1
       └─ 归档：Fernet 加密 TXT → data/YYYY/YYMM/YYMMDD/HH/

Cloudflare D1（只读绑定）
  ▲
Cloudflare Worker（只读 JSON API，CORS 白名单）
  ▲
GitHub Pages（原生 HTML / CSS / JS + Chart.js CDN，无构建）
```

## 仓库结构

| 路径 | 说明 |
|---|---|
| `web/index.html` | 首页入口 |
| `web/settings/index.html` | 设置页入口（`/settings/`） |
| `web/settings.html` | 旧设置地址的兼容跳转页 |
| `web/assets/css/style.css` | 全站样式与主题变量 |
| `web/assets/js/app.js` | 首页逻辑：榜单、趋势、设置、自动刷新 |
| `web/assets/js/settings.js` | 设置页逻辑 |
| `web/assets/img/logo.png` | 站点图标 |
| `collector/main.py` | 采集与写库调度入口 |
| `collector/sources/` | 各平台采集器与 DailyHotApi 封装 |
| `collector/merge.py` | 标题归一化、关键词、合并、综合分 |
| `collector/archive.py` | TXT 渲染、Fernet 加密、归档路径 |
| `collector/d1.py` | D1 REST 写入封装 |
| `sql/schema.sql` | 数据库结构（7 张表） |
| `sql/seed.sql` | 平台与参数初始数据 |
| `worker/src/index.js` | 只读 API Worker |
| `data/` | 加密归档，按年 / 月 / 日 / 小时存放 |
| `tests/fixtures/` | 各平台响应样例，便于离线调试解析 |
| `decrypt.py` / `decrypt.bat` | 本地解密归档的小工具 |
| `.github/workflows/collect.yml` | 定时采集与归档 |
| `.github/workflows/pages.yml` | 发布 `web/` 到 GitHub Pages |

## 数据与合并规则

- **轮次标识**：`round_key = YYMMDDHH`（北京时间）。同一轮重复触发会被 `batches.round_key` 的唯一约束拦住，不会重复写库。
- **原始数据**：每轮每平台按名次写入 `raw_items`，同时保留标题、热度、链接与采集时间。
- **事件合并**：标题先做归一化与关键词提取，跨平台两条需同时满足关键词交集与标题相似度阈值才合并；新事件会与最近 48 小时内的事件回连，命中则复用身份，避免趋势断线。
- **综合分**：`Σ(归一化热度 × 平台权重) + 共现加分 × (覆盖平台数 - 1)`，同时保存基础分与加分，便于排查误合并和调参。
- **变化值**：接口返回的 `change` 表示与上一轮相比的名次变化，正数为上升、负数为下降、`0` 为持平、`null` 为新上榜。

数据库共 7 张表：`platforms`、`config`、`batches`、`raw_items`、`events`、`event_members`、`event_scores`。

## 前端

前端不使用框架和构建工具，直接部署静态文件：

- 数据请求集中在 `web/assets/js/app.js` 的 `API_BASE`，默认指向 `https://api.zonehot.top`。
- 偏好保存在 `localStorage` 的 `zonehot.settings.v1`；当前浏览的平台、日期、轮次保存在 `sessionStorage` 的 `zonehot.view.v1`，从设置页返回时恢复。
- 自动刷新常规间隔 30 分钟；整点后 01–05 分是数据落库窗口，缩短为每 2 分钟检查一次。只有停留在当天且未查看历史日期时才会替换榜单。
- 设置页通过 `pageshow` 重新读取偏好，返回首页立即生效。

## 本地预览

前端是纯静态文件，起一个静态服务器即可：

```bash
python -m http.server 8000 --directory web
```

打开 <http://localhost:8000/>；设置页为 <http://localhost:8000/settings/>，访问旧的 `/settings.html` 会自动跳转。

调试接口时，修改 `web/assets/js/app.js` 顶部的 `API_BASE` 即可指向本地或测试 Worker。

## 部署

### 1. 数据层

1. 在 Cloudflare 创建 D1 数据库，依次执行 `sql/schema.sql`、`sql/seed.sql`。
2. 部署 `worker/src/index.js`，为 Worker 绑定 D1（变量名 `DB`），并配置环境变量 `ALLOWED_ORIGINS`（逗号分隔的前端域名）。
3. 为 Worker 绑定自定义域或使用 `workers.dev` 子域，把地址写入前端的 `API_BASE`。

### 2. 采集与归档

在仓库 Secrets 中配置：

| 名称 | 用途 |
|---|---|
| `D1_ACCOUNT_ID` | Cloudflare 账户 |
| `D1_DATABASE_ID` | D1 数据库 |
| `D1_API_TOKEN` | D1 写入令牌 |
| `FERNET_KEY` | 归档加密密钥 |

`DAILYHOT_BASE` 作为仓库 Variable 配置，指向自部署的 DailyHotApi；不配置时这 8 个平台会记为失败并跳过，不影响其余平台。

`collect` 工作流每小时运行一次，也支持手动触发，可指定平台、条数或 dry-run。归档会以 `data: auto update` 提交回仓库。

### 3. 前端

`pages` 工作流只上传 `web/` 目录到 GitHub Pages，不包含数据归档和后端代码。仓库的 Pages 发布方式需设置为 **GitHub Actions**，自定义域在仓库 Pages 设置中配置。

## 数据接口

| 接口 | 说明 |
|---|---|
| `GET /api/dates` | 可用日期与轮次列表 |
| `GET /api/board?date=&batch=&platform=` | 某一轮的综合榜或单平台榜 |
| `GET /api/event?id=` 或 `?event_key=` | 事件详情与覆盖平台 |
| `GET /api/trend?event_key=&days=` | 事件维度的排名 / 热度趋势 |
| `GET /api/trend?platform=&title=&days=` | 单平台词条的排名 / 热度趋势 |

接口全部为只读 `GET`，响应带 120 秒缓存；参数非法返回 400，找不到返回 404，内部错误不返回堆栈。

## 配置

平台开关、权重、每平台条数、合并阈值、展示条数等都存在 D1 的 `platforms` 与 `config` 表里，改完下一轮生效，不需要改代码。常用项：

- `platforms.enabled`：是否采集
- `platforms.weight`：综合分权重
- `platforms.max_items`：每平台截取条数
- `config.TITLE_SIM_MIN` / `KEY_OVERLAP_MIN`：合并阈值
- `config.COOC_BONUS`：共现加分系数
- `config.TOP_N_SHOW`：综合榜展示条数
- `config.ROUND_SLOT_HOURS`：轮次槽位宽度

## 当前状态与已知限制

- 平台字典配置了 13 个平台，其中微博、抖音、百度、知乎、B 站为官方直连；其余 8 个依赖 DailyHotApi，未配置或接口不可用时会记入本轮错误，但不影响整轮。
- GitHub Actions 的定时任务可能延迟数分钟；`round_key` 按计划槽位取整，延迟不会导致目录或批次错位。
- 归档是加密的，`FERNET_KEY` 丢失后历史归档无法解密，请妥善备份。
- 站点为纯只读展示，没有账号、评论或后台；所有写操作只发生在采集侧。
- 暂未提供站内搜索与订阅，属于后续计划。

## 赞助

如果这个项目对你有帮助，欢迎在爱发电支持维护：

<https://afdian.com/a/linghao>

## 说明

- 数据来自各平台公开页面，仅用于聚合展示与个人存档；请以各平台的使用规则为准。
- 前端不持有任何写入凭据，所有数据写入只发生在 GitHub Actions 内。
- 归档按轮次只增不删，历史数据可长期回溯。
