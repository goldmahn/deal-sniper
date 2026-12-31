# Category Audit v1 — Read-Only Report

**Date:** 2026-08-31  
**Scope:** All watches in `data/products.json`  
**Constraint:** Analysis only — no config, code, or baseline mutations in this phase.

---

## Purpose

Evaluate whether each watch represents **one coherent market segment** for Deal Sniper's learned-baseline anomaly detection. A watch that mixes incompatible products (16GB and 64GB RAM in one baseline, GPUs and prebuilt PCs, etc.) produces unreliable "normal" prices and weak or false anomaly signals.

## Non-goals

- Changing `products.json`, validation code, scrape depth, or baselines
- Adding retailers or new product categories beyond what exists today
- Confirming retailer pricing errors or cross-store arbitrage

---

## Methodology

Evidence drawn from:

| Source | What we looked at |
|--------|-------------------|
| `data/products.json` | Watch definitions, URLs, `requirements` |
| `data/baselines.json` | Rolling averages, min/max, sample windows (as of 2026-08-31T01:05Z) |
| `data/price-history-2026-08.jsonl` | Tail sample (~8k recent rows): valid/invalid counts, price spread, candidates |
| Live scan context | `npm start` (2026-08-31), `npm run status`, watch mode logs |

**Health note:** `npm run status` currently crashes on the 245MB August history file (`ERR_STRING_TOO_LONG`) — unrelated to category quality, but limits automated status review until fixed.

---

## Executive summary

| Verdict | Count | Watches |
|---------|-------|---------|
| **KEEP** | 4 | RTX 5070 Ti Newegg, RTX 5080 Newegg, DDR5 32GB Test, DDR5 64GB Test |
| **TUNE** | 4 | 2TB/4TB/8TB NVMe Newegg, CDW RTX 5070 Ti |
| **SPLIT** | 2 | DDR4 Desktop RAM Category, DDR5 Desktop RAM Category |
| **RETIRE** | 3 | DDR4 64GB Test (after split), plus both test watches once segment categories exist |

**Bottom line:** GPU categories on Newegg are in good shape. RAM "desktop category" watches are the biggest baseline pollution problem. NVMe categories work reasonably but have title-matching edge cases. CDW 5070 Ti works but prebuilts are inflating its young baseline.

---

## Per-watch audit

### RAM — Newegg

#### `DDR5 32GB Newegg Test` — **KEEP** (then **RETIRE** after segment category exists)

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=DDR5+32GB+6000` |
| Filters | DDR5, 32GB, 2x16 layout, laptop/server excludes |

**Evidence**

- Baseline: avg **$554.59**, low $369.99, high $999.99, n=50
- Recent valid price spread: **2.47×** (min $404.99 → max $999.99) — reasonable for 32GB DDR5 kits at different speeds/brands
- Latest candidate: **$404.99** Patriot 32GB DDR5-6000 2×16 — on-segment
- 220 valid / 0 invalid in recent tail

**Verdict:** Well-defined segment. Redundant once a `DDR5 32GB Desktop RAM Newegg Category` watch exists with equivalent requirements.

---

#### `DDR5 64GB Newegg Test` — **KEEP** (then **RETIRE** after segment category exists)

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=DDR5+64GB+6000` |
| Filters | DDR5, 64GB, 2x32 or 4x16 layouts |

**Evidence**

- Baseline: avg **$1,263.29**, low $735.99, high $1,999.99, n=50
- Recent spread: **2.30×** — normal for 64GB kits
- Latest candidate: **$869.99** Team Group 64GB 2×32 DDR5-6000
- 190 valid / 30 invalid (layout rejections — working as intended)

**Verdict:** Well-defined. Same redundancy note as 32GB test.

---

