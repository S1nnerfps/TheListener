# AGENTS.md — The Listener 协作与运行规范

本文件供在任意设备上的 AI Agent 或开发者快速接手、维护、扩展和运行 **The Listener**。

## 1. 项目定位

**The Listener** 是一个零构建的个人领域定时信息监听器 + 跨设备静态 HTTP 阅读平台（托管于 GitHub Pages / Cloudflare Pages）。

- **定时频率**：每天活跃时段每 3 小时运行一次（`09:00 / 12:00 / 15:00 / 18:00 / 21:00`，`Asia/Shanghai`）。
- **时效硬约束**：**严格只采集最近 5 天内（`<= 5 days`）的信息**，超过 5 天的旧闻直接过滤；动态流（`data/recent.json`）自动清理超期普通条目。
- **归档硬约束**：**永久归档（`data/archive.json` 与 `archive/important.md`）仅保留高重要度（`importance: "high"`）条目**，保持高信噪比。
- **前端风格**：大界面（4 个核心领域 + 总览 + 重要归档 + 监听清单）→ 子界面（每大类下 3 个子板块），极简、精炼、移动/桌面自适应，零构建依赖。

## 2. 目录结构

```text
TheListener/
├── index.html            # 静态 HTTP 平台入口（含 noindex）
├── styles.css            # 极简深浅色自适应样式
├── app.js                # 零依赖前端渲染逻辑（大界面 → 子界面 + 5天过滤）
├── watchlist.json        # 【核心配置】动态监听大类、子界面、主流渠道、重要度标准
├── data/
│   ├── latest.json       # 最近一次 3h 运行的完整简报与统计
│   ├── recent.json       # 近 5 天滚动动态批次（超期自动淘汰）
│   └── archive.json      # 永久高重要度归档（仅 importance === "high"）
├── archive/
│   └── important.md      # 高重要度归档的 Markdown 同步副本
├── robots.txt            # 禁止搜索引擎抓取
├── .nojekyll             # 禁用 GitHub Pages Jekyll 构建
├── README.md             # 项目说明与多设备部署指南
└── AGENTS.md             # 本文件（Agent 操作规范）
```

## 3. 数据契约（JSON Schema）

### 单条信息对象（`items[]`）
```json
{
  "id": "unique-kebab-or-hash-id",
  "title": "精炼中文标题",
  "summary": "1-3 句精炼中文摘要，直击核心事实与数据。",
  "why_it_matters": "仅 importance 为 high 时必填，一句话点明关键影响或行动建议。",
  "category_id": "ai | cs-valve | gacha | hardware",
  "category_name": "AI 前沿 | CS & V社 | 二游情报 | 硬件行情",
  "subcategory_id": "对应 watchlist.json 中 subcategory.id",
  "subcategory_name": "对应子界面名称",
  "source_name": "来源渠道名称",
  "url": "原文链接",
  "published_at": "ISO-8601 发布时间（+08:00）",
  "collected_at": "ISO-8601 采集时间（+08:00）",
  "importance": "high | medium",
  "tags": ["标签1", "标签2"]
}
```

## 4. 每次定时运行的标准执行流程

1. **读取基线**：读取 `watchlist.json`、`data/recent.json`、`data/archive.json`。
2. **检索主流渠道**：按 `watchlist.json` 中所有大类与子界面检索主流权威来源。
3. **5 天时效与去重过滤**：
   - 丢弃发布时间距今超过 5 天的信息。
   - 按 `url` / `id` / 语义去重，避免重复收录已存在条目。
4. **重要度判定**：严格按 `watchlist.json -> importance_criteria` 标注 `high` 或 `medium`。
5. **写入数据文件**：
   - 覆写 `data/latest.json`（更新 `run_id`、`generated_at`、`summary`、`stats`、`items`）。
   - 更新 `data/recent.json`（将本轮插入队首，并移除超过 5 天的旧条目/空批次）。
   - 仅将本轮中 `importance === "high"` 的新条目去重后插入 `data/archive.json` 队首，并同步更新 `archive/important.md`。
6. **发布同步**：在仓库根目录执行 `git add data/ archive/ watchlist.json` → `git commit` → `git push origin main`。

## 5. 动态增删改监听需求指南

当用户在任意设备上要求新增、修改或移除监听主题/子板块/信息源时：
1. 直接编辑 `watchlist.json` 中的 `categories`、`subcategories`、`channels` 或 `importance_criteria`，并更新 `updated_at`。
2. 前端 `app.js` 会**自动根据 `watchlist.json` 动态渲染大界面和子界面导航**，通常无需改动 HTML/JS。
3. 提交并推送至 `origin main`，其他设备及定时自动化即刻生效。
