const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { HEALTH } = require("../src/health/levels");
const { buildHealthReport } = require("../src/health");
const {
  collectPollutedProductBaselineIssues,
  formatDetailBlock,
  formatHygieneReport,
} = require("../scripts/hygiene-report");
const {
  WATCH,
  LOG_ALL_GREEN,
  makeHistoryRow,
  makeBaseline,
} = require("./fixtures/health-fixtures");

function makeTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dealsniper-hygiene-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  return root;
}

test("collectPollutedProductBaselineIssues filters data-layer pollution issues", () => {
  const issues = collectPollutedProductBaselineIssues({
    layers: {
      data: {
        issues: [
          {
            code: "polluted_product_baselines",
            scope: "live",
            details: [{ watchName: "A" }],
          },
          {
            code: "rejection_spike",
            scope: "live",
            details: [],
          },
          {
            code: "polluted_product_baselines",
            scope: "historical",
            details: [{ watchName: "B" }],
          },
        ],
      },
    },
  });

  assert.equal(issues.length, 2);
  assert.equal(issues[0].scope, "live");
  assert.equal(issues[1].scope, "historical");
});

test("formatDetailBlock prints watch, productKey, title, lowestSeen, and reasons", () => {
  const lines = formatDetailBlock(
    {
      watchName: "4TB NVMe SSD Newegg Category",
      productKey: "newegg:item:TEST1",
      title: "Example NVMe SSD",
      lowestSeen: 405.99,
      validationReasons: ["wrong capacity: 512GB"],
    },
    1
  );

  assert.match(lines.join("\n"), /4TB NVMe SSD Newegg Category/);
  assert.match(lines.join("\n"), /productKey: newegg:item:TEST1/);
  assert.match(lines.join("\n"), /title: Example NVMe SSD/);
  assert.match(lines.join("\n"), /lowestSeen: \$405\.99/);
  assert.match(lines.join("\n"), /Validation: wrong capacity: 512GB/);
});

test("formatHygieneReport prints clean message when no pollution found", () => {
  const output = formatHygieneReport({
    layers: {
      data: {
        issues: [],
      },
    },
  });

  assert.match(output, /No polluted product baselines found\./);
  assert.doesNotMatch(output, /^Live/m);
  assert.doesNotMatch(output, /^Historical/m);
});

test("formatHygieneReport groups live and historical pollution", () => {
  const output = formatHygieneReport({
    layers: {
      data: {
        issues: [
          {
            code: "polluted_product_baselines",
            scope: "live",
            message: "1 product baseline(s) in latest scan fail current validation",
            details: [
              {
                watchName: "2TB NVMe SSD Newegg Category",
                productKey: "newegg:item:LIVE1",
                title: "Live polluted listing",
                lowestSeen: 236.99,
              },
            ],
          },
          {
            code: "polluted_product_baselines",
            scope: "historical",
            message:
              "2 product baseline(s) tied to historical JSONL rows failing current validation",
            details: [
              {
                watchName: "4TB NVMe SSD Newegg Category",
                productKey: "newegg:item:HIST1",
                title: "Historical polluted listing",
                lowestSeen: 104.99,
                message: "Fails current validation",
              },
            ],
          },
        ],
      },
    },
  });

  assert.match(output, /=== Hygiene Report ===/);
  assert.match(output, /Live \(1 shown/);
  assert.match(output, /Historical \(1 shown/);
  assert.match(output, /Live polluted listing/);
  assert.match(output, /Historical polluted listing/);
  assert.match(output, /lowestSeen: \$236\.99/);
  assert.match(output, /Reason: Fails current validation/);
});

test("buildHealthReport integration surfaces polluted product baselines in hygiene report", () => {
  const root = makeTempRoot();
  fs.writeFileSync(path.join(root, "data", "baselines.json"), "{}");
  fs.writeFileSync(path.join(root, "data", "product-baselines.json"), JSON.stringify({
    "newegg:newegg:item:OLD": {
      lowestSeen: 104.99,
      averagePrice: 104.99,
      marketSampleSize: 10,
    },
  }));

  try {
    const report = buildHealthReport({
      root,
      watchRunning: true,
      now: new Date("2026-06-24T22:57:00.000Z"),
      watches: [WATCH],
      baselines: { "newegg:Test NVMe Watch": makeBaseline() },
      productBaselines: {
        "newegg:newegg:item:OLD": {
          lowestSeen: 104.99,
          averagePrice: 104.99,
          marketSampleSize: 10,
        },
      },
      priceHistoryRows: [
        makeHistoryRow(),
        {
          watchName: WATCH.name,
          productKey: "newegg:item:OLD",
          price: 104.99,
          title: "KingSpec ONEBOOM X400 2280 512GB M.2 NVMe SSD",
          validationPassed: true,
          checkedAt: "2026-06-01T00:00:00.000Z",
        },
      ],
      logText: LOG_ALL_GREEN,
      telegramConfigured: true,
    });

    const output = formatHygieneReport(report);
    assert.notEqual(report.layers.data.status, HEALTH.GREEN);
    assert.match(output, /Historical/);
    assert.match(output, /512GB/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
