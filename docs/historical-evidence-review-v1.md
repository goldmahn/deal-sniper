# Historical Evidence Review v1

Deterministic, read-only retrospective report over Deal Sniper observation history, baselines, and confidence-audit records.

## Purpose

Evaluate whether historical observations support **credible anomaly judgments** for human review.

## Non-goals

- Changing live Telegram behavior, alert thresholds, or validation rules
- Mutating baselines, watches, history, alert state, or health state
- Confirming retailer pricing mistakes
- Automatically recommending exact production threshold values

## Command

```bash
npm run report:historical-evidence -- [options]
```

### Options

| Option | Meaning |
|--------|---------|
| `--from <ISO\|YYYY-MM-DD>` | Inclusive lower bound on `checkedAt` |
| `--to <ISO\|YYYY-MM-DD>` | Inclusive upper bound on `checkedAt` |
| `--history <path>` | Explicit history JSONL (repeatable) |
| `--all-history` | All monthly `price-history-YYYY-MM.jsonl` files plus legacy `price-history.jsonl` if present |
| `--confidence-audit <path>` | Override `data/confidence-audit.jsonl` |
| `--baselines <path>` | Override `data/baselines.json` |
| `--product-baselines <path>` | Override `data/product-baselines.json` |
| `--products <path>` | Override `data/products.json` |
| `--output <path>` | Write report to this path (fails if the file already exists; refuses any path inside the repository `data/` tree, including nested paths such as `data/reports/out.md`) |
| `--include-generated-at` | Add a non-deterministic `generatedAt` header (omit for fixture-stable output) |
| `--help` | Show usage |

### Defaults

- History input: **latest** monthly file `data/price-history-YYYY-MM.jsonl` only (most homogeneous current-schema cohort)
- Legacy history is **not** included unless `--all-history` or `--history` requests it
- Report goes to **stdout**
- No report file is created unless `--output` is provided
- Never writes under `data/`

## Formulas

```
priceToBaselineRatio = price / baselineAverage
discountFromBaselinePercent = (1 - priceToBaselineRatio) * 100
```

`discountFromBaselinePercent = 55` means **55% below** the observation-time baseline, not “price is 55% of baseline” (`priceToBaselineRatio = 0.55`).

Scoring uses the **baselineAverage stored on each historical observation**. Current `baselines.json` / `product-baselines.json` are summarized for present-state hygiene only and are **never** joined retroactively onto old rows.

## Credibility gates

Primary “credible retrospective anomaly candidate” ranking requires at least:

- Valid positive price
- Valid positive observation-time `baselineAverage`
- `validationPassed === true` at the max-discount observation
- Not an impossible price, including:
  - non-finite or non-positive prices
  - positive prices below **$1** when the observation-time baseline is a strong sample (`marketSampleSize >= 10`) and `baselineAverage >= $50` (same numeric rule as the live confidence `impossible_price` safeguard in `src/impossible-price.js`)

Identity confidence, **watch-candidate** status (`isWatchCandidate`), and dedupe role are disclosed. `isWatchCandidate` is **not** alert eligibility; history rows do not persist alert-eligibility, so the report labels it `unknown` and only counts observed `alert=true` sends. Ranking is by **distinct product/watch groups**, not raw row spam.

Language used: **retrospective anomaly candidate — requires verification**. The report does not label confirmed retailer mistakes.

## Privacy / redaction

Default output omits full URLs, full titles, and full product keys. Correlation uses short stable ids and redacted key suffixes / title fragments.

## Schema compatibility

Rows are classified as:

- `legacy`
- `monthly-pre-identity`
- `modern-identity`

Malformed and blank JSONL lines are counted and skipped.

## Retrospective vs live alerts

This report does **not** re-run the live anomaly engine or Telegram pipeline. Live alert behavior remains unchanged. A credible retrospective candidate is evidence for review, not an automatic alert.

## Known limitations

See the report’s “Evidence limitations” section. Confidence-audit coverage that is limited to a single watch/day is explicitly called out as insufficient for general policy calibration.

## Policy conclusion

Default verdict: **No live policy change justified.** Humans review the surfaced observations; the tool does not edit production thresholds.
