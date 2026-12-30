#!/usr/bin/env python3
"""
The Listener - Cloud Scheduled Sync Script (Resilient 3-Tier Mode)
Tier 1: Gemini Interactions API + Google Search grounding (best quality)
Tier 2: Free direct RSS/API fetch + Gemini text summarization/scoring (no search quota)
Tier 3: Free direct RSS/API fetch + local deterministic signal scoring (zero API quota fallback)
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

from google import genai

ROOT = Path(__file__).resolve().parent.parent
CST = timezone(timedelta(hours=8))

WATCHLIST_PATH = ROOT / "watchlist.json"
LATEST_PATH = ROOT / "data" / "latest.json"
RECENT_PATH = ROOT / "data" / "recent.json"
ARCHIVE_PATH = ROOT / "data" / "archive.json"
BOARDS_PATH = ROOT / "data" / "boards.json"
IMPORTANT_MD_PATH = ROOT / "archive" / "important.md"

USER_AGENT = "Mozilla/5.0 (compatible; TheListenerBot/2.1; +https://github.com/S1nnerfps/TheListener)"

# Free public RSS / JSON feeds used in Tier 2 & Tier 3 fallback
PUBLIC_FEEDS: list[dict[str, Any]] = [
    # AI
    {"url": "https://openai.com/news/rss.xml", "cat": "ai", "sub": "ai-models", "source": "OpenAI News", "tier": "official"},
    {"url": "https://blog.google/technology/ai/rss/", "cat": "ai", "sub": "ai-models", "source": "Google AI Blog", "tier": "official"},
    {"url": "https://status.openai.com/history.rss", "cat": "ai", "sub": "ai-incidents", "source": "OpenAI Status", "tier": "official"},
    {"url": "https://status.anthropic.com/history.rss", "cat": "ai", "sub": "ai-incidents", "source": "Anthropic Status", "tier": "official"},
    {"url": "https://www.reddit.com/r/LocalLLaMA/hot.rss?limit=12", "cat": "ai", "sub": "ai-models", "source": "r/LocalLLaMA", "tier": "community_hot"},
    # CS & Valve
    {"url": "https://www.hltv.org/rss/news", "cat": "cs-valve", "sub": "cs-esports", "source": "HLTV", "tier": "media"},
    {"url": "https://store.steampowered.com/feeds/news/app/730/", "cat": "cs-valve", "sub": "cs2-updates", "source": "CS2 Official", "tier": "official"},
    {"url": "https://store.steampowered.com/feeds/news/app/1422450/", "cat": "cs-valve", "sub": "deadlock-updates", "source": "Deadlock Steam", "tier": "official"},
    {"url": "https://www.reddit.com/r/GlobalOffensive/hot.rss?limit=12", "cat": "cs-valve", "sub": "cs-esports", "source": "r/GlobalOffensive", "tier": "community_hot"},
    {"url": "https://www.reddit.com/r/DeadlockTheGame/hot.rss?limit=10", "cat": "cs-valve", "sub": "deadlock-updates", "source": "r/DeadlockTheGame", "tier": "community_hot"},
    # Gacha
    {"url": "https://www.reddit.com/r/Genshin_Impact_Leaks/hot.rss?limit=10", "cat": "gacha", "sub": "genshin", "source": "r/Genshin_Impact_Leaks", "tier": "tier1_insider"},
    {"url": "https://www.reddit.com/r/Zenlesszonezeroleaks_/hot.rss?limit=10", "cat": "gacha", "sub": "zzz", "source": "r/Zenlesszonezeroleaks_", "tier": "tier1_insider"},
    # Hardware
    {"url": "https://videocardz.com/rss-feed", "cat": "hardware", "sub": "hw-gpu", "source": "VideoCardz", "tier": "media"},
    {"url": "https://www.techpowerup.com/rss/news", "cat": "hardware", "sub": "hw-gpu", "source": "TechPowerUp", "tier": "media"},
    {"url": "https://www.tomshardware.com/feeds/all", "cat": "hardware", "sub": "hw-storage", "source": "Tom's Hardware", "tier": "media"},
]

HIGH_SIGNAL_KEYWORDS = (
    "release", "launch", "pricing", "price", "outage", "incident", "shutdown", "deprecated",
    "top 20", "hltv top", "major", "transfer", "roster", "bench", "krl", "overdrive",
    "tyloo", "lynn vision", "lvg", "heroic", "gabe follower", "update",
    "patch notes", "rtx 50", "rx 9070", "ddr5", "nand", "ssd", "dram", "banner", "genshin",
    "zenless", "leak", "前瞻", "卡池", "周年", "停服", "涨价", "降价",
)


def load_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=CST)
        return dt.astimezone(CST)
    except ValueError:
        try:
            dt = parsedate_to_datetime(ts)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=CST)
            return dt.astimezone(CST)
        except Exception:
            return None


def strip_html(text: str) -> str:
    cleaned = re.sub(r"<[^>]+>", " ", text or "")
    cleaned = html.unescape(cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def slugify_id(prefix: str, title: str, date_str: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:42]
    if not slug:
        slug = str(abs(hash(title)) % 1000000)
    return f"{prefix}-{date_str}-{slug}"


def extract_json_payload(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    fence = re.search(r"```(?:json)?\s*(\{.*\})\s*```", raw, re.DOTALL)
    if fence:
        raw = fence.group(1)
    else:
        start = raw.find("{")
        end = raw.rfind("}")
        if start != -1 and end != -1 and end > start:
            raw = raw[start : end + 1]
    return json.loads(raw)


def fetch_public_feeds(cutoff_cst: datetime) -> list[dict[str, Any]]:
    collected: list[dict[str, Any]] = []
    for feed in PUBLIC_FEEDS:
        try:
            req = urllib.request.Request(feed["url"], headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=12) as resp:
                xml_bytes = resp.read()
            root = ET.fromstring(xml_bytes)
        except Exception as exc:
            print(f"  [feed skip] {feed['source']}: {exc}")
            continue

        # Handle both RSS (<item>) and Atom (<entry>)
        entries = root.findall(".//item")
        is_atom = False
        if not entries:
            entries = root.findall(".//{http://www.w3.org/2005/Atom}entry")
            is_atom = True

        for entry in entries[:10]:
            if is_atom:
                ns = "{http://www.w3.org/2005/Atom}"
                title = strip_html(entry.findtext(f"{ns}title") or "")
                link_el = entry.find(f"{ns}link")
                url = (link_el.attrib.get("href") if link_el is not None else "") or ""
                pub_raw = entry.findtext(f"{ns}updated") or entry.findtext(f"{ns}published") or ""
                desc = strip_html(entry.findtext(f"{ns}content") or entry.findtext(f"{ns}summary") or "")
            else:
                title = strip_html(entry.findtext("title") or "")
                url = (entry.findtext("link") or "").strip()
                pub_raw = entry.findtext("pubDate") or entry.findtext("{http://purl.org/dc/elements/1.1/}date") or ""
                desc = strip_html(entry.findtext("description") or "")

            if not title or not url:
                continue
            pub_dt = parse_iso(pub_raw)
            if pub_dt is None or pub_dt < cutoff_cst:
                continue

            collected.append(
                {
                    "title": title[:180],
                    "summary": desc[:260] or title,
                    "url": url,
                    "published_at": pub_dt.isoformat(timespec="seconds"),
                    "category_id": feed["cat"],
                    "subcategory_id": feed["sub"],
                    "source_name": feed["source"],
                    "source_tier": feed["tier"],
                }
            )
    print(f"  [feeds] fetched {len(collected)} candidate items within 5 days.")
    return collected


def build_search_prompt(
    now_cst: datetime,
    watchlist: dict[str, Any],
    existing_titles: list[str],
    boards: dict[str, Any] | None,
) -> str:
    cutoff_cst = now_cst - timedelta(days=watchlist.get("schedule", {}).get("max_age_days", 5))
    existing_sample = "\n".join(f"- {t}" for t in existing_titles[:35])
    cats_summary = json.dumps(watchlist.get("categories", []), ensure_ascii=False, indent=2)
    scoring = json.dumps(watchlist.get("signal_scoring", {}), ensure_ascii=False, indent=2)
    boards_hint = ""
    if boards:
        boards_hint = (
            f"\n当前 boards.json 更新时间：{boards.get('updated_at')}。"
            "若 AI API 定价、显卡/内存/SSD 现货价或二游当前/下期卡池发生实质变动，请在 boards_patch 中返回对应更新字段（否则 null）。\n"
        )

    return f"""你是 The Listener 自动化情报监听器。当前北京时间：{now_cst.isoformat(timespec="seconds")}。