#### `DDR5 Desktop RAM Newegg Category` — **SPLIT**

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=DDR5+desktop+memory` |
| Filters | DDR5 generation only — **no capacity or kit layout** |

**Evidence**

- Baseline: avg **$479.01**, low **$116**, high **$1,999.99**, n=50 — classic mixed-segment signature
- Recent valid spread: **3.68×** (min $249.99 → max $919.99)
- Latest candidate: **$249.99** — G.SKILL **16GB** Ripjaws M5 Neo (not desktop-capacity segment; wrong capacity band entirely)
- Valid samples include $404 32GB kits and $919+ 64GB-class listings in the same watch

**Problem:** One baseline is learning "DDR5 desktop RAM" as a blend of 16GB, 32GB, and 64GB kits. A 64GB kit at $900 can look normal while a 32GB kit at $400 looks like a massive anomaly — or vice versa — depending on what dominated recent scans.

**Verdict:** Split into capacity-segment watches (recommended: 32GB and 64GB at minimum; optionally 16GB if you want that band).

---

#### `DDR4 Desktop RAM Newegg Category` — **SPLIT**

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=DDR4+desktop+memory` |
| Filters | DDR4 generation only — **no capacity** |

**Evidence**

- Baseline: avg **$204.79**, low **$52.99**, high $573.26, n=50
- Recent spread: **2.17×** within tail but across incompatible SKUs
- Latest candidate: **$119.99** — G.SKILL **16GB** (2×8GB) Ripjaws V
- 154 valid / **66 invalid** — search also returns DDR5 listings (rejected correctly, but noisy URL)
- Valid samples mix $119 16GB, $249–259 32GB kits

**Problem:** Same as DDR5 category — capacity mixing destroys anomaly meaning.

**Verdict:** Split into capacity segments (recommended: 32GB and 64GB; 16GB optional).

---

#### `DDR4 64GB Newegg Test` — **RETIRE** (after split)

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=DDR4+64GB+3600` |
| Filters | DDR4, 64GB, 2x32 only |

**Evidence**

- Baseline: avg **$682.80**, low $426.78, high $1,034.99 — tighter than broad category
- Latest candidate: **$446.18** A-Tech 64GB 2×32 — on-segment
- Some **USED** listings passing validation (title contains "USED - VERY GOOD" but exclude list has "Used" — word-boundary issue worth fixing in Phase B)

**Verdict:** Good segment definition, but overlaps with a future `DDR4 64GB Desktop RAM Category`. Retire after that category watch exists; optionally tighten Used/refurb excludes.

---

### GPU — Newegg

#### `RTX 5070 Ti Newegg Category` — **KEEP**

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=RTX+5070+Ti+graphics+card` |
| Filters | mustInclude RTX + 5070 Ti; laptop/prebuilt/accessory excludes |

**Evidence**

- Baseline: avg **$1,226.99**, low $949.99, high $1,699, n=50
- Recent spread: **1.22×** — tight, healthy GPU market
- Latest candidate: **$1,149.99** MSI FRIEREN EDITION 5070 Ti
- **220 valid / 0 invalid** in recent tail — filters working well

**Verdict:** Model category watch done right. No structural change needed.

---

#### `RTX 5080 Newegg Category` — **KEEP**

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=RTX+5080+graphics+card` |
| Filters | mustInclude RTX + 5080; same excludes as 5070 Ti |

**Evidence**

- Baseline: avg **$1,827.99**, low $1,249.99, high $2,399.99, n=50
- Recent spread: **1.36×**
- Latest candidate: **$1,579.99** MSI SHADOW 5080
- **220 valid / 0 invalid**

**Verdict:** Keep as-is.

---

### GPU — CDW

#### `RTX 5070 Ti CDW Category` — **TUNE**

| Field | Value |
|-------|-------|
| URL | `https://www.cdw.com/search/?key=RTX+5070+Ti` |
| Filters | Same mustInclude/excludes as Newegg |

**Evidence**

