/**
 * Dry-Run Baseline Reconstruction v1 constants.
 *
 * SCAN_CONTIGUOUS_GAP_MS: merge contiguous same-watch rows when the timestamp
 * gap is at most this many milliseconds (covers observed 1ms–scale 1+9 splits).
 * Gaps larger than this start a new reconstructed scan group.
 *
 * Gaps at or above the normal poll interval (15 minutes) are never merged;
 * SCAN_CONTIGUOUS_GAP_MS is far below that floor.
 */

const SCAN_CONTIGUOUS_GAP_MS = 1000;
const POLL_INTERVAL_MS = 15 * 60 * 1000;
const MATERIAL_DISCOUNT_DELTA_POINTS = 10;
const RECONSTRUCTION_MODE = "current-policy-replay+stored-state-comparison";
const POLICY_VERSION = "baseline-reconstruction-v1/current-validation";
const ASSUMED_CURRENCY = "USD";

module.exports = {
  SCAN_CONTIGUOUS_GAP_MS,
  POLL_INTERVAL_MS,
  MATERIAL_DISCOUNT_DELTA_POINTS,
  RECONSTRUCTION_MODE,
  POLICY_VERSION,
  ASSUMED_CURRENCY,
};