严格时效窗口：仅采集发布时间在 **{cutoff_cst.strftime("%Y-%m-%d %H:%M")} (+08:00)** 之后（近 5 天内）的真实最新信息。

请使用 Google Search 检索下方 4 大领域及子板块的最新动态，覆盖官方渠道、知名爆料人（KRL、OverDrive、Gabe Follower、ThourCS、kopite7kimi、HomDGCat 等）与高热社区私人帖。

### 监听大类与子板块
{cats_summary}

### 多维信号筛选算法
{scoring}

### 已收录的近期标题（请勿重复收录）
{existing_sample or "（暂无）"}
{boards_hint}
### 输出格式（严格返回单个合法 JSON 对象）
{{
  "summary": "2-3 句精炼中文总结本轮新发现。",
  "items": [
    {{
      "id": "unique-kebab-id-with-date",
      "title": "精炼中文标题（未官宣爆料必须以【爆料】开头）",
      "summary": "1-3 句精炼中文摘要。",
      "why_it_matters": "仅 importance 为 high 时必填，一句话点明影响或建议；medium 留空。",
      "category_id": "ai | cs-valve | gacha | hardware",
      "category_name": "AI 前沿 | CS & V社 | 二游情报 | 硬件行情",
      "subcategory_id": "对应 watchlist 中的 subcategory.id",
      "subcategory_name": "对应子界面名称",
      "source_name": "来源渠道或爆料人名称",
      "source_tier": "official | tier1_insider | media | community_hot | rumor",
      "signal_score": 78,
      "confidence": "confirmed | likely | unconfirmed",
      "url": "独立原文 URL",
      "published_at": "ISO-8601 发布时间（+08:00）",
      "importance": "high | medium",
      "tags": ["标签1", "标签2"]
    }}
  ],
  "boards_patch": null
}}
"""


def build_curate_prompt(
    now_cst: datetime,
    candidates: list[dict[str, Any]],
    existing_titles: list[str],
) -> str:
    cand_json = json.dumps(candidates[:45], ensure_ascii=False, indent=2)
    existing_sample = "\n".join(f"- {t}" for t in existing_titles[:30])
    return f"""你是 The Listener 情报编辑。当前北京时间：{now_cst.isoformat(timespec="seconds")}。
