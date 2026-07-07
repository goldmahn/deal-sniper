#!/usr/bin/env node
require("dotenv").config();

const axios = require("axios");
const { chromium } = require("playwright");

const PER_RETAILER_TIMEOUT_MS = 25000;
const HTTP_TIMEOUT_MS = 8000;
const PLAYWRIGHT_TIMEOUT_MS = 15000;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const RETAILERS = [
  {
    name: "Newegg",
    role: "control",
    url: "https://www.newegg.com/p/pl?d=rtx+5070+ti",
  },
  {
    name: "MemoryC",
    url: "https://www.memoryc.com/search?Search=ddr5",
  },
  {
    name: "Provantage",
    url: "https://www.provantage.com/search?filter=ddr5+memory",
  },
  {
    name: "Central Computers",
    url: "https://www.centralcomputer.com/search?keyword=ddr5",
  },
  {
    name: "CDW",
    url: "https://www.cdw.com/search/?key=ddr5+memory",
  },
  {
    name: "Insight",
    url: "https://www.insight.com/en_US/search.html?q=ddr5+memory",
  },
  {
    name: "Connection",
    url: "https://www.connection.com/search?term=ddr5+memory",
  },
  {
    name: "Walmart",
    url: "https://www.walmart.com/search?q=ddr5+memory",
  },
  {
    name: "Target",
    url: "https://www.target.com/s?searchTerm=ddr5+memory",
  },
  {
    name: "Costco",
    url: "https://www.costco.com/CatalogSearch?keyword=ddr5",
  },
  {
    name: "Office Depot",
    url: "https://www.officedepot.com/a/search/?q=ddr5+memory",
  },
  {
    name: "Staples",
    url: "https://www.staples.com/ddr5+memory/directory_ddr5%2Bmemory",
  },
  {
    name: "TigerDirect",
    url: "https://www.tigerdirect.com/applications/SearchTools/search.asp?keywords=ddr5+memory",
  },
  {
    name: "ShopBLT",
    url: "https://www.shopblt.com/search?q=ddr5",
  },
  {
    name: "Antonline",
    url: "https://www.antonline.com/search?search_string=rtx+5070",
  },
];

const PROTECTION_PATTERNS = {
  cloudflare: /cloudflare|cf-chl|challenge-platform|just a moment|ray id:/i,
  akamai: /akamai|captcha-tracking|press & hold|access to this page has been denied|ty0ejule/i,
  datadome: /datadome/i,
  perimeterx: /perimeterx|px-captcha|human security/i,
  captcha: /verify you are human|i'?m not a robot|captcha|confirm you are a human|not a bot/i,
  botProtection: /unusual traffic|automated access|bot detection|access denied/i,
};

const PRODUCT_LINK_PATTERNS = [
  /href="[^"]*\/product[^"]*"/gi,
  /href="[^"]*\/p\/[^"]*"/gi,
  /href="[^"]*\/item[^"]*"/gi,
  /href="[^"]*\/ip\/[^"]*"/gi,
  /href="[^"]*\/dp\/[^"]*"/gi,
  /href="[^"]*\/products?\/[^"]*"/gi,
  /href="[^"]*\.html[^"]*"/gi,
  /href="[^"]*\/p\/pl\?[^"]*"/gi,
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

function detectProtectionSignals({ bodyText = "", title = "", html = "" } = {}) {
  const haystack = `${title}\n${bodyText}\n${html}`;
  const signals = [];

  for (const [name, pattern] of Object.entries(PROTECTION_PATTERNS)) {
    if (pattern.test(haystack)) {
      signals.push(name);
    }
  }

  return [...new Set(signals)];
}

function detectBlockedPage({
  bodyText = "",
  title = "",
  html = "",
  httpStatus = null,
  protectionSignals = [],
} = {}) {
  const bodyHaystack = `${title}\n${bodyText}`.toLowerCase();
  const hardBlock =
    httpStatus === 429 ||
    /access to this page has been denied|press & hold|just a moment|robot or human\?|verify you are human|\(and not a bot\)/i.test(
      bodyHaystack
    ) ||
    (httpStatus === 403 &&
      /access denied|forbidden|not a bot|confirm you are a human/i.test(bodyHaystack));

  return {
    blocked: hardBlock,
    hardBlock,
    protectionSignals,
  };
}

function countProductLikeLinks(html = "", host = "") {
  if (!html) {
    return 0;
  }

  const links = new Set();
  for (const pattern of PRODUCT_LINK_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of html.matchAll(pattern)) {
      const href = match[0];
      if (/logo|footer|cart|login|signup|help|support|policy|wishlist|captcha/i.test(href)) {
        continue;
      }
      if (host && !href.includes(host.split(".").slice(-2).join("."))) {
        // keep same-site-ish links when host provided
        if (!/href="(\/|\.\/)/.test(href) && !href.includes(host.replace(/^www\./, ""))) {
          continue;
        }
      }
      links.add(href.slice(0, 160));
    }
  }

  return links.size;
}

