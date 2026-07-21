const {
  isSubDollarAgainstLargeBaseline,
} = require("./impossible-price");

const MIN_BASELINE_SAMPLES = 10;

const DROP_TIER_55 = 0.55;
const DROP_TIER_70 = 0.7;
const DROP_TIER_85 = 0.85;
const DROP_TIER_90 = 0.9;

const POINTS_MANUAL_TARGET = 40;
const POINTS_DROP_55 = 20;
const POINTS_DROP_70 = 20;
const POINTS_DROP_85 = 20;
const POINTS_DROP_90 = 20;
const POINTS_WEAK_BASELINE_HINT = 10;

const REFURBISHED_PATTERN =
  /\b(refurbished|refurb|open[\s-]?box|used|pre[\s-]?owned|renewed)\b/i;

function isValidPrice(price) {
  return typeof price === "number" && Number.isFinite(price);
}

function isUsableBaseline(baseline) {
  return (
    baseline &&
    typeof baseline.averagePrice === "number" &&
    Number.isFinite(baseline.averagePrice) &&
    baseline.averagePrice > 0
  );
}

function hasStrongSample(baseline) {
  return (
    isUsableBaseline(baseline) &&
    (baseline.marketSampleSize ?? 0) >= MIN_BASELINE_SAMPLES
  );
}

function dropRatio(price, averagePrice) {
  return 1 - price / averagePrice;
}

function formatMoney(value) {
  return Number(value).toFixed(2).replace(/\.00$/, "");
}

function collectRiskFlags({ product, price, baseline, watchBaseline }) {
  const riskFlags = [];
  const title = product?.title;

  if (!isValidPrice(price)) {
    riskFlags.push("missing_price");
  } else if (price <= 0) {
    riskFlags.push("impossible_price");
  }

  if (title == null || String(title).trim() === "") {
    riskFlags.push("missing_title");
  } else if (REFURBISHED_PATTERN.test(title)) {
    riskFlags.push("refurbished_or_open_box");
  }

  if (product?.validationPassed === false) {
    riskFlags.push("suspicious_title_mismatch");
  }

  if (
    product?.identityConfidence != null &&
    product.identityConfidence !== "high"
  ) {
    riskFlags.push("low_identity_confidence");
  }

  if (!product?.productKey) {
    riskFlags.push("missing_product_key");
  }

  const hasAnyStrongBaseline =
    hasStrongSample(baseline) || hasStrongSample(watchBaseline);
  if (
    !hasAnyStrongBaseline &&
    (isUsableBaseline(baseline) || isUsableBaseline(watchBaseline))
  ) {
    riskFlags.push("tiny_sample_size");
  }

  const referenceAverage =
    (hasStrongSample(baseline) && baseline.averagePrice) ||
    (hasStrongSample(watchBaseline) && watchBaseline.averagePrice) ||
    null;

  if (
    isSubDollarAgainstLargeBaseline(price, referenceAverage)
  ) {
    riskFlags.push("impossible_price");
  }

  return [...new Set(riskFlags)];
}

function scoreManualTarget(price, product, watch, reasons) {
  const targetPrice = product?.targetPrice ?? watch?.targetPrice ?? null;

  if (targetPrice == null || !isValidPrice(price) || price > targetPrice) {
    return { points: 0, manualTargetMet: false };
  }

  reasons.push(
    `Price $${formatMoney(price)} is at or below manual target $${formatMoney(targetPrice)}.`
  );

  return { points: POINTS_MANUAL_TARGET, manualTargetMet: true };
}

function scoreBaselineDrop(price, baseline, reasons, { strong }) {
  if (!isUsableBaseline(baseline) || !isValidPrice(price)) {
    return {
      points: 0,
      dropPercent: null,
      reached70: false,
      reached90: false,
    };
  }

  const ratio = dropRatio(price, baseline.averagePrice);
  const dropPercent = Number((ratio * 100).toFixed(1));

  if (!strong) {
    if (ratio >= DROP_TIER_55) {
      reasons.push(
        `Price appears ${dropPercent}% below baseline average $${formatMoney(baseline.averagePrice)}, but sample size (${baseline.marketSampleSize ?? 0}) is below ${MIN_BASELINE_SAMPLES} and is too small for strong confidence.`
      );
      return {
        points: POINTS_WEAK_BASELINE_HINT,
        dropPercent,
        reached70: ratio >= DROP_TIER_70,
        reached90: ratio >= DROP_TIER_90,
      };
    }

    return {
      points: 0,
      dropPercent,
      reached70: false,
      reached90: false,
    };
  }

  let points = 0;

  if (ratio >= DROP_TIER_55) {
    points += POINTS_DROP_55;
    reasons.push(
      `Price is ${dropPercent}% below baseline average $${formatMoney(baseline.averagePrice)} (55%+ discount tier).`
    );
  }
  if (ratio >= DROP_TIER_70) {
    points += POINTS_DROP_70;
    reasons.push(
      `Discount reaches 70%+ below baseline (strong anomaly tier).`
    );
  }
  if (ratio >= DROP_TIER_85) {
    points += POINTS_DROP_85;
    reasons.push(
      `Discount reaches 85%+ below baseline (critical anomaly tier).`
    );
  }
  if (ratio >= DROP_TIER_90) {
    points += POINTS_DROP_90;
    reasons.push(
      `Discount reaches 90%+ below baseline (extreme anomaly tier).`
    );
  }

  return {
    points,
    dropPercent: ratio > 0 ? dropPercent : null,
    reached70: ratio >= DROP_TIER_70,
    reached90: ratio >= DROP_TIER_90,
  };
}

