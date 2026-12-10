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
│   ├── archive.json      # 永久高重要度归档（仅 importance === "high"）
│   └── boards.json       # 置顶并列看板（AI/硬件动态定价、二游卡池倒计时、赛马娘千里眼）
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
  "title": "精炼中文标题（未官宣爆料需注明「爆料/传闻」）",
  "summary": "1-3 句精炼中文摘要，直击核心事实、数据或热度背景。",
  "why_it_matters": "仅 importance 为 high 时必填，一句话点明关键影响或行动建议。",
  "category_id": "ai | cs-valve | gacha | hardware",
  "category_name": "AI 前沿 | CS & V社 | 二游情报 | 硬件行情",
  "subcategory_id": "对应 watchlist.json 中 subcategory.id",
  "subcategory_name": "对应子界面名称",
  "source_name": "来源渠道或爆料人名称（如 KRL (X) / HLTV / OpenAI）",
  "source_tier": "official | tier1_insider | media | community_hot | rumor",
  "signal_score": 82,
  "confidence": "confirmed | likely | unconfirmed",
  "url": "原文链接（每条尽量使用独立 URL）",
  "published_at": "ISO-8601 发布时间（+08:00）",
  "collected_at": "ISO-8601 采集时间（+08:00）",
  "importance": "high | medium",
  "tags": ["标签1", "标签2"]
}
```

## 4. 高信噪比信号筛选算法（含知名爆料人与高热私人帖）

为了在不漏掉高价值非官方线索（如 **KRL**、**OverDrive**、**Gabe Follower**、**kopite7kimi** 等知名爆料人，以及 X / Reddit / NGA / B站高热度私人帖子）的同时避免假料与水帖污染，每次采集须按 `watchlist.json -> signal_scoring` 对候选条目进行多维打分（0–100）：

```text
SignalScore = Clamp(0..100, SourceWeight + HeatScore + CorroborationScore + SubstanceScore + FreshnessScore - NoisePenalty)
```

1. **信源基础权重（`SourceWeight`，0–40）**：
   - `official`（官方公告/状态页）：**40**
   - `tier1_insider`（知名高命中率爆料人/记者/解包站，如 KRL、OverDrive、Gabe Follower、ThourCS、kopite7kimi、HomDGCat）：**34**
   - `media`（垂直媒体/数据站，如 HLTV、TrendForce、VideoCardz）：**28**
   - `community_hot`（X / Reddit / NGA / B站等高热度私人帖）：**20**
   - `rumor`（匿名/低信誉单源传闻）：**6**
2. **热度与传播速度（`HeatScore`，0–22）**：
   - 高互动量（转发/点赞/回复显著高于板块常态）且短时间内引发跨平台搬运讨论（如 X 私人帖被 Reddit/NGA/HLTV 迅速跟进）：**+16~22**；
   - 板块内中等热度讨论：**+8~15**；普通低互动帖：**+0~7**。
3. **交叉印证与硬证据（`CorroborationScore`，0–18）**：
   - 双源及以上独立印证（例如 KRL 爆料 + 另两位记者/战队动向印证）：**+14~18**；
   - 单源附带可验证硬证据（SteamDB diff、解包文件、实拍价单、报错日志、当事人回复）：**+10~14**；
   - 单纯口头爆料无佐证：**+0~4**。
4. **信息含金量（`SubstanceScore`，0–12）**：包含具体实体（选手/战队/模型/角色/型号）+ 可量化事实（日期、金额、版本号、具体变动）得 **+8~12**；泛泛评价或情绪帖得 **0**。
5. **时效加权（`FreshnessScore`，0–8）**：24h 内 **+8**，48h 内 **+5**，72h 内 **+3**，3–5 天 **+1**；超过 5 天直接一票否决。
6. **去噪惩罚（`NoisePenalty`，0–35）**：情绪引战/标题党/纯猜想 **-15~25**；前科假料号或已被官方辟谣 **-35**（直接淘汰）。

### 准入阈值与防假料护栏
- **`SignalScore >= 70` → `high`（永久归档）**：非官方来源（`tier1_insider` / `community_hot`）要进入永久归档，**必须同时满足 `CorroborationScore >= 10`**（有硬证据或双源印证），并在标题/摘要注明「爆料/未官宣」及设置 `confidence` 为 `likely` 或 `unconfirmed`。
- **`45 <= SignalScore < 70` → `medium`（近 5 天动态流）**：收录展示，5 天后自动淘汰，不进入永久归档。
- **`SignalScore < 45` → 丢弃**：不采集。

## 5. 每次定时运行的标准执行流程

1. **读取基线**：读取 `watchlist.json`、`data/recent.json`、`data/archive.json`。
2. **多源检索**：按 `watchlist.json` 中所有大类与子界面检索官方渠道、知名爆料人（`tier1_insider`）及高热度社区私人帖（`community_hot`）。
3. **5 天时效、信号打分与去重过滤**：
   - 丢弃发布时间距今超过 5 天的信息。
   - 按第 4 节算法计算 `signal_score`，过滤 `< 45` 的低信噪比水帖与无据传闻。
   - 按 `id` / `url` / 语义去重，避免重复收录已存在条目。
4. **重要度与可信度标注**：按阈值与防假料护栏标注 `importance`、`source_tier`、`signal_score`、`confidence`。
5. **写入数据文件**：
   - 覆写 `data/latest.json`（更新 `run_id`、`generated_at`、`summary`、`stats`、`items`）。
   - 更新 `data/recent.json`（将本轮插入队首，并移除超过 5 天的旧条目/空批次）。
   - 仅将本轮中 `importance === "high"` 的新条目去重后插入 `data/archive.json` 队首，并同步更新 `archive/important.md`。
   - 若 AI API 定价、硬件市场参考价、二游当前/下期卡池或赛马娘简中服千里眼进度有变化，同步刷新 `data/boards.json`。
6. **发布同步**：在仓库根目录执行 `git add data/ archive/ watchlist.json` → `git commit` → `git push origin main`。

## 6. 动态增删改监听需求指南

当用户在任意设备上要求新增、修改或移除监听主题/子板块/信息源时：
1. 直接编辑 `watchlist.json` 中的 `categories`、`subcategories`、`channels` 或 `importance_criteria`，并更新 `updated_at`。
2. 前端 `app.js` 会**自动根据 `watchlist.json` 动态渲染大界面和子界面导航**，通常无需改动 HTML/JS。
3. 提交并推送至 `origin main`，其他设备及定时自动化即刻生效。
