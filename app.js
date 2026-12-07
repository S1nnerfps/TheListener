(function () {
  const MAX_AGE_MS = 5 * 24 * 60 * 60 * 1000;

  const state = {
    mainTab: "overview",
    subTab: "all",
    search: "",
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
    mainTabs: document.getElementById("mainTabs"),
    toolbar: document.getElementById("toolbar"),
    subTabs: document.getElementById("subTabs"),
    searchInput: document.getElementById("searchInput"),
    onlyImportant: document.getElementById("onlyImportant"),
    importantToggleWrap: document.getElementById("importantToggleWrap"),
    contentArea: document.getElementById("contentArea"),
  };

  function initTheme() {
    const saved = localStorage.getItem("listener-theme");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute("data-theme", saved || (prefersDark ? "dark" : "light"));
  }

  function toggleTheme() {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("listener-theme", next);
  }

  function esc(str) {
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
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function isWithin5Days(item) {
    const ts = item.published_at || item.collected_at;
    if (!ts) return true;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return true;
    return Date.now() - d.getTime() <= MAX_AGE_MS;
  }

  async function fetchJson(path) {
    const res = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function getLiveItems() {
    const map = new Map();
    const add = (it) => {
      if (!it || !isWithin5Days(it)) return;
      const key = it.url || it.id || it.title;
      if (!map.has(key)) map.set(key, it);
    };
    (state.latest?.items || []).forEach(add);
    (state.recent?.runs || []).forEach((r) => (r.items || []).forEach(add));
    return Array.from(map.values()).sort((a, b) => {
      const ta = new Date(a.published_at || a.collected_at || 0).getTime();
      const tb = new Date(b.published_at || b.collected_at || 0).getTime();
      return tb - ta;
    });
  }

  function getCategories() {
    return state.watchlist?.categories || [];
  }

  function renderMainTabs() {
    const live = getLiveItems();
    const archiveCount = (state.archive?.items || []).length;
    const cats = getCategories();

    const tabs = [
      { id: "overview", label: "总览", count: live.length },
      ...cats.map((c) => ({
        id: c.id,
        label: c.short_name || c.name,
        count: live.filter((it) => it.category_id === c.id).length,
      })),
      { id: "archive", label: "重要归档", count: archiveCount },
      { id: "watchlist", label: "监听清单", count: null },
    ];

    els.mainTabs.innerHTML = tabs
      .map(
        (t) => `
        <button class="main-tab ${state.mainTab === t.id ? "active" : ""}" role="tab" aria-selected="${state.mainTab === t.id}" data-tab="${esc(t.id)}">
          ${esc(t.label)}${t.count !== null ? ` <span class="count">${t.count}</span>` : ""}
        </button>
      `
      )
      .join("");

    els.mainTabs.querySelectorAll(".main-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mainTab = btn.dataset.tab;
        state.subTab = "all";
        renderMainTabs();
        renderSubTabs();
        renderContent();
      });
    });
  }

  function renderSubTabs() {
    const cats = getCategories();
    const isWatchlist = state.mainTab === "watchlist";
    els.toolbar.classList.toggle("hidden", isWatchlist);
    els.importantToggleWrap.classList.toggle("hidden", state.mainTab === "archive");

    let subs = [];
    if (state.mainTab === "archive" || state.mainTab === "overview") {
      subs = [
        { id: "all", label: "全部类别" },
        ...cats.map((c) => ({ id: c.id, label: c.short_name || c.name })),
      ];
    } else {
      const cat = cats.find((c) => c.id === state.mainTab);
      if (cat && cat.subcategories?.length) {
        subs = [
          { id: "all", label: "全部" },
          ...cat.subcategories.map((s) => ({ id: s.id, label: s.name })),
        ];
      }
    }

    els.subTabs.innerHTML = subs
      .map(
        (s) => `
        <button class="sub-tab ${state.subTab === s.id ? "active" : ""}" role="tab" aria-selected="${state.subTab === s.id}" data-sub="${esc(s.id)}">
          ${esc(s.label)}
        </button>
      `
      )
      .join("");

    els.subTabs.querySelectorAll(".sub-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.subTab = btn.dataset.sub;
        renderSubTabs();
        renderContent();
      });
    });
  }

  function matchesSearch(item) {
    if (!state.search.trim()) return true;
    const q = state.search.trim().toLowerCase();
    const hay = [
      item.title,
      item.summary,
      item.why_it_matters,
      item.source_name,
      item.category_name,
      item.subcategory_name,
      ...(item.tags || []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }

  function renderItem(item) {
    const isHigh = item.importance === "high";
    const safeUrl = item.url ? esc(item.url) : "#";
    const tags = (item.tags || []).map((t) => `<span class="tag">#${esc(t)}</span>`).join("");

    return `
      <article class="item ${isHigh ? "important" : ""}">
        <div class="item-meta">
          <div class="item-badges">
            ${isHigh ? `<span class="badge-star">★ 重要</span>` : ""}
            ${item.subcategory_name ? `<span class="badge-sub">${esc(item.subcategory_name)}</span>` : ""}
            ${item.source_name ? `<span>${esc(item.source_name)}</span>` : ""}
          </div>
          <span>${formatTime(item.published_at || item.collected_at)}</span>
        </div>
        <h3 class="item-title">
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>
        </h3>
        <p class="item-summary">${esc(item.summary)}</p>
        ${item.why_it_matters ? `<div class="item-why"><strong>要点：</strong>${esc(item.why_it_matters)}</div>` : ""}
        <div class="item-foot">
          <div class="tags">${tags}</div>
          ${item.url ? `<a class="ext-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">原文 →</a>` : ""}
        </div>
      </article>
    `;
  }

  function renderOverview() {
    const latest = state.latest || {};
    let items = getLiveItems().filter(matchesSearch);
    if (state.subTab !== "all") items = items.filter((it) => it.category_id === state.subTab);
    if (state.onlyImportant) items = items.filter((it) => it.importance === "high");

    const briefHtml = `
      <div class="brief-box">
        <div class="brief-meta">
          <span>最新批次 · ${esc(latest.run_id || "-")}</span>
          <span>更新于 ${formatTime(latest.generated_at)}</span>
        </div>
        <p class="brief-text">${esc(latest.summary || "暂无摘要")}</p>
      </div>
    `;

    const listHtml = items.length
      ? `<div class="feed">${items.map(renderItem).join("")}</div>`
      : `<div class="empty">近 5 天暂无匹配动态，等待定时采集或放宽筛选条件。</div>`;

    els.contentArea.innerHTML = briefHtml + listHtml;
  }

  function renderCategory(catId) {
    let items = getLiveItems().filter((it) => it.category_id === catId && matchesSearch(it));
    if (state.subTab !== "all") items = items.filter((it) => it.subcategory_id === state.subTab);
    if (state.onlyImportant) items = items.filter((it) => it.importance === "high");

    els.contentArea.innerHTML = items.length
      ? `<div class="feed">${items.map(renderItem).join("")}</div>`
      : `<div class="empty">该板块近 5 天暂无匹配动态。</div>`;
  }

  function renderArchive() {
    let items = (state.archive?.items || []).filter(matchesSearch);
    if (state.subTab !== "all") items = items.filter((it) => it.category_id === state.subTab);

    els.contentArea.innerHTML = items.length
      ? `<div class="feed">${items.map(renderItem).join("")}</div>`
      : `<div class="empty">重要归档暂无记录（仅永久保留高重要度信息）。</div>`;
  }

  function renderWatchlist() {
    const wl = state.watchlist || {};
    const criteria = wl.importance_criteria || {};
    const cats = getCategories();

    const ruleHtml = `
      <div class="brief-box">
        <div class="brief-meta">
          <span>采集与归档规则</span>
          <span>时效上限：${wl.schedule?.max_age_days || 5} 天</span>
        </div>
        <p class="brief-text"><strong>★ 重要（永久归档）：</strong>${esc(criteria.high || "-")}</p>
        <p class="brief-text" style="margin-top:4px;"><strong>· 一般（仅留 5 天）：</strong>${esc(criteria.medium || "-")}</p>
      </div>
    `;

    const catsHtml = cats
      .map(
        (c) => `
        <div class="cat-card">
          <h3>${esc(c.name)}</h3>
          <p class="cat-desc">${esc(c.description || "")}</p>
          <div class="sub-grid">
            ${(c.subcategories || [])
              .map(
                (s) => `
              <div class="sub-box">
                <strong>${esc(s.name)}</strong>
                <p>${esc(s.description || "")}</p>
              </div>
            `
              )
              .join("")}
          </div>
          <div class="channel-row">
            ${(c.channels || [])
              .map(
                (ch) =>
                  `<a class="channel-chip" href="${esc(ch.url || "#")}" target="_blank" rel="noopener noreferrer">${esc(ch.name)} ↗</a>`
              )
              .join("")}
          </div>
        </div>
      `
      )
      .join("");

    els.contentArea.innerHTML = ruleHtml + catsHtml;
  }

  function renderContent() {
    if (state.mainTab === "overview") renderOverview();
    else if (state.mainTab === "archive") renderArchive();
    else if (state.mainTab === "watchlist") renderWatchlist();
    else renderCategory(state.mainTab);
  }

  async function loadAll() {
    els.lastUpdated.textContent = "同步中…";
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

      renderMainTabs();
      renderSubTabs();
      renderContent();
      els.lastUpdated.textContent = `最近更新 ${formatTime(latest.generated_at)}`;
    } catch (err) {
      els.lastUpdated.textContent = "加载失败";
      els.contentArea.innerHTML = `<div class="empty">数据加载失败：${esc(err.message)}</div>`;
    }
  }

  function bindEvents() {
    els.searchInput.addEventListener("input", (e) => {
      state.search = e.target.value;
      renderContent();
    });
    els.onlyImportant.addEventListener("change", (e) => {
      state.onlyImportant = e.target.checked;
      renderContent();
    });
    els.refreshBtn.addEventListener("click", loadAll);
    els.themeBtn.addEventListener("click", toggleTheme);
  }

  initTheme();
  bindEvents();
  loadAll();
})();
