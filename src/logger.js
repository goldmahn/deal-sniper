const fs = require("fs");
const path = require("path");
const { dealsniperLogPath } = require("./monthly-paths");

const DEFAULT_ROOT = path.join(__dirname, "..");

/** Optional override root used by unit tests. Production leaves this null. */
let configuredRoot = null;

function setLogRoot(nextRoot) {
  if (nextRoot == null || nextRoot === "") {
    configuredRoot = null;
    return;
  }
  configuredRoot = path.resolve(String(nextRoot));
}

function clearLogRoot() {
  configuredRoot = null;
}

/** Returns the active override root, or null when using the package default. */
function getConfiguredLogRoot() {
  return configuredRoot;
}

function resolveRoot() {
  return configuredRoot ?? DEFAULT_ROOT;
}

function getLogPath() {
  return dealsniperLogPath(resolveRoot());
}

/** Always resolves under the package root, ignoring any test override. */
function getProductionLogPath() {
  return dealsniperLogPath(DEFAULT_ROOT);
}

function ensureLogDir() {
  const logDir = path.join(resolveRoot(), "logs");
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
}

function writeLog(message) {
  ensureLogDir();
  const line = `[${new Date().toISOString()}] ${message}\n`;
  fs.appendFileSync(getLogPath(), line);
}

module.exports = {
  writeLog,
  getLogPath,
  getProductionLogPath,
  getConfiguredLogRoot,
  setLogRoot,
  clearLogRoot,
};
