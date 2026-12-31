const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const { loadWatches } = require("../src/repositories/watches-repository");
const {
  pickWatchCandidate,
  validateListings,
  enrichIdentity,
  dedupeListings,
  selectCandidate,
  annotateHistoryRow,
  formatDealAlert,
  formatAnomalyAlert,
  formatManualAlert,
} = require("../src/scan-pipeline");

test("pickWatchCandidate returns the lowest-priced listing", () => {
  const candidate = pickWatchCandidate([
    { price: 100 },
    { price: 70 },
    { price: 85 },
  ]);
  assert.equal(candidate.price, 70);
});

test("pickWatchCandidate skips null prices and returns null when none priced", () => {
  assert.equal(pickWatchCandidate([{ price: null }, { price: null }]), null);
  assert.equal(pickWatchCandidate([]), null);

  const candidate = pickWatchCandidate([{ price: null }, { price: 42 }]);
  assert.equal(candidate.price, 42);
});

test("validateListings annotates each row with validation outcome", () => {
  const results = [
    { title: "DDR5 32GB (2 x 16GB)" },
    { title: "DDR4 32GB (2 x 16GB)" },
  ];
  validateListings(results, { requirements: { generation: "DDR5" } });
  assert.equal(results[0].validationPassed, true);
  assert.equal(results[1].validationPassed, false);
});

test("enrichIdentity + dedupeListings produce candidate pool and counts", () => {
  const results = [
    {
      store: "newegg",
      validationPassed: true,
      url: "https://www.newegg.com/p/N82E1/x",
      title: "DDR5 32GB",
      price: 100,
    },
    {
      store: "newegg",
      validationPassed: true,
      url: "https://www.newegg.com/p/N82E1/y",
      title: "DDR5 32GB",
      price: 80,
    },
    {
      store: "newegg",
      validationPassed: false,
      url: "https://www.newegg.com/p/N82E2/z",
      title: "nope",
      price: 5,
    },
  ];
  enrichIdentity(results);
  const { validCount, keptForCandidate, duplicatesCollapsed } =
    dedupeListings(results);

  assert.equal(validCount, 2);
  assert.equal(duplicatesCollapsed, 1);
  assert.equal(keptForCandidate.length, 1);

  const candidate = selectCandidate(keptForCandidate);
  assert.equal(candidate.price, 80);
});

test("annotateHistoryRow marks candidate row and attaches anomaly alert metadata", () => {
  const candidate = {
    store: "newegg",
    watchName: "W",
    url: "https://www.newegg.com/p/N82E1/y",
    productKey: "newegg:item:N82E1",
    price: 10,
  };
  const baseline = { averagePrice: 120.5, marketSampleSize: 11 };
  const alertOutcome = {
    alert: true,
    alertType: "anomaly",
    alertSeverity: "absurd",
    alertExplanation: "Current price is 90% below recent observed baseline for this product (absurd pricing anomaly).",
    alertDropPercent: 90,
    alertBaselineSource: "product",
    alertBaselineAverage: 100,
    alertBaselineSampleSize: 12,
    alertStateKey: "newegg:W:newegg:item:N82E1",
    alertStateKeySource: "productKey",
    telegramSent: true,
  };

  const candidateRow = { url: candidate.url };
  annotateHistoryRow(candidateRow, candidate, baseline, alertOutcome);
  assert.equal(candidateRow.isWatchCandidate, true);
  assert.equal(candidateRow.baselineAverage, 120.5);
  assert.equal(candidateRow.marketSampleSize, 11);
  assert.equal(candidateRow.alert, true);
  assert.equal(candidateRow.alertType, "anomaly");
  assert.equal(candidateRow.alertSeverity, "absurd");
  assert.equal(candidateRow.telegramSent, true);

  const otherRow = { url: "https://www.newegg.com/p/N82E1/other" };
  annotateHistoryRow(otherRow, candidate, baseline);
  assert.equal(otherRow.isWatchCandidate, false);
  assert.equal(otherRow.alert, false);
});

