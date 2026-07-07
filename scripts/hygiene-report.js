const path = require("path");
const { buildHealthReport } = require("../src/health");

function collectPollutedProductBaselineIssues(report) {
  return (report?.layers?.data?.issues ?? []).filter(
    (issue) => issue.code === "polluted_product_baselines"
  );
}

function formatMoney(value) {
  if (value == null || !Number.isFinite(value)) {
    return null;
  }

  return `$${Number(value).toFixed(2).replace(/\.00$/, "")}`;
}

function formatReasonLines(detail) {
  const lines = [];

  if (Array.isArray(detail.validationReasons) && detail.validationReasons.length > 0) {
    lines.push(`Validation: ${detail.validationReasons.join("; ")}`);
  }

  if (detail.reason) {
    lines.push(`Reason: ${detail.reason}`);
  }

  if (detail.message) {
    lines.push(`Reason: ${detail.message}`);
  }

  if (detail.validationFailure) {
    lines.push(`Validation: ${detail.validationFailure}`);
  }

  return lines;
}

function formatDetailBlock(detail, index) {
  const lines = [`${index}. ${detail.watchName ?? "(unknown watch)"}`];

  if (detail.productKey) {
    lines.push(`   productKey: ${detail.productKey}`);
  }

  if (detail.title) {
    lines.push(`   title: ${detail.title}`);
  }

  const lowestSeen = formatMoney(detail.lowestSeen);
  if (lowestSeen) {
    lines.push(`   lowestSeen: ${lowestSeen}`);
  }

  for (const reasonLine of formatReasonLines(detail)) {
    lines.push(`   ${reasonLine}`);
  }

  return lines;
}

function formatScopeSection(scopeLabel, issue) {
  const details = issue?.details ?? [];
  const lines = [
    `${scopeLabel} (${details.length} shown${issue?.message ? ` — ${issue.message}` : ""})`,
    "",
  ];

  if (details.length === 0) {
    lines.push("  (none)");
    return lines;
  }

  details.forEach((detail, index) => {
    lines.push(...formatDetailBlock(detail, index + 1));
    lines.push("");
  });

  return lines;
}

function formatHygieneReport(report) {
  const issues = collectPollutedProductBaselineIssues(report);
  const liveIssue = issues.find((issue) => issue.scope === "live") ?? null;
  const historicalIssue =
    issues.find((issue) => issue.scope === "historical") ?? null;
  const liveDetails = liveIssue?.details ?? [];
  const historicalDetails = historicalIssue?.details ?? [];

  if (liveDetails.length === 0 && historicalDetails.length === 0) {
    return "=== Hygiene Report ===\n\nNo polluted product baselines found.\n";
  }

  const lines = ["=== Hygiene Report ===", ""];

  if (liveDetails.length > 0) {
    lines.push(...formatScopeSection("Live", liveIssue));
  }

  if (historicalDetails.length > 0) {
    lines.push(...formatScopeSection("Historical", historicalIssue));
  }

  return `${lines.join("\n").trim()}\n`;
}

function runHygieneReport(root = process.cwd()) {
  const report = buildHealthReport({ root, watchRunning: true });
  const output = formatHygieneReport(report);
  console.log(output);
  return output;
}

if (require.main === module) {
  try {
    runHygieneReport();
  } catch (error) {
    console.error(`hygiene-report failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  collectPollutedProductBaselineIssues,
  formatDetailBlock,
  formatHygieneReport,
  runHygieneReport,
};
