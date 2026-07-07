const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  assessMicroCenterProductIdentity,
  buildMicroCenterProductKey,
  buildMicroCenterProductUrl,
  buildMicroCenterSearchUrl,
  buildMicroCenterStoreCookies,
  classifyMicroCenterListingCategory,
  classifyMicroCenterListingCondition,
  detectMicroCenterBlockPage,
  describeUrlFilters,
  estimateProductionReadiness,
  extractMicroCenterProductIdFromUrl,
  extractMicroCenterPaginationFromHtml,
  inspectStoreSelectionState,
  mergeMicroCenterProducts,
  parseInventoryFromHtml,
  parseMicroCenterPrice,
  parseProductsFromEmbeddedAnalytics,
  parseProductsFromSearchHtml,
  summarizeMicroCenterRecon,
} = require("../src/microcenter/recon");

const EMBEDDED_FIXTURE = `
{ 'name': 'VENGEANCE RGB 32GB (2 x 16GB) DDR5-6000 PC5-48000 CL36 Dual Channel Desktop Memory Kit CMH32GX5M2M6000Z36 - Black', 'id': '688526', 'price': '92.99', 'brand': 'Corsair', 'category': 'Desktop Memory/RAM|491', 'list': 'Search Results', 'position': 1 },{ 'name': 'NVIDIA GeForce RTX 5070 Ti 16GB Graphics Card', 'id': '701234', 'price': '899.99', 'brand': 'MSI', 'category': 'Graphics Cards|123', 'list': 'Search Results', 'position': 2 }
`;

const HTML_CARD_FIXTURE = `
<a href="/product/689349/gskill-flare-x5-series-32gb-(2-x-16gb)-ddr5-6000">G.Skill Flare X5</a>
SKU: 789776
Our price$119.99
1 - 24 of 97 items
<a href="/search/search_results.aspx?N=4294966965&NTK=all&amp;page=2&cat=Desktop-Memory/RAM-:-MicroCenter">2</a>
<span class="inventoryCnt">25+ IN STOCK</span>
<span class="storeName">Denver</span>
`;

test("buildMicroCenterSearchUrl includes Denver store id and query", () => {
  const url = buildMicroCenterSearchUrl({
    query: "RTX 5070 Ti",
    storeId: "181",
    page: 2,
    rpp: 24,
  });

  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("Ntt"), "RTX 5070 Ti");
  assert.equal(parsed.searchParams.get("storeid"), "181");
  assert.equal(parsed.searchParams.get("page"), "2");
  assert.equal(parsed.searchParams.get("rpp"), "24");
});

test("buildMicroCenterStoreCookies sets storeSelected and myStore", () => {
  const cookies = buildMicroCenterStoreCookies("181");
  assert.deepEqual(
    cookies.map((cookie) => cookie.name),
    ["storeSelected", "myStore"]
  );
  assert.equal(cookies[0].value, "181");
});

test("extractMicroCenterProductIdFromUrl and product key helpers", () => {
  const url =
    "https://www.microcenter.com/product/688526/corsair-vengeance-rgb-32gb-ddr5?storeid=181";
  assert.equal(extractMicroCenterProductIdFromUrl(url), "688526");
  assert.equal(buildMicroCenterProductKey("688526"), "microcenter:sku:688526");

  const identity = assessMicroCenterProductIdentity({ productId: "688526", url });
  assert.equal(identity.confidence, "high");
});

test("buildMicroCenterProductUrl appends storeid", () => {
  assert.match(
    buildMicroCenterProductUrl({ productId: "688526", slug: "corsair-vengeance", storeId: "181" }),
    /storeid=181/
  );
});

test("parseProductsFromEmbeddedAnalytics extracts id, title, price, brand, category", () => {
  const products = parseProductsFromEmbeddedAnalytics(EMBEDDED_FIXTURE);
  assert.equal(products.length, 2);
  assert.equal(products[0].productId, "688526");
  assert.equal(products[0].price, 92.99);
  assert.equal(products[0].brand, "Corsair");
  assert.equal(products[1].title.includes("RTX 5070 Ti"), true);
});

test("parseProductsFromSearchHtml merges embedded analytics and card prices", () => {
  const products = parseProductsFromSearchHtml(`${EMBEDDED_FIXTURE}\n${HTML_CARD_FIXTURE}`);
  const cardProduct = products.find((product) => product.productId === "689349");
  assert.equal(cardProduct.price, 119.99);
  assert.equal(products.length >= 3, true);
});

test("extractMicroCenterPaginationFromHtml reads page links and totals", () => {
  const pagination = extractMicroCenterPaginationFromHtml(
    HTML_CARD_FIXTURE,
    "https://www.microcenter.com/search/search_results.aspx?N=4294966965&storeid=181"
  );

  assert.equal(pagination.totalItems, 97);
  assert.equal(pagination.nextPage, 2);
  assert.match(pagination.nextPageUrl, /page=2/);
});

