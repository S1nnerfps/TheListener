# The Listener

个人领域信息定时监听器与跨设备 HTTP 阅读平台。

## 核心机制

- **定时触发**：每天活跃时段每 3 小时运行一次（`09:00` / `12:00` / `15:00` / `18:00` / `21:00`，`Asia/Shanghai`）。
- **动态监听清单**：所有关注领域、关键词、主流信息源与重要度判定标准集中维护在 `watchlist.json`，随时在对话中增删改。
- **分层留存策略**：
  - `data/latest.json`：最近一次 3h 采集的完整简报。
  - `data/recent.json`：近 48 小时滚动动态流（超期普通信息自动清理）。
  - `data/archive.json` 与 `archive/important.md`：**仅永久保留高重要度（High）信息**。
- **零构建静态 HTTP 平台**：直接托管于 GitHub Pages / Cloudflare Pages，手机、平板、电脑随时打开即看；已配置 `robots.txt` 与 `noindex` 避免被搜索引擎收录。
