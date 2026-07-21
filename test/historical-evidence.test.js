const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const {
  buildHistoricalEvidenceReport,
  writeReportOutput,
  parseHistoricalEvidenceArgs,
  deriveBaselineRatios,
  discountBandId,
  normalizeObservation,
  classifySchemaGeneration,
  redactProductKey,
  redactTitleFragment,
  passesCredibilityGates,
  compareCandidates,
  resolveHistoryFiles,
  isPathInsideDirectory,
  getRepositoryDataDir,
} = require("../src/historical-evidence");
const {
  isImpossiblePrice,
  isSubDollarAgainstLargeBaseline,
} = require("../src/impossible-price");
const {
  getProductionLogPath,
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "her-v1-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  tempRoots.push(root);
  return root;
}

function writeJsonl(filePath, rows) {
  const body = rows
    .map((row) => (row === "" ? "" : typeof row === "string" ? row : JSON.stringify(row)))
    .join("\n");
  fs.writeFileSync(filePath, `${body}\n`);
}

function modernRow(overrides = {}) {
  return {
    checkedAt: "2026-07-10T12:00:00.000Z",
    watchName: "DDR5 32GB Newegg Test",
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
    modelNumber: "CMK32GX5M2B6000C30",
    normalizedUrl: "https://www.newegg.com/p/N82E16820236835",
    dedupeRole: "kept",
    dedupeGroupKey: "newegg:item:N82E16820236835",
    ...overrides,
  };
}

test("deriveBaselineRatios handles null/zero/negative/non-finite and above-baseline", () => {
  assert.equal(deriveBaselineRatios(null, 100).reason, "non_finite_price");
  assert.equal(deriveBaselineRatios(NaN, 100).reason, "non_finite_price");
  assert.equal(deriveBaselineRatios(-1, 100).reason, "negative_price");
  assert.equal(deriveBaselineRatios(0, 100).reason, "zero_price");
  assert.equal(deriveBaselineRatios(50, 0).reason, "zero_baseline");
  assert.equal(deriveBaselineRatios(50, -10).reason, "negative_baseline");
  assert.equal(deriveBaselineRatios(50, Infinity).reason, "non_finite_baseline");

  const below = deriveBaselineRatios(45, 100);
  assert.equal(below.priceToBaselineRatio, 0.45);
  assert.equal(below.discountFromBaselinePercent, 55);
  assert.equal(below.reason, null);

  const above = deriveBaselineRatios(120, 100);
  assert.equal(above.priceToBaselineRatio, 1.2);
  assert.equal(above.discountFromBaselinePercent, -20);
});

test("discount band boundaries are half-open except unbounded edges", () => {
  assert.equal(discountBandId(-0.01), "below_0");
  assert.equal(discountBandId(0), "0_20");
  assert.equal(discountBandId(19.999), "0_20");
  assert.equal(discountBandId(20), "20_40");
  assert.equal(discountBandId(40), "40_60");
  assert.equal(discountBandId(60), "60_75");
  assert.equal(discountBandId(75), "75_85");
  assert.equal(discountBandId(85), "85_90");
  assert.equal(discountBandId(90), "90_plus");
  assert.equal(discountBandId(99), "90_plus");
});

test("schema classification distinguishes legacy, pre-identity, and modern", () => {
  assert.equal(
    classifySchemaGeneration({ price: 1, title: "x", url: "y" }),
    "legacy"
  );
  assert.equal(
    classifySchemaGeneration({
      price: 1,
      validationPassed: true,
      baselineAverage: 10,
    }),
    "monthly-pre-identity"
  );
  assert.equal(
    classifySchemaGeneration({
      price: 1,
      productKey: "newegg:item:1",
      identityConfidence: "high",
    }),
    "modern-identity"
  );
});

test("normalizeObservation derives ratios and strips private raw fields from public helpers", () => {
  const obs = normalizeObservation(modernRow({ price: 40, baselineAverage: 100 }), {
    sourceFile: "/tmp/price-history-2026-07.jsonl",
  });
  assert.equal(obs.schemaGeneration, "modern-identity");
  assert.equal(obs.priceToBaselineRatio, 0.4);
  assert.equal(obs.discountFromBaselinePercent, 60);
  assert.equal(obs.hasShippingText, true);
  assert.ok(obs._title);
  assert.equal(redactProductKey(obs.productKey), redactProductKey("newegg:item:N82E16820236835"));
  assert.match(redactProductKey(obs.productKey), /^newegg:item:…[a-f0-9]{8}$/);
  assert.match(redactTitleFragment(obs._title), /Corsair/);
  assert.doesNotMatch(redactTitleFragment(obs._title), /https?:/);
});

