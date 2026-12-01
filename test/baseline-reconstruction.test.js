const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const {
  buildBaselineReconstructionReport,
  writeReportOutput,
  parseBaselineReconstructionArgs,
  normalizeEvidenceRecord,
  assignScanGroups,
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
  MATERIAL_DISCOUNT_DELTA_POINTS,
  revalidateEvidenceRecord,
  buildWatchLookup,
  reconstructDedupeForScan,
  replayCurrentPolicy,
  streamReplayHistory,
  compareBaselineMaps,
  rerankCandidates,
  classifyCandidateDelta,
  isMaterialDiscountChange,
  isPathInsideDirectory,
  getRepositoryDataDir,
  redactProductBaselineKey,
} = require("../src/baseline-reconstruction");
const { computeUpdatedBaseline } = require("../src/baselines");
const { redactProductKey } = require("../src/historical-evidence/redact");
const {
  getConfiguredLogRoot,
  setLogRoot,
} = require("../src/logger");

const tempRoots = [];
const suiteLogRoot = getConfiguredLogRoot();

after(() => {
  setLogRoot(suiteLogRoot);
  for (const root of tempRoots) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function makeFixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "br-v1-"));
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
  fs.writeFileSync(filePath, `${body}\n`);
}

function hashFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex");
}

function snapshotInputs(paths) {
  const snap = {};
  for (const p of paths) {
    if (!fs.existsSync(p)) {
      snap[p] = { exists: false };
      continue;
    }
    const st = fs.statSync(p);
    snap[p] = {
      exists: true,
      size: st.size,
      mtimeMs: st.mtimeMs,
      hash: hashFile(p),
    };
  }
  return snap;
}

function assertUnchanged(before, after) {
  assert.deepEqual(after, before);
}

function ddr5Watch(overrides = {}) {
  return {
    name: "DDR5 32GB Fixture",
    store: "newegg",
    url: "https://www.newegg.com/p/pl?d=ddr5+32gb+fixture",
    targetPrice: 80,
    requirements: {
      generation: "DDR5",
      totalCapacityGB: 32,
      mustInclude: ["DDR5"],
    },
    ...overrides,
  };
}

function modernRow(overrides = {}) {
  return {
    checkedAt: "2026-07-10T12:00:00.000Z",
    watchName: "DDR5 32GB Fixture",
    store: "newegg",
    title: "Corsair Vengeance DDR5 32GB (2x16GB) 6000",
    url: "https://www.newegg.com/p/N82E16820236835",
    price: 100,
    targetPrice: 80,
    shippingText: "Free Shipping",
    baselineAverage: 200,
    marketSampleSize: 50,
    validationPassed: true,
    validationReasons: [],
    isWatchCandidate: true,
    alert: false,
    productKey: "newegg:item:N82E16820236835",
    productKeySource: "newegg_item_id",
    identityConfidence: "high",
    neweggItemId: "N82E16820236835",
    dedupeRole: "kept",
    ...overrides,
  };
}

function toRecord(row, line = 1) {
  return normalizeEvidenceRecord(row, {
    sourceFile: "/tmp/fixture.jsonl",
    sourceLine: line,
  });
}

test("contiguous scan grouping merges identical timestamps", () => {
  const records = [
    toRecord(modernRow({ checkedAt: "2026-07-10T12:00:00.000Z", price: 100 }), 1),
    toRecord(modernRow({ checkedAt: "2026-07-10T12:00:00.000Z", price: 110 }), 2),
    toRecord(modernRow({ checkedAt: "2026-07-10T12:00:00.000Z", price: 120 }), 3),
  ];
  const groups = assignScanGroups(records);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].rowCount, 3);
  assert.equal(groups[0].confidence, "high");
});

