# The Listener

个人领域信息定时监听器与跨设备极简 HTTP 阅读平台。

## 监听大类与子界面

1. **AI 前沿**：模型与发布 / 定价与重置 / 大规模报错与故障
2. **CS & V社**：CS 职业赛场 / CS2 更新与爆料 / Deadlock 更新与爆料
3. **二游情报**：原神 / 绝区零 / Umamusume 简中服
4. **硬件行情**：显卡与二手 / 内存 DDR4/5 / 存储 SSD/HDD

## 核心规则

- **定时触发**：每天活跃时段每 3 小时运行一次（`09:00` / `12:00` / `15:00` / `18:00` / `21:00`，`Asia/Shanghai`）。
- **5 天时效控制**：严格只采集 **5 天内** 的有效信息，超期旧闻不获取，动态流自动淘汰超过 5 天的普通条目。
- **高信噪比归档**：仅高重要度（`importance: "high"`）条目永久写入 `data/archive.json` 与 `archive/important.md`。
- **动态配置**：在任意设备通过修改 [watchlist.json](watchlist.json)（或直接让 AI Agent 修改）即可增删改关注大类、子界面与渠道，前端界面自动适配。

## 公网 HTTP 平台开启方式（GitHub Pages）

1. 打开仓库设置：`Settings → Pages`。
2. 在 **Build and deployment → Source** 选择 `Deploy from a branch`。
3. 分支选择 `main`，目录选择 `/ (root)`，点击 **Save**。
4. 约 1 分钟后即可通过 `https://s1nnerfps.github.io/TheListener/` 在手机、平板或电脑上随时访问（已配置 `robots.txt` 与 `noindex` 防止搜索引擎收录）。

## 多设备开发与协作

- 克隆本仓库：`git clone https://github.com/S1nnerfps/TheListener.git`
- 本地预览：直接用任意静态文件服务器（如 `python -m http.server 8000` 或 `npx serve .`）打开 `index.html`。
- AI Agent 协作规范详见 [AGENTS.md](AGENTS.md)。
