const { test } = require("node:test");
const assert = require("node:assert/strict");

const { evaluateDealConfidence } = require("../src/deal-confidence");

function makeProduct(overrides = {}) {
  return {
    title: "DDR5 32GB Desktop Memory Model TEST-123",
    url: "https://www.newegg.com/p/TEST1",
    productKey: "newegg:item:TEST1",
    identityConfidence: "high",
    validationPassed: true,
    targetPrice: null,
    watchName: "DDR5 32GB Newegg Test",
    store: "newegg",
    ...overrides,
  };
}

function makeBaseline(averagePrice, marketSampleSize = 10) {
  return {
    averagePrice,
    marketSampleSize,
    lowestSeen: averagePrice,
    highestSeen: averagePrice,
  };
}

function evaluate(overrides = {}) {
  const product = makeProduct(overrides.product);
  const price = Object.prototype.hasOwnProperty.call(overrides, "price")
    ? overrides.price
    : 100;

  return evaluateDealConfidence({
    product,
    price,
    baseline: overrides.baseline ?? makeBaseline(100, 12),
    watch: {
      name: "DDR5 32GB Newegg Test",
      targetPrice: product.targetPrice,
      baseline: overrides.watchBaseline ?? makeBaseline(100, 12),
      ...overrides.watch,
    },
    checkedAt: overrides.checkedAt ?? "2026-06-24T22:56:43.237Z",
  });
}

test("normal price scores low and does not alert", () => {
  const result = evaluate({ price: 95 });

  assert.equal(result.shouldAlert, false);
  assert.equal(result.severity, "none");
  assert.ok(result.confidenceScore < 20);
  assert.ok(result.riskFlags.length === 0);
});

test("below manual target adds confidence and alerts", () => {
  const result = evaluate({
    price: 75,
    product: { targetPrice: 80 },
  });

  assert.equal(result.shouldAlert, true);
  assert.ok(result.confidenceScore >= 40);
  assert.ok(["interesting", "strong", "extreme"].includes(result.severity));
  assert.ok(result.reasons.some((reason) => /manual target/i.test(reason)));
});

test("55% below baseline is interesting but does not alert", () => {
  const result = evaluate({ price: 45 });

  assert.equal(result.shouldAlert, false);
  assert.equal(result.severity, "interesting");
  assert.ok(result.confidenceScore >= 20);
  assert.ok(result.confidenceScore < 40);
  assert.ok(result.reasons.some((reason) => /55%/.test(reason)));
});

test("70% below baseline is strong and alerts", () => {
  const result = evaluate({ price: 30 });

  assert.equal(result.shouldAlert, true);
  assert.equal(result.severity, "strong");
  assert.ok(result.confidenceScore >= 40);
  assert.ok(result.reasons.some((reason) => /70%/.test(reason)));
});

test("85-90% below baseline reaches extreme and alerts when reliable", () => {
  const critical = evaluate({ price: 15 });
  assert.equal(critical.shouldAlert, true);
  assert.ok(critical.confidenceScore >= 60);
  assert.ok(critical.reasons.some((reason) => /85%/.test(reason)));

  const absurd = evaluate({ price: 10 });
  assert.equal(absurd.shouldAlert, true);
  assert.equal(absurd.severity, "extreme");
  assert.ok(absurd.confidenceScore >= 70);
  assert.ok(absurd.reasons.some((reason) => /90%/.test(reason)));
});

test("tiny baseline sample does not grant strong baseline confidence", () => {
  const result = evaluate({
    price: 10,
    baseline: makeBaseline(100, 3),
    watchBaseline: makeBaseline(100, 4),
  });

  assert.equal(result.shouldAlert, false);
  assert.ok(result.riskFlags.includes("tiny_sample_size"));
  assert.ok(result.confidenceScore < 40);
  assert.ok(
    result.reasons.some((reason) => /too small for strong confidence/i.test(reason))
  );
});

test("missing price is flagged and does not alert", () => {
  const result = evaluate({
    price: null,
    product: { targetPrice: 50 },
  });

  assert.equal(result.shouldAlert, false);
  assert.ok(result.riskFlags.includes("missing_price"));
  assert.equal(result.confidenceScore, 0);
});

test("refurbished or open-box titles add risk and block alerts", () => {
  const refurbished = evaluate({
    price: 10,
    product: {
      title: "DDR5 32GB Desktop Memory Refurbished Model TEST-123",
    },
  });

  assert.equal(refurbished.shouldAlert, false);
  assert.ok(refurbished.riskFlags.includes("refurbished_or_open_box"));

  const openBox = evaluate({
    price: 10,
    product: {
      title: "DDR5 32GB Desktop Memory Open-Box Model TEST-123",
    },
  });

  assert.equal(openBox.shouldAlert, false);
  assert.ok(openBox.riskFlags.includes("refurbished_or_open_box"));
});

test("extreme price with risk flags does not automatically alert", () => {
  const result = evaluate({
    price: 10,
    product: {
      title: "DDR5 32GB Desktop Memory Renewed Model TEST-123",
      identityConfidence: "low",
      productKey: null,
    },
  });

  assert.equal(result.severity, "extreme");
  assert.ok(result.riskFlags.length > 0);
  assert.equal(result.shouldAlert, false);
  assert.ok(
    result.reasons.some((reason) => /risk flags suggest unreliable data/i.test(reason))
  );
});

test("watch fallback still alerts at 90% when product sample is tiny", () => {
  const result = evaluate({
    price: 10,
    baseline: makeBaseline(100, 5),
    watchBaseline: makeBaseline(100, 12),
  });

  assert.equal(result.shouldAlert, true);
  assert.equal(result.severity, "extreme");
  assert.ok(!result.riskFlags.includes("tiny_sample_size"));
});

test("watch fallback does not alert at only 70% below", () => {
  const result = evaluate({
    price: 30,
    baseline: makeBaseline(100, 5),
    watchBaseline: makeBaseline(100, 12),
  });

  assert.equal(result.shouldAlert, false);
});
