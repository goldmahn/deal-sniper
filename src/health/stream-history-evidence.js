const fs = require("fs");
const { priceHistoryPath, yearMonth } = require("../monthly-paths");
const { validateListingTitle } = require("../validation");
const {
  getScanWindowsFromEvents,
} = require("./history-metrics");

const DEFAULT_MAX_BATCHES = 8;
const REJECTION_SPIKE_THRESHOLD = 0.2;
const PRODUCT_KEY_MISSING_WARNING_RATE = 0.2;

/**
 * Sync chunked JSONL iteration — never loads the whole file into one string.
 */
function forEachJsonlLineSync(filePath, onLine) {
  const fd = fs.openSync(filePath, "r");
  try {
    let buffer = "";
    const chunk = Buffer.alloc(64 * 1024);
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      buffer += chunk.toString("utf8", 0, bytesRead);
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        onLine(line);
      }
    }
    if (buffer.length > 0) {
      onLine(buffer);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function rowPassesCurrentPolicy(row, watch) {
  if (!watch?.requirements || !row.title) {
    return row.validationPassed === true;
  }
  return validateListingTitle(row.title, watch.requirements).validationPassed;
}

function emptyWatchCounters() {
  return {
    listingsScraped: 0,
    listingsValid: 0,
    duplicatesCollapsed: 0,
    candidateFound: false,
    missingProductKey: 0,
    lowIdentity: 0,
    rejectedCurrentPolicy: 0,
    firstCheckedAt: null,
  };
}

function ensureWatchCounter(batchMap, watchName) {
  if (!batchMap.has(watchName)) {
    batchMap.set(watchName, emptyWatchCounters());
  }
  return batchMap.get(watchName);
}

function createEvidenceState({
  watches,
  baselines,
  logEvents = [],
  maxBatches = DEFAULT_MAX_BATCHES,
}) {
  const scanWindows = getScanWindowsFromEvents(logEvents);
  const watchByName = new Map(watches.map((watch) => [watch.name, watch]));
  const lowestSeenByWatch = new Map();
  for (const watch of watches) {
    const key = `${watch.store}:${watch.name}`;
    const lowest = baselines?.[key]?.lowestSeen;
    if (lowest != null) {
      lowestSeenByWatch.set(watch.name, lowest);
    }
  }

  return {
    watches,
    watchByName,
    baselines,
    scanWindows,
    useWindows: scanWindows.length > 0,
    maxBatches,
    lowestSeenByWatch,
    // batchKey -> Map(watchName -> counters)
    batchCounters: new Map(),
    // ordered batch keys when using windows (fixed); otherwise discovered checkedAt keys
    batchKeyOrder: scanWindows.length > 0
      ? scanWindows.map((window) => window.end)
      : [],
    checkedAtKeys: new Set(),
    productKeySamples: new Map(),
    latestBatchProductKeys: new Set(),
    // lowestSeen pollution tracking
    lowestSeenLiveFail: new Map(), // watchName -> sample
    lowestSeenHistoricalFail: new Map(),
    rowsRead: 0,
    blankLines: 0,
    malformedLines: 0,
    // Running latest-batch row buffer (bounded ≈ listings in one scan)
    latestBatchRows: [],
    latestBatchKey: null,
  };
}

function batchKeysForRow(state, checkedAt) {
  if (checkedAt == null) {
    return [];
  }
  if (state.useWindows) {
    const keys = [];
    for (const window of state.scanWindows) {
      if (checkedAt >= window.start && checkedAt <= window.end) {
        keys.push(window.end);
      }
    }
    return keys;
  }
  state.checkedAtKeys.add(checkedAt);
  return [checkedAt];
}

function ingestRow(state, row) {
  state.rowsRead += 1;
  const watchName = row.watchName ?? row.name ?? null;
  const checkedAt =
    typeof row.checkedAt === "string" && row.checkedAt.length > 0
      ? row.checkedAt
      : null;
  const title = typeof row.title === "string" ? row.title : null;
  const productKey =
    typeof row.productKey === "string" && row.productKey.length > 0
      ? row.productKey
      : null;
  const price = row.price;
  const validationPassed =
    typeof row.validationPassed === "boolean" ? row.validationPassed : null;
  const isWatchCandidate = row.isWatchCandidate === true;
  const dedupeRole = row.dedupeRole ?? null;
  const identityConfidence = row.identityConfidence ?? null;

  const watch = watchName ? state.watchByName.get(watchName) : null;
  const minimalRow = {
    watchName,
    checkedAt,
    title,
    productKey,
    price,
    validationPassed,
    isWatchCandidate,
    dedupeRole,
    identityConfidence,
  };
  const currentPassed = watch
    ? rowPassesCurrentPolicy(minimalRow, watch)
    : validationPassed === true;

  if (productKey) {
    state.productKeySamples.set(productKey, {
      title,
      watchName,
      productKey,
    });
  }

  // Retain only the chronologically latest batch's rows (not all history).
  if (state.useWindows) {
    const lastWindow = state.scanWindows[state.scanWindows.length - 1];
    if (
      lastWindow &&
      checkedAt != null &&
      checkedAt >= lastWindow.start &&
      checkedAt <= lastWindow.end
    ) {
      state.latestBatchRows.push(minimalRow);
      state.latestBatchKey = lastWindow.end;
    }
  } else if (checkedAt != null) {
    if (state.latestBatchKey == null || checkedAt > state.latestBatchKey) {
      state.latestBatchKey = checkedAt;
      state.latestBatchRows = [minimalRow];
    } else if (checkedAt === state.latestBatchKey) {
      state.latestBatchRows.push(minimalRow);
    }
  }

  const keys = batchKeysForRow(state, checkedAt);
  for (const batchKey of keys) {
    if (!state.batchCounters.has(batchKey)) {
      state.batchCounters.set(batchKey, new Map());
    }

    if (!watchName) {
      continue;
    }
    const counters = ensureWatchCounter(
      state.batchCounters.get(batchKey),
      watchName
    );
    counters.listingsScraped += 1;
    if (validationPassed === true) {
      counters.listingsValid += 1;
    }
    if (dedupeRole === "duplicate") {
      counters.duplicatesCollapsed += 1;
    }
    if (isWatchCandidate) {
      counters.candidateFound = true;
    }
    if (!productKey) {
      counters.missingProductKey += 1;
    }
    if (identityConfidence === "low") {
      counters.lowIdentity += 1;
    }
    if (!currentPassed) {
      counters.rejectedCurrentPolicy += 1;
    }
    if (counters.firstCheckedAt == null && checkedAt) {
      counters.firstCheckedAt = checkedAt;
    }
  }

  // lowestSeen pollution (historical): any in-file row at lowestSeen failing current validation
  if (watchName && watch && state.lowestSeenByWatch.has(watchName) && title) {
    const lowest = state.lowestSeenByWatch.get(watchName);
    if (price === lowest && !rowPassesCurrentPolicy(minimalRow, watch)) {
      state.lowestSeenHistoricalFail.set(watchName, {
        title,
        productKey,
        price: lowest,
      });
    }
  }
}

function summarizeCounters(counters, batchKey) {
  const scraped = counters.listingsScraped;
  const valid = counters.listingsValid;
  return {
    watchName: null,
    checkedAt: counters.firstCheckedAt ?? batchKey ?? null,
    listingsScraped: scraped,
    listingsValid: valid,
    validationRate: scraped > 0 ? valid / scraped : 0,
    duplicatesCollapsed: counters.duplicatesCollapsed,
    candidateFound: counters.candidateFound,
    missingProductKey: counters.missingProductKey,
    lowIdentity: counters.lowIdentity,
    rejected: scraped - valid,
    rejectedCurrentPolicy: counters.rejectedCurrentPolicy,
  };
}

function finalizeEvidence(state) {
  let orderedKeys;
  if (state.useWindows) {
    orderedKeys = state.batchKeyOrder;
  } else {
    orderedKeys = [...state.checkedAtKeys].sort((a, b) => a.localeCompare(b));
  }

  const latestBatchRows = state.latestBatchRows;
  const latestBatchProductKeys = new Set(
    latestBatchRows.map((row) => row.productKey).filter(Boolean)
  );

  // Live lowestSeen: re-check latest batch
  const lowestSeenAssessments = [];
  for (const watch of state.watches) {
    const lowest = state.lowestSeenByWatch.get(watch.name);
    if (lowest == null) {
      continue;
    }
    const atLowLatest = latestBatchRows.filter(
      (row) =>
        row.watchName === watch.name && row.price === lowest && row.title
    );
    const livePollution = atLowLatest.some(
      (row) => !rowPassesCurrentPolicy(row, watch)
    );
    const historicalSample = state.lowestSeenHistoricalFail.get(watch.name);
    const historicalPollution = Boolean(historicalSample);
    if (!livePollution && !historicalPollution) {
      continue;
    }
    lowestSeenAssessments.push({
      watchName: watch.name,
      lowestSeen: lowest,
      livePollution,
      historicalPollution,
      sampleTitle:
        historicalSample?.title ??
        atLowLatest[atLowLatest.length - 1]?.title ??
        null,
      productKey:
        historicalSample?.productKey ??
        atLowLatest[atLowLatest.length - 1]?.productKey ??
        null,
      reason: livePollution
        ? "latest scan batch contains lowestSeen listing(s) failing current validation"
        : "historical JSONL rows at lowestSeen fail current validation",
    });
  }

  // Watch batch histories (last maxBatches)
  const slicedKeys = orderedKeys.slice(-state.maxBatches);
  const watchBatchHistories = new Map();
  for (const watch of state.watches) {
    const history = [];
    for (const batchKey of slicedKeys) {
      const watchMap = state.batchCounters.get(batchKey);
      const counters = watchMap?.get(watch.name);
      if (!counters && state.useWindows) {
        // Empty window still produces a zero-scrape summary (matches prior behavior)
        history.push({
          watchName: watch.name,
          checkedAt: batchKey,
          listingsScraped: 0,
          listingsValid: 0,
          validationRate: 0,
          duplicatesCollapsed: 0,
          candidateFound: false,
          missingProductKey: 0,
          lowIdentity: 0,
          rejected: 0,
        });
        continue;
      }
      if (!counters) {
        continue;
      }
      const summary = summarizeCounters(counters, batchKey);
      summary.watchName = watch.name;
      if (summary.listingsScraped > 0 || summary.checkedAt != null) {
        history.push(summary);
      }
    }
    watchBatchHistories.set(
      watch.name,
      history.filter(
        (summary) => summary.listingsScraped > 0 || summary.checkedAt != null
      )
    );
  }

  // Rejection spikes using current-policy counters across ALL batches (not just last 8)
  const rejectionSpikes = [];
  for (const watch of state.watches) {
    const series = [];
    for (const batchKey of orderedKeys) {
      const counters = state.batchCounters.get(batchKey)?.get(watch.name);
      if (!counters || counters.listingsScraped === 0) {
        continue;
      }
      series.push({
        checkedAt: counters.firstCheckedAt ?? batchKey,
        scraped: counters.listingsScraped,
        rejected: counters.rejectedCurrentPolicy,
        rejectionRate:
          counters.listingsScraped > 0
            ? counters.rejectedCurrentPolicy / counters.listingsScraped
            : 0,
      });
    }
    if (series.length < 2) {
      continue;
    }
    const latest = series[series.length - 1];
    const priorRates = series.slice(0, -1).map((entry) => entry.rejectionRate);
    const priorMedian = median(priorRates);
    if (
      priorMedian != null &&
      latest.rejectionRate > priorMedian + REJECTION_SPIKE_THRESHOLD
    ) {
      rejectionSpikes.push({
        watchName: watch.name,
        scope: "live",
        latestRejectionRate: latest.rejectionRate,
        priorMedianRejectionRate: priorMedian,
      });
    }
  }

  // Product key issues from latest batch only
  const productKeyIssues = [];
  for (const watch of state.watches) {
    const watchRows = latestBatchRows.filter(
      (row) => row.watchName === watch.name
    );
    if (watchRows.length === 0) {
      continue;
    }
    const missing = watchRows.filter((row) => !row.productKey).length;
    const lowIdentity = watchRows.filter(
      (row) => row.identityConfidence === "low"
    ).length;
    const missingRate = missing / watchRows.length;
    const lowIdentityRate = lowIdentity / watchRows.length;
    if (
      missingRate >= PRODUCT_KEY_MISSING_WARNING_RATE ||
      lowIdentityRate >= PRODUCT_KEY_MISSING_WARNING_RATE
    ) {
      productKeyIssues.push({
        watchName: watch.name,
        scope: "live",
        missingProductKey: missing,
        lowIdentity,
        scraped: watchRows.length,
      });
    }
  }

  // Release heavy batch counter maps after derived outputs are built
  state.batchCounters.clear();

  return {
    watchBatchHistories,
    latestBatchRows,
    latestBatchProductKeys,
    productKeySamples: state.productKeySamples,
    lowestSeenAssessments,
    rejectionSpikes,
    productKeyIssues,
    scanWindows: state.scanWindows,
    stats: {
      rowsRead: state.rowsRead,
      blankLines: state.blankLines,
      malformedLines: state.malformedLines,
      batchCount: orderedKeys.length,
      retainedLatestBatchRows: latestBatchRows.length,
      productKeySampleCount: state.productKeySamples.size,
    },
  };
}

function median(values) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }
  return sorted[middle];
}

