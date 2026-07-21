const {
  buildHistoricalEvidenceReport,
  writeReportOutput,
  DEFAULT_LIMITATIONS,
  isPathInsideDirectory,
  getRepositoryDataDir,
} = require("./build-report");
const {
  parseHistoricalEvidenceArgs,
  formatUsage,
} = require("./parse-cli");
const {
  deriveBaselineRatios,
  DISCOUNT_BANDS,
  discountBandId,
} = require("./ratios");
const {
  normalizeObservation,
  classifySchemaGeneration,
} = require("./normalize");
const { redactProductKey, redactTitleFragment } = require("./redact");
const {
  passesCredibilityGates,
  compareCandidates,
  rankGroups,
} = require("./rank");
const { resolveHistoryFiles } = require("./discover");

module.exports = {
  buildHistoricalEvidenceReport,
  writeReportOutput,
  DEFAULT_LIMITATIONS,
  parseHistoricalEvidenceArgs,
  formatUsage,
  deriveBaselineRatios,
  DISCOUNT_BANDS,
  discountBandId,
  normalizeObservation,
  classifySchemaGeneration,
  redactProductKey,
  redactTitleFragment,
  passesCredibilityGates,
  compareCandidates,
  rankGroups,
  resolveHistoryFiles,
  isPathInsideDirectory,
  getRepositoryDataDir,
};
