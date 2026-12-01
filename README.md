# 零号热搜 / ZoneHot

> 文号：【ZONE O2026 第13号】　状态：**已上线运行**（采集 5/13 平台，8 个待 DailyHotApi 就绪）

7×24 小时运行的全网热搜聚合站：每 2 小时采集国内主流平台热榜，合并成跨平台「综合榜」，全量存入 Cloudflare D1，同时把每轮原始数据加密归档回本仓库；前端是 GitHub Pages 上的纯静态页面，只通过一个只读 Worker 读数据。

- 站点：`https://zonehot.top`（GitHub Pages + 自定义域；备用 `https://<用户名>.github.io/zonehot/`）
- 接口：`https://api.zonehot.top`（Worker 自定义域；备用 `https://zonehot-api.<子域>.workers.dev`）
- 数据更新：北京时间每 2 小时一轮（00、02、…、22 点）

---

## 1. 架构

```
cron-job.org（外部兜底，每 2 小时调 GitHub API 触发）
  ↓
GitHub Actions（原生 schedule 0 */2 * * *，UTC → 北京偶数整点）
  ├─ Python 采集 13 个平台（5 个官方直连 + 8 个 DailyHotApi）
  ├─ 标题归一化 → jieba 关键词 → 跨平台合并 → 跨轮回连 → 综合分
  ├─ 写入 Cloudflare D1（全量，只增不删）
  └─ 每平台 TXT → Fernet 加密 → commit 回 data/20YY/YYMM/YYMMDD/YYMMDDHH/

Cloudflare D1
  ▲ 只读（Worker 绑定，前端不持有任何凭据）
Cloudflare Worker → 4 个只读 JSON 接口（CORS 白名单）
  ▲ fetch
GitHub Pages（原生 HTML/CSS/JS + Chart.js CDN，无构建）

所有者：GitHub 上按日期下载加密 TXT → 本地 decrypt.bat 解密阅读
```

---

## 2. 仓库结构

| 路径 | 作用 |
|---|---|
| `collector/main.py` | 采集调度入口：采集 → 合并 → 写 D1 → 生成归档 |
| `collector/sources/` | 各平台采集器（weibo / douyin / zhihu / bilibili / baidu / dailyhot） |
| `collector/merge.py` | 归一化、关键词、合并、综合分 |
| `collector/d1.py` | D1 REST 写入封装 |
| `collector/archive.py` | TXT 渲染、Fernet 加密、路径规则、错误日志 |
| `sql/schema.sql` `sql/seed.sql` | 建表语句与初始数据（已执行，通常不用再跑） |
| `worker/src/index.js` | 只读 API Worker |
| `web/` | 前端（index.html / app.js / style.css） |
| `data/` | 加密归档，按 `年/月/日/小时/平台` |
| `decrypt.py` `decrypt.bat` | 本地解密脚本（拖拽即可） |
| `.github/workflows/collect.yml` | 每 2 小时采集 |
| `.github/workflows/pages.yml` | 前端发布到 Pages |

---

## 3. 日常运维

### 3.1 它会自动做什么

| 时间 | 动作 |
|---|---|
| 每 2 小时（北京偶数整点） | `collect` 工作流：采集 → 合并 → 写 D1 → 加密归档 → 提交 `data/` |
| 修改 `web/` 后 | `pages` 工作流：重新发布前端（数据提交不会触发，见 `paths` 过滤） |

### 3.2 看每轮结果

1. 仓库 → **Actions** → 左侧 **collect** → 点最近一次运行；
2. 页面顶部 **Summary** 会显示：`成功 X/13`、`已写入 D1`、`已归档 N 个文件`；
3. 如果 `X < 11`，会出现一条黄色 warning（M1 验收门槛），不影响提交。

### 3.3 手动补跑

**Actions → collect → Run workflow**，可填三个参数（都可留空）：

