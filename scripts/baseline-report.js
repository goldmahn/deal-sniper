const path = require("path");

const { loadWatches } = require("../src/repositories/watches-repository");
const { readBaselines } = require("../src/repositories/baseline-repository");

const DDR4_WATCH_NAMES = new Set([
  "DDR4 32GB Desktop RAM Newegg Category",
  "DDR4 64GB Desktop RAM Newegg Category",
]);

function formatMoney(value) {
  if (value == null || !Number.isFinite(value)) {
    return "n/a";
  }

  return `$${Number(value).toFixed(2).replace(/\.00$/, "")}`;
}

function formatWatchBaselineLine(watchName, entry) {
  if (!entry) {
    return `${watchName}\n  (no baseline yet)`;
  }

  return [
    watchName,
    `  averagePrice: ${formatMoney(entry.averagePrice)}`,
    `  marketSampleSize: ${entry.marketSampleSize ?? 0}`,
    `  lowestSeen: ${formatMoney(entry.lowestSeen)}`,
    `  highestSeen: ${formatMoney(entry.highestSeen)}`,
    `  updatedAt: ${entry.updatedAt ?? "n/a"}`,
  ].join("\n");
}

function buildWatchBaselineReport(root = path.join(__dirname, "..")) {
  const watches = loadWatches(root);
  const baselines = readBaselines(root);

  const lines = ["=== Watch Baseline Report ===", ""];

  const ddr4Watches = watches.filter((watch) => DDR4_WATCH_NAMES.has(watch.name));
  const otherWatches = watches.filter((watch) => !DDR4_WATCH_NAMES.has(watch.name));

  if (ddr4Watches.length > 0) {
    lines.push("--- DDR4 watches ---");
    for (const watch of ddr4Watches) {
      const key = `${watch.store}:${watch.name}`;
      lines.push(formatWatchBaselineLine(watch.name, baselines[key]));
      lines.push("");
    }
  }

  lines.push("--- All watches ---");
  for (const watch of watches) {
    const key = `${watch.store}:${watch.name}`;
    const marker = DDR4_WATCH_NAMES.has(watch.name) ? " [DDR4]" : "";
    lines.push(formatWatchBaselineLine(`${watch.name}${marker}`, baselines[key]));
    lines.push("");
  }

  return `${lines.join("\n").trim()}\n`;
}

function runBaselineReport(root = process.cwd()) {
  const output = buildWatchBaselineReport(root);
  console.log(output);
  return output;
}

if (require.main === module) {
  try {
    runBaselineReport();
  } catch (error) {
    console.error(`baseline-report failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  buildWatchBaselineReport,
  runBaselineReport,
};
