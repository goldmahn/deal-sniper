const { DISCOUNT_BANDS } = require("./ratios");
const { mapToSortedRows } = require("./aggregate");

function money(value) {
  if (value == null || !Number.isFinite(value)) return "n/a";
  return `$${Number(value).toFixed(2)}`;
}

function pct(value, digits = 1) {
  if (value == null || !Number.isFinite(value)) return "n/a";
  return `${Number(value).toFixed(digits)}%`;
}

function rate(pass, fail) {
  const total = pass + fail;
  if (total === 0) return "n/a";
  return pct((100 * pass) / total);
}

function linesForCountRows(rows, indent = "  ") {
  if (!rows || rows.length === 0) return [`${indent}(none)`];
  return rows.map((row) => `${indent}${row.key}: ${row.count}`);
}

function formatCandidate(row, index) {
  return [
    `${index}. [${row.correlationId}] ${row.watchName ?? "(unknown)"}`,
    `   productKey: ${row.productKeyRedacted}`,
    `   titleFragment: ${row.titleFragment}`,
    `   grouping: ${row.grouping} (${row.groupingConfidence})`,
    `   minPrice: ${money(row.minPrice)}  priceAtMaxDiscount: ${money(row.priceAtMaxDiscount)}`,
    `   maxDiscountFromBaseline: ${pct(row.maxDiscountFromBaselinePercent)}  baseline@then: ${money(row.baselineAtMaxDiscount)}  samples@then: ${row.sampleSizeAtMaxDiscount ?? "n/a"}`,
    `   observations: ${row.observationCount}  watchCandidates: ${row.candidateCount}  alertTrue: ${row.alertTrueCount}  everWatchCandidate: ${row.everWatchCandidate}`,
    `   alertEligibility: unknown (not persisted on history rows; alertTrue counts observed sends only)`,
    `   first: ${row.firstCheckedAt ?? "n/a"}  last: ${row.lastCheckedAt ?? "n/a"}  atMaxDiscount: ${row.checkedAtAtMaxDiscount ?? "n/a"}`,
    `   identityConfidence: ${row.identityConfidence ?? "(none)"}  validationPassed@max: ${row.validationPassedAtMaxDiscount}  candidate@max: ${row.isWatchCandidateAtMaxDiscount}  dedupe@max: ${row.dedupeRoleAtMaxDiscount ?? "(none)"}`,
    `   credibility: ${row.credibilityPassed ? "passed" : `rejected (${row.credibilityRejectReason})`}`,
    `   label: retrospective anomaly candidate — requires verification (not a confirmed retailer mistake)`,
  ].join("\n");
}

