require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const {
  CATEGORIES,
  DEFAULT_SEARCH_QUERY,
  assessCdwHealthSuitability,
  buildCdwCategoryUrl,
  buildCdwSearchUrl,
  classifyCdwNetworkResponse,
  detectCdwBlockPage,
  enrichCdwProducts,
  estimateCdwProductionReadiness,
  extractCdwPaginationFromHtml,
  parseProductsFromSearchHtml,
  summarizeCdwAccessPhase,
  summarizeCdwRecon,
} = require("../src/cdw/recon");

const headed = process.argv.includes("--headed");
const headless = headed ? false : process.env.HEADLESS !== "false";
const profileDir = path.join(__dirname, "..", ".playwright", "cdw-profile");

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
      `  - id=${product.productId} price=${product.price != null ? `$${product.price}` : "(none)"} category=${product.listingCategory} confidence=${product.identity.confidence} title=${product.title ?? "(none)"}`
    );
  }
}

function printNetworkCatalog(networkResponses) {
  console.log("\nNetwork/XHR catalog:");
  if (networkResponses.length === 0) {
    console.log("  (none captured)");
    return;
  }

  for (const entry of networkResponses) {
    console.log(`  - ${entry.kind}: ${entry.url.slice(0, 120)} status=${entry.status}`);
  }
}

async function capturePage(page, url, networkResponses) {
  page.removeAllListeners("response");
  page.on("response", (response) => {
    const responseUrl = response.url();
    if (!/cdw\.com/i.test(responseUrl)) {
      return;
    }

    const resourceType = response.request().resourceType();
    if (resourceType !== "xhr" && resourceType !== "fetch" && resourceType !== "document") {
      return;
    }

    networkResponses.push({
      url: responseUrl,
      kind: classifyCdwNetworkResponse(responseUrl),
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
  const block = detectCdwBlockPage({
    bodyText,
    title: pageTitle,
    html,
    httpStatus,
  });
  const products = parseProductsFromSearchHtml(html);
  const pagination = extractCdwPaginationFromHtml(html, finalUrl);
  const access = summarizeCdwAccessPhase({ block, httpStatus, finalUrl, productCount: products.length });
  const summary = summarizeCdwRecon({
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
  const searchUrl = buildCdwSearchUrl({ query: DEFAULT_SEARCH_QUERY });
  const categoryUrl = buildCdwCategoryUrl(CATEGORIES.videoCards);

  console.log("=== CDW Retail Qualification v1 (Recon) ===\n");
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
    const cookiesBefore = await context.cookies("https://www.cdw.com");
    const captured = await capturePage(page, searchUrl, networkResponses);
    const cookiesAfter = await context.cookies("https://www.cdw.com");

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
    console.log(
      `Akamai signals: ${captured.block.informational?.length ? captured.block.informational.join(", ") : "none"}`
    );
    console.log(`Cloudflare: ${captured.access.cloudflare ? "yes" : "no"}`);
    console.log(`CAPTCHA indicators: ${captured.access.captcha ? "yes" : "no"}`);
    console.log(`Products parsed on page: ${captured.summary.productCount}`);
    console.log(`Search reachable: ${captured.access.searchReachable ? "yes" : "no"}`);
    console.log(`Phase 1 passed: ${captured.access.phasePassed ? "yes" : "no"}`);

    if (!captured.access.phasePassed) {
      console.log("\nPhase 1 failed conclusively. Phases 2–6 not executed live.");
      console.log("\n--- Final Report ---");
      console.log(`Recommendation: NOT SUITABLE — automated access or parsing failed at Phase 1`);
      process.exitCode = 1;
      return;
    }

    console.log("\n--- Phase 2: Discovery ---");
    console.log(`Search URL structure: /search/?key={query}&pcurrent={page}`);
    console.log(`Products discovered: ${captured.summary.productCount}`);
    console.log(
      `Pagination: ${captured.pagination.hasNextLink ? "yes" : "no"} | totalResults=${captured.pagination.totalResults ?? "(unknown)"}`
    );
    if (captured.pagination.nextPageUrl) {
      console.log(`Next page URL: ${captured.pagination.nextPageUrl}`);
    }

    console.log("\n--- Phase 3: Identity ---");
    console.log(
      `High-confidence IDs: ${captured.summary.highConfidenceIdentityCount}/${captured.summary.productCount}`
    );
    console.log("Preferred key format: cdw:product:{id}");

    console.log("\n--- Phase 4: Pricing ---");
    console.log(`Products priced: ${captured.summary.pricedCount}`);
    console.log(`Price coverage: ${(captured.summary.priceCoverage * 100).toFixed(0)}%`);
    console.log(`Price sources: ${JSON.stringify(captured.summary.priceSourceCounts)}`);

    console.log("\n--- Phase 5: Classification ---");
    console.log(`Standalone GPU rows: ${captured.summary.standaloneGpuCount}`);
    console.log(`Unrelated GPU rows: ${captured.summary.unrelatedGpuCount}`);
    console.log(`Listing categories: ${JSON.stringify(captured.summary.listingCategoryCounts)}`);

    const health = assessCdwHealthSuitability(captured.summary);
    console.log("\n--- Phase 6: Health Suitability ---");
    for (const check of health.checks) {
      console.log(`  - ${check.signal}: ${check.note}`);
    }

    printNetworkCatalog(networkResponses);
    printSampleRows("Sample parsed rows", enrichCdwProducts(captured.summary.products));

    const readiness = estimateCdwProductionReadiness(captured.summary, accessFlags);
    console.log("\n--- Final Report ---");
    console.log(`1. Headless accessible? ${accessFlags.headlessWorks ? "yes" : "no"}`);
    console.log(`2. Headed accessible? ${accessFlags.headedWorks ? "yes" : headed ? "no" : "not tested in this run"}`);
    console.log(`3. Persistent profile useful? ${accessFlags.persistentProfileUseful ? "yes" : "partial"}`);
    console.log(
      `4. Stable product identity? ${captured.summary.highConfidenceIdentityCount > 0 ? "yes — cdw:product:{id}" : "not verified"}`
    );
    console.log(
      `5. Reliable price extraction? ${captured.summary.priceCoverage >= 0.8 ? "yes" : captured.summary.priceCoverage > 0 ? "partial" : "no"}`
    );
    console.log(
      `6. Reliable pagination? ${captured.pagination.hasNextLink || captured.pagination.totalResults ? "yes" : "not verified"}`
    );
    console.log(
      `7. Standalone GPU filtering quality? ${
        captured.summary.standaloneGpuCount > captured.summary.unrelatedGpuCount ? "good" : "mixed"
      }`
    );
    console.log(`8. Estimated production readiness: ${readiness.score}%`);
    console.log(`\nRecommendation: ${readiness.recommendation}`);
    console.log(
      "\nContext for Newegg: CDW prices on RTX 5070 Ti search can serve as a second-market reference if integrated later."
    );

    if (captured.summary.productCount === 0) {
      process.exitCode = 1;
    }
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
