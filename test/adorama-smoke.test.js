const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  assessAdoramaProductIdentity,
  buildAdoramaProductKey,
  buildAdoramaProductUrl,
  buildAdoramaSearchUrl,
  classifyAdoramaListingCategory,
  classifyAdoramaListingCondition,
  detectAdoramaBlockPage,
  estimateAdoramaProductionReadiness,
  extractAdoramaPaginationFromHtml,
  extractAdoramaSkuFromUrl,
  mergeAdoramaProducts,
  normalizeAdoramaUrl,
  parseAdoramaListingPrices,
  parseAdoramaPrice,
  parseProductsFromHtmlLinks,
  parseProductsFromSearchHtml,
  summarizeAdoramaAccessPhase,
  summarizeAdoramaRecon,
} = require("../src/adorama/recon");

const LISTING_FIXTURE = `
## [MSI GeForce RTX 5070 Ti 16GB Graphics Card](https://www.adorama.com/msi-geforce-rtx-5070-ti-16gb-graphics-card/p/msig5070ti16)
SKU: MSIG5070TI16
$899.99
## [ASUS Gaming Desktop with RTX 5070 Ti](https://www.adorama.com/asus-gaming-desktop.html)
SKU: ASUGDT5070
$1,499.00
## [Open Box MSI GeForce RTX 5070 Ti 16GB Graphics Card](https://www.adorama.com/msig5070ti16ob.html)
SKU: MSIG5070TI16OB
Save**$50**
$849.99
$899.99
## [Used MSI GeForce RTX 5070 Ti 16GB Graphics Card](https://www.adorama.com/msig5070ti16u.html)
SKU: MSIG5070TI16U
$799.99
## [MSI GeForce RTX 4090 24GB Graphics Card](https://www.adorama.com/msig409slx24.html)
SKU: MSIG409SLX24
$1,749.99
## [GPU Power Cable Adapter](https://www.adorama.com/gpupwrcbl.html)
SKU: GPUPWRCBL
$14.99
# 42 results
<a href="https://www.adorama.com/l/?searchinfo=RTX+5070+Ti&startAt=24">More Results</a>
`;

test("buildAdoramaSearchUrl builds RTX 5070 Ti search URL with pagination", () => {
  const url = buildAdoramaSearchUrl({ query: "RTX 5070 Ti", page: 2, perPage: 24 });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("searchinfo"), "RTX 5070 Ti");
  assert.equal(parsed.searchParams.get("startAt"), "24");
});

test("extractAdoramaSkuFromUrl handles slug/p and legacy html URLs", () => {
  assert.equal(
    extractAdoramaSkuFromUrl(
      "https://www.adorama.com/msi-geforce-rtx-5070-ti-16gb-graphics-card/p/msig5070ti16"
    ),
    "MSIG5070TI16"
  );
  assert.equal(extractAdoramaSkuFromUrl("https://www.adorama.com/msig409slx24.html"), "MSIG409SLX24");
  assert.equal(extractAdoramaSkuFromUrl("https://www.adorama.com/sup/static/wishListConfirm.html"), null);
});

test("normalizeAdoramaUrl strips query params", () => {
  assert.equal(
    normalizeAdoramaUrl("https://www.adorama.com/msig409slx24.html?utm_source=test"),
    "https://www.adorama.com/msig409slx24.html"
  );
});

test("buildAdoramaProductKey uses adorama:sku prefix", () => {
  assert.equal(buildAdoramaProductKey("msig5070ti16"), "adorama:sku:MSIG5070TI16");
  const identity = assessAdoramaProductIdentity({
    sku: "MSIG5070TI16",
    url: "https://www.adorama.com/msi-geforce-rtx-5070-ti-16gb-graphics-card/p/msig5070ti16",
  });
  assert.equal(identity.confidence, "high");
});

test("buildAdoramaProductUrl preserves slug and sku forms", () => {
  assert.match(
    buildAdoramaProductUrl({ sku: "MSIG5070TI16", slug: "msi-geforce-rtx-5070-ti-16gb-graphics-card" }),
    /\/p\/msig5070ti16$/
  );
  assert.equal(buildAdoramaProductUrl({ sku: "MSIG409SLX24" }), "https://www.adorama.com/msig409slx24.html");
});

test("parseAdoramaPrice and parseAdoramaListingPrices handle sale pricing", () => {
  assert.equal(parseAdoramaPrice("$899.99"), 899.99);
  const pricing = parseAdoramaListingPrices("Save**$50**\n$849.99\n$899.99");
  assert.equal(pricing.onSale, true);
  assert.equal(pricing.price, 849.99);
  assert.equal(pricing.listPrice, 899.99);
  assert.equal(pricing.savings, 50);
});

test("parseProductsFromHtmlLinks extracts slug/p product URLs", () => {
  const products = parseProductsFromHtmlLinks(LISTING_FIXTURE);
  assert.equal(products.some((product) => product.sku === "MSIG5070TI16"), true);
});

