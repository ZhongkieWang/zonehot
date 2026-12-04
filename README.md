# 零号热搜 / ZoneHot

7×24 小时运行的全网热搜聚合站：定时采集国内主流平台热榜，合并成跨平台「综合榜」，全量存入 Cloudflare D1，同时把每轮原始数据加密归档回仓库；前端是纯静态页面，只通过一个只读 Worker 读取数据。

- 站点：<https://zonehot.top>
- 接口：<https://api.zonehot.top>
- 当前版本：**v1.1.4**
- 数据更新：北京时间每 2 小时一轮（00、02、…、22 点）

## 功能

- **综合榜**：把同一事件在多个平台的热搜合并成一条，标出各平台名次，并计算综合分。
- **单平台榜**：微博、抖音、百度、知乎、B 站等平台的独立榜单。
- **历史趋势**：条目详情内可查看近 1 / 7 / 30 天的排名或热度曲线。
- **日期与轮次**：顶部日历可回看历史，同一天多轮数据可切换查看。
- **自动刷新**：页面停留在当天时，后台定时检查新轮次并静默更新；刷新前会显示轻提示，不打断浏览。
- **主题与偏好**：亮 / 暗主题、曲线样式、默认指标、平台图标展示方式，保存在本地。
- **加密归档**：每轮原始数据加密后按日期归档，可下载到本地解密留存。

## 技术架构

```
GitHub Actions（每 2 小时）
  ├─ Python 采集各平台榜单
  ├─ 标题归一化 → 关键词 → 跨平台合并 → 综合分
  ├─ 写入 Cloudflare D1
  └─ 原始数据加密归档到 data/YYMM/YYMMDD/HH/

Cloudflare D1（只读绑定）
  ▲
Cloudflare Worker → 只读 JSON API
  ▲
GitHub Pages（HTML / CSS / 原生 JS + Chart.js CDN，无构建）
```

## 仓库结构

| 路径 | 作用 |
|---|---|
| `web/index.html` | 首页入口 |
| `web/settings/index.html` | 设置页入口（`/settings/`） |
| `web/settings.html` | 旧地址兼容跳转 |
| `web/assets/css/style.css` | 全站样式与主题变量 |
| `web/assets/js/app.js` | 首页逻辑：榜单、趋势、设置、自动刷新 |
| `web/assets/js/settings.js` | 设置页逻辑 |
| `web/assets/img/logo.png` | 站点图标 |
| `collector/` | 各平台采集器、合并算法、D1 写入、加密归档 |
| `sql/` | 数据库建表语句与初始平台数据 |
| `worker/` | 只读 API Worker |
| `data/` | 加密归档（按年/月/日/轮次组织） |
| `tests/fixtures/` | 采集解析的样例数据 |
| `decrypt.py` / `decrypt.bat` | 本地解密归档的小工具 |
| `.github/workflows/` | 定时采集与 Pages 发布 |

## 本地预览

前端是纯静态文件，起一个静态服务器即可：

```bash
python -m http.server 8000 --directory web
```

然后访问 <http://localhost:8000/>。首页默认请求线上 API，如需调试可修改 `web/assets/js/app.js` 顶部的 `API_BASE`。

设置页地址为 <http://localhost:8000/settings/>，旧的 `/settings.html` 会自动跳转。

## 部署

1. **数据侧**：在 Cloudflare 创建 D1 数据库并执行 `sql/schema.sql`；Worker 绑定该库后部署 `worker/src/index.js`，配置自定义域与 CORS 白名单。
2. **采集侧**：在仓库 Secrets 中配置 D1 与加密所需的凭据（具体名称见工作流），`collect` 工作流会按计划自动运行，也可手动触发并指定平台、条数或 dry-run。
3. **前端**：`pages` 工作流只上传 `web/` 目录到 GitHub Pages，不包含数据归档与后端代码。

## 数据接口

| 接口 | 说明 |
|---|---|
| `GET /api/dates` | 可用日期与轮次列表 |
| `GET /api/board?date=&batch=&platform=` | 某一轮的综合榜或单平台榜 |
| `GET /api/event?id=` 或 `?event_key=` | 事件详情与覆盖平台 |
| `GET /api/trend?event_key=&days=` | 事件排名 / 热度趋势 |
| `GET /api/trend?platform=&title=&days=` | 单平台词条趋势 |

## 说明

- 采集与解析遵循各平台公开页面，仅用于聚合展示与个人存档；如相关平台要求调整，请以平台规则为准。
- 数据每轮只增不删，历史轮次可长期回溯。
- 站点与接口均为只读，前端不持有任何写入凭据。

## 赞助

如果这个项目对你有帮助，欢迎在爱发电支持维护：

<https://afdian.com/a/linghao>
