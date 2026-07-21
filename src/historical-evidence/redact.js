const crypto = require("crypto");

function redactProductKey(productKey) {
  if (productKey == null || productKey === "") {
    return "(none)";
  }
  const text = String(productKey);
  const digest = crypto.createHash("sha256").update(text).digest("hex").slice(0, 8);
  const parts = text.split(":");
  if (parts.length >= 2) {
    return `${parts.slice(0, -1).join(":")}:…${digest}`;
  }
  return `…${digest}`;
}

/**
 * Short sanitized title fragment for optional correlation.
 * Strips URLs and keeps a bounded prefix.
 */
function redactTitleFragment(title, maxLen = 28) {
  if (title == null || String(title).trim() === "") {
    return "(none)";
  }
  const cleaned = String(title)
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return "(none)";
  }
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen)}…`;
}

function publicObservationFields(observation) {
  return {
    correlationId: observation.correlationId,
    sourceLabel: observation.sourceLabel,
    schemaGeneration: observation.schemaGeneration,
    checkedAt: observation.checkedAt,
    watchName: observation.watchName,
    store: observation.store,
    productKeyRedacted: redactProductKey(observation.productKey),
    productKeySource: observation.productKeySource,
    identityConfidence: observation.identityConfidence,
    price: observation.price,
    baselineAverage: observation.baselineAverage,
    marketSampleSize: observation.marketSampleSize,
    validationPassed: observation.validationPassed,
    isWatchCandidate: observation.isWatchCandidate,
    dedupeRole: observation.dedupeRole,
    alert: observation.alert,
    hasShippingText: observation.hasShippingText,
    priceToBaselineRatio: observation.priceToBaselineRatio,
    discountFromBaselinePercent: observation.discountFromBaselinePercent,
    grouping: observation.grouping,
    groupingConfidence: observation.groupingConfidence,
    titleFragment: redactTitleFragment(observation._title),
  };
}

module.exports = {
  redactProductKey,
  redactTitleFragment,
  publicObservationFields,
};
