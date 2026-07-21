/**
 * Observation-time ratio helpers for Historical Evidence Review.
 *
 * priceToBaselineRatio = price / baselineAverage
 * discountFromBaselinePercent = (1 - priceToBaselineRatio) * 100
 *
 * A discount of 55 means "55% below baseline", not "price is 55% of baseline".
 */

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidPositivePrice(price) {
  return isFiniteNumber(price) && price > 0;
}

function isValidPositiveBaseline(baselineAverage) {
  return isFiniteNumber(baselineAverage) && baselineAverage > 0;
}

/**
 * @returns {{
 *   priceToBaselineRatio: number|null,
 *   discountFromBaselinePercent: number|null,
 *   reason: string|null
 * }}
 */
function deriveBaselineRatios(price, baselineAverage) {
  if (!isFiniteNumber(price)) {
    return {
      priceToBaselineRatio: null,
      discountFromBaselinePercent: null,
      reason: "non_finite_price",
    };
  }
  if (price < 0) {
    return {
      priceToBaselineRatio: null,
      discountFromBaselinePercent: null,
      reason: "negative_price",
    };
  }
  if (price === 0) {
    return {
      priceToBaselineRatio: null,
      discountFromBaselinePercent: null,
      reason: "zero_price",
    };
  }
  if (!isFiniteNumber(baselineAverage)) {
    return {
      priceToBaselineRatio: null,
      discountFromBaselinePercent: null,
      reason: "non_finite_baseline",
    };
  }
  if (baselineAverage < 0) {
    return {
      priceToBaselineRatio: null,
      discountFromBaselinePercent: null,
      reason: "negative_baseline",
    };
  }
  if (baselineAverage === 0) {
    return {
      priceToBaselineRatio: null,
      discountFromBaselinePercent: null,
      reason: "zero_baseline",
    };
  }

  const priceToBaselineRatio = price / baselineAverage;
  const discountFromBaselinePercent = Number(
    ((1 - priceToBaselineRatio) * 100).toFixed(10)
  );

  return {
    priceToBaselineRatio: Number(priceToBaselineRatio.toFixed(10)),
    discountFromBaselinePercent,
    reason: null,
  };
}

const DISCOUNT_BANDS = [
  { id: "below_0", label: "Below 0% (at or above baseline)", min: -Infinity, max: 0 },
  { id: "0_20", label: "0–20%", min: 0, max: 20 },
  { id: "20_40", label: "20–40%", min: 20, max: 40 },
  { id: "40_60", label: "40–60%", min: 40, max: 60 },
  { id: "60_75", label: "60–75%", min: 60, max: 75 },
  { id: "75_85", label: "75–85%", min: 75, max: 85 },
  { id: "85_90", label: "85–90%", min: 85, max: 90 },
  { id: "90_plus", label: "90%+", min: 90, max: Infinity },
];

function discountBandId(discountFromBaselinePercent) {
  if (!isFiniteNumber(discountFromBaselinePercent)) {
    return null;
  }
  for (const band of DISCOUNT_BANDS) {
    if (
      discountFromBaselinePercent >= band.min &&
      discountFromBaselinePercent < band.max
    ) {
      return band.id;
    }
  }
  // Exactly +Infinity should not occur; treat 90+ inclusive at top via max Infinity
  return "90_plus";
}

module.exports = {
  isFiniteNumber,
  isValidPositivePrice,
  isValidPositiveBaseline,
  deriveBaselineRatios,
  DISCOUNT_BANDS,
  discountBandId,
};