function severityFromScore(score) {
  if (score >= 70) {
    return "extreme";
  }
  if (score >= 40) {
    return "strong";
  }
  if (score >= 20) {
    return "interesting";
  }
  return "none";
}

function hasUnreliableData(riskFlags) {
  return riskFlags.some(
    (flag) =>
      flag === "missing_price" ||
      flag === "missing_title" ||
      flag === "suspicious_title_mismatch" ||
      flag === "refurbished_or_open_box" ||
      flag === "impossible_price" ||
      flag === "low_identity_confidence" ||
      flag === "missing_product_key"
  );
}

/**
 * Evaluate whether a candidate product price is anomalous enough to alert on.
 *
 * @param {object} args
 * @param {object} args.product Listing / product fields (title, targetPrice, validation, identity, …)
 * @param {number|null} args.price Candidate price
 * @param {object|null} args.baseline Preferred product-level baseline
 * @param {object|null} args.watch Watch config; may include `baseline` for watch/category fallback
 * @param {string|null} [args.checkedAt] Observation timestamp (reserved for future use)
 */
function evaluateDealConfidence({
  product,
  price,
  baseline,
  watch,
  checkedAt: _checkedAt,
}) {
  const reasons = [];
  const watchBaseline = watch?.baseline ?? null;
  const riskFlags = collectRiskFlags({
    product,
    price,
    baseline,
    watchBaseline,
  });

  let confidenceScore = 0;

  const manual = scoreManualTarget(price, product, watch, reasons);
  confidenceScore += manual.points;

  const productStrong = hasStrongSample(baseline);
  const watchStrong = hasStrongSample(watchBaseline);

  let productDrop = {
    points: 0,
    dropPercent: null,
    reached70: false,
    reached90: false,
  };
  let watchDrop = {
    points: 0,
    dropPercent: null,
    reached70: false,
    reached90: false,
  };

  if (productStrong) {
    productDrop = scoreBaselineDrop(price, baseline, reasons, { strong: true });
    confidenceScore += productDrop.points;
  } else if (watchStrong) {
    // Watch/category fallback: only the extreme (90%+) tier earns full confidence,
    // matching the existing anomaly-engine watch path.
    watchDrop = scoreBaselineDrop(price, watchBaseline, reasons, {
      strong: true,
    });
    if (watchDrop.reached90) {
      confidenceScore += watchDrop.points;
    } else if (watchDrop.dropPercent != null && watchDrop.dropPercent >= 55) {
      reasons.push(
        `Watch/category baseline shows a ${watchDrop.dropPercent}% discount, but fallback alerts require a 90%+ drop.`
      );
      confidenceScore += POINTS_WEAK_BASELINE_HINT;
    }
  } else if (isUsableBaseline(baseline)) {
    productDrop = scoreBaselineDrop(price, baseline, reasons, { strong: false });
    confidenceScore += productDrop.points;
  } else if (isUsableBaseline(watchBaseline)) {
    watchDrop = scoreBaselineDrop(price, watchBaseline, reasons, {
      strong: false,
    });
    confidenceScore += watchDrop.points;
  }

  confidenceScore = Math.max(0, Math.min(100, confidenceScore));
  const severity = severityFromScore(confidenceScore);
  const unreliable = hasUnreliableData(riskFlags);

  // Reproduce current alert policy:
  // - manual target always eligible when data is reliable
  // - product baseline: alert at 70%+ below with samples >= 10
  // - watch fallback: alert only at 90%+ below with samples >= 10
  // - extreme discounts with unreliable risk flags never auto-alert
  const baselineAlert =
    (productStrong && productDrop.reached70) ||
    (!productStrong && watchStrong && watchDrop.reached90);

  let shouldAlert =
    !unreliable && (manual.manualTargetMet || baselineAlert);

  if (severity === "extreme" && riskFlags.length > 0) {
    shouldAlert = false;
    if (!reasons.some((reason) => /risk flag/i.test(reason))) {
      reasons.push(
        "Extreme discount suppressed because risk flags suggest unreliable data."
      );
    }
  }

  if (confidenceScore === 0 && reasons.length === 0) {
    reasons.push("No manual target or baseline discount signals detected.");
  }

  return {
    confidenceScore,
    severity,
    shouldAlert,
    reasons,
    riskFlags,
  };
}

module.exports = {
  evaluateDealConfidence,
  MIN_BASELINE_SAMPLES,
};