test("legacy record normalization uses name fallback and legacy schema", () => {
  const obs = normalizeObservation(
    {
      checkedAt: "2026-05-12T00:24:09.949Z",
      name: "Corsair DDR5 32GB",
      title: "Legacy listing",
      url: "https://example.test/item/1",
      price: 99,
      addToCart: true,
      isMarketplace: false,
    },
    { sourceFile: "/tmp/price-history.jsonl" }
  );
  assert.equal(obs.schemaGeneration, "legacy");
  assert.equal(obs.watchName, "Corsair DDR5 32GB");
  assert.equal(obs.grouping, "fallback-hash");
  assert.equal(obs.groupingConfidence, "low");
});

test("build report streams modern JSONL, ignores blank/malformed, stays deterministic", async () => {
  const root = makeFixtureRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [
    "",
    "{not-json",
    modernRow({
      checkedAt: "2026-07-01T00:00:00.000Z",
      price: 40,
      baselineAverage: 100,
      productKey: "newegg:item:AAAA",
    }),
    modernRow({
      checkedAt: "2026-07-02T00:00:00.000Z",
      price: 40,
      baselineAverage: 100,
      productKey: "newegg:item:AAAA",
      isWatchCandidate: false,
      dedupeRole: "duplicate",
    }),
    modernRow({
      checkedAt: "2026-07-03T00:00:00.000Z",
      watchName: "DDR5 64GB Newegg Test",
      price: 30,
      baselineAverage: 200,
      productKey: "newegg:item:BBBB",
      title: "G.Skill DDR5 64GB kit",
      url: "https://www.newegg.com/p/BBBB",
    }),
    modernRow({
      checkedAt: "2026-07-04T00:00:00.000Z",
      price: 10,
      baselineAverage: 100,
      validationPassed: false,
      validationReasons: ["missing generation: DDR5"],
      productKey: "newegg:item:CCCC",
      isWatchCandidate: false,
      dedupeRole: "not_applicable",
    }),
    modernRow({
      checkedAt: "2026-07-05T00:00:00.000Z",
      price: 0,
      baselineAverage: 100,
      productKey: "newegg:item:DDDD",
    }),
    modernRow({
      checkedAt: "2026-07-06T00:00:00.000Z",
      price: 90,
      baselineAverage: 100,
      identityConfidence: "low",
      productKey: "newegg:item:EEEE",
    }),
    modernRow({
      checkedAt: "2026-07-07T00:00:00.000Z",
      price: 50,
      baselineAverage: null,
      productKey: "newegg:item:FFFF",
    }),
  ]);

  fs.writeFileSync(
    path.join(root, "data", "products.json"),
    JSON.stringify([
      { name: "DDR5 32GB Newegg Test", store: "newegg", url: "https://example.test/a" },
      { name: "DDR5 64GB Newegg Test", store: "newegg", url: "https://example.test/b" },
    ])
  );
  fs.writeFileSync(
    path.join(root, "data", "baselines.json"),
    JSON.stringify({
      "newegg:DDR5 32GB Newegg Test": {
        averagePrice: 200,
        marketSampleSize: 50,
        lowestSeen: 40,
        highestSeen: 300,
        window: [200],
        updatedAt: "2026-07-10T00:00:00.000Z",
      },
    })
  );
  fs.writeFileSync(path.join(root, "data", "product-baselines.json"), "{}");
  writeJsonl(path.join(root, "data", "confidence-audit.jsonl"), [
    {
      checkedAt: "2026-07-18T10:00:00.000Z",
      watchName: "DDR4 64GB Newegg Test",
      store: "newegg",
      title: "Refurb kit",
      productKey: "newegg:item:ZZZZ",
      price: 100,
      confidenceScore: 20,
      severity: "none",
      reasons: ["interesting"],
      riskFlags: ["refurbished_or_open_box"],
      shouldAlert: false,
      alertBlockedReason: "blocked_by_risk_flags:refurbished_or_open_box",
    },
  ]);

  const first = await buildHistoricalEvidenceReport({
    root,
    historyPaths: [history],
  });
  const second = await buildHistoricalEvidenceReport({
    root,
    historyPaths: [history],
  });

  assert.equal(first.text, second.text);
  assert.match(first.text, /Historical Evidence Review v1/);
  assert.match(first.text, /malformed=1/);
  assert.match(first.text, /blank=1/);
  assert.match(first.text, /No live policy change justified/);
  assert.match(first.text, /priceToBaselineRatio = price \/ baselineAverage/);
  assert.doesNotMatch(first.text, /https:\/\/www\.newegg\.com\/p\/N82E/);
  assert.doesNotMatch(first.text, /newegg:item:AAAA\b/);
  assert.match(first.text, /newegg:item:…[a-f0-9]{8}/);
  assert.match(first.text, /insufficient for general policy calibration/i);
  assert.match(first.text, /retrospective anomaly candidate/i);

  const { model } = first;
  assert.equal(model.coverage.malformedLines, 1);
  assert.equal(model.coverage.blankLines, 1);
  assert.ok(model.rankings.credibleCandidates.length >= 1);
  assert.ok(
    model.rankings.credibleCandidates.every((c) => c.validationPassedAtMaxDiscount === true)
  );
  assert.ok(model.rankings.validationFailedExtreme.length >= 1);
  assert.ok(model.rankings.missingOrImpossiblePrice.length >= 1);
  assert.ok(model.rankings.insufficientBaseline.length >= 1);
  assert.ok(model.rankings.lowIdentityConfidence.length >= 1);

  // Distinct product ranking: AAAA appears twice but one group
  const aaaaGroups = model.rankings.credibleCandidates.filter((c) =>
    c.productKeyRedacted.includes("AAAA".slice(-4)) ||
    c.observationCount === 2
  );
  assert.ok(aaaaGroups.some((c) => c.observationCount === 2));
});