- Baseline: avg **$1,876.59**, low $1,113.99, high **$3,585.99**, n=**10** (young watch)
- Baseline window includes **$3,362** and **$3,585.99** — prebuilt/system prices, not standalone GPUs
- Recent valid spread: **3.22×** — too wide for a GPU-only segment
- Latest candidate: **$1,113.99** MSI Shadow 3X OC — good GPU row
- Valid samples include $1,345–$1,404 GPUs **and** system prices that passed validation
- Invalid samples: `"Gaming PC"` caught; `"Gaming Desktop Computer"`, `"Pro Desktop"` **not** caught

**Problem:** Exclude terms tuned for Newegg title patterns miss CDW system wording. Small sample size means each leaked prebuilt moves the average sharply.

**Verdict:** Keep watch; tune `excludeTerms` for CDW title vocabulary. Do **not** split — segment is correct, filters are incomplete.

**Recommended excludes to add (Phase B):**

- `Gaming Desktop`
- `Desktop Computer`
- `Pro Desktop`
- `Aegis`
- `Legion`
- `Nitro`
- `Workstation PC` (optional — may exclude legitimate GPU titles; verify)

---

### NVMe SSD — Newegg

#### `2TB NVMe SSD Newegg Category` — **TUNE**

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=2TB+NVMe+SSD` |
| Filters | 2TB capacity class, mustInclude NVMe |

**Evidence**

- Baseline: avg **$304.98**, low $224.79, high $759.99, n=50
- Recent: **124 valid / 74 invalid** — high rejection rate
- Top rejection: `missing required term: NVMe` on drives titled "PCIe 5.0x4 M.2 2280" without literal "NVMe"
- Latest candidate: **$238.99** KingSpec 2TB (title includes NVMe)
- Recent valid spread: **1.88×** — acceptable

**Verdict:** Segment is correct. Consider relaxing NVMe detection (config or small validation change) to accept PCIe M.2 internal SSD titles. Optional: add `Laptop` to excludes — one candidate title mentions "Laptop & Desktop."

---

#### `4TB NVMe SSD Newegg Category` — **TUNE**

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=4TB+NVMe+SSD` |
| Filters | 4TB capacity class, mustInclude NVMe |

**Evidence**

- Baseline: avg **$537.92**, low $405.99, high **$2,160.75** (historical outlier in all-time high)
- Recent valid spread: **1.36×** ($470–$639.99) — current behavior healthy
- 176 valid / 44 invalid — wrong capacity (8TB in 4TB search) rejected correctly
- Some rejections: `missing required term: NVMe` on PCIe 5.0 drives

**Verdict:** Keep segment. Minor NVMe title rule tuning. Historical high $2,160 may be legacy pollution in all-time stats; rolling window looks sane.

---

#### `8TB NVMe SSD Newegg Category` — **TUNE** (light)

| Field | Value |
|-------|-------|
| URL | `…/p/pl?d=8TB+NVMe+SSD` |
| Filters | 8TB capacity class, mustInclude NVMe |

**Evidence**

- Baseline: avg **$1,575.85**, low $910.95, high **$4,272.18** (all-time)
- Recent valid spread: **2.18×** ($1,009–$2,199) — wider but plausible for 8TB Gen4/Gen5 mix
- Latest candidate: **$1,009.99** Team Group 8TB Gen5
- 199 valid / 21 invalid — capacity filter working

**Verdict:** Keep. Monitor spread; 8TB market naturally varies by Gen4 vs Gen5. Optional NVMe title relaxation same as 2TB/4TB.

---

## Overlap matrix

| Segment | Test watch | Category watch | Conflict |
|---------|------------|----------------|----------|
| DDR5 32GB desktop | DDR5 32GB Test | DDR5 Desktop Category | Test is precise; category dilutes baseline |
| DDR5 64GB desktop | DDR5 64GB Test | DDR5 Desktop Category | Same |
| DDR4 64GB desktop | DDR4 64GB Test | DDR4 Desktop Category | Test is precise; category dilutes baseline |
| RTX 5070 Ti GPU | — | Newegg + CDW Category | No test overlap — good |
| RTX 5080 GPU | — | Newegg Category | Clean |
| NVMe 2/4/8TB | — | Per-capacity categories | Clean segmentation by design |

