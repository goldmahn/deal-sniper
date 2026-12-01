const {
  MATERIAL_DISCOUNT_DELTA_POINTS,
} = require("./constants");

/**
 * Material change: absolute discount delta of at least MATERIAL_DISCOUNT_DELTA_POINTS
 * percentage points. Reporting-only; does not affect live alert policy.
 */
function isMaterialDiscountChange(storedDiscount, reconstructedDiscount) {
  if (
    typeof storedDiscount !== "number" ||
    !Number.isFinite(storedDiscount) ||
    typeof reconstructedDiscount !== "number" ||
    !Number.isFinite(reconstructedDiscount)
  ) {
    return false;
  }
  return (
    Math.abs(reconstructedDiscount - storedDiscount) >=
    MATERIAL_DISCOUNT_DELTA_POINTS
  );
}

function classifyCandidateDelta(agg) {
  const storedOk =
    typeof agg.storedMaxDiscount === "number" &&
    Number.isFinite(agg.storedMaxDiscount);
  const reconOk =
    agg.reconstructedCredible === true &&
    typeof agg.maxDiscountReconstructed === "number" &&
    Number.isFinite(agg.maxDiscountReconstructed);

  if (agg.rejectReason === "rejected_by_current_validation" && !reconOk) {
    return "rejected_by_current_validation";
  }
  if (agg.rejectReason === "insufficient_reconstructed_baseline" && !reconOk) {
    return "insufficient_reconstructed_baseline";
  }

  if (!storedOk && !reconOk) {
    return "cannot_compare";
  }
  if (!storedOk && reconOk) {
    return "appears_only_after_reconstruction";
  }
  if (storedOk && !reconOk) {
    return "disappears_after_reconstruction";
  }

  const delta = agg.maxDiscountReconstructed - agg.storedMaxDiscount;
  if (Math.abs(delta) < MATERIAL_DISCOUNT_DELTA_POINTS) {
    return "remains_materially_anomalous";
  }
  if (delta >= MATERIAL_DISCOUNT_DELTA_POINTS) {
    return "materially_increases";
  }
  if (delta <= -MATERIAL_DISCOUNT_DELTA_POINTS) {
    return "materially_decreases";
  }
  return "remains_materially_anomalous";
}

function publicCandidateRow(agg, classification) {
  return {
    classification,
    correlationId: agg.correlationId,
    watchName: agg.watchName,
    retailer: agg.retailer,
    productKeyRedacted: agg.productKeyRedacted,
    titleFragment: agg.titleFragment,
    observationCount: agg.observationCount,
    storedMaxDiscountPercent: agg.storedMaxDiscount,
    reconstructedMaxDiscountPercent: agg.maxDiscountReconstructed,
    discountDeltaPoints:
      typeof agg.storedMaxDiscount === "number" &&
      typeof agg.maxDiscountReconstructed === "number"
        ? Number(
            (agg.maxDiscountReconstructed - agg.storedMaxDiscount).toFixed(4)
          )
        : null,
    storedPriceAtMax: agg.storedPriceAtMax,
    reconstructedPriceAtMax: agg.priceAtMaxReconstructed,
    storedBaselineAtMax: agg.storedBaselineAtMax,
    reconstructedBaselineAtMax: agg.baselineAtMaxReconstructed,
    reconstructedBaselineSource: agg.baselineSourceAtMax,
    reconstructedSampleSize: agg.sampleAtMaxReconstructed,
    firstObservedAt: agg.firstObservedAt,
    lastObservedAt: agg.lastObservedAt,
    rejectReason: agg.rejectReason,
    note:
      "Stored baselineAverage on history rows is post-update; reconstructed discounts use pre-update snapshots.",
  };
}

function rerankCandidates(candidateAgg, { topN = 25 } = {}) {
  const buckets = {
    remains_materially_anomalous: [],
    appears_only_after_reconstruction: [],
    disappears_after_reconstruction: [],
    materially_increases: [],
    materially_decreases: [],
    cannot_compare: [],
    rejected_by_current_validation: [],
    insufficient_reconstructed_baseline: [],
  };

  for (const agg of candidateAgg.values()) {
    const classification = classifyCandidateDelta(agg);
    const row = publicCandidateRow(agg, classification);
    if (!buckets[classification]) {
      buckets.cannot_compare.push(row);
    } else {
      buckets[classification].push(row);
    }
  }

  function sortBucket(rows) {
    rows.sort((a, b) => {
      const da =
        a.reconstructedMaxDiscountPercent ??
        a.storedMaxDiscountPercent ??
        -Infinity;
      const db =
        b.reconstructedMaxDiscountPercent ??
        b.storedMaxDiscountPercent ??
        -Infinity;
      if (db !== da) return db - da;
      const w = String(a.watchName ?? "").localeCompare(String(b.watchName ?? ""));
      if (w !== 0) return w;
      return String(a.correlationId ?? "").localeCompare(
        String(b.correlationId ?? "")
      );
    });
  }

  const totals = {};
  for (const [key, rows] of Object.entries(buckets)) {
    sortBucket(rows);
    totals[key] = rows.length;
    buckets[key] = rows.slice(0, topN);
  }

  return {
    materialDiscountDeltaPoints: MATERIAL_DISCOUNT_DELTA_POINTS,
    totals,
    ...buckets,
  };
}

module.exports = {
  rerankCandidates,
  classifyCandidateDelta,
  isMaterialDiscountChange,
  MATERIAL_DISCOUNT_DELTA_POINTS,
};
