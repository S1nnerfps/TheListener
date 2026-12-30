(function () {
  const MAX_AGE_MS = 5 * 24 * 60 * 60 * 1000;
  const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

  const TIER_META = {
    official: { label: "官方", group: "official_media" },
    status: { label: "官方", group: "official_media" },
    tier1_insider: { label: "知名爆料", group: "insider_hot" },
    community_hot: { label: "高热帖", group: "insider_hot" },
    community: { label: "热帖", group: "insider_hot" },
    rumor: { label: "传闻", group: "insider_hot" },
    media: { label: "媒体", group: "official_media" },
    price: { label: "行情", group: "official_media" },
    industry: { label: "行研", group: "official_media" },
    wiki: { label: "资料", group: "official_media" },
  };

  const state = {
    mainTab: "overview",
    subTab: "all",
    search: "",
    sourceFilter: "all",
    sortBy: "time",
    onlyImportant: false,
    latest: null,
    recent: null,
    archive: null,
    watchlist: null,
    boards: null,
    countdownTimerId: null,
    lastAutoRefreshSlot: null,
  };

  const els = {
    lastUpdated: document.getElementById("lastUpdated"),
    countdownPill: document.getElementById("countdownPill"),
    countdownNext: document.getElementById("countdownNext"),
    countdownTimer: document.getElementById("countdownTimer"),
    refreshBtn: document.getElementById("refreshBtn"),
    themeBtn: document.getElementById("themeBtn"),
    mainTabs: document.getElementById("mainTabs"),
    toolbar: document.getElementById("toolbar"),
    subTabs: document.getElementById("subTabs"),
    searchInput: document.getElementById("searchInput"),
    sourceFilter: document.getElementById("sourceFilter"),
    sortSelect: document.getElementById("sortSelect"),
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

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function isWithin5Days(item) {
    const ts = item.published_at || item.collected_at;
    if (!ts) return true;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return true;
    return Date.now() - d.getTime() <= MAX_AGE_MS;
  }

  function getScheduleHours() {
    const hours = state.watchlist?.schedule?.hours;
    if (Array.isArray(hours) && hours.length) {
      return [...hours].map(Number).filter((h) => !Number.isNaN(h)).sort((a, b) => a - b);
    }
    return [9, 12, 15, 18, 21];
  }

  function getScheduleMinute() {
    const m = Number(state.watchlist?.schedule?.minute);
    return !Number.isNaN(m) && m >= 0 && m <= 59 ? m : 17;
  }

  function computeNextSchedule() {
    const hours = getScheduleHours();
    const minute = getScheduleMinute();
    const nowUtcMs = Date.now();
    const cstNow = new Date(nowUtcMs + CST_OFFSET_MS);
    const y = cstNow.getUTCFullYear();
    const m = cstNow.getUTCMonth();
    const d = cstNow.getUTCDate();

    for (const h of hours) {
      const slotUtcMs = Date.UTC(y, m, d, h, minute, 0) - CST_OFFSET_MS;
      if (slotUtcMs > nowUtcMs) {
        return {
          targetMs: slotUtcMs,
          label: `下次 ${pad2(h)}:${pad2(minute)}`,
          slotKey: `${y}-${m + 1}-${d}-${h}-${minute}`,
        };
      }
    }

    const firstHour = hours[0];
    const tomorrowUtcMs = Date.UTC(y, m, d + 1, firstHour, minute, 0) - CST_OFFSET_MS;
    return {
      targetMs: tomorrowUtcMs,
      label: `明日 ${pad2(firstHour)}:${pad2(minute)}`,
      slotKey: `${y}-${m + 1}-${d + 1}-${firstHour}-${minute}`,
    };
  }

  function updateCountdown() {
    const next = computeNextSchedule();
    const diffSec = Math.max(0, Math.floor((next.targetMs - Date.now()) / 1000));
    const hh = Math.floor(diffSec / 3600);
    const mm = Math.floor((diffSec % 3600) / 60);
    const ss = diffSec % 60;

    if (els.countdownNext) els.countdownNext.textContent = next.label;
    if (els.countdownTimer) els.countdownTimer.textContent = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
    if (els.countdownPill) {
      const minute = getScheduleMinute();
      const hrsText = getScheduleHours().map((h) => `${pad2(h)}:${pad2(minute)}`).join(" / ");
      els.countdownPill.title = `排班：每天 ${hrsText} (Asia/Shanghai) · 距离${next.label}还有 ${pad2(hh)}小时${pad2(mm)}分${pad2(ss)}秒`;
    }

    if (diffSec === 0 && state.lastAutoRefreshSlot !== next.slotKey) {
      state.lastAutoRefreshSlot = next.slotKey;
      setTimeout(loadAll, 2000);
    }
  }

  function startCountdown() {
    if (state.countdownTimerId) clearInterval(state.countdownTimerId);
    updateCountdown();
    state.countdownTimerId = setInterval(updateCountdown, 1000);
  }

  function inferSourceTier(item) {
    if (item.source_tier && TIER_META[item.source_tier]) return item.source_tier;
    const src = (item.source_name || "").toLowerCase();
    if (/krl|overdrive|gabe follower|thourcs|kopite7kimi|homdgcat|内鬼|爆料|leaks/.test(src)) return "tier1_insider";
    if (/reddit|nga|贴吧|x\.com|twitter|热帖|hacker news/.test(src)) return "community_hot";
    if (/官方|openai|anthropic|google|deepseek|valve|米游社|hoyolab|b站官方|status/.test(src)) return "official";
    return "media";
  }

  function inferSignalScore(item) {
    if (typeof item.signal_score === "number" && !Number.isNaN(item.signal_score)) {
      return item.signal_score;
    }
    return item.importance === "high" ? 80 : 62;
  }

  async function fetchJson(path) {
    const res = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function sortItems(items) {
    return [...items].sort((a, b) => {
      if (state.sortBy === "score") {
        const diff = inferSignalScore(b) - inferSignalScore(a);
        if (diff !== 0) return diff;
      }
      const ta = new Date(a.published_at || a.collected_at || 0).getTime();
      const tb = new Date(b.published_at || b.collected_at || 0).getTime();
      return tb - ta;
    });
  }

  function getLiveItems() {
    const map = new Map();
    const add = (it) => {
      if (!it || !isWithin5Days(it)) return;
      const key = it.id || it.url || it.title;
      if (!map.has(key)) map.set(key, it);
    };
    (state.latest?.items || []).forEach(add);
    (state.recent?.runs || []).forEach((r) => (r.items || []).forEach(add));
    return sortItems(Array.from(map.values()));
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
      { id: "uma-clairvoyance", label: "千里眼", count: (state.boards?.gacha_banners?.games?.find((g) => g.subcategory_id === "umamusume-cn")?.clairvoyance?.pools || []).length || null },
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
    const hideToolbar = state.mainTab === "watchlist" || state.mainTab === "uma-clairvoyance";
    els.toolbar.classList.toggle("hidden", hideToolbar);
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

  function matchesFilters(item) {
    if (state.sourceFilter !== "all") {
      const tier = inferSourceTier(item);
      const group = TIER_META[tier]?.group || "official_media";
      if (group !== state.sourceFilter) return false;
    }

    if (!state.search.trim()) return true;
    const q = state.search.trim().toLowerCase();
    const hay = [
      item.title,
      item.summary,
      item.why_it_matters,
      item.source_name,
      item.category_name,
      item.subcategory_name,
      inferSourceTier(item),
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
    const tier = inferSourceTier(item);
    const tierLabel = TIER_META[tier]?.label || "媒体";
    const tierClass =
      tier === "official" || tier === "status"
        ? "badge-tier-official"
        : tier === "tier1_insider"
        ? "badge-tier-tier1_insider"
        : tier === "community_hot" || tier === "community" || tier === "rumor"
        ? "badge-tier-community_hot"
        : "badge-tier-media";
    const score = typeof item.signal_score === "number" ? item.signal_score : null;
    const confBadge =
      item.confidence === "unconfirmed"
        ? `<span class="badge-unconfirmed">未官宣</span>`
        : item.confidence === "likely"
        ? `<span class="badge-unconfirmed">高可信爆料</span>`
        : "";

    return `
      <article class="item ${isHigh ? "important" : ""}">
        <div class="item-meta">
          <div class="item-badges">
            ${isHigh ? `<span class="badge-star">★ 重要</span>` : ""}
            <span class="badge-tier ${tierClass}">${esc(tierLabel)}</span>
            ${confBadge}
            ${item.subcategory_name ? `<span class="badge-sub">${esc(item.subcategory_name)}</span>` : ""}
            ${item.source_name ? `<span>${esc(item.source_name)}</span>` : ""}
            ${score !== null ? `<span class="badge-score" title="多维信号评分">S:${score}</span>` : ""}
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
    let items = getLiveItems().filter(matchesFilters);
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

    const top20OverviewHtml =
      state.subTab === "all" || state.subTab === "cs-valve"
        ? renderHltvTop20Strip(true)
        : "";

    const listHtml = items.length
      ? `<div class="feed">${items.map(renderItem).join("")}</div>`
      : `<div class="empty">近 5 天暂无匹配动态，等待定时采集或放宽筛选条件。</div>`;

    els.contentArea.innerHTML = briefHtml + top20OverviewHtml + listHtml;
  }

  function formatBannerCountdown(startIso, endIso) {
    const now = Date.now();
    const start = startIso ? new Date(startIso).getTime() : NaN;
    const end = endIso ? new Date(endIso).getTime() : NaN;
    const fmtDelta = (ms) => {
      const totalHours = Math.max(0, Math.floor(ms / 3600000));
      const days = Math.floor(totalHours / 24);
      const hours = totalHours % 24;
      return days > 0 ? `${days}天${hours}小时` : `${hours}小时`;
    };
    if (!Number.isNaN(start) && now < start) {
      return { text: `距开启 ${fmtDelta(start - now)}`, cls: "board-pill-next" };
    }
    if (!Number.isNaN(end) && now <= end) {
      return { text: `剩 ${fmtDelta(end - now)}`, cls: "board-pill-live" };
    }
    if (!Number.isNaN(end) && now > end) {
      return { text: "已结束", cls: "" };
    }
    return { text: "待定", cls: "" };
  }

  function renderAiPricingBoard() {
    const board = state.boards?.ai_pricing;
    if (!board || !board.providers?.length) return "";
    return `
      <section class="pinned-board">
        <div class="board-head">
          <h2 class="board-title">⚡ ${esc(board.title || "AI 动态定价对比")}</h2>
          <span class="count">更新于 ${formatTime(state.boards?.updated_at)}</span>
        </div>
        ${board.note ? `<p class="board-note">${esc(board.note)}</p>` : ""}
        <div class="board-grid board-grid-2">
          ${board.providers
            .map(
              (p) => `
            <div class="board-card">
              <div class="board-card-head">
                <a class="board-card-title" href="${esc(p.url || "#")}" target="_blank" rel="noopener noreferrer">${esc(p.name)} ↗</a>
                ${p.badge ? `<span class="board-pill">${esc(p.badge)}</span>` : ""}
              </div>
              <table class="price-table">
                <thead>
                  <tr><th>模型</th><th>输入</th><th>输出</th><th>缓存</th></tr>
                </thead>
                <tbody>
                  ${(p.models || [])
                    .map(
                      (m) => `
                    <tr>
                      <td><strong>${esc(m.model)}</strong> <span class="count">${esc(m.tier || "")}</span></td>
                      <td class="price-val">${esc(m.input)}</td>
                      <td class="price-val">${esc(m.output)}</td>
                      <td>${esc(m.cache || "-")}</td>
                    </tr>
                  `
                    )
                    .join("")}
                </tbody>
              </table>
              ${p.footnote ? `<div class="board-foot">${esc(p.footnote)}</div>` : ""}
            </div>
          `
            )
            .join("")}
        </div>
      </section>
    `;
  }

  function renderHardwarePricingBoard(subTab) {
    const board = state.boards?.hardware_pricing;
    if (!board || !board.groups?.length) return "";
    const groups = subTab && subTab !== "all"
      ? board.groups.filter((g) => g.subcategory_id === subTab)
      : board.groups;
    if (!groups.length) return "";

    return `
      <section class="pinned-board">
        <div class="board-head">
          <h2 class="board-title">📊 ${esc(board.title || "硬件动态行情")}</h2>
          <span class="count">更新于 ${formatTime(state.boards?.updated_at)}</span>
        </div>
        ${board.note ? `<p class="board-note">${esc(board.note)}</p>` : ""}
        <div class="board-grid">
          ${groups
            .map((g) => {
              const pillCls =
                g.trend_type === "up"
                  ? "board-pill-up"
                  : g.trend_type === "soft"
                  ? "board-pill-soft"
                  : "";
              return `
              <div class="board-card">
                <div class="board-card-head">
                  <span class="board-card-title">${esc(g.name)}</span>
                  ${g.trend ? `<span class="board-pill ${pillCls}">${esc(g.trend)}</span>` : ""}
                </div>
                <table class="price-table">
                  <tbody>
                    ${(g.items || [])
                      .map(
                        (it) => `
                      <tr>
                        <td><strong>${esc(it.spec)}</strong><br/><span class="count">${esc(it.note || "")}</span></td>
                        <td class="price-val" style="text-align:right;">${esc(it.price)}</td>
                      </tr>
                    `
                      )
                      .join("")}
                  </tbody>
                </table>
                ${g.advice ? `<div class="board-foot"><strong>建议：</strong>${esc(g.advice)}</div>` : ""}
              </div>
            `;
            })
            .join("")}
        </div>
      </section>
    `;
  }

  function renderGachaBannersBoard(subTab) {
    const board = state.boards?.gacha_banners;
    if (!board || !board.games?.length) return "";
    const games = subTab && subTab !== "all"
      ? board.games.filter((g) => g.subcategory_id === subTab)
      : board.games;
    if (!games.length) return "";

    const umaGame = games.find((g) => g.subcategory_id === "umamusume-cn" && g.clairvoyance?.pools?.length);

    const cardsHtml = games
      .map((g) => {
        const curCd = formatBannerCountdown(g.current?.start_at, g.current?.end_at);
        const nextCd = formatBannerCountdown(g.next?.start_at, g.next?.end_at);
        return `
          <div class="board-card">
            <div class="board-card-head">
              <span class="board-card-title">${esc(g.name)}</span>
              ${g.version ? `<span class="board-pill">${esc(g.version)}</span>` : ""}
            </div>
            ${
              g.current
                ? `<div class="banner-slot banner-slot-current">
                    <div class="banner-slot-head">
                      <strong>${esc(g.current.label || "当前卡池")}</strong>
                      <span class="board-pill ${curCd.cls}">${esc(curCd.text)}</span>
                    </div>
                    <p class="banner-featured">${esc(g.current.featured)}</p>
                    <p class="banner-time">${formatTime(g.current.start_at)} ~ ${formatTime(g.current.end_at)}</p>
                    <p class="banner-desc">${esc(g.current.details || "")}</p>
                  </div>`
                : ""
            }
            ${
              g.next
                ? `<div class="banner-slot banner-slot-next">
                    <div class="banner-slot-head">
                      <strong>${esc(g.next.label || "下期卡池")}</strong>
                      <span class="board-pill ${nextCd.cls}">${esc(nextCd.text)}</span>
                    </div>
                    <p class="banner-featured">${esc(g.next.featured)}</p>
                    <p class="banner-time">开启：${formatTime(g.next.start_at)}${g.next.end_at ? ` ~ ${formatTime(g.next.end_at)}` : ""}</p>
                    <p class="banner-desc">${esc(g.next.details || "")}</p>
                  </div>`
                : ""
            }
          </div>
        `;
      })
      .join("");

    const cvShortcutHtml = umaGame
      ? `
        <div class="clairvoyance-box" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <span class="count">🔭 赛马娘简中服 1 年+ 精确千里眼前瞻（含冬娜 / 芭蕾 / 巨匠 / 速杏目 / 爱昔 · 每 14 天自动校准）</span>
          <button type="button" class="sub-tab active" style="padding:4px 12px;" onclick="document.querySelector('[data-tab=uma-clairvoyance]')?.click()">打开千里眼专页 →</button>
        </div>
      `
      : "";

    return `
      <section class="pinned-board">
        <div class="board-head">
          <h2 class="board-title">🎯 ${esc(board.title || "二游卡池排期")}</h2>
          <span class="count">更新于 ${formatTime(state.boards?.updated_at)}</span>
        </div>
        <div class="board-grid">${cardsHtml}</div>
        ${cvShortcutHtml}
      </section>
    `;
  }

  function renderUmaClairvoyancePage() {
    const umaGame = state.boards?.gacha_banners?.games?.find((g) => g.subcategory_id === "umamusume-cn");
    const cv = umaGame?.clairvoyance;
    if (!cv || !cv.pools?.length) {
      els.contentArea.innerHTML = `<div class="empty">暂无赛马娘千里眼数据。</div>`;
      return;
    }

    const onlyMust = state.subTab === "must";
    const pools = onlyMust
      ? cv.pools.filter((p) => String(p.priority || "").includes("★"))
      : cv.pools;

    const curCd = formatBannerCountdown(umaGame.current?.start_at, umaGame.current?.end_at);

    els.contentArea.innerHTML = `
      <section class="pinned-board">
        <div class="board-head">
          <h2 class="board-title">🔭 Umamusume 简中服 · 1 年+ 超长千里眼前瞻</h2>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            ${
              cv.last_recalibrated_at
                ? `<span class="count">上次校准 ${formatTime(cv.last_recalibrated_at)} · 每 ${cv.recalibrate_interval_days || 14} 天自动校准</span>`
                : ""
            }
            <a class="ext-link" href="${esc(cv.wiki_index_url || "https://wiki.biligame.com/umamusume/%E5%8D%A1%E6%B1%A0")}" target="_blank" rel="noopener noreferrer">B站 Wiki 日服卡池总表 ↗</a>
          </div>
        </div>
        <p class="board-note">${esc(cv.jp_sync_note || "")}</p>

        ${
          umaGame.current
            ? `<div class="banner-slot banner-slot-current" style="margin-bottom:12px;">
                <div class="banner-slot-head">
                  <strong>当前锚点：${esc(umaGame.current.label || "")}</strong>
                  <span class="board-pill ${curCd.cls}">${esc(curCd.text)}</span>
                </div>
                <p class="banner-featured">${esc(umaGame.current.featured)}</p>
                <p class="banner-time">${formatTime(umaGame.current.start_at)} ~ ${formatTime(umaGame.current.end_at)}</p>
              </div>`
            : ""
        }

        <div class="sub-tabs" style="margin-bottom:10px;">
          <button type="button" class="sub-tab ${!onlyMust ? "active" : ""}" id="cvAllBtn">全部节点 (${cv.pools.length})</button>
          <button type="button" class="sub-tab ${onlyMust ? "active" : ""}" id="cvMustBtn">★ 仅看必抽 / 重点 (${cv.pools.filter((p) => String(p.priority || "").includes("★")).length})</button>
        </div>

        <div class="table-scroll">
          <table class="cv-table">
              <thead>
                <tr>
                  <th>预计日期（国 / 日）</th>
                  <th>预测 UP 赛马娘</th>
                  <th>预测 UP 协助卡</th>
                  <th>建议</th>
                  <th class="cv-note-col">前瞻要点</th>
                </tr>
              </thead>
              <tbody>
                ${pools
                  .map((p) => {
                    const isMust = String(p.priority || "").includes("★");
                    const umaUrl = p.uma_wiki_url || p.wiki_url || "";
                    const supUrl = p.support_wiki_url || "";
                    const umaCell = umaUrl
                      ? `<a class="ext-link" href="${esc(umaUrl)}" target="_blank" rel="noopener noreferrer"><strong>${esc(p.uma)}</strong> ↗</a>`
                      : `<strong>${esc(p.uma)}</strong>`;
                    const supCell = supUrl
                      ? `<a class="ext-link" href="${esc(supUrl)}" target="_blank" rel="noopener noreferrer">${esc(p.support)} ↗</a>`
                      : esc(p.support);
                    return `
                    <tr>
                      <td style="white-space:nowrap;font-variant-numeric:tabular-nums;">
                        <strong style="color:var(--text);">${esc(p.eta)}</strong><br/>
                        <span class="count">日 ${esc(p.jp_ref)}</span>
                      </td>
                      <td>${umaCell}</td>
                      <td>${supCell}</td>
                      <td><span class="${isMust ? "cv-priority-must" : "cv-priority-normal"}">${esc(p.priority)}</span></td>
                      <td class="cv-note-col">${esc(p.note)}</td>
                    </tr>
                  `;
                  })
                  .join("")}
              </tbody>
          </table>
        </div>
      </section>
    `;

    document.getElementById("cvAllBtn")?.addEventListener("click", () => {
      state.subTab = "all";
      renderUmaClairvoyancePage();
    });
    document.getElementById("cvMustBtn")?.addEventListener("click", () => {
      state.subTab = "must";
      renderUmaClairvoyancePage();
    });
  }

  function renderHltvTop20Strip(compact) {
    const top20 = state.boards?.cs_hub?.hltv_top20;
    if (!top20 || !top20.players?.length) return "";
    const players = [...top20.players].sort((a, b) => a.rank - b.rank);
    return `
      <section class="pinned-board">
        <div class="board-head">
          <h2 class="board-title">🏆 ${esc(top20.title || "HLTV Top 20")}</h2>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="count">${esc(top20.progress || "")}</span>
            ${
              compact
                ? `<button type="button" class="ext-link" style="background:none;border:none;cursor:pointer;padding:0;font-size:0.76rem;" onclick="document.querySelector('[data-tab=cs-valve]')?.click()">查看转会推理 →</button>`
                : `<a class="ext-link" href="${esc(top20.hltv_url || "https://www.hltv.org/news")}" target="_blank" rel="noopener noreferrer">HLTV 专题 ↗</a>`
            }
          </div>
        </div>
        <div class="top20-grid">
          ${players
            .map(
              (p) => `
            <div class="top20-chip">
              <span class="top20-rank">#${esc(p.rank)} ${esc(p.country || "")}</span>
              <span class="top20-name">${esc(p.name)}</span>
              <span class="top20-team">${esc(p.team)}</span>
              ${!compact && p.note ? `<span class="top20-note">${esc(p.note)}</span>` : ""}
            </div>
          `
            )
            .join("")}
        </div>
      </section>
    `;
  }

  function renderCsHubBoard(subTab) {
    if (subTab && subTab !== "all" && subTab !== "cs-esports") return "";
    const top20Html = renderHltvTop20Strip(false);
    const tp = state.boards?.cs_hub?.transfer_predictions;
    if (!tp || !tp.teams?.length) return top20Html;

    const transfersHtml = `
      <section class="pinned-board">
        <div class="board-head">
          <h2 class="board-title">🔁 ${esc(tp.title || "主要战队转会动向推理")}</h2>
          <span class="count">更新于 ${formatTime(state.boards?.updated_at)}</span>
        </div>
        ${tp.note ? `<p class="board-note">${esc(tp.note)}</p>` : ""}
        <div class="table-scroll">
          <table class="cv-table">
            <thead>
              <tr>
                <th>战队</th>
                <th>概率</th>
                <th>官宣 / 拟离队</th>
                <th>绯闻 / 目标引援</th>
                <th>有据推理与信源</th>
              </tr>
            </thead>
            <tbody>
              ${tp.teams
                .map((t) => {
                  const isHot = /极高|高概率|官宣/.test(t.likelihood || "");
                  return `
                  <tr>
                    <td style="white-space:nowrap;"><strong>${esc(t.team)}</strong><br/><span class="count">${esc(t.tier || "")}</span></td>
                    <td><span class="${isHot ? "cv-priority-must" : "cv-priority-normal"}">${esc(t.likelihood)}</span></td>
                    <td>${esc(t.out || "-")}</td>
                    <td><strong>${esc(t.in_rumor || "-")}</strong></td>
                    <td class="cv-note-col">${esc(t.reasoning || "")}<br/><span class="count">信源：${esc(t.sources || "-")}</span></td>
                  </tr>
                `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </section>
    `;
    return top20Html + transfersHtml;
  }

  function renderCategory(catId) {
    let boardHtml = "";
    if (catId === "ai") boardHtml = renderAiPricingBoard();
    else if (catId === "cs-valve") boardHtml = renderCsHubBoard(state.subTab);
    else if (catId === "hardware") boardHtml = renderHardwarePricingBoard(state.subTab);
    else if (catId === "gacha") boardHtml = renderGachaBannersBoard(state.subTab);

    let items = getLiveItems().filter((it) => it.category_id === catId && matchesFilters(it));
    if (state.subTab !== "all") items = items.filter((it) => it.subcategory_id === state.subTab);
    if (state.onlyImportant) items = items.filter((it) => it.importance === "high");

    const listHtml = items.length
      ? `<div class="feed">${items.map(renderItem).join("")}</div>`
      : `<div class="empty">该板块近 5 天暂无匹配动态。</div>`;

    els.contentArea.innerHTML = boardHtml + listHtml;
  }

  function renderArchive() {
    let items = sortItems((state.archive?.items || []).filter(matchesFilters));
    if (state.subTab !== "all") items = items.filter((it) => it.category_id === state.subTab);

    els.contentArea.innerHTML = items.length
      ? `<div class="feed">${items.map(renderItem).join("")}</div>`
      : `<div class="empty">重要归档暂无匹配记录（仅永久保留高重要度信息）。</div>`;
  }

  function renderWatchlist() {
    const wl = state.watchlist || {};
    const criteria = wl.importance_criteria || {};
    const scoring = wl.signal_scoring || {};
    const tiers = scoring.source_tiers || {};
    const cats = getCategories();

    const ruleHtml = `
      <div class="brief-box">
        <div class="brief-meta">
          <span>采集、打分与防假料算法</span>
          <span>时效上限：${wl.schedule?.max_age_days || 5} 天 · 归档阈值 ≥ ${scoring.thresholds?.high || 75}</span>
        </div>
        <p class="brief-text"><strong>★ 重要（永久归档）：</strong>${esc(criteria.high || "-")}</p>
        <p class="brief-text" style="margin-top:4px;"><strong>· 一般（仅留 5 天）：</strong>${esc(criteria.medium || "-")}</p>
        ${scoring.anti_rumor_guard ? `<p class="brief-text" style="margin-top:6px;"><strong>🛡 防假料护栏：</strong>${esc(scoring.anti_rumor_guard)}</p>` : ""}
        ${
          Object.keys(tiers).length
            ? `<div class="score-grid">
                ${Object.entries(tiers)
                  .map(
                    ([, info]) => `
                  <div class="score-box">
                    <strong>${esc(info.label)} · 基础分 ${info.base_weight}</strong>
                    <span>${esc(info.description)}</span>
                  </div>
                `
                  )
                  .join("")}
              </div>`
            : ""
        }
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
              .map((ch) => {
                const tLabel = TIER_META[ch.type]?.label || "";
                return `<a class="channel-chip" href="${esc(ch.url || "#")}" target="_blank" rel="noopener noreferrer">${esc(ch.name)}${tLabel ? `<span class="channel-type">${esc(tLabel)}</span>` : ""} ↗</a>`;
              })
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
    else if (state.mainTab === "uma-clairvoyance") renderUmaClairvoyancePage();
    else if (state.mainTab === "archive") renderArchive();
    else if (state.mainTab === "watchlist") renderWatchlist();
    else renderCategory(state.mainTab);
  }

  async function loadAll() {
    els.lastUpdated.textContent = "同步中…";
    try {
      const [latest, recent, archive, watchlist, boards] = await Promise.all([
        fetchJson("data/latest.json"),
        fetchJson("data/recent.json"),
        fetchJson("data/archive.json"),
        fetchJson("watchlist.json"),
        fetchJson("data/boards.json").catch(() => null),
      ]);
      state.latest = latest;
      state.recent = recent;
      state.archive = archive;
      state.watchlist = watchlist;
      state.boards = boards;

      startCountdown();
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
    if (els.sourceFilter) {
      els.sourceFilter.addEventListener("change", (e) => {
        state.sourceFilter = e.target.value;
        renderContent();
      });
    }
    if (els.sortSelect) {
      els.sortSelect.addEventListener("change", (e) => {
        state.sortBy = e.target.value;
        renderContent();
      });
    }
    els.onlyImportant.addEventListener("change", (e) => {
      state.onlyImportant = e.target.checked;
      renderContent();
    });
    els.refreshBtn.addEventListener("click", loadAll);
    els.themeBtn.addEventListener("click", toggleTheme);
  }

  initTheme();
  bindEvents();
  startCountdown();
  loadAll();
})();
