# Future investigation: price history retention

**Status:** Not planned yet — revisit when total price history approaches **~1 GB**.

## Current behavior (as of Health System v2)

- `data/price-history-YYYY-MM.jsonl` is **append-only**; every listing from every scan is kept.
- Files rotate by **calendar month** only. Older monthly files are **not** deleted automatically.
- `baselines.json` / `product-baselines.json` use a **rolling window** (default 50 prices) for averages, but that does **not** trim the JSONL log.
- `lowestSeen` / `highestSeen` in baselines are all-time and independent of JSONL retention.

## Why it matters

At ~15-minute scan intervals, monthly JSONL can reach **~100+ MB**. Over a year, observation data can exceed **~1 GB** (plus logs, which also grow without automatic pruning).

Health and anomaly logic mostly care about **recent** scan windows; the full JSONL is mainly an audit trail and source for reports like `npm run report:nvme`.

## Questions to answer when revisiting

1. How much history is needed for anomaly detection, health audits, and NVMe reports?
2. Should old months be **archived**, **compressed**, or **deleted** after N months?
3. Should long-term storage keep **one row per product per day** instead of every listing every scan?
4. Should `lowestSeen` all-time lows be preserved separately before trimming history?

## Non-goals for a first pass

- Do not change scraping, validation, or alert behavior unless retention policy requires it.
- Do not commit observation data to git (already gitignored).
