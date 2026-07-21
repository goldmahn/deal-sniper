const {
  buildBaselineReconstructionReport,
  writeReportOutput,
  DEFAULT_LIMITATIONS,
  isPathInsideDirectory,
  getRepositoryDataDir,
} = require("./build-report");
const {
  parseBaselineReconstructionArgs,
  formatUsage,
} = require("./parse-cli");
const {
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
  MATERIAL_DISCOUNT_DELTA_POINTS,
  RECONSTRUCTION_MODE,
  POLICY_VERSION,
  ASSUMED_CURRENCY,
} = require("./constants");
const {
  normalizeEvidenceRecord,
  buildWatchKey,
  buildCorrelationId,
} = require("./evidence");
const {
  assignScanGroups,
  summarizeScanGrouping,
} = require("./scan-group");
const {
  revalidateEvidenceRecord,
  buildWatchLookup,
  summarizeRevalidation,
} = require("./revalidate");
const { reconstructDedupeForScan } = require("./reconstruct-dedupe");
const {
  streamReplayHistory,
  replayCurrentPolicy,
  selectConfidenceBaseline,
  cloneBaseline,
  DEFAULT_WINDOW_SIZE,
} = require("./replay");
const {
  compareBaselineMaps,
  redactWatchBaselineKey,
  redactProductBaselineKey,
} = require("./compare");
const {
  rerankCandidates,
  classifyCandidateDelta,
  isMaterialDiscountChange,
} = require("./rerank");
const { formatReport } = require("./format-report");

module.exports = {
  buildBaselineReconstructionReport,
  writeReportOutput,
  DEFAULT_LIMITATIONS,
  isPathInsideDirectory,
  getRepositoryDataDir,
  parseBaselineReconstructionArgs,
  formatUsage,
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
  MATERIAL_DISCOUNT_DELTA_POINTS,
  RECONSTRUCTION_MODE,
  POLICY_VERSION,
  ASSUMED_CURRENCY,
  normalizeEvidenceRecord,
  buildWatchKey,
  buildCorrelationId,
  assignScanGroups,
  summarizeScanGrouping,
  revalidateEvidenceRecord,
  buildWatchLookup,
  summarizeRevalidation,
  reconstructDedupeForScan,
  streamReplayHistory,
  replayCurrentPolicy,
  selectConfidenceBaseline,
  cloneBaseline,
  DEFAULT_WINDOW_SIZE,
  compareBaselineMaps,
  redactWatchBaselineKey,
  redactProductBaselineKey,
  rerankCandidates,
  classifyCandidateDelta,
  isMaterialDiscountChange,
  formatReport,
};
