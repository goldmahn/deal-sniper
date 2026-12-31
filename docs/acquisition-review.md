# Acquisition review · 2026-12-30

Decision: keep scheduled acquisition off. No new retailer was contacted by the scanner. The November log records zero cards for nine watches and cannot distinguish a challenge, markup change or empty inventory. No evidence here establishes a current retailer block.

## How often could a short price change have been seen?

Run `node scripts/acquisition-coverage.js 2026-09` against an existing log/history pair. It needs no credentials, does no networking and prints aggregate results. Repeat for 2026-07 and 2026-08.

| Month | Rows | Completed scans | Five-minute exposure at every scan start | Median Newegg RTX 5070 Ti key |
|---|---:|---:|---:|---:|
| July | 291,360 | 2,977 | 33.35% | 17.21% |
| August | 291,460 | 2,977 | 33.34% | 15.89% |
| September 1–21 | 183,946 | 1,808 | 30.30% | 13.38% |

All rows matched completed windows. September had 1,793 usable scans for that watch, 19 observed keys and 30.02% exposure for its most sampled key. The adapter considers the first ten cards. Ranking, inventory turnover and validation all affect observations. CDW recorded usable rows in 1,715 September scans, even though the log also contains 86 unknown-store errors.

For each key use the earliest validated positive price per completed scan. Measure the union of five-minute intervals preceding those samples, clipped to the period from first scan start to last scan end. Divide by that period and take the median across observed keys per watch. Assume an event starts uniformly and the key is available throughout. New and discontinued items can depress that estimate. Never-seen products and entirely absent watches are excluded. Results measure sampling opportunity only. They cannot establish how many errors occurred or whether a buyer could check out.

## Source decisions

- [Newegg §2](https://kb.newegg.com/knowledge-base/policy-agreement) prohibits automated site access and scraping. Keep the browser adapter offline. [Affiliate RSS](https://promotions.newegg.com/affiliate_program/affiliate.html) is a lead pending eligibility, terms, coverage and freshness checks.
- [CDW](https://www.cdw.com/content/cdw/en/terms-conditions/site-use.html) and [Connection](https://www.connection.com/ipa/content/about/legal/termsconditionsuse) require prior written permission for automated monitoring. No authorization established. CDW is still configured in development. Do not start the development watcher. Connection remains an experiment.
- [Best Buy Products](https://developer.bestbuy.com/apis) provides near-real-time price information and availability. [Standard terms](https://developer.bestbuy.com/legal) restrict temporary caching to display performance for at most 72 hours. Do not feed this into persistent history, baselines, logs or Telegram without resolving permissions. Attribute and preserve links. No key or agreement obtained.
- [eBay Buy](https://developer.ebay.com/api-docs/buy/static/buy-requirements.html) requires separate production review. Marketplace seller, condition and shipping complicate matching. Search discovery stays separate, with independent verification required.

## Proposed authorized trial

First clarify permissions through [developer support](https://developer.bestbuy.com/contact-us). Ask whether private monitoring, direct product links in personal Telegram alerts, SKU watch lists, price/availability history, derived baselines and audit records are allowed, for how long and under which agreement. Ask separately about transient comparison to user-defined targets without storing responses. Do not enroll or send without approval.

If approved, use one fixed cohort of 20 current new graphics card SKUs. Compare two-minute batched SKU reads with slower category discovery. One request per two minutes costs 720 calls/day before retries, pagination, discovery and verification. [Documentation](https://bestbuyapis.github.io/api-documentation/) covers multiple SKUs, pagination up to 100 and itemUpdateDate deltas. Treat deltas as current snapshots. A short-lived change can revert between polls. Stop on access denial, honor throttling and cap retries.

Use an isolated process with no trusted writes, browser fallback or notification credentials. Measure per-key exposure, longest gap, missing keys, latency, stock/fulfillment completeness and discrepancies on an independent authorized recheck. Synthetic controls should reject unavailable SKU 6494638 as described in the field note, mismatched variants, open-box and stale prices. Keep clearance separate. Proposed gate: at least 95% five-minute exposure for each continuously listed test SKU over 24 hours, zero false promotions and explicit source rights. A pass justifies a longer trial only.
