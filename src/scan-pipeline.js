const { checkNeweggSearch } = require("./stores/newegg");
const { checkCraigslistSearch } = require("./stores/craigslist");
const { checkCdwSearch } = require("./stores/cdw");
const { enrichNeweggListingIdentity } = require("./identity/newegg-ram");
const { enrichCdwListingIdentity } = require("./identity/cdw");
const {
  dedupeValidListingsByProductKey,
  annotateResultsDedupe,
} = require("./identity/dedupe-by-product-key");
const { getBaseline, updateBaseline } = require("./baselines");
const { getProductBaseline } = require("./product-baselines");
const { evaluateDealConfidence } = require("./deal-confidence");
const { maybeAppendConfidenceAudit } = require("./confidence-audit");
const {
  shouldSendTelegramAlert,
  recordAlertSent,
  resolveAlertStateKey,
} = require("./alert-state");
const { sendTelegramMessage } = require("./telegram");

function pickWatchCandidate(results) {
  let best = null;

  for (const result of results) {
    if (result.price === null) continue;
    if (!best || result.price < best.price) {
      best = result;
    }
  }

  return best;
}

async function scrapeWatch(page, watch) {
  switch (watch.store) {
    case "newegg":
      return { results: await checkNeweggSearch(page, watch) };

    case "craigslist":
      return { results: await checkCraigslistSearch(page, watch) };

    case "cdw":
      return { results: await checkCdwSearch(page, watch) };

    default:
      return { unknownStore: watch.store, results: [] };
  }
}

function resolveFreshValidateListingTitle() {
  for (const modulePath of [
    "./storage-capacity",
    "./exclusion-terms",
    "./ram-layout",
    "./validation",
  ]) {
    delete require.cache[require.resolve(modulePath)];
  }

  return require("./validation").validateListingTitle;
}

function validateListings(results, watch) {
  const validateListingTitle = resolveFreshValidateListingTitle();

  for (const result of results) {
    const validation = validateListingTitle(result.title, watch.requirements);
    result.validationPassed = validation.validationPassed;
    result.validationReasons = validation.validationReasons;
  }

  return results;
}

function enrichIdentity(results) {
  for (const result of results) {
    if (result.store === "newegg") {
      enrichNeweggListingIdentity(result);
    } else if (result.store === "cdw") {
      enrichCdwListingIdentity(result);
    }
  }

  return results;
}

function dedupeListings(results) {
  const validResults = results.filter((result) => result.validationPassed);

  const { keptForCandidate, keptSet, duplicatesCollapsed } =
    dedupeValidListingsByProductKey(validResults);
  annotateResultsDedupe(results, keptSet);

  return {
    results,
    validCount: validResults.length,
    keptForCandidate,
    duplicatesCollapsed,
  };
}

function selectCandidate(keptForCandidate) {
  return pickWatchCandidate(keptForCandidate);
}

function readWatchBaselineBefore(store, watchName) {
  if (!store || !watchName) {
    return null;
  }

  return getBaseline(store, watchName);
}

function updateWatchBaselineAfter(candidate, marketListings) {
  if (!candidate) {
    return null;
  }

  const source =
    marketListings && marketListings.length ? marketListings : [candidate];
  const prices = source
    .map((listing) => listing.price)
    .filter((price) => price !== null);

  return updateBaseline(
    candidate.store,
    candidate.watchName,
    prices,
    candidate.checkedAt
  );
}

const RISK_FLAG_LABELS = {
  missing_price: "Missing price",
  missing_title: "Missing title",
  suspicious_title_mismatch: "Suspicious title mismatch",
  refurbished_or_open_box: "Refurbished / open-box indicators",
  impossible_price: "Impossible-looking price",
  low_identity_confidence: "Low identity confidence",
  missing_product_key: "Missing product key",
  tiny_sample_size: "Tiny baseline sample size",
};

function formatMoney(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return String(value);
  }

  return value.toFixed(2).replace(/\.00$/, "");
}

