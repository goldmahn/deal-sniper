const fs = require("fs");
const readline = require("readline");

function inc(map, key) {
  const k = key == null || key === "" ? "(none)" : String(key);
  map.set(k, (map.get(k) || 0) + 1);
}

function sortedCounts(map) {
  return [...map.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.key.localeCompare(b.key);
    });
}

/**
 * Stream confidence-audit JSONL. Thin cohorts are disclosed explicitly.
 */
async function summarizeConfidenceAudit(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      present: false,
      path: filePath ?? null,
      recordCount: 0,
      malformed: 0,
      blank: 0,
      insufficientForPolicyCalibration: true,
      note:
        "Confidence-audit file missing. Appendix is empty; insufficient for general policy calibration.",
    };
  }

  const severities = new Map();
  const blockedReasons = new Map();
  const riskFlags = new Map();
  const watches = new Map();
  let recordCount = 0;
  let malformed = 0;
  let blank = 0;
  let earliest = null;
  let latest = null;

  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) {
      blank += 1;
      continue;
    }
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      malformed += 1;
      continue;
    }
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      malformed += 1;
      continue;
    }

    recordCount += 1;
    inc(severities, raw.severity);
    inc(blockedReasons, raw.alertBlockedReason);
    inc(watches, raw.watchName);
    for (const flag of raw.riskFlags ?? []) {
      inc(riskFlags, flag);
    }
    const ts = raw.checkedAt;
    if (typeof ts === "string") {
      if (!earliest || ts < earliest) earliest = ts;
      if (!latest || ts > latest) latest = ts;
    }
  }

  const watchRows = sortedCounts(watches);
  const insufficientForPolicyCalibration =
    recordCount < 100 || watchRows.length < 3;

  return {
    present: true,
    path: filePath,
    recordCount,
    malformed,
    blank,
    earliestCheckedAt: earliest,
    latestCheckedAt: latest,
    watches: watchRows,
    severities: sortedCounts(severities),
    blockedReasons: sortedCounts(blockedReasons),
    riskFlags: sortedCounts(riskFlags),
    insufficientForPolicyCalibration,
    note: insufficientForPolicyCalibration
      ? "Confidence-audit coverage is too thin for general policy calibration (need broader watches and dates). Treat as an appendix only."
      : "Confidence-audit coverage may inform review but still does not justify automatic live threshold changes.",
  };
}

module.exports = {
  summarizeConfidenceAudit,
};
