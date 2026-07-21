const fs = require("fs");
const readline = require("readline");

const { computeUpdatedBaseline } = require("../baselines");
const { normalizeEvidenceRecord } = require("./evidence");
const {
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
} = require("./constants");
const { parseObservedAtMs } = require("./scan-group");
const {
  revalidateEvidenceRecord,
  buildWatchLookup,
} = require("./revalidate");
const { reconstructDedupeForScan } = require("./reconstruct-dedupe");
const {
  redactProductKey,
  redactTitleFragment,
} = require("../historical-evidence/redact");
const {
  deriveBaselineRatios,
  isValidPositivePrice,
  isValidPositiveBaseline,
} = require("../historical-evidence/ratios");
const { isImpossiblePrice } = require("../impossible-price");

const DEFAULT_WINDOW_SIZE = Number(process.env.BASELINE_WINDOW_SIZE) || 50;

function cloneBaseline(entry) {
  if (!entry) {
    return null;
  }
  return {
    averagePrice: entry.averagePrice,
    marketSampleSize: entry.marketSampleSize,
    lowestSeen: entry.lowestSeen,
    highestSeen: entry.highestSeen,
    window: Array.isArray(entry.window) ? [...entry.window] : [],
    updatedAt: entry.updatedAt,
  };
}

function selectConfidenceBaseline(productBaseline, watchBaseline) {
  const productStrong =
    productBaseline &&
    typeof productBaseline.averagePrice === "number" &&
    productBaseline.averagePrice > 0 &&
    (productBaseline.marketSampleSize ?? 0) >= 10;
  if (productStrong) {
    return { baseline: productBaseline, baselineSource: "product" };
  }
  const watchStrong =
    watchBaseline &&
    typeof watchBaseline.averagePrice === "number" &&
    watchBaseline.averagePrice > 0 &&
    (watchBaseline.marketSampleSize ?? 0) >= 10;
  if (watchStrong) {
    return { baseline: watchBaseline, baselineSource: "watch" };
  }
  if (
    productBaseline &&
    typeof productBaseline.averagePrice === "number" &&
    productBaseline.averagePrice > 0
  ) {
    return { baseline: productBaseline, baselineSource: "product-weak" };
  }
  if (
    watchBaseline &&
    typeof watchBaseline.averagePrice === "number" &&
    watchBaseline.averagePrice > 0
  ) {
    return { baseline: watchBaseline, baselineSource: "watch-weak" };
  }
  return { baseline: null, baselineSource: null };
}

function passesDateFilter(observedAt, fromIso, toIso) {
  if (!observedAt) {
    return fromIso == null && toIso == null;
  }
  if (fromIso && observedAt < fromIso) return false;
  if (toIso && observedAt > toIso) return false;
  return true;
}

function shouldSplitGroup(current, record) {
  if (!current) {
    return false;
  }
  const sameWatch =
    current.retailer === record.retailer &&
    current.watchName === record.watchName;
  if (!sameWatch) {
    return true;
  }
  const ts = parseObservedAtMs(record.observedAt);
  if (current.lastTs != null && ts != null) {
    const gap = Math.abs(ts - current.lastTs);
    if (gap > SCAN_CONTIGUOUS_GAP_MS || gap >= POLL_INTERVAL_MS) {
      return true;
    }
  }
  return false;
}

