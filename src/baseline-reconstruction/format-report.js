const {
  RECONSTRUCTION_MODE,
  POLICY_VERSION,
  ASSUMED_CURRENCY,
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
  MATERIAL_DISCOUNT_DELTA_POINTS,
} = require("./constants");

function line(parts) {
  return parts.filter((p) => p != null && p !== "").join(" ");
}

function kvTable(rows, columns) {
  if (!rows || rows.length === 0) {
    return ["(none)"];
  }
  const out = [];
  out.push(columns.join(" | "));
  out.push(columns.map(() => "---").join(" | "));
  for (const row of rows) {
    out.push(columns.map((c) => formatCell(row[c])).join(" | "));
  }
  return out;
}

function formatCell(value) {
  if (value == null) return "—";
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function section(title, bodyLines) {
  return [`## ${title}`, "", ...bodyLines, ""];
}

function formatCounts(rows) {
  if (!rows || rows.length === 0) return "(none)";
  return rows.map((r) => `${r.key}=${r.count}`).join(", ");
}

function candidateLines(rows) {
  if (!rows || rows.length === 0) return ["(none)"];
  return rows.slice(0, 15).map((r) =>
    line([
      "-",
      `id=${r.correlationId}`,
      `watch=${r.watchName}`,
      `retailer=${r.retailer}`,
      `key=${r.productKeyRedacted}`,
      `storedDisc=${formatCell(r.storedMaxDiscountPercent)}`,
      `reconDisc=${formatCell(r.reconstructedMaxDiscountPercent)}`,
      `deltaPp=${formatCell(r.discountDeltaPoints)}`,
      r.titleFragment ? `title~=${r.titleFragment}` : null,
    ])
  );
}

function formatReport(model) {
  const lines = [];
  lines.push("# Dry-Run Baseline Reconstruction v1");
  lines.push("");
  if (model.generatedAt) {
    lines.push(`generatedAt: ${model.generatedAt}`);
    lines.push("");
  }

  lines.push(
    ...section("1. Purpose and non-goals", [
      "Purpose: reconstruct what current watch and product baselines would contain if history were replayed under today’s validation policy, then compare to stored runtime baselines and re-rank retrospective anomaly candidates.",
      "",
      "Non-goals:",
      "- Repair or write baselines",
      "- Change live alert behavior or Telegram",
      "- Add retailers or adapters",
      "- Exact historical validator replay",
      "- Confirm retailer pricing mistakes",
      "- Recommend exact live alert thresholds",
    ])
  );

  lines.push(
    ...section("2. Reconstruction mode and policy version", [
      `Mode: ${model.mode ?? RECONSTRUCTION_MODE}`,
      `Policy version: ${model.policyVersion ?? POLICY_VERSION}`,
      `Assumed currency for current Newegg history: ${model.assumedCurrency ?? ASSUMED_CURRENCY} (explicit assumption)`,
      `BASELINE_WINDOW_SIZE used: ${model.windowSize}`,
      `Material discount delta threshold (reporting-only): ${model.materialDiscountDeltaPoints ?? MATERIAL_DISCOUNT_DELTA_POINTS} percentage points`,
    ])
  );

  lines.push(
    ...section("3. Input coverage and schemas", [
      `History files: ${model.coverage.historyFiles.length}`,
      ...model.coverage.historyFiles.map((f) => `- ${f}`),
      `Rows read: ${model.coverage.rowsRead}`,
      `Rows processed (after date filter): ${model.coverage.rowsProcessed}`,
      `Blank lines: ${model.coverage.blank}`,
      `Malformed lines: ${model.coverage.malformed}`,
      `Date from: ${model.coverage.fromIso ?? "(none)"}`,
      `Date to: ${model.coverage.toIso ?? "(none)"}`,
      `Schema generations: ${formatCounts(model.coverage.schemaCounts)}`,
      `Retailers observed: ${formatCounts(model.coverage.retailerCounts)}`,
      `Configured watches loaded: ${model.coverage.watchCount}`,
    ])
  );

  lines.push(
    ...section("4. Exact-versus-approximate disclosure", [
      "IMPORTANT — reconstruction is approximate under current policy:",
      "- Historical validator versions were not persisted.",
      "- Durable scan IDs were not persisted.",
      "- Reconstruction uses current validation policy (not historical validators).",
      "- Scan boundaries require a disclosed contiguous-row heuristic.",
      "- Original dedupe ordering may not be perfectly recoverable; JSONL file order is the stand-in.",
      "- Stored historical baselineAverage is post-update and must not be treated as the pre-alert baseline.",
      "- No misleading exact mode is offered.",
    ])
  );

  lines.push(
    ...section("5. Scan-grouping quality", [
      `Groups: ${model.scanGrouping.groupCount}`,
      `Ambiguous or low/medium confidence groups: ${model.scanGrouping.ambiguousOrLowConfidenceGroups}`,
      `By confidence: high=${model.scanGrouping.byConfidence.high ?? 0} medium=${model.scanGrouping.byConfidence.medium ?? 0} low=${model.scanGrouping.byConfidence.low ?? 0}`,
      `Contiguous gap threshold: ${SCAN_CONTIGUOUS_GAP_MS}ms`,
      `Poll interval floor (never merge across): ${POLL_INTERVAL_MS}ms`,
      "Method: preserve JSONL order; group contiguous same-retailer+watch rows; split on retailer/watch change or gap > threshold; merge millisecond-scale splits within the threshold.",
    ])
  );

  lines.push(
    ...section("6. Stored-versus-current validation results", [
      `previously_passed_now_fails: ${model.revalidation.counts.previously_passed_now_fails ?? 0}`,
      `previously_failed_now_passes: ${model.revalidation.counts.previously_failed_now_passes ?? 0}`,
      `same_result: ${model.revalidation.counts.same_result ?? 0}`,
      `cannot_revalidate: ${model.revalidation.counts.cannot_revalidate ?? 0}`,
      `no_stored_result: ${model.revalidation.counts.no_stored_result ?? 0}`,
      "",
      "Leading reconstructed failure reasons:",
      ...kvTable(model.revalidation.leadingReconstructedFailureReasons, [
        "key",
        "count",
      ]),
    ])
  );

  lines.push(
    ...section("7. Watch-baseline reconstruction", [
      `Reconstructed watch baseline keys: ${model.watchBaselines.reconstructedCount}`,
      `Stored watch baseline keys: ${model.watchBaselines.storedCount}`,
      "Scope: retailer + watch. Contributors: current-validation-passing, reconstructed-deduped listings. Rolling window in price observations via computeUpdatedBaseline. lowestSeen/highestSeen are all-time across accepted replay inputs.",
    ])
  );

  lines.push(
    ...section("8. Product-baseline reconstruction", [
      `Reconstructed product baseline keys: ${model.productBaselines.reconstructedCount}`,
      `Stored product baseline keys: ${model.productBaselines.storedCount}`,
      "Scope: retailer + product key (not watch-scoped). Any non-null product key qualifies, matching production. Cross-watch observations may share a key within one retailer. No cross-retailer pooling.",
    ])
  );

  lines.push(
    ...section("9. Stored-state differences", [
      `Watch material differences: ${model.comparison.watch.materialDifferences}`,
      `Watch stored-only / reconstructed-only / both: ${model.comparison.watch.storedOnly} / ${model.comparison.watch.reconstructedOnly} / ${model.comparison.watch.both}`,
      `Product material differences: ${model.comparison.product.materialDifferences}`,
      `Product stored-only / reconstructed-only / both: ${model.comparison.product.storedOnly} / ${model.comparison.product.reconstructedOnly} / ${model.comparison.product.both}`,
      "",
      "Likely cause counts:",
      ...kvTable(model.comparison.causeCounts, ["key", "count"]),
      "",
      "Top material watch diffs (redacted keys):",
      ...kvTable(
        model.comparison.watch.materialRows.map((r) => ({
          keyRedacted: r.keyRedacted,
          presence: r.presence,
          storedAverage: r.storedAverage,
          reconstructedAverage: r.reconstructedAverage,
          averageAbsoluteDelta: r.averageAbsoluteDelta,
          averagePercentDelta: r.averagePercentDelta,
          likelyCause: r.likelyCause,
        })),
        [
          "keyRedacted",
          "presence",
          "storedAverage",
          "reconstructedAverage",
          "averageAbsoluteDelta",
          "averagePercentDelta",
          "likelyCause",
        ]
      ),
      "",
      "Top material product diffs (redacted keys):",
      ...kvTable(
        model.comparison.product.materialRows.map((r) => ({
          keyRedacted: r.keyRedacted,
          presence: r.presence,
          storedAverage: r.storedAverage,
          reconstructedAverage: r.reconstructedAverage,
          averageAbsoluteDelta: r.averageAbsoluteDelta,
          likelyCause: r.likelyCause,
        })),
        [
          "keyRedacted",
          "presence",
          "storedAverage",
          "reconstructedAverage",
          "averageAbsoluteDelta",
          "likelyCause",
        ]
      ),
    ])
  );

  lines.push(
    ...section("10. Pollution attribution", [
      `Previously passed, now fails (entered historical baseline path under old policy): ${model.pollution.previouslyPassedNowFails}`,
      `Impossible/non-positive reconstructed prices observed: ${model.pollution.impossiblePrice}`,
      `Non-positive finite prices accepted by production-compatible kernel: ${model.pollution.nonPositiveFiniteAccepted}`,
      `Missing current watch configuration: ${model.pollution.missingWatchConfig}`,
      `Weak/missing identity (non-high confidence on kept contributors): ${model.pollution.weakIdentity}`,
      `Rows in scans with no watch-baseline update: ${model.pollution.excludedFromWatchBaseline}`,
      `Kept contributors without product key (no product-baseline update): ${model.pollution.excludedFromProductBaseline}`,
      "",
      "Reconstructed validation failure reasons:",
      ...kvTable(model.pollution.reconstructedFailureReasons ?? [], [
        "key",
        "count",
      ]),
      "",
      "Active-window vs all-time contamination is inferred from stored/reconstructed window vs lowest/highest deltas (see cause counts above). This report does not invoke hygiene commands that print raw evidence.",
    ])
  );

  lines.push(
    ...section("11. Candidate ranking deltas", [
      `Material discount delta threshold: ${model.candidates.materialDiscountDeltaPoints} pp`,
      `Totals: ${JSON.stringify(model.candidates.totals)}`,
    ])
  );

  lines.push(
    ...section("12. Candidates that remain/disappear/change materially", [
      "Remains materially anomalous (sample):",
      ...candidateLines(model.candidates.remains_materially_anomalous),
      "",
      "Appears only after reconstruction (sample):",
      ...candidateLines(model.candidates.appears_only_after_reconstruction),
      "",
      "Disappears after reconstruction (sample):",
      ...candidateLines(model.candidates.disappears_after_reconstruction),
      "",
      "Materially increases (sample):",
      ...candidateLines(model.candidates.materially_increases),
      "",
      "Materially decreases (sample):",
      ...candidateLines(model.candidates.materially_decreases),
      "",
      "Rejected by current validation (sample):",
      ...candidateLines(model.candidates.rejected_by_current_validation),
      "",
      "Insufficient reconstructed baseline (sample):",
      ...candidateLines(model.candidates.insufficient_reconstructed_baseline),
      "",
      "Cannot compare (sample):",
      ...candidateLines(model.candidates.cannot_compare),
    ])
  );

  lines.push(
    ...section("13. Retailer/source scope and isolation", [
      "v1 implements no cross-retailer policy. Baselines and candidate rankings are scoped by retailer.",
      "Synthetic multi-retailer fixtures verify that adding another retailer does not alter Newegg reconstructed baselines or Newegg candidate rankings.",
      "No production retailer adapter or watch is added by this tool.",
      `Retailers in this run: ${formatCounts(model.coverage.retailerCounts)}`,
    ])
  );

  lines.push(
    ...section("14. Known unknown fields", [
      "Unknown/null and never invented for comparability: shippingAmount, effectivePrice, condition, availability, sellerIdentity, sellerType.",
      `Currency assumed ${ASSUMED_CURRENCY} for current Newegg evidence only when disclosed above.`,
    ])
  );

  lines.push(
    ...section("15. Privacy statement", [
      "Default output omits full URLs, full titles, raw product keys, raw item IDs, credentials, and complete source rows.",
      "Correlation uses short stable ids, redacted product-key suffixes, and bounded title fragments.",
      "Internal full titles are used only for revalidation and are not written to the report.",
    ])
  );

  lines.push(
    ...section("16. No-mutation proof", [
      "This report performs no writes to history, baselines, product baselines, products, alert/health state, or operational logs.",
      "No files are written under data/.",
      "No Telegram activity and no LaunchAgent restart are performed by this command.",
      // Runtime/RSS are non-deterministic; include only with --include-generated-at.
      model.generatedAt && model.runtime
        ? `Runtime ms: ${model.runtime.elapsedMs}; peak RSS MB (approx): ${model.runtime.peakRssMb}`
        : "Runtime/RSS metrics omitted from deterministic default output (use --include-generated-at).",
      model.mutationProof
        ? `Mutation proof note: ${model.mutationProof}`
        : "External verification scripts may hash inputs before/after; this process itself opens inputs read-only.",
    ])
  );

  lines.push(
    ...section("17. Limitations", [
      ...(model.limitations ?? []).map((l) => `- ${l}`),
    ])
  );

  lines.push(
    ...section("18. Policy conclusion", [
      model.policyConclusion?.verdict ??
        "No live baseline or alert-policy change performed or justified automatically.",
      ...(model.policyConclusion?.notes ?? []).map((n) => `- ${n}`),
    ])
  );

  return `${lines.join("\n").trimEnd()}\n`;
}

module.exports = {
  formatReport,
};
