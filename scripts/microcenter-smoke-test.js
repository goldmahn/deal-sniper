require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const {
  DEFAULT_STORE_ID,
  DEFAULT_SEARCH_QUERY,
  STORE_NAMES,
  assessMicroCenterHealthSuitability,
  buildMicroCenterSearchUrl,
  buildMicroCenterStoreCookies,
  classifyMicroCenterNetworkResponse,
  describeUrlFilters,
  detectMicroCenterBlockPage,
  estimateProductionReadiness,
  extractMicroCenterPaginationFromHtml,
  inspectStoreSelectionState,
  parseInventoryFromHtml,
  parseMicroCenterNetworkResponse,
  parseProductsFromSearchHtml,
  summarizeMicroCenterRecon,
  summarizeMicroCenterStoreTopology,
} = require("../src/microcenter/recon");

const headed = process.argv.includes("--headed");
const headless = headed ? false : process.env.HEADLESS !== "false";
const storeId = process.env.MICROCENTER_STORE_ID || DEFAULT_STORE_ID;
const profileDir = path.join(__dirname, "..", ".playwright", "microcenter-profile");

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
    console.log(
      `  - ${entry.kind}: ${entry.url} products=${entry.productCount} fields=[${entry.fields.join(", ")}]`
    );
  }
}

function describeResponseFields(products) {
  const fields = new Set(["productId"]);
  for (const product of products) {
    if (product.title) fields.add("title");
    if (product.price != null) fields.add("price");
    if (product.brand) fields.add("brand");
    if (product.category) fields.add("category");
    if (product.url) fields.add("url");
  }
  return [...fields];
}

async function readBrowserStorage(page) {
  return page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    documentCookies: document.cookie,
  }));
}

async function captureSearchPage(page, url, networkResponses, networkProducts) {
  page.removeAllListeners("response");
  page.on("response", async (response) => {
    const responseUrl = response.url();
    if (!/microcenter\.com/i.test(responseUrl)) {
      return;
    }

    const resourceType = response.request().resourceType();
    if (resourceType !== "xhr" && resourceType !== "fetch" && resourceType !== "document") {
      return;
    }

    try {
      const kind = classifyMicroCenterNetworkResponse(responseUrl);
      let parsed = [];
      if (resourceType === "document") {
        const html = await response.text();
        parsed = parseMicroCenterNetworkResponse(responseUrl, null, html);
      } else {
        const contentType = response.headers()["content-type"] || "";
        if (!contentType.includes("json") && !contentType.includes("html")) {
          return;
        }
        const payload = contentType.includes("json") ? await response.json() : await response.text();
        parsed = parseMicroCenterNetworkResponse(responseUrl, payload);
      }

      networkResponses.push({
        url: responseUrl,
        kind,
        productCount: parsed.length,
        fields: describeResponseFields(parsed),
      });
      networkProducts.push(...parsed);
    } catch {
      // Ignore truncated bodies.
    }
  });

  const response = await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: 90000,
  });

  if (headed) {
    await sleep(3000);
  } else {
    await sleep(5000);
  }

  const finalUrl = page.url();
  const httpStatus = response?.status() ?? null;
  const bodyText = await page.locator("body").innerText();
  const pageTitle = await page.title();
  const html = await page.content();
  const block = detectMicroCenterBlockPage({
    bodyText,
    title: pageTitle,
    html,
    httpStatus,
  });
  const filters = describeUrlFilters(finalUrl);
  const pagination = extractMicroCenterPaginationFromHtml(html, finalUrl);
  const inventory = parseInventoryFromHtml(html);
  const htmlProducts = parseProductsFromSearchHtml(html);
  const cookies = await page.context().cookies("https://www.microcenter.com");
  const storage = await readBrowserStorage(page);
  const storeState = inspectStoreSelectionState({
    cookies,
    storage,
    url: finalUrl,
    bodyText,
  });
  const storeTopology = summarizeMicroCenterStoreTopology(storeState, inventory);
  const summary = summarizeMicroCenterRecon({
    products: htmlProducts,
    networkResponses,
    pagination,
    filters,
    block,
    storeTopology,
  });

  return {
    url,
    finalUrl,
    httpStatus,
    pageTitle,
    block,
    filters,
    pagination,
    inventory,
    html,
    storeState,
    storeTopology,
    summary,
  };
}

