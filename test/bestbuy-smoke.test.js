const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  assessBestBuyProductIdentity,
  buildBestBuyProductKey,
  buildBestBuyProductPageUrl,
  buildBestBuySearchPageUrl,
  buildBestBuySuggestFragmentUrl,
  buildBestBuyEnrichmentRow,
  classifyBestBuyEnrichmentError,
  classifyBestBuyListingCategory,
  classifyBestBuyListingCondition,
  classifyBestBuyNetworkResponse,
  detectBestBuyBlockPage,
  detectBestBuyProductPageBlock,
  extractBestBuyPaginationFromHtml,
  extractBestBuyPriceFromNode,
  extractBestBuySkuFromUrl,
  mergeBestBuyPriceSources,
  normalizeBestBuyUrl,
  parseBestBuyNetworkResponse,
  parseBestBuyPdpNetworkResponse,
  parseBestBuyPrice,
  parseProductPageFromApolloSsr,
  parseProductsFromApolloSsr,
  parseProductsFromEmbeddedJson,
  parseProductsFromHtmlLinks,
  parseProductsFromSuggestProductsFragment,
  preferJsonProductsOverDom,
  selectStandaloneGpusForEnrichment,
  summarizeBestBuyPriceEnrichment,
  summarizeBestBuyRecon,
} = require("../src/bestbuy/recon");

const APOLLO_FIXTURE = `
(window[Symbol.for("ApolloSSRDataTransport")] ??= []).push({"rehydrate":{"data":{
  "search":{"documents":[
    {"__typename":"SearchProduct","product":{
      "skuId":"6676835",
      "whatItIs":["Graphics Card"],
      "condition":{"type":"new"},
      "openBoxCondition":null,
      "name":{"short":"MSI - NVIDIA GeForce RTX 5070 Ti 16GB GDDR7 VENTUS 3X PZ OC Edition PCI Express 5.0 SFF-Ready Graphics Card - Black"},
      "url":{"skuSpecificUrl":"https://www.bestbuy.com/product/msi-5070-ti/sku/6676835"}
    }},
    {"__typename":"SearchProduct","product":{
      "skuId":"6620176",
      "whatItIs":["Desktop Computer Tower"],
      "condition":{"type":"new"},
      "name":{"short":"Andromeda Insights - AI 50 Elite Pro V3 Gaming PC RTX 5070 Ti 16GB"},
      "url":{"skuSpecificUrl":"https://www.bestbuy.com/product/gaming-pc/sku/6620176"}
    }},
    {"__typename":"ItemPrice","skuId":"6676835","customerPrice":979.99,"openBoxCondition":null},
    {"__typename":"ItemPrice","skuId":"6620176","customerPrice":2499.99,"openBoxCondition":null}
  ]}
}}});
`;

const SUGGEST_FRAGMENT = {
  count: 2,
  products: [
    {
      skuid: "6676835",
      skushortlabel: "MSI - NVIDIA GeForce RTX 5070 Ti 16GB GDDR7 VENTUS 3X PZ OC Edition PCI Express 5.0 SFF-Ready Graphics Card - Black",
      pdpUrl:
        "/product/msi-nvidia-geforce-rtx-5070-ti-16gb-gddr7-ventus-3x-pz-oc-edition-pci-express-5-0-sff-ready-graphics-card-black/J3P7TXTXSZ",
    },
    {
      skuid: "6620176",
      skushortlabel: "Andromeda Insights - AI 50 Elite Pro V3 Gaming PC RTX 5070 Ti 16GB",
      pdpUrl: "/product/andromeda-gaming-pc/J3P7TXHTJJ",
    },
  ],
};

test("extractBestBuySkuFromUrl reads SKU from canonical product URLs", () => {
  assert.equal(
    extractBestBuySkuFromUrl(
      "https://www.bestbuy.com/site/nvidia-geforce-rtx-5070-ti-16gb-gddr7-graphics-card/6614151.p"
    ),
    "6614151"
  );
  assert.equal(
    extractBestBuySkuFromUrl(
      "https://www.bestbuy.com/product/msi-5070-ti/sku/6676835"
    ),
    "6676835"
  );
  assert.equal(extractBestBuySkuFromUrl("https://www.bestbuy.com/site/searchpage.jsp"), null);
});

