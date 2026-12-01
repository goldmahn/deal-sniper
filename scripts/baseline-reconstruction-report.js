#!/usr/bin/env node
const path = require("path");
const {
  buildBaselineReconstructionReport,
  writeReportOutput,
  parseBaselineReconstructionArgs,
  formatUsage,
} = require("../src/baseline-reconstruction");

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseBaselineReconstructionArgs(argv);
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
    const { text } = await buildBaselineReconstructionReport({
      root,
      historyPaths: args.historyPaths,
      allHistory: args.allHistory,
      fromIso: args.from,
      toIso: args.to,
      baselinesPath: args.baselinesPath,
      productBaselinesPath: args.productBaselinesPath,
      productsPath: args.productsPath,
      includeGeneratedAt: args.includeGeneratedAt,
    });

    if (args.outputPath) {
      const result = writeReportOutput(text, args.outputPath);
      process.stdout.write(
        `Wrote baseline reconstruction report to ${result.path}\n`
      );
    } else {
      process.stdout.write(text);
    }
  } catch (error) {
    console.error(`baseline-reconstruction-report failed: ${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
