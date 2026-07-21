const {
  DISCOUNT_BANDS,
  discountBandId,
  isValidPositiveBaseline,
  isValidPositivePrice,
} = require("./ratios");
const { redactProductKey, redactTitleFragment } = require("./redact");

function createCounterMap() {
  return new Map();
}

function inc(map, key, by = 1) {
  if (key == null || key === "") {
    key = "(none)";
  }
  map.set(key, (map.get(key) || 0) + by);
}

function mapToSortedRows(map, { limit = Infinity } = {}) {
  return [...map.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return String(a.key).localeCompare(String(b.key));
    })
    .slice(0, limit);
}

function createEmptyAggregator() {
  return {
    rowsRead: 0,
    blankLines: 0,
    malformedLines: 0,
    validRows: 0,
    rowsInDateWindow: 0,
    earliestCheckedAt: null,
    latestCheckedAt: null,
    sourceFiles: new Map(),
    schemaGenerations: createCounterMap(),
    watches: createCounterMap(),
    validationPassByWatch: createCounterMap(),
    validationFailByWatch: createCounterMap(),
    validationUnknownByWatch: createCounterMap(),
    validationReasons: createCounterMap(),
    identityConfidence: createCounterMap(),
    missingProductKey: 0,
    withProductKey: 0,
    candidateTrue: 0,
    candidateFalse: 0,
    candidateUnknown: 0,
    dedupeRoles: createCounterMap(),
    alertTrue: 0,
    alertFalse: 0,
    alertUnknown: 0,
    usableBaselineRows: 0,
    missingBaselineRows: 0,
    sampleSizeBands: createCounterMap(),
    discountBands: Object.fromEntries(DISCOUNT_BANDS.map((b) => [b.id, 0])),
    impossiblePriceRows: 0,
    missingPriceRows: 0,
    groups: new Map(),
    productIdentityAcrossWatches: new Map(),
  };
}

function sampleSizeBand(sampleSize) {
  if (sampleSize == null || !Number.isFinite(sampleSize)) {
    return "unknown";
  }
  if (sampleSize < 1) return "0";
  if (sampleSize < 10) return "1-9";
  if (sampleSize < 25) return "10-24";
  if (sampleSize < 50) return "25-49";
  return "50+";
}

function passesDateFilter(checkedAt, fromIso, toIso) {
  if (!checkedAt) {
    // Exclude undated rows when a date filter is active; include when no filter
    return fromIso == null && toIso == null;
  }
  if (fromIso && checkedAt < fromIso) return false;
  if (toIso && checkedAt > toIso) return false;
  return true;
}