function formatStoreName(store) {
  if (!store) {
    return null;
  }

  return String(store)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function formatRiskFlagLabel(flag) {
  return RISK_FLAG_LABELS[flag] ?? flag.replace(/_/g, " ");
}

function buildWhyThisMattersLines(listing, evaluation) {
  const lines = [];
  const reasons = Array.isArray(evaluation.reasons)
    ? evaluation.reasons
    : evaluation.explanation
      ? [evaluation.explanation]
      : [];

  for (const reason of reasons) {
    if (reason && !/no manual target or baseline discount/i.test(reason)) {
      lines.push(`• ${reason}`);
    }
  }

  if (
    evaluation.dropPercent != null &&
    evaluation.baselineAverage != null &&
    !lines.some((line) => /below .*baseline/i.test(line))
  ) {
    const sourceLabel =
      evaluation.baselineSource === "product"
        ? "product baseline"
        : evaluation.baselineSource === "watch"
          ? "watch/category baseline"
          : "baseline";
    lines.push(
      `• ${evaluation.dropPercent}% below ${sourceLabel} ($${formatMoney(evaluation.baselineAverage)})`
    );
  }

  if (
    evaluation.baselineSampleSize != null &&
    evaluation.baselineSampleSize > 0 &&
    !lines.some((line) => /sample size/i.test(line))
  ) {
    lines.push(`• Baseline sample size: ${evaluation.baselineSampleSize}`);
  }

  if (
    evaluation.baselineLowestSeen != null &&
    typeof listing.price === "number" &&
    listing.price <= evaluation.baselineLowestSeen &&
    !lines.some((line) => /lowest price seen/i.test(line))
  ) {
    lines.push("• Lowest price seen for this watch");
  }

  if (
    listing.targetPrice != null &&
    typeof listing.price === "number" &&
    listing.price <= listing.targetPrice &&
    !lines.some((line) => /manual target/i.test(line))
  ) {
    lines.push(`• Manual target was $${formatMoney(listing.targetPrice)}`);
  }

  return lines;
}

function buildRiskCheckLines(evaluation) {
  const riskFlags = evaluation.riskFlags ?? [];

  if (riskFlags.length === 0) {
    return ["• No blocking risk flags detected"];
  }

  return riskFlags.map((flag) => `• ${formatRiskFlagLabel(flag)}`);
}

function formatDealAlert(listing, evaluation) {
  const lines = ["🚨 Deal Sniper Alert", ""];

  if (listing.watchName) {
    lines.push(listing.watchName);
  }
  if (listing.title) {
    lines.push(listing.title);
  }
  lines.push("");

  const storeName = formatStoreName(listing.store);
  if (storeName) {
    lines.push(`Store: ${storeName}`);
  }
  if (listing.price != null) {
    lines.push(`Price: $${formatMoney(listing.price)}`);
  }
  if (evaluation.confidenceScore != null) {
    lines.push(`Confidence: ${evaluation.confidenceScore}/100`);
  }
  if (evaluation.severity) {
    lines.push(`Severity: ${String(evaluation.severity).toUpperCase()}`);
  }

  const whyLines = buildWhyThisMattersLines(listing, evaluation);
  if (whyLines.length > 0) {
    lines.push("", "Why this matters:");
    lines.push(...whyLines);
  }

  lines.push("", "Risk checks:");
  lines.push(...buildRiskCheckLines(evaluation));

  if (listing.url) {
    lines.push("", "Link:", listing.url);
  }

  return lines.join("\n");
}

function formatAnomalyAlert(listing, evaluation) {
  return formatDealAlert(listing, evaluation);
}

function formatManualAlert(listing, evaluation) {
  return formatDealAlert(listing, evaluation);
}

function isUsableBaseline(baseline) {
  return (
    baseline &&
    typeof baseline.averagePrice === "number" &&
    Number.isFinite(baseline.averagePrice) &&
    baseline.averagePrice > 0
  );
}

function resolveConfidenceBaseline(productBaseline, watchBaseline) {
  if (
    isUsableBaseline(productBaseline) &&
    (productBaseline.marketSampleSize ?? 0) >= 10
  ) {
    return { baseline: productBaseline, baselineSource: "product" };
  }

  if (isUsableBaseline(watchBaseline)) {
    return { baseline: watchBaseline, baselineSource: "watch" };
  }

  if (isUsableBaseline(productBaseline)) {
    return { baseline: productBaseline, baselineSource: "product" };
  }

  return { baseline: null, baselineSource: null };
}

function buildAlertEvaluation(listing, productBaseline, watchBaseline, confidence) {
  const productStrong =
    isUsableBaseline(productBaseline) &&
    (productBaseline.marketSampleSize ?? 0) >= 10;
  const { baseline, baselineSource } = productStrong
    ? { baseline: productBaseline, baselineSource: "product" }
    : resolveConfidenceBaseline(productBaseline, watchBaseline);

  const dropPercent =
    baseline &&
    typeof listing.price === "number" &&
    Number.isFinite(listing.price) &&
    baseline.averagePrice > 0
      ? Number(
          ((1 - listing.price / baseline.averagePrice) * 100).toFixed(1)
        )
      : null;

  const reasons = [...confidence.reasons];
  const explanation = reasons.join(" ");
  const manualOnly =
    reasons.some((reason) => /manual target/i.test(reason)) &&
    !reasons.some((reason) => /baseline/i.test(reason));

  return {
    shouldAlert: confidence.shouldAlert,
    severity: confidence.severity === "none" ? null : confidence.severity,
    baselineSource,
    baselineAverage: baseline?.averagePrice ?? null,
    baselineSampleSize: baseline?.marketSampleSize ?? 0,
    baselineLowestSeen: baseline?.lowestSeen ?? null,
    dropPercent,
    reasons,
    explanation,
    confidenceScore: confidence.confidenceScore,
    riskFlags: confidence.riskFlags,
    alertType: manualOnly ? "manual" : "anomaly",
  };
}

async function sendAlertIfAllowed(listing, message, stats) {
  const { send, reason } = shouldSendTelegramAlert(listing);

  if (!send) {
    console.log(
      `Telegram alert suppressed (${reason}) for ${listing.url}`
    );
    return false;
  }

  stats.telegramSends += 1;
  console.log("\n🚨 DEAL SNIPER ALERT 🚨");
  console.log(message);

  await sendTelegramMessage(message);
  recordAlertSent(listing);

  return true;
}

async function processListingAlerts(listings, watchBaselineBefore, stats) {
  const outcomes = new Map();

  for (const listing of listings) {
    const productBaseline = getProductBaseline(
      listing.store,
      listing.productKey
    );
    const confidence = evaluateDealConfidence({
      product: listing,
      price: listing.price,
      baseline: productBaseline,
      watch: {
        name: listing.watchName,
        store: listing.store,
        targetPrice: listing.targetPrice,
        baseline: watchBaselineBefore,
      },
      checkedAt: listing.checkedAt,
    });

    if (!confidence.shouldAlert) {
      maybeAppendConfidenceAudit({ listing, confidence });
      continue;
    }

    const evaluation = buildAlertEvaluation(
      listing,
      productBaseline,
      watchBaselineBefore,
      confidence
    );

    stats.alerts += 1;
    const message = formatDealAlert(listing, evaluation);
    const telegramSent = await sendAlertIfAllowed(listing, message, stats);
    const alertIdentity = resolveAlertStateKey(listing);

    outcomes.set(listing.url, {
      alert: true,
      alertType: evaluation.alertType,
      alertSeverity: evaluation.severity,
      alertExplanation: evaluation.explanation,
      alertDropPercent: evaluation.dropPercent,
      alertBaselineSource: evaluation.baselineSource,
      alertBaselineAverage: evaluation.baselineAverage,
      alertBaselineSampleSize: evaluation.baselineSampleSize,
      alertConfidenceScore: evaluation.confidenceScore,
      alertRiskFlags: evaluation.riskFlags,
      alertStateKey: alertIdentity.alertStateKey,
      alertStateKeySource: alertIdentity.alertStateKeySource,
      telegramSent,
    });
  }

  return outcomes;
}

function annotateHistoryRow(result, candidate, watchBaseline, alertOutcome) {
  const isWatchCandidate =
    candidate !== null && result.url === candidate.url;

  result.isWatchCandidate = isWatchCandidate;
  result.baselineAverage = watchBaseline?.averagePrice ?? null;
  result.marketSampleSize = watchBaseline?.marketSampleSize ?? 0;

  if (!alertOutcome?.alert) {
    result.alert = false;
    return;
  }

  result.alert = true;
  result.alertType = alertOutcome.alertType;
  result.alertSeverity = alertOutcome.alertSeverity;
  result.alertExplanation = alertOutcome.alertExplanation;
  result.alertDropPercent = alertOutcome.alertDropPercent;
  result.alertBaselineSource = alertOutcome.alertBaselineSource;
  result.alertBaselineAverage = alertOutcome.alertBaselineAverage;
  result.alertBaselineSampleSize = alertOutcome.alertBaselineSampleSize;
  result.alertStateKey = alertOutcome.alertStateKey;
  result.alertStateKeySource = alertOutcome.alertStateKeySource;
  result.telegramSent = alertOutcome.telegramSent;
}

module.exports = {
  pickWatchCandidate,
  scrapeWatch,
  validateListings,
  enrichIdentity,
  dedupeListings,
  selectCandidate,
  readWatchBaselineBefore,
  updateWatchBaselineAfter,
  processListingAlerts,
  annotateHistoryRow,
  formatDealAlert,
  formatAnomalyAlert,
  formatManualAlert,
  sendAlertIfAllowed,
};