function finalizeGroupMeta(buffer) {
  const times = buffer.records
    .map((r) => parseObservedAtMs(r.observedAt))
    .filter((t) => t != null);
  const minT = times.length ? Math.min(...times) : null;
  const maxT = times.length ? Math.max(...times) : null;
  const spanMs = minT != null && maxT != null ? maxT - minT : null;
  const identicalTs =
    times.length > 0 && times.every((t) => t === times[0]);

  let confidence = "high";
  let method = "contiguous-watch+timestamp-gap";
  if (spanMs != null && spanMs > 0 && spanMs <= SCAN_CONTIGUOUS_GAP_MS) {
    method = "contiguous-watch+ms-merge";
    confidence = "medium";
  }
  if (
    times.some((t) => t == null) ||
    buffer.records.some((r) => !r.observedAt)
  ) {
    confidence = "low";
    method = "contiguous-watch+missing-timestamp";
  }
  if (spanMs != null && spanMs > SCAN_CONTIGUOUS_GAP_MS) {
    confidence = "low";
  }

  const scanKey = [
    buffer.retailer ?? "unknown",
    buffer.watchName ?? "unknown",
    buffer.records[0]?.observedAt ?? "unknown",
    String(buffer.records.length),
    String(buffer.startIndex),
  ].join("|");

  for (const record of buffer.records) {
    record.scanKey = scanKey;
    record.scanGroupingMethod = method;
    record.scanGroupingConfidence = confidence;
  }

  return {
    scanKey,
    retailer: buffer.retailer,
    watchName: buffer.watchName,
    watchKey: buffer.watchKey,
    method,
    confidence,
    rowCount: buffer.records.length,
    timestampSpanMs: spanMs,
    identicalTimestamps: identicalTs,
    firstObservedAt: buffer.records[0]?.observedAt ?? null,
    lastObservedAt:
      buffer.records[buffer.records.length - 1]?.observedAt ?? null,
    startIndex: buffer.startIndex,
    records: buffer.records,
  };
}

function createReplayState({ windowSize = DEFAULT_WINDOW_SIZE } = {}) {
  return {
    watchBaselines: new Map(),
    productBaselines: new Map(),
    candidateAgg: new Map(),
    revalidationCounts: {
      previously_passed_now_fails: 0,
      previously_failed_now_passes: 0,
      same_result: 0,
      cannot_revalidate: 0,
      no_stored_result: 0,
    },
    reconstructedFailureReasons: new Map(),
    pollution: {
      previouslyPassedNowFails: 0,
      impossiblePrice: 0,
      missingWatchConfig: 0,
      weakIdentity: 0,
      excludedFromWatchBaseline: 0,
      excludedFromProductBaseline: 0,
      nonPositiveFiniteAccepted: 0,
    },
    grouping: {
      groupCount: 0,
      byConfidence: { high: 0, medium: 0, low: 0 },
      ambiguousOrLowConfidenceGroups: 0,
      contiguousGapMs: SCAN_CONTIGUOUS_GAP_MS,
      pollIntervalMs: POLL_INTERVAL_MS,
    },
    schemaCounts: new Map(),
    retailerCounts: new Map(),
    rowsProcessed: 0,
    blank: 0,
    malformed: 0,
    rowsRead: 0,
    windowSize,
  };
}

function bumpMap(map, key, by = 1) {
  map.set(key, (map.get(key) ?? 0) + by);
}