test("normalizeBestBuyUrl strips query params and preserves SKU slug", () => {
  assert.equal(
    normalizeBestBuyUrl(
      "https://www.bestbuy.com/site/nvidia-geforce-rtx-5070-ti-16gb-gddr7-graphics-card/6614151.p?skuId=6614151"
    ),
    "https://www.bestbuy.com/site/nvidia-geforce-rtx-5070-ti-16gb-gddr7-graphics-card/6614151.p"
  );
  assert.equal(
    normalizeBestBuyUrl(
      "https://www.bestbuy.com/product/msi-5070-ti/sku/6676835?skuId=6676835"
    ),
    "https://www.bestbuy.com/product/msi-5070-ti/sku/6676835"
  );
  assert.equal(
    buildBestBuyProductPageUrl({
      sku: "6676835",
      url: "https://www.bestbuy.com/site/product/6676835.p",
    }),
    "https://www.bestbuy.com/site/product/6676835.p"
  );
  assert.doesNotMatch(
    buildBestBuyProductPageUrl({
      sku: "6676835",
      relativePdp:
        "/product/msi-nvidia-geforce-rtx-5070-ti-16gb-gddr7-ventus-3x-pz-oc-edition-pci-express-5-0-sff-ready-graphics-card-black/J3P7TXTXSZ",
    }),
    /\/product\/product\//
  );
});

test("buildBestBuyProductKey and identity assessment prefer SKU", () => {
  const identity = assessBestBuyProductIdentity({
    sku: "6614151",
    url: "https://www.bestbuy.com/site/nvidia-geforce-rtx-5070-ti-16gb-gddr7-graphics-card/6614151.p",
  });

  assert.equal(buildBestBuyProductKey("6614151"), "bestbuy:sku:6614151");
  assert.equal(identity.productKey, "bestbuy:sku:6614151");
  assert.equal(identity.confidence, "high");
});

test("detectBestBuyBlockPage flags common challenge and error pages", () => {
  assert.equal(
    detectBestBuyBlockPage({
      bodyText: "Access Denied",
      title: "Access Denied",
    }).blocked,
    true
  );

  assert.equal(
    detectBestBuyBlockPage({
      bodyText: "Please verify you are human",
      title: "Security Check",
    }).reasons.includes("captcha"),
    true
  );

  assert.equal(
    detectBestBuyBlockPage({
      bodyText: "Something went wrong. Please try again later.",
      title: "Best Buy",
    }).reasons.includes("something_went_wrong"),
    true
  );

  assert.equal(
    detectBestBuyBlockPage({
      bodyText: "NVIDIA GeForce RTX 5070 Ti",
      title: "RTX 5070 Ti - Best Buy",
      httpStatus: 200,
    }).blocked,
    false
  );
});

test("parseBestBuyPrice and extractBestBuyPriceFromNode handle common price shapes", () => {
  assert.equal(parseBestBuyPrice("$1,199.99"), 1199.99);
  assert.equal(parseBestBuyPrice("Your price $949.99 Save $50"), 949.99);
  assert.equal(parseBestBuyPrice("Was $1,299.99"), 1299.99);
  assert.equal(
    extractBestBuyPriceFromNode({
      __typename: "ItemPrice",
      skuId: "6676835",
      customerPrice: 979.99,
    }),
    979.99
  );
});

test("classifyBestBuyListingCondition detects open-box and marketplace listings", () => {
  const openBox = classifyBestBuyListingCondition(
    "NVIDIA RTX 5070 Ti - Open-Box"
  );
  assert.equal(openBox.openBox, true);
  assert.equal(openBox.isAlternateCondition, true);

  const marketplace = classifyBestBuyListingCondition(
    "RTX 5070 Ti",
    "Sold by Marketplace seller"
  );
  assert.equal(marketplace.marketplace, true);
});

test("classifyBestBuyListingCategory separates GPUs, prebuilts, and accessories", () => {
  assert.equal(
    classifyBestBuyListingCategory({
      title: "MSI - NVIDIA GeForce RTX 5070 Ti 16GB GDDR7 VENTUS 3X PZ OC Edition",
      whatItIs: ["Graphics Card"],
    }),
    "standalone_gpu"
  );

  assert.equal(
    classifyBestBuyListingCategory({
      title: "Andromeda Insights - AI 50 Elite Pro V3 Gaming PC RTX 5070 Ti 16GB",
      whatItIs: ["Desktop Computer Tower"],
    }),
    "prebuilt"
  );

  assert.equal(
    classifyBestBuyListingCategory({
      title: "PCIe Riser Cable for GPU",
      whatItIs: ["Computer Accessory"],
    }),
    "accessory"
  );
});

test("parseProductsFromApolloSsr extracts skuId, title, price, and category", () => {
  const products = parseProductsFromApolloSsr(APOLLO_FIXTURE);
  assert.equal(products.length, 2);

  const gpu = products.find((product) => product.sku === "6676835");
  assert.equal(gpu.title?.includes("RTX 5070 Ti"), true);
  assert.equal(gpu.price, 979.99);
  assert.equal(gpu.whatItIs[0], "Graphics Card");

  const prebuilt = products.find((product) => product.sku === "6620176");
  assert.equal(prebuilt.price, 2499.99);
  assert.equal(prebuilt.whatItIs[0], "Desktop Computer Tower");
});

