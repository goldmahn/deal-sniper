const path = require("path");
const {
  appendConfidenceAuditRecord,
  readConfidenceAuditRecords,
  getConfidenceAuditPath,
} = require("./repositories/confidence-audit-repository");

const DEFAULT_ROOT = path.join(__dirname, "..");

const BLOCKING_RISK_FLAGS = new Set([
  "missing_price",
  "missing_title",
  "suspicious_title_mismatch",
  "refurbished_or_open_box",
  "impossible_price",
  "low_identity_confidence",
  "missing_product_key",
]);

function isInterestingConfidence(confidence) {
  return (
    (confidence.confidenceScore ?? 0) >= 20 ||
    confidence.severity !== "none" ||
    (confidence.riskFlags?.length ?? 0) > 0
  );
}

function buildAlertBlockedReason(confidence) {
  if (confidence.shouldAlert) {
    return null;
  }

  const riskFlags = confidence.riskFlags ?? [];
  const blockingFlags = riskFlags.filter((flag) => BLOCKING_RISK_FLAGS.has(flag));

  if (confidence.severity === "extreme" && riskFlags.length > 0) {
    return `extreme_discount_blocked_by_risk_flags:${riskFlags.join(",")}`;
  }

  if (blockingFlags.length > 0) {
    return `blocked_by_risk_flags:${blockingFlags.join(",")}`;
  }

  if (riskFlags.includes("tiny_sample_size")) {
    return "insufficient_baseline_sample";
  }

  if (
    confidence.severity === "interesting" ||
    (confidence.confidenceScore ?? 0) >= 20
  ) {
    return "below_alert_threshold";
  }

  if (riskFlags.length > 0) {
    return `blocked_by_risk_flags:${riskFlags.join(",")}`;
  }

  return "not_alertable";
}

function shouldAppendConfidenceAudit(confidence, { telegramSent = false } = {}) {
  if (telegramSent || confidence.shouldAlert) {
    return false;
  }

  return isInterestingConfidence(confidence);
}

function buildConfidenceAuditRecord(listing, confidence) {
  return {
    checkedAt: listing.checkedAt ?? null,
    watchName: listing.watchName ?? null,
    store: listing.store ?? null,
    productKey: listing.productKey ?? null,
    title: listing.title ?? null,
    price: listing.price ?? null,
    confidenceScore: confidence.confidenceScore,
    severity: confidence.severity,
    shouldAlert: confidence.shouldAlert,
    reasons: [...(confidence.reasons ?? [])],
    riskFlags: [...(confidence.riskFlags ?? [])],
    alertBlockedReason: buildAlertBlockedReason(confidence),
  };
}

function maybeAppendConfidenceAudit({
  listing,
  confidence,
  root = DEFAULT_ROOT,
  telegramSent = false,
  appendRecord = appendConfidenceAuditRecord,
}) {
  if (!shouldAppendConfidenceAudit(confidence, { telegramSent })) {
    return null;
  }

  const record = buildConfidenceAuditRecord(listing, confidence);
  appendRecord(root, record);
  return record;
}

module.exports = {
  isInterestingConfidence,
  buildAlertBlockedReason,
  shouldAppendConfidenceAudit,
  buildConfidenceAuditRecord,
  maybeAppendConfidenceAudit,
  readConfidenceAuditRecords,
  getConfidenceAuditPath,
};