function processScanGroup(group, state) {
  const {
    keptForCandidate,
    candidate,
    duplicatesCollapsed,
    orderingApproximation,
  } = reconstructDedupeForScan(group.records);

  state.grouping.groupCount += 1;
  state.grouping.byConfidence[group.confidence] =
    (state.grouping.byConfidence[group.confidence] ?? 0) + 1;
  if (group.confidence === "low" || group.confidence === "medium") {
    state.grouping.ambiguousOrLowConfidenceGroups += 1;
  }

  const watchKey = group.watchKey;
  const watchBefore = cloneBaseline(
    state.watchBaselines.get(watchKey) ?? null
  );

  function ensureAgg(record) {
    const productKey = record.canonicalProductIdentity;
    const groupKey = `${record.watchName}\0${
      productKey
        ? `product:${productKey}`
        : `fallback:${record.correlationId}`
    }`;
    let agg = state.candidateAgg.get(groupKey);
    if (!agg) {
      agg = {
        groupKey,
        correlationId: record.correlationId,
        watchName: record.watchName,
        retailer: record.retailer,
        productKey,
        productKeyRedacted: redactProductKey(productKey),
        titleFragment: null,
        observationCount: 0,
        maxDiscountReconstructed: null,
        priceAtMaxReconstructed: null,
        baselineAtMaxReconstructed: null,
        sampleAtMaxReconstructed: null,
        baselineSourceAtMax: null,
        validationPassedAtMax: null,
        identityAtMax: null,
        firstObservedAt: null,
        lastObservedAt: null,
        impossibleAtMax: false,
        reconstructedCredible: false,
        rejectReason: null,
        storedMaxDiscount: null,
        storedPriceAtMax: null,
        storedBaselineAtMax: null,
        storedSampleAtMax: null,
      };
      state.candidateAgg.set(groupKey, agg);
    }
    return agg;
  }

  // Track stored historical evidence and current-validation rejects for all rows.
  for (const record of group.records) {
    const agg = ensureAgg(record);
    agg.observationCount += 1;
    if (!agg.firstObservedAt || record.observedAt < agg.firstObservedAt) {
      agg.firstObservedAt = record.observedAt;
    }
    if (!agg.lastObservedAt || record.observedAt > agg.lastObservedAt) {
      agg.lastObservedAt = record.observedAt;
    }
    if (!agg.titleFragment && record._title) {
      agg.titleFragment = redactTitleFragment(record._title);
    }

    const storedRatios = deriveBaselineRatios(
      record.price,
      record.storedBaselineAverage
    );
    if (
      typeof storedRatios.discountFromBaselinePercent === "number" &&
      (agg.storedMaxDiscount == null ||
        storedRatios.discountFromBaselinePercent > agg.storedMaxDiscount)
    ) {
      agg.storedMaxDiscount = storedRatios.discountFromBaselinePercent;
      agg.storedPriceAtMax = record.price;
      agg.storedBaselineAtMax = record.storedBaselineAverage;
      agg.storedSampleAtMax = record.storedMarketSampleSize;
    }

    if (record.reconstructedValidationPassed !== true) {
      if (!agg.reconstructedCredible) {
        agg.rejectReason = "rejected_by_current_validation";
      }
    }
  }

  for (const record of keptForCandidate) {
    const productKey = record.canonicalProductIdentity;
    const productBefore = productKey
      ? cloneBaseline(
          state.productBaselines.get(`${record.retailer}:${productKey}`) ??
            null
        )
      : null;
    const { baseline, baselineSource } = selectConfidenceBaseline(
      productBefore,
      watchBefore
    );
    const ratios = deriveBaselineRatios(
      record.price,
      baseline?.averagePrice ?? null
    );
    const impossible = isImpossiblePrice(record.price, {
      baselineAverage: baseline?.averagePrice ?? null,
      marketSampleSize: baseline?.marketSampleSize ?? null,
    });

    if (impossible) {
      state.pollution.impossiblePrice += 1;
    }
    if (record.identityConfidence && record.identityConfidence !== "high") {
      state.pollution.weakIdentity += 1;
    }
    if (
      typeof record.price === "number" &&
      Number.isFinite(record.price) &&
      record.price <= 0
    ) {
      state.pollution.nonPositiveFiniteAccepted += 1;
    }

    const agg = ensureAgg(record);

    const credible =
      isValidPositivePrice(record.price) &&
      isValidPositiveBaseline(baseline?.averagePrice) &&
      record.reconstructedValidationPassed === true &&
      !impossible &&
      typeof ratios.discountFromBaselinePercent === "number";

    if (!credible && !isValidPositiveBaseline(baseline?.averagePrice)) {
      if (!agg.reconstructedCredible) {
        agg.rejectReason =
          agg.rejectReason ?? "insufficient_reconstructed_baseline";
      }
    } else if (!credible && impossible) {
      if (!agg.reconstructedCredible) {
        agg.rejectReason = agg.rejectReason ?? "impossible_price";
      }
    }

    if (
      credible &&
      (agg.maxDiscountReconstructed == null ||
        ratios.discountFromBaselinePercent > agg.maxDiscountReconstructed)
    ) {
      agg.maxDiscountReconstructed = ratios.discountFromBaselinePercent;
      agg.priceAtMaxReconstructed = record.price;
      agg.baselineAtMaxReconstructed = baseline.averagePrice;
      agg.sampleAtMaxReconstructed = baseline.marketSampleSize ?? null;
      agg.baselineSourceAtMax = baselineSource;
      agg.validationPassedAtMax = true;
      agg.identityAtMax = record.identityConfidence;
      agg.impossibleAtMax = false;
      agg.reconstructedCredible = true;
      agg.rejectReason = null;
      agg.titleFragment = redactTitleFragment(record._title);
    }
  }

  if (candidate && keptForCandidate.length > 0) {
    const prices = keptForCandidate.map((r) => r.price);
    const updated = computeUpdatedBaseline(
      state.watchBaselines.get(watchKey),
      prices,
      candidate.observedAt,
      state.windowSize
    );
    if (updated) {
      state.watchBaselines.set(watchKey, updated);
    }
  } else {
    state.pollution.excludedFromWatchBaseline += group.records.length;
  }

  for (const record of keptForCandidate) {
    if (!record.canonicalProductIdentity) {
      state.pollution.excludedFromProductBaseline += 1;
      continue;
    }
    if (record.price === null || record.price === undefined) {
      continue;
    }
    const key = `${record.retailer}:${record.canonicalProductIdentity}`;
    const updated = computeUpdatedBaseline(
      state.productBaselines.get(key),
      [record.price],
      record.observedAt,
      state.windowSize
    );
    if (updated) {
      state.productBaselines.set(key, updated);
    }
  }

  for (const record of group.records) {
    const status = record.revalidationStatus ?? "cannot_revalidate";
    state.revalidationCounts[status] =
      (state.revalidationCounts[status] ?? 0) + 1;
    if (status === "previously_passed_now_fails") {
      state.pollution.previouslyPassedNowFails += 1;
    }
    if (record.reconstructedValidationPassed === false) {
      for (const reason of record.reconstructedValidationReasons ?? []) {
        bumpMap(state.reconstructedFailureReasons, reason);
      }
      if (
        (record.reconstructedValidationReasons ?? []).includes(
          "missing_current_watch_configuration"
        )
      ) {
        state.pollution.missingWatchConfig += 1;
      }
    }
    bumpMap(state.schemaCounts, record.sourceSchemaVersion ?? "unknown");
    bumpMap(state.retailerCounts, record.retailer ?? "unknown");
    state.rowsProcessed += 1;
  }

  // Bound memory: drop record payloads after the group is applied.
  group.records = null;
  void duplicatesCollapsed;
  void orderingApproximation;
}

