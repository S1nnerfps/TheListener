#!/usr/bin/env python3
"""
The Listener - Cloud Scheduled Sync Script
Runs on GitHub Actions (or locally) using the official google-genai SDK
with Google Search grounding to collect, score, deduplicate, and archive
the last 5 days of intelligence across all configured watchlist categories.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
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
        return None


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


def build_prompt(
    now_cst: datetime,
    watchlist: dict[str, Any],
    existing_titles: list[str],
    boards: dict[str, Any] | None,
) -> str:
    cutoff_cst = now_cst - timedelta(days=watchlist.get("schedule", {}).get("max_age_days", 5))
    existing_sample = "\n".join(f"- {t}" for t in existing_titles[:40])
    cats_summary = json.dumps(watchlist.get("categories", []), ensure_ascii=False, indent=2)
    scoring = json.dumps(watchlist.get("signal_scoring", {}), ensure_ascii=False, indent=2)
    boards_hint = ""
    if boards:
        boards_hint = (
            f"\n当前 boards.json 更新时间：{boards.get('updated_at')}。"
            "若发现 AI API 定价、显卡/内存/SSD 现货价格区间、原神/绝区零/赛马娘简中服当前或下期卡池发生实质变动，"
            "请在返回 JSON 的 `boards_patch` 中给出需要更新的完整字段（否则设为 null）。\n"
        )

    return f"""你是 The Listener 自动化情报监听器。当前北京时间：{now_cst.isoformat(timespec="seconds")}。
严格时效窗口：仅采集发布时间在 **{cutoff_cst.strftime("%Y-%m-%d %H:%M")} (+08:00)** 之后（近 5 天内）的真实、最新信息。

请使用 Google Search 检索下方 4 大领域及其全部子板块的最新动态，覆盖官方渠道、知名爆料人（如 KRL、OverDrive、Gabe Follower、ThourCS、kopite7kimi、HomDGCat 等）以及高热度社区私人帖。

### 监听大类与子板块
{cats_summary}

### 多维信号筛选算法与防假料护栏
{scoring}

### 已收录的近期标题（请勿重复收录相同事件，除非有实质性新进展）
{existing_sample or "（暂无）"}
{boards_hint}
### 输出要求
请只返回一个合法的 JSON 对象（不要输出多余解释），格式如下：
{{
  "summary": "2-3 句精炼中文总结本轮新发现（若无重大新增也请简要说明各板块近况）。",
  "items": [
    {{
      "id": "unique-kebab-id-with-date",
      "title": "精炼中文标题（未官宣爆料必须以【爆料】开头）",
      "summary": "1-3 句精炼中文摘要，直击核心事实、数据或热度背景。",
      "why_it_matters": "仅 importance 为 high 时必填，一句话点明关键影响或行动建议；medium 填空字符串。",
      "category_id": "ai | cs-valve | gacha | hardware",
      "category_name": "AI 前沿 | CS & V社 | 二游情报 | 硬件行情",
      "subcategory_id": "对应 watchlist 中的 subcategory.id",
      "subcategory_name": "对应子界面名称",
      "source_name": "来源渠道或爆料人名称（如 KRL (X) / HLTV / OpenAI）",
      "source_tier": "official | tier1_insider | media | community_hot | rumor",
      "signal_score": 78,
      "confidence": "confirmed | likely | unconfirmed",
      "url": "每条使用尽量独立的真实来源 URL",
      "published_at": "ISO-8601 发布时间（带 +08:00 时区，必须晚于 {cutoff_cst.strftime('%Y-%m-%d')}）",
      "importance": "high | medium",
      "tags": ["标签1", "标签2", "标签3"]
    }}
  ],
  "boards_patch": null
}}

