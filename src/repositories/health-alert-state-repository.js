const fs = require("fs");
const path = require("path");

const HEALTH_ALERT_STATE_FILE = "health-alert-state.json";

function getHealthAlertStatePath(root = path.join(__dirname, "..", "..")) {
  return path.join(root, "data", HEALTH_ALERT_STATE_FILE);
}

function readHealthAlertState(root) {
  const statePath = getHealthAlertStatePath(root);

  if (!fs.existsSync(statePath)) {
    return createEmptyHealthAlertState();
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return normalizeHealthAlertState(parsed);
  } catch {
    return createEmptyHealthAlertState();
  }
}

function defaultReplaceFile(tempPath, finalPath) {
  fs.renameSync(tempPath, finalPath);
}

/**
 * Write health alert state via temp file in the same directory, then atomic replace.
 * Inject `replaceFile(tempPath, finalPath)` in tests to simulate replace failures.
 */
function writeHealthAlertState(root, state, { replaceFile = defaultReplaceFile } = {}) {
  const statePath = getHealthAlertStatePath(root);
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });

  const payload = `${JSON.stringify(normalizeHealthAlertState(state), null, 2)}\n`;
  const tempPath = path.join(
    dir,
    `.${HEALTH_ALERT_STATE_FILE}.${process.pid}.${Date.now()}.${Math.random()
      .toString(16)
      .slice(2)}.tmp`
  );

  try {
    fs.writeFileSync(tempPath, payload);
    replaceFile(tempPath, statePath);
  } catch (error) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // best-effort cleanup of orphan temp
    }
    throw error;
  }
}

function createEmptyHealthAlertState() {
  return {
    issues: {},
    lastGreenDigestAt: null,
    lastWarningSentAt: null,
    lastCriticalSentAt: null,
    lastRecoverySentAt: null,
    lastActionableHealthSentAt: null,
  };
}

function normalizeHealthAlertState(state) {
  return {
    issues: state?.issues && typeof state.issues === "object" ? state.issues : {},
    lastGreenDigestAt: state?.lastGreenDigestAt ?? null,
    lastWarningSentAt: state?.lastWarningSentAt ?? null,
    lastCriticalSentAt: state?.lastCriticalSentAt ?? null,
    lastRecoverySentAt: state?.lastRecoverySentAt ?? null,
    lastActionableHealthSentAt: state?.lastActionableHealthSentAt ?? null,
  };
}

module.exports = {
  readHealthAlertState,
  writeHealthAlertState,
  getHealthAlertStatePath,
  createEmptyHealthAlertState,
  normalizeHealthAlertState,
  defaultReplaceFile,
  HEALTH_ALERT_STATE_FILE,
};
