require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const {
  assessBestBuyProductIdentity,
  buildBestBuyProductPageUrl,
  buildBestBuySearchPageUrl,
  buildBestBuySuggestFragmentUrl,
  classifyBestBuyEnrichmentError,
  classifyBestBuyListingCategory,
  classifyBestBuyNetworkResponse,
  DEFAULT_ENRICHMENT_DELAY_MS,
  DEFAULT_ENRICHMENT_LIMIT,
  detectBestBuyBlockPage,
  detectBestBuyProductPageBlock,
  describeBestBuyResponseFields,
  enrichBestBuyParsedProducts,
  extractBestBuyPaginationFromHtml,
  isFallbackBestBuyProductUrl,
  mergeBestBuyProducts,
  parseBestBuyNetworkResponse,
  parseBestBuyPdpNetworkResponse,
  parseProductPageFromApolloSsr,
  parseProductsFromApolloSsr,
  parseProductsFromSearchHtml,
  parseProductsFromSuggestProductsFragment,
  preferJsonProductsOverDom,
  selectStandaloneGpusForEnrichment,
  buildBestBuyEnrichmentRow,
  summarizeBestBuyPriceEnrichment,
  summarizeBestBuyRecon,
} = require("../src/bestbuy/recon");

const SEARCH_URL =
  "https://www.bestbuy.com/site/searchpage.jsp?st=RTX+5070+Ti";

const headed = process.argv.includes("--headed");
const headless = headed ? false : process.env.HEADLESS !== "false";
const profileDir = path.join(__dirname, "..", ".playwright", "bestbuy-profile");

