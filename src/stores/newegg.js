const { combinePrice } = require("../price");
const { writeLog } = require("../logger");

// Classic title-only block heuristic (pre-existing patterns + Cloudflare interstitial title).
const TITLE_BLOCK_RE =
  /captcha|robot|are you a human|access denied|blocked|unusual traffic|just a moment/i;

// Corroborating challenge markers used with main-document denial status (403/429).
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
  { code: "cloudflare_challenge", pattern: /cloudflare|ray id:/i },
];

/**
 * Pure diagnostic: classify access-challenge evidence for a zero-card Newegg page.
 * Access challenge when:
 *   - classic title block heuristic matches, OR
 *   - main-document HTTP denial (403/429) PLUS corroborating challenge markers
 *     (e.g. Turnstile / "Just a moment…" / security verification copy).
 */
function detectNeweggAccessChallenge({
  title = "",
  bodyText = "",
  html = "",
  httpStatus = null,
} = {}) {
  const reasons = [];
  const haystack = `${title}\n${bodyText}\n${html}`;

  if (TITLE_BLOCK_RE.test(String(title))) {
    reasons.push("title_block_heuristic");
  }

  const denialStatus = httpStatus === 403 || httpStatus === 429;
  if (denialStatus) {
    reasons.push(httpStatus === 429 ? "http_429" : "http_403");
  }

  const corroboration = [];
  for (const entry of CHALLENGE_CORROBORATION) {
    if (entry.pattern.test(haystack)) {
      corroboration.push(entry.code);
    }
  }
  reasons.push(...corroboration);

  const statusPlusChallenge = denialStatus && corroboration.length > 0;
  const challenged =
    reasons.includes("title_block_heuristic") || statusPlusChallenge;

  return {
    challenged,
    reasons: [...new Set(reasons)],
    httpStatus: httpStatus == null ? null : Number(httpStatus),
  };
}

function classifyNeweggZeroResultReason(signals = {}) {
  return detectNeweggAccessChallenge(signals).challenged
    ? "bot_block_or_captcha"
    : "selector_change_or_no_results";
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
    const detection = detectNeweggAccessChallenge(signals);
    const reason = detection.challenged
      ? "bot_block_or_captcha"
      : "selector_change_or_no_results";
    const statusPart =
      httpStatus == null ? "httpStatus=unknown" : `httpStatus=${httpStatus}`;
    const evidencePart =
      detection.reasons.length > 0
        ? ` evidence=${detection.reasons.join(",")}`
        : "";
    writeLog(
      `WARN newegg scrape found 0 .item-cell watch="${product.name}" likely=${reason} ${statusPart}${evidencePart} url=${product.url}`
    );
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
};