test("millisecond 1+9 split merges within SCAN_CONTIGUOUS_GAP_MS", () => {
  const base = Date.parse("2026-07-10T12:00:00.000Z");
  const rows = [];
  rows.push(
    toRecord(
      modernRow({
        checkedAt: new Date(base).toISOString(),
        price: 100,
        productKey: "newegg:item:A",
      }),
      1
    )
  );
  for (let i = 1; i <= 9; i++) {
    rows.push(
      toRecord(
        modernRow({
          checkedAt: new Date(base + i).toISOString(),
          price: 100 + i,
          productKey: `newegg:item:B${i}`,
        }),
        i + 1
      )
    );
  }
  const groups = assignScanGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].rowCount, 10);
  assert.equal(groups[0].method, "contiguous-watch+ms-merge");
  assert.equal(groups[0].confidence, "medium");
});

test("watch/retailer boundary and timestamp-gap boundary split groups", () => {
  const t0 = "2026-07-10T12:00:00.000Z";
  const tGapExact = new Date(
    Date.parse(t0) + SCAN_CONTIGUOUS_GAP_MS
  ).toISOString();
  const tGapOver = new Date(
    Date.parse(t0) + SCAN_CONTIGUOUS_GAP_MS + 1
  ).toISOString();
  const tPoll = new Date(Date.parse(t0) + POLL_INTERVAL_MS).toISOString();

  const sameGap = assignScanGroups([
    toRecord(modernRow({ checkedAt: t0, price: 1 }), 1),
    toRecord(modernRow({ checkedAt: tGapExact, price: 2 }), 2),
  ]);
  assert.equal(sameGap.length, 1, "gap == threshold should merge");

  const overGap = assignScanGroups([
    toRecord(modernRow({ checkedAt: t0, price: 1 }), 1),
    toRecord(modernRow({ checkedAt: tGapOver, price: 2 }), 2),
  ]);
  assert.equal(overGap.length, 2, "gap > threshold should split");

  const poll = assignScanGroups([
    toRecord(modernRow({ checkedAt: t0, price: 1 }), 1),
    toRecord(modernRow({ checkedAt: tPoll, price: 2 }), 2),
  ]);
  assert.equal(poll.length, 2, "poll interval must never merge");

  const watchSplit = assignScanGroups([
    toRecord(modernRow({ checkedAt: t0, watchName: "A", price: 1 }), 1),
    toRecord(modernRow({ checkedAt: t0, watchName: "B", price: 2 }), 2),
  ]);
  assert.equal(watchSplit.length, 2);

  const retailerSplit = assignScanGroups([
    toRecord(modernRow({ checkedAt: t0, store: "newegg", price: 1 }), 1),
    toRecord(
      modernRow({
        checkedAt: t0,
        store: "synthetic-mart",
        price: 2,
        productKey: "synthetic-mart:item:1",
      }),
      2
    ),
  ]);
  assert.equal(retailerSplit.length, 2);
});

test("ambiguous grouping disclosed for missing timestamps", () => {
  const groups = assignScanGroups([
    toRecord(modernRow({ checkedAt: null, price: 1 }), 1),
    toRecord(modernRow({ checkedAt: null, price: 2 }), 2),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].confidence, "low");
  assert.match(groups[0].method, /missing-timestamp/);
});

test("current-policy revalidation and missing watch configuration", () => {
  const watches = [ddr5Watch()];
  const lookup = buildWatchLookup(watches);

  const good = toRecord(
    modernRow({
      title: "Corsair Vengeance DDR5 32GB kit",
      validationPassed: true,
    })
  );
  revalidateEvidenceRecord(good, lookup);
  assert.equal(good.reconstructedValidationPassed, true);
  assert.equal(good.revalidationStatus, "same_result");

  const badCapacity = toRecord(
    modernRow({
      title: "Corsair Vengeance DDR5 16GB kit",
      validationPassed: true,
    })
  );
  revalidateEvidenceRecord(badCapacity, lookup);
  assert.equal(badCapacity.reconstructedValidationPassed, false);
  assert.equal(badCapacity.revalidationStatus, "previously_passed_now_fails");
  assert.ok(
    badCapacity.reconstructedValidationReasons.some((r) =>
      r.includes("capacity")
    )
  );

  const missingWatch = toRecord(
    modernRow({
      watchName: "Unknown Watch",
      validationPassed: true,
    })
  );
  revalidateEvidenceRecord(missingWatch, lookup);
  assert.equal(missingWatch.revalidationStatus, "cannot_revalidate");
  assert.deepEqual(missingWatch.reconstructedValidationReasons, [
    "missing_current_watch_configuration",
  ]);
});