function hasVisiblePrices(bodyText = "") {
  return /\$\s?\d[\d,]*(?:\.\d{2})?/.test(bodyText);
}

function hasStableProductUrls(html = "") {
  return /href="[^"]*(?:\/product\/|\/p\/|\/item\/|\/ip\/|\/dp\/|\/products\/|\/p\/pl\?|\.html)/i.test(
    html
  );
}

function classifyAccessVerdict({
  error = null,
  httpStatus = null,
  playwrightStatus = null,
  blocked = false,
  hardBlock = false,
  productLinkCount = 0,
  pricesVisible = false,
  stableProductUrls = false,
} = {}) {
  if (error && httpStatus == null && playwrightStatus == null) {
    return "UNKNOWN";
  }

  const browserStatus = playwrightStatus ?? httpStatus;

  if (hardBlock || browserStatus === 403 || browserStatus === 429) {
    return "BLOCKED";
  }

  if (browserStatus == null || browserStatus >= 500) {
    return blocked ? "BLOCKED" : "UNKNOWN";
  }

  if (browserStatus === 404) {
    return productLinkCount > 0 ? "PARTIAL" : "UNKNOWN";
  }

  if (browserStatus !== 200) {
    return blocked ? "BLOCKED" : "UNKNOWN";
  }

  if (productLinkCount >= 3 && pricesVisible && stableProductUrls) {
    return "ACCESS_OK";
  }

  if (productLinkCount > 0 || pricesVisible || stableProductUrls) {
    return "PARTIAL";
  }

  if (blocked) {
    return "BLOCKED";
  }

  return "UNKNOWN";
}

function scoreRetailer(result) {
  const verdictScore = {
    ACCESS_OK: 100,
    PARTIAL: 55,
    UNKNOWN: 20,
    BLOCKED: 0,
  };

  let score = verdictScore[result.verdict] ?? 0;
  score += Math.min(result.productLinkCount, 20);
  if (result.pricesVisible) score += 10;
  if (result.stableProductUrls) score += 5;
  if (result.httpStatus === 200) score += 5;
  if (result.playwrightStatus === 200) score += 5;
  if (result.blocked) score -= 25;
  if (result.role === "control") score -= 1000;
  return score;
}

function rankRetailers(results) {
  return [...results].sort((a, b) => scoreRetailer(b) - scoreRetailer(a));
}

function recommendTopReconTargets(results, limit = 3) {
  return rankRetailers(results)
    .filter((result) => result.role !== "control")
    .filter((result) => result.verdict === "ACCESS_OK" || result.verdict === "PARTIAL")
    .slice(0, limit);
}

async function fetchHttp(url) {
  try {
    const response = await axios.get(url, {
      timeout: HTTP_TIMEOUT_MS,
      maxRedirects: 5,
      validateStatus: () => true,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });

    const html = typeof response.data === "string" ? response.data : "";
    const bodyText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 12000);

    return {
      ok: true,
      httpStatus: response.status,
      finalUrl: response.request?.res?.responseUrl ?? url,
      title: html.match(/<title[^>]*>([^<]*)</i)?.[1]?.trim() ?? "",
      html,
      bodyText,
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: error.response?.status ?? null,
      finalUrl: url,
      title: "",
      html: "",
      bodyText: "",
      error: error.message,
    };
  }
}

async function fetchPlaywright(url) {
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      channel: "chromium",
    });
    const page = await browser.newPage({
      userAgent: USER_AGENT,
      viewport: { width: 1365, height: 900 },
    });

    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: PLAYWRIGHT_TIMEOUT_MS,
    });

    await sleep(1500);

    const html = await page.content();
    const bodyText = await page.locator("body").innerText();
    const title = await page.title();

    return {
      ok: true,
      playwrightStatus: response?.status() ?? null,
      finalUrl: page.url(),
      title,
      html,
      bodyText,
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      playwrightStatus: null,
      finalUrl: url,
      title: "",
      html: "",
      bodyText: "",
      error: error.message,
    };
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