**Recommendation:** Test watches become redundant once capacity-segment **category** watches exist with the same `requirements`. Running both duplicates scrape work and splits history across two baseline keys for the same segment.

---

## Scrape configuration (context for Phase B+)

Not changed in Phase A, but relevant to category effectiveness:

| Limitation | Current | Impact |
|------------|---------|--------|
| Newegg result cap | Top **10** `.item-cell` rows | Candidate is cheapest among 10, not full search |
| Price sort | **Not** set in URLs | Results may be relevance-ordered; cheapest valid listing may be off-page |
| CDW result cap | Top **15** rows | Slightly better coverage |
| Pagination | None | Page 2+ invisible |

Category definitions should be fixed **before** deeper scraping — otherwise pagination amplifies any filter leaks.

---

## Proposed target watch list (Phase B preview)

For review only — **not applied in Phase A**.

### Retire (3)

| Watch | Reason |
|-------|--------|
| `DDR5 32GB Newegg Test` | Replaced by segment category |
| `DDR5 64GB Newegg Test` | Replaced by segment category |
| `DDR4 64GB Newegg Test` | Replaced by segment category |

### Split → replace (2 → 4–6)

| Retire | Replace with |
|--------|--------------|
| `DDR5 Desktop RAM Newegg Category` | `DDR5 32GB Desktop RAM Newegg Category`, `DDR5 64GB Desktop RAM Newegg Category` (+ optional 16GB) |
| `DDR4 Desktop RAM Newegg Category` | `DDR4 32GB Desktop RAM Newegg Category`, `DDR4 64GB Desktop RAM Newegg Category` (+ optional 16GB) |

**Example segment requirements (64GB DDR5):**

```json
{
  "name": "DDR5 64GB Desktop RAM Newegg Category",
  "store": "newegg",
  "url": "https://www.newegg.com/p/pl?d=DDR5+64GB+desktop+memory",
  "requirements": {
    "generation": "DDR5",
    "totalCapacityGB": 64,
    "allowedKitLayouts": ["2x32", "4x16"],
    "excludeTerms": ["SO-DIMM", "SODIMM", "Laptop", "Notebook", "Mac", "Server", "ECC", "Registered", "RDIMM", "LRDIMM", "Used", "Refurbished", "Open Box"]
  }
}
```

### Keep unchanged (4)

- `RTX 5070 Ti Newegg Category`
- `RTX 5080 Newegg Category`
- `2TB NVMe SSD Newegg Category`
- `4TB NVMe SSD Newegg Category`
- `8TB NVMe SSD Newegg Category`

### Tune only (1)

- `RTX 5070 Ti CDW Category` — expand exclude terms (see above)

### Count summary

| | Now | Proposed |
|---|-----|----------|
| Watches | 11 | 10–12 (depends on whether 16GB RAM bands added) |
| Newegg | 10 | 9–11 |
| CDW | 1 | 1 |

---

## Baseline impact (Phase C preview)

| Change type | Baseline effect | Recommendation |
|-------------|-----------------|----------------|
| Retire test watch | Old key orphaned; stops updating | Accept — segment category takes over |
| Split RAM category (new names) | **Fresh baselines** | Preferred — avoids pollution carryover |
| Tune CDW excludes (same name) | Polluted samples roll out over 50-scan window | Accept ~1–2 weeks self-heal, or manual reset |
| Tune NVMe validation | Same watch names; gradual window refresh | Accept |

**Do not** auto-reset `data/baselines.json` in Phase B without explicit approval.

---

## Validation gaps (config vs code)

| Issue | Fix type | Phase |
|-------|----------|-------|
| CDW prebuilt title patterns | `excludeTerms` in products.json | B |
| `Used` in "USED - VERY GOOD" titles | `excludeTerms` or exclusion-terms word boundary | B |
| PCIe M.2 drives without literal "NVMe" | Validation code or `mustInclude` expansion | B (needs decision) |
| DDR4 search returning DDR5 | Search URL tuning | B |

---