/**
 * Stream history files and replay under current policy into in-memory baselines.
 * Does not write to disk. Holds only the current scan-group buffer plus aggregates.
 */
async function streamReplayHistory(
  historyFiles,
  {
    watches = [],
    fromIso = null,
    toIso = null,
    windowSize = DEFAULT_WINDOW_SIZE,
  } = {}
) {
  const watchByKey = buildWatchLookup(watches);
  const state = createReplayState({ windowSize });
  let buffer = null;
  let globalIndex = 0;

  function flushBuffer() {
    if (!buffer || buffer.records.length === 0) {
      buffer = null;
      return;
    }
    const group = finalizeGroupMeta(buffer);
    processScanGroup(group, state);
    buffer = null;
  }

  for (const file of historyFiles) {
    if (!fs.existsSync(file)) {
      const error = new Error(`History file not found: ${file}`);
      error.code = "HISTORY_MISSING";
      throw error;
    }
    const rl = readline.createInterface({
      input: fs.createReadStream(file, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    let lineNumber = 0;
    for await (const line of rl) {
      lineNumber += 1;
      if (!line.trim()) {
        state.blank += 1;
        continue;
      }
      let raw;
      try {
        raw = JSON.parse(line);
      } catch {
        state.malformed += 1;
        continue;
      }
      if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        state.malformed += 1;
        continue;
      }
      state.rowsRead += 1;
      const record = normalizeEvidenceRecord(raw, {
        sourceFile: file,
        sourceLine: lineNumber,
      });
      if (!passesDateFilter(record.observedAt, fromIso, toIso)) {
        continue;
      }
      revalidateEvidenceRecord(record, watchByKey);

      if (!buffer) {
        buffer = {
          retailer: record.retailer,
          watchName: record.watchName,
          watchKey: record.watchKey,
          records: [record],
          startIndex: globalIndex,
          lastTs: parseObservedAtMs(record.observedAt),
        };
        globalIndex += 1;
        continue;
      }

      if (shouldSplitGroup(buffer, record)) {
        flushBuffer();
        buffer = {
          retailer: record.retailer,
          watchName: record.watchName,
          watchKey: record.watchKey,
          records: [record],
          startIndex: globalIndex,
          lastTs: parseObservedAtMs(record.observedAt),
        };
        globalIndex += 1;
        continue;
      }

      buffer.records.push(record);
      const ts = parseObservedAtMs(record.observedAt);
      if (ts != null) {
        buffer.lastTs = ts;
      }
      globalIndex += 1;
    }
  }

  flushBuffer();

  return {
    watchBaselines: state.watchBaselines,
    productBaselines: state.productBaselines,
    candidateAgg: state.candidateAgg,
    groupsSummary: {
      groupCount: state.grouping.groupCount,
      ambiguousOrLowConfidenceGroups:
        state.grouping.ambiguousOrLowConfidenceGroups,
      byConfidence: state.grouping.byConfidence,
      contiguousGapMs: state.grouping.contiguousGapMs,
      pollIntervalMs: state.grouping.pollIntervalMs,
    },
    revalidation: {
      counts: state.revalidationCounts,
      leadingReconstructedFailureReasons: [
        ...state.reconstructedFailureReasons.entries(),
      ]
        .map(([key, count]) => ({ key, count }))
        .sort((a, b) => {
          if (b.count !== a.count) return b.count - a.count;
          return a.key.localeCompare(b.key);
        })
        .slice(0, 20),
    },
    pollution: {
      ...state.pollution,
      reconstructedFailureReasons: [
        ...state.reconstructedFailureReasons.entries(),
      ]
        .map(([key, count]) => ({ key, count }))
        .sort((a, b) => {
          if (b.count !== a.count) return b.count - a.count;
          return a.key.localeCompare(b.key);
        }),
    },
    schemaCounts: [...state.schemaCounts.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    retailerCounts: [...state.retailerCounts.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    rowsProcessed: state.rowsProcessed,
    blank: state.blank,
    malformed: state.malformed,
    rowsRead: state.rowsRead,
    windowSize: state.windowSize,
    groupCount: state.grouping.groupCount,
  };
}

/**
 * In-memory replay for unit tests that already hold normalized records.
 */
function replayCurrentPolicy(
  records,
  { watches, windowSize = DEFAULT_WINDOW_SIZE } = {}
) {
  const watchByKey = buildWatchLookup(watches);
  for (const record of records) {
    revalidateEvidenceRecord(record, watchByKey);
  }

  const state = createReplayState({ windowSize });
  let buffer = null;
  let globalIndex = 0;

  function flushBuffer() {
    if (!buffer || buffer.records.length === 0) {
      buffer = null;
      return;
    }
    const group = finalizeGroupMeta(buffer);
    processScanGroup(group, state);
    buffer = null;
  }

  for (const record of records) {
    if (!buffer) {
      buffer = {
        retailer: record.retailer,
        watchName: record.watchName,
        watchKey: record.watchKey,
        records: [record],
        startIndex: globalIndex,
        lastTs: parseObservedAtMs(record.observedAt),
      };
      globalIndex += 1;
      continue;
    }
    if (shouldSplitGroup(buffer, record)) {
      flushBuffer();
      buffer = {
        retailer: record.retailer,
        watchName: record.watchName,
        watchKey: record.watchKey,
        records: [record],
        startIndex: globalIndex,
        lastTs: parseObservedAtMs(record.observedAt),
      };
      globalIndex += 1;
      continue;
    }
    buffer.records.push(record);
    const ts = parseObservedAtMs(record.observedAt);
    if (ts != null) {
      buffer.lastTs = ts;
    }
    globalIndex += 1;
  }
  flushBuffer();

  return {
    watchBaselines: state.watchBaselines,
    productBaselines: state.productBaselines,
    candidateAgg: state.candidateAgg,
    groupsSummary: {
      groupCount: state.grouping.groupCount,
      ambiguousOrLowConfidenceGroups:
        state.grouping.ambiguousOrLowConfidenceGroups,
      byConfidence: state.grouping.byConfidence,
      contiguousGapMs: state.grouping.contiguousGapMs,
      pollIntervalMs: state.grouping.pollIntervalMs,
    },
    revalidation: {
      counts: state.revalidationCounts,
      leadingReconstructedFailureReasons: [
        ...state.reconstructedFailureReasons.entries(),
      ]
        .map(([key, count]) => ({ key, count }))
        .sort((a, b) => {
          if (b.count !== a.count) return b.count - a.count;
          return a.key.localeCompare(b.key);
        })
        .slice(0, 20),
    },
    pollution: state.pollution,
    windowSize: state.windowSize,
    groupCount: state.grouping.groupCount,
  };
}

module.exports = {
  streamReplayHistory,
  replayCurrentPolicy,
  selectConfidenceBaseline,
  cloneBaseline,
  shouldSplitGroup,
  DEFAULT_WINDOW_SIZE,
};