下面是刚抓取到的近 5 天真实候选条目，请你筛选出最有价值的 6–14 条增量（去重、过滤水帖），翻译并提炼成精炼中文，按 signal_score (45–100) 打分：
- 官方重要发布/故障/大赛赛果（如 Major 淘汰赛）/显卡内存显著价格变动 >= 70 (high)，其余有效资讯 45–69 (medium)。
- 爆料或社区热帖标题以【爆料】或【热议】开头，标注 confidence 为 likely 或 unconfirmed。

已收录标题（勿重复）：
{existing_sample or "（暂无）"}

候选列表（请保留对应的 url、published_at、category_id、subcategory_id、source_name、source_tier）：
{cand_json}

请严格只返回一个合法 JSON 对象，每个 item 必须包含以下全部字段：
{{
  "summary": "2-3 句精炼中文总结本轮筛选出的核心新闻。",
  "items": [
    {{
      "id": "unique-kebab-id-with-date",
      "title": "精炼中文标题",
      "summary": "1-3 句精炼中文摘要",
      "why_it_matters": "仅 importance 为 high 时必填一句话要点，medium 填空字符串",
      "category_id": "ai | cs-valve | gacha | hardware",
      "category_name": "AI 前沿 | CS & V社 | 二游情报 | 硬件行情",
      "subcategory_id": "原候选中的 subcategory_id",
      "subcategory_name": "对应中文子板块名",
      "source_name": "原候选中的 source_name",
      "source_tier": "official | tier1_insider | media | community_hot | rumor",
      "signal_score": 80,
      "confidence": "confirmed | likely | unconfirmed",
      "url": "原候选中的 url",
      "published_at": "原候选中的 ISO-8601 published_at",
      "importance": "high | medium",
      "tags": ["标签1", "标签2"]
    }}
  ],
  "boards_patch": null
}}
"""


def local_score_fallback(
    candidates: list[dict[str, Any]],
    now_cst: datetime,
    watchlist: dict[str, Any],
) -> dict[str, Any]:
    tier_weights = {"official": 40, "tier1_insider": 34, "media": 28, "community_hot": 20, "rumor": 6}
    thresholds = watchlist.get("signal_scoring", {}).get("thresholds", {})
    high_threshold = int(thresholds.get("high", 70))
    drop_below = int(thresholds.get("drop_below", 45))
    sub_lookup = {
        s["id"]: (c["id"], c["name"], s["name"])
        for c in watchlist.get("categories", [])
        for s in c.get("subcategories", [])
    }

    scored: list[dict[str, Any]] = []
    for c in candidates:
        title = c["title"]
        hay = (title + " " + c.get("summary", "")).lower()
        tier = c.get("source_tier", "media")
        base = tier_weights.get(tier, 24)
        kw_hits = sum(1 for kw in HIGH_SIGNAL_KEYWORDS if kw in hay)
        substance = min(12, 4 + kw_hits * 3)
        heat = 14 if kw_hits >= 2 else 8
        corroboration = 12 if tier == "official" else (8 if tier in {"tier1_insider", "media"} else 4)
        pub_dt = parse_iso(c["published_at"]) or now_cst
        age_h = max(0.0, (now_cst - pub_dt).total_seconds() / 3600.0)
        fresh = 8 if age_h <= 24 else (5 if age_h <= 48 else (3 if age_h <= 72 else 1))
        score = max(0, min(100, base + heat + corroboration + substance + fresh))
        if score < drop_below:
            continue

        cat_id, cat_name, sub_name = sub_lookup.get(
            c["subcategory_id"], (c["category_id"], c["category_id"], c["subcategory_id"])
        )
        # Re-route pricing/storage/ram keywords in hardware/ai
        sub_id = c["subcategory_id"]
        if cat_id == "hardware":
            if any(k in hay for k in ("ddr5", "ddr4", "dram", "ram", "memory")):
                sub_id, sub_name = "hw-ram", "内存 DDR4/5"
            elif any(k in hay for k in ("ssd", "nvme", "nand", "hdd", "storage")):
                sub_id, sub_name = "hw-storage", "存储 SSD/HDD"
        elif cat_id == "ai":
            if any(k in hay for k in ("price", "pricing", "rate limit", "quota", "cost")):
                sub_id, sub_name = "ai-pricing", "定价与重置"
            elif any(k in hay for k in ("outage", "incident", "down", "error", "elevated")):
                sub_id, sub_name = "ai-incidents", "大规模报错与故障"

        is_high = score >= high_threshold and (tier == "official" or kw_hits >= 2)
        if tier in {"tier1_insider", "community_hot"} and not title.startswith("【"):
            title = f"【爆料/热议】{title}"

        date_compact = pub_dt.strftime("%Y%m%d")
        scored.append(
            {
                "id": slugify_id(cat_id, title, date_compact),
                "title": title,
                "summary": c.get("summary", title),
                "why_it_matters": "来自权威/高热信源的核心动态，建议点击原文查看详情。" if is_high else "",
                "category_id": cat_id,
                "category_name": cat_name,
                "subcategory_id": sub_id,
                "subcategory_name": sub_name,
                "source_name": c["source_name"],
                "source_tier": tier,
                "signal_score": score,
                "confidence": "confirmed" if tier == "official" else "likely",
                "url": c["url"],
                "published_at": pub_dt.isoformat(timespec="seconds"),
                "importance": "high" if is_high else "medium",
                "tags": [sub_name, c["source_name"]],
            }
        )

    scored.sort(key=lambda x: (x["signal_score"], x["published_at"]), reverse=True)
    top_items = scored[:14]
    return {
        "summary": f"云端 RSS/官方源直连同步完成（Gemini 配额受限自动切换本地打分模式），新增 {len(top_items)} 条近 5 天动态。",
        "items": top_items,
        "boards_patch": None,
    }


def sanitize_items(
    raw_items: list[dict[str, Any]],
    now_cst: datetime,
    cutoff_cst: datetime,
    existing_ids: set[str],
    existing_urls: set[str],
    existing_titles: set[str],
    watchlist: dict[str, Any],
    candidates_by_url: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    valid_cats = {c["id"]: c for c in watchlist.get("categories", [])}
    valid_subs = {
        s["id"]: (c["id"], c["name"], s["name"])
        for c in watchlist.get("categories", [])
        for s in c.get("subcategories", [])
    }
    thresholds = watchlist.get("signal_scoring", {}).get("thresholds", {})
    high_threshold = int(thresholds.get("high", 70))
    drop_below = int(thresholds.get("drop_below", 45))
    cand_map = candidates_by_url or {}

    cleaned: list[dict[str, Any]] = []
    seen_ids = set(existing_ids)
    seen_urls = {u.strip().lower() for u in existing_urls if u}
    seen_titles = {t.strip().lower() for t in existing_titles}

    for idx, it in enumerate(raw_items):
        if not isinstance(it, dict):
            continue
        title = str(it.get("title") or "").strip()
        url = str(it.get("url") or "").strip()
        orig = cand_map.get(url.lower(), {})

        if not title:
            print(f"  [drop #{idx}] missing title")
            continue
        if title.lower() in seen_titles:
            print(f"  [drop #{idx}] duplicate title: {title[:40]}")
            continue
        if url and url.lower() in seen_urls:
            print(f"  [drop #{idx}] duplicate url: {url[:60]}")
            continue

        pub_dt = parse_iso(it.get("published_at") or orig.get("published_at"))
        if pub_dt is None:
            pub_dt = now_cst
        if pub_dt < cutoff_cst or pub_dt > now_cst + timedelta(hours=12):
            print(f"  [drop #{idx}] out of 5-day window ({pub_dt.isoformat()}): {title[:40]}")
            continue

        score = it.get("signal_score")
        try:
            score_int = max(0, min(100, int(round(float(score)))))
        except (TypeError, ValueError):
            score_int = high_threshold if it.get("importance") == "high" else max(drop_below, 55)
        if score_int < drop_below:
            print(f"  [drop #{idx}] low score ({score_int} < {drop_below}): {title[:40]}")
            continue

        sub_id = str(it.get("subcategory_id") or orig.get("subcategory_id") or "").strip()
        cat_id = str(it.get("category_id") or orig.get("category_id") or "").strip()
        if sub_id in valid_subs:
            cat_id, cat_name, sub_name = valid_subs[sub_id]
        elif cat_id in valid_cats:
            cat_name = valid_cats[cat_id]["name"]
            default_sub = (valid_cats[cat_id].get("subcategories") or [{}])[0]
            sub_id = sub_id or default_sub.get("id", "")
            sub_name = str(it.get("subcategory_name") or default_sub.get("name", ""))
        else:
            print(f"  [drop #{idx}] invalid category/sub ({cat_id}/{sub_id}): {title[:40]}")
            continue

        item_id = str(it.get("id") or "").strip() or slugify_id(cat_id, title, pub_dt.strftime("%Y%m%d"))
        if item_id in seen_ids:
            item_id = f"{item_id}-{idx}"

        tier = str(it.get("source_tier") or orig.get("source_tier") or "media").strip()
        if tier not in {"official", "tier1_insider", "media", "community_hot", "rumor"}:
            tier = "media"

        confidence = str(it.get("confidence") or ("confirmed" if tier == "official" else "likely")).strip()
        if confidence not in {"confirmed", "likely", "unconfirmed"}:
            confidence = "likely"

        importance = "high" if score_int >= high_threshold else "medium"
        if tier in {"community_hot", "rumor"} and confidence == "unconfirmed" and importance == "high":
            importance = "medium"

        why = str(it.get("why_it_matters") or "").strip()
        if importance == "high" and not why:
            why = "高信号分核心动态，建议重点关注后续进展。"
        if importance != "high":
            why = ""

        source_name = str(it.get("source_name") or orig.get("source_name") or "网络检索").strip()

        cleaned.append(
            {
                "id": item_id,
                "title": title,
                "summary": str(it.get("summary") or orig.get("summary") or title).strip(),
                "why_it_matters": why,
                "category_id": cat_id,
                "category_name": cat_name,
                "subcategory_id": sub_id,
                "subcategory_name": sub_name,
                "source_name": source_name,
                "source_tier": tier,
                "signal_score": score_int,
                "confidence": confidence,
                "url": url,
                "published_at": pub_dt.isoformat(timespec="seconds"),
                "collected_at": now_cst.isoformat(timespec="seconds"),
                "importance": importance,
                "tags": [str(t).strip() for t in (it.get("tags") or [sub_name, source_name]) if str(t).strip()][:6],
            }
        )
        seen_ids.add(item_id)
        if url:
            seen_urls.add(url.lower())
        seen_titles.add(title.lower())

    cleaned.sort(key=lambda x: (x["signal_score"], x["published_at"]), reverse=True)
    return cleaned


def prepend_important_md(now_cst: datetime, new_high: list[dict[str, Any]]) -> None:
    if not new_high:
        return
    tier_labels = {
        "official": "官方",
        "tier1_insider": "知名爆料",
        "media": "媒体",
        "community_hot": "高热帖",
        "rumor": "传闻",
    }
    ts_str = now_cst.strftime("%Y-%m-%d %H:%M")
    header_line = f"> 仅永久保留高重要度（`High`）条目，与 HTTP 平台「重要归档」同步。最后更新：{ts_str} (CST)。"

    lines = [f"## {ts_str} 同步归档（+{len(new_high)} 条）", ""]
    for it in new_high:
        date_short = it["published_at"][:10]
        t_label = tier_labels.get(it.get("source_tier", "media"), "媒体")
        score = it.get("signal_score", 75)
        link = f"[{it['source_name']}]({it['url']})" if it.get("url") else it["source_name"]
        why_safe = it.get("why_it_matters", "").replace("$", "\\$")
        lines.append(
            f"- **[{it['subcategory_name']}]** **{it['title']}**（{date_short} · {t_label} · S:{score}）— {why_safe} {link}"
        )
    new_block = "\n".join(lines) + "\n\n"

    if IMPORTANT_MD_PATH.exists():
        old_text = IMPORTANT_MD_PATH.read_text(encoding="utf-8")
        old_text = re.sub(
            r"> 仅永久保留高重要度.*?最后更新：.*?\n",
            header_line + "\n",
            old_text,
            count=1,
        )
        first_section = old_text.find("\n## ")
        if first_section != -1:
            updated = old_text[: first_section + 1] + "\n" + new_block + old_text[first_section + 1 :].lstrip("\n")
        else:
            updated = old_text.rstrip() + "\n\n" + new_block
    else:
        updated = f"# The Listener — 重要信息归档\n\n{header_line}\n\n{new_block}"

    IMPORTANT_MD_PATH.parent.mkdir(parents=True, exist_ok=True)
    IMPORTANT_MD_PATH.write_text(updated, encoding="utf-8")


def try_gemini_call(client: genai.Client, models: list[str], prompt: str, use_search: bool) -> dict[str, Any] | None:
    for m in models:
        try:
            mode = "with Google Search" if use_search else "text-only curation"
            print(f"  [gemini] trying {m} ({mode})...")
            kwargs: dict[str, Any] = {"model": m, "input": prompt, "store": False}
            if use_search:
                kwargs["tools"] = [{"type": "google_search"}]
            interaction = client.interactions.create(**kwargs)
            return extract_json_payload(interaction.output_text or "")
        except Exception as exc:
            print(f"  [gemini skip] {m} failed: {exc}")
    return None


def maybe_recalibrate_uma_clairvoyance(
    client: genai.Client | None,
    model_chain: list[str],
    now_cst: datetime,
    boards: dict[str, Any] | None,
    force: bool = False,
) -> bool:
    """Every 14 days (or when forced), call Gemini API to recalibrate Uma CN clairvoyance dates."""
    if not client or not boards:
        return False
    games = boards.get("gacha_banners", {}).get("games", [])
    uma = next((g for g in games if g.get("subcategory_id") == "umamusume-cn"), None)
    if not uma or not isinstance(uma.get("clairvoyance"), dict):
        return False

    cv = uma["clairvoyance"]
    interval_days = int(cv.get("recalibrate_interval_days", 14))
    last_dt = parse_iso(cv.get("last_recalibrated_at"))
    if not force and last_dt is not None and (now_cst - last_dt) < timedelta(days=interval_days):
        return False

    print(f"[uma-clairvoyance] Due for 14-day recalibration (last={cv.get('last_recalibrated_at')})...")
    prompt = f"""你是《闪耀！优俊少女》（赛马娘简中服）千里眼排期校准助手。当前北京时间：{now_cst.strftime("%Y-%m-%d")}。