| 参数 | 说明 |
|---|---|
| `platforms` | 只跑部分平台，如 `weibo,douyin` |
| `limit` | 每平台最多取几条（测试用，正式跑留空） |
| `dry_run` | 勾上 = 只采集+合并，不写 D1、不归档、不提交 |

> 同一天同一轮（`round_key`）只能写一次，重复触发会被拦下并提示"已存在"，属于正常保护。

### 3.4 某轮出问题怎么查

| 线索 | 位置 |
|---|---|
| 单平台失败原因 | `data/20YY/YYMM/YYMMDD/_errors.json`（按天合并，全成功不生成） |
| 完整运行日志 | Actions 运行页 → 展开 `采集 → 合并 → 写 D1 → 加密归档` 步骤 |
| 整轮结构化结果 | 该次运行页面底部 **Artifacts** → `round-<id>`（保留 7 天） |
| 数据库现状 | Cloudflare → D1 → `zonehot-db` → Console，见 3.5 |

### 3.5 常用 D1 查询

```sql
-- 最近 5 轮状态
SELECT id, round_key, status, platform_ok, raw_count, event_count, error_count
FROM batches ORDER BY id DESC LIMIT 5;

-- 最近一轮综合榜 Top 10
SELECT s.rank, round(s.score, 3) AS score, s.platform_count, e.rep_title
FROM event_scores s JOIN events e ON e.id = s.event_id
WHERE s.batch_id = (SELECT MAX(id) FROM batches)
ORDER BY s.rank LIMIT 10;

-- 某平台最近一轮的原始条目
SELECT rank, title, hot_value FROM raw_items
WHERE batch_id = (SELECT MAX(id) FROM batches) AND platform_code = 'weibo'
ORDER BY rank;
```

### 3.6 外部定时器（cron-job.org）与 PAT

**为什么有它**：GitHub 原生 `schedule` 不保证准点（常见延迟十几分钟，负载高时会整轮跳过）。现在加了一个外部"保底闹钟"：cron-job.org 每 2 小时主动调用 GitHub API 触发 `collect`，与原生 schedule 双保险；原生 schedule 保留，cron 侧出问题也不至于断采。

**请求长什么样**

- 方法与地址：`POST https://api.github.com/repos/<owner>/<repo>/actions/workflows/collect.yml/dispatches`
- 请求头：
  - `Authorization: Bearer <PAT>`
  - `Accept: application/vnd.github+json`
  - `X-GitHub-Api-Version: 2022-11-28`
- 请求体：`{"ref":"main"}`
- 成功返回 **204 No Content**（没有响应体是正常的）

**时间**：cron-job.org 按 UTC 计时，设 `0 */2 * * *`（或逐点勾 00/02/…/22），对应北京时间的偶数整点。

**PAT 管理**

- Token 只存在 cron-job.org 的请求头里，**不写进仓库、不写进任何文件、不截图**；
- 最小权限：classic PAT 勾 `workflow`；fine-grained 选该仓库 + `Actions: Read and write`；
- 建议设 90 天或 1 年有效期，到期前轮换。

**怎么确认它在工作**

1. cron-job.org 后台 → 该任务 → **History / Last executions**：最近一次状态码应为 `204`；
2. GitHub → Actions → collect：能看到触发方式为 `workflow_dispatch` 的运行记录；
3. 即使 cron 侧失效，原生 schedule 仍会照常跑（可能延迟），数据不会断。

**轮换 / 吊销 PAT**

1. GitHub → Settings → Developer settings → Personal access tokens → 新建一个；
2. cron-job.org 编辑任务 → 替换 `Authorization` 头 → 保存；
3. 点 **Test run**，确认返回 204；
4. 回 GitHub 删除旧 Token。

**注意**

