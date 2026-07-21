const crypto = require("crypto");
const path = require("path");
const {
  deriveBaselineRatios,
  isValidPositivePrice,
} = require("./ratios");
const { isImpossiblePrice } = require("../impossible-price");

const SCHEMA_LEGACY = "legacy";
const SCHEMA_MONTHLY_PRE_IDENTITY = "monthly-pre-identity";
const SCHEMA_MODERN_IDENTITY = "modern-identity";

function classifySchemaGeneration(raw) {
  if (
    raw.productKey != null ||
    raw.identityConfidence != null ||
    raw.dedupeRole != null ||
    raw.productKeySource != null
  ) {
    return SCHEMA_MODERN_IDENTITY;
  }
  if (
    raw.validationPassed != null ||
    raw.isWatchCandidate != null ||
    raw.baselineAverage != null ||
    raw.marketSampleSize != null
  ) {
    return SCHEMA_MONTHLY_PRE_IDENTITY;
  }
  return SCHEMA_LEGACY;
}

function stableHash(material) {
  return crypto.createHash("sha256").update(String(material)).digest("hex");
}

function buildCorrelationId(watchName, productKey, url, title) {
  const material = [
    watchName ?? "",
    productKey ?? "",
    url ?? "",
    title ?? "",
  ].join("|");
  return stableHash(material).slice(0, 12);
}

function buildGroupKey(observation) {
  const watchName = observation.watchName || "(unknown-watch)";
  if (observation.productKey) {
    return {
      groupKey: `${watchName}\0product:${observation.productKey}`,
      grouping: "productKey",
      groupingConfidence: "standard",
    };
  }
  const fallbackMaterial = [
    watchName,
    observation.url ?? "",
    observation.title ?? "",
  ].join("|");
  return {
    groupKey: `${watchName}\0fallback:${stableHash(fallbackMaterial).slice(0, 16)}`,
    grouping: "fallback-hash",
    groupingConfidence: "low",
  };
}

/** Thin wrapper around shared {@link isImpossiblePrice}. */
function hasImpossiblePrice(price, baselineAverage, marketSampleSize) {
  return isImpossiblePrice(price, { baselineAverage, marketSampleSize });
}

/**
 * Normalize one JSONL object into a stable internal observation.
 * Does not retain full URL or full title.
 */
function normalizeObservation(raw, { sourceFile, sourceLabel } = {}) {
  const schemaGeneration = classifySchemaGeneration(raw);
  const watchName = raw.watchName ?? raw.name ?? null;
  const store = raw.store ?? null;
  const productKey =
    typeof raw.productKey === "string" && raw.productKey.length > 0
      ? raw.productKey
      : null;
  const price = raw.price;
  const baselineAverage = raw.baselineAverage;
  const marketSampleSize =
    typeof raw.marketSampleSize === "number" ? raw.marketSampleSize : null;
  const ratios = deriveBaselineRatios(price, baselineAverage);
  const checkedAt =
    typeof raw.checkedAt === "string" && raw.checkedAt.length > 0
      ? raw.checkedAt
      : null;
  const normalizedBaseline =
    typeof baselineAverage === "number" ? baselineAverage : null;

  const observation = {
    sourceFile: sourceFile ?? null,
    sourceLabel: sourceLabel ?? (sourceFile ? path.basename(sourceFile) : null),
    schemaGeneration,
    checkedAt,
    watchName,
    store,
    productKey,
    productKeySource: raw.productKeySource ?? null,
    identityConfidence: raw.identityConfidence ?? null,
    price: typeof price === "number" ? price : price == null ? null : price,
    baselineAverage:
      typeof baselineAverage === "number"
        ? baselineAverage
        : baselineAverage == null
          ? null
          : baselineAverage,
    marketSampleSize,
    targetPrice: typeof raw.targetPrice === "number" ? raw.targetPrice : null,
    validationPassed:
      typeof raw.validationPassed === "boolean" ? raw.validationPassed : null,
    validationReasons: Array.isArray(raw.validationReasons)
      ? raw.validationReasons.map(String)
      : [],
    isWatchCandidate:
      typeof raw.isWatchCandidate === "boolean" ? raw.isWatchCandidate : null,
    dedupeRole: raw.dedupeRole ?? null,
    alert: typeof raw.alert === "boolean" ? raw.alert : null,
    hasShippingText:
      typeof raw.shippingText === "string" && raw.shippingText.length > 0,
    priceToBaselineRatio: ratios.priceToBaselineRatio,
    discountFromBaselinePercent: ratios.discountFromBaselinePercent,
    ratioFailureReason: ratios.reason,
    impossiblePrice: isImpossiblePrice(price, {
      baselineAverage: normalizedBaseline,
      marketSampleSize,
    }),
    usablePrice: isValidPositivePrice(price),
    // Private fields used only for grouping/redaction — stripped before report examples
    _url: typeof raw.url === "string" ? raw.url : null,
    _title: typeof raw.title === "string" ? raw.title : null,
  };

  observation.correlationId = buildCorrelationId(
    observation.watchName,
    observation.productKey,
    observation._url,
    observation._title
  );

  const grouping = buildGroupKey(observation);
  observation.groupKey = grouping.groupKey;
  observation.grouping = grouping.grouping;
  observation.groupingConfidence = grouping.groupingConfidence;

  return observation;
}

module.exports = {
  SCHEMA_LEGACY,
  SCHEMA_MONTHLY_PRE_IDENTITY,
  SCHEMA_MODERN_IDENTITY,
  classifySchemaGeneration,
  normalizeObservation,
  buildGroupKey,
  buildCorrelationId,
  hasImpossiblePrice,
};