function parseEnrichmentOptions(argv = process.argv) {
  const limitArg = argv.find((entry) => entry.startsWith("--enrich-limit="));
  const delayArg = argv.find((entry) => entry.startsWith("--enrich-delay="));

  return {
    limit: limitArg
      ? Number(limitArg.split("=")[1])
      : Number(process.env.BESTBUY_ENRICH_LIMIT) || DEFAULT_ENRICHMENT_LIMIT,
    delayMs: delayArg
      ? Number(delayArg.split("=")[1])
      : Number(process.env.BESTBUY_ENRICH_DELAY_MS) || DEFAULT_ENRICHMENT_DELAY_MS,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractProductsFromDom() {
  const skuPattern = /\/(?:site\/[^/]+\/(\d+)\.p|product\/[^/]+\/sku\/(\d+))/i;
  const seen = new Set();
  const products = [];

  function addProduct({ sku, title, url, price, cardText, source }) {
    if (!sku || seen.has(sku)) {
      return;
    }

    const cleanTitle = title?.replace(/\s+/g, " ").trim() ?? "";
    if (cleanTitle && cleanTitle.length < 8) {
      return;
    }
    if (
      cleanTitle &&
      /quick view|compare|add to cart|shop now|learn more/i.test(cleanTitle)
    ) {
      return;
    }

    seen.add(sku);
    products.push({
      sku,
      title: cleanTitle || null,
      url: url ? url.split("?")[0] : null,
      price,
      cardText: cardText ?? "",
      source,
    });
  }

  const cardSelectors = [
    "li.sku-item",
    '[data-testid="product-card"]',
    ".shop-sku-list-item",
    ".list-item",
    '[class*="sku-item"]',
  ];

  for (const selector of cardSelectors) {
    for (const card of document.querySelectorAll(selector)) {
      const anchor =
        card.querySelector('a[href*=".p"]') ??
        card.querySelector('a[href*="/product/"]') ??
        card.querySelector('a[href*="/site/"]');
      if (!anchor) {
        continue;
      }

      const href = anchor.href;
      const skuMatch = href.match(skuPattern);
      if (!skuMatch) {
        continue;
      }

      const sku = skuMatch[1] ?? skuMatch[2];
      const titleNode =
        card.querySelector('[data-testid="product-title"]') ??
        card.querySelector(".sku-title a") ??
        card.querySelector("h4 a") ??
        anchor;

      let price = null;
      const priceNode =
        card.querySelector('[data-testid="customer-price"]') ??
        card.querySelector(".priceView-customer-price span") ??
        card.querySelector(".pricing-price__regular-price");

      if (priceNode) {
        const priceMatch = (priceNode.textContent || "").match(
          /\$\s*([\d,]+(?:\.\d{2})?)/
        );
        if (priceMatch) {
          price = Number(priceMatch[1].replace(/,/g, ""));
        }
      } else {
        const textMatch = (card.innerText || "").match(
          /\$\s*([\d,]+(?:\.\d{2})?)/
        );
        if (textMatch) {
          price = Number(textMatch[1].replace(/,/g, ""));
        }
      }

      addProduct({
        sku,
        title: titleNode.textContent,
        url: href,
        price,
        cardText: card.innerText || "",
        source: `dom:${selector}`,
      });
    }
  }

  for (const anchor of document.querySelectorAll('a[href*=".p"], a[href*="/product/"]')) {
    const href = anchor.href;
    const skuMatch = href.match(skuPattern);
    if (!skuMatch) {
      continue;
    }

    addProduct({
      sku: skuMatch[1] ?? skuMatch[2],
      title: anchor.textContent,
      url: href,
      price: null,
      cardText: "",
      source: "dom:link_fallback",
    });
  }

  return products;
}

function detectPageFeatures() {
  const bodyText = document.body?.innerText ?? "";
  const hasPagination = Boolean(
    document.querySelector(
      'a.sku-list-page-next, [aria-label="Next page"], nav[aria-label*="pagination"] a'
    )
  );
  const hasLoadMore = /load more|show more/i.test(bodyText);
  const hasInfiniteScroll = Boolean(
    document.querySelector('[data-testid="infinite-scroll"], .infinite-scroll')
  );

  return {
    hasPagination,
    hasLoadMore,
    hasInfiniteScroll,
    resultCountText:
      bodyText.match(/(\d[\d,]*)\s+results?/i)?.[0] ??
      bodyText.match(/showing\s+[\d\-]+\s+of\s+([\d,]+)/i)?.[0] ??
      null,
  };
}

function printSampleRows(label, products, limit = 5) {
  console.log(`\n${label}:`);
  if (products.length === 0) {
    console.log("  (none)");
    return;
  }

  for (const product of products.slice(0, limit)) {
    console.log(
      `  - sku=${product.sku} price=${product.price != null ? `$${product.price}` : "(none)"} category=${product.listingCategory} title=${product.title ?? "(none)"}`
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

async function captureSearchPage(page, url, networkResponses, networkProducts) {
  page.removeAllListeners("response");
  page.on("response", async (response) => {
    const responseUrl = response.url();
    if (!/bestbuy\.com/i.test(responseUrl)) {
      return;
    }

    const resourceType = response.request().resourceType();
    if (resourceType !== "xhr" && resourceType !== "fetch") {
      return;
    }

    const contentType = response.headers()["content-type"] || "";
    if (!contentType.includes("json")) {
      return;
    }

    try {
      const payload = await response.json();
      const kind = classifyBestBuyNetworkResponse(responseUrl);
      const parsed = parseBestBuyNetworkResponse(responseUrl, payload);
      networkResponses.push({
        url: responseUrl,
        kind,
        productCount: parsed.length,
        fields: describeBestBuyResponseFields(parsed),
      });
      networkProducts.push(...parsed);
    } catch {
      // Ignore truncated or non-object JSON bodies.
    }
  });

  const response = await page.goto(url, {
    waitUntil: "domcontentloaded",
    timeout: 90000,
  });

  await page.waitForTimeout(8000);

  try {
    await page.waitForSelector(
      'a[href*=".p"], a[href*="/product/"], li.sku-item, [data-testid="product-card"]',
      { timeout: 15000 }
    );
  } catch {
    // Continue with diagnostics even when selectors never appear.
  }

  const finalUrl = page.url();
  const httpStatus = response?.status() ?? null;
  const bodyText = await page.locator("body").innerText();
  const pageTitle = await page.title();
  const html = await page.content();
  const block = detectBestBuyBlockPage({
    bodyText,
    title: pageTitle,
    html,
    httpStatus,
  });
  const pageFeatures = await page.evaluate(detectPageFeatures);
  const pagination = extractBestBuyPaginationFromHtml(html, finalUrl);
  const domProducts = await page.evaluate(extractProductsFromDom);
  const apolloProducts = parseProductsFromApolloSsr(html);
  const searchHtmlProducts = parseProductsFromSearchHtml(html);
  const jsonProducts = mergeBestBuyProducts(searchHtmlProducts, networkProducts);
  const summary = summarizeBestBuyRecon({
    domProducts,
    jsonProducts,
    networkResponses,
  });

  return {
    url,
    finalUrl,
    httpStatus,
    pageTitle,
    block,
    pageFeatures,
    pagination,
    domProducts,
    apolloProducts,
    jsonProducts,
    html,
    summary,
  };
}

async function enrichTargetsFromSuggestFragment(page, targets) {
  const suggestUrl = buildBestBuySuggestFragmentUrl(targets.map((product) => product.sku));
  if (!suggestUrl) {
    return targets;
  }

  try {
    const payload = await page.evaluate(async (url) => {
      const response = await fetch(url);
      if (!response.ok) {
        return null;
      }
      return response.json();
    }, suggestUrl);
    if (!payload) {
      return targets;
    }

    const fragmentProducts = parseProductsFromSuggestProductsFragment(payload);
    const mergedBySku = new Map(
      mergeBestBuyProducts(targets, fragmentProducts).map((product) => [
        product.sku,
        product,
      ])
    );

    return targets.map((target) => {
      const merged = mergedBySku.get(target.sku) ?? target;
      return {
        ...target,
        ...merged,
        listingCategory: target.listingCategory ?? merged.listingCategory,
        identity: target.identity ?? merged.identity,
      };
    });
  } catch {
    return targets;
  }
}

async function fetchProductPageHtml(context, page, url) {
  try {
    const response = await context.request.get(url, {
      timeout: 15000,
      headers: {
        accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        referer: SEARCH_URL,
      },
    });
    if (response.ok()) {
      return {
        html: await response.text(),
        httpStatus: response.status(),
        via: "request",
        error: null,
      };
    }
  } catch (requestError) {
    // Fall through to browser navigation.
  }

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      await page.waitForTimeout(2500);
      return {
        html: await page.content(),
        httpStatus: response?.status() ?? null,
        via: "goto",
        error: null,
      };
    } catch (attemptError) {
      if (attempt === 2) {
        return {
          html: null,
          httpStatus: null,
          via: "goto",
          error: attemptError.message,
        };
      }
      await sleep(1500);
    }
  }

  return { html: null, httpStatus: null, via: "goto", error: "unknown" };
}

async function enrichStandaloneGpu(context, page, product, delayMs) {
  await sleep(delayMs);

  const url = buildBestBuyProductPageUrl({
    sku: product.sku,
    url: product.url,
    relativePdp: product.relativePdp,
  });
  const networkHits = [];
  const handler = async (response) => {
    const responseUrl = response.url();
    if (!/bestbuy\.com/i.test(responseUrl)) {
      return;
    }

    const resourceType = response.request().resourceType();
    if (resourceType !== "xhr" && resourceType !== "fetch") {
      return;
    }

    const contentType = response.headers()["content-type"] || "";
    if (!contentType.includes("json")) {
      return;
    }

    try {
      networkHits.push({
        url: responseUrl,
        payload: await response.json(),
      });
    } catch {
      // Ignore truncated JSON bodies.
    }
  };

  let error = null;
  let errorCode = null;
  let blockReasons = [];
  let pdpSsrPrice = null;
  let pdpXhrPrice = null;
  let apiPrice = null;
  let enrichmentTitle = null;
  let openBoxCondition = product.openBoxCondition ?? null;

  page.on("response", handler);
  const pageResult = await fetchProductPageHtml(context, page, url);
  page.off("response", handler);

  if (pageResult.error) {
    const classified = classifyBestBuyEnrichmentError(pageResult.error);
    error = pageResult.error.split("\n")[0];
    errorCode = classified.code;
    if (classified.blocked) {
      blockReasons = [classified.code];
    }
  } else {
    const block = detectBestBuyProductPageBlock({
      bodyText: pageResult.html?.match(/<body[\s\S]*<\/body>/i)?.[0] ?? "",
      title: "",
      html: pageResult.html ?? "",
      httpStatus: pageResult.httpStatus,
    });

    if (block.blocked) {
      blockReasons = block.reasons;
    } else {
      const pdp = parseProductPageFromApolloSsr(pageResult.html, product.sku);
      if (pdp?.price != null) {
        pdpSsrPrice = pdp.price;
      }
      if (pdp?.title) {
        enrichmentTitle = pdp.title;
      }
      openBoxCondition = pdp?.openBoxCondition ?? openBoxCondition;

      for (const hit of networkHits) {
        const parsed = parseBestBuyPdpNetworkResponse(
          hit.url,
          hit.payload,
          product.sku
        );
        if (!parsed) {
          continue;
        }

        if (parsed.source === "api") {
          apiPrice = parsed.price;
        } else {
          pdpXhrPrice = parsed.price;
        }
        openBoxCondition = parsed.openBoxCondition ?? openBoxCondition;
      }
    }
  }

  return buildBestBuyEnrichmentRow(product, {
    pdpSsrPrice,
    pdpXhrPrice,
    apiPrice,
    title: enrichmentTitle,
    openBoxCondition,
    blockReasons,
    error,
    errorCode,
  });
}

function printEnrichmentRows(rows) {
  console.log("\nPer-SKU enrichment:");
  if (rows.length === 0) {
    console.log("  (none)");
    return;
  }

  for (const row of rows) {
    const conditionParts = [];
    if (row.openBox || row.openBoxCondition) {
      conditionParts.push(`openBox=${row.openBoxCondition ?? "yes"}`);
    }
    if (row.refurbished) {
      conditionParts.push("refurbished");
    }
    if (row.marketplace) {
      conditionParts.push("marketplace");
    }
    const conditionText =
      conditionParts.length > 0 ? conditionParts.join(",") : "new";

    console.log(
      `  - sku=${row.skuId} search=${row.searchPrice ?? "(none)"} enriched=${row.enrichedPrice ?? "(none)"} final=${row.finalPrice ?? "(none)"} source=${row.priceSource} condition=${conditionText} category=${row.listingCategory}${row.errorCode ? ` errorCode=${row.errorCode}` : ""}${row.error ? ` error=${row.error}` : ""}${row.blockReasons?.length ? ` block=${row.blockReasons.join(",")}` : ""}`
    );
    console.log(`    title=${row.title ?? "(none)"}`);
    console.log(`    url=${row.url ?? "(none)"}`);
  }
}

async function runSmokeTest() {
  const enrichOptions = parseEnrichmentOptions();
  console.log("=== Best Buy Smoke Test (Recon v3) ===\n");
  console.log(`Mode: ${headed ? "headed" : "headless"}`);
  console.log(`Profile: ${profileDir}`);
  console.log(`URL: ${SEARCH_URL}`);
  console.log(
    `Enrichment: limit=${enrichOptions.limit} delayMs=${enrichOptions.delayMs}\n`
  );

  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    headless,
    channel: "chromium",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });

  const page = context.pages()[0] ?? (await context.newPage());
  const networkResponses = [];
  const networkProducts = [];

  try {
    const page1 = await captureSearchPage(
      page,
      SEARCH_URL,
      networkResponses,
      networkProducts
    );

    console.log("--- Page 1 ---");
    console.log(`HTTP status: ${page1.httpStatus ?? "unknown"}`);
    console.log(`Final URL: ${page1.finalUrl}`);
    console.log(`Page title: ${page1.pageTitle}`);
    console.log(
      `Block/challenge detected: ${page1.block.blocked ? "yes" : "no"}${
        page1.block.reasons.length ? ` (${page1.block.reasons.join(", ")})` : ""
      }`
    );
    console.log(`DOM product cards: ${page1.summary.domCount}`);
    console.log(`JSON/XHR products: ${page1.summary.jsonCount}`);
    console.log(`Merged unique products: ${page1.summary.mergedCount}`);
    console.log(`With skuId: ${page1.summary.withSku}`);
    console.log(`With price: ${page1.summary.withPrice}`);
    console.log(`With title: ${page1.summary.withTitle}`);
    console.log(`Standalone GPU: ${page1.summary.standaloneGpuCount}`);
    console.log(`Prebuilt PC/laptop: ${page1.summary.prebuiltCount}`);
    console.log(`Accessory/other: ${page1.summary.accessoryCount + page1.summary.otherCount}`);
    console.log(
      `Pagination: ${page1.pageFeatures.hasPagination ? "yes" : "no"} | page param=${page1.pagination.pageParam} current=${page1.pagination.currentPage}`
    );
    if (page1.pageFeatures.resultCountText) {
      console.log(`Result count text: ${page1.pageFeatures.resultCountText}`);
    }
    console.log(`Next page URL: ${page1.pagination.nextPageUrl}`);

    printNetworkCatalog(
      networkResponses.filter(
        (entry) => entry.productCount > 0 && !entry.url.includes("cp=2")
      )
    );
    printSampleRows("Sample parsed rows (page 1)", page1.summary.products);

    let standaloneTargets = selectStandaloneGpusForEnrichment(
      page1.summary.products,
      enrichOptions.limit
    );
    standaloneTargets = await enrichTargetsFromSuggestFragment(page, standaloneTargets);
    console.log(
      `\n--- Price enrichment (${standaloneTargets.length} standalone GPUs, missing search price first) ---`
    );
    console.log(
      `Targets missing search price: ${standaloneTargets.filter((product) => product.price == null).length}`
    );

    const enrichmentStartedAt = Date.now();
    const enrichmentRows = [];
    let enrichmentBlocked = false;

    for (const product of standaloneTargets) {
      const row = await enrichStandaloneGpu(
        context,
        page,
        product,
        enrichOptions.delayMs
      );
      enrichmentRows.push(row);
      if (
        row.blockReasons.some((reason) =>
          /captcha|bot_protection|access_denied|http_403|pdp_http2_error|pdp_timeout|pdp_access_denied|pdp_network_error/.test(
            reason
          )
        )
      ) {
        enrichmentBlocked = true;
      }
      if (
        row.blockReasons.some((reason) =>
          /captcha|bot_protection|access_denied|http_403/.test(reason)
        )
      ) {
        console.log(
          `\nStopping enrichment early after block/challenge on sku=${row.skuId}`
        );
        break;
      }
    }

    const enrichmentSummary = summarizeBestBuyPriceEnrichment(
      enrichmentRows,
      Date.now() - enrichmentStartedAt
    );

    console.log(`Standalone GPU targets: ${enrichmentSummary.standaloneGpuCount}`);
    console.log(
      `Search price coverage: ${(enrichmentSummary.searchPriceCoverage * 100).toFixed(0)}%`
    );
    console.log(
      `Enriched price coverage: ${(enrichmentSummary.enrichedPriceCoverage * 100).toFixed(0)}%`
    );
    console.log(
      `Final price coverage: ${(enrichmentSummary.finalPriceCoverage * 100).toFixed(0)}%`
    );
    console.log(
      `Missing-search final coverage: ${(enrichmentSummary.missingSearchFinalCoverage * 100).toFixed(0)}% (${enrichmentSummary.missingSearchPriceCount} SKUs)`
    );
    console.log(`Enrichment duration: ${(enrichmentSummary.durationMs / 1000).toFixed(1)}s`);
    console.log(
      `Blocks: ${enrichmentSummary.blockedCount} | Errors: ${enrichmentSummary.errorCount} | PDP access blocked: ${enrichmentSummary.pdpAccessBlockedCount}`
    );

    printEnrichmentRows(enrichmentRows);

    if (enrichmentSummary.productionReady) {
      console.log(
        "\nDecision: >=80% enriched or missing-search final coverage — Best Buy can move to a single production test watch."
      );
    } else if (enrichmentSummary.keepInRecon) {
      console.log(
        "\nDecision: <50% final price coverage — keep Best Buy in recon; do not integrate yet."
      );
    } else {
      console.log(
        "\nDecision: partial coverage — continue recon before production integration."
      );
    }

    if (enrichmentBlocked || enrichmentSummary.pdpAccessBlockedCount > 0) {
      console.log(
        "PDP enrichment access failures detected (HTTP2/timeout/network) — Best Buy likely requires headed-only and/or lower-frequency per-SKU enrichment."
      );
    }

    const hardFailure =
      page1.block.blocked ||
      page1.summary.mergedCount === 0 ||
      page1.summary.withSku === 0;

    if (hardFailure) {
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
  SEARCH_URL,
  extractProductsFromDom,
  captureSearchPage,
  enrichStandaloneGpu,
  parseEnrichmentOptions,
};
