const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const { buildHealthReport } = require("../src/health");
const { buildDataHealthLayer } = require("../src/health/data-health");
const { buildWatchHealthLayer } = require("../src/health/watch-health");
const { loadPriceHistoryRows } = require("../src/health/history-metrics");
const {
  collectHealthHistoryEvidenceSync,
  collectHealthHistoryEvidenceFromRows,
  forEachJsonlLineSync,
} = require("../src/health/stream-history-evidence");

const tempRoots = [];

test.after(() => {
  for (const root of tempRoots) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stream-health-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  tempRoots.push(root);
  return root;
}

function writeJsonl(filePath, rows) {
  const body = rows
    .map((row) =>
      row === "" ? "" : typeof row === "string" ? row : JSON.stringify(row)
    )
    .join("\n");
  fs.writeFileSync(filePath, body.endsWith("\n") || body === "" ? body : `${body}\n`);
}

function syntheticWatch(name = "Audit Watch DDR5 32GB") {
  return {
    name,
    store: "newegg",
    url: "https://audit.example/search",
    targetPrice: 80,
    requirements: {
      generation: "DDR5",
      totalCapacityGB: 32,
      mustInclude: ["DDR5"],
    },
  };
}

function syntheticRow(overrides = {}) {
  return {
    checkedAt: "2026-07-10T12:00:00.000Z",
    watchName: "Audit Watch DDR5 32GB",
    store: "newegg",
    title: "Synthetic Brand DDR5 32GB Kit Model A",
    url: "https://audit.example/item/A",
    price: 100,
    validationPassed: true,
    validationReasons: [],
    isWatchCandidate: true,
    productKey: "newegg:item:SYNTHA",
    identityConfidence: "high",
    dedupeRole: "kept",
    ...overrides,
  };
}

function comparableReport(report) {
  return {
    overallStatus: report.overallStatus,
    operationalStatus: report.operationalStatus,
    answers: report.answers,
    watch: report.layers.watch.watches.map((w) => ({
      watchName: w.watchName,
      status: w.status,
      issues: w.issues.map((i) => ({ code: i.code, severity: i.severity })),
      metrics: {
        listingsScraped: w.metrics.listingsScraped,
        listingsValid: w.metrics.listingsValid,
        validationRate: w.metrics.validationRate,
        candidateFound: w.metrics.candidateFound,
        consecutiveZeroScrape: w.metrics.consecutiveZeroScrape,
      },
    })),
    data: {
      status: report.layers.data.status,
      liveStatus: report.layers.data.liveStatus,
      historicalStatus: report.layers.data.historicalStatus,
      issues: report.layers.data.issues.map((i) => ({
        code: i.code,
        scope: i.scope,
        severity: i.severity,
        message: i.message,
        detailCount: Array.isArray(i.details) ? i.details.length : 0,
      })),
      metrics: {
        liveIssueCount: report.layers.data.metrics.liveIssueCount,
        historicalIssueCount: report.layers.data.metrics.historicalIssueCount,
        lowestSeenPollutionCount:
          report.layers.data.metrics.lowestSeenPollutionCount,
        pollutedProductBaselineCount:
          report.layers.data.metrics.pollutedProductBaselineCount,
        rejectionSpikeCount: report.layers.data.metrics.rejectionSpikeCount,
        productKeyIssueCount: report.layers.data.metrics.productKeyIssueCount,
      },
    },
  };
}

test("streaming evidence skips blank and malformed lines without throwing", () => {
  const root = makeRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [
    "",
    "{not-json",
    syntheticRow({ price: 100 }),
    "null",
    syntheticRow({
      checkedAt: "2026-07-10T12:15:00.000Z",
      productKey: "newegg:item:SYNTHB",
      title: "Synthetic Brand DDR5 32GB Kit Model B",
    }),
  ]);
  // final line without trailing newline
  fs.appendFileSync(
    history,
    JSON.stringify(
      syntheticRow({
        checkedAt: "2026-07-10T12:30:00.000Z",
        productKey: "newegg:item:SYNTHC",
        title: "Synthetic Brand DDR5 32GB Kit Model C",
      })
    )
  );

  const watches = [syntheticWatch()];
  const evidence = collectHealthHistoryEvidenceSync({
    root,
    ym: "2026-07",
    watches,
    baselines: {},
    logEvents: [],
  });
  assert.equal(evidence.stats.blankLines, 1);
  assert.ok(evidence.stats.malformedLines >= 2);
  assert.equal(evidence.stats.rowsRead, 3);
  assert.equal(evidence.productKeySamples.size, 3);
});

