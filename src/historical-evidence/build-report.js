const fs = require("fs");
const path = require("path");

const { streamHistoryFile } = require("./stream");
const {
  resolveHistoryFiles,
  resolveOptionalDataPath,
} = require("./discover");
const {
  createEmptyAggregator,
  ingestObservation,
  mapToSortedRows,
} = require("./aggregate");
const { rankGroups } = require("./rank");
const {
  summarizeCurrentBaselines,
  summarizeProducts,
} = require("./baselines-summary");
const { summarizeConfidenceAudit } = require("./confidence-appendix");
const { formatReport, buildCoverageSection } = require("./format-report");
const { redactProductKey } = require("./redact");

const DEFAULT_LIMITATIONS = [
  "No seller identity is captured in history rows.",
  "No normalized condition or availability fields in current Newegg history.",
  "No financing, rebate, or membership-price representation.",
  "No independent page re-verification of historical listings.",
  "Category/watch baselines can be polluted by off-target titles that later fail stricter validation.",
  "Schema evolution means early rows lack identity/dedupe fields.",
  "Historical baseline pollution may still appear in observation-time baselineAverage values.",
  "alert=true is rare/absent in many cohorts; lack of alert labels limits supervised evaluation.",
  "This report never confirms a retailer pricing mistake.",
];

async function buildHistoricalEvidenceReport({
  root = path.join(__dirname, "..", ".."),
  historyPaths = [],
  allHistory = false,
  fromIso = null,
  toIso = null,
  confidenceAuditPath = null,
  baselinesPath = null,
  productBaselinesPath = null,
  productsPath = null,
  includeGeneratedAt = false,
  topN = 25,
} = {}) {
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

  const aggregator = createEmptyAggregator();

  for (const file of resolvedHistory) {
    await streamHistoryFile(file, {
      onBlank() {
        aggregator.blankLines += 1;
      },
      onMalformed() {
        aggregator.malformedLines += 1;
      },
      onObservation(observation) {
        ingestObservation(aggregator, observation, { fromIso, toIso });
      },
    });
  }

  const rankings = rankGroups(aggregator.groups, { topN });

  const multiWatch = [];
  const repeated = [];
  for (const entry of aggregator.productIdentityAcrossWatches.values()) {
    const row = {
      productKeyRedacted: entry.productKeyRedacted,
      observationCount: entry.observationCount,
      watchCount: entry.watches.size,
    };
    repeated.push(row);
    if (entry.watches.size > 1) {
      multiWatch.push(row);
    }
  }
  repeated.sort((a, b) => {
    if (b.observationCount !== a.observationCount) {
      return b.observationCount - a.observationCount;
    }
    return a.productKeyRedacted.localeCompare(b.productKeyRedacted);
  });
  multiWatch.sort((a, b) => a.productKeyRedacted.localeCompare(b.productKeyRedacted));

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
  const resolvedAudit = resolveOptionalDataPath(
    root,
    confidenceAuditPath,
    path.join("data", "confidence-audit.jsonl")
  );

  const model = {
    generatedAt: includeGeneratedAt ? new Date().toISOString() : null,
    coverage: buildCoverageSection(
      aggregator,
      resolvedHistory,
      fromIso,
      toIso
    ),
    validation: {
      passByWatch: mapToSortedRows(aggregator.validationPassByWatch),
      failByWatch: mapToSortedRows(aggregator.validationFailByWatch),
      unknownByWatch: mapToSortedRows(aggregator.validationUnknownByWatch),
      reasons: mapToSortedRows(aggregator.validationReasons),
    },
    baselineEvidence: {
      usableBaselineRows: aggregator.usableBaselineRows,
      missingBaselineRows: aggregator.missingBaselineRows,
      sampleSizeBands: mapToSortedRows(aggregator.sampleSizeBands),
      discountBands: { ...aggregator.discountBands },
    },
    currentBaselines: summarizeCurrentBaselines(
      resolvedBaselines,
      resolvedProductBaselines
    ),
    products: summarizeProducts(resolvedProducts),
    identity: {
      identityConfidence: mapToSortedRows(aggregator.identityConfidence),
      withProductKey: aggregator.withProductKey,
      missingProductKey: aggregator.missingProductKey,
      dedupeRoles: mapToSortedRows(aggregator.dedupeRoles),
      candidateTrue: aggregator.candidateTrue,
      candidateFalse: aggregator.candidateFalse,
      candidateUnknown: aggregator.candidateUnknown,
      alertTrue: aggregator.alertTrue,
      alertFalse: aggregator.alertFalse,
      alertUnknown: aggregator.alertUnknown,
      multiWatchProductKeys: multiWatch.length,
      topRepeatedProducts: repeated.slice(0, 25),
    },
    rankings,
    confidenceAudit: await summarizeConfidenceAudit(resolvedAudit),
    limitations: DEFAULT_LIMITATIONS,
    policyConclusion: {
      verdict: "No live policy change justified.",
      notes: [
        "This cohort is for human review only; the report does not edit or recommend exact production alert thresholds.",
        "Credible retrospective candidates still require manual verification before any operational response.",
        "Confidence-audit appendix coverage must not be treated as sufficient for general calibration unless explicitly broadened.",
      ],
    },
    // Expose redaction helper for tests
    _meta: {
      historyFilesResolved: resolvedHistory,
      redactProductKey,
    },
  };

  return {
    model,
    text: formatReport(model),
  };
}

/**
 * Path containment: true when `target` is `dir` or a descendant of `dir`.
 * Uses path.relative — not immediate-parent basename matching — so nested
 * paths like data/reports/out.md are blocked.
 */
function isPathInsideDirectory(targetPath, directoryPath) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedDir = path.resolve(directoryPath);
  if (resolvedTarget === resolvedDir) {
    return true;
  }
  const relative = path.relative(resolvedDir, resolvedTarget);
  return (
    relative !== "" &&
    !relative.startsWith("..") &&
    !path.isAbsolute(relative)
  );
}

function getRepositoryDataDir() {
  return path.resolve(path.join(__dirname, "..", "..", "data"));
}

function writeReportOutput(
  text,
  outputPath,
  { blockedDataDirs = [getRepositoryDataDir()] } = {}
) {
  if (!outputPath) {
    return { wrote: false, path: null };
  }

  const resolved = path.resolve(outputPath);
  for (const dataDir of blockedDataDirs) {
    if (isPathInsideDirectory(resolved, dataDir)) {
      const error = new Error(
        `Refusing to write report output under data/: ${resolved}`
      );
      error.code = "OUTPUT_IN_DATA";
      throw error;
    }
  }

  if (fs.existsSync(resolved)) {
    const error = new Error(
      `Refusing to overwrite existing output file: ${resolved}`
    );
    error.code = "OUTPUT_EXISTS";
    throw error;
  }

  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, text, { flag: "wx" });
  return { wrote: true, path: resolved };
}

module.exports = {
  buildHistoricalEvidenceReport,
  writeReportOutput,
  isPathInsideDirectory,
  getRepositoryDataDir,
  DEFAULT_LIMITATIONS,
};
