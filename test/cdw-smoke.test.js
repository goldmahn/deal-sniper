const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  assessCdwProductIdentity,
  buildCdwProductKey,
  buildCdwProductUrl,
  buildCdwSearchUrl,
  classifyCdwListingCategory,
  detectCdwBlockPage,
  estimateCdwProductionReadiness,
  extractCdwPaginationFromHtml,
  extractCdwProductIdFromUrl,
  mergeCdwProducts,
  normalizeCdwUrl,
  parseCdwPrice,
  parseProductsFromSearchHtml,
  summarizeCdwAccessPhase,
  summarizeCdwRecon,
} = require("../src/cdw/recon");

const LISTING_FIXTURE = `
<script>window.cdwTagManagementData = {'search_results_count':'35'};</script>
<div class="search-result coupon-check" data-product-code="9070743">
  <h2><a class="search-result-product-url" href="/product/gigabyte-geforce-rtx-5070-ti-windforce-oc-sff-16g-graphics-card-geforce/9070743?pfm=srh">Gigabyte GeForce RTX 5070 Ti WINDFORCE OC SFF 16G - graphics card - GeForce RTX 5070 Ti - 16 GB</a></h2>
  <div class="product-codes"><span class="mfg-code">MFG#: GV-N507TWF3OC-16GD</span> | <span class="cdw-code">CDW#: 9070743</span></div>
  <div class="incentive-saving-conatainer" data-edc="9070743" data-price="1345.99" data-eligible="true"></div>
  <div class="price-type-price">$1,345.99</div>
</div>
<div class="search-result coupon-check" data-product-code="8284080">
  <h2><a class="search-result-product-url" href="/product/asus-prime-geforce-rtx-5070-ti-16gb-oc-edition-graphics-card-geforce/8284080">ASUS PRIME GeForce RTX 5070 Ti 16GB - OC Edition - graphics card</a></h2>
  <div class="incentive-saving-conatainer" data-edc="8284080" data-price="1404.99" data-eligible="true"></div>
</div>
<div class="search-result coupon-check" data-product-code="9101142">
  <h2><a class="search-result-product-url" href="/product/hp-gaming-desktop-rtx-5070-ti/9101142">HP Gaming Desktop with RTX 5070 Ti</a></h2>
  <div class="incentive-saving-conatainer" data-edc="9101142" data-price="1899.99" data-eligible="true"></div>
</div>
<a href="/search/?key=RTX%2b5070%2bTi&amp;pcurrent=2">Next</a>
`;

test("buildCdwSearchUrl builds RTX 5070 Ti search with pagination", () => {
  const url = buildCdwSearchUrl({ query: "RTX 5070 Ti", page: 2 });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("key"), "RTX 5070 Ti");
  assert.equal(parsed.searchParams.get("pcurrent"), "2");
});

test("extractCdwProductIdFromUrl and buildCdwProductKey", () => {
  const url =
    "https://www.cdw.com/product/gigabyte-geforce-rtx-5070-ti-windforce-oc-sff-16g-graphics-card-geforce/9070743";
  assert.equal(extractCdwProductIdFromUrl(url), "9070743");
  assert.equal(buildCdwProductKey("9070743"), "cdw:product:9070743");
  const identity = assessCdwProductIdentity({ productId: "9070743", url });
  assert.equal(identity.confidence, "high");
});

test("normalizeCdwUrl strips query params", () => {
  assert.equal(
    normalizeCdwUrl(
      "https://www.cdw.com/product/gigabyte-geforce-rtx-5070-ti-windforce-oc-sff-16g-graphics-card-geforce/9070743?pfm=srh"
    ),
    "https://www.cdw.com/product/gigabyte-geforce-rtx-5070-ti-windforce-oc-sff-16g-graphics-card-geforce/9070743"
  );
});

test("parseCdwPrice parses currency values", () => {
  assert.equal(parseCdwPrice("$1,345.99"), 1345.99);
});

test("parseProductsFromSearchHtml extracts id, title, and data-edc price", () => {
  const products = parseProductsFromSearchHtml(LISTING_FIXTURE);
  const gpu = products.find((product) => product.productId === "9070743");
  assert.equal(gpu.price, 1345.99);
  assert.match(gpu.title ?? "", /RTX 5070 Ti/);
  assert.equal(gpu.mfgCode, "GV-N507TWF3OC-16GD");
});

test("extractCdwPaginationFromHtml reads total results and next page", () => {
  const pagination = extractCdwPaginationFromHtml(
    LISTING_FIXTURE,
    "https://www.cdw.com/search/?key=RTX+5070+Ti"
  );
  assert.equal(pagination.totalResults, 35);
  assert.equal(pagination.nextPage, 2);
});

test("classifyCdwListingCategory distinguishes GPU and prebuilt", () => {
  assert.equal(
    classifyCdwListingCategory({
      title: "Gigabyte GeForce RTX 5070 Ti WINDFORCE OC graphics card",
      searchQuery: "RTX 5070 Ti",
    }),
    "standalone_gpu"
  );
  assert.equal(
    classifyCdwListingCategory({
      title: "HP Gaming Desktop with RTX 5070 Ti",
      searchQuery: "RTX 5070 Ti",
    }),
    "prebuilt"
  );
});

test("detectCdwBlockPage flags HTTP 403", () => {
  const block = detectCdwBlockPage({
    bodyText: "Access denied",
    title: "Denied",
    httpStatus: 403,
  });
  assert.equal(block.blocked, true);
});

test("summarizeCdwRecon reports GPU counts and price coverage", () => {
  const summary = summarizeCdwRecon({
    products: parseProductsFromSearchHtml(LISTING_FIXTURE),
    pagination: extractCdwPaginationFromHtml(LISTING_FIXTURE),
    block: { blocked: false, reasons: [] },
    access: { phasePassed: true },
    searchQuery: "RTX 5070 Ti",
  });
  assert.equal(summary.productCount, 3);
  assert.equal(summary.standaloneGpuCount, 2);
  assert.equal(summary.priceCoverage > 0, true);
});

test("mergeCdwProducts prefers richer records", () => {
  const merged = mergeCdwProducts(
    [{ productId: "9070743", title: null, price: null, source: "html_product_link" }],
    [{ productId: "9070743", title: "GPU", price: 1345.99, source: "html_search_result" }]
  );
  assert.equal(merged[0].title, "GPU");
  assert.equal(merged[0].price, 1345.99);
});

test("estimateCdwProductionReadiness scores blocked access low", () => {
  const readiness = estimateCdwProductionReadiness(
    { productCount: 0, priceCoverage: 0, highConfidenceIdentityCount: 0, standaloneGpuCount: 0, unrelatedGpuCount: 0, pagination: {} },
    { phasePassed: false }
  );
  assert.equal(readiness.recommendation, "NOT SUITABLE");
});