test("annotateHistoryRow handles the no-candidate case", () => {
  const row = { url: "https://x" };
  annotateHistoryRow(row, null, null);
  assert.equal(row.isWatchCandidate, false);
  assert.equal(row.baselineAverage, null);
  assert.equal(row.marketSampleSize, 0);
  assert.equal(row.alert, false);
});

test("formatDealAlert includes confidence, severity, reasons, and baseline comparison", () => {
  const listing = {
    watchName: "DDR5 32GB Newegg Test",
    title: "Corsair Vengeance RGB 32GB DDR5 6000",
    store: "newegg",
    price: 47.99,
    targetPrice: 80,
    url: "https://www.newegg.com/p/1",
  };
  const evaluation = {
    severity: "extreme",
    confidenceScore: 87,
    baselineAverage: 479.9,
    baselineSampleSize: 50,
    baselineSource: "product",
    baselineLowestSeen: 47.99,
    dropPercent: 90,
    reasons: [
      "Price is 90% below baseline average $479.9 (55%+ discount tier).",
      "Discount reaches 90%+ below baseline (extreme anomaly tier).",
      "Price $47.99 is at or below manual target $80.",
    ],
    riskFlags: [],
  };

  const message = formatDealAlert(listing, evaluation);

  assert.match(message, /🚨 Deal Sniper Alert/);
  assert.match(message, /DDR5 32GB Newegg Test/);
  assert.match(message, /Corsair Vengeance RGB 32GB DDR5 6000/);
  assert.match(message, /Store: Newegg/);
  assert.match(message, /Price: \$47\.99/);
  assert.match(message, /Confidence: 87\/100/);
  assert.match(message, /Severity: EXTREME/);
  assert.match(message, /Why this matters:/);
  assert.match(message, /90% below baseline/);
  assert.match(message, /Baseline sample size: 50/);
  assert.match(message, /Lowest price seen for this watch/);
  assert.match(message, /manual target \$80/i);
  assert.match(message, /Risk checks:/);
  assert.match(message, /No blocking risk flags detected/);
  assert.match(message, /Link:\nhttps:\/\/www\.newegg\.com\/p\/1/);
  assert.doesNotMatch(message, /PRICING ANOMALY/);
});

test("formatDealAlert shows risk flags when present", () => {
  const listing = {
    watchName: "DDR5 32GB Newegg Test",
    title: "Test RAM Open-Box",
    store: "newegg",
    price: 10,
    url: "https://www.newegg.com/p/1",
  };
  const evaluation = {
    severity: "strong",
    confidenceScore: 40,
    baselineAverage: 100,
    baselineSampleSize: 12,
    baselineSource: "product",
    dropPercent: 90,
    reasons: ["Discount reaches 90%+ below baseline (extreme anomaly tier)."],
    riskFlags: ["refurbished_or_open_box", "tiny_sample_size"],
  };

  const message = formatDealAlert(listing, evaluation);

  assert.match(message, /Risk checks:/);
  assert.match(message, /Refurbished \/ open-box indicators/);
  assert.match(message, /Tiny baseline sample size/);
  assert.doesNotMatch(message, /No blocking risk flags detected/);
});

test("formatDealAlert omits empty optional sections", () => {
  const listing = {
    watchName: "DDR5 32GB Newegg Test",
    title: "Test RAM",
    store: "newegg",
    price: 75,
    targetPrice: 80,
    url: "https://www.newegg.com/p/1",
  };
  const evaluation = {
    severity: "strong",
    confidenceScore: 40,
    reasons: ["Price $75 is at or below manual target $80."],
    riskFlags: [],
  };

  const message = formatDealAlert(listing, evaluation);

  assert.match(message, /Confidence: 40\/100/);
  assert.match(message, /manual target \$80/i);
  assert.doesNotMatch(message, /Baseline sample size/);
  assert.doesNotMatch(message, /Lowest price seen/);
  assert.match(message, /No blocking risk flags detected/);
});