test("dedupe by product key preserves first-in-file tie and keeps no-key rows", () => {
  const records = [
    toRecord(
      modernRow({
        price: 100,
        productKey: "newegg:item:SAME",
        title: "Corsair Vengeance DDR5 32GB A",
      }),
      1
    ),
    toRecord(
      modernRow({
        price: 100,
        productKey: "newegg:item:SAME",
        title: "Corsair Vengeance DDR5 32GB B",
      }),
      2
    ),
    toRecord(
      modernRow({
        price: 90,
        productKey: null,
        title: "Corsair Vengeance DDR5 32GB C",
        url: "https://www.newegg.com/p/NOKEY1",
      }),
      3
    ),
  ];
  for (const r of records) {
    r.reconstructedValidationPassed = true;
  }
  const { keptForCandidate } = reconstructDedupeForScan(records);
  assert.equal(keptForCandidate.length, 2);
  assert.equal(records[0].reconstructedDedupeRole, "kept");
  assert.equal(records[1].reconstructedDedupeRole, "duplicate");
  assert.equal(records[2].reconstructedDedupeRole, "kept");
  assert.equal(
    keptForCandidate.find((r) => r.canonicalProductIdentity === "newegg:item:SAME")
      ?.price,
    100
  );
});

test("watch and product baseline contributor semantics, window, rounding, all-time", () => {
  const watches = [ddr5Watch()];
  const t1 = "2026-07-10T12:00:00.000Z";
  const t2 = "2026-07-10T12:15:00.000Z";
  const records = [];
  for (let i = 0; i < 3; i++) {
    records.push(
      toRecord(
        modernRow({
          checkedAt: t1,
          price: 100 + i,
          productKey: `newegg:item:W${i}`,
          title: "Corsair Vengeance DDR5 32GB kit",
        }),
        i + 1
      )
    );
  }
  records.push(
    toRecord(
      modernRow({
        checkedAt: t2,
        price: 50,
        productKey: "newegg:item:W0",
        title: "Corsair Vengeance DDR5 32GB kit",
        baselineAverage: 101,
      }),
      4
    )
  );

  const result = replayCurrentPolicy(records, { watches, windowSize: 2 });
  const watchKey = "newegg:DDR5 32GB Fixture";
  const watch = result.watchBaselines.get(watchKey);
  assert.ok(watch);
  assert.equal(watch.window.length, 2);
  assert.equal(watch.marketSampleSize, 2);
  assert.equal(watch.lowestSeen, 50);
  assert.equal(watch.highestSeen, 102);
  // Scan1 prices 100,101,102 then scan2 price 50 → window last 2 of [100,101,102,50] = [102,50]
  assert.deepEqual(watch.window, [102, 50]);
  assert.equal(watch.averagePrice, 76);

  const product = result.productBaselines.get("newegg:newegg:item:W0");
  assert.ok(product);
  assert.equal(product.lowestSeen, 50);
  assert.equal(product.highestSeen, 100);
});

