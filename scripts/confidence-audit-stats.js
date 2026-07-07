const fs = require("fs");
const path = require("path");

const {
  getConfidenceAuditPath,
  readConfidenceAuditRecords,
} = require("../src/repositories/confidence-audit-repository");

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function countBy(records, keyFn) {
  const counts = new Map();

  for (const record of records) {
    const key = keyFn(record) ?? "(none)";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return [...counts.entries()].sort((left, right) => {
    if (right[1] !== left[1]) {
      return right[1] - left[1];
    }
    return String(left[0]).localeCompare(String(right[0]));
  });
}

function printSection(title, rows) {
  console.log(title);
  if (rows.length === 0) {
    console.log("  (none)");
    return;
  }

  for (const [key, count] of rows) {
    console.log(`  ${key}: ${count}`);
  }
}

function runStats(root = path.join(__dirname, "..")) {
  const auditPath = getConfidenceAuditPath(root);
  const relativePath = path.relative(root, auditPath);

  if (!fs.existsSync(auditPath)) {
    console.log("=== Confidence Audit Stats ===\n");
    console.log(`File: ${relativePath}`);
    console.log("File size: missing");
    console.log("Total records: 0");
    return;
  }

  const { size } = fs.statSync(auditPath);
  const records = readConfidenceAuditRecords(root);

  const byBlockedReason = countBy(
    records,
    (record) => record.alertBlockedReason
  );
  const bySeverity = countBy(records, (record) => record.severity);
  const riskFlagRows = [];
  for (const record of records) {
    for (const flag of record.riskFlags ?? []) {
      riskFlagRows.push({ flag });
    }
  }
  const topRiskFlags = countBy(riskFlagRows, (row) => row.flag).slice(0, 10);
  const topWatches = countBy(
    records,
    (record) => record.watchName ?? "(unknown watch)"
  ).slice(0, 10);

  console.log("=== Confidence Audit Stats ===\n");
  console.log(`File: ${relativePath}`);
  console.log(`File size: ${formatBytes(size)}`);
  console.log(`Total records: ${records.length}`);
  console.log("");
  printSection("Records by alertBlockedReason:", byBlockedReason);
  console.log("");
  printSection("Records by severity:", bySeverity);
  console.log("");
  printSection("Top 10 riskFlags:", topRiskFlags);
  console.log("");
  printSection("Top 10 watches by audit count:", topWatches);
}

if (require.main === module) {
  try {
    runStats();
  } catch (error) {
    console.error(`confidence-audit-stats failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { runStats, formatBytes, countBy };