- 同一轮被触发两次是安全的：`batches.round_key` 的唯一约束会拦住第二次写库，只会重新覆盖同名归档文件；
- PAT 泄露等于别人能以你的身份触发工作流，发现异常立即吊销并轮换；
- 想换定时服务（UptimeRobot、自建 VPS cron 等）也可以，只要支持自定义请求头，接口不变；
- 调用量很小（12 次/天），cron-job.org 的免费额度完全够用。

---

## 4. 下载并解密归档

### 4.1 文件在哪

```
data/2026/2611/261130/26113010/26113010_weibo.txt
                └ 日期 2611-30   └ 小时 10    └ 10 点这一轮的微博
```

一轮最多 13 个文件（每个平台一个），加密后仍是 `.txt`，用编辑器打开是乱码——这是正常的。

### 4.2 怎么下载

- **单个文件**：仓库里点进该文件 → 右上 **Download raw file**（下载图标）；
- **整轮 / 整天**：仓库首页 **Code → Download ZIP**，解压后从 `data/` 里取（仓库会包含其他文件，注意别把整包当数据）。

### 4.3 怎么解密

**前提**：本机装了 Python 3.10+ 和 `cryptography`。

```powershell
python -m pip install cryptography
```

**准备密钥**（二选一）：

1. 在 `decrypt.bat` 同目录新建 `key.txt`，第一行粘贴 `FERNET_KEY` 的值；
2. 或者设置环境变量：`$env:FERNET_KEY = "..."`。

**解密**：把加密的 `.txt` 拖到 `decrypt.bat` 图标上（可一次拖多个）。同目录会生成 `<原名>_decrypted.txt`，窗口里会显示前 3 行预览。

也可以命令行：

```powershell
python decrypt.py "D:\下载\26113010_weibo.txt"
python decrypt.py --key-file "D:\密钥\zonehot.key" 文件1.txt 文件2.txt
```

**输出格式**（制表符分隔）：

```
rank	title	hot_value	url	collected_at
1	某条热搜	1234567	https://...	2026-11-30T10:00:00+08:00
```

### 4.4 报错对照

| 提示 | 原因 | 处理 |
|---|---|---|
| 没有找到密钥 | 既没 `key.txt` 也没环境变量 | 按 4.3 准备密钥 |
| 密钥格式不正确 | 复制时多了引号/空格/换行，或不是 44 位 Base64 | 重新从 Secrets 复制整行 |
| 解密失败：密钥不匹配… | 用的是别的轮次/别的项目的密钥，或文件损坏 | 确认是同一把 `FERNET_KEY` |
| 这个文件看起来已经是解密后的文本了 | 把 `_decrypted.txt` 又拖进去了 | 拖原始加密文件 |
| 没有找到 Python 3（`[ERROR] Python 3 not found.`） | 本机没装或没进 PATH | 装 Python 3 并勾选 Add to PATH |

### 4.5 密钥管理（最重要的一条）

- `FERNET_KEY` 只存两处：**GitHub Secrets** + **你本地的密码管理器/离线笔记**；
- `key.txt` 已被 `.gitignore` 忽略，**仍然不要**放进仓库、截图或聊天记录；
- **密钥丢失 = 历史归档永久无法解密**，没有找回机制；
- 更换密钥只影响之后的归档，旧文件仍需旧密钥。

---

## 5. 换域名 / 换服务

### 5.1 换 API 域名（例如换掉 api.zonehot.top）

> 现状：已完成，`api.zonehot.top` 正常解析到 Worker；以下步骤留作以后换域名参考。

1. **Cloudflare** → Workers & Pages → `zonehot-api` → Settings → **Domains & Routes** → Add → Custom domain → 填新域名（域名需已托管在 Cloudflare）；
2. **改前端**：`web/app.js` **第 21 行**
   ```js
   export const API_BASE = "https://api.zonehot.top";
   ```
   改成新地址（结尾不要带 `/`），提交后 `pages` 工作流会自动发布；