test("date filtering excludes rows outside the window", async () => {
  const root = makeFixtureRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [
    modernRow({ checkedAt: "2026-07-01T00:00:00.000Z", productKey: "newegg:item:1" }),
    modernRow({ checkedAt: "2026-07-15T00:00:00.000Z", productKey: "newegg:item:2", price: 40 }),
    modernRow({ checkedAt: "2026-07-20T00:00:00.000Z", productKey: "newegg:item:3" }),
  ]);
  fs.writeFileSync(path.join(root, "data", "products.json"), "[]");
  fs.writeFileSync(path.join(root, "data", "baselines.json"), "{}");
  fs.writeFileSync(path.join(root, "data", "product-baselines.json"), "{}");

  const { model } = await buildHistoricalEvidenceReport({
    root,
    historyPaths: [history],
    fromIso: "2026-07-10T00:00:00.000Z",
    toIso: "2026-07-16T23:59:59.999Z",
  });
  assert.equal(model.coverage.rowsInDateWindow, 1);
  assert.equal(model.coverage.validRows, 3);
});

test("missing history fails; missing optional baselines/audit still works", async () => {
  const root = makeFixtureRoot();
  await assert.rejects(
    () => buildHistoricalEvidenceReport({ root }),
    (error) => error.code === "MISSING_HISTORY"
  );

  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [modernRow()]);
  const { text } = await buildHistoricalEvidenceReport({
    root,
    historyPaths: [history],
  });
  assert.match(text, /Confidence-audit file missing|Records: 0|Appendix is empty/i);
});

test("resolveHistoryFiles defaults to latest monthly only", () => {
  const root = makeFixtureRoot();
  const dataDir = path.join(root, "data");
  fs.writeFileSync(path.join(dataDir, "price-history.jsonl"), "{}\n");
  fs.writeFileSync(path.join(dataDir, "price-history-2026-06.jsonl"), "{}\n");
  fs.writeFileSync(path.join(dataDir, "price-history-2026-07.jsonl"), "{}\n");

  const latest = resolveHistoryFiles({ root });
  assert.deepEqual(latest.map((p) => path.basename(p)), [
    "price-history-2026-07.jsonl",
  ]);

  const all = resolveHistoryFiles({ root, allHistory: true });
  assert.deepEqual(
    all.map((p) => path.basename(p)),
    [
      "price-history.jsonl",
      "price-history-2026-06.jsonl",
      "price-history-2026-07.jsonl",
    ]
  );
});

test("credibility gates exclude validation failures from credible ranking", () => {
  const failed = {
    priceAtMaxDiscount: 10,
    baselineAtMaxDiscount: 100,
    validationPassedAtMaxDiscount: false,
    impossiblePriceAtMaxDiscount: false,
    maxDiscount: 90,
  };
  assert.equal(passesCredibilityGates(failed).ok, false);
  assert.equal(passesCredibilityGates(failed).reason, "validation_not_passed");

  const ok = {
    ...failed,
    validationPassedAtMaxDiscount: true,
  };
  assert.equal(passesCredibilityGates(ok).ok, true);
});

