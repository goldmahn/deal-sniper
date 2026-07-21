const fs = require("fs");
const path = require("path");
const {
  LEGACY_PRICE_HISTORY,
  priceHistoryPath,
  yearMonth,
} = require("../monthly-paths");

function listMonthlyHistoryFiles(dataDir) {
  if (!fs.existsSync(dataDir)) {
    return [];
  }

  return fs
    .readdirSync(dataDir)
    .filter((name) => /^price-history-\d{4}-\d{2}\.jsonl$/.test(name))
    .sort()
    .map((name) => path.join(dataDir, name));
}

/**
 * Default: latest monthly history file only (most homogeneous current cohort).
 * --all-history: all monthly files plus legacy if present.
 * --history: explicit paths (repeatable), used as-is.
 */
function resolveHistoryFiles({
  root,
  historyPaths = [],
  allHistory = false,
} = {}) {
  const dataDir = path.join(root, "data");

  if (historyPaths.length > 0) {
    return historyPaths.map((p) => path.resolve(p));
  }

  const monthly = listMonthlyHistoryFiles(dataDir);
  if (allHistory) {
    const files = [...monthly];
    const legacy = path.join(root, LEGACY_PRICE_HISTORY);
    if (fs.existsSync(legacy)) {
      files.unshift(legacy);
    }
    return files;
  }

  if (monthly.length > 0) {
    return [monthly[monthly.length - 1]];
  }

  // Fall back to current calendar month path only if it exists
  const current = priceHistoryPath(root, yearMonth());
  if (fs.existsSync(current)) {
    return [current];
  }

  return [];
}

function resolveOptionalDataPath(root, overridePath, relativeDefault) {
  if (overridePath) {
    return path.resolve(overridePath);
  }
  return path.join(root, relativeDefault);
}

module.exports = {
  listMonthlyHistoryFiles,
  resolveHistoryFiles,
  resolveOptionalDataPath,
};
