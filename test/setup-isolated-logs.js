/**
 * Preload for `npm test`: redirect Deal Sniper operational logs to a temp
 * directory so unit tests never append to logs/dealsniper-YYYY-MM.log.
 *
 * Production processes do not load this file.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { setLogRoot, clearLogRoot } = require("../src/logger");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dealsniper-test-logs-"));
fs.mkdirSync(path.join(tempRoot, "logs"), { recursive: true });
setLogRoot(tempRoot);

function cleanup() {
  clearLogRoot();
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup; temp dirs are also OS-reclaimed.
  }
}

process.on("exit", cleanup);
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(143);
});
