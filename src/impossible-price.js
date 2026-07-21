/**
 * Shared impossible-price heuristics used by live confidence scoring and
 * Historical Evidence Review.
 *
 * Live behavior selects a reference average only from strong baselines
 * (sample size >= 10), then applies {@link isSubDollarAgainstLargeBaseline}.
 * Historical Evidence applies the same numeric rule to the observation-time
 * baselineAverage when that row's marketSampleSize is also >= 10.
 */

const SUB_DOLLAR_PRICE_MAX = 1;
const LARGE_BASELINE_MIN = 50;
const STRONG_BASELINE_SAMPLES = 10;

/**
 * True when price is in (0, 1) and referenceAverage is finite and >= $50.
 * Callers decide which reference average to supply.
 */
function isSubDollarAgainstLargeBaseline(price, referenceAverage) {
  return (
    typeof price === "number" &&
    Number.isFinite(price) &&
    price > 0 &&
    price < SUB_DOLLAR_PRICE_MAX &&
    typeof referenceAverage === "number" &&
    Number.isFinite(referenceAverage) &&
    referenceAverage >= LARGE_BASELINE_MIN
  );
}

function hasStrongBaselineSample(sampleSize) {
  return (
    typeof sampleSize === "number" &&
    Number.isFinite(sampleSize) &&
    sampleSize >= STRONG_BASELINE_SAMPLES
  );
}

/**
 * Historical / general impossible-price check.
 * - Non-finite or <= 0 prices are impossible when present.
 * - Sub-dollar prices against a strong-sample baseline average >= $50 match
 *   the live confidence `impossible_price` safeguard.
 */
function isImpossiblePrice(price, { baselineAverage = null, marketSampleSize = null } = {}) {
  if (price == null) {
    return false;
  }
  if (typeof price !== "number" || !Number.isFinite(price)) {
    return true;
  }
  if (price <= 0) {
    return true;
  }
  if (
    hasStrongBaselineSample(marketSampleSize) &&
    isSubDollarAgainstLargeBaseline(price, baselineAverage)
  ) {
    return true;
  }
  return false;
}

module.exports = {
  SUB_DOLLAR_PRICE_MAX,
  LARGE_BASELINE_MIN,
  STRONG_BASELINE_SAMPLES,
  isSubDollarAgainstLargeBaseline,
  hasStrongBaselineSample,
  isImpossiblePrice,
};