test("parseProductsFromSuggestProductsFragment and network parser handle XHR payloads", () => {
  const fragmentProducts = parseProductsFromSuggestProductsFragment(SUGGEST_FRAGMENT);
  assert.equal(fragmentProducts.length, 2);
  assert.equal(fragmentProducts[0].sku, "6676835");
  assert.match(fragmentProducts[0].url, /\/product\//);

  assert.equal(
    classifyBestBuyNetworkResponse(
      "https://www.bestbuy.com/suggest/v1/fragment/products/www?skuids=6676835"
    ),
    "suggest_products_fragment"
  );

  const parsed = parseBestBuyNetworkResponse(
    "https://www.bestbuy.com/suggest/v1/fragment/products/www?skuids=6676835",
    SUGGEST_FRAGMENT
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].responseKind, "suggest_products_fragment");
  assert.equal(parsed[0].title?.includes("RTX 5070 Ti"), true);
});

test("parseProductsFromHtmlLinks extracts SKU URLs from search HTML", () => {
  const html = `
    <a href="/site/nvidia-geforce-rtx-5070-ti-16gb-gddr7-graphics-card/6614151.p?skuId=6614151">
      RTX 5070 Ti
    </a>
  `;

  const products = parseProductsFromHtmlLinks(html);
  assert.equal(products.length, 1);
  assert.equal(products[0].sku, "6614151");
  assert.match(products[0].url, /6614151/);
});

test("parseProductsFromEmbeddedJson falls back to regex when Apollo marker is absent", () => {
  const html = `
    "skuId":"6614151","names":{"short":"NVIDIA GeForce RTX 5070 Ti"},"customerPrice":1199.99
    "skuId":"6614999","names":{"short":"Another GPU"},"customerPrice":999.99
  `;

  const products = parseProductsFromEmbeddedJson(html);
  assert.equal(products.length, 2);
  assert.equal(products[0].sku, "6614151");
  assert.equal(products[0].title, "NVIDIA GeForce RTX 5070 Ti");
  assert.equal(products[0].price, 1199.99);
});

test("preferJsonProductsOverDom keeps JSON/XHR prices over DOM text", () => {
  const merged = preferJsonProductsOverDom(
    [
      {
        sku: "6676835",
        title: "GPU",
        price: 979.99,
        source: "apollo_ssr",
      },
    ],
    [
      {
        sku: "6676835",
        title: "GPU from DOM",
        price: 1,
        source: "dom:link_fallback",
      },
    ]
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].price, 979.99);
  assert.match(merged[0].source, /apollo_ssr/);
});

test("buildBestBuySearchPageUrl and pagination helpers handle cp param", () => {
  const base = "https://www.bestbuy.com/site/searchpage.jsp?st=RTX+5070+Ti";
  assert.equal(
    buildBestBuySearchPageUrl(base, 1),
    "https://www.bestbuy.com/site/searchpage.jsp?st=RTX+5070+Ti"
  );
  assert.equal(
    buildBestBuySearchPageUrl(base, 2),
    "https://www.bestbuy.com/site/searchpage.jsp?st=RTX+5070+Ti&cp=2"
  );

  const html = `<a class="sku-list-page-next" href="/site/searchpage.jsp?cp=2&amp;id=pcat17071&amp;st=RTX+5070+Ti">Next</a>`;
  const pagination = extractBestBuyPaginationFromHtml(html, base);
  assert.equal(pagination.currentPage, 1);
  assert.equal(pagination.pageParam, "cp");
  assert.match(pagination.nextPageUrl, /cp=2/);
  assert.doesNotMatch(pagination.nextPageUrl, /&amp;/);
  assert.equal(pagination.hasNextLink, true);
});

test("summarizeBestBuyRecon reports DOM vs JSON counts and listing categories", () => {
  const summary = summarizeBestBuyRecon({
    domProducts: [
      { sku: "6676835", title: "GPU DOM", price: 1, source: "dom:link_fallback" },
      { sku: "6620176", title: "PC DOM", price: 2, source: "dom:link_fallback" },
    ],
    jsonProducts: parseProductsFromApolloSsr(APOLLO_FIXTURE),
    networkResponses: [],
  });

  assert.equal(summary.domCount, 2);
  assert.equal(summary.jsonCount, 2);
  assert.equal(summary.mergedCount, 2);
  assert.equal(summary.withSku, 2);
  assert.equal(summary.withPrice, 2);
  assert.equal(summary.withTitle, 2);
  assert.equal(summary.standaloneGpuCount, 1);
  assert.equal(summary.prebuiltCount, 1);
});

