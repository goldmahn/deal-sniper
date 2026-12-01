const {
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
} = require("./constants");

function parseObservedAtMs(iso) {
  if (iso == null || iso === "") {
    return null;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Contiguous-row scan grouping.
 *
 * Preserves JSONL order. Splits on retailer/watch change or timestamp gap
 * above SCAN_CONTIGUOUS_GAP_MS. Merges millisecond-scale splits within a
 * contiguous same-watch run. Never merges across POLL_INTERVAL_MS.
 */
function assignScanGroups(records) {
  const groups = [];
  let current = null;

  function closeCurrent() {
    if (!current) {
      return;
    }
    const times = current.records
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
    if (times.some((t) => t == null) || current.records.some((r) => !r.observedAt)) {
      confidence = "low";
      method = "contiguous-watch+missing-timestamp";
    }
    if (spanMs != null && spanMs > SCAN_CONTIGUOUS_GAP_MS) {
      // Should not happen inside one group given split rules; mark low if it does.
      confidence = "low";
    }

    const scanKey = [
      current.retailer ?? "unknown",
      current.watchName ?? "unknown",
      current.records[0]?.observedAt ?? "unknown",
      String(current.records.length),
      String(current.startIndex),
    ].join("|");

    for (const record of current.records) {
      record.scanKey = scanKey;
      record.scanGroupingMethod = method;
      record.scanGroupingConfidence = confidence;
    }

    groups.push({
      scanKey,
      retailer: current.retailer,
      watchName: current.watchName,
      watchKey: current.watchKey,
      method,
      confidence,
      rowCount: current.records.length,
      timestampSpanMs: spanMs,
      identicalTimestamps: identicalTs,
      firstObservedAt: current.records[0]?.observedAt ?? null,
      lastObservedAt: current.records[current.records.length - 1]?.observedAt ?? null,
      startIndex: current.startIndex,
      records: current.records,
    });
    current = null;
  }

  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    const retailer = record.retailer;
    const watchName = record.watchName;
    const watchKey = record.watchKey;
    const ts = parseObservedAtMs(record.observedAt);

    if (!current) {
      current = {
        retailer,
        watchName,
        watchKey,
        records: [record],
        startIndex: i,
        lastTs: ts,
      };
      continue;
    }

    const sameWatch =
      current.retailer === retailer && current.watchName === watchName;
    let gap = null;
    if (current.lastTs != null && ts != null) {
      gap = Math.abs(ts - current.lastTs);
    }

    const shouldSplit =
      !sameWatch ||
      (gap != null && gap > SCAN_CONTIGUOUS_GAP_MS) ||
      (gap != null && gap >= POLL_INTERVAL_MS);

    if (shouldSplit) {
      closeCurrent();
      current = {
        retailer,
        watchName,
        watchKey,
        records: [record],
        startIndex: i,
        lastTs: ts,
      };
      continue;
    }

    current.records.push(record);
    if (ts != null) {
      current.lastTs = ts;
    }
  }

  closeCurrent();
  return groups;
}

function summarizeScanGrouping(groups) {
  const byConfidence = { high: 0, medium: 0, low: 0 };
  for (const g of groups) {
    byConfidence[g.confidence] = (byConfidence[g.confidence] ?? 0) + 1;
  }
  return {
    groupCount: groups.length,
    ambiguousOrLowConfidenceGroups: byConfidence.low + byConfidence.medium,
    byConfidence,
    contiguousGapMs: SCAN_CONTIGUOUS_GAP_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
}

module.exports = {
  assignScanGroups,
  summarizeScanGrouping,
  parseObservedAtMs,
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
};