test("stable tie-break ordering when discounts tie", () => {
  const a = {
    maxDiscount: 70,
    minPrice: 50,
    watchName: "A Watch",
    correlationId: "bbbb",
  };
  const b = {
    maxDiscount: 70,
    minPrice: 50,
    watchName: "A Watch",
    correlationId: "aaaa",
  };
  assert.ok(compareCandidates(b, a) < 0);
});

test("CLI parse supports repeatable history and rejects unknown flags", () => {
  const args = parseHistoricalEvidenceArgs([
    "--from",
    "2026-07-01",
    "--to",
    "2026-07-31",
    "--history",
    "/tmp/a.jsonl",
    "--history",
    "/tmp/b.jsonl",
    "--all-history",
  ]);
  assert.equal(args.from, "2026-07-01T00:00:00.000Z");
  assert.equal(args.to, "2026-07-31T23:59:59.999Z");
  assert.equal(args.historyPaths.length, 2);
  assert.equal(args.allHistory, true);

  assert.throws(
    () => parseHistoricalEvidenceArgs(["--nope"]),
    (error) => error.code === "UNKNOWN_ARG"
  );
});

test("sub-dollar prices against strong baselines are impossible and excluded from credible ranking", async () => {
  const root = makeFixtureRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [
    modernRow({
      checkedAt: "2026-07-10T00:00:00.000Z",
      price: 0.99,
      baselineAverage: 199.99,
      marketSampleSize: 50,
      productKey: "newegg:item:SUBDOLLAR1",
      title: "Suspicious sub-dollar listing",
      url: "https://www.newegg.com/p/SUBDOLLAR1",
      validationPassed: true,
      isWatchCandidate: true,
    }),
    modernRow({
      checkedAt: "2026-07-11T00:00:00.000Z",
      price: 80,
      baselineAverage: 100,
      marketSampleSize: 50,
      productKey: "newegg:item:NORMAL1",
      title: "Normal credible candidate listing",
      url: "https://www.newegg.com/p/NORMAL1",
      validationPassed: true,
      isWatchCandidate: true,
    }),
    // Below $1 but weak sample — not the live strong-baseline gate
    modernRow({
      checkedAt: "2026-07-12T00:00:00.000Z",
      price: 0.5,
      baselineAverage: 100,
      marketSampleSize: 3,
      productKey: "newegg:item:WEAKSAMPLE",
      title: "Weak sample sub-dollar",
      url: "https://www.newegg.com/p/WEAKSAMPLE",
      validationPassed: true,
      isWatchCandidate: false,
    }),
  ]);
  fs.writeFileSync(path.join(root, "data", "products.json"), "[]");
  fs.writeFileSync(path.join(root, "data", "baselines.json"), "{}");
  fs.writeFileSync(path.join(root, "data", "product-baselines.json"), "{}");

  assert.equal(
    isSubDollarAgainstLargeBaseline(0.99, 199.99),
    true
  );
  assert.equal(isImpossiblePrice(0.99, { baselineAverage: 199.99, marketSampleSize: 50 }), true);
  assert.equal(isImpossiblePrice(0.99, { baselineAverage: 199.99, marketSampleSize: 3 }), false);

  const obs = normalizeObservation(
    modernRow({
      price: 0.99,
      baselineAverage: 199.99,
      marketSampleSize: 50,
    })
  );
  assert.equal(obs.impossiblePrice, true);

  const { model, text } = await buildHistoricalEvidenceReport({
    root,
    historyPaths: [history],
  });

  assert.ok(
    model.rankings.credibleCandidates.every(
      (row) =>
        !(
          typeof row.priceAtMaxDiscount === "number" &&
          row.priceAtMaxDiscount > 0 &&
          row.priceAtMaxDiscount < 1 &&
          row.sampleSizeAtMaxDiscount >= 10 &&
          row.baselineAtMaxDiscount >= 50
        )
    )
  );
  assert.ok(
    model.rankings.missingOrImpossiblePrice.some(
      (row) =>
        typeof row.priceAtMaxDiscount === "number" &&
        row.priceAtMaxDiscount > 0 &&
        row.priceAtMaxDiscount < 1
    )
  );
  assert.ok(
    !model.rankings.credibleCandidates.some((row) =>
      (row.titleFragment || "").includes("Suspicious sub-dollar")
    )
  );
  assert.match(text, /impossible/i);
});

