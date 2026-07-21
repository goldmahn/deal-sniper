const path = require("path");
const crypto = require("crypto");
const { ASSUMED_CURRENCY } = require("./constants");
const {
  classifySchemaGeneration,
} = require("../historical-evidence/normalize");

function stableHash(material) {
  return crypto.createHash("sha256").update(String(material)).digest("hex");
}

function buildCorrelationId(watchName, productKey, url, title) {
  return stableHash(
    [watchName ?? "", productKey ?? "", url ?? "", title ?? ""].join("|")
  ).slice(0, 12);
}

function buildWatchKey(retailer, watchName) {
  return `${retailer}:${watchName}`;
}

/**
 * Normalize one history JSON object into an internal evidence record.
 * Raw title/url/productKey remain internal (_*) and must never be printed.
 */
function normalizeEvidenceRecord(raw, { sourceFile, sourceLine } = {}) {
  const retailer = raw.store ?? null;
  const watchName = raw.watchName ?? raw.name ?? null;
  const productKey =
    typeof raw.productKey === "string" && raw.productKey.length > 0
      ? raw.productKey
      : null;
  const title = typeof raw.title === "string" ? raw.title : null;
  const url = typeof raw.url === "string" ? raw.url : null;
  const price = raw.price;
  const schemaGeneration = classifySchemaGeneration(raw);

  return {
    source: "price-history-jsonl",
    retailer,
    sourceSchemaVersion: schemaGeneration,
    sourceFile: sourceFile ?? null,
    sourceLabel: sourceFile ? path.basename(sourceFile) : null,
    sourceLine: sourceLine ?? null,
    observedAt:
      typeof raw.checkedAt === "string" && raw.checkedAt.length > 0
        ? raw.checkedAt
        : null,
    scanKey: null,
    scanGroupingMethod: null,
    scanGroupingConfidence: null,
    watchName,
    watchKey:
      retailer && watchName ? buildWatchKey(retailer, watchName) : null,
    listingIdentity: url,
    canonicalProductIdentity: productKey,
    identitySource: raw.productKeySource ?? null,
    identityConfidence: raw.identityConfidence ?? null,
    _title: title,
    price: typeof price === "number" ? price : price == null ? null : price,
    currency: ASSUMED_CURRENCY,
    shippingAmount: null,
    effectivePrice: null,
    condition: null,
    availability: null,
    sellerIdentity: null,
    sellerType: null,
    storedValidationPassed:
      typeof raw.validationPassed === "boolean" ? raw.validationPassed : null,
    storedValidationReasons: Array.isArray(raw.validationReasons)
      ? raw.validationReasons.map(String)
      : [],
    reconstructedValidationPassed: null,
    reconstructedValidationReasons: [],
    storedDedupeRole: raw.dedupeRole ?? null,
    reconstructedDedupeRole: null,
    storedCandidateStatus:
      typeof raw.isWatchCandidate === "boolean" ? raw.isWatchCandidate : null,
    storedBaselineAverage:
      typeof raw.baselineAverage === "number" ? raw.baselineAverage : null,
    storedMarketSampleSize:
      typeof raw.marketSampleSize === "number" ? raw.marketSampleSize : null,
    storedAlert: typeof raw.alert === "boolean" ? raw.alert : null,
    correlationId: buildCorrelationId(watchName, productKey, url, title),
    evidenceProvenance: {
      currencyAssumed: ASSUMED_CURRENCY,
      unknownFields: [
        "shippingAmount",
        "effectivePrice",
        "condition",
        "availability",
        "sellerIdentity",
        "sellerType",
      ],
      storedBaselineAverageIsPostUpdate: true,
    },
  };
}

module.exports = {
  normalizeEvidenceRecord,
  buildWatchKey,
  buildCorrelationId,
  stableHash,
};
