const crypto = require("crypto");
const { redactProductKey } = require("../historical-evidence/redact");

function redactWatchBaselineKey(key) {
  if (key == null || key === "") {
    return "(none)";
  }
  const text = String(key);
  const idx = text.indexOf(":");
  if (idx <= 0) {
    const digest = crypto.createHash("sha256").update(text).digest("hex").slice(0, 8);
    return `…${digest}`;
  }
  // Watch names are configured (not secrets); keep store + watch name for diagnosis.
  return text;
}

function redactProductBaselineKey(key) {
  if (key == null || key === "") {
    return "(none)";
  }
  const text = String(key);
  const idx = text.indexOf(":");
  if (idx <= 0) {
    return redactProductKey(text);
  }
  const store = text.slice(0, idx);
  const productKey = text.slice(idx + 1);
  return `${store}:${redactProductKey(productKey)}`;
}

function windowsEqual(a, b) {
  const wa = Array.isArray(a) ? a : [];
  const wb = Array.isArray(b) ? b : [];
  if (wa.length !== wb.length) {
    return false;
  }
  for (let i = 0; i < wa.length; i++) {
    if (wa[i] !== wb[i]) {
      return false;
    }
  }
  return true;
}

function percentDelta(stored, reconstructed) {
  if (
    typeof stored !== "number" ||
    !Number.isFinite(stored) ||
    typeof reconstructed !== "number" ||
    !Number.isFinite(reconstructed)
  ) {
    return null;
  }
  if (stored === 0) {
    return reconstructed === 0 ? 0 : null;
  }
  return Number((((reconstructed - stored) / Math.abs(stored)) * 100).toFixed(4));
}

function classifyDifference(row, { revalidationCounts } = {}) {
  if (row.presence === "stored_only") {
    return "missing_history_coverage";
  }
  if (row.presence === "reconstructed_only") {
    return "replay_approximation";
  }

  const policyFlips = revalidationCounts?.previously_passed_now_fails ?? 0;
  const avgDelta = row.averageAbsoluteDelta;
  const sampleDelta =
    (row.reconstructedSampleSize ?? 0) - (row.storedSampleSize ?? 0);
  const lowDelta =
    typeof row.storedLowestSeen === "number" &&
    typeof row.reconstructedLowestSeen === "number"
      ? Math.abs(row.storedLowestSeen - row.reconstructedLowestSeen)
      : null;
  const highDelta =
    typeof row.storedHighestSeen === "number" &&
    typeof row.reconstructedHighestSeen === "number"
      ? Math.abs(row.storedHighestSeen - row.reconstructedHighestSeen)
      : null;

  if (
    policyFlips > 0 &&
    typeof avgDelta === "number" &&
    Math.abs(avgDelta) > 0.01
  ) {
    return "current_policy_change";
  }

  if (
    !row.windowEqual &&
    typeof avgDelta === "number" &&
    Math.abs(avgDelta) > 0.01
  ) {
    return "active_contamination";
  }

  if (
    ((lowDelta != null && lowDelta > 0.01) ||
      (highDelta != null && highDelta > 0.01)) &&
    (sampleDelta === 0 || row.windowEqual)
  ) {
    return "historical_all_time_contamination";
  }

  if (
    typeof avgDelta === "number" &&
    Math.abs(avgDelta) > 0.01
  ) {
    return "replay_approximation";
  }

  if (
    row.presence === "both" &&
    (avgDelta == null || Math.abs(avgDelta) <= 0.01) &&
    row.windowEqual
  ) {
    return "match";
  }

  return "unknown";
}

function summarizeEntryDiff({
  key,
  keyRedacted,
  stored,
  reconstructed,
  kind,
  revalidationCounts,
}) {
  const presence =
    stored && reconstructed
      ? "both"
      : stored
        ? "stored_only"
        : "reconstructed_only";

  const storedAvg = stored?.averagePrice ?? null;
  const reconAvg = reconstructed?.averagePrice ?? null;
  const absoluteDelta =
    typeof storedAvg === "number" && typeof reconAvg === "number"
      ? Number((reconAvg - storedAvg).toFixed(4))
      : null;

  const row = {
    kind,
    keyRedacted,
    presence,
    storedAverage: storedAvg,
    reconstructedAverage: reconAvg,
    averageAbsoluteDelta: absoluteDelta,
    averagePercentDelta: percentDelta(storedAvg, reconAvg),
    storedSampleSize: stored?.marketSampleSize ?? null,
    reconstructedSampleSize: reconstructed?.marketSampleSize ?? null,
    storedWindowLength: Array.isArray(stored?.window) ? stored.window.length : null,
    reconstructedWindowLength: Array.isArray(reconstructed?.window)
      ? reconstructed.window.length
      : null,
    window: {
      equal: windowsEqual(stored?.window, reconstructed?.window),
      storedLength: Array.isArray(stored?.window) ? stored.window.length : null,
      reconstructedLength: Array.isArray(reconstructed?.window)
        ? reconstructed.window.length
        : null,
    },
    storedLowestSeen: stored?.lowestSeen ?? null,
    reconstructedLowestSeen: reconstructed?.lowestSeen ?? null,
    storedHighestSeen: stored?.highestSeen ?? null,
    reconstructedHighestSeen: reconstructed?.highestSeen ?? null,
    storedUpdatedAt: stored?.updatedAt ?? null,
    reconstructedUpdatedAt: reconstructed?.updatedAt ?? null,
    likelyCause: null,
  };
  row.likelyCause = classifyDifference(row, { revalidationCounts });
  return row;
}

