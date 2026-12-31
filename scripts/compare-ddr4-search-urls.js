const path = require("path");
const { chromium } = require("playwright");

const { checkNeweggSearch } = require("../src/stores/newegg");
const { validateListingTitle } = require("../src/validation");
const { loadWatches } = require("../src/repositories/watches-repository");

const DEFAULT_QUERIES = [
  "DDR4 64GB 3600",
  "DDR4 64GB 3200",
  "DDR4 64GB 2x32",
  "DDR4 64GB desktop memory",
];

function buildSearchUrl(query) {
  return `https://www.newegg.com/p/pl?d=${query.trim().replace(/\s+/g, "+")}`;
}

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

function summarizeRejections(results) {
  const counts = new Map();

  for (const result of results) {
    if (result.validationPassed) {
      continue;
    }

    for (const reason of result.validationReasons ?? ["(unspecified)"]) {
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
  }

  return [...counts.entries()].sort((left, right) => {
    if (right[1] !== left[1]) {
      return right[1] - left[1];
    }

    return left[0].localeCompare(right[0]);
  });
}

function annotateResults(results, requirements) {
  for (const result of results) {
    const validation = validateListingTitle(result.title, requirements);
    result.validationPassed = validation.validationPassed;
    result.validationReasons = validation.validationReasons;
  }

  return results;
}

function summarizeQueryResult(query, results) {
  const valid = results.filter((result) => result.validationPassed);
  const rejected = results.filter((result) => !result.validationPassed);
  const validPrices = valid
    .map((result) => result.price)
    .filter((price) => price != null)
    .sort((left, right) => left - right);
  const candidate = validPrices.length > 0 ? valid[valid.findIndex((result) => result.price === validPrices[0])] : null;

  return {
    query,
    url: buildSearchUrl(query),
    scraped: results.length,
    valid: valid.length,
    rejected: rejected.length,
    candidatePrice: candidate?.price ?? null,
    medianValidPrice: median(validPrices),
    topRejectionReasons: summarizeRejections(results).slice(0, 5),
  };
}

function formatSummary(summary) {
  const lines = [
    `${summary.query}`,
    `  URL: ${summary.url}`,
    `  scraped: ${summary.scraped}`,
    `  valid: ${summary.valid}`,
    `  rejected: ${summary.rejected}`,
    `  candidate: ${formatMoney(summary.candidatePrice)}`,
    `  median valid: ${formatMoney(summary.medianValidPrice)}`,
  ];

  if (summary.topRejectionReasons.length > 0) {
    lines.push("  top rejections:");
    for (const [reason, count] of summary.topRejectionReasons) {
      lines.push(`    ${count}x ${reason}`);
    }
  } else {
    lines.push("  top rejections: (none)");
  }

  return lines.join("\n");
}

async function scrapeQuery(page, query, requirements, targetPrice) {
  const product = {
    name: `DDR4 search diagnostic: ${query}`,
    url: buildSearchUrl(query),
    targetPrice,
  };

  const results = annotateResults(await checkNeweggSearch(page, product), requirements);
  return summarizeQueryResult(query, results);
}

async function compareDdr4SearchUrls(root = path.join(__dirname, ".."), options = {}) {
  const watch =
    loadWatches(root).find((entry) => entry.name === "DDR4 64GB Desktop RAM Newegg Category") ?? null;

  if (!watch) {
    throw new Error('Watch "DDR4 64GB Desktop RAM Newegg Category" not found in data/products.json');
  }

  const queries = options.queries ?? DEFAULT_QUERIES;
  const browser = await chromium.launch({ headless: options.headless !== false });
  const page = await browser.newPage();

  try {
    const summaries = [];

    for (const query of queries) {
      summaries.push(
        await scrapeQuery(page, query, watch.requirements, watch.targetPrice ?? null)
      );
    }

    return summaries;
  } finally {
    await browser.close();
  }
}

function formatComparisonReport(summaries) {
  const lines = ["=== DDR4 64GB Newegg Search Comparison ===", ""];

  for (const summary of summaries) {
    lines.push(formatSummary(summary));
    lines.push("");
  }

  const bestValid = [...summaries].sort((left, right) => right.valid - left.valid)[0];
  const bestCandidate = [...summaries]
    .filter((summary) => summary.candidatePrice != null)
    .sort((left, right) => left.candidatePrice - right.candidatePrice)[0];

  lines.push("--- Quick read ---");
  lines.push(
    `Most valid listings: ${bestValid.query} (${bestValid.valid}/${bestValid.scraped})`
  );

  if (bestCandidate) {
    lines.push(
      `Lowest valid candidate: ${bestCandidate.query} (${formatMoney(bestCandidate.candidatePrice)})`
    );
  }

  return `${lines.join("\n").trim()}\n`;
}

async function runComparison(root = path.join(__dirname, ".."), options = {}) {
  const summaries = await compareDdr4SearchUrls(root, options);
  const output = formatComparisonReport(summaries);
  console.log(output);
  return summaries;
}

if (require.main === module) {
  runComparison().catch((error) => {
    console.error(`compare-ddr4-search-urls failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_QUERIES,
  buildSearchUrl,
  compareDdr4SearchUrls,
  formatComparisonReport,
  runComparison,
  summarizeQueryResult,
};
