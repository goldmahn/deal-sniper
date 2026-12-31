require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const {
  CATEGORIES,
  DEFAULT_SEARCH_QUERY,
  assessConnectionHealthSuitability,
  buildConnectionCategoryUrl,
  buildConnectionSearchUrl,
  classifyConnectionNetworkResponse,
  detectConnectionBlockPage,
  enrichConnectionProducts,
  estimateConnectionProductionReadiness,
  extractConnectionPaginationFromHtml,
  parseProductsFromSearchHtml,
  summarizeConnectionAccessPhase,
  summarizeConnectionRecon,
} = require("../src/connection/recon");

const headed = process.argv.includes("--headed");
const headless = headed ? false : process.env.HEADLESS !== "false";
const profileDir = path.join(__dirname, "..", ".playwright", "connection-profile");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printSampleRows(label, products, limit = 5) {
  console.log(`\n${label}:`);
  if (products.length === 0) {
    console.log("  (none)");
    return;
  }

  for (const product of products.slice(0, limit)) {
    console.log(
      `  - item=${product.itemNumber} price=${product.price != null ? `$${product.price}` : "(none)"} category=${product.listingCategory} confidence=${product.identity.confidence} title=${product.title ?? "(none)"}`
    );
  }
}

async function capturePage(page, url, networkResponses) {
  page.removeAllListeners("response");
  page.on("response", (response) => {
    const responseUrl = response.url();
    if (!/connection\.com/i.test(responseUrl)) {
      return;
    }

    const resourceType = response.request().resourceType();
    if (resourceType !== "xhr" && resourceType !== "fetch" && resourceType !== "document") {
      return;
    }

    networkResponses.push({
      url: responseUrl,
      kind: classifyConnectionNetworkResponse(responseUrl),
      status: response.status(),
      resourceType,
    });
  });

  const response = await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: 90000,
  });

  await sleep(headed ? 5000 : 8000);

  const finalUrl = page.url();
  const httpStatus = response?.status() ?? null;
  const bodyText = await page.locator("body").innerText();
  const pageTitle = await page.title();
  const html = await page.content();
  const block = detectConnectionBlockPage({
    bodyText,
    title: pageTitle,
    html,
    httpStatus,
  });
  const products = parseProductsFromSearchHtml(html);
  const pagination = extractConnectionPaginationFromHtml(html, finalUrl);
  const access = summarizeConnectionAccessPhase({
    block,
    httpStatus,
    finalUrl,
    productCount: products.length,
  });
  const summary = summarizeConnectionRecon({
    products,
    pagination,
    block,
    access,
    networkResponses,
    searchQuery: DEFAULT_SEARCH_QUERY,
  });

  return {
    finalUrl,
    httpStatus,
    pageTitle,
    block,
    access,
    pagination,
    summary,
  };
}

async function runSmokeTest() {
  const searchUrl = buildConnectionSearchUrl({ query: DEFAULT_SEARCH_QUERY });
  const categoryUrl = buildConnectionCategoryUrl(CATEGORIES.videoCards);

  console.log("=== Connection Retail Qualification v1 (Recon) ===\n");
  console.log(`Mode: ${headed ? "headed" : "headless"}`);
  console.log(`Profile: ${profileDir}`);
  console.log(`Search URL: ${searchUrl}`);
  console.log(`Category URL: ${categoryUrl}\n`);

  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    headless,
    channel: "chromium",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });

  const page = context.pages()[0] ?? (await context.newPage());
  const networkResponses = [];
  const accessFlags = {
    headlessWorks: false,
    headedWorks: false,
    persistentProfileUseful: false,
    phasePassed: false,
  };

  try {
    const cookiesBefore = await context.cookies("https://www.connection.com");
    const captured = await capturePage(page, searchUrl, networkResponses);
    const cookiesAfter = await context.cookies("https://www.connection.com");

    if (headed) {
      accessFlags.headedWorks = captured.access.phasePassed && captured.summary.productCount > 0;
    } else {
      accessFlags.headlessWorks = captured.access.phasePassed && captured.summary.productCount > 0;
    }
    accessFlags.phasePassed = captured.access.phasePassed;
    accessFlags.persistentProfileUseful = cookiesAfter.length >= cookiesBefore.length;

    console.log("--- Phase 1: Access ---");
    console.log(`HTTP status: ${captured.httpStatus ?? "unknown"}`);
    console.log(`Final URL: ${captured.finalUrl}`);
    console.log(`Page title: ${captured.pageTitle}`);
    console.log(
      `Block/challenge detected: ${captured.block.blocked ? "yes" : "no"}${
        captured.block.reasons.length ? ` (${captured.block.reasons.join(", ")})` : ""
      }`
    );
    console.log(`Akamai: ${captured.access.akamai ? "yes" : "no"}`);
    console.log(`Products parsed on page: ${captured.summary.productCount}`);
    console.log(`Phase 1 passed: ${captured.access.phasePassed ? "yes" : "no"}`);

    if (!captured.access.phasePassed) {
      console.log("\nPhase 1 failed conclusively. Phases 2–6 not executed live.");
      console.log("\n--- Final Report ---");
      console.log(`Recommendation: NOT SUITABLE — Connection blocked automated access in this environment`);
      process.exitCode = 1;
      return;
    }

    console.log("\n--- Phase 2–6 ---");
    console.log(`Products discovered: ${captured.summary.productCount}`);
    console.log(`Price coverage: ${(captured.summary.priceCoverage * 100).toFixed(0)}%`);
    console.log(`Standalone GPU rows: ${captured.summary.standaloneGpuCount}`);

    const health = assessConnectionHealthSuitability(captured.summary);
    console.log("\n--- Phase 6: Health Suitability ---");
    for (const check of health.checks) {
      console.log(`  - ${check.signal}: ${check.note}`);
    }

    printSampleRows("Sample parsed rows", enrichConnectionProducts(captured.summary.products));

    const readiness = estimateConnectionProductionReadiness(captured.summary, accessFlags);
    console.log(`\nRecommendation: ${readiness.recommendation} (${readiness.score}%)`);
  } finally {
    await context.close();
  }
}

if (require.main === module) {
  runSmokeTest().catch((error) => {
    console.error("Smoke test failed:", error.message);
    process.exit(1);
  });
}

module.exports = { runSmokeTest, profileDir };