test("everWatchCandidate reflects isWatchCandidate, not alert eligibility", async () => {
  const root = makeFixtureRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [
    modernRow({
      productKey: "newegg:item:CAND1",
      isWatchCandidate: true,
      alert: false,
      price: 40,
      baselineAverage: 100,
    }),
    modernRow({
      productKey: "newegg:item:CAND1",
      isWatchCandidate: false,
      alert: false,
      price: 45,
      baselineAverage: 100,
      checkedAt: "2026-07-11T00:00:00.000Z",
    }),
  ]);
  fs.writeFileSync(path.join(root, "data", "products.json"), "[]");
  fs.writeFileSync(path.join(root, "data", "baselines.json"), "{}");
  fs.writeFileSync(path.join(root, "data", "product-baselines.json"), "{}");

  const { model, text } = await buildHistoricalEvidenceReport({
    root,
    historyPaths: [history],
  });

  const group = model.rankings.credibleCandidates.find(
    (row) => row.observationCount === 2
  );
  assert.ok(group);
  assert.equal(group.everWatchCandidate, true);
  assert.equal(group.candidateCount, 1);
  assert.equal(group.alertTrueCount, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(group, "everAlertEligible"), false);
  assert.match(text, /everWatchCandidate: true/);
  assert.match(text, /alertEligibility: unknown/);
  assert.doesNotMatch(text, /everAlertEligible/);
});

test("output path containment blocks repo/fixture data trees including nested paths", async () => {
  const root = makeFixtureRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [modernRow({ price: 40, baselineAverage: 100 })]);
  const beforeHash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(history))
    .digest("hex");
  const beforeStat = fs.statSync(history);

  const { text } = await buildHistoricalEvidenceReport({
    root,
    historyPaths: [history],
  });

  const fixtureData = path.join(root, "data");
  const opts = { blockedDataDirs: [fixtureData, getRepositoryDataDir()] };

  const out = path.join(root, "report-out.txt");
  writeReportOutput(text, out, opts);
  assert.ok(fs.existsSync(out));
  assert.throws(
    () => writeReportOutput(text, out, opts),
    (error) => error.code === "OUTPUT_EXISTS"
  );

  // Direct under data/
  assert.throws(
    () => writeReportOutput(text, path.join(fixtureData, "should-not-write.txt"), opts),
    (error) => error.code === "OUTPUT_IN_DATA"
  );
  // Nested under data/
  assert.throws(
    () =>
      writeReportOutput(
        text,
        path.join(fixtureData, "reports", "nested-report.md"),
        opts
      ),
    (error) => error.code === "OUTPUT_IN_DATA"
  );
  // Repository data tree (nested)
  assert.throws(
    () =>
      writeReportOutput(
        text,
        path.join(getRepositoryDataDir(), "reports", "nested-report.md"),
        opts
      ),
    (error) => error.code === "OUTPUT_IN_DATA"
  );

  // Sibling of data/ is allowed
  const sibling = path.join(root, "reports", "ok-report.md");
  writeReportOutput(text, sibling, opts);
  assert.ok(fs.existsSync(sibling));

  // Similarly named non-data directory is allowed
  const lookalike = path.join(root, "data-archive", "ok-report.md");
  writeReportOutput(text, lookalike, opts);
  assert.ok(fs.existsSync(lookalike));

  assert.equal(isPathInsideDirectory(path.join(fixtureData, "a", "b"), fixtureData), true);
  assert.equal(isPathInsideDirectory(path.join(root, "data-archive", "x"), fixtureData), false);
  assert.equal(isPathInsideDirectory(path.join(root, "reports", "x"), fixtureData), false);

  const afterHash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(history))
    .digest("hex");
  const afterStat = fs.statSync(history);
  assert.equal(afterHash, beforeHash);
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
});

test("unit tests do not touch production monthly log path while building report fixtures", async () => {
  const production = getProductionLogPath();
  const before = fs.existsSync(production)
    ? fs.statSync(production)
    : { size: 0, mtimeMs: 0 };

  const root = makeFixtureRoot();
  const history = path.join(root, "data", "price-history-2026-07.jsonl");
  writeJsonl(history, [modernRow()]);
  await buildHistoricalEvidenceReport({ root, historyPaths: [history] });

  const after = fs.existsSync(production)
    ? fs.statSync(production)
    : { size: 0, mtimeMs: 0 };
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeMs, before.mtimeMs);
});