function formatReport(model) {
  const lines = [];
  const push = (...parts) => {
    for (const part of parts) lines.push(part);
  };

  push("=== Historical Evidence Review v1 ===", "");
  push(
    "Purpose: deterministic, read-only retrospective over observation history to assess whether past prices support credible anomaly judgments.",
    "Non-goals: live Telegram changes, threshold edits, baseline mutation, retailer-mistake confirmation.",
    ""
  );

  if (model.generatedAt) {
    push(`Generated at (non-deterministic header): ${model.generatedAt}`, "");
  }

  push("--- Formulas ---", "");
  push(
    "priceToBaselineRatio = price / baselineAverage",
    "discountFromBaselinePercent = (1 - priceToBaselineRatio) * 100",
    "Interpretation: discountFromBaselinePercent=55 means 55% below the observation-time baseline,",
    "not that price is 55% of baseline (that would be priceToBaselineRatio=0.55).",
    "Baselines used for scoring are stored on each historical observation (observation-time).",
    "Current baselines.json / product-baselines.json are summarized separately and never joined retroactively.",
    ""
  );

  push("--- Credibility gates (primary ranking) ---", "");
  push(
    "A numerically extreme price does not automatically rank as a credible anomaly.",
    "Required at minimum:",
    "  - valid positive price",
    "  - valid positive observation-time baselineAverage",
    "  - validationPassed === true at the max-discount observation",
    "  - not an impossible/non-positive price (includes sub-$1 prices vs strong-sample baselines >= $50)",
    "Also disclosed: identityConfidence, watch-candidate status, dedupe role.",
    "isWatchCandidate is not alert eligibility; alert eligibility is unknown unless an alert was observed (alert=true).",
    "Ranking is by distinct product/watch groups (max discount desc, min price asc, watch/correlation tie-break).",
    ""
  );

  const coverage = model.coverage;
  push("--- 1. Dataset coverage ---", "");
  push(`Input history files (${coverage.historyFiles.length}):`);
  for (const file of coverage.historyFiles) {
    push(`  - ${file}`);
  }
  push(
    `Rows read (non-blank parse attempts counted in valid+malformed): valid=${coverage.validRows} malformed=${coverage.malformedLines} blank=${coverage.blankLines}`,
    `Rows in selected date window: ${coverage.rowsInDateWindow}`,
    `Earliest checkedAt: ${coverage.earliestCheckedAt ?? "(none)"}`,
    `Latest checkedAt: ${coverage.latestCheckedAt ?? "(none)"}`,
    `Date filter from: ${coverage.fromIso ?? "(none)"} to: ${coverage.toIso ?? "(none)"}`,
    "Schema generations:"
  );
  push(...linesForCountRows(coverage.schemaGenerations));
  push("Watches represented:");
  push(...linesForCountRows(coverage.watches));
  push(
    `Configured watches (products.json): ${model.products.watchCount}${model.products.error ? ` error=${model.products.error}` : ""}`
  );
  if (model.products.watchNames?.length) {
    for (const name of model.products.watchNames) {
      push(`  - ${name}`);
    }
  }
  push("");

  push("--- 2. Validation ---", "");
  const watchNames = [
    ...new Set([
      ...coverage.watches.map((w) => w.key),
      ...model.validation.passByWatch.map((w) => w.key),
      ...model.validation.failByWatch.map((w) => w.key),
    ]),
  ].sort((a, b) => a.localeCompare(b));

  for (const watch of watchNames) {
    const pass =
      model.validation.passByWatch.find((r) => r.key === watch)?.count ?? 0;
    const fail =
      model.validation.failByWatch.find((r) => r.key === watch)?.count ?? 0;
    const unknown =
      model.validation.unknownByWatch.find((r) => r.key === watch)?.count ?? 0;
    push(
      `  ${watch}: pass=${pass} fail=${fail} unknown=${unknown} passRate=${rate(pass, fail)}`
    );
  }
  push("Leading validation reasons:");
  push(...linesForCountRows(model.validation.reasons.slice(0, 15)));
  push(
    "Schema note: legacy rows often lack validationPassed; modern-identity rows usually include it.",
    ""
  );

  push("--- 3. Baseline evidence (observation-time) ---", "");
  push(
    `Rows with usable observation-time baseline: ${model.baselineEvidence.usableBaselineRows}`,
    `Rows missing/unusable observation-time baseline: ${model.baselineEvidence.missingBaselineRows}`,
    "Sample-size bands (usable baseline rows only):"
  );
  push(...linesForCountRows(model.baselineEvidence.sampleSizeBands));
  push("Discount bands (discount from observation-time baseline):");
  for (const band of DISCOUNT_BANDS) {
    const count = model.baselineEvidence.discountBands[band.id] ?? 0;
    push(`  ${band.label}: ${count}`);
  }
  push("", "Current baseline hygiene (present-state only; not used for historical scoring):");
  push(`  ${model.currentBaselines.note}`);
  push(
    `  Watch baselines present=${model.currentBaselines.watchBaselines.present} count=${model.currentBaselines.watchBaselines.watchCount}`
  );
  push(
    `  Weak-sample watches (<10): ${model.currentBaselines.watchBaselines.weakSampleWatches.length}`
  );
  push(
    `  Suspicious lowestSeen/avg<=0.4 watches: ${model.currentBaselines.watchBaselines.suspiciousLowestSeenWatches.length}`
  );
  for (const row of model.currentBaselines.watchBaselines.suspiciousLowestSeenWatches.slice(0, 10)) {
    push(`    - ${row.key} ratio=${row.lowestToAverageRatio}`);
  }
  push(
    `  Product baselines present=${model.currentBaselines.productBaselines.present} count=${model.currentBaselines.productBaselines.productCount}`
  );
  push(`  Product sample bands: ${JSON.stringify(model.currentBaselines.productBaselines.sampleBands)}`);
  push("");

  push("--- 4. Identity and duplication ---", "");
  push("Identity confidence:");
  push(...linesForCountRows(model.identity.identityConfidence));
  push(
    `With productKey: ${model.identity.withProductKey}`,
    `Missing productKey: ${model.identity.missingProductKey}`,
    "Dedupe roles:"
  );
  push(...linesForCountRows(model.identity.dedupeRoles));
  push(
    `Candidate true/false/unknown: ${model.identity.candidateTrue}/${model.identity.candidateFalse}/${model.identity.candidateUnknown}`,
    `Alert true/false/unknown: ${model.identity.alertTrue}/${model.identity.alertFalse}/${model.identity.alertUnknown}`,
    `Distinct product keys seen on multiple watches: ${model.identity.multiWatchProductKeys}`
  );
  push("Top repeated product identities (redacted):");
  for (const row of model.identity.topRepeatedProducts.slice(0, 15)) {
    push(
      `  ${row.productKeyRedacted}: observations=${row.observationCount} watches=${row.watchCount}`
    );
  }
  push("");

  const ranked = model.rankings;
  push("--- 5. Anomaly candidates ---", "");
  push(
    `Distinct groups: ${ranked.totals.groups}  credible: ${ranked.totals.credible}  near-threshold(50–60%): ${ranked.totals.nearThreshold}`,
    "",
    "Credible retrospective anomaly candidates (top):"
  );
  if (ranked.credibleCandidates.length === 0) {
    push("  (none)");
  } else {
    ranked.credibleCandidates.forEach((row, i) => {
      push(formatCandidate(row, i + 1), "");
    });
  }
  push("High numerical discounts rejected by credibility gates (top):");
  if (ranked.rejectedHighDiscount.length === 0) {
    push("  (none)", "");
  } else {
    ranked.rejectedHighDiscount.forEach((row, i) => {
      push(formatCandidate(row, i + 1), "");
    });
  }
  push("Validation-failed extremes (discount>=40%, not credible):");
  if (ranked.validationFailedExtreme.length === 0) {
    push("  (none)", "");
  } else {
    ranked.validationFailedExtreme.slice(0, 10).forEach((row, i) => {
      push(formatCandidate(row, i + 1), "");
    });
  }
  push("Near-threshold credible candidates (50–60% below baseline):");
  if (ranked.nearThreshold.length === 0) {
    push("  (none)", "");
  } else {
    ranked.nearThreshold.forEach((row, i) => {
      push(formatCandidate(row, i + 1), "");
    });
  }
  push("Missing or impossible prices (sample):");
  if (ranked.missingOrImpossiblePrice.length === 0) {
    push("  (none)");
  } else {
    for (const row of ranked.missingOrImpossiblePrice.slice(0, 10)) {
      push(
        `  - [${row.correlationId}] ${row.watchName} price=${row.priceAtMaxDiscount} reason=${row.credibilityRejectReason}`
      );
    }
  }
  push("Low-identity-confidence groups (sample):");
  if (ranked.lowIdentityConfidence.length === 0) {
    push("  (none)");
  } else {
    for (const row of ranked.lowIdentityConfidence.slice(0, 10)) {
      push(
        `  - [${row.correlationId}] ${row.watchName} identity=${row.identityConfidence} maxDiscount=${pct(row.maxDiscountFromBaselinePercent)}`
      );
    }
  }
  push("Fallback grouping (no productKey) sample:");
  if (ranked.fallbackGrouping.length === 0) {
    push("  (none)");
  } else {
    for (const row of ranked.fallbackGrouping.slice(0, 10)) {
      push(
        `  - [${row.correlationId}] ${row.watchName} observations=${row.observationCount} maxDiscount=${pct(row.maxDiscountFromBaselinePercent)}`
      );
    }
  }
  push("Insufficient/missing baseline evidence (sample):");
  if (ranked.insufficientBaseline.length === 0) {
    push("  (none)");
  } else {
    for (const row of ranked.insufficientBaseline.slice(0, 10)) {
      push(
        `  - [${row.correlationId}] ${row.watchName} baseline=${row.baselineAtMaxDiscount}`
      );
    }
  }
  push("");

  push("--- 6. Discount bands ---", "");
  for (const band of DISCOUNT_BANDS) {
    push(`  ${band.label}: ${model.baselineEvidence.discountBands[band.id] ?? 0}`);
  }
  push("");

  push("--- 7. Confidence-audit appendix ---", "");
  const audit = model.confidenceAudit;
  if (!audit.present) {
    push(audit.note);
  } else {
    push(
      `Records: ${audit.recordCount}  malformed: ${audit.malformed}  blank: ${audit.blank}`,
      `Coverage: ${audit.earliestCheckedAt ?? "(none)"} → ${audit.latestCheckedAt ?? "(none)"}`,
      "Watches:"
    );
    push(...linesForCountRows(audit.watches));
    push("Severities:");
    push(...linesForCountRows(audit.severities));
    push("Blocking reasons:");
    push(...linesForCountRows(audit.blockedReasons));
    push("Risk flags:");
    push(...linesForCountRows(audit.riskFlags));
    push("", audit.note);
    if (audit.insufficientForPolicyCalibration) {
      push(
        "IMPORTANT: Thin confidence-audit cohorts (for example dozens of records from one watch/day) are insufficient for general policy calibration."
      );
    }
  }
  push("");

  push("--- 8. Evidence limitations ---", "");
  for (const item of model.limitations) {
    push(`  - ${item}`);
  }
  push("");

  push("--- 9. Policy conclusion ---", "");
  push(model.policyConclusion.verdict);
  for (const note of model.policyConclusion.notes) {
    push(`  - ${note}`);
  }
  push("");
  push("=== End Historical Evidence Review v1 ===");

  return `${lines.join("\n")}\n`;
}

function buildCoverageSection(aggregator, historyFiles, fromIso, toIso) {
  return {
    historyFiles: historyFiles.map((f) => require("path").basename(f)).sort(),
    validRows: aggregator.validRows,
    malformedLines: aggregator.malformedLines,
    blankLines: aggregator.blankLines,
    rowsInDateWindow: aggregator.rowsInDateWindow,
    earliestCheckedAt: aggregator.earliestCheckedAt,
    latestCheckedAt: aggregator.latestCheckedAt,
    fromIso,
    toIso,
    schemaGenerations: mapToSortedRows(aggregator.schemaGenerations),
    watches: mapToSortedRows(aggregator.watches),
  };
}

module.exports = {
  formatReport,
  buildCoverageSection,
  formatCandidate,
};