function ingestJsonlLine(state, line) {
  if (!line.trim()) {
    state.blankLines += 1;
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    state.malformedLines += 1;
    return;
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    state.malformedLines += 1;
    return;
  }
  ingestRow(state, parsed);
}

/**
 * Stream current-month price history into bounded health evidence.
 * Intentional difference vs legacy loader: blank/malformed lines are counted and skipped
 * instead of throwing on JSON.parse.
 */
function collectHealthHistoryEvidenceSync({
  root,
  ym = yearMonth(),
  watches,
  baselines,
  logEvents = [],
  maxBatches = DEFAULT_MAX_BATCHES,
}) {
  const state = createEvidenceState({
    watches,
    baselines,
    logEvents,
    maxBatches,
  });
  const historyPath = priceHistoryPath(root, ym);
  if (!fs.existsSync(historyPath)) {
    return finalizeEvidence(state);
  }
  forEachJsonlLineSync(historyPath, (line) => ingestJsonlLine(state, line));
  return finalizeEvidence(state);
}

/**
 * Same aggregation as the streaming path, over an in-memory row array (tests / oracle).
 */
function collectHealthHistoryEvidenceFromRows(
  rows,
  { watches, baselines, logEvents = [], maxBatches = DEFAULT_MAX_BATCHES } = {}
) {
  const state = createEvidenceState({
    watches,
    baselines,
    logEvents,
    maxBatches,
  });
  for (const row of rows ?? []) {
    if (row == null || typeof row !== "object") {
      state.malformedLines += 1;
      continue;
    }
    ingestRow(state, row);
  }
  return finalizeEvidence(state);
}

module.exports = {
  DEFAULT_MAX_BATCHES,
  forEachJsonlLineSync,
  collectHealthHistoryEvidenceSync,
  collectHealthHistoryEvidenceFromRows,
  REJECTION_SPIKE_THRESHOLD,
  PRODUCT_KEY_MISSING_WARNING_RATE,
};
