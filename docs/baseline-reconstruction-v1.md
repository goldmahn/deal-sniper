# Dry-Run Baseline Reconstruction v1

Deterministic, privacy-safe, read-only reconstruction of Deal Sniper watch and product baselines by replaying historical observations under **current** validation policy, then comparing to stored runtime baselines and re-ranking retrospective anomaly candidates.

## Purpose

Answer:

1. What would current watch and product baselines contain if history were replayed under today’s validation?
2. How do reconstructed baselines differ from stored runtime baselines?
3. Which observations caused or sustained pollution?
4. Which retrospective anomaly candidates remain, disappear, or materially change after reconstruction?
5. Can the design accommodate future retailers without altering Newegg-only results implicitly?

## Non-goals

- Repairing or writing baselines
- Changing live alert behavior, Telegram, health policy, or scraping
- Adding production retailers
- Exact historical validator replay
- Confirming retailer pricing mistakes
- Recommending exact live alert thresholds

## Command

```bash
npm run report:baseline-reconstruction -- [options]
```

### Options

| Option | Meaning |
|--------|---------|
| `--from <ISO\|YYYY-MM-DD>` | Inclusive lower bound on `checkedAt` |
| `--to <ISO\|YYYY-MM-DD>` | Inclusive upper bound on `checkedAt` |
| `--history <path>` | Explicit history JSONL (repeatable) |
| `--all-history` | All monthly files plus legacy if present |
| `--baselines <path>` | Override `data/baselines.json` |
| `--product-baselines <path>` | Override `data/product-baselines.json` |
| `--products <path>` | Override `data/products.json` (current watch config for revalidation) |
| `--output <path>` | Write report (fails if exists; refuses any path under repo `data/`) |
| `--include-generated-at` | Add non-deterministic `generatedAt` |
| `--help` | Show usage |

### Defaults

- Latest monthly history file only
- Current-policy replay + stored-state comparison
- Read current stored watch/product baselines for comparison
- Report to stdout
- No file creation unless `--output` is explicit
- Refuse overwrite; reject every output path inside `data/`
- No network access; no runtime writes

## Current-policy replay

Reconstruction revalidates historical titles with the **current** watch requirements and `validateListingTitle` implementation, then reproduces production-compatible contributor selection and baseline updates in memory.

### Why exact historical replay is unavailable

- Historical validator versions were not persisted
- Durable scan IDs were not persisted
- Scan boundaries require a disclosed heuristic
- Original dedupe ordering may not be perfectly recoverable
- Stored historical `baselineAverage` is **post-update** and must not be treated as the pre-alert baseline

No misleading `exact` mode is offered.

## Scan-grouping heuristic

Contiguous-row grouping:

1. Preserve JSONL file order
2. Group only contiguous rows sharing retailer and watch
3. Split when retailer or watch changes
4. Split when the timestamp gap exceeds `SCAN_CONTIGUOUS_GAP_MS` (1000ms)
5. Merge millisecond-scale 1+9 splits when rows remain contiguous and same retailer/watch
6. Never merge across the normal 15-minute poll interval

Ambiguous/low-confidence groups are counted and disclosed.

## Production-compatible baseline semantics

Uses pure `computeUpdatedBaseline`:

- Rolling window measured in price observations (`BASELINE_WINDOW_SIZE`, default 50)
- Average rounded to 2 decimals
- `marketSampleSize` equals reconstructed window length
- `lowestSeen` / `highestSeen` are all-time across accepted replay inputs
- Finite zero/negative prices are accepted honestly (matching production kernel); reconstruction may attribute them as pollution but does not “fix” the live path
- No disk writes

### Watch scope

`retailer + watch`. Contributors are current-validation-passing, reconstructed-deduped listings.

### Product scope

`retailer + product key` (not watch-scoped). Any non-null product key qualifies. Cross-watch observations may share a key within one retailer. No cross-retailer pooling.

## Pre-update vs stored post-update

For each reconstructed scan, candidate ranking uses the **in-memory baseline state before** that scan’s contributors are applied. That snapshot is the only reconstructed baseline eligible for retrospective pre-alert comparison.

Stored row `baselineAverage` may appear only as a post-update historical artifact.

## Retailer isolation

v1 implements **no** cross-retailer policy. Synthetic second-retailer fixtures prove Newegg reconstructed baselines and Newegg candidate rankings are unchanged when another retailer’s rows are added. No production retailer adapter is added.

## Privacy

Default output omits full URLs, full titles, raw product keys, raw item IDs, credentials, and complete source rows. Uses Historical Evidence Review redaction helpers.

## Non-mutation

History, watch baselines, product baselines, products, alert/health state, and operational logs are not modified. No writes under `data/`. No Telegram. No LaunchAgent restart.

## Relationship to Historical Evidence Review

Historical Evidence Review scores observation-time stored baselines. This tool reconstructs pre-update baselines under current policy and compares to stored state. Both are read-only diagnostic sidecars.

## Future repair

Baseline repair, if ever warranted, remains a **separate** explicit operation. This report’s default policy conclusion is:

> No live baseline or alert-policy change performed or justified automatically.

## Limitations

See the report’s Limitations section. Approximate scan grouping, file-order dedupe ties, missing historical validator versions, and incomplete alert-model fields are disclosed on every run.
