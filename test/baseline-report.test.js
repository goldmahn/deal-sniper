const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { buildWatchBaselineReport } = require("../scripts/baseline-report");

test("buildWatchBaselineReport includes DDR4 watch baseline fields", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dealsniper-baseline-report-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "data", "products.json"),
    JSON.stringify([
      {
        name: "DDR4 64GB Desktop RAM Newegg Category",
        store: "newegg",
        url: "https://www.newegg.com/p/pl?d=DDR4+64GB+desktop+memory",
        targetPrice: 95,
        requirements: { generation: "DDR4" },
      },
    ])
  );
  fs.writeFileSync(
    path.join(root, "data", "baselines.json"),
    JSON.stringify({
      "newegg:DDR4 64GB Desktop RAM Newegg Category": {
        averagePrice: 509,
        marketSampleSize: 3,
        lowestSeen: 509,
        highestSeen: 1034.99,
        updatedAt: "2026-07-07T05:47:08.248Z",
      },
    })
  );

  try {
    const output = buildWatchBaselineReport(root);
    assert.match(output, /=== Watch Baseline Report ===/);
    assert.match(output, /--- DDR4 watches ---/);
    assert.match(output, /DDR4 64GB Desktop RAM Newegg Category/);
    assert.match(output, /averagePrice: \$509/);
    assert.match(output, /marketSampleSize: 3/);
    assert.match(output, /lowestSeen: \$509/);
    assert.match(output, /highestSeen: \$1034\.99/);
    assert.match(output, /updatedAt: 2026-07-07T05:47:08\.248Z/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