async function surveyRetailer(retailer) {
  const startedAt = Date.now();
  const host = new URL(retailer.url).hostname;

  let http = { ok: false, error: "not started" };
  let playwright = { ok: false, error: "not started" };

  try {
    http = await withTimeout(fetchHttp(retailer.url), HTTP_TIMEOUT_MS + 2000, "HTTP");
  } catch (error) {
    http = {
      ok: false,
      httpStatus: null,
      finalUrl: retailer.url,
      title: "",
      html: "",
      bodyText: "",
      error: error.message,
    };
  }

  const remaining = PER_RETAILER_TIMEOUT_MS - (Date.now() - startedAt);
  if (remaining > 3000) {
    try {
      playwright = await withTimeout(
        fetchPlaywright(retailer.url),
        Math.min(remaining - 500, PLAYWRIGHT_TIMEOUT_MS + 3000),
        "Playwright"
      );
    } catch (error) {
      playwright = {
        ok: false,
        playwrightStatus: null,
        finalUrl: retailer.url,
        title: "",
        html: "",
        bodyText: "",
        error: error.message,
      };
    }
  }

  const html = playwright.html || http.html;
  const bodyText = playwright.bodyText || http.bodyText;
  const title = playwright.title || http.title;
  const protectionSignals = detectProtectionSignals({ bodyText, title, html });
  const block = detectBlockedPage({
    bodyText,
    title,
    html,
    httpStatus: playwright.playwrightStatus ?? http.httpStatus,
    protectionSignals,
  });
  const productLinkCount = countProductLikeLinks(html, host);
  const pricesVisible = hasVisiblePrices(bodyText);
  const stableProductUrls = hasStableProductUrls(html);
  const verdict = classifyAccessVerdict({
    error: playwright.error && http.error ? `${http.error}; ${playwright.error}` : playwright.error || http.error,
    httpStatus: http.httpStatus,
    playwrightStatus: playwright.playwrightStatus,
    blocked: block.blocked,
    hardBlock: block.hardBlock,
    productLinkCount,
    pricesVisible,
    stableProductUrls,
  });

  return {
    name: retailer.name,
    role: retailer.role ?? null,
    url: retailer.url,
    httpStatus: http.httpStatus,
    playwrightStatus: playwright.playwrightStatus,
    finalUrl: playwright.finalUrl || http.finalUrl,
    title: title.slice(0, 80),
    blocked: block.blocked,
    protectionSignals,
    productLinkCount,
    pricesVisible,
    stableProductUrls,
    verdict,
    errors: [http.error, playwright.error].filter(Boolean),
    elapsedMs: Date.now() - startedAt,
  };
}

function printTable(results) {
  console.log("\nRanked access survey\n");
  console.log(
    "Rank | Verdict     | Retailer           | HTTP | PW   | Links | $ | Protections"
  );
  console.log("-".repeat(95));

  rankRetailers(results).forEach((result, index) => {
    const protections =
      result.protectionSignals.length > 0 ? result.protectionSignals.join(",") : "-";
    console.log(
      `${String(index + 1).padStart(4)} | ${result.verdict.padEnd(11)} | ${result.name.padEnd(18)} | ${String(result.httpStatus ?? "-").padStart(4)} | ${String(result.playwrightStatus ?? "-").padStart(4)} | ${String(result.productLinkCount).padStart(5)} | ${result.pricesVisible ? "Y" : "N"} | ${protections}`
    );
  });
}

function printDetails(results) {
  console.log("\nDetails\n");
  for (const result of rankRetailers(results)) {
    console.log(`- ${result.name} (${result.verdict})`);
    console.log(`  URL: ${result.url}`);
    console.log(`  Final: ${result.finalUrl}`);
    console.log(`  Title: ${result.title || "(none)"}`);
    console.log(
      `  Blocked: ${result.blocked ? "yes" : "no"} | Product-like links: ${result.productLinkCount} | Prices visible: ${result.pricesVisible ? "yes" : "no"} | Stable product URLs: ${result.stableProductUrls ? "yes" : "no"}`
    );
    if (result.errors.length) {
      console.log(`  Errors: ${result.errors.join(" | ")}`);
    }
    console.log("");
  }
}

async function runRetailAccessSurvey() {
  console.log("=== Retail Stage 0 Access Survey ===\n");
  console.log(`Retailers: ${RETAILERS.length}`);
  console.log(`Per-retailer budget: ${PER_RETAILER_TIMEOUT_MS}ms`);
  console.log("No bypasses attempted.\n");

  const results = [];
  for (const retailer of RETAILERS) {
    process.stdout.write(`Surveying ${retailer.name}... `);
    const result = await surveyRetailer(retailer);
    results.push(result);
    console.log(`${result.verdict} (${result.elapsedMs}ms)`);
  }

  printTable(results);
  printDetails(results);

  const top = recommendTopReconTargets(results, 3);
  console.log("Recommended next full recon targets:");
  if (top.length === 0) {
    console.log("  (none qualified — all blocked or inconclusive)");
  } else {
    for (const [index, result] of top.entries()) {
      console.log(
        `  ${index + 1}. ${result.name} — ${result.verdict} (${result.productLinkCount} product-like links, prices ${result.pricesVisible ? "visible" : "not visible"})`
      );
    }
  }

  const control = results.find((result) => result.role === "control");
  if (control) {
    console.log(
      `\nControl check (Newegg): ${control.verdict} — HTTP ${control.httpStatus ?? "-"}, Playwright ${control.playwrightStatus ?? "-"}`
    );
  }

  return { results, top };
}

if (require.main === module) {
  runRetailAccessSurvey().catch((error) => {
    console.error("Retail access survey failed:", error.message);
    process.exit(1);
  });
}

module.exports = {
  RETAILERS,
  classifyAccessVerdict,
  countProductLikeLinks,
  detectBlockedPage,
  detectProtectionSignals,
  hasStableProductUrls,
  hasVisiblePrices,
  rankRetailers,
  recommendTopReconTargets,
  scoreRetailer,
};
