const { readdirSync } = require("fs");
const { join } = require("path");
const { spawnSync } = require("child_process");

const testDir = join(__dirname, "..", "test");
const testFiles = readdirSync(testDir)
  .filter((name) => name.endsWith(".test.js"))
  .sort()
  .map((name) => join(testDir, name));

if (testFiles.length === 0) {
  console.error("No test files found in test/");
  process.exit(1);
}

const isolateLogs = join(__dirname, "..", "test", "setup-isolated-logs.js");

const result = spawnSync(
  process.execPath,
  ["-r", isolateLogs, "--test", ...testFiles],
  {
    stdio: "inherit",
  }
);

process.exit(result.status ?? 1);
