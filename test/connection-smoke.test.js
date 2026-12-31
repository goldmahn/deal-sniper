const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  assessConnectionProductIdentity,
  buildConnectionProductKey,
  buildConnectionProductUrl,
  buildConnectionSearchUrl,
  classifyConnectionListingCategory,
  detectConnectionBlockPage,
  estimateConnectionProductionReadiness,
  extractConnectionItemNumberFromUrl,
  extractConnectionPaginationFromHtml,
  mergeConnectionProducts,
  parseProductsFromSearchHtml,
  summarizeConnectionAccessPhase,
  summarizeConnectionRecon,
} = require("../src/connection/recon");

const LISTING_FIXTURE = `
<h3>Zotac GeForce RTX 5070 Ti SOLID OC Graphics Card, 16GB GDDR7</h3>
Item #: 41999045
Mfr Part#: ZT-B50700J-10P
<a href="/product/zotac-geforce-rtx-5070-ti-solid-oc-graphics-card/41999045">Details</a>
$899.99
<h3>MSI GeForce RTX 4090 Gaming Graphics Card</h3>
Item #: 41654887
Mfr Part#: RTX4090-24G
$1,749.99
<h3>HP Gaming Desktop with RTX 5070 Ti</h3>
Item #: 41700501
$1,899.00
1 - 12 of 42 Results
<a href="/search?term=RTX+5070+Ti&page=2">Next</a>
`;

test("buildConnectionSearchUrl builds RTX 5070 Ti search URL", () => {
  const url = buildConnectionSearchUrl({ query: "RTX 5070 Ti", page: 2 });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("term"), "RTX 5070 Ti");
  assert.equal(parsed.searchParams.get("page"), "2");
});

test("extractConnectionItemNumberFromUrl and buildConnectionProductKey", () => {
  const url = "https://www.connection.com/product/zotac-geforce-rtx-5070-ti/41999045";
  assert.equal(extractConnectionItemNumberFromUrl(url), "41999045");
  assert.equal(buildConnectionProductKey("41999045"), "connection:item:41999045");
  const identity = assessConnectionProductIdentity({ itemNumber: "41999045", url });
  assert.equal(identity.confidence, "high");
});

test("buildConnectionProductUrl preserves item number", () => {
  assert.match(
    buildConnectionProductUrl({ itemNumber: "41999045", slug: "zotac-geforce-rtx-5070-ti" }),
    /41999045$/
  );
});

test("parseProductsFromSearchHtml merges item blocks with prices", () => {
  const products = parseProductsFromSearchHtml(LISTING_FIXTURE);
  const gpu = products.find((product) => product.itemNumber === "41999045");
  assert.equal(gpu.price, 899.99);
  assert.match(gpu.title ?? "", /RTX 5070 Ti/);
});

test("extractConnectionPaginationFromHtml reads total results and next page", () => {
  const pagination = extractConnectionPaginationFromHtml(
    LISTING_FIXTURE,
    "https://www.connection.com/search?term=RTX+5070+Ti"
  );
  assert.equal(pagination.totalResults, 42);
  assert.equal(pagination.nextPage, 2);
});

test("classifyConnectionListingCategory distinguishes GPU, prebuilt, unrelated GPU", () => {
  assert.equal(
    classifyConnectionListingCategory({
      title: "Zotac GeForce RTX 5070 Ti SOLID OC Graphics Card",
      searchQuery: "RTX 5070 Ti",
    }),
    "standalone_gpu"
  );
  assert.equal(
    classifyConnectionListingCategory({
      title: "HP Gaming Desktop with RTX 5070 Ti",
      searchQuery: "RTX 5070 Ti",
    }),
    "prebuilt"
  );
  assert.equal(
    classifyConnectionListingCategory({
      title: "MSI GeForce RTX 4090 Gaming Graphics Card",
      searchQuery: "RTX 5070 Ti",
    }),
    "unrelated_gpu"
  );
});

test("detectConnectionBlockPage flags Akamai access denied", () => {
  const block = detectConnectionBlockPage({
    bodyText: "Access Denied\nYou don't have permission to access",
    title: "Access Denied",
    html: "errors.edgesuite.net",
    httpStatus: 403,
  });
  assert.equal(block.blocked, true);
  assert.equal(block.reasons.includes("akamai_access_denied"), true);
});

test("summarizeConnectionAccessPhase marks blocked pages as failed", () => {
  const access = summarizeConnectionAccessPhase({
    block: { blocked: true, reasons: ["http_403", "akamai_access_denied"], informational: ["akamai_edgesuite"] },
    httpStatus: 403,
    finalUrl: "https://www.connection.com/search?term=RTX+5070+Ti",
    productCount: 0,
  });
  assert.equal(access.phasePassed, false);
});

test("summarizeConnectionRecon reports GPU counts", () => {
  const summary = summarizeConnectionRecon({
    products: parseProductsFromSearchHtml(LISTING_FIXTURE),
    pagination: extractConnectionPaginationFromHtml(LISTING_FIXTURE),
    block: { blocked: false, reasons: [] },
    access: { phasePassed: true },
    searchQuery: "RTX 5070 Ti",
  });
  assert.equal(summary.productCount, 3);
  assert.equal(summary.standaloneGpuCount, 1);
  assert.equal(summary.unrelatedGpuCount, 1);
});

test("mergeConnectionProducts prefers richer incoming records", () => {
  const merged = mergeConnectionProducts(
    [{ itemNumber: "41999045", title: null, price: null, source: "html_product_link" }],
    [{ itemNumber: "41999045", title: "GPU", price: 899.99, source: "html_item_block" }]
  );
  assert.equal(merged[0].title, "GPU");
  assert.equal(merged[0].price, 899.99);
});

test("estimateConnectionProductionReadiness scores blocked access as NOT SUITABLE", () => {
  const readiness = estimateConnectionProductionReadiness(
    { productCount: 0, priceCoverage: 0, highConfidenceIdentityCount: 0, standaloneGpuCount: 0, unrelatedGpuCount: 0, pagination: {} },
    { phasePassed: false }
  );
  assert.equal(readiness.recommendation, "NOT SUITABLE");
});