test("parseProductsFromSearchHtml merges SKU blocks with titles and prices", () => {
  const products = parseProductsFromSearchHtml(LISTING_FIXTURE);
  const gpu = products.find((product) => product.sku === "MSIG5070TI16");
  assert.equal(gpu.price, 899.99);
  assert.match(gpu.title ?? "", /RTX 5070 Ti/);
});

test("extractAdoramaPaginationFromHtml reads total results and startAt", () => {
  const pagination = extractAdoramaPaginationFromHtml(
    LISTING_FIXTURE,
    "https://www.adorama.com/l/?searchinfo=RTX+5070+Ti"
  );
  assert.equal(pagination.totalResults, 42);
  assert.equal(pagination.nextStartAt, 24);
});

test("classifyAdoramaListingCategory distinguishes GPU, prebuilt, accessory, and unrelated GPU", () => {
  assert.equal(
    classifyAdoramaListingCategory({
      title: "MSI GeForce RTX 5070 Ti 16GB Graphics Card",
      searchQuery: "RTX 5070 Ti",
    }),
    "standalone_gpu"
  );
  assert.equal(
    classifyAdoramaListingCategory({
      title: "ASUS Gaming Desktop with RTX 5070 Ti",
      searchQuery: "RTX 5070 Ti",
    }),
    "prebuilt"
  );
  assert.equal(
    classifyAdoramaListingCategory({
      title: "GPU Power Cable Adapter",
      searchQuery: "RTX 5070 Ti",
    }),
    "accessory"
  );
  assert.equal(
    classifyAdoramaListingCategory({
      title: "MSI GeForce RTX 4090 24GB Graphics Card",
      searchQuery: "RTX 5070 Ti",
    }),
    "unrelated_gpu"
  );
});

test("classifyAdoramaListingCondition flags open box, refurb, and used", () => {
  assert.equal(classifyAdoramaListingCondition("Open Box GPU").openBox, true);
  assert.equal(classifyAdoramaListingCondition("Refurbished GPU").refurbished, true);
  assert.equal(classifyAdoramaListingCondition("Used GPU").used, true);
});

test("detectAdoramaBlockPage flags Akamai press-hold and HTTP 403", () => {
  const block = detectAdoramaBlockPage({
    bodyText: "Press & Hold to confirm you are a human (and not a bot).",
    title: "Access to this page has been denied",
    html: "captcha-tracking.js TY0eJULE",
    httpStatus: 403,
  });
  assert.equal(block.blocked, true);
  assert.equal(block.reasons.includes("akamai_press_hold"), true);
  assert.equal(block.informational.includes("akamai_bot_manager"), true);
});

test("summarizeAdoramaAccessPhase marks blocked pages as failed", () => {
  const access = summarizeAdoramaAccessPhase({
    block: { blocked: true, reasons: ["akamai_press_hold", "http_403"], informational: [] },
    httpStatus: 403,
    finalUrl: "https://www.adorama.com/l/?searchinfo=RTX+5070+Ti",
    productCount: 0,
  });
  assert.equal(access.phasePassed, false);
  assert.equal(access.akamai, true);
});

test("summarizeAdoramaRecon reports price coverage and GPU counts", () => {
  const summary = summarizeAdoramaRecon({
    products: parseProductsFromSearchHtml(LISTING_FIXTURE),
    pagination: extractAdoramaPaginationFromHtml(LISTING_FIXTURE),
    block: { blocked: false, reasons: [] },
    access: { phasePassed: true },
    searchQuery: "RTX 5070 Ti",
  });

  assert.equal(summary.productCount, 6);
  assert.equal(summary.standaloneGpuCount, 1);
  assert.equal(summary.unrelatedGpuCount, 1);
  assert.equal(summary.priceCoverage > 0, true);
});

test("mergeAdoramaProducts prefers richer incoming records", () => {
  const merged = mergeAdoramaProducts(
    [{ sku: "MSIG5070TI16", title: null, price: null, source: "html_legacy_link" }],
    [{ sku: "MSIG5070TI16", title: "GPU", price: 899.99, source: "html_sku_block" }]
  );
  assert.equal(merged[0].title, "GPU");
  assert.equal(merged[0].price, 899.99);
});

test("estimateAdoramaProductionReadiness scores blocked access as NOT SUITABLE", () => {
  const readiness = estimateAdoramaProductionReadiness(
    {
      productCount: 0,
      priceCoverage: 0,
      highConfidenceIdentityCount: 0,
      standaloneGpuCount: 0,
      unrelatedGpuCount: 0,
      pagination: {},
    },
    { phasePassed: false }
  );
  assert.equal(readiness.recommendation, "NOT SUITABLE");
  assert.equal(readiness.score <= 25, true);
});
