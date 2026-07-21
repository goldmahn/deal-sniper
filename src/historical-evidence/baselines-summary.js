const fs = require("fs");

function readJsonObjectIfPresent(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { present: false, path: filePath, value: null };
  }
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
      return {
        present: true,
        path: filePath,
        value: null,
        error: "expected_object",
      };
    }
    return { present: true, path: filePath, value };
  } catch (error) {
    return {
      present: true,
      path: filePath,
      value: null,
      error: error.message,
    };
  }
}

/**
 * Present-state hygiene snapshot only. Never used to score historical rows.
 */
function summarizeCurrentBaselines(baselinesPath, productBaselinesPath) {
  const watch = readJsonObjectIfPresent(baselinesPath);
  const product = readJsonObjectIfPresent(productBaselinesPath);

  const watchSummary = {
    present: watch.present,
    readable: Boolean(watch.value),
    error: watch.error ?? null,
    watchCount: watch.value ? Object.keys(watch.value).length : 0,
    weakSampleWatches: [],
    suspiciousLowestSeenWatches: [],
  };

  if (watch.value) {
    for (const [key, entry] of Object.entries(watch.value)) {
      const samples = entry?.marketSampleSize ?? 0;
      const avg = entry?.averagePrice;
      const low = entry?.lowestSeen;
      if (samples < 10) {
        watchSummary.weakSampleWatches.push({
          key,
          marketSampleSize: samples,
          updatedAt: entry?.updatedAt ?? null,
        });
      }
      if (
        typeof avg === "number" &&
        avg > 0 &&
        typeof low === "number" &&
        low > 0 &&
        low / avg <= 0.4
      ) {
        watchSummary.suspiciousLowestSeenWatches.push({
          key,
          lowestToAverageRatio: Number((low / avg).toFixed(4)),
          updatedAt: entry?.updatedAt ?? null,
        });
      }
    }
    watchSummary.weakSampleWatches.sort((a, b) =>
      a.key.localeCompare(b.key)
    );
    watchSummary.suspiciousLowestSeenWatches.sort((a, b) =>
      a.key.localeCompare(b.key)
    );
  }

  const productSummary = {
    present: product.present,
    readable: Boolean(product.value),
    error: product.error ?? null,
    productCount: product.value ? Object.keys(product.value).length : 0,
    sampleBands: {
      "0": 0,
      "1-9": 0,
      "10-24": 0,
      "25-49": 0,
      "50+": 0,
      unknown: 0,
    },
  };

  if (product.value) {
    for (const entry of Object.values(product.value)) {
      const samples = entry?.marketSampleSize;
      if (samples == null || !Number.isFinite(samples)) {
        productSummary.sampleBands.unknown += 1;
      } else if (samples < 1) productSummary.sampleBands["0"] += 1;
      else if (samples < 10) productSummary.sampleBands["1-9"] += 1;
      else if (samples < 25) productSummary.sampleBands["10-24"] += 1;
      else if (samples < 50) productSummary.sampleBands["25-49"] += 1;
      else productSummary.sampleBands["50+"] += 1;
    }
  }

  return {
    note:
      "Current baseline files reflect live rolling state and all-time extremes. They are NOT joined to historical observations for discount scoring.",
    watchBaselines: watchSummary,
    productBaselines: productSummary,
  };
}

function summarizeProducts(productsPath) {
  if (!productsPath || !fs.existsSync(productsPath)) {
    return { present: false, watchCount: 0, watchNames: [] };
  }
  try {
    const value = JSON.parse(fs.readFileSync(productsPath, "utf8"));
    if (!Array.isArray(value)) {
      return { present: true, watchCount: 0, watchNames: [], error: "expected_array" };
    }
    const watchNames = value
      .map((w) => w?.name)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    return { present: true, watchCount: watchNames.length, watchNames };
  } catch (error) {
    return {
      present: true,
      watchCount: 0,
      watchNames: [],
      error: error.message,
    };
  }
}

module.exports = {
  summarizeCurrentBaselines,
  summarizeProducts,
  readJsonObjectIfPresent,
};
