(function () {
  const state = {
    activeTab: "latest",
    search: "",
    topic: "all",
    onlyImportant: false,
    latest: null,
    recent: null,
    archive: null,
    watchlist: null,
  };

  const els = {
    lastUpdated: document.getElementById("lastUpdated"),
    refreshBtn: document.getElementById("refreshBtn"),
    themeBtn: document.getElementById("themeBtn"),
    tabs: document.querySelectorAll(".tab"),
    badgeLatest: document.getElementById("badgeLatest"),
    badgeRecent: document.getElementById("badgeRecent"),
    badgeArchive: document.getElementById("badgeArchive"),
    badgeTopics: document.getElementById("badgeTopics"),
    filterBar: document.getElementById("filterBar"),
    searchInput: document.getElementById("searchInput"),
    topicChips: document.getElementById("topicChips"),
    onlyImportant: document.getElementById("onlyImportant"),
    importantToggleWrap: document.getElementById("importantToggleWrap"),
    views: {
      latest: document.getElementById("viewLatest"),
      recent: document.getElementById("viewRecent"),
      archive: document.getElementById("viewArchive"),
      watchlist: document.getElementById("viewWatchlist"),
    },
  };

  function initTheme() {
    const saved = localStorage.getItem("listener-theme");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const theme = saved || (prefersDark ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", theme);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme");
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("listener-theme", next);
  }

  function escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  async function fetchJson(path) {
    const res = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${path}`);
    return res.json();
  }

  async function loadAll() {
    els.lastUpdated.textContent = "正在同步最新简报…";
    try {
      const [latest, recent, archive, watchlist] = await Promise.all([
        fetchJson("data/latest.json"),
        fetchJson("data/recent.json"),
        fetchJson("data/archive.json"),
        fetchJson("watchlist.json"),
      ]);
      state.latest = latest;
      state.recent = recent;
      state.archive = archive;
      state.watchlist = watchlist;

      updateBadges();
      renderTopicChips();
      renderActiveView();
      els.lastUpdated.textContent = `最近更新：${formatTime(latest.generated_at)}`;
    } catch (err) {
      els.lastUpdated.textContent = "加载失败，请点击右上角刷新";
      els.views.latest.innerHTML = `<div class="empty-state"><h3>无法加载数据</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
  }

  function updateBadges() {
    const latestCount = (state.latest?.items || []).length;
    const recentCount = (state.recent?.runs || []).reduce((acc, r) => acc + (r.items?.length || 0), 0);
    const archiveCount = (state.archive?.items || []).length;
    const topicCount = (state.watchlist?.topics || []).filter((t) => t.active !== false).length;

    els.badgeLatest.textContent = latestCount;
    els.badgeRecent.textContent = recentCount;
    els.badgeArchive.textContent = archiveCount;
    els.badgeTopics.textContent = topicCount;
  }

  function getAllTopicNames() {
    const map = new Map();
    (state.watchlist?.topics || []).forEach((t) => {
      if (t.id && t.name) map.set(t.id, t.name);
    });
    const collect = (items) => {
      (items || []).forEach((it) => {
        if (it.topic_id && it.topic_name && !map.has(it.topic_id)) {
          map.set(it.topic_id, it.topic_name);
        }
      });
    };
    collect(state.latest?.items);
    collect(state.archive?.items);
    (state.recent?.runs || []).forEach((r) => collect(r.items));
    return Array.from(map.entries());
  }

  function renderTopicChips() {
    const topics = getAllTopicNames();
    const chips = [
      `<button class="chip ${state.topic === "all" ? "active" : ""}" data-topic="all">全部主题</button>`,
      ...topics.map(
        ([id, name]) =>
          `<button class="chip ${state.topic === id ? "active" : ""}" data-topic="${escapeHtml(id)}">${escapeHtml(name)}</button>`
      ),
    ];
    els.topicChips.innerHTML = chips.join("");
    els.topicChips.querySelectorAll(".chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.topic = btn.dataset.topic;
        renderTopicChips();
        renderActiveView();
      });
    });
  }

  function matchesFilter(item, ignoreImportantToggle = false) {
    if (state.topic !== "all" && item.topic_id !== state.topic) return false;
    if (!ignoreImportantToggle && state.onlyImportant && item.importance !== "high") return false;
    if (state.search.trim()) {
      const q = state.search.trim().toLowerCase();
      const hay = [
        item.title,
        item.summary,
        item.why_it_matters,
        item.source_name,
        item.topic_name,
        ...(item.tags || []),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function renderCard(item) {
    const isHigh = item.importance === "high";
    const tagsHtml = (item.tags || [])
      .map((t) => `<span class="tag">#${escapeHtml(t)}</span>`)
      .join("");
    const safeUrl = item.url ? escapeHtml(item.url) : "#";
    return `
      <article class="card ${isHigh ? "important" : ""}">
        <div class="card-header">
          <div class="card-badges">
            ${isHigh ? `<span class="pill pill-important">★ 重要归档</span>` : ""}
            ${item.topic_name ? `<span class="pill pill-topic">${escapeHtml(item.topic_name)}</span>` : ""}
            ${item.source_name ? `<span class="pill pill-source">${escapeHtml(item.source_name)}</span>` : ""}
          </div>
          <span class="card-time">${formatTime(item.published_at || item.collected_at)}</span>
        </div>
        <h3 class="card-title">
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>
        </h3>
        <p class="card-summary">${escapeHtml(item.summary)}</p>
        ${
          item.why_it_matters
            ? `<div class="why-box"><strong>关键价值：</strong>${escapeHtml(item.why_it_matters)}</div>`
            : ""
        }
        <div class="card-footer">
          <div class="tag-list">${tagsHtml}</div>
          ${
            item.url
              ? `<a class="read-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">查看原文 →</a>`
              : ""
          }
        </div>
      </article>
    `;
  }

  function renderLatest() {
    const latest = state.latest || {};
    const items = (latest.items || []).filter((it) => matchesFilter(it));
    const stats = latest.stats || {};
    const summaryHtml = `
      <div class="summary-card">
        <div class="summary-meta">
          <span>最新批次：${escapeHtml(latest.run_id || "-")}</span>
          <span>生成时间：${formatTime(latest.generated_at)}</span>
        </div>
        <p class="summary-text">${escapeHtml(latest.summary || "暂无摘要")}</p>
        <div class="stats-row">
          <span>本次收录 <strong>${stats.total_items ?? (latest.items || []).length}</strong> 条</span>
          <span>重要归档 <strong>${stats.important_items ?? 0}</strong> 条</span>
          <span>监听主题 <strong>${stats.topics_checked ?? 0}</strong> 个</span>
        </div>
      </div>
    `;
    const listHtml = items.length
      ? `<div class="card-list">${items.map(renderCard).join("")}</div>`
      : `<div class="empty-state"><h3>暂无匹配的简报条目</h3><p>等待首次运行，或尝试放宽搜索与筛选条件。</p></div>`;
    els.views.latest.innerHTML = summaryHtml + listHtml;
  }

  function renderRecent() {
    const runs = state.recent?.runs || [];
    const groupsHtml = runs
      .map((run) => {
        const filtered = (run.items || []).filter((it) => matchesFilter(it));
        if (!filtered.length) return "";
        return `
          <div class="run-group">
            <div class="run-group-header">
              <h3 class="run-group-title">${formatTime(run.generated_at)} 批次</h3>
              <span class="run-group-meta">${filtered.length} 条动态</span>
            </div>
            <div class="card-list">${filtered.map(renderCard).join("")}</div>
          </div>
        `;
      })
      .filter(Boolean)
      .join("");

    els.views.recent.innerHTML =
      groupsHtml ||
      `<div class="empty-state"><h3>近 48 小时暂无动态</h3><p>每次定时采集的条目会自动滚动保留 48 小时，过期后普通信息自动清理。</p></div>`;
  }

  function renderArchive() {
    const items = (state.archive?.items || []).filter((it) => matchesFilter(it, true));
    els.views.archive.innerHTML = items.length
      ? `<div class="card-list">${items.map(renderCard).join("")}</div>`
      : `<div class="empty-state"><h3>重要归档为空</h3><p>仅判定为「高重要度」的关键信息会永久沉淀于此，保持高信噪比。</p></div>`;
  }

  function renderWatchlist() {
    const wl = state.watchlist || {};
    const topics = wl.topics || [];
    const criteria = wl.importance_criteria || {};

    const criteriaHtml = `
      <div class="summary-card">
        <div class="summary-meta">
          <span>重要度判定规则</span>
          <span>配置更新时间：${formatTime(wl.updated_at)}</span>
        </div>
        <p class="summary-text"><strong>★ 重要（永久归档）：</strong>${escapeHtml(criteria.high || "-")}</p>
        <p class="summary-text" style="margin-top:6px;"><strong>· 一般（仅留 48h）：</strong>${escapeHtml(criteria.medium || "-")}</p>
      </div>
    `;

    const topicsHtml = topics.length
      ? topics
          .map((t) => {
            const keywords = (t.keywords || []).map((k) => `<span class="tag">${escapeHtml(k)}</span>`).join("");
            const channels = (t.channels || [])
              .map(
                (c) =>
                  `<a class="channel-link" href="${escapeHtml(c.url || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.name)} ↗</a>`
              )
              .join("");
            return `
              <div class="topic-card">
                <div class="topic-head">
                  <h3 class="topic-name">${escapeHtml(t.name)}</h3>
                  <span class="pill ${t.priority === "high" ? "pill-important" : "pill-topic"}">${
              t.priority === "high" ? "高优先级" : "常规关注"
            }</span>
                </div>
                <p class="card-summary">${escapeHtml(t.description || "")}</p>
                ${keywords ? `<div class="tag-list" style="margin-top:10px;">${keywords}</div>` : ""}
                ${channels ? `<div class="channel-list">${channels}</div>` : ""}
              </div>
            `;
          })
          .join("")
      : `<div class="empty-state"><h3>尚未添加监听主题</h3><p>直接在对话中告诉我你想关注的领域或问题，我会自动补充主流信息源并更新到这里。</p></div>`;

    els.views.watchlist.innerHTML = criteriaHtml + topicsHtml;
  }

  function renderActiveView() {
    Object.entries(els.views).forEach(([key, el]) => {
      el.classList.toggle("active", key === state.activeTab);
    });

    const isWatchlist = state.activeTab === "watchlist";
    els.filterBar.classList.toggle("hidden", isWatchlist);
    els.importantToggleWrap.classList.toggle("hidden", state.activeTab === "archive");

    if (state.activeTab === "latest") renderLatest();
    else if (state.activeTab === "recent") renderRecent();
    else if (state.activeTab === "archive") renderArchive();
    else if (state.activeTab === "watchlist") renderWatchlist();
  }

  function bindEvents() {
    els.tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        state.activeTab = tab.dataset.tab;
        els.tabs.forEach((t) => {
          const active = t === tab;
          t.classList.toggle("active", active);
          t.setAttribute("aria-selected", String(active));
        });
        renderActiveView();
      });
    });

    els.searchInput.addEventListener("input", (e) => {
      state.search = e.target.value;
      renderActiveView();
    });

    els.onlyImportant.addEventListener("change", (e) => {
      state.onlyImportant = e.target.checked;
      renderActiveView();
    });

    els.refreshBtn.addEventListener("click", loadAll);
    els.themeBtn.addEventListener("click", toggleTheme);
  }

  initTheme();
  bindEvents();
  loadAll();
})();