test("zero/negative finite values accepted by production-compatible kernel; non-finite skipped", () => {
  const updatedZero = computeUpdatedBaseline(null, [0], "2026-07-01T00:00:00.000Z", 50);
  assert.equal(updatedZero.averagePrice, 0);
  assert.equal(updatedZero.lowestSeen, 0);

  const updatedNeg = computeUpdatedBaseline(null, [-5], "2026-07-01T00:00:00.000Z", 50);
  assert.equal(updatedNeg.averagePrice, -5);

  const skipped = computeUpdatedBaseline(null, [NaN, Infinity, null], "2026-07-01T00:00:00.000Z", 50);
  assert.equal(skipped, null);

  const watches = [ddr5Watch()];
  const records = [
    toRecord(
      modernRow({
        price: 0,
        title: "Corsair Vengeance DDR5 32GB kit",
        productKey: "newegg:item:ZERO1",
      })
    ),
  ];
  const result = replayCurrentPolicy(records, { watches });
  const watch = result.watchBaselines.get("newegg:DDR5 32GB Fixture");
  assert.ok(watch);
  assert.equal(watch.averagePrice, 0);
  assert.ok(result.pollution.nonPositiveFiniteAccepted >= 1);
});

test("no-update scan when no valid contributors", () => {
  const watches = [ddr5Watch()];
  const records = [
    toRecord(
      modernRow({
        title: "Wrong capacity DDR5 16GB",
        validationPassed: true,
        price: 40,
      })
    ),
  ];
  const result = replayCurrentPolicy(records, { watches });
  assert.equal(result.watchBaselines.size, 0);
});

test("pre-update baseline snapshots drive reconstructed candidate discounts", () => {
  const watches = [ddr5Watch()];
  const t1 = "2026-07-10T12:00:00.000Z";
  const t2 = "2026-07-10T12:15:00.000Z";
  // Seed baseline with expensive prices, then a cheap candidate
  const records = [];
  for (let i = 0; i < 12; i++) {
    records.push(
      toRecord(
        modernRow({
          checkedAt: t1,
          price: 200,
          productKey: `newegg:item:SEED${i}`,
          title: "Corsair Vengeance DDR5 32GB kit",
          baselineAverage: 200,
        }),
        i + 1
      )
    );
  }
  records.push(
    toRecord(
      modernRow({
        checkedAt: t2,
        price: 100,
        productKey: "newegg:item:DEAL1",
        title: "Corsair Vengeance DDR5 32GB kit",
        // Misleading post-update stored baseline
        baselineAverage: 100,
        marketSampleSize: 13,
      }),
      13
    )
  );

  const result = replayCurrentPolicy(records, { watches, windowSize: 50 });
  const deal = [...result.candidateAgg.values()].find(
    (c) => c.productKey === "newegg:item:DEAL1"
  );
  assert.ok(deal);
  assert.equal(deal.maxDiscountReconstructed, 50);
  assert.equal(deal.baselineAtMaxReconstructed, 200);
  // Stored max uses post-update artifact (100 → 0% discount)
  assert.equal(deal.storedMaxDiscount, 0);
});