test("formatAnomalyAlert and formatManualAlert use the shared deal alert format", () => {
  const listing = {
    watchName: "DDR5 32GB Newegg Test",
    title: "Test RAM",
    store: "newegg",
    price: 10,
    url: "https://www.newegg.com/p/1",
  };
  const evaluation = {
    severity: "extreme",
    confidenceScore: 80,
    baselineAverage: 100,
    baselineSampleSize: 12,
    baselineSource: "product",
    dropPercent: 90,
    reasons: ["Discount reaches 90%+ below baseline (extreme anomaly tier)."],
    riskFlags: [],
  };

  const anomalyMessage = formatAnomalyAlert(listing, evaluation);
  const manualMessage = formatManualAlert(listing, {
    severity: "strong",
    confidenceScore: 40,
    reasons: ["Price $75 is at or below manual target $80."],
    riskFlags: [],
  });

  assert.match(anomalyMessage, /🚨 Deal Sniper Alert/);
  assert.match(anomalyMessage, /Confidence: 80\/100/);
  assert.match(manualMessage, /🚨 Deal Sniper Alert/);
  assert.match(manualMessage, /manual target/i);
});

test("validateListings enforces 4TB NVMe watch requirements from data/products.json", () => {
  const root = path.join(__dirname, "..");
  const watch = loadWatches(root).find(
    (entry) => entry.name === "4TB NVMe SSD Newegg Category"
  );

  assert.ok(watch);
  assert.equal(watch.requirements.storageCapacityTB, 4);

  const rejectTitles = [
    "KingSpec ONEBOOM X400 2280 512GB M.2 NVMe 1.4 PCIe 4.0 Gen4 Gaming SSD, Speed Up to 7400MB/s, 3D TLC NAND, Internal Solid State Disk Compatible for PS5",
    "SANDISK Optimus™ GX 7100M PCIe® 4.0 x4 M.2 2230 NVMe™ 1TB SSD 3D NAND TLC Internal Solid State Drive (SSD) SDSP71100TAT-000E0",
    "SANDISK Optimus™ GX 7100M PCIe® 4.0 x4 M.2 2230 NVMe™ 2TB SSD 3D NAND TLC Internal Solid State Drive (SSD) SDSP71200TAT-000E0",
  ];

  for (const title of rejectTitles) {
    const results = [{ title }];
    validateListings(results, watch);
    assert.equal(results[0].validationPassed, false, title);
  }

  const passResults = [
    {
      title:
        "Western Digital 4TB WD Blue SN5000 NVMe SSD, PCIe Gen 4.0, up to 5,500 MB/s Read Speeds Internal Solid State Drive (SSD)",
    },
  ];
  validateListings(passResults, watch);
  assert.equal(passResults[0].validationPassed, true);
});

test("validateListings enforces DDR4 64GB watch requirements from data/products.json", () => {
  const root = path.join(__dirname, "..");
  const watch = loadWatches(root).find(
    (entry) => entry.name === "DDR4 64GB Desktop RAM Newegg Category"
  );

  assert.ok(watch);
  assert.equal(watch.requirements.generation, "DDR4");
  assert.equal(watch.requirements.totalCapacityGB, 64);
  assert.deepEqual(watch.requirements.allowedKitLayouts, ["2x32"]);
  assert.equal(watch.targetPrice, 95);

  const rejectTitles = [
    "Crucial 64GB Kit (2x32GB) DDR4 3200MHz Laptop SO-DIMM Memory",
    "Kingston 64GB (2 x 32GB) DDR4 3200 ECC Registered Server Memory RDIMM",
    "REFURBISHED Corsair Vengeance LPX 64GB (2x32GB) DDR4 3600 Desktop Memory",
  ];

  for (const title of rejectTitles) {
    const results = [{ title }];
    validateListings(results, watch);
    assert.equal(results[0].validationPassed, false, title);
  }

  const passResults = [
    {
      title:
        "Kingston FURY Beast 64GB (2 x 32GB) 3600MHz DDR4 CL18 Desktop Memory Kit",
    },
  ];
  validateListings(passResults, watch);
  assert.equal(passResults[0].validationPassed, true);
});
