-- ============================================================================
-- 零号热搜（ZoneHot）· Cloudflare D1 数据库结构
-- 文号：【ZONE O2026 第13号】
-- 规格来源：技术文档 TECH v1.0 第 7 节；R1 决策 Q1（跨轮匹配）、Q3（轮次标识）、
--           Q8（在榜时长）、Q9（条数上限 / event_scores 全量）、Q10（错误日志不入库）
-- 目标库：Cloudflare D1（SQLite 兼容）
--
-- 执行方式（二选一）：
--   npx wrangler d1 execute zonehot --file=sql/schema.sql --remote
--   D1 控制台 → 粘贴执行
--
-- 全局约定：
--   1) 时间一律北京时间 ISO 8601，带 +08:00，例：2026-11-29T14:00:00+08:00
--   2) round_key = YYMMDDHH（北京时间，偶数小时槽位，见 Q3）；batches.id 为自增整数，
--      采集端写入的 batch_id 均指 batches.id
--   3) 只增不删：不设计任何删除路径（PRD 第 6 节「D1 全量永久保留」）
--   4) 布尔一律 INTEGER 0/1
--   5) 采集端读取平台的顺序：platforms.sort_order；权重与开关改这里，不改代码
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. platforms：平台字典（权重、开关、接入方式）
--    前端标签顺序、采集顺序、综合分权重都以此表为准（PRD 第 3 节）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platforms (
  code        TEXT    PRIMARY KEY,                                   -- 内部标识，如 weibo
  name        TEXT    NOT NULL,                                      -- 展示名，如 微博
  weight      REAL    NOT NULL CHECK (weight >= 0),                  -- 综合榜权重
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),   -- 0=不采集（必应）
  source_type TEXT    NOT NULL CHECK (source_type IN ('official', 'dailyhot', 'disabled')),
  endpoint    TEXT,                                                  -- official：完整 URL
  route       TEXT,                                                  -- dailyhot：路由，如 /toutiao
  max_items   INTEGER NOT NULL DEFAULT 30 CHECK (max_items > 0),      -- 每平台截断条数，即 N_p（Q9）
  sort_order  INTEGER NOT NULL DEFAULT 0,                            -- 采集与标签顺序
  updated_at  TEXT
);

-- ----------------------------------------------------------------------------
-- 2. config：可调参数（T3.5 参数外置，改这里下一轮生效，代码不得硬编码）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS config (
  key         TEXT PRIMARY KEY,                                      -- 如 TITLE_SIM_MIN
  value       TEXT NOT NULL,                                         -- 统一存字符串，按 value_type 解析
  value_type  TEXT NOT NULL DEFAULT 'string'
              CHECK (value_type IN ('int', 'float', 'string', 'bool', 'json')),
  description TEXT,
  updated_at  TEXT
);

-- ----------------------------------------------------------------------------
-- 3. batches：每轮批次（M1/M2 的可追溯性依据）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS batches (
  id           INTEGER PRIMARY KEY,                                  -- 自增 rowid 别名
  round_key    TEXT    NOT NULL UNIQUE,                              -- YYMMDDHH（北京时间偶数小时）
  collected_at TEXT    NOT NULL,                                     -- 本轮统一采集时间
  status       TEXT    NOT NULL CHECK (status IN ('pending', 'success', 'partial', 'failed', 'duplicate')),
  error_count  INTEGER NOT NULL DEFAULT 0,                           -- 失败平台数
  platform_ok  INTEGER NOT NULL DEFAULT 0,                           -- 成功平台数（M1 需 >= 11）
  raw_count    INTEGER NOT NULL DEFAULT 0,
  event_count  INTEGER NOT NULL DEFAULT 0,
  started_at   TEXT,
  finished_at  TEXT,
  note         TEXT                                                  -- 如 "duplicate: round_key 已存在"
);

-- ----------------------------------------------------------------------------
-- 4. raw_items：原始条目（全量保留，归档 TXT 的唯一数据来源）
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS raw_items (
  id            INTEGER PRIMARY KEY,
  batch_id      INTEGER NOT NULL REFERENCES batches (id),
  platform_code TEXT    NOT NULL REFERENCES platforms (code),
  rank          INTEGER NOT NULL CHECK (rank > 0),                  -- 平台内名次，从 1 开始
  title         TEXT    NOT NULL,                                    -- 平台原始标题
  title_norm    TEXT    NOT NULL,                                    -- 归一化标题（merge.normalize_title 产出）
  hot_value     INTEGER,                                             -- 热度；无值或无法解析为 NULL（TXT 中留空）
  url           TEXT,
  collected_at  TEXT    NOT NULL
);

