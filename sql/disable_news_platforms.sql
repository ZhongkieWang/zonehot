-- 平台收敛：停用腾讯新闻、网易新闻、新浪新闻、澎湃新闻
-- 只改 enabled，不删除任何行；历史 raw_items / 归档不受影响。

-- 1) 先确认 code（预期返回 4 行：newsqq / netease / sina / thepaper）
SELECT code, name, enabled
FROM platforms
WHERE code IN ('newsqq', 'netease', 'sina', 'thepaper')
ORDER BY sort_order;

-- 2) 停用（预期影响 4 行）
UPDATE platforms
SET enabled = 0,
    updated_at = strftime('%Y-%m-%dT%H:%M:%S+08:00', 'now', '+8 hours')
WHERE code IN ('newsqq', 'netease', 'sina', 'thepaper');

-- 3) 复核：enabled 应全部为 0
SELECT code, name, enabled
FROM platforms
WHERE code IN ('newsqq', 'netease', 'sina', 'thepaper')
ORDER BY sort_order;