test("cross-watch product baseline sharing within one retailer; cross-retailer isolation", () => {
  const watches = [
    ddr5Watch({ name: "Watch A" }),
    ddr5Watch({ name: "Watch B" }),
    {
      name: "Synthetic Watch",
      store: "synthetic-mart",
      url: "https://synthetic.example/search",
      targetPrice: 80,
      requirements: { generation: "DDR5", totalCapacityGB: 32, mustInclude: ["DDR5"] },
    },
  ];

  const sharedKey = "newegg:item:SHARED1";
  const records = [
    toRecord(
      modernRow({
        watchName: "Watch A",
        productKey: sharedKey,
        price: 100,
        title: "Corsair Vengeance DDR5 32GB kit",
        checkedAt: "2026-07-10T12:00:00.000Z",
      }),
      1
    ),
    toRecord(
      modernRow({
        watchName: "Watch B",
        productKey: sharedKey,
        price: 90,
        title: "Corsair Vengeance DDR5 32GB kit",
        checkedAt: "2026-07-10T12:15:00.000Z",
      }),
      2
    ),
  ];

  const neweggOnly = replayCurrentPolicy(records, { watches, windowSize: 50 });
  const withSynthetic = replayCurrentPolicy(
    [
      ...records,
      toRecord(
        modernRow({
          store: "synthetic-mart",
          watchName: "Synthetic Watch",
          productKey: sharedKey,
          price: 10,
          title: "Corsair Vengeance DDR5 32GB kit",
          url: "https://synthetic.example/item/SHARED1",
          checkedAt: "2026-07-10T12:00:00.000Z",
        }),
        3
      ),
    ],
    { watches, windowSize: 50 }
  );

  const neweggProductKey = `newegg:${sharedKey}`;
  assert.deepEqual(
    neweggOnly.productBaselines.get(neweggProductKey),
    withSynthetic.productBaselines.get(neweggProductKey)
  );
  assert.ok(withSynthetic.productBaselines.has(`synthetic-mart:${sharedKey}`));
  assert.notEqual(
    withSynthetic.productBaselines.get(`synthetic-mart:${sharedKey}`).averagePrice,
    withSynthetic.productBaselines.get(neweggProductKey).averagePrice
  );

  // Watch baselines for Newegg unchanged by synthetic rows
  assert.deepEqual(
    neweggOnly.watchBaselines.get("newegg:Watch A"),
    withSynthetic.watchBaselines.get("newegg:Watch A")
  );
  assert.deepEqual(
    neweggOnly.watchBaselines.get("newegg:Watch B"),
    withSynthetic.watchBaselines.get("newegg:Watch B")
  );

  const neweggCand = [...neweggOnly.candidateAgg.values()]
    .filter((c) => c.retailer === "newegg")
    .map((c) => ({
      k: c.groupKey,
      d: c.maxDiscountReconstructed,
      p: c.priceAtMaxReconstructed,
    }))
    .sort((a, b) => a.k.localeCompare(b.k));
  const withSynthCand = [...withSynthetic.candidateAgg.values()]
    .filter((c) => c.retailer === "newegg")
    .map((c) => ({
      k: c.groupKey,
      d: c.maxDiscountReconstructed,
      p: c.priceAtMaxReconstructed,
    }))
    .sort((a, b) => a.k.localeCompare(b.k));
  assert.deepEqual(neweggCand, withSynthCand);
});