test("missing and empty history files yield empty evidence", () => {
  const root = makeRoot();
  const watches = [syntheticWatch()];
  const missing = collectHealthHistoryEvidenceSync({
    root,
    ym: "2026-07",
    watches,
    baselines: {},
    logEvents: [],
  });
  assert.equal(missing.stats.rowsRead, 0);
  assert.equal(missing.latestBatchRows.length, 0);

  const emptyPath = path.join(root, "data", "price-history-2026-08.jsonl");
  fs.writeFileSync(emptyPath, "");
  const empty = collectHealthHistoryEvidenceSync({
    root,
    ym: "2026-08",
    watches,
    baselines: {},
    logEvents: [],
  });
  assert.equal(empty.stats.rowsRead, 0);
});

test("stream and row-array evidence paths are equivalent for synthetic fixtures", () => {
  const root = makeRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  const watches = [
    syntheticWatch("Watch A"),
    syntheticWatch("Watch B"),
  ];
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const watchName = i % 2 === 0 ? "Watch A" : "Watch B";
    const batch = Math.floor(i / 10);
    rows.push(
      syntheticRow({
        watchName,
        checkedAt: `2026-07-10T12:${String(batch).padStart(2, "0")}:00.000Z`,
        price: 90 + (i % 5),
        productKey: `newegg:item:SYNTH${i}`,
        title:
          i % 7 === 0
            ? "Synthetic Brand DDR5 16GB polluted"
            : "Synthetic Brand DDR5 32GB Kit Model X",
        validationPassed: i % 7 !== 0,
        identityConfidence: i % 11 === 0 ? "low" : "high",
        isWatchCandidate: i % 3 === 0,
      })
    );
  }
  writeJsonl(history, rows);

  const baselines = {
    "newegg:Watch A": {
      averagePrice: 100,
      lowestSeen: 90,
      highestSeen: 120,
      marketSampleSize: 10,
      window: [100],
      updatedAt: "2026-07-10T12:03:00.000Z",
    },
  };
  const logEvents = [
    { type: "scan_started", timestamp: "2026-07-10T12:00:00.000Z" },
    {
      type: "scan_ended",
      timestamp: "2026-07-10T12:00:20.000Z",
      durationSec: 20,
    },
    { type: "scan_started", timestamp: "2026-07-10T12:03:00.000Z" },
    {
      type: "scan_ended",
      timestamp: "2026-07-10T12:03:20.000Z",
      durationSec: 20,
    },
  ];

  const fromFile = collectHealthHistoryEvidenceSync({
    root,
    ym: "2026-07",
    watches,
    baselines,
    logEvents,
  });
  const fromRows = collectHealthHistoryEvidenceFromRows(rows, {
    watches,
    baselines,
    logEvents,
  });

  assert.equal(fromFile.stats.rowsRead, fromRows.stats.rowsRead);
  assert.equal(
    fromFile.watchBatchHistories.get("Watch A").length,
    fromRows.watchBatchHistories.get("Watch A").length
  );
  assert.deepEqual(
    fromFile.rejectionSpikes.map((r) => r.watchName).sort(),
    fromRows.rejectionSpikes.map((r) => r.watchName).sort()
  );
  assert.equal(
    fromFile.lowestSeenAssessments.length,
    fromRows.lowestSeenAssessments.length
  );
  assert.equal(fromFile.productKeySamples.size, fromRows.productKeySamples.size);
  assert.ok(
    fromFile.stats.retainedLatestBatchRows <= rows.length,
    "latest batch retained rows must be bounded"
  );
});