function updateGroup(aggregator, observation) {
  const key = observation.groupKey;
  let group = aggregator.groups.get(key);
  if (!group) {
    group = {
      groupKey: key,
      watchName: observation.watchName,
      store: observation.store,
      productKey: observation.productKey,
      productKeyRedacted: redactProductKey(observation.productKey),
      grouping: observation.grouping,
      groupingConfidence: observation.groupingConfidence,
      correlationId: observation.correlationId,
      titleFragment: redactTitleFragment(observation._title),
      observationCount: 0,
      candidateCount: 0,
      alertTrueCount: 0,
      validationPassedCount: 0,
      validationFailedCount: 0,
      identityConfidenceCounts: createCounterMap(),
      minPrice: null,
      maxDiscount: null,
      baselineAtMaxDiscount: null,
      sampleSizeAtMaxDiscount: null,
      checkedAtAtMaxDiscount: null,
      firstCheckedAt: null,
      lastCheckedAt: null,
      schemaGenerations: createCounterMap(),
      everWatchCandidate: false,
      sawMissingOrImpossiblePrice: false,
    };
    aggregator.groups.set(key, group);
  }

  group.observationCount += 1;
  if (observation.isWatchCandidate === true) {
    group.candidateCount += 1;
    group.everWatchCandidate = true;
  }
  if (observation.alert === true) {
    group.alertTrueCount += 1;
  }
  if (observation.validationPassed === true) {
    group.validationPassedCount += 1;
  } else if (observation.validationPassed === false) {
    group.validationFailedCount += 1;
  }
  inc(group.identityConfidenceCounts, observation.identityConfidence ?? "(none)");
  inc(group.schemaGenerations, observation.schemaGeneration);

  if (observation.checkedAt) {
    if (!group.firstCheckedAt || observation.checkedAt < group.firstCheckedAt) {
      group.firstCheckedAt = observation.checkedAt;
    }
    if (!group.lastCheckedAt || observation.checkedAt > group.lastCheckedAt) {
      group.lastCheckedAt = observation.checkedAt;
    }
  }

  if (isValidPositivePrice(observation.price)) {
    if (group.minPrice == null || observation.price < group.minPrice) {
      group.minPrice = observation.price;
    }
  } else if (observation.impossiblePrice || observation.price == null) {
    group.sawMissingOrImpossiblePrice = true;
    if (group.priceAtMaxDiscount == null && group.maxDiscount == null) {
      group.priceAtMaxDiscount = observation.price;
      group.baselineAtMaxDiscount = observation.baselineAverage;
      group.impossiblePriceAtMaxDiscount = Boolean(observation.impossiblePrice);
      group.validationPassedAtMaxDiscount = observation.validationPassed;
      group.identityConfidenceAtMaxDiscount = observation.identityConfidence;
      group.isWatchCandidateAtMaxDiscount = observation.isWatchCandidate;
      group.dedupeRoleAtMaxDiscount = observation.dedupeRole;
      group.correlationIdAtMaxDiscount = observation.correlationId;
      group.titleFragmentAtMaxDiscount = redactTitleFragment(observation._title);
      group.checkedAtAtMaxDiscount = observation.checkedAt;
      group.usableBaselineAtMaxDiscount = isValidPositiveBaseline(
        observation.baselineAverage
      );
    }
  }

  const discount = observation.discountFromBaselinePercent;
  if (
    typeof discount === "number" &&
    Number.isFinite(discount) &&
    (group.maxDiscount == null || discount > group.maxDiscount)
  ) {
    group.maxDiscount = discount;
    group.baselineAtMaxDiscount = observation.baselineAverage;
    group.sampleSizeAtMaxDiscount = observation.marketSampleSize;
    group.checkedAtAtMaxDiscount = observation.checkedAt;
    group.priceAtMaxDiscount = observation.price;
    group.validationPassedAtMaxDiscount = observation.validationPassed;
    group.identityConfidenceAtMaxDiscount = observation.identityConfidence;
    group.isWatchCandidateAtMaxDiscount = observation.isWatchCandidate;
    group.dedupeRoleAtMaxDiscount = observation.dedupeRole;
    group.impossiblePriceAtMaxDiscount = observation.impossiblePrice;
    group.usableBaselineAtMaxDiscount = isValidPositiveBaseline(
      observation.baselineAverage
    );
    group.correlationIdAtMaxDiscount = observation.correlationId;
    group.titleFragmentAtMaxDiscount = redactTitleFragment(observation._title);
  }
}

function noteProductAcrossWatches(aggregator, observation) {
  if (!observation.productKey) {
    return;
  }
  let entry = aggregator.productIdentityAcrossWatches.get(observation.productKey);
  if (!entry) {
    entry = {
      productKey: observation.productKey,
      productKeyRedacted: redactProductKey(observation.productKey),
      watches: new Set(),
      observationCount: 0,
    };
    aggregator.productIdentityAcrossWatches.set(observation.productKey, entry);
  }
  entry.observationCount += 1;
  if (observation.watchName) {
    entry.watches.add(observation.watchName);
  }
}