test("parseInventoryFromHtml reads inventoryCnt and storeName", () => {
  const inventory = parseInventoryFromHtml(HTML_CARD_FIXTURE);
  assert.equal(inventory.inventoryTexts[0], "25+ IN STOCK");
  assert.equal(inventory.storeNames[0], "Denver");
});

test("describeUrlFilters parses facet params", () => {
  const filters = describeUrlFilters(
    "https://www.microcenter.com/search/search_results.aspx?N=4294966965+4294815592&Ntt=RTX+5070+Ti&storeid=181"
  );
  assert.equal(filters.hasDesktopMemory, true);
  assert.equal(filters.hasDdr5, true);
  assert.equal(filters.storeId, "181");
});

test("classifyMicroCenterListingCategory distinguishes GPU, memory, and prebuilt", () => {
  assert.equal(
    classifyMicroCenterListingCategory({
      title: "MSI NVIDIA GeForce RTX 5070 Ti 16GB Graphics Card",
      category: "Graphics Cards|123",
    }),
    "standalone_gpu"
  );
  assert.equal(
    classifyMicroCenterListingCategory({
      title: "CyberPowerPC Gaming Desktop RTX 5070 Ti",
      category: "Desktop Computers|1",
    }),
    "prebuilt"
  );
  assert.equal(
    classifyMicroCenterListingCategory({
      title: "Corsair Vengeance 32GB DDR5 Desktop Memory",
      category: "Desktop Memory/RAM|491",
    }),
    "memory"
  );
});

test("classifyMicroCenterListingCondition flags open box and refurbished", () => {
  assert.equal(classifyMicroCenterListingCondition("RTX 5070 Ti Open Box").openBox, true);
  assert.equal(classifyMicroCenterListingCondition("Refurbished GPU").refurbished, true);
});

test("detectMicroCenterBlockPage flags Cloudflare and HTTP 403", () => {
  const block = detectMicroCenterBlockPage({
    bodyText: "Just a moment...",
    title: "Just a moment...",
    html: "",
    httpStatus: 403,
  });

  assert.equal(block.blocked, true);
  assert.equal(block.reasons.includes("cloudflare_challenge"), true);
  assert.equal(block.reasons.includes("http_403"), true);
});

test("inspectStoreSelectionState documents cookie and URL mechanisms", () => {
  const state = inspectStoreSelectionState({
    cookies: [
      { name: "storeSelected", value: "181" },
      { name: "myStore", value: "true" },
    ],
    storage: { local: [], session: [] },
    url: "https://www.microcenter.com/search/search_results.aspx?storeid=181",
    bodyText: "Denver Store",
  });

  assert.equal(state.cookieStoreSelected, "181");
  assert.equal(state.mechanisms.cookieDriven, true);
  assert.equal(state.mechanisms.urlDriven, true);
  assert.equal(state.storeMentionInBody, true);
});

test("summarizeMicroCenterRecon reports price coverage and categories", () => {
  const summary = summarizeMicroCenterRecon({
    products: parseProductsFromSearchHtml(`${EMBEDDED_FIXTURE}\n${HTML_CARD_FIXTURE}`),
    pagination: extractMicroCenterPaginationFromHtml(HTML_CARD_FIXTURE),
    filters: describeUrlFilters(
      "https://www.microcenter.com/search/search_results.aspx?Ntt=RTX+5070+Ti&storeid=181"
    ),
    block: { blocked: false, reasons: [] },
    storeTopology: {
      cookieStoreSelected: "181",
      targetStoreId: "181",
    },
  });

  assert.equal(summary.productCount >= 3, true);
  assert.equal(summary.priceCoverage > 0, true);
  assert.equal(summary.standaloneGpuCount, 1);
});

test("mergeMicroCenterProducts prefers embedded title with card price", () => {
  const merged = mergeMicroCenterProducts(
    [{ productId: "688526", price: null, title: null, source: "html_link" }],
    [{ productId: "688526", price: 92.99, title: "Corsair RAM", source: "embedded_analytics" }]
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].price, 92.99);
  assert.equal(merged[0].title, "Corsair RAM");
});

test("parseMicroCenterPrice parses currency strings", () => {
  assert.equal(parseMicroCenterPrice("$1,199.99"), 1199.99);
});

test("estimateProductionReadiness scores blocked pages low", () => {
  const readiness = estimateProductionReadiness(
    {
      productCount: 0,
      priceCoverage: 0,
      highConfidenceIdentityCount: 0,
      standaloneGpuCount: 0,
      block: { blocked: true, reasons: ["cloudflare_challenge"] },
      storeTopology: { cookieStoreSelected: "181" },
      pagination: {},
    },
    { headlessWorks: false, headedWorks: false }
  );

  assert.equal(readiness.recommendation, "NOT SUITABLE");
  assert.equal(readiness.score < 40, true);
});
