const { validateListingTitle } = require("../validation");

/**
 * Revalidate evidence titles under current watch requirements.
 * Missing watch config → cannot revalidate (does not silently pass).
 */
function revalidateEvidenceRecord(record, watchByKey) {
  if (!record.watchKey || !watchByKey.has(record.watchKey)) {
    record.reconstructedValidationPassed = false;
    record.reconstructedValidationReasons = [
      "missing_current_watch_configuration",
    ];
    record.revalidationStatus = "cannot_revalidate";
    return record;
  }

  if (record._title == null || String(record._title).trim() === "") {
    record.reconstructedValidationPassed = false;
    record.reconstructedValidationReasons = ["missing_title"];
    record.revalidationStatus = "cannot_revalidate";
    return record;
  }

  const watch = watchByKey.get(record.watchKey);
  const result = validateListingTitle(record._title, watch.requirements);
  record.reconstructedValidationPassed = result.validationPassed;
  record.reconstructedValidationReasons = result.validationReasons ?? [];

  if (record.storedValidationPassed == null) {
    record.revalidationStatus = "no_stored_result";
  } else if (
    record.storedValidationPassed === true &&
    record.reconstructedValidationPassed === false
  ) {
    record.revalidationStatus = "previously_passed_now_fails";
  } else if (
    record.storedValidationPassed === false &&
    record.reconstructedValidationPassed === true
  ) {
    record.revalidationStatus = "previously_failed_now_passes";
  } else if (
    record.storedValidationPassed === record.reconstructedValidationPassed
  ) {
    record.revalidationStatus = "same_result";
  } else {
    record.revalidationStatus = "same_result";
  }

  return record;
}

function buildWatchLookup(watches) {
  const map = new Map();
  for (const watch of watches) {
    if (!watch?.store || !watch?.name) {
      continue;
    }
    map.set(`${watch.store}:${watch.name}`, watch);
  }
  return map;
}

function summarizeRevalidation(records) {
  const counts = {
    previously_passed_now_fails: 0,
    previously_failed_now_passes: 0,
    same_result: 0,
    cannot_revalidate: 0,
    no_stored_result: 0,
  };
  const reasonCounts = new Map();

  for (const record of records) {
    const status = record.revalidationStatus ?? "cannot_revalidate";
    counts[status] = (counts[status] ?? 0) + 1;
    if (record.reconstructedValidationPassed === false) {
      for (const reason of record.reconstructedValidationReasons ?? []) {
        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
      }
    }
  }

  return {
    counts,
    leadingReconstructedFailureReasons: [...reasonCounts.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return a.key.localeCompare(b.key);
      })
      .slice(0, 20),
  };
}

module.exports = {
  revalidateEvidenceRecord,
  buildWatchLookup,
  summarizeRevalidation,
};