function ingestObservation(aggregator, observation, { fromIso, toIso } = {}) {
  aggregator.validRows += 1;

  const label = observation.sourceLabel || observation.sourceFile || "(unknown)";
  const fileStats = aggregator.sourceFiles.get(label) || {
    sourceLabel: label,
    sourceFile: observation.sourceFile,
    rows: 0,
  };
  fileStats.rows += 1;
  aggregator.sourceFiles.set(label, fileStats);

  if (!passesDateFilter(observation.checkedAt, fromIso, toIso)) {
    return false;
  }

  aggregator.rowsInDateWindow += 1;
  inc(aggregator.schemaGenerations, observation.schemaGeneration);
  inc(aggregator.watches, observation.watchName || "(unknown-watch)");

  if (observation.checkedAt) {
    if (
      !aggregator.earliestCheckedAt ||
      observation.checkedAt < aggregator.earliestCheckedAt
    ) {
      aggregator.earliestCheckedAt = observation.checkedAt;
    }
    if (
      !aggregator.latestCheckedAt ||
      observation.checkedAt > aggregator.latestCheckedAt
    ) {
      aggregator.latestCheckedAt = observation.checkedAt;
    }
  }

  const watch = observation.watchName || "(unknown-watch)";
  if (observation.validationPassed === true) {
    inc(aggregator.validationPassByWatch, watch);
  } else if (observation.validationPassed === false) {
    inc(aggregator.validationFailByWatch, watch);
    for (const reason of observation.validationReasons) {
      inc(aggregator.validationReasons, reason);
    }
  } else {
    inc(aggregator.validationUnknownByWatch, watch);
  }

  inc(
    aggregator.identityConfidence,
    observation.identityConfidence ?? "(none)"
  );
  if (observation.productKey) {
    aggregator.withProductKey += 1;
  } else {
    aggregator.missingProductKey += 1;
  }

  if (observation.isWatchCandidate === true) {
    aggregator.candidateTrue += 1;
  } else if (observation.isWatchCandidate === false) {
    aggregator.candidateFalse += 1;
  } else {
    aggregator.candidateUnknown += 1;
  }

  inc(aggregator.dedupeRoles, observation.dedupeRole ?? "(none)");

  if (observation.alert === true) {
    aggregator.alertTrue += 1;
  } else if (observation.alert === false) {
    aggregator.alertFalse += 1;
  } else {
    aggregator.alertUnknown += 1;
  }

  if (observation.price == null) {
    aggregator.missingPriceRows += 1;
  } else if (observation.impossiblePrice) {
    aggregator.impossiblePriceRows += 1;
  }

  if (isValidPositiveBaseline(observation.baselineAverage)) {
    aggregator.usableBaselineRows += 1;
    inc(aggregator.sampleSizeBands, sampleSizeBand(observation.marketSampleSize));
    const band = discountBandId(observation.discountFromBaselinePercent);
    if (band) {
      aggregator.discountBands[band] += 1;
    }
  } else {
    aggregator.missingBaselineRows += 1;
  }

  updateGroup(aggregator, observation);
  noteProductAcrossWatches(aggregator, observation);
  return true;
}

function dominantIdentityConfidence(group) {
  const rows = mapToSortedRows(group.identityConfidenceCounts);
  return rows[0]?.key ?? "(none)";
}

function finalizeGroup(group) {
  return {
    ...group,
    watches: undefined,
    identityConfidence: dominantIdentityConfidence(group),
    identityConfidenceCounts: mapToSortedRows(group.identityConfidenceCounts),
    schemaGenerations: mapToSortedRows(group.schemaGenerations),
    allValidationPassed:
      group.validationFailedCount === 0 && group.validationPassedCount > 0,
    anyValidationFailed: group.validationFailedCount > 0,
  };
}

module.exports = {
  createEmptyAggregator,
  ingestObservation,
  mapToSortedRows,
  sampleSizeBand,
  passesDateFilter,
  finalizeGroup,
  inc,
};
