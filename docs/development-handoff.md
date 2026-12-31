# Development handoff · 2026-12-30

## Shelved · 2026-12-30

This decision supersedes the next steps below. No work, scheduled checks, outreach, enrollment or deployment is pending. Keep the watcher disabled unless the owner explicitly reopens the project.

PCTechSniper already covers much of the comparison work. If it adds suitable personal alerts, it may meet most of the original need. Reliable, authorized access to short-lived pricing anomalies remains unresolved. The affiliate review found no guaranteed 15-minute freshness. Newegg advertises multiple daily catalog updates via Rakuten. Best Buy's [publisher terms](https://www.bestbuy.com/site/best-buy-affiliate-program/affiliate-terms-and-conditions/pcmcat748302046001.c?id=pcmcat748302046001) include reporting obligations for errors. No affiliate program was joined.

The last code checkpoint is 17e5a4f on development/continuity-20261230. All 392 offline tests passed. Master is older. The separate runtime remains on dc7e60a with its own local watch configuration. Credentials, profiles, operational history and runtime overrides are outside the GitHub source backup.

If reopened, first compare existing notification services against the need for rare, verified alerts. Review [acquisition findings](acquisition-review.md) and current permissions before any live work. Retain the 15-minute starting interval unless evidence justifies a change.

Resume on development/continuity-20261230. The combined development tree joins the preserved checkpoint ed5ad3e (including baseline reconstruction 06942da), master e5ac43a (quiet notifications and Newegg diagnostics) and streaming history 4f2dfc4. Historical branches remain available. No deployment or default branch update.

## Offline regression

Node 26.0.0, clean exports with local dependencies, no .env, isolated logs and temporary data. Ran node scripts/run-tests.js with Node network permission withheld.

| Revision | Passed |
| --- | ---: |
| 06942da | 331 |
| ed5ad3e | 357 |
| e5ac43a | 336 |
| 4f2dfc4 | 322 |
| Combined before integration test | 387 |
| Combined with integration test | 388 |

No failures or skips. The new stream-quiet integration test simulates nine empty watches over three completed scans. The warning escalates on the second scan and persisted quiet mode prevents a duplicate on the third. Delivery is stubbed. Deal alert state stays separate.

A local September replay compared ed5ad3e and the combined tree with the same 183,946 observations, baselines, watches, 2,000-line log tail and fixed time. All existing report fields matched exactly, including WARNING and 11 historical baseline contamination flags. Only historyEvidenceStats was added. One run measured peak RSS of 1,033 versus 112 MiB. This measures report generation only.

## Next decisions

Keep runtime dc7e60a and its separate watch configuration intact. The last observed scan returned zero listings on nine watches. Development has nine Newegg watches plus a CDW watch routed through the ordinary pipeline. Decide CDW eligibility before deployment. Connection remains experimental. Review Newegg diagnostics and authorized acquisition options before any restart. Offline tests establish neither current access nor purchasability. Keep search-assisted discovery in research. Never feed unverified offers into alerts or baselines.

## Acquisition review · 2026-12-30

Read [the source review and offline coverage audit](acquisition-review.md) before live work. No current storefront adapter is cleared for scheduled collection. The development configuration still contains CDW and Newegg. Keep both offline. Next decision is permission for the proposed Best Buy trial.