当前记录的赛马娘简中服数据如下：
{json.dumps(uma, ensure_ascii=False, indent=2)}

请执行以下校准任务：
1. 核对《闪耀！优俊少女》简中服截至 {now_cst.strftime("%Y-%m-%d")} 的最新官方卡池与对应日服历史日期，计算最新的实际时间差 `offset_days`（天）与加速节奏；
2. 移除已经结束的旧预测池，保留并精确推算未来至少 1 年以上的核心卡池（必须完整保留尚未实装的重点角色/支援卡：贵妇人/冬娜、凯旋芭蕾、黄金巨匠本体、速杏目、爱如往昔/爱昔等）；
3. 每个预测卡池的 `eta` 必须精确到 `YYYY-MM-DD`，且必须分别给出指向具体马娘/协助卡词条页的 `uma_wiki_url` 与 `support_wiki_url`（`https://wiki.biligame.com/umamusume/<精确角色或支援卡中文名>`，不要填卡池总页面）。

请只返回一个合法 JSON 对象（不要输出多余文字）：
{{
  "current": {{ "label": "...", "featured": "...", "start_at": "ISO-8601", "end_at": "ISO-8601", "details": "..." }},
  "next": {{ "label": "...", "featured": "...", "start_at": "ISO-8601", "end_at": "ISO-8601", "details": "..." }},
  "anchor_cn_date": "YYYY-MM-DD",
  "anchor_jp_date": "YYYY-MM-DD",
  "offset_days": 1033,
  "jp_sync_note": "最新校准说明",
  "pools": [
    {{
      "eta": "YYYY-MM-DD",
      "jp_ref": "YYYY-MM-DD",
      "uma": "...",
      "support": "...",
      "priority": "★ 必抽留井 | 推荐关注 | 观望",
      "uma_wiki_url": "https://wiki.biligame.com/umamusume/...",
      "support_wiki_url": "https://wiki.biligame.com/umamusume/...",
      "note": "..."
    }}
  ]
}}
"""
    res = try_gemini_call(client, model_chain, prompt, use_search=True)
    if res is None:
        res = try_gemini_call(client, model_chain, prompt, use_search=False)
    if not isinstance(res, dict) or not isinstance(res.get("pools"), list) or not res["pools"]:
        print("[uma-clairvoyance] Recalibration skipped (no valid API payload).")
        return False

    if isinstance(res.get("current"), dict):
        uma["current"] = res["current"]
    if isinstance(res.get("next"), dict):
        uma["next"] = res["next"]
    for k in ("anchor_cn_date", "anchor_jp_date", "offset_days", "jp_sync_note"):
        if res.get(k) is not None:
            cv[k] = res[k]
    cv["pools"] = res["pools"]
    cv["last_recalibrated_at"] = now_cst.isoformat(timespec="seconds")
    boards["updated_at"] = now_cst.isoformat(timespec="seconds")
    print(f"[uma-clairvoyance] Recalibrated successfully: {len(cv['pools'])} upcoming pools, offset={cv.get('offset_days')}d.")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Run The Listener cloud sync.")
    parser.add_argument("--dry-run", action="store_true", help="Fetch and validate without writing files.")
    parser.add_argument("--recalibrate-uma", action="store_true", help="Force recalibration of Uma CN clairvoyance.")
    args = parser.parse_args()

    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    preferred_model = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
    model_chain = []
    for m in (preferred_model, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-4-hydrogen"):
        if m not in model_chain:
            model_chain.append(m)

    now_cst = datetime.now(CST)
    run_id = now_cst.strftime("%Y-%m-%dT%H-%M")

    watchlist = load_json(WATCHLIST_PATH, {})
    recent = load_json(RECENT_PATH, {"updated_at": "", "retention_hours": 120, "runs": []})
    archive = load_json(ARCHIVE_PATH, {"updated_at": "", "total_archived": 0, "items": []})
    boards = load_json(BOARDS_PATH, None)

    max_days = int(watchlist.get("schedule", {}).get("max_age_days", 5))
    cutoff_cst = now_cst - timedelta(days=max_days)

    existing_ids: set[str] = set()
    existing_urls: set[str] = set()
    existing_titles: list[str] = []
    for run in recent.get("runs", []):
        for it in run.get("items", []):
            if it.get("id"):
                existing_ids.add(it["id"])
            if it.get("url"):
                existing_urls.add(it["url"])
            if it.get("title"):
                existing_titles.append(it["title"])
    for it in archive.get("items", []):
        if it.get("id"):
            existing_ids.add(it["id"])

    payload: dict[str, Any] | None = None
    candidates_by_url: dict[str, dict[str, Any]] = {}
    client = genai.Client(api_key=api_key) if api_key else None

    # Tier 1: Gemini + Google Search grounding
    if client:
        print(f"[{run_id}] Tier 1: Gemini Interactions API + Google Search...")
        search_prompt = build_search_prompt(now_cst, watchlist, existing_titles, boards)
        payload = try_gemini_call(client, model_chain, search_prompt, use_search=True)

    # Tier 2 & Tier 3: Direct public RSS/API feeds (+ Gemini text-only curation or local scoring)
    if payload is None:
        print(f"[{run_id}] Falling back to direct public RSS/API feeds...")
        candidates = fetch_public_feeds(cutoff_cst)
        candidates_by_url = {c["url"].lower(): c for c in candidates if c.get("url")}
        fresh_candidates = [
            c for c in candidates
            if c["url"].lower() not in {u.lower() for u in existing_urls}
            and c["title"].lower() not in {t.lower() for t in existing_titles}
        ]
        if client and fresh_candidates:
            print(f"[{run_id}] Tier 2: Gemini text-only curation on {len(fresh_candidates)} fetched items...")
            curate_prompt = build_curate_prompt(now_cst, fresh_candidates, existing_titles)
            payload = try_gemini_call(client, model_chain, curate_prompt, use_search=False)
        if payload is None:
            print(f"[{run_id}] Tier 3: Local deterministic signal scoring on {len(fresh_candidates)} items...")
            payload = local_score_fallback(fresh_candidates, now_cst, watchlist)

    new_items = sanitize_items(
        payload.get("items", []),
        now_cst,
        cutoff_cst,
        existing_ids,
        existing_urls,
        set(existing_titles),
        watchlist,
        candidates_by_url=candidates_by_url,
    )
    summary = str(payload.get("summary") or "").strip() or f"本轮定时同步完成，新增 {len(new_items)} 条近 {max_days} 天有效动态。"
    new_high = [it for it in new_items if it["importance"] == "high"]

    print(f"[{run_id}] Collected {len(new_items)} new items ({len(new_high)} high).")

    if args.dry_run:
        print(json.dumps({"run_id": run_id, "summary": summary, "items": new_items}, ensure_ascii=False, indent=2))
        return 0

    # 1. Update data/latest.json (preserve previous items if this run yielded 0 new items)
    if new_items:
        latest_data = {
            "run_id": run_id,
            "generated_at": now_cst.isoformat(timespec="seconds"),
            "summary": summary,
            "stats": {
                "total_items": len(new_items),
                "important_items": len(new_high),
                "categories_checked": len(watchlist.get("categories", [])),
            },
            "items": new_items,
        }
        save_json(LATEST_PATH, latest_data)
    else:
        prev_latest = load_json(LATEST_PATH, {})
        prev_latest["generated_at"] = now_cst.isoformat(timespec="seconds")
        save_json(LATEST_PATH, prev_latest)

    # 2. Update data/recent.json (prepend if non-empty, prune > max_days)
    runs = list(recent.get("runs", []))
    if new_items:
        runs = [{"run_id": run_id, "generated_at": now_cst.isoformat(timespec="seconds"), "items": new_items}] + [
            r for r in runs if r.get("run_id") != run_id
        ]
    cleaned_runs = []
    for r in runs:
        kept = []
        for it in r.get("items", []):
            dt = parse_iso(it.get("published_at") or it.get("collected_at"))
            if dt is None or dt >= cutoff_cst:
                kept.append(it)
        if kept:
            cleaned_runs.append({"run_id": r["run_id"], "generated_at": r["generated_at"], "items": kept})

    recent["updated_at"] = now_cst.isoformat(timespec="seconds")
    recent["retention_hours"] = max_days * 24
    recent["runs"] = cleaned_runs
    save_json(RECENT_PATH, recent)

    # 3. Update data/archive.json & archive/important.md
    if new_high:
        arch_ids = {it["id"] for it in archive.get("items", [])}
        to_add = [it for it in new_high if it["id"] not in arch_ids]
        if to_add:
            archive["items"] = to_add + archive.get("items", [])
            archive["updated_at"] = now_cst.isoformat(timespec="seconds")
            archive["total_archived"] = len(archive["items"])
            save_json(ARCHIVE_PATH, archive)
            prepend_important_md(now_cst, to_add)

    # 4. Optional boards patch + 14-day Uma CN clairvoyance recalibration
    boards_dirty = False
    boards_patch = payload.get("boards_patch")
    if isinstance(boards_patch, dict) and boards is not None:
        for key in ("ai_pricing", "hardware_pricing", "gacha_banners", "cs_hub"):
            if key in boards_patch and isinstance(boards_patch[key], dict):
                boards[key] = boards_patch[key]
                boards_dirty = True
        if boards_dirty:
            boards["updated_at"] = now_cst.isoformat(timespec="seconds")

    if maybe_recalibrate_uma_clairvoyance(client, model_chain, now_cst, boards, force=args.recalibrate_uma):
        boards_dirty = True

    if boards_dirty and boards is not None:
        save_json(BOARDS_PATH, boards)

    print(f"[{run_id}] Sync files updated successfully.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