test("stored/reconstructed comparisons including missing keys", () => {
  const reconstructedWatch = new Map([
    [
      "newegg:Watch A",
      {
        averagePrice: 100,
        marketSampleSize: 2,
        lowestSeen: 90,
        highestSeen: 110,
        window: [90, 110],
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
    ],
  ]);
  const reconstructedProduct = new Map([
    [
      "newegg:newegg:item:X",
      {
        averagePrice: 95,
        marketSampleSize: 1,
        lowestSeen: 95,
        highestSeen: 95,
        window: [95],
        updatedAt: "2026-07-10T12:00:00.000Z",
      },
    ],
  ]);

  const comparison = compareBaselineMaps({
    storedWatch: {
      "newegg:Watch A": {
        averagePrice: 120,
        marketSampleSize: 2,
        lowestSeen: 50,
        highestSeen: 110,
        window: [100, 140],
        updatedAt: "2026-07-09T12:00:00.000Z",
      },
      "newegg:Watch OnlyStored": {
        averagePrice: 200,
        marketSampleSize: 5,
        lowestSeen: 200,
        highestSeen: 200,
        window: [200, 200, 200, 200, 200],
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    },
    storedProduct: {},
    reconstructedWatch,
    reconstructedProduct,
    revalidationCounts: { previously_passed_now_fails: 3 },
  });

  assert.equal(comparison.watch.storedOnly, 1);
  assert.equal(comparison.watch.both, 1);
  assert.equal(comparison.product.reconstructedOnly, 1);
  assert.ok(comparison.watch.materialDifferences >= 1);
  assert.match(
    redactProductBaselineKey("newegg:newegg:item:SECRET123"),
    /newegg:newegg:item:…[a-f0-9]{8}/
  );
});

test("material discount change threshold is 10pp and reporting-only", () => {
  assert.equal(MATERIAL_DISCOUNT_DELTA_POINTS, 10);
  assert.equal(isMaterialDiscountChange(50, 59.9), false);
  assert.equal(isMaterialDiscountChange(50, 60), true);
  assert.equal(isMaterialDiscountChange(50, 40), true);

  assert.equal(
    classifyCandidateDelta({
      storedMaxDiscount: 55,
      maxDiscountReconstructed: 55,
      reconstructedCredible: true,
    }),
    "remains_materially_anomalous"
  );
  assert.equal(
    classifyCandidateDelta({
      storedMaxDiscount: 55,
      maxDiscountReconstructed: 70,
      reconstructedCredible: true,
    }),
    "materially_increases"
  );
  assert.equal(
    classifyCandidateDelta({
      storedMaxDiscount: 55,
      maxDiscountReconstructed: 40,
      reconstructedCredible: true,
    }),
    "materially_decreases"
  );
  assert.equal(
    classifyCandidateDelta({
      storedMaxDiscount: 70,
      maxDiscountReconstructed: null,
      reconstructedCredible: false,
      rejectReason: "rejected_by_current_validation",
    }),
    "rejected_by_current_validation"
  );
  assert.equal(
    classifyCandidateDelta({
      storedMaxDiscount: null,
      maxDiscountReconstructed: 60,
      reconstructedCredible: true,
    }),
    "appears_only_after_reconstruction"
  );
  assert.equal(
    classifyCandidateDelta({
      storedMaxDiscount: 60,
      maxDiscountReconstructed: null,
      reconstructedCredible: false,
      rejectReason: "insufficient_reconstructed_baseline",
    }),
    "insufficient_reconstructed_baseline"
  );
});

test("full report: malformed/blank JSONL, privacy, determinism, containment, non-mutation", async () => {
  const root = makeFixtureRoot();
  setLogRoot(path.join(root, "logs"));
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  const products = path.join(root, "data", "products.json");
  const baselines = path.join(root, "data", "baselines.json");
  const productBaselines = path.join(root, "data", "product-baselines.json");
  const logFile = path.join(root, "logs", "dealsniper-2026-07.log");
  fs.writeFileSync(logFile, "preexisting\n");

  writeJsonl(history, [
    "",
    "{not-json",
    modernRow({
      checkedAt: "2026-07-01T00:00:00.000Z",
      price: 200,
      productKey: "newegg:item:SEED1",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.001Z",
      price: 200,
      productKey: "newegg:item:SEED2",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.002Z",
      price: 200,
      productKey: "newegg:item:SEED3",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.003Z",
      price: 200,
      productKey: "newegg:item:SEED4",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.004Z",
      price: 200,
      productKey: "newegg:item:SEED5",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.005Z",
      price: 200,
      productKey: "newegg:item:SEED6",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.006Z",
      price: 200,
      productKey: "newegg:item:SEED7",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.007Z",
      price: 200,
      productKey: "newegg:item:SEED8",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.008Z",
      price: 200,
      productKey: "newegg:item:SEED9",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:00:00.009Z",
      price: 200,
      productKey: "newegg:item:SEED10",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 200,
    }),
    modernRow({
      checkedAt: "2026-07-01T00:15:00.000Z",
      price: 80,
      productKey: "newegg:item:DEAL",
      title: "Corsair Vengeance DDR5 32GB kit",
      baselineAverage: 80,
      url: "https://www.newegg.com/p/N82E16820239999",
    }),
    modernRow({
      checkedAt: "2026-07-01T00:30:00.000Z",
      price: 70,
      productKey: "newegg:item:FAIL",
      title: "Wrong capacity DDR5 16GB polluted",
      validationPassed: true,
      baselineAverage: 150,
      url: "https://www.newegg.com/p/N82E16820238888",
    }),
    // legacy-ish row without identity
    {
      checkedAt: "2026-07-02T00:00:00.000Z",
      store: "newegg",
      name: "DDR5 32GB Fixture",
      title: "Legacy Corsair Vengeance DDR5 32GB",
      url: "https://www.newegg.com/p/LEGACY1",
      price: 190,
      addToCart: true,
    },
  ]);

  fs.writeFileSync(products, JSON.stringify([ddr5Watch()], null, 2));
  fs.writeFileSync(
    baselines,
    JSON.stringify({
      "newegg:DDR5 32GB Fixture": {
        averagePrice: 150,
        marketSampleSize: 10,
        lowestSeen: 1,
        highestSeen: 300,
        window: [150, 150, 150, 150, 150, 150, 150, 150, 150, 150],
        updatedAt: "2026-07-20T00:00:00.000Z",
      },
    })
  );
  fs.writeFileSync(productBaselines, "{}");

  const before = snapshotInputs([
    history,
    products,
    baselines,
    productBaselines,
    logFile,
  ]);

  const { model, text } = await buildBaselineReconstructionReport({
    root,
    historyPaths: [history],
    productsPath: products,
    baselinesPath: baselines,
    productBaselinesPath: productBaselines,
  });

  const { text: text2 } = await buildBaselineReconstructionReport({
    root,
    historyPaths: [history],
    productsPath: products,
    baselinesPath: baselines,
    productBaselinesPath: productBaselines,
  });
  assert.equal(text, text2, "deterministic without --include-generated-at");

  assert.equal(model.coverage.blank, 1);
  assert.equal(model.coverage.malformed, 1);
  assert.ok(model.coverage.rowsProcessed >= 1);
  assert.ok(model.scanGrouping.groupCount >= 1);
  assert.match(text, /Historical validator versions were not persisted/);
  assert.match(text, /No live baseline or alert-policy change/);
  assert.match(text, /USD/);

  // Privacy: no raw URLs, item IDs, or product keys
  assert.doesNotMatch(text, /https:\/\/www\.newegg\.com/);
  assert.doesNotMatch(text, /N82E16820239999/);
  assert.doesNotMatch(text, /newegg:item:DEAL\b/);
  assert.doesNotMatch(text, /BOT_TOKEN|api\.telegram\.org/);

  // Redacted product keys present
  assert.match(text, /newegg:item:…[a-f0-9]{8}/);

  // Current validation failure excluded from reconstructed credible ranking
  assert.ok(
    (model.candidates.rejected_by_current_validation?.length ?? 0) >= 1
  );
  assert.ok(
    !(model.candidates.remains_materially_anomalous ?? []).some((row) =>
      (row.titleFragment || "").includes("Wrong capacity")
    )
  );
  assert.ok(model.revalidation.counts.previously_passed_now_fails >= 1);

  const after = snapshotInputs([
    history,
    products,
    baselines,
    productBaselines,
    logFile,
  ]);
  assertUnchanged(before, after);

  // Output containment
  const fixtureData = path.join(root, "data");
  const opts = { blockedDataDirs: [fixtureData, getRepositoryDataDir()] };
  assert.throws(
    () => writeReportOutput(text, path.join(fixtureData, "out.md"), opts),
    (error) => error.code === "OUTPUT_IN_DATA"
  );
  assert.throws(
    () =>
      writeReportOutput(
        text,
        path.join(fixtureData, "reports", "nested.md"),
        opts
      ),
    (error) => error.code === "OUTPUT_IN_DATA"
  );

  const outPath = path.join(root, "report-out.md");
  writeReportOutput(text, outPath, opts);
  assert.throws(
    () => writeReportOutput(text, outPath, opts),
    (error) => error.code === "OUTPUT_EXISTS"
  );

  assert.equal(
    isPathInsideDirectory(path.join(root, "data", "x"), path.join(root, "data")),
    true
  );
  assert.ok(getRepositoryDataDir().endsWith(`${path.sep}data`));
});

test("CLI parse supports options and rejects unknown flags", () => {
  const args = parseBaselineReconstructionArgs([
    "--from",
    "2026-07-01",
    "--to",
    "2026-07-31",
    "--history",
    "/tmp/a.jsonl",
    "--all-history",
  ]);
  assert.equal(args.from, "2026-07-01T00:00:00.000Z");
  assert.equal(args.to, "2026-07-31T23:59:59.999Z");
  assert.equal(args.historyPaths.length, 1);
  assert.equal(args.allHistory, true);
  assert.throws(
    () => parseBaselineReconstructionArgs(["--nope"]),
    (error) => error.code === "UNKNOWN_ARG"
  );
});

test("streamReplayHistory end-to-end with synthetic second retailer isolation", async () => {
  const root = makeFixtureRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  const watches = [
    ddr5Watch(),
    {
      name: "DDR5 32GB Fixture",
      store: "synthetic-mart",
      url: "https://synthetic.example/search",
      targetPrice: 80,
      requirements: {
        generation: "DDR5",
        totalCapacityGB: 32,
        mustInclude: ["DDR5"],
      },
    },
  ];

  writeJsonl(history, [
    modernRow({
      checkedAt: "2026-07-10T12:00:00.000Z",
      price: 150,
      productKey: "newegg:item:ISO1",
      title: "Corsair Vengeance DDR5 32GB kit",
    }),
    modernRow({
      checkedAt: "2026-07-10T12:00:00.000Z",
      store: "synthetic-mart",
      price: 11,
      productKey: "newegg:item:ISO1",
      title: "Corsair Vengeance DDR5 32GB kit",
      url: "https://synthetic.example/item/ISO1",
    }),
  ]);

  const replay = await streamReplayHistory([history], {
    watches,
    windowSize: 50,
  });
  assert.ok(replay.watchBaselines.has("newegg:DDR5 32GB Fixture"));
  assert.ok(replay.watchBaselines.has("synthetic-mart:DDR5 32GB Fixture"));
  assert.notEqual(
    replay.watchBaselines.get("newegg:DDR5 32GB Fixture").averagePrice,
    replay.watchBaselines.get("synthetic-mart:DDR5 32GB Fixture").averagePrice
  );
  assert.equal(replay.watchBaselines.get("newegg:DDR5 32GB Fixture").averagePrice, 150);
  assert.equal(
    replay.watchBaselines.get("synthetic-mart:DDR5 32GB Fixture").averagePrice,
    11
  );
});

test("rerank buckets sort stably", () => {
  const map = new Map();
  map.set("a", {
    correlationId: "bbbb",
    watchName: "W",
    retailer: "newegg",
    productKeyRedacted: "…aaaa",
    titleFragment: "x",
    observationCount: 1,
    storedMaxDiscount: 50,
    maxDiscountReconstructed: 50,
    reconstructedCredible: true,
    priceAtMaxReconstructed: 50,
    storedPriceAtMax: 50,
    storedBaselineAtMax: 100,
    baselineAtMaxReconstructed: 100,
    baselineSourceAtMax: "watch",
    sampleAtMaxReconstructed: 10,
    firstObservedAt: "2026-07-01T00:00:00.000Z",
    lastObservedAt: "2026-07-01T00:00:00.000Z",
    rejectReason: null,
  });
  map.set("b", {
    correlationId: "aaaa",
    watchName: "W",
    retailer: "newegg",
    productKeyRedacted: "…bbbb",
    titleFragment: "y",
    observationCount: 1,
    storedMaxDiscount: 50,
    maxDiscountReconstructed: 50,
    reconstructedCredible: true,
    priceAtMaxReconstructed: 50,
    storedPriceAtMax: 50,
    storedBaselineAtMax: 100,
    baselineAtMaxReconstructed: 100,
    baselineSourceAtMax: "watch",
    sampleAtMaxReconstructed: 10,
    firstObservedAt: "2026-07-01T00:00:00.000Z",
    lastObservedAt: "2026-07-01T00:00:00.000Z",
    rejectReason: null,
  });
  const ranked = rerankCandidates(map, { topN: 10 });
  assert.equal(ranked.remains_materially_anomalous[0].correlationId, "aaaa");
});