/**
 * Compare stored baseline maps to reconstructed Maps without mutation.
 */
function compareBaselineMaps({
  storedWatch = {},
  storedProduct = {},
  reconstructedWatch,
  reconstructedProduct,
  revalidationCounts = {},
} = {}) {
  const watchKeys = new Set([
    ...Object.keys(storedWatch ?? {}),
    ...reconstructedWatch.keys(),
  ]);
  const productKeys = new Set([
    ...Object.keys(storedProduct ?? {}),
    ...reconstructedProduct.keys(),
  ]);

  const watchDiffs = [];
  for (const key of [...watchKeys].sort()) {
    watchDiffs.push(
      summarizeEntryDiff({
        key,
        keyRedacted: redactWatchBaselineKey(key),
        stored: storedWatch?.[key] ?? null,
        reconstructed: reconstructedWatch.get(key) ?? null,
        kind: "watch",
        revalidationCounts,
      })
    );
  }

  const productDiffs = [];
  for (const key of [...productKeys].sort()) {
    productDiffs.push(
      summarizeEntryDiff({
        key,
        keyRedacted: redactProductBaselineKey(key),
        stored: storedProduct?.[key] ?? null,
        reconstructed: reconstructedProduct.get(key) ?? null,
        kind: "product",
        revalidationCounts,
      })
    );
  }

  const materialWatch = watchDiffs.filter(
    (row) =>
      row.presence !== "both" ||
      (typeof row.averageAbsoluteDelta === "number" &&
        Math.abs(row.averageAbsoluteDelta) > 0.01) ||
      !row.window.equal ||
      row.storedLowestSeen !== row.reconstructedLowestSeen ||
      row.storedHighestSeen !== row.reconstructedHighestSeen
  );
  const materialProduct = productDiffs.filter(
    (row) =>
      row.presence !== "both" ||
      (typeof row.averageAbsoluteDelta === "number" &&
        Math.abs(row.averageAbsoluteDelta) > 0.01) ||
      !row.window.equal ||
      row.storedLowestSeen !== row.reconstructedLowestSeen ||
      row.storedHighestSeen !== row.reconstructedHighestSeen
  );

  const causeCounts = new Map();
  for (const row of [...watchDiffs, ...productDiffs]) {
    causeCounts.set(
      row.likelyCause,
      (causeCounts.get(row.likelyCause) ?? 0) + 1
    );
  }

  return {
    watch: {
      totalKeys: watchDiffs.length,
      storedOnly: watchDiffs.filter((r) => r.presence === "stored_only").length,
      reconstructedOnly: watchDiffs.filter(
        (r) => r.presence === "reconstructed_only"
      ).length,
      both: watchDiffs.filter((r) => r.presence === "both").length,
      materialDifferences: materialWatch.length,
      rows: watchDiffs,
      materialRows: materialWatch.slice(0, 50),
    },
    product: {
      totalKeys: productDiffs.length,
      storedOnly: productDiffs.filter((r) => r.presence === "stored_only")
        .length,
      reconstructedOnly: productDiffs.filter(
        (r) => r.presence === "reconstructed_only"
      ).length,
      both: productDiffs.filter((r) => r.presence === "both").length,
      materialDifferences: materialProduct.length,
      rows: productDiffs,
      materialRows: materialProduct.slice(0, 50),
    },
    causeCounts: [...causeCounts.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return a.key.localeCompare(b.key);
      }),
  };
}

module.exports = {
  compareBaselineMaps,
  redactWatchBaselineKey,
  redactProductBaselineKey,
  classifyDifference,
  windowsEqual,
  percentDelta,
};
