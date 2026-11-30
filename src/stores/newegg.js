const { combinePrice } = require("../price");
const { writeLog } = require("../logger");

// Title patterns that indicate an interactive bot/captcha challenge page.
const CHALLENGE_TITLE_RE =
  /captcha|robot|are you a human|unusual traffic|just a moment/i;

// Strong challenge corroboration — generic "Cloudflare" / "Ray ID" alone do NOT qualify.
const CHALLENGE_CORROBORATION = [
  { code: "just_a_moment", pattern: /just a moment/i },
  {
    code: "security_verification",
    pattern: /performing security verification|verifies you are not a bot/i,
  },
  {
    code: "turnstile",
    pattern: /cf-turnstile|name="cf-turnstile-response"|turnstile|cf-chl|challenge-platform/i,
  },
];

// Informational only — never enough by itself to classify as a challenge.
const CF_BRANDING_RE = /cloudflare|ray id:/i;

/**
 * Pure diagnostic for a zero-card Newegg page.
 * - 403/429 + strong challenge markers (Turnstile / Just a moment / …) → challenge
 * - Challenge title heuristic alone → challenge
 * - Plain 403 (no strong challenge) → access_denied
 * - Plain 429 (no strong challenge) → rate_limited
 * - Generic CF branding / Ray ID alone ≠ challenge
 */
function detectNeweggAccessChallenge({
  title = "",
  bodyText = "",
  html = "",
  httpStatus = null,
} = {}) {
  const reasons = [];
  const informational = [];
  const haystack = `${title}\n${bodyText}\n${html}`;

  if (CHALLENGE_TITLE_RE.test(String(title))) {
    reasons.push("title_block_heuristic");
  }

  if (httpStatus === 403) {
    reasons.push("http_403");
  } else if (httpStatus === 429) {
    reasons.push("http_429");
  }

  const corroboration = [];
  for (const entry of CHALLENGE_CORROBORATION) {
    if (entry.pattern.test(haystack)) {
      corroboration.push(entry.code);
    }
  }
  reasons.push(...corroboration);

  if (CF_BRANDING_RE.test(haystack)) {
    informational.push("cloudflare_branding");
  }

  const denialStatus = httpStatus === 403 || httpStatus === 429;
  const statusPlusChallenge = denialStatus && corroboration.length > 0;
  const challenged =
    reasons.includes("title_block_heuristic") || statusPlusChallenge;

  let likely;
  if (challenged) {
    likely = "bot_block_or_captcha";
  } else if (httpStatus === 403) {
    likely = "access_denied";
  } else if (httpStatus === 429) {
    likely = "rate_limited";
  } else {
    likely = "selector_change_or_no_results";
  }

  return {
    challenged,
    likely,
    reasons: [...new Set(reasons)],
    informational: [...new Set(informational)],
    httpStatus: httpStatus == null ? null : Number(httpStatus),
  };
}

function classifyNeweggZeroResultReason(signals = {}) {
  return detectNeweggAccessChallenge(signals).likely;
}

/** Exact WARN body passed to writeLog for a zero-card Newegg scrape. */
function formatNeweggZeroResultWarn(product, signals = {}) {
  const detection = detectNeweggAccessChallenge(signals);
  const httpStatus = detection.httpStatus;
  const statusPart =
    httpStatus == null ? "httpStatus=unknown" : `httpStatus=${httpStatus}`;
  const evidenceCodes = [...detection.reasons, ...detection.informational];
  const evidencePart =
    evidenceCodes.length > 0 ? ` evidence=${evidenceCodes.join(",")}` : "";
  const url = product?.url ?? "";
  const name = product?.name ?? "";
  return `WARN newegg scrape found 0 .item-cell watch="${name}" likely=${detection.likely} ${statusPart}${evidencePart} url=${url}`;
}

// Pure: turn raw card data scraped from the page into observation rows.
function mapNeweggItems(rawItems, product, now = () => new Date().toISOString()) {
  return rawItems
    .filter(
      (item) => item.title && item.url && (item.priceWhole || item.priceFraction)
    )
    .map((item) => ({
      checkedAt: now(),
      watchName: product.name,
      store: "newegg",
      title: item.title,
      url: item.url,
      price: combinePrice(item.priceWhole, item.priceFraction),
      targetPrice: product.targetPrice ?? null,
      shippingText: item.shippingText ?? "",
    }));
}

async function collectZeroResultSignals(page, httpStatus) {
  let title = "";
  let bodyText = "";
  let html = "";
  try {
    title = await page.title();
  } catch {
    // non-fatal
  }
  try {
    bodyText = await page.locator("body").innerText({ timeout: 2000 });
  } catch {
    // non-fatal
  }
  try {
    html = await page.content();
  } catch {
    // non-fatal
  }
  return { title, bodyText, html, httpStatus };
}

async function checkNeweggSearch(page, product) {
  const response = await page.goto(product.url, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  const httpStatus = response?.status() ?? null;

  try {
    await page.waitForSelector(".item-cell", { timeout: 15000 });
  } catch {
    // No cards appeared — could be no results, a markup change, or a block.
    // Reported below so it is not silently indistinguishable from "no deals".
  }

  const cellCount = await page.locator(".item-cell").count();

  if (cellCount === 0) {
    const signals = await collectZeroResultSignals(page, httpStatus);
    writeLog(formatNeweggZeroResultWarn(product, signals));
  }

  const rawItems = await page.locator(".item-cell").evaluateAll((cards) =>
    cards.slice(0, 10).map((card) => {
      const titleEl = card.querySelector(".item-title");
      return {
        title: titleEl?.innerText?.trim() ?? null,
        url: titleEl?.href ?? null,
        priceWhole: card.querySelector(".price-current strong")?.innerText ?? "",
        priceFraction: card.querySelector(".price-current sup")?.innerText ?? "",
        shippingText: card.querySelector(".price-ship")?.innerText?.trim() ?? "",
      };
    })
  );

  return mapNeweggItems(rawItems, product);
}

module.exports = {
  checkNeweggSearch,
  mapNeweggItems,
  detectNeweggAccessChallenge,
  classifyNeweggZeroResultReason,
  formatNeweggZeroResultWarn,
};
