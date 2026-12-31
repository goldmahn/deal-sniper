const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const { checkNeweggSearch } = require("../src/stores/newegg");
const { checkCdwSearch } = require("../src/stores/cdw");
const { buildCdwSearchUrl } = require("../src/cdw/recon");
const { validateListingTitle } = require("../src/validation");
const { enrichNeweggListingIdentity } = require("../src/identity/newegg-ram");
const { enrichCdwListingIdentity } = require("../src/identity/cdw");
const { loadWatches } = require("../src/repositories/watches-repository");

const NEWEGG_WATCH_NAME = "RTX 5070 Ti Newegg Category";
const CDW_WATCH_NAME = "RTX 5070 Ti CDW Category";
const CDW_PROFILE_DIR = path.join(__dirname, "..", ".playwright", "cdw-profile");

function formatMoney(value) {
  if (value == null || !Number.isFinite(value)) {
    return "n/a";
  }

  return `$${Number(value).toFixed(2).replace(/\.00$/, "")}`;
}

function median(values) {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }

  return sorted[middle];
}

function annotateResults(results, requirements, enricher) {
  for (const result of results) {
    enricher(result);
    const validation = validateListingTitle(result.title, requirements);
    result.validationPassed = validation.validationPassed;
    result.validationReasons = validation.validationReasons;
  }

  return results;
}

function summarizeRetailer(store, watch, results) {
  const valid = results.filter((result) => result.validationPassed);
  const validPrices = valid
    .map((result) => result.price)
    .filter((price) => price != null)
    .sort((left, right) => left - right);
  const candidate =
    validPrices.length > 0
      ? valid.find((result) => result.price === validPrices[0])
      : null;

  return {
    store,
    watchName: watch.name,
    url: watch.url,
    scraped: results.length,
    valid: valid.length,
    candidatePrice: candidate?.price ?? null,
    candidateTitle: candidate?.title ?? null,
    candidateUrl: candidate?.url ?? null,
    medianValidPrice: median(validPrices),
    topValid: valid
      .filter((result) => result.price != null)
      .sort((left, right) => left.price - right.price)
      .slice(0, 5),
  };
}

function formatRetailerSummary(summary) {
  const lines = [
    `${summary.store.toUpperCase()} — ${summary.watchName}`,
    `  URL: ${summary.url}`,
    `  scraped: ${summary.scraped}`,
    `  valid: ${summary.valid}`,
    `  lowest valid: ${formatMoney(summary.candidatePrice)}`,
    `  median valid: ${formatMoney(summary.medianValidPrice)}`,
  ];

  if (summary.candidateTitle) {
    lines.push(`  candidate: ${summary.candidateTitle}`);
  }

  if (summary.topValid.length > 0) {
    lines.push("  top valid listings:");
    for (const listing of summary.topValid) {
      lines.push(
        `    ${formatMoney(listing.price)} — ${listing.title}${listing.productKey ? ` (${listing.productKey})` : ""}`
      );
    }
  }

  return lines.join("\n");
}

function formatComparisonReport(summaries) {
  const lines = ["=== RTX 5070 Ti Retailer Comparison (Newegg vs CDW) ===", ""];

  for (const summary of summaries) {
    lines.push(formatRetailerSummary(summary));
    lines.push("");
  }

  const priced = summaries.filter((summary) => summary.candidatePrice != null);
  if (priced.length >= 2) {
    const sorted = [...priced].sort(
      (left, right) => left.candidatePrice - right.candidatePrice
    );
    const spread = sorted[sorted.length - 1].candidatePrice - sorted[0].candidatePrice;
    lines.push("--- Cross-retailer read ---");
    lines.push(
      `Cheapest valid: ${sorted[0].store} (${formatMoney(sorted[0].candidatePrice)})`
    );
    lines.push(
      `Spread vs cheapest: ${formatMoney(spread)} (${sorted[sorted.length - 1].store} is highest)`
    );
  } else if (priced.length === 1) {
    lines.push("--- Cross-retailer read ---");
    lines.push(
      `Only ${priced[0].store} returned a valid priced candidate this run.`
    );
  } else {
    lines.push("--- Cross-retailer read ---");
    lines.push("No valid priced candidates from either retailer this run.");
  }

  return `${lines.join("\n").trim()}\n`;
}

function resolveWatch(watches, name, fallback) {
  return watches.find((watch) => watch.name === name) ?? fallback;
}

async function compareRtx5070TiRetailers(root = path.join(__dirname, ".."), options = {}) {
  const watches = loadWatches(root);
  const requirements =
    watches.find((watch) => watch.name === NEWEGG_WATCH_NAME)?.requirements ?? {
      mustInclude: ["RTX", "5070 Ti"],
    };

  const neweggWatch = resolveWatch(watches, NEWEGG_WATCH_NAME, {
    name: NEWEGG_WATCH_NAME,
    store: "newegg",
    url: "https://www.newegg.com/p/pl?d=RTX+5070+Ti+graphics+card",
    requirements,
  });

  const cdwWatch = resolveWatch(watches, CDW_WATCH_NAME, {
    name: CDW_WATCH_NAME,
    store: "cdw",
    url: buildCdwSearchUrl({ query: "RTX 5070 Ti" }),
    requirements,
  });

  const headless = options.headless !== false;
  const browser = await chromium.launch({ headless, channel: "chromium" });
  const page = await browser.newPage();

  fs.mkdirSync(CDW_PROFILE_DIR, { recursive: true });
  const cdwContext = await chromium.launchPersistentContext(CDW_PROFILE_DIR, {
    headless,
    channel: "chromium",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });
  const cdwPage = cdwContext.pages()[0] ?? (await cdwContext.newPage());

  try {
    const neweggResults = annotateResults(
      await checkNeweggSearch(page, neweggWatch),
      neweggWatch.requirements ?? requirements,
      enrichNeweggListingIdentity
    );
    const cdwResults = annotateResults(
      await checkCdwSearch(cdwPage, cdwWatch),
      cdwWatch.requirements ?? requirements,
      enrichCdwListingIdentity
    );

    return [
      summarizeRetailer("newegg", neweggWatch, neweggResults),
      summarizeRetailer("cdw", cdwWatch, cdwResults),
    ];
  } finally {
    await browser.close();
    await cdwContext.close();
  }
}

async function runComparison(root = path.join(__dirname, ".."), options = {}) {
  const summaries = await compareRtx5070TiRetailers(root, options);
  const output = formatComparisonReport(summaries);
  console.log(output);
  return summaries;
}

if (require.main === module) {
  runComparison().catch((error) => {
    console.error(`compare-rtx5070ti-retailers failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  compareRtx5070TiRetailers,
  formatComparisonReport,
  runComparison,
  summarizeRetailer,
};
