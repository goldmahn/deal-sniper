const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  assessBhProductIdentity,
  buildBhProductKey,
  buildBhProductUrl,
  buildBhSearchUrl,
  classifyBhListingCategory,
  classifyBhListingCondition,
  detectBhBlockPage,
  estimateBhProductionReadiness,
  extractBhSkuFromUrl,
  extractBhPaginationFromHtml,
  mergeBhProducts,
  parseProductsFromHtmlLinks,
  parseProductsFromSearchHtml,
  summarizeBhAccessPhase,
  summarizeBhRecon,
} = require("../src/bh/recon");

const LISTING_FIXTURE = `
<a href="/c/product/1856506-REG/crucial_cp16g64c38u5b_pro_overclocking_16gb_ddr5_6400.html">Crucial DDR5</a>
<h3>Crucial 16GB Pro Overclocking 6400 MHz UDIMM Memory Module (Black)</h3>
1856506-REG
$52.99
<a href="/c/product/6901234-REG/msi_geforce_rtx_5070_ti_16gb_graphics_card.html">MSI RTX 5070 Ti</a>
<h3>MSI GeForce RTX 5070 Ti 16GB Graphics Card</h3>
6901234-REG
$899.99
<a href="/c/product/6905555-USE/asus_gaming_desktop_rtx_5070_ti.html">Used gaming desktop</a>
<h3>Used ASUS Gaming Desktop with RTX 5070 Ti</h3>
6905555-USE
$1,499.00
42 Results
<a href="/c/search?q=RTX+5070+Ti&page=2">Next</a>
`;

test("buildBhSearchUrl builds RTX 5070 Ti search URL", () => {
  const url = buildBhSearchUrl({ query: "RTX 5070 Ti", page: 2 });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("q"), "RTX 5070 Ti");
  assert.equal(parsed.searchParams.get("sts"), "ma");
  assert.equal(parsed.searchParams.get("page"), "2");
});

test("extractBhSkuFromUrl and buildBhProductKey", () => {
  const url =
    "https://www.bhphotovideo.com/c/product/1856506-REG/crucial_cp16g64c38u5b_pro_overclocking_16gb_ddr5_6400.html";
  assert.equal(extractBhSkuFromUrl(url), "1856506-REG");
  assert.equal(buildBhProductKey("1856506-REG"), "bh:product:1856506-REG");

  const identity = assessBhProductIdentity({ sku: "1856506-REG", url });
  assert.equal(identity.confidence, "high");
});

test("buildBhProductUrl preserves sku suffix", () => {
  assert.match(
    buildBhProductUrl({ sku: "6901234-REG", slug: "msi_geforce_rtx_5070_ti" }),
    /6901234-REG/
  );
});

test("parseProductsFromHtmlLinks extracts sku and canonical URLs", () => {
  const products = parseProductsFromHtmlLinks(LISTING_FIXTURE);
  assert.equal(products.length, 3);
  assert.equal(products[0].sku, "1856506-REG");
  assert.match(products[0].url, /1856506-REG/);
});

test("parseProductsFromSearchHtml merges links and nearby prices", () => {
  const products = parseProductsFromSearchHtml(LISTING_FIXTURE);
  const gpu = products.find((product) => product.sku === "6901234-REG");
  assert.equal(gpu.price, 899.99);
  assert.match(gpu.title ?? "", /RTX 5070 Ti/);
});

test("extractBhPaginationFromHtml reads total results and next page", () => {
  const pagination = extractBhPaginationFromHtml(
    LISTING_FIXTURE,
    "https://www.bhphotovideo.com/c/search?q=RTX+5070+Ti"
  );
  assert.equal(pagination.totalResults, 42);
  assert.equal(pagination.nextPage, 2);
});

test("classifyBhListingCategory distinguishes GPU, prebuilt, and used", () => {
  assert.equal(
    classifyBhListingCategory({
      title: "MSI GeForce RTX 5070 Ti 16GB Graphics Card",
      sku: "6901234-REG",
    }),
    "standalone_gpu"
  );
  assert.equal(
    classifyBhListingCategory({
      title: "Used ASUS Gaming Desktop with RTX 5070 Ti",
      sku: "6905555-USE",
    }),
    "used"
  );
});

test("classifyBhListingCondition flags open box, refurb, and used suffix", () => {
  assert.equal(classifyBhListingCondition("Open Box GPU").openBox, true);
  assert.equal(classifyBhListingCondition("Refurbished GPU").refurbished, true);
  assert.equal(classifyBhListingCondition("", "", "6905555-USE").used, true);
});

test("detectBhBlockPage flags Cloudflare and HTTP 403", () => {
  const block = detectBhBlockPage({
    bodyText: "Just a moment...",
    title: "Just a moment...",
    html: "challenge-platform turnstile",
    httpStatus: 403,
  });
  assert.equal(block.blocked, true);
  assert.equal(block.reasons.includes("cloudflare_challenge"), true);
});

test("summarizeBhAccessPhase marks blocked pages as failed", () => {
  const access = summarizeBhAccessPhase({
    block: { blocked: true, reasons: ["cloudflare_challenge", "http_403"] },
    httpStatus: 403,
    finalUrl: "https://www.bhphotovideo.com/c/search?q=RTX+5070+Ti",
  });
  assert.equal(access.phasePassed, false);
  assert.equal(access.cloudflare, true);
});

test("summarizeBhRecon reports price coverage and GPU count", () => {
  const summary = summarizeBhRecon({
    products: parseProductsFromSearchHtml(LISTING_FIXTURE),
    pagination: extractBhPaginationFromHtml(LISTING_FIXTURE),
    block: { blocked: false, reasons: [] },
    access: { phasePassed: true },
  });

  assert.equal(summary.productCount, 3);
  assert.equal(summary.standaloneGpuCount, 1);
  assert.equal(summary.priceCoverage > 0, true);
});

test("mergeBhProducts prefers richer incoming records", () => {
  const merged = mergeBhProducts(
    [{ sku: "6901234-REG", title: null, price: null, source: "html_link" }],
    [{ sku: "6901234-REG", title: "GPU", price: 899.99, source: "html_price" }]
  );
  assert.equal(merged[0].title, "GPU");
  assert.equal(merged[0].price, 899.99);
});

test("estimateBhProductionReadiness scores blocked access as NOT SUITABLE", () => {
  const readiness = estimateBhProductionReadiness(
    { productCount: 0, priceCoverage: 0, highConfidenceIdentityCount: 0, standaloneGpuCount: 0, pagination: {} },
    { phasePassed: false }
  );
  assert.equal(readiness.recommendation, "NOT SUITABLE");
  assert.equal(readiness.score <= 25, true);
});
