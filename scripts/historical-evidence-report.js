#!/usr/bin/env node
const path = require("path");
const {
  buildHistoricalEvidenceReport,
  writeReportOutput,
  parseHistoricalEvidenceArgs,
  formatUsage,
} = require("../src/historical-evidence");

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseHistoricalEvidenceArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error("");
    console.error(formatUsage());
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    process.stdout.write(formatUsage());
    return;
  }

  const root = path.join(__dirname, "..");

  try {
    const { text } = await buildHistoricalEvidenceReport({
      root,
      historyPaths: args.historyPaths,
      allHistory: args.allHistory,
      fromIso: args.from,
      toIso: args.to,
      confidenceAuditPath: args.confidenceAuditPath,
      baselinesPath: args.baselinesPath,
      productBaselinesPath: args.productBaselinesPath,
      productsPath: args.productsPath,
      includeGeneratedAt: args.includeGeneratedAt,
    });

    if (args.outputPath) {
      const result = writeReportOutput(text, args.outputPath);
      process.stdout.write(
        `Wrote historical evidence report to ${result.path}\n`
      );
    } else {
      process.stdout.write(text);
    }
  } catch (error) {
    console.error(`historical-evidence-report failed: ${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
