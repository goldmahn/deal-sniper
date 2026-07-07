const fs = require("fs");
const path = require("path");

const CONFIDENCE_AUDIT_FILE = "confidence-audit.jsonl";

function getConfidenceAuditPath(root = path.join(__dirname, "..", "..")) {
  return path.join(root, "data", CONFIDENCE_AUDIT_FILE);
}

function appendConfidenceAuditRecord(root, record) {
  const auditPath = getConfidenceAuditPath(root);
  fs.mkdirSync(path.dirname(auditPath), { recursive: true });
  fs.appendFileSync(auditPath, JSON.stringify(record) + "\n");
}

function readConfidenceAuditRecords(root) {
  const auditPath = getConfidenceAuditPath(root);

  if (!fs.existsSync(auditPath)) {
    return [];
  }

  const content = fs.readFileSync(auditPath, "utf8").trim();
  if (!content) {
    return [];
  }

  return content.split("\n").map((line) => JSON.parse(line));
}

module.exports = {
  CONFIDENCE_AUDIT_FILE,
  getConfidenceAuditPath,
  appendConfidenceAuditRecord,
  readConfidenceAuditRecords,
};