3. **改 CORS**：Worker → Settings → Variables and Secrets → `ALLOWED_ORIGINS` 保持站点 origin 即可（API 换域名不影响它），保存后点一次 **Deploy**；
4. 打开站点验证：综合榜能出数据、控制台无 CORS 报错。

### 5.2 给网站绑自定义域名（例如 zonehot.top 直接访问）

> 现状：已完成，`zonehot.top` 已绑定 Pages 并启用 HTTPS；以下步骤留作以后换域名参考。

1. GitHub 仓库 → **Settings → Pages → Custom domain** → 填 `zonehot.top` → Save；
2. 在 Cloudflare DNS 里加记录（**代理状态必须是 DNS only / 灰云**，否则会证书冲突或重定向循环）：
   - `CNAME  www  →  <用户名>.github.io`
   - 根域用 Cloudflare 的 CNAME 拉平：`CNAME  @  →  <用户名>.github.io`（或按 GitHub 文档填 A 记录）
3. 等 GitHub 签好证书（通常几分钟到几小时），勾选 **Enforce HTTPS**；
4. 回到 Worker，把新 origin 加进 `ALLOWED_ORIGINS`：
   ```
   https://<用户名>.github.io,https://zonehot.top,https://www.zonehot.top
   ```
5. 保存后 **Deploy** 一次。

### 5.3 换 DailyHotApi（8 个平台的数据源）

1. Fork `DailyHotApi` → Vercel 导入部署 → 得到 `https://xxx.vercel.app`；
2. 仓库 → **Settings → Secrets and variables → Actions → Variables** → 修改 `DAILYHOT_BASE`；
3. 下一轮自动生效，无需改代码；
4. 验证：Actions 里 `成功` 数应逐步升到 13。

> 现状提醒：文档早期的公共镜像 `api-hot.imsyy.top` 已无 DNS 记录，所以这 8 个平台目前每轮都会失败（见 `_errors.json`），等待自部署地址。

### 5.4 增删平台

- 数据层：`platforms` 表（`enabled` 控制开关、`weight` 权重、`route` DailyHotApi 路由、`max_items` 每轮条数）；
- 采集层：官方直连平台需要在 `collector/sources/` 有对应模块，并在 `collector/main.py` 的 `OFFICIAL_MODULES` 注册；
- 展示层：`web/app.js` 的 `PLATFORMS` 数组；
- 权重/开关改动**下一轮生效**，不用改代码。

---

## 6. 调参与维护

所有阈值在 D1 的 `config` 表，改完下一轮生效（`UPDATE config SET value='...' WHERE key='...'`）：

| key | 默认 | 作用 |
|---|---|---|
| `KEY_OVERLAP_MIN` | 2 | 合并所需的关键词交集下限 |
| `TITLE_SIM_MIN` | 0.5 | 标题相似度下限（difflib） |
| `COOC_BONUS` | 0.1 | 共现加分系数：`0.1 × (平台数-1)` |
| `TOP_N_SHOW` | 50 | 综合榜展示条数（库里存全量） |
| `KEYWORD_TOP_K` | 8 | 每条标题取几个关键词 |
| `EVENT_MATCH_WINDOW_HOURS` | 48 | 跨轮回连时间窗 |
| `TITLE_STRIP_SUFFIXES` | JSON 数组 | 归一化时去掉的后缀 |

**合并误判怎么办**：先把 `TITLE_SIM_MIN` 调高（如 0.6）减少误合并，或调低（0.45）减少漏合并；原始条目在 `raw_items` 永远保留，可回查。

**数据会删吗**：不会。`data/` 与 D1 都只增不删；网站默认展示近 30 天，更早日期仍可查询。

**仓库体积**：归档约 180MB/年，逐年增长；到阈值后建议迁到独立仓库或对象存储（届时改 `collector/archive.py` 的根目录即可）。

---

## 7. 安全红线