## Priority ranking for Phase B

1. **Split DDR4/DDR5 desktop RAM categories** by capacity — highest anomaly-signal impact  
2. **Retire redundant test watches** — reduces duplicate scraping  
3. **Tune CDW 5070 Ti excludes** — fixes baseline pollution on secondary retailer  
4. **NVMe NVMe-token relaxation** — recovers valid drives, reduces false rejections  
5. **Search URL review** — price sort if Newegg URL params support it  

**Defer:** deeper scraping, CDW category expansion, Google aggregate, baseline manual reset.

---

## Appendix: baseline snapshot (2026-08-31)

| Watch | Avg | Low | High | n | Spread (high/low) |
|-------|-----|-----|------|---|-------------------|
| DDR5 32GB Test | $554.59 | $369.99 | $999.99 | 50 | 2.7× |
| DDR5 64GB Test | $1,263.29 | $735.99 | $1,999.99 | 50 | 2.7× |
| DDR5 Desktop Category | $479.01 | **$116** | $1,999.99 | 50 | **17.2×** ⚠️ |
| DDR4 Desktop Category | $204.79 | **$52.99** | $573.26 | 50 | **10.8×** ⚠️ |
| DDR4 64GB Test | $682.80 | $426.78 | $1,034.99 | 50 | 2.4× |
| RTX 5070 Ti Newegg | $1,226.99 | $949.99 | $1,699 | 50 | 1.8× |
| RTX 5070 Ti CDW | $1,876.59 | $1,113.99 | **$3,585.99** | 10 | **3.2×** ⚠️ |
| RTX 5080 Newegg | $1,827.99 | $1,249.99 | $2,399.99 | 50 | 1.9× |
| 4TB NVMe | $537.92 | $405.99 | $2,160.75 | 50 | 5.3× |
| 2TB NVMe | $304.98 | $224.79 | $759.99 | 50 | 3.4× |
| 8TB NVMe | $1,575.85 | $910.95 | $4,272.18 | 50 | 4.7× |

⚠️ = segment coherence concern (not always fatal — NVMe all-time highs may include legacy outliers — but RAM categories are structurally mixed).

---

## Next step

Review this report. **Phase B applied 2026-08-31** — see `data/products.json` for the updated watch list.

## Phase B changelog (applied)

- Retired: `DDR5 32GB Newegg Test`, `DDR5 64GB Newegg Test`, `DDR4 64GB Newegg Test`, `DDR5 Desktop RAM Newegg Category`, `DDR4 Desktop RAM Newegg Category`
- Added: `DDR5 32GB Desktop RAM Newegg Category`, `DDR5 64GB Desktop RAM Newegg Category`, `DDR4 32GB Desktop RAM Newegg Category`, `DDR4 64GB Desktop RAM Newegg Category`
- Tuned: `RTX 5070 Ti CDW Category` exclude terms for prebuilt/system titles
- Code: `mustInclude: ["NVMe"]` now accepts internal PCIe M.2 titles without the literal word NVMe
- Baselines: new RAM watch names start with fresh baseline keys; old polluted keys left in `baselines.json` but no longer updated

## Phase C changelog (applied 2026-08-31)

Manual baseline reset (C3) on `data/baselines.json`:

**Removed (6 defunct/polluted keys):**
- `newegg:DDR5 32GB Newegg Test`
- `newegg:DDR5 64GB Newegg Test`
- `newegg:DDR4 64GB Newegg Test`
- `newegg:DDR5 Desktop RAM Newegg Category`
- `newegg:DDR4 Desktop RAM Newegg Category`
- `cdw:RTX 5070 Ti CDW Category` (polluted by prebuilt listings; rebuilds with Phase B excludes)

**Kept (9 active keys):**
- RTX 5070 Ti / 5080 Newegg, 2/4/8TB NVMe Newegg (unchanged watches, healthy baselines)
- DDR4/DDR5 32GB and 64GB Desktop RAM Newegg Category (new segment watches; retained early post-Phase-B samples)
