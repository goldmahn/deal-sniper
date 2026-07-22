# Streaming Health History Analysis v1

## Purpose

Replace the live health path’s full-month price-history materialization with a **sync, chunked streaming aggregator** that preserves health conclusions while bounding retained memory.

## Why the old path was expensive

`loadPriceHistoryRows` performed:

1. `readFileSync` of the entire monthly JSONL (July ≈ 182 MB and growing)
2. `.split("\n")` across the whole string
3. `JSON.parse` of every line into one array

That array was then held for watch-batch and data-health analysis after each scan, correlating with **~1 GB class transient Node RSS** even after Chromium exited.

## New behavior

Production `buildHealthReport` calls `collectHealthHistoryEvidenceSync`:

```text
JSONL stream (64 KiB chunks)
  → parse one line
  → update bounded counters / samples
  → discard raw row (except latest-batch minimal fields)
  → produce watch/data health inputs
```

Retained state scales with:

- Scan windows from the recent log tail (or distinct `checkedAt` batch keys for counters)
- Distinct product keys (last sample only: title, watchName, productKey)
- Latest batch listings only (≈ one scan’s worth)
- Fixed watch count

It does **not** retain all historical row objects.

## Semantics preserved

- Current calendar month file only (`price-history-YYYY-MM.jsonl`)
- Watch batch history: last **8** batches (scan windows when log events exist)
- Data health: lowestSeen pollution, polluted product baselines, rejection spikes, product-key quality
- Current-title revalidation where watches have requirements
- Missing/empty file → empty evidence (same as `[]` before)

## Intentional difference

| Case | Legacy loader | Streaming health |
|------|---------------|------------------|
| Blank / malformed JSONL lines | `JSON.parse` **throws** (aborts health) | **Counted and skipped**; health continues |

This is deliberate so a single bad line cannot wedge the watcher health tick. Equivalence tests cover well-formed fixtures; the oracle helper `loadPriceHistoryRows` retains throw behavior for comparison only and is **not** on the live path.

## Privacy

Aggregation does not log full titles, URLs, product keys, raw rows, or credentials. Issue details may still include sample titles/productKeys where existing health output already did—this PR does not broaden that surface.

## Memory scaling (synthetic)

Fabricated fixtures with fixed watch count and controlled distinct product keys show retained latest-batch rows and product samples stay bounded as total rows grow. Manual `/usr/bin/time -l` ceilings are documented in the PR validation notes; committed tests assert **cardinality bounds and equivalence**, not brittle macOS RSS.

## Non-goals

- No alert-policy / threshold changes
- No baseline repair
- No browser lifecycle rewrite
- No log rotation
- No deployment / LaunchAgent restart
- Unrelated to draft Dry-Run Baseline Reconstruction (PR #3)

## Relationship to monthly growth

As monthly JSONL grows, streaming cost is primarily **CPU/IO to scan the file**, not an ever-larger retained heap of parsed rows. Distinct product cardinality still drives sample-map size.