const PDP_APOLLO_FIXTURE = `
(window[Symbol.for("ApolloSSRDataTransport")] ??= []).push({"rehydrate":{"data":{
  "pdp":{
    "__typename":"Product",
    "skuId":"6676835",
    "whatItIs":["Graphics Card"],
    "condition":{"type":"new"},
    "openBoxCondition":null,
    "name":{"short":"MSI - NVIDIA GeForce RTX 5070 Ti 16GB GDDR7 VENTUS 3X PZ OC Edition PCI Express 5.0 SFF-Ready Graphics Card - Black"},
    "price":{"__typename":"ItemPrice","skuId":"6676835","customerPrice":979.99,"openBoxCondition":null}
  }
}}});
`;

test("parseProductPageFromApolloSsr extracts PDP price and metadata", () => {
  const parsed = parseProductPageFromApolloSsr(PDP_APOLLO_FIXTURE, "6676835");
  assert.equal(parsed.price, 979.99);
  assert.match(parsed.title, /RTX 5070 Ti/);
  assert.equal(parsed.whatItIs[0], "Graphics Card");
});

test("parseBestBuyPdpNetworkResponse reads ItemPrice payloads", () => {
  const parsed = parseBestBuyPdpNetworkResponse(
    "https://fel-api.prod.browse.bestbuy.com/pricing",
    {
      nested: {
        __typename: "ItemPrice",
        skuId: "6676835",
        customerPrice: 979.99,
        openBoxCondition: null,
      },
    },
    "6676835"
  );

  assert.equal(parsed.price, 979.99);
  assert.equal(parsed.source, "api");
});

test("mergeBestBuyPriceSources prefers PDP/API over search SSR", () => {
  assert.deepEqual(
    mergeBestBuyPriceSources({
      search_ssr: 999.99,
      pdp_ssr: 979.99,
      pdp_xhr: null,
      api: null,
    }),
    { price: 979.99, priceSource: "pdp_ssr" }
  );

  assert.deepEqual(
    mergeBestBuyPriceSources({
      search_ssr: 999.99,
      pdp_ssr: 979.99,
      pdp_xhr: 969.99,
      api: 959.99,
    }),
    { price: 959.99, priceSource: "api" }
  );
});

test("detectBestBuyProductPageBlock flags missing product pages", () => {
  const block = detectBestBuyProductPageBlock({
    bodyText: "Product Not Found",
    title: "Best Buy",
    html: "",
    httpStatus: 404,
  });

  assert.equal(block.blocked, true);
  assert.equal(block.reasons.includes("product_not_found"), true);
});

test("buildBestBuyEnrichmentRow and summarizeBestBuyPriceEnrichment report coverage", () => {
  const rows = [
    buildBestBuyEnrichmentRow(
      {
        sku: "6676835",
        title: "GPU A",
        price: null,
        url: "https://www.bestbuy.com/product/msi-5070-ti/sku/6676835",
        whatItIs: ["Graphics Card"],
        listingCategory: "standalone_gpu",
      },
      { pdpSsrPrice: 979.99 }
    ),
    buildBestBuyEnrichmentRow(
      {
        sku: "6631085",
        title: "GPU B",
        price: 1049.99,
        url: "https://www.bestbuy.com/product/msi-trio/sku/6631085",
        whatItIs: ["Graphics Card"],
        listingCategory: "standalone_gpu",
      },
      {}
    ),
  ];

  const summary = summarizeBestBuyPriceEnrichment(rows, 5000);
  assert.equal(summary.standaloneGpuCount, 2);
  assert.equal(summary.finalPriceCoverage, 1);
  assert.equal(summary.productionReady, true);
});

test("buildBestBuySuggestFragmentUrl batches sku ids", () => {
  assert.equal(
    buildBestBuySuggestFragmentUrl(["6676835", "6631085", "6676835"]),
    "https://www.bestbuy.com/suggest/v1/fragment/products/www?skuids=6676835,6631085"
  );
});

test("classifyBestBuyEnrichmentError flags HTTP2 and timeout as blocked", () => {
  assert.deepEqual(
    classifyBestBuyEnrichmentError("page.goto: net::ERR_HTTP2_PROTOCOL_ERROR"),
    { code: "pdp_http2_error", blocked: true }
  );
  assert.deepEqual(classifyBestBuyEnrichmentError("Timeout 45000ms exceeded"), {
    code: "pdp_timeout",
    blocked: true,
  });
});

test("selectStandaloneGpusForEnrichment prioritizes SKUs missing search price", () => {
  const selected = selectStandaloneGpusForEnrichment(
    [
      {
        sku: "6676835",
        title: "Priced GPU",
        price: 979.99,
        whatItIs: ["Graphics Card"],
      },
      {
        sku: "6620367",
        title: "Missing price GPU",
        price: null,
        whatItIs: ["Graphics Card"],
      },
      {
        sku: "6614743",
        title: "Another missing price GPU",
        price: null,
        whatItIs: ["Graphics Card"],
      },
    ],
    2
  );

  assert.deepEqual(
    selected.map((product) => product.sku),
    ["6614743", "6620367"]
  );
});
