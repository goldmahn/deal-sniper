const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { evaluateDealConfidence } = require("../src/deal-confidence");
const {
  isInterestingConfidence,
  shouldAppendConfidenceAudit,
  buildAlertBlockedReason,
  buildConfidenceAuditRecord,
  maybeAppendConfidenceAudit,
  readConfidenceAuditRecords,
} = require("../src/confidence-audit");

function makeListing(overrides = {}) {
  return {
    checkedAt: "2026-06-24T22:56:43.237Z",
    watchName: "DDR5 32GB Newegg Test",
    store: "newegg",
    productKey: "newegg:item:TEST1",
    title: "DDR5 32GB Desktop Memory Model TEST-123",
    price: 100,
    identityConfidence: "high",
    validationPassed: true,
    targetPrice: null,
    ...overrides,
  };
}

function makeBaseline(averagePrice, marketSampleSize = 12) {
  return {
    averagePrice,
    marketSampleSize,
    lowestSeen: averagePrice,
    highestSeen: averagePrice,
  };
}

function evaluateListing(listing, baselines = {}) {
  return evaluateDealConfidence({
    product: listing,
    price: listing.price,
    baseline: baselines.product ?? makeBaseline(100, 12),
    watch: {
      name: listing.watchName,
      targetPrice: listing.targetPrice,
      baseline: baselines.watch ?? makeBaseline(100, 12),
    },
    checkedAt: listing.checkedAt,
  });
}

function withTempRoot(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "confidence-audit-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });

  try {
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("ordinary products are not audit-logged", () => {
  const listing = makeListing({ price: 95 });
  const confidence = evaluateListing(listing);

  assert.equal(confidence.shouldAlert, false);
  assert.equal(confidence.severity, "none");
  assert.ok(confidence.confidenceScore < 20);
  assert.equal(isInterestingConfidence(confidence), false);
  assert.equal(shouldAppendConfidenceAudit(confidence), false);

  withTempRoot((root) => {
    const record = maybeAppendConfidenceAudit({ listing, confidence, root });
    assert.equal(record, null);
    assert.deepEqual(readConfidenceAuditRecords(root), []);
  });
});

test("interesting non-alerts are logged", () => {
  const listing = makeListing({ price: 45 });
  const confidence = evaluateListing(listing);

  assert.equal(confidence.shouldAlert, false);
  assert.equal(confidence.severity, "interesting");
  assert.equal(shouldAppendConfidenceAudit(confidence), true);
  assert.equal(buildAlertBlockedReason(confidence), "below_alert_threshold");

  withTempRoot((root) => {
    const record = maybeAppendConfidenceAudit({ listing, confidence, root });

    assert.equal(record.shouldAlert, false);
    assert.equal(record.confidenceScore, confidence.confidenceScore);
    assert.equal(record.severity, "interesting");
    assert.equal(record.alertBlockedReason, "below_alert_threshold");
    assert.equal(record.watchName, listing.watchName);
    assert.equal(record.store, listing.store);
    assert.equal(record.productKey, listing.productKey);
    assert.equal(record.title, listing.title);
    assert.equal(record.price, 45);
    assert.equal(record.checkedAt, listing.checkedAt);
    assert.ok(Array.isArray(record.reasons));
    assert.ok(Array.isArray(record.riskFlags));

    const rows = readConfidenceAuditRecords(root);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].alertBlockedReason, "below_alert_threshold");
  });
});