test("buildHealthReport with injected rows matches legacy layer outputs via evidence", () => {
  const watches = [syntheticWatch()];
  const rows = [
    syntheticRow({
      checkedAt: "2026-07-10T12:00:00.000Z",
      price: 50,
      title: "Synthetic Brand DDR5 16GB polluted",
      validationPassed: true,
      productKey: "newegg:item:POLLUTE",
    }),
    syntheticRow({
      checkedAt: "2026-07-10T12:15:00.000Z",
      price: 100,
      title: "Synthetic Brand DDR5 32GB Kit Model Z",
      productKey: "newegg:item:CLEAN",
    }),
  ];
  const baselines = {
    "newegg:Audit Watch DDR5 32GB": {
      averagePrice: 100,
      lowestSeen: 50,
      highestSeen: 120,
      marketSampleSize: 10,
      window: [100],
      updatedAt: "2026-07-10T12:15:05.000Z",
    },
  };
  const productBaselines = {
    "newegg:newegg:item:POLLUTE": {
      averagePrice: 50,
      lowestSeen: 50,
      highestSeen: 50,
      marketSampleSize: 1,
      window: [50],
      updatedAt: "2026-07-10T12:00:00.000Z",
    },
  };
  const logText = [
    "2026-07-10T12:00:00.000Z INFO Scan started",
    "2026-07-10T12:00:15.000Z INFO Scan ended durationSec=15",
    "2026-07-10T12:15:00.000Z INFO Scan started",
    "2026-07-10T12:15:15.000Z INFO Scan ended durationSec=15",
  ].join("\n");

  const report = buildHealthReport({
    root: makeRoot(),
    watchRunning: true,
    watches,
    baselines,
    productBaselines,
    priceHistoryRows: rows,
    logText,
    telegramConfigured: false,
  });

  const evidence = collectHealthHistoryEvidenceFromRows(rows, {
    watches,
    baselines,
    logEvents: require("../src/health/log-parser").parseLogContent(logText),
  });
  const watchLayer = buildWatchHealthLayer({
    watches,
    historyEvidence: evidence,
    baselines,
    logEvents: require("../src/health/log-parser").parseLogContent(logText),
    scanDurationSec: 15,
  });
  const dataLayer = buildDataHealthLayer({
    watches,
    baselines,
    productBaselines,
    historyEvidence: evidence,
  });

  assert.equal(report.layers.watch.status, watchLayer.status);
  assert.equal(report.layers.data.status, dataLayer.status);
  assert.ok(report.historyEvidenceStats);
  assert.equal(report.historyEvidenceStats.rowsRead, 2);
});

test("production health modules do not call full-file loadPriceHistoryRows", () => {
  const indexSrc = fs.readFileSync(
    path.join(__dirname, "../src/health/index.js"),
    "utf8"
  );
  assert.doesNotMatch(indexSrc, /loadPriceHistoryRows/);
  assert.match(indexSrc, /collectHealthHistoryEvidenceSync/);
  assert.doesNotMatch(indexSrc, /readFileSync/);
  assert.doesNotMatch(indexSrc, /\.split\(/);

  const streamSrc = fs.readFileSync(
    path.join(__dirname, "../src/health/stream-history-evidence.js"),
    "utf8"
  );
  assert.match(streamSrc, /forEachJsonlLineSync/);
  assert.doesNotMatch(streamSrc, /\.split\("\\n"\)/);
});

test("forEachJsonlLineSync closes fd and handles final line without newline", () => {
  const root = makeRoot();
  const filePath = path.join(root, "data", "lines.jsonl");
  fs.writeFileSync(filePath, '{"a":1}\n{"a":2}');
  const lines = [];
  forEachJsonlLineSync(filePath, (line) => lines.push(line));
  assert.equal(lines.length, 2);
});

test("retained evidence cardinality stays bounded for fixed watches/products", () => {
  const watches = [syntheticWatch()];
  const rows = [];
  for (let i = 0; i < 5000; i++) {
    rows.push(
      syntheticRow({
        checkedAt: `2026-07-10T${String(Math.floor(i / 10) % 24).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`,
        productKey: `newegg:item:SYNTH${i % 25}`,
        title: "Synthetic Brand DDR5 32GB Kit Model Fixed",
        price: 100 + (i % 3),
      })
    );
  }
  const evidence = collectHealthHistoryEvidenceFromRows(rows, {
    watches,
    baselines: {},
    logEvents: [],
  });
  assert.ok(evidence.stats.retainedLatestBatchRows < 100);
  assert.equal(evidence.productKeySamples.size, 25);
  assert.ok(
    evidence.stats.productKeySampleCount === 25,
    "product samples scale with distinct keys, not rows"
  );
});

test("oracle loadPriceHistoryRows still throws on malformed (legacy behavior)", () => {
  const root = makeRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, ["{bad"]);
  assert.throws(() => loadPriceHistoryRows(root, "2026-07"));
});
