const fs = require("fs");
const path = require("path");
const {
  resolveHistoryFiles,
  resolveOptionalDataPath,
} = require("../historical-evidence/discover");
const {
  writeReportOutput,
  isPathInsideDirectory,
  getRepositoryDataDir,
} = require("../historical-evidence/build-report");
const { streamReplayHistory, DEFAULT_WINDOW_SIZE } = require("./replay");
const { compareBaselineMaps } = require("./compare");
const { rerankCandidates } = require("./rerank");
const { formatReport } = require("./format-report");
const {
  RECONSTRUCTION_MODE,
  POLICY_VERSION,
  ASSUMED_CURRENCY,
  MATERIAL_DISCOUNT_DELTA_POINTS,
} = require("./constants");

const DEFAULT_LIMITATIONS = [
  "Historical validator versions were not persisted; reconstruction uses current validation only.",
  "Durable scan IDs were not persisted; scan groups use a contiguous-row timestamp-gap heuristic.",
  "Dedupe tie-breaking uses JSONL file order as a scrape-order approximation.",
  "Stored history baselineAverage is post-update and is not reconstructed pre-alert truth.",
  "Unknown condition, seller, availability, shipping, and effective price remain unknown/null.",
  "Alert-eligibility fields are not fully reconstructable from history alone.",
  "Exact historical replay is unavailable; no exact mode is offered.",
  "This report never confirms a retailer pricing mistake and does not change live policy.",
  "Future repair of baselines remains a separate, explicit operation.",
];

function readJsonObjectIfPresent(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { present: false, path: filePath, value: {} };
  }
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
      return {
        present: true,
        path: filePath,
        value: {},
        error: "expected_object",
      };
    }
    return { present: true, path: filePath, value };
  } catch (error) {
    return {
      present: true,
      path: filePath,
      value: {},
      error: error.message,
    };
  }
}

function readWatchesArray(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { watches: [], error: "missing", path: filePath };
  }
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(value)) {
      return { watches: [], error: "expected_array", path: filePath };
    }
    return { watches: value, error: null, path: filePath };
  } catch (error) {
    return { watches: [], error: error.message, path: filePath };
  }
}

function peakRssMb() {
  try {
    const rss = process.memoryUsage().rss;
    return Number((rss / (1024 * 1024)).toFixed(1));
  } catch {
    return null;
  }
}

async function buildBaselineReconstructionReport({
  root = path.join(__dirname, "..", ".."),
  historyPaths = [],
  allHistory = false,
  fromIso = null,
  toIso = null,
  baselinesPath = null,
  productBaselinesPath = null,
  productsPath = null,
  includeGeneratedAt = false,
  topN = 25,
  windowSize = DEFAULT_WINDOW_SIZE,
} = {}) {
  const startedAt = Date.now();
  let peak = peakRssMb();

  const resolvedHistory = resolveHistoryFiles({
    root,
    historyPaths,
    allHistory,
  });

  if (resolvedHistory.length === 0) {
    const error = new Error(
      "No price-history JSONL inputs found. Provide --history, --all-history, or ensure monthly history exists under data/."
    );
    error.code = "MISSING_HISTORY";
    throw error;
  }

  for (const file of resolvedHistory) {
    if (!fs.existsSync(file)) {
      const error = new Error(`History file not found: ${file}`);
      error.code = "HISTORY_MISSING";
      throw error;
    }
  }

  const resolvedBaselines = resolveOptionalDataPath(
    root,
    baselinesPath,
    path.join("data", "baselines.json")
  );
  const resolvedProductBaselines = resolveOptionalDataPath(
    root,
    productBaselinesPath,
    path.join("data", "product-baselines.json")
  );
  const resolvedProducts = resolveOptionalDataPath(
    root,
    productsPath,
    path.join("data", "products.json")
  );

  const { watches, error: watchesError } = readWatchesArray(resolvedProducts);
  const storedWatch = readJsonObjectIfPresent(resolvedBaselines);
  const storedProduct = readJsonObjectIfPresent(resolvedProductBaselines);

  const replay = await streamReplayHistory(resolvedHistory, {
    watches,
    fromIso,
    toIso,
    windowSize,
  });

  peak = Math.max(peak ?? 0, peakRssMb() ?? 0);

  const comparison = compareBaselineMaps({
    storedWatch: storedWatch.value,
    storedProduct: storedProduct.value,
    reconstructedWatch: replay.watchBaselines,
    reconstructedProduct: replay.productBaselines,
    revalidationCounts: replay.revalidation.counts,
  });

  const candidates = rerankCandidates(replay.candidateAgg, { topN });

  const elapsedMs = Date.now() - startedAt;
  peak = Math.max(peak ?? 0, peakRssMb() ?? 0);

  const model = {
    generatedAt: includeGeneratedAt ? new Date().toISOString() : null,
    mode: RECONSTRUCTION_MODE,
    policyVersion: POLICY_VERSION,
    assumedCurrency: ASSUMED_CURRENCY,
    windowSize: replay.windowSize,
    materialDiscountDeltaPoints: MATERIAL_DISCOUNT_DELTA_POINTS,
    coverage: {
      historyFiles: resolvedHistory.map((f) => path.basename(f)).sort(),
      historyFilePathsResolved: resolvedHistory,
      rowsRead: replay.rowsRead,
      rowsProcessed: replay.rowsProcessed,
      blank: replay.blank,
      malformed: replay.malformed,
      fromIso,
      toIso,
      schemaCounts: replay.schemaCounts,
      retailerCounts: replay.retailerCounts,
      watchCount: watches.length,
      watchesError,
    },
    scanGrouping: replay.groupsSummary,
    revalidation: replay.revalidation,
    watchBaselines: {
      reconstructedCount: replay.watchBaselines.size,
      storedCount: Object.keys(storedWatch.value ?? {}).length,
      storedPresent: storedWatch.present,
      storedError: storedWatch.error ?? null,
    },
    productBaselines: {
      reconstructedCount: replay.productBaselines.size,
      storedCount: Object.keys(storedProduct.value ?? {}).length,
      storedPresent: storedProduct.present,
      storedError: storedProduct.error ?? null,
    },
    comparison,
    pollution: replay.pollution,
    candidates,
    limitations: DEFAULT_LIMITATIONS,
    policyConclusion: {
      verdict:
        "No live baseline or alert-policy change performed or justified automatically.",
      notes: [
        "This dry-run is diagnostic only; it does not repair baselines or change alert thresholds.",
        "Candidate deltas require human verification before any operational response.",
        "Future baseline repair, if ever warranted, remains a separate explicit operation.",
      ],
    },
    runtime: {
      elapsedMs,
      peakRssMb: peak,
    },
    mutationProof:
      "Inputs opened read-only; no baseline/history/product/log writes performed by this process.",
    _meta: {
      reconstructedWatchBaselines: replay.watchBaselines,
      reconstructedProductBaselines: replay.productBaselines,
      candidateAgg: replay.candidateAgg,
    },
  };

  return {
    model,
    text: formatReport(model),
  };
}

module.exports = {
  buildBaselineReconstructionReport,
  writeReportOutput,
  isPathInsideDirectory,
  getRepositoryDataDir,
  DEFAULT_LIMITATIONS,
};