1. **前端不含任何凭据**：浏览器只访问 Worker，Worker 通过 Binding 读 D1，全程没有 Token；
2. **Worker 只读**：源码里没有 INSERT/UPDATE/DELETE；
3. **CORS 白名单**：`ALLOWED_ORIGINS` 只放自己的站点域名；
4. **密钥两处保存**：GitHub Secrets + 本地；`key.txt`、`.env` 都在 `.gitignore` 里；
5. **公开仓库**：加密只保证"看不懂"，不保证"不能下载"，归档里不要放额外敏感信息。

---

## 8. 本地开发与调试

```powershell
# 依赖
python -m pip install requests jieba cryptography

# 1) 只合并、不联网、不写库（用之前导出的 round.json 回放）
python -m collector.main --from-json round.json --dry-run --top 20

# 2) 真实采集 5 个官方平台（不写库）
python -m collector.main --no-d1 --platforms weibo,douyin,zhihu,bilibili,baidu

# 3) 测 D1 连通
$env:D1_ACCOUNT_ID="..."; $env:D1_DATABASE_ID="..."; $env:D1_API_TOKEN="..."
python -m collector.main --check-d1

# 4) 完整一轮（写库 + 归档，需要 FERNET_KEY）
$env:FERNET_KEY="..."
python -m collector.main

# 5) 前端本地预览（必须用 http 服务，直接双击打不开 ES Module）
python -m http.server 8080 --directory web
```

前端 `API_BASE` 指向线上接口；本地预览时记得把本地 origin 加进 Worker 的 `ALLOWED_ORIGINS`（如 `http://localhost:8080`）。

---

## 9. 验收状态

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M1 | 24h 内每轮 ≥11 平台 | ⚠️ 5/13（8 个平台等 DailyHotApi 地址） |
| M2 | D1 可查原始条目与综合榜，权重可改 | ✅ |
| M3 | 首页三视图 + 日历 + 趋势图 | ✅ |
| M4 | 归档路径合规、本地可解密 | ✅ |
| M5 | 关机 48h 后数据连续；抽 3 天解密与页面一致 | ⏳ 待观察 |

---

## 10. 常见问题

| 现象 | 原因与处理 |
|---|---|
| Actions 里 collect 失败在 "校验 Secrets" | 缺 `D1_ACCOUNT_ID` / `D1_DATABASE_ID` / `D1_API_TOKEN` / `FERNET_KEY` 之一 |
| 采集步骤成功但没提交 | 没有归档变更（`data/` 无变化）会自动跳过 commit，正常 |
| 页面能开但一直"数据加载失败" | `API_BASE` 错、域名未生效，或 Worker 的 CORS 没放行站点 origin |
| 综合榜为空但平台榜有数据 | 该轮没人合并成事件（极少），看 `event_scores` |
| 某平台连续多轮 0 条 | 接口风控或结构变化，看 Actions 日志与 `_errors.json` |
| 趋势图空白 | Chart.js CDN 被网络挡了，换网络重试（已配置 3 个 CDN 回退） |
| 解密报"密钥不匹配" | 用的不是归档生成时的 `FERNET_KEY` |

---

## 11. 变更记录

- **R1** 数据库结构与初始数据、采集基类、仓库骨架
- **R2** 知乎 / B站 / 百度 采集器（按真实响应修正字段）
- **R3** 微博 / 抖音 / DailyHotApi 采集器 + 采集调度（并发、重试、隔离）
- **R4** D1 写入封装 + 合并 / 综合分引擎，贯通「采集 → 入库」
- **R5** TXT 归档 + Fernet 加密 + 按天错误日志
- **R6** GitHub Actions 每 2 小时采集与自动归档提交
- **R7** 只读 API Worker（4 个接口、CORS、缓存）
- **R8** 前端（三视图、日历、轮次、详情趋势图）
- **R9** 本地解密脚本 + 运维手册
- **R10** 生产域名上线（zonehot.top / api.zonehot.top）+ cron-job.org 外部兜底触发

---

本项目文档与代码归零号（Zone）所有。