-- ----------------------------------------------------------------------------
-- 5. events：合并后的事件（跨轮身份，Q1）
--    身份规则：event_key 首次生成后固定不变，后续轮次命中则只更新 last_seen /
--    rep_title / platform_count / last_* 字段；event_key 不再由 rep_title 重算，
--    否则代表标题漂移会把同一事件切成多个，趋势断线。
--    回连依据：最近 EVENT_MATCH_WINDOW_HOURS（48h）内的事件，用与轮内合并相同的
--    双阈值（keyword_overlap >= KEY_OVERLAP_MIN 且 similarity >= TITLE_SIM_MIN）比对
--    rep_title_norm；命中即复用，未命中才新建。
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS events (
  id             INTEGER PRIMARY KEY,
  event_key      TEXT    NOT NULL UNIQUE,                            -- 稳定身份，趋势接口的入参
  rep_title      TEXT    NOT NULL,                                   -- 代表标题（权重最高平台的当轮标题）
  rep_title_norm TEXT    NOT NULL,                                   -- 代表标题归一化值，跨轮匹配用
  first_seen     TEXT    NOT NULL,                                   -- 首次上榜（collected_at）
  last_seen      TEXT    NOT NULL,                                   -- 最近上榜（collected_at）
  platform_count INTEGER NOT NULL DEFAULT 0,                         -- 当轮覆盖平台数 k
  last_batch_id  INTEGER REFERENCES batches (id),                    -- 最近命中的批次，趋势回调定位用
  last_score     REAL,                                               -- 最近一轮综合分（展示/排查用）
  last_rank      INTEGER,                                            -- 最近一轮综合排名
  created_at     TEXT    NOT NULL
);

-- ----------------------------------------------------------------------------
-- 6. event_members：事件 ↔ 原始条目映射（一条原始条目只属于一个事件）
--    batch_id / platform_code / rank 为冗余列，避免趋势查询二次 join raw_items
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS event_members (
  event_id      INTEGER NOT NULL REFERENCES events (id),
  raw_id        INTEGER NOT NULL UNIQUE REFERENCES raw_items (id),  -- UNIQUE 保证「一条只属一个事件」
  batch_id      INTEGER NOT NULL REFERENCES batches (id),
  platform_code TEXT    NOT NULL REFERENCES platforms (code),
  rank          INTEGER NOT NULL CHECK (rank > 0),                  -- 平台内名次
  score_p       REAL    NOT NULL,                                   -- norm × weight
  PRIMARY KEY (event_id, raw_id)
);

-- ----------------------------------------------------------------------------
-- 7. event_scores：每轮事件综合分与排名
--    Q9 决策：写入本轮全部事件（不限 Top 50），展示层再按 TOP_N_SHOW 截断，
--    否则排名 51+ 的事件在趋势图里会出现空洞
--    base_score + bonus 拆分存储，便于事后调参与误合并排查
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS event_scores (
  event_id       INTEGER NOT NULL REFERENCES events (id),
  batch_id       INTEGER NOT NULL REFERENCES batches (id),
  score          REAL    NOT NULL,                                  -- base + bonus
  rank           INTEGER NOT NULL CHECK (rank > 0),
  platform_count INTEGER NOT NULL,                                  -- k
  base_score     REAL    NOT NULL,                                  -- Σ(norm × weight)
  bonus          REAL    NOT NULL,                                  -- COOC_BONUS × (k - 1)
  PRIMARY KEY (event_id, batch_id)
);

-- ============================================================================
-- 索引（TECH 7 规定的全部索引 + 3 个查询路径补充，均标注来由）
-- ============================================================================

-- raw_items
CREATE INDEX IF NOT EXISTS idx_raw_items_platform_time
  ON raw_items (platform_code, collected_at);              -- TECH 7：按平台取历史
CREATE INDEX IF NOT EXISTS idx_raw_items_batch
  ON raw_items (batch_id);                                  -- TECH 7：按轮取全部原始条目
CREATE INDEX IF NOT EXISTS idx_raw_items_title_norm
  ON raw_items (title_norm);                                -- TECH 7：同题回查
CREATE INDEX IF NOT EXISTS idx_raw_items_batch_platform_rank
  ON raw_items (batch_id, platform_code, rank);             -- 补充：/api/board 平台榜、全部平台视图

-- events（跨轮匹配与趋势）
CREATE INDEX IF NOT EXISTS idx_events_last_seen
  ON events (last_seen);                                    -- Q1：48h 回连窗口的主查询路径
CREATE INDEX IF NOT EXISTS idx_events_first_seen
  ON events (first_seen);                                   -- 补充：按日期统计首上榜
CREATE INDEX IF NOT EXISTS idx_events_rep_title_norm
  ON events (rep_title_norm);                               -- 补充：同题精确命中的快速通道

-- event_members
CREATE INDEX IF NOT EXISTS idx_event_members_event
  ON event_members (event_id);                              -- TECH 7：事件覆盖平台
CREATE INDEX IF NOT EXISTS idx_event_members_batch_platform
  ON event_members (batch_id, platform_code);               -- 补充：某轮某平台排名趋势

-- event_scores
CREATE INDEX IF NOT EXISTS idx_event_scores_batch_rank
  ON event_scores (batch_id, rank);                         -- TECH 7：综合榜取 Top N

-- ============================================================================
-- 建表后的自检（在 D1 控制台执行，应看到 7 张表 + 10 个索引）：
--   SELECT type, name FROM sqlite_master
--    WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name;
--   SELECT COUNT(*) FROM platforms;              -- 期望 14（13 平台 + 必应占位）
--   SELECT COUNT(*) FROM platforms WHERE enabled = 1;  -- 期望 13
-- ============================================================================
