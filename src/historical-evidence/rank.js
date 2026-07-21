const { isValidPositivePrice, isValidPositiveBaseline } = require("./ratios");
const { finalizeGroup } = require("./aggregate");

/**
 * Credible retrospective anomaly candidate gates.
 * Extreme numeric discounts alone are not enough.
 */
function passesCredibilityGates(group) {
  if (!isValidPositivePrice(group.priceAtMaxDiscount)) {
    return { ok: false, reason: "invalid_price" };
  }
  if (!isValidPositiveBaseline(group.baselineAtMaxDiscount)) {
    return { ok: false, reason: "invalid_baseline" };
  }
  if (group.validationPassedAtMaxDiscount !== true) {
    return { ok: false, reason: "validation_not_passed" };
  }
  if (group.impossiblePriceAtMaxDiscount) {
    return { ok: false, reason: "impossible_price" };
  }
  if (group.maxDiscount == null || !Number.isFinite(group.maxDiscount)) {
    return { ok: false, reason: "missing_discount" };
  }
  return { ok: true, reason: null };
}

function compareCandidates(a, b) {
  if (b.maxDiscount !== a.maxDiscount) {
    return b.maxDiscount - a.maxDiscount;
  }
  const priceA = a.minPrice ?? Number.POSITIVE_INFINITY;
  const priceB = b.minPrice ?? Number.POSITIVE_INFINITY;
  if (priceA !== priceB) {
    return priceA - priceB;
  }
  const watchCmp = String(a.watchName ?? "").localeCompare(String(b.watchName ?? ""));
  if (watchCmp !== 0) return watchCmp;
  return String(a.correlationId ?? "").localeCompare(String(b.correlationId ?? ""));
}

function summarizeGroupForReport(group) {
  const finalized = finalizeGroup(group);
  const gates = passesCredibilityGates(group);
  return {
    correlationId: finalized.correlationIdAtMaxDiscount || finalized.correlationId,
    watchName: finalized.watchName,
    store: finalized.store,
    productKeyRedacted: finalized.productKeyRedacted,
    titleFragment: finalized.titleFragmentAtMaxDiscount || finalized.titleFragment,
    grouping: finalized.grouping,
    groupingConfidence: finalized.groupingConfidence,
    observationCount: finalized.observationCount,
    candidateCount: finalized.candidateCount,
    alertTrueCount: finalized.alertTrueCount,
    everWatchCandidate: finalized.everWatchCandidate,
    // History rows do not persist alert-eligibility; only observed alert=true and watch-candidate flags.
    minPrice: finalized.minPrice,
    priceAtMaxDiscount: finalized.priceAtMaxDiscount,
    maxDiscountFromBaselinePercent: finalized.maxDiscount,
    baselineAtMaxDiscount: finalized.baselineAtMaxDiscount,
    sampleSizeAtMaxDiscount: finalized.sampleSizeAtMaxDiscount,
    firstCheckedAt: finalized.firstCheckedAt,
    lastCheckedAt: finalized.lastCheckedAt,
    checkedAtAtMaxDiscount: finalized.checkedAtAtMaxDiscount,
    identityConfidence: finalized.identityConfidenceAtMaxDiscount ?? finalized.identityConfidence,
    validationPassedAtMaxDiscount: finalized.validationPassedAtMaxDiscount,
    isWatchCandidateAtMaxDiscount: finalized.isWatchCandidateAtMaxDiscount,
    dedupeRoleAtMaxDiscount: finalized.dedupeRoleAtMaxDiscount,
    credibilityPassed: gates.ok,
    credibilityRejectReason: gates.reason,
  };
}

function rankGroups(groupsMap, { topN = 25 } = {}) {
  const groups = [...groupsMap.values()];

  const credible = [];
  const validationFailedExtreme = [];
  const missingOrImpossiblePrice = [];
  const lowIdentity = [];
  const fallbackGrouping = [];
  const insufficientBaseline = [];
  const nearThreshold = [];

  for (const group of groups) {
    const summary = summarizeGroupForReport(group);
    const gates = passesCredibilityGates(group);

    if (
      group.sawMissingOrImpossiblePrice ||
      group.priceAtMaxDiscount == null ||
      group.impossiblePriceAtMaxDiscount ||
      (typeof group.priceAtMaxDiscount === "number" &&
        (!Number.isFinite(group.priceAtMaxDiscount) ||
          group.priceAtMaxDiscount <= 0))
    ) {
      missingOrImpossiblePrice.push(summary);
    }

    if (!isValidPositiveBaseline(group.baselineAtMaxDiscount)) {
      insufficientBaseline.push(summary);
    }

    if (gates.ok) {
      credible.push(summary);
      if (
        summary.maxDiscountFromBaselinePercent >= 50 &&
        summary.maxDiscountFromBaselinePercent < 60
      ) {
        nearThreshold.push(summary);
      }
    } else if (
      group.validationPassedAtMaxDiscount === false &&
      typeof group.maxDiscount === "number" &&
      group.maxDiscount >= 40
    ) {
      validationFailedExtreme.push(summary);
    }

    const identity = group.identityConfidenceAtMaxDiscount;
    if (identity && identity !== "high") {
      lowIdentity.push(summary);
    }

    if (group.grouping === "fallback-hash") {
      fallbackGrouping.push(summary);
    }
  }

  credible.sort(compareCandidates);
  validationFailedExtreme.sort(compareCandidates);
  nearThreshold.sort(compareCandidates);
  lowIdentity.sort(compareCandidates);
  insufficientBaseline.sort(compareCandidates);
  missingOrImpossiblePrice.sort(compareCandidates);
  fallbackGrouping.sort(compareCandidates);

  const rejectedHighDiscount = validationFailedExtreme
    .concat(
      [...groupsMap.values()]
        .map(summarizeGroupForReport)
        .filter(
          (s) =>
            !s.credibilityPassed &&
            typeof s.maxDiscountFromBaselinePercent === "number" &&
            s.maxDiscountFromBaselinePercent >= 60 &&
            s.credibilityRejectReason !== "validation_not_passed"
        )
    )
    .sort(compareCandidates);

  // Deduplicate rejected list by correlationId
  const seenRejected = new Set();
  const rejectedUnique = [];
  for (const row of rejectedHighDiscount) {
    const id = row.correlationId || `${row.watchName}:${row.productKeyRedacted}`;
    if (seenRejected.has(id)) continue;
    seenRejected.add(id);
    rejectedUnique.push(row);
  }

  return {
    credibleCandidates: credible.slice(0, topN),
    validationFailedExtreme: validationFailedExtreme.slice(0, topN),
    rejectedHighDiscount: rejectedUnique.slice(0, topN),
    nearThreshold: nearThreshold.slice(0, topN),
    missingOrImpossiblePrice: missingOrImpossiblePrice.slice(0, topN),
    lowIdentityConfidence: lowIdentity.slice(0, topN),
    fallbackGrouping: fallbackGrouping.slice(0, topN),
    insufficientBaseline: insufficientBaseline.slice(0, topN),
    totals: {
      groups: groups.length,
      credible: credible.length,
      validationFailedExtreme: validationFailedExtreme.length,
      nearThreshold: nearThreshold.length,
    },
  };
}

module.exports = {
  passesCredibilityGates,
  compareCandidates,
  summarizeGroupForReport,
  rankGroups,
};