要求：
1. 只收录 signal_score >= 55 且确实在近 5 天内的新增有效条目（建议 3–10 条高质量增量，宁缺毋滥）。
2. 非官方来源（tier1_insider / community_hot）若评为 high，必须具备硬证据或双源印证，标题注明【爆料】且 confidence 为 likely 或 unconfirmed。
3. 严禁编造不存在的新闻、价格或卡池日期。
"""


def sanitize_items(
    raw_items: list[dict[str, Any]],
    now_cst: datetime,
    cutoff_cst: datetime,
    existing_ids: set[str],
    existing_titles: set[str],
    watchlist: dict[str, Any],
) -> list[dict[str, Any]]:
    valid_cats = {c["id"]: c for c in watchlist.get("categories", [])}
    valid_subs = {
        s["id"]: (c["id"], c["name"], s["name"])
        for c in watchlist.get("categories", [])
        for s in c.get("subcategories", [])
    }

    cleaned: list[dict[str, Any]] = []
    seen_ids = set(existing_ids)
    seen_titles = {t.strip().lower() for t in existing_titles}

    for it in raw_items:
        if not isinstance(it, dict):
            continue
        title = str(it.get("title") or "").strip()
        item_id = str(it.get("id") or "").strip()
        if not title or not item_id:
            continue
        if item_id in seen_ids or title.lower() in seen_titles:
            continue

        pub_dt = parse_iso(it.get("published_at"))
        if pub_dt is None or pub_dt < cutoff_cst or pub_dt > now_cst + timedelta(hours=12):
            continue

        score = it.get("signal_score")
        try:
            score_int = max(0, min(100, int(round(float(score)))))
        except (TypeError, ValueError):
            score_int = 75 if it.get("importance") == "high" else 62
        if score_int < 55:
            continue

        sub_id = str(it.get("subcategory_id") or "").strip()
        cat_id = str(it.get("category_id") or "").strip()
        if sub_id in valid_subs:
            cat_id, cat_name, sub_name = valid_subs[sub_id]
        elif cat_id in valid_cats:
            cat_name = valid_cats[cat_id]["name"]
            sub_name = str(it.get("subcategory_name") or "")
        else:
            continue

        tier = str(it.get("source_tier") or "media").strip()
        if tier not in {"official", "tier1_insider", "media", "community_hot", "rumor"}:
            tier = "media"

        confidence = str(it.get("confidence") or ("confirmed" if tier == "official" else "likely")).strip()
        if confidence not in {"confirmed", "likely", "unconfirmed"}:
            confidence = "likely"

        importance = "high" if score_int >= 75 else "medium"
        if tier in {"community_hot", "rumor"} and confidence == "unconfirmed" and importance == "high":
            importance = "medium"

        why = str(it.get("why_it_matters") or "").strip()
        if importance == "high" and not why:
            why = "高信号分核心动态，建议重点关注后续进展。"
        if importance != "high":
            why = ""

        cleaned.append(
            {
                "id": item_id,
                "title": title,
                "summary": str(it.get("summary") or "").strip(),
                "why_it_matters": why,
                "category_id": cat_id,
                "category_name": cat_name,
                "subcategory_id": sub_id,
                "subcategory_name": sub_name,
                "source_name": str(it.get("source_name") or "网络检索").strip(),
                "source_tier": tier,
                "signal_score": score_int,
                "confidence": confidence,
                "url": str(it.get("url") or "").strip(),
                "published_at": pub_dt.isoformat(timespec="seconds"),
                "collected_at": now_cst.isoformat(timespec="seconds"),
                "importance": importance,
                "tags": [str(t).strip() for t in (it.get("tags") or []) if str(t).strip()][:6],
            }
        )
        seen_ids.add(item_id)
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


def main() -> int:
    parser = argparse.ArgumentParser(description="Run The Listener cloud sync.")
    parser.add_argument("--dry-run", action="store_true", help="Fetch and validate without writing files.")
    args = parser.parse_args()

    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not api_key:
        print("ERROR: GEMINI_API_KEY environment variable is not set.", file=sys.stderr)
        return 1

    model = os.environ.get("GEMINI_MODEL", "gemini-4-hydrogen")
    now_cst = datetime.now(CST)
    run_id = now_cst.strftime("%Y-%m-%dT%H-%M")

    watchlist = load_json(WATCHLIST_PATH, {})
    recent = load_json(RECENT_PATH, {"updated_at": "", "retention_hours": 120, "runs": []})
    archive = load_json(ARCHIVE_PATH, {"updated_at": "", "total_archived": 0, "items": []})
    boards = load_json(BOARDS_PATH, None)

    max_days = int(watchlist.get("schedule", {}).get("max_age_days", 5))
    cutoff_cst = now_cst - timedelta(days=max_days)

    existing_ids: set[str] = set()
    existing_titles: list[str] = []
    for run in recent.get("runs", []):
        for it in run.get("items", []):
            if it.get("id"):
                existing_ids.add(it["id"])
            if it.get("title"):
                existing_titles.append(it["title"])
    for it in archive.get("items", []):
        if it.get("id"):
            existing_ids.add(it["id"])

    prompt = build_prompt(now_cst, watchlist, existing_titles, boards)

    client = genai.Client(api_key=api_key)
    print(f"[{run_id}] Calling Gemini Interactions API ({model}) with Google Search grounding...")
    interaction = client.interactions.create(
        model=model,
        input=prompt,
        tools=[{"type": "google_search"}],
        store=False,
    )

    payload = extract_json_payload(interaction.output_text or "")
    new_items = sanitize_items(
        payload.get("items", []),
        now_cst,
        cutoff_cst,
        existing_ids,
        set(existing_titles),
        watchlist,
    )
    summary = str(payload.get("summary") or "").strip() or f"本轮定时同步完成，新增 {len(new_items)} 条近 {max_days} 天有效动态。"
    new_high = [it for it in new_items if it["importance"] == "high"]

    print(f"[{run_id}] Collected {len(new_items)} new items ({len(new_high)} high).")

    if args.dry_run:
        print(json.dumps({"run_id": run_id, "summary": summary, "items": new_items}, ensure_ascii=False, indent=2))
        return 0

    # 1. Update data/latest.json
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

    # 4. Optional boards patch
    boards_patch = payload.get("boards_patch")
    if isinstance(boards_patch, dict) and boards is not None:
        for key in ("ai_pricing", "hardware_pricing", "gacha_banners"):
            if key in boards_patch and isinstance(boards_patch[key], dict):
                boards[key] = boards_patch[key]
        boards["updated_at"] = now_cst.isoformat(timespec="seconds")
        save_json(BOARDS_PATH, boards)

    print(f"[{run_id}] Sync files updated successfully.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
