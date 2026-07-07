const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  buildSearchUrl,
  formatComparisonReport,
  summarizeQueryResult,
} = require("../scripts/compare-ddr4-search-urls");

test("buildSearchUrl encodes DDR4 search queries", () => {
  assert.equal(
    buildSearchUrl("DDR4 64GB 3600"),
    "https://www.newegg.com/p/pl?d=DDR4+64GB+3600"
  );
});

test("summarizeQueryResult reports valid, candidate, median, and rejection reasons", () => {
  const summary = summarizeQueryResult("DDR4 64GB 3600", [
    {
      title: "CORSAIR Vengeance LPX 64GB (2x32GB) DDR4 3600 Desktop Memory",
      price: 509,
      validationPassed: true,
      validationReasons: [],
    },
    {
      title: "CORSAIR Vengeance LPX 64GB (4 x 16GB) DDR4 3600 Desktop Memory",
      price: 389,
      validationPassed: false,
      validationReasons: ["missing kit layout (allowed: 2x32)"],
    },
    {
      title: "Kingston FURY Beast 64GB (2 x 32GB) DDR4 3600 Desktop Memory",
      price: 799,
      validationPassed: true,
      validationReasons: [],
    },
  ]);

  assert.equal(summary.scraped, 3);
  assert.equal(summary.valid, 2);
  assert.equal(summary.rejected, 1);
  assert.equal(summary.candidatePrice, 509);
  assert.equal(summary.medianValidPrice, 654);
  assert.deepEqual(summary.topRejectionReasons, [
    ["missing kit layout (allowed: 2x32)", 1],
  ]);
});

test("formatComparisonReport highlights the strongest query", () => {
  const output = formatComparisonReport([
    {
      query: "DDR4 64GB 3600",
      url: "https://www.newegg.com/p/pl?d=DDR4+64GB+3600",
      scraped: 10,
      valid: 5,
      rejected: 5,
      candidatePrice: 509,
      medianValidPrice: 759,
      topRejectionReasons: [],
    },
    {
      query: "DDR4 64GB 2x32",
      url: "https://www.newegg.com/p/pl?d=DDR4+64GB+2x32",
      scraped: 10,
      valid: 2,
      rejected: 8,
      candidatePrice: 529,
      medianValidPrice: 600,
      topRejectionReasons: [["missing kit layout (allowed: 2x32)", 4]],
    },
  ]);

  assert.match(output, /Most valid listings: DDR4 64GB 3600/);
  assert.match(output, /Lowest valid candidate: DDR4 64GB 3600/);
});