test("blocked extreme deals are logged", () => {
  const listing = makeListing({
    price: 10,
    title: "DDR5 32GB Desktop Memory Renewed Model TEST-123",
    identityConfidence: "low",
    productKey: null,
  });
  const confidence = evaluateListing(listing);

  assert.equal(confidence.severity, "extreme");
  assert.equal(confidence.shouldAlert, false);
  assert.ok(confidence.riskFlags.length > 0);
  assert.equal(shouldAppendConfidenceAudit(confidence), true);
  assert.match(
    buildAlertBlockedReason(confidence),
    /extreme_discount_blocked_by_risk_flags/
  );

  withTempRoot((root) => {
    const record = maybeAppendConfidenceAudit({ listing, confidence, root });
    assert.equal(record.severity, "extreme");
    assert.equal(record.shouldAlert, false);
    assert.match(record.alertBlockedReason, /extreme_discount_blocked_by_risk_flags/);
    assert.ok(record.riskFlags.includes("refurbished_or_open_box"));
  });
});

test("missing, refurbished, and tiny-sample risks are captured", () => {
  const missingPrice = evaluateListing(makeListing({ price: null }));
  assert.ok(missingPrice.riskFlags.includes("missing_price"));
  assert.equal(shouldAppendConfidenceAudit(missingPrice), true);
  assert.match(buildAlertBlockedReason(missingPrice), /missing_price/);

  const refurbished = evaluateListing(
    makeListing({
      price: 10,
      title: "DDR5 32GB Desktop Memory Refurbished Model TEST-123",
    })
  );
  assert.ok(refurbished.riskFlags.includes("refurbished_or_open_box"));
  assert.equal(shouldAppendConfidenceAudit(refurbished), true);
  assert.match(
    buildAlertBlockedReason(refurbished),
    /refurbished_or_open_box/
  );

  const tinySampleListing = makeListing({ price: 10 });
  const tinySample = evaluateListing(tinySampleListing, {
    product: makeBaseline(100, 3),
    watch: makeBaseline(100, 4),
  });
  assert.ok(tinySample.riskFlags.includes("tiny_sample_size"));
  assert.equal(shouldAppendConfidenceAudit(tinySample), true);
  assert.equal(
    buildAlertBlockedReason(tinySample),
    "insufficient_baseline_sample"
  );

  withTempRoot((root) => {
    maybeAppendConfidenceAudit({
      listing: makeListing({ price: null }),
      confidence: missingPrice,
      root,
    });
    maybeAppendConfidenceAudit({
      listing: makeListing({
        price: 10,
        title: "DDR5 32GB Desktop Memory Refurbished Model TEST-123",
      }),
      confidence: refurbished,
      root,
    });
    maybeAppendConfidenceAudit({
      listing: tinySampleListing,
      confidence: tinySample,
      root,
    });

    const rows = readConfidenceAuditRecords(root);
    assert.equal(rows.length, 3);
    assert.ok(rows[0].riskFlags.includes("missing_price"));
    assert.ok(rows[1].riskFlags.includes("refurbished_or_open_box"));
    assert.ok(rows[2].riskFlags.includes("tiny_sample_size"));
  });
});

test("successful Telegram alerts are not audit-logged", () => {
  const listing = makeListing({ price: 10 });
  const confidence = evaluateListing(listing);

  assert.equal(confidence.shouldAlert, true);
  assert.equal(shouldAppendConfidenceAudit(confidence), false);
  assert.equal(
    shouldAppendConfidenceAudit(confidence, { telegramSent: true }),
    false
  );

  withTempRoot((root) => {
    const record = maybeAppendConfidenceAudit({
      listing,
      confidence,
      root,
      telegramSent: true,
    });
    assert.equal(record, null);
    assert.deepEqual(readConfidenceAuditRecords(root), []);
  });
});

test("buildConfidenceAuditRecord includes the required fields", () => {
  const listing = makeListing({ price: 45 });
  const confidence = evaluateListing(listing);
  const record = buildConfidenceAuditRecord(listing, confidence);

  assert.deepEqual(Object.keys(record).sort(), [
    "alertBlockedReason",
    "checkedAt",
    "confidenceScore",
    "price",
    "productKey",
    "reasons",
    "riskFlags",
    "severity",
    "shouldAlert",
    "store",
    "title",
    "watchName",
  ]);
});