async function runSmokeTest() {
  const searchUrl = buildMicroCenterSearchUrl({
    query: DEFAULT_SEARCH_QUERY,
    storeId,
    rpp: 24,
  });

  console.log("=== Micro Center Smoke Test (Recon v2) ===\n");
  console.log(`Store ID: ${storeId} (${STORE_NAMES[storeId] ?? "unknown store"})`);
  console.log(`Mode: ${headed ? "headed" : "headless"}`);
  console.log(`Profile: ${profileDir}`);
  console.log(`Search URL: ${searchUrl}\n`);

  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    headless,
    channel: "chromium",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });

  await context.addCookies(buildMicroCenterStoreCookies(storeId));
  const page = context.pages()[0] ?? (await context.newPage());
  const networkResponses = [];
  const networkProducts = [];

  const access = {
    headlessWorks: false,
    headedWorks: false,
    persistentProfileUseful: false,
  };

  try {
    const beforeCookies = await context.cookies("https://www.microcenter.com");
    const page1 = await captureSearchPage(page, searchUrl, networkResponses, networkProducts);

    if (headed) {
      access.headedWorks = !page1.block.blocked && page1.summary.productCount > 0;
    } else {
      access.headlessWorks = !page1.block.blocked && page1.summary.productCount > 0;
    }

    console.log("--- Store topology ---");
    console.log(
      `Target store: ${page1.storeTopology.targetStoreId} (${page1.storeTopology.targetStoreName})`
    );
    console.log(
      `Selection mechanisms: URL storeid=${page1.storeTopology.selectionMechanisms.urlDriven ? "yes" : "no"} | cookies=${page1.storeTopology.selectionMechanisms.cookieDriven ? "yes" : "no"} | storage=${page1.storeTopology.selectionMechanisms.storageDriven ? "yes" : "no"}`
    );
    console.log(`Cookie storeSelected=${page1.storeTopology.cookieStoreSelected ?? "(none)"}`);
    console.log(`Cookie myStore=${page1.storeTopology.cookieMyStore ?? "(none)"}`);
    console.log(`URL storeid=${page1.storeTopology.urlStoreId ?? "(none)"}`);
    console.log(`Denver mentioned in body: ${page1.storeTopology.storeMentionInBody ? "yes" : "no"}`);
    console.log(`Inventory nodes (inventoryCnt): ${page1.storeTopology.inventoryNodes}`);
    if (page1.storeTopology.inventoryTextsSample.length) {
      console.log(
        `Inventory sample: ${page1.storeTopology.inventoryTextsSample.join(" | ")}`
      );
    }
    console.log("Persistence notes:");
    for (const note of page1.storeTopology.persistenceNotes) {
      console.log(`  - ${note}`);
    }
    console.log(`Pricing/inventory model: ${page1.storeTopology.priceStoreScoped}`);

    console.log("\n--- Search behavior ---");
    console.log(`HTTP status: ${page1.httpStatus ?? "unknown"}`);
    console.log(`Final URL: ${page1.finalUrl}`);
    console.log(`Page title: ${page1.pageTitle}`);
    console.log(
      `Block/challenge detected: ${page1.block.blocked ? "yes" : "no"}${
        page1.block.reasons.length ? ` (${page1.block.reasons.join(", ")})` : ""
      }`
    );
    console.log(`Query: ${page1.filters.query ?? "(none)"}`);
    console.log(`Active facets: ${page1.filters.facets.join(" + ") || "(none)"}`);
    console.log(`Results per page: ${page1.filters.rpp ?? "(unknown)"}`);
    console.log(
      `Pagination: ${page1.pagination.hasNextLink ? "yes" : "no"} | current=${page1.pagination.currentPage} totalItems=${page1.pagination.totalItems ?? "(unknown)"}`
    );
    if (page1.pagination.nextPageUrl) {
      console.log(`Next page URL: ${page1.pagination.nextPageUrl}`);
    }

    console.log("\n--- Product identity & pricing ---");
    console.log(`Products discovered: ${page1.summary.productCount}`);
    console.log(`Products priced: ${page1.summary.pricedCount}`);
    console.log(
      `Price coverage: ${(page1.summary.priceCoverage * 100).toFixed(0)}%`
    );
    console.log(
      `High-confidence IDs: ${page1.summary.highConfidenceIdentityCount}/${page1.summary.productCount}`
    );
    console.log(`Standalone GPU rows: ${page1.summary.standaloneGpuCount}`);
    console.log(
      `Listing categories: ${JSON.stringify(page1.summary.listingCategoryCounts)}`
    );

    printNetworkCatalog(networkResponses);
    printSampleRows("Sample parsed rows", page1.summary.products);

    const afterCookies = await context.cookies("https://www.microcenter.com");
    access.persistentProfileUseful =
      beforeCookies.some((cookie) => cookie.name === "storeSelected") &&
      afterCookies.some((cookie) => cookie.name === "storeSelected");

    const health = assessMicroCenterHealthSuitability(page1.summary);
    console.log("\n--- Health suitability ---");
    for (const check of health.checks) {
      console.log(`  - ${check.signal}: observable=${check.observable} (${check.note})`);
    }

    const readiness = estimateProductionReadiness(page1.summary, access);
    console.log("\n--- Report ---");
    console.log(`1. Can headless browse? ${access.headlessWorks ? "yes" : "no (blocked or empty in this run)"}`);
    console.log(`2. Can headed browse? ${headed ? (access.headedWorks ? "yes" : "no") : "not tested in this run"}`);
    console.log(
      `3. Is persistent profile useful? ${access.persistentProfileUseful ? "yes (store cookies persist)" : "partial"}`
    );
    console.log(
      `4. Stable product IDs? ${page1.summary.highConfidenceIdentityCount > 0 ? "yes — microcenter:sku:{productId}" : "parser ready, live page unavailable"}`
    );
    console.log(
      `5. Reliable prices? ${page1.summary.priceCoverage >= 0.9 ? "yes (embedded analytics)" : page1.summary.priceCoverage > 0 ? "partial" : "not verified live"}`
    );
    console.log(
      `6. Reliable pagination? ${page1.pagination.hasNextLink || page1.pagination.totalItems ? "yes (page param observed)" : "not verified live"}`
    );
    console.log(
      `7. Reliable store selection? ${page1.storeTopology.cookieStoreSelected ? "yes via cookies + storeid URL" : "not verified live"}`
    );
    console.log(
      `8. Reliable category filtering? known facet model (N= facets), live verification ${page1.summary.productCount > 0 ? "passed" : "blocked"}`
    );
    console.log(`9. Estimated production readiness: ${readiness.score}%`);

    console.log(`\nProduction recommendation: ${readiness.recommendation}`);
    if (readiness.recommendation === "NOT SUITABLE") {
      console.log(
        "Cloudflare blocked automated access in this environment. Store-scoped architecture looks viable on paper, but production requires residential IP access and conservative request pacing."
      );
    } else if (readiness.recommendation === "NEEDS MORE RECON") {
      console.log(
        "Core parsers and store model are in place; validate on a residential IP with headed profile pass before production integration."
      );
    } else {
      console.log(
        "Search + embedded analytics pricing + store cookies appear sufficient for a Denver-scoped production watch."
      );
    }

    if (page1.block.blocked || page1.summary.productCount === 0) {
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

module.exports = {
  runSmokeTest,
  profileDir,
  storeId,
};
