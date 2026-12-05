-- ============================================================================
-- 零号热搜（ZoneHot）· D1 初始数据
-- 平台权重、合并阈值、轮次间隔等默认值
--
-- 幂等：全部使用 INSERT OR IGNORE，重复执行不会覆盖已有配置。
-- 因此——调权重/阈值请用 UPDATE 改 D1，不要指望重跑本文件把它改回去：
--   UPDATE platforms SET weight = 1.00, updated_at = '...' WHERE code = 'weibo';
--   UPDATE config SET value = '0.6', updated_at = '...' WHERE key = 'TITLE_SIM_MIN';
--
-- 执行：npx wrangler d1 execute zonehot --file=sql/seed.sql --remote
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 平台：9 个启用平台（5 个官方直连 + 4 个 DailyHotApi）+ 4 个停用新闻平台 + 必应占位
-- 停用的 4 个新闻平台保留行与权重，enabled=0，不参与采集与综合分
-- 官方直连 5 个填 endpoint；DailyHotApi 4 个填 route，endpoint 留空
-- max_items 即综合分公式里的 N_p：B站接口只给 20 条，其余 30 条
-- 权重顺序固定，勿改数值
-- ----------------------------------------------------------------------------
INSERT OR IGNORE INTO platforms
  (code, name, weight, enabled, source_type, endpoint, route, max_items, sort_order, updated_at)
VALUES
  ('weibo', '微博', 1.00, 1, 'official',
   'https://weibo.com/ajax/side/hotSearch', NULL, 30, 1, NULL),

  ('douyin', '抖音', 0.95, 1, 'official',
   'https://www.douyin.com/aweme/v1/web/hot/search/list/', NULL, 30, 2, NULL),

  ('baidu', '百度', 0.90, 1, 'official',
   'https://top.baidu.com/api/board?platform=wise&tab=realtime', NULL, 30, 3, NULL),

  ('zhihu', '知乎', 0.80, 1, 'official',
   'https://api.zhihu.com/topstory/hot-list?limit=30', NULL, 30, 4, NULL),

  ('bilibili', 'B站', 0.80, 1, 'official',
   'https://api.bilibili.com/x/web-interface/search/square?limit=20', NULL, 20, 5, NULL),

  ('toutiao', '今日头条', 0.75, 1, 'dailyhot',
   NULL, '/toutiao', 30, 6, NULL),

  ('tieba', '百度贴吧', 0.70, 1, 'dailyhot',
   NULL, '/tieba', 30, 7, NULL),

  ('newsqq', '腾讯新闻', 0.70, 0, 'dailyhot',
   NULL, '/newsqq', 30, 8, NULL),

  ('netease', '网易新闻', 0.70, 0, 'dailyhot',
   NULL, '/netease-news', 30, 9, NULL),

  ('sina', '新浪新闻', 0.70, 0, 'dailyhot',
   NULL, '/sina-news', 30, 10, NULL),

  ('thepaper', '澎湃新闻', 0.70, 0, 'dailyhot',
   NULL, '/thepaper', 30, 11, NULL),

  ('kuaishou', '快手', 0.65, 1, 'dailyhot',
   NULL, '/kuaishou', 30, 12, NULL),

  ('hupu', '虎扑', 0.55, 1, 'dailyhot',
   NULL, '/hupu', 30, 13, NULL),

  -- 观察项：保留权重占位，不采集、不上前端标签、不参与综合分
  ('bing', '必应', 0.50, 0, 'disabled',
   NULL, NULL, 30, 14, NULL);

-- ----------------------------------------------------------------------------
-- 参数（全部从 D1 读，代码不得硬编码；改完下一轮生效）
-- ----------------------------------------------------------------------------
INSERT OR IGNORE INTO config (key, value, value_type, description, updated_at) VALUES
  ('KEY_OVERLAP_MIN', '2', 'int',
   '合并条件一：跨平台两条目的关键词交集下限', NULL),

  ('TITLE_SIM_MIN', '0.5', 'float',
   '合并条件二：归一化标题相似度下限', NULL),

  ('SIMILARITY_METRIC', 'difflib', 'string',
   '相似度实现：difflib（SequenceMatcher.ratio）| jaccard', NULL),

  ('COOC_BONUS', '0.1', 'float',
   '共现加分系数：bonus = COOC_BONUS × (覆盖平台数 - 1)', NULL),

  ('TOP_N_SHOW', '50', 'int',
   '综合榜展示条数（event_scores 仍写全量，展示层截断）', NULL),

  ('KEYWORD_TOP_K', '8', 'int',
   '每条标题保留的关键词个数', NULL),

  ('EVENT_MATCH_WINDOW_HOURS', '48', 'int',
   '跨轮回连窗口：与最近多少小时内的事件比对', NULL),

  ('ROUND_SLOT_HOURS', '1', 'int',
   '轮次槽位宽度（小时）：1=每小时一轮，2=每两小时一轮；决定 round_key 取整', NULL),

  ('TIMEZONE', 'Asia/Shanghai', 'string',
   '全链路时间基准；Actions 内需显式设置 TZ，勿依赖 runner 默认 UTC', NULL),

  ('TITLE_STRIP_SUFFIXES', '["热搜","热榜","爆","新"]', 'json',
   '标题归一化时去除的常见后缀（可增删）', NULL),

  ('SCHEMA_VERSION', '1', 'int',
   '结构版本号，后续迁移用', NULL);
