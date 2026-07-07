const { parsePrice } = require("../price");

const MICROCENTER_HOST = "www.microcenter.com";
const MICROCENTER_BASE_URL = `https://${MICROCENTER_HOST}`;
const DEFAULT_STORE_ID = "181";
const DEFAULT_SEARCH_QUERY = "RTX 5070 Ti";
const PRODUCT_ID_IN_URL_PATTERN = /\/product\/(\d+)\//i;

const STORE_NAMES = {
  "181": "Denver, CO",
  "195": "Santa Clara, CA",
  "101": "Tustin, CA",
  "029": "Paterson, NJ",
};

const FACETS = {
  desktopMemory: "4294966965",
  ddr5: "4294815592",
  ddr4: "4294818366",
  crucialBrand: "4294821695",
  graphicsCards: "4294966937",
};

const BLOCK_PATTERNS = [
  { code: "cloudflare_challenge", pattern: /just a moment|performing security verification|cloudflare|ray id:/i },
  { code: "captcha", pattern: /verify you are human|i'?m not a robot|captcha/i },
  { code: "access_denied", pattern: /access denied|forbidden|403 forbidden/i },
  { code: "bot_protection", pattern: /unusual traffic|automated access|bot detection/i },
  { code: "rate_limited", pattern: /too many requests|rate limit|slow down/i },
];

const CONDITION_PATTERNS = {
  openBox: /\bopen[-\s]?box\b/i,
  refurbished: /\brefurb(?:ished)?\b/i,
};

function buildMicroCenterStoreCookies(storeId = DEFAULT_STORE_ID) {
  return [
    {
      name: "storeSelected",
      value: String(storeId),
      domain: ".microcenter.com",
      path: "/",
    },
    {
      name: "myStore",
      value: "true",
      domain: ".microcenter.com",
      path: "/",
    },
  ];
}

function buildMicroCenterSearchUrl({
  query = DEFAULT_SEARCH_QUERY,
  storeId = DEFAULT_STORE_ID,
  page = 1,
  rpp = 24,
  facets = [],
  sortby = null,
} = {}) {
  const parsed = new URL(`${MICROCENTER_BASE_URL}/search/search_results.aspx`);
  parsed.searchParams.set("Ntt", query);
  parsed.searchParams.set("N", facets.length ? facets.join("+") : "0");
  parsed.searchParams.set("NTK", "all");
  parsed.searchParams.set("storeid", String(storeId));
  parsed.searchParams.set("rpp", String(rpp));
  if (sortby) {
    parsed.searchParams.set("sortby", sortby);
  }
  if (page > 1) {
    parsed.searchParams.set("page", String(page));
  }
  return parsed.toString();
}

function buildMicroCenterCategoryUrl(categoryPath, { storeId = DEFAULT_STORE_ID } = {}) {
  const parsed = new URL(`${MICROCENTER_BASE_URL}${categoryPath.startsWith("/") ? categoryPath : `/${categoryPath}`}`);
  parsed.searchParams.set("storeid", String(storeId));
  return parsed.toString();
}

function buildMicroCenterProductUrl({ productId, slug = null, storeId = DEFAULT_STORE_ID } = {}) {
  if (!productId) {
    return null;
  }

  const path = slug
    ? `/product/${productId}/${slug}`
    : `/product/${productId}/product`;
  const parsed = new URL(`${MICROCENTER_BASE_URL}${path}`);
  parsed.searchParams.set("storeid", String(storeId));
  return parsed.toString();
}

function extractMicroCenterProductIdFromUrl(url) {
  if (!url) {
    return null;
  }

  const match = String(url).match(PRODUCT_ID_IN_URL_PATTERN);
  return match ? match[1] : null;
}

function buildMicroCenterProductKey(productId) {
  if (!productId) {
    return null;
  }

  return `microcenter:sku:${String(productId).trim()}`;
}

function assessMicroCenterProductIdentity({ productId, url }) {
  const idFromUrl = extractMicroCenterProductIdFromUrl(url);
  const resolvedId = productId ?? idFromUrl;

  if (!resolvedId) {
    return {
      productId: null,
      productKey: null,
      confidence: "none",
      reason: "No product id found in URL or payload",
    };
  }

  if (productId && idFromUrl && String(productId) !== String(idFromUrl)) {
    return {
      productId: resolvedId,
      productKey: buildMicroCenterProductKey(resolvedId),
      confidence: "low",
      reason: "Product id mismatch between payload and URL",
    };
  }

  if (idFromUrl) {
    return {
      productId: resolvedId,
      productKey: buildMicroCenterProductKey(resolvedId),
      confidence: "high",
      reason: "Numeric product id present in canonical /product/{id}/ URL",
    };
  }

  return {
    productId: resolvedId,
    productKey: buildMicroCenterProductKey(resolvedId),
    confidence: "medium",
    reason: "Product id present in payload only",
  };
}

function detectMicroCenterBlockPage({ bodyText = "", title = "", html = "", httpStatus = null } = {}) {
  const haystack = `${title}\n${bodyText}\n${html}`;
  const reasons = [];

  for (const entry of BLOCK_PATTERNS) {
    if (entry.pattern.test(haystack)) {
      reasons.push(entry.code);
    }
  }

  if (httpStatus === 403) {
    reasons.push("http_403");
  }

  return {
    blocked: reasons.length > 0,
    reasons: [...new Set(reasons)],
  };
}

function parseMicroCenterPrice(value) {
  if (value == null || value === "") {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  return parsePrice(String(value));
}

function parseProductsFromEmbeddedAnalytics(html) {
  const products = [];
  const seen = new Set();
  const pattern =
    /\{\s*'name':\s*'((?:\\'|[^'])*)',\s*'id':\s*'(\d+)',\s*'price':\s*'([\d,\.]+)'(?:,\s*'brand':\s*'((?:\\'|[^'])*)')?(?:,\s*'category':\s*'((?:\\'|[^'])*)')?/g;

  for (const match of html.matchAll(pattern)) {
    const productId = match[2];
    if (seen.has(productId)) {
      continue;
    }

    seen.add(productId);
    products.push({
      productId,
      title: match[1].replace(/\\'/g, "'"),
      price: parseMicroCenterPrice(match[3]),
      brand: match[4]?.replace(/\\'/g, "'") ?? null,
      category: match[5]?.replace(/\\'/g, "'") ?? null,
      source: "embedded_analytics",
    });
  }

  return products;
}

function parseProductsFromHtmlCards(html) {
  const products = [];
  const seen = new Set();

  const cardPattern =
    /href="(\/product\/(\d+)\/[^"]+)"[\s\S]{0,1800}?SKU:\s*(\d+)[\s\S]{0,800}?Our price\$([\d,]+(?:\.\d{2})?)/gi;

  for (const match of html.matchAll(cardPattern)) {
    const productId = match[2];
    if (seen.has(productId)) {
      continue;
    }

    seen.add(productId);
    products.push({
      productId,
      title: null,
      price: parseMicroCenterPrice(match[4]),
      url: `${MICROCENTER_BASE_URL}${match[1]}`,
      source: "html_card",
    });
  }

  const linkPattern = /href="(\/product\/(\d+)\/[^"]+)"/gi;
  for (const match of html.matchAll(linkPattern)) {
    const productId = match[2];
    if (seen.has(productId)) {
      continue;
    }

    seen.add(productId);
    products.push({
      productId,
      title: null,
      price: null,
      url: `${MICROCENTER_BASE_URL}${match[1]}`,
      source: "html_link",
    });
  }

  return products;
}

function mergeMicroCenterProducts(primary, secondary) {
  const byId = new Map();

  for (const rawProduct of [...primary, ...secondary]) {
    const productId = rawProduct.productId ? String(rawProduct.productId) : null;
    if (!productId) {
      continue;
    }

    const existing = byId.get(productId);
    const merged = {
      productId,
      title: rawProduct.title ?? existing?.title ?? null,
      price: rawProduct.price ?? existing?.price ?? null,
      brand: rawProduct.brand ?? existing?.brand ?? null,
      category: rawProduct.category ?? existing?.category ?? null,
      url:
        rawProduct.url ??
        existing?.url ??
        buildMicroCenterProductUrl({ productId, storeId: rawProduct.storeId ?? existing?.storeId }),
      inventoryText: rawProduct.inventoryText ?? existing?.inventoryText ?? null,
      inventoryCount: rawProduct.inventoryCount ?? existing?.inventoryCount ?? null,
      source: [existing?.source, rawProduct.source].filter(Boolean).join("+") || rawProduct.source,
    };

    byId.set(productId, merged);
  }

  return [...byId.values()];
}

function parseProductsFromSearchHtml(html) {
  const embedded = parseProductsFromEmbeddedAnalytics(html);
  const cards = parseProductsFromHtmlCards(html);
  return mergeMicroCenterProducts(cards, embedded);
}

function parseInventoryFromHtml(html) {
  const inventoryMatches = [...html.matchAll(/class="inventoryCnt">([^<]+)/gi)].map(
    (match) => match[1].trim()
  );
  const storeMatches = [...html.matchAll(/class="storeName">([^<]+)/gi)].map((match) =>
    match[1].trim()
  );

  return {
    inventoryTexts: inventoryMatches,
    storeNames: storeMatches,
    inventoryCountNodes: inventoryMatches.length,
  };
}

function extractMicroCenterPaginationFromHtml(html, baseUrl = MICROCENTER_BASE_URL) {
  const parsedBase = new URL(baseUrl, MICROCENTER_BASE_URL);
  const currentPage = Number(parsedBase.searchParams.get("page")) || 1;
  const rangeMatch = html.match(/(\d+)\s*-\s*(\d+)\s+of\s+([\d,]+)\s+items?/i);
  const nextMatch = html.match(/search_results\.aspx[^"']*(?:&amp;|&)page=(\d+)/i);

  return {
    currentPage,
    pageParam: "page",
    resultStart: rangeMatch ? Number(rangeMatch[1]) : null,
    resultEnd: rangeMatch ? Number(rangeMatch[2]) : null,
    totalItems: rangeMatch ? Number(rangeMatch[3].replace(/,/g, "")) : null,
    nextPage: nextMatch ? Number(nextMatch[1]) : null,
    nextPageUrl: nextMatch
      ? (() => {
          const next = new URL(parsedBase.toString());
          next.searchParams.set("page", nextMatch[1]);
          return next.toString();
        })()
      : null,
    hasNextLink: Boolean(nextMatch),
  };
}

function describeUrlFilters(url) {
  const parsed = new URL(url, MICROCENTER_BASE_URL);
  const nParam = parsed.searchParams.get("N") || "";
  const facets = nParam.split(/[+ ]+/).map((value) => value.trim()).filter(Boolean);

  return {
    query: parsed.searchParams.get("Ntt") ?? null,
    storeId: parsed.searchParams.get("storeid") ?? null,
    facets,
    sortBy: parsed.searchParams.get("sortby") ?? null,
    rpp: Number(parsed.searchParams.get("rpp")) || null,
    page: Number(parsed.searchParams.get("page")) || 1,
    hasDesktopMemory: facets.includes(FACETS.desktopMemory),
    hasDdr5: facets.includes(FACETS.ddr5),
    hasCrucialBrand: facets.includes(FACETS.crucialBrand),
    categoryLabel: parsed.searchParams.get("cat") || null,
  };
}

function classifyMicroCenterListingCondition(title = "", extraText = "") {
  const haystack = `${title} ${extraText}`;
  return {
    openBox: CONDITION_PATTERNS.openBox.test(haystack),
    refurbished: CONDITION_PATTERNS.refurbished.test(haystack),
    isAlternateCondition:
      CONDITION_PATTERNS.openBox.test(haystack) ||
      CONDITION_PATTERNS.refurbished.test(haystack),
  };
}

function classifyMicroCenterListingCategory({ title = "", category = "", brand = "" } = {}) {
  const haystack = `${title} ${category} ${brand}`.toLowerCase();

  if (CONDITION_PATTERNS.openBox.test(haystack)) {
    return "open_box";
  }

  const looksPrebuilt =
    /\bgaming pc\b|\bdesktop computer\b|\btower pc\b|\ball-in-one\b|\bworkstation pc\b|\bgaming desktop\b/i.test(
      haystack
    );
  const looksAccessory =
    /\b(cable|adapter|bracket|riser|backplate|mounting|screw kit|thermal paste)\b/i.test(
      haystack
    );
  const looksGpu =
    /\bgraphics card\b|\bvideo card\b|\bgeforce rtx\b|\bradeon rx\b|\bworkstation graphics\b/i.test(
      haystack
    ) ||
    /\/graphics|graphics cards/i.test(category);

  if (looksGpu && !looksPrebuilt) {
    return "standalone_gpu";
  }
  if (looksPrebuilt) {
    return "prebuilt";
  }
  if (looksAccessory) {
    return "accessory";
  }
  if (/desktop memory|memory\/ram|ddr5|ddr4/i.test(category)) {
    return "memory";
  }

  return "other";
}

function classifyMicroCenterNetworkResponse(url) {
  if (/search_results\.aspx/i.test(url)) {
    return "search_document";
  }
  if (/quickView\//i.test(url)) {
    return "quick_view";
  }
  if (/\/product\//i.test(url)) {
    return "product_document";
  }
  if (/microcenter\.com/i.test(url)) {
    return "other_microcenter";
  }

  return "other";
}

function parseMicroCenterNetworkResponse(url, payload, html = "") {
  const kind = classifyMicroCenterNetworkResponse(url);

  if (kind === "search_document" || kind === "product_document") {
    return parseProductsFromSearchHtml(html || payload).map((product) => ({
      ...product,
      responseKind: kind,
      responseUrl: url,
    }));
  }

  return [];
}

function inspectStoreSelectionState({
  cookies = [],
  storage = {},
  url = null,
  bodyText = "",
} = {}) {
  const cookieMap = Object.fromEntries(
    cookies.map((cookie) => [cookie.name, cookie.value])
  );
  const urlStoreId = url ? new URL(url, MICROCENTER_BASE_URL).searchParams.get("storeid") : null;
  const storeSelected = cookieMap.storeSelected ?? null;
  const myStore = cookieMap.myStore ?? null;
  const denverMentioned = /denver|parkway/i.test(bodyText);

  return {
    urlStoreId,
    cookieStoreSelected: storeSelected,
    cookieMyStore: myStore,
    localStorageKeys: storage.local ?? [],
    sessionStorageKeys: storage.session ?? [],
    storeMentionInBody: denverMentioned,
    mechanisms: {
      urlDriven: Boolean(urlStoreId),
      cookieDriven: Boolean(storeSelected || myStore),
      storageDriven: Boolean(
        (storage.local ?? []).some((key) => /store/i.test(key)) ||
          (storage.session ?? []).some((key) => /store/i.test(key))
      ),
    },
    persistenceNotes: [
      "storeSelected + myStore cookies are the primary store-selection mechanism",
      "storeid query parameter scopes product/search URLs to a store",
      "Persistent Playwright profile preserves cookies across smoke runs",
      "localStorage/sessionStorage did not expose store keys in recon probes",
    ],
  };
}

function enrichMicroCenterProducts(products = []) {
  return products.map((product) => {
    const identity = assessMicroCenterProductIdentity({
      productId: product.productId,
      url: product.url,
    });
    const listingCategory = classifyMicroCenterListingCategory({
      title: product.title,
      category: product.category,
      brand: product.brand,
    });
    const condition = classifyMicroCenterListingCondition(product.title, product.inventoryText ?? "");

    return {
      ...product,
      identity,
      listingCategory,
      condition,
    };
  });
}

function summarizeMicroCenterStoreTopology(storeState, inventory = {}) {
  return {
    targetStoreId: storeState.cookieStoreSelected ?? storeState.urlStoreId ?? DEFAULT_STORE_ID,
    targetStoreName:
      STORE_NAMES[storeState.cookieStoreSelected ?? storeState.urlStoreId ?? DEFAULT_STORE_ID] ??
      "unknown",
    selectionMechanisms: storeState.mechanisms,
    cookieStoreSelected: storeState.cookieStoreSelected,
    cookieMyStore: storeState.cookieMyStore,
    urlStoreId: storeState.urlStoreId,
    storeMentionInBody: storeState.storeMentionInBody,
    inventoryNodes: inventory.inventoryCountNodes ?? 0,
    inventoryTextsSample: (inventory.inventoryTexts ?? []).slice(0, 3),
    persistenceNotes: storeState.persistenceNotes,
    priceStoreScoped: "list prices appear national; inventory is store-scoped via storeid/cookies",
    inventoryStoreScoped: true,
  };
}

function summarizeMicroCenterRecon({
  products = [],
  networkResponses = [],
  pagination = {},
  filters = {},
  block = {},
  storeTopology = {},
} = {}) {
  const enriched = enrichMicroCenterProducts(products);
  const withPrice = enriched.filter((product) => product.price != null);
  const withTitle = enriched.filter((product) => product.title);
  const withHighConfidence = enriched.filter(
    (product) => product.identity.confidence === "high"
  );

  const listingCounts = enriched.reduce((acc, product) => {
    acc[product.listingCategory] = (acc[product.listingCategory] ?? 0) + 1;
    return acc;
  }, {});

  return {
    productCount: enriched.length,
    pricedCount: withPrice.length,
    titledCount: withTitle.length,
    priceCoverage: enriched.length ? withPrice.length / enriched.length : 0,
    highConfidenceIdentityCount: withHighConfidence.length,
    listingCategoryCounts: listingCounts,
    standaloneGpuCount: listingCounts.standalone_gpu ?? 0,
    pagination,
    filters,
    block,
    storeTopology,
    networkResponses,
    products: enriched,
  };
}

function assessMicroCenterHealthSuitability(summary = {}) {
  const checks = [
    {
      signal: "selector_drift",
      observable: summary.productCount > 0,
      note: "Empty embedded analytics + zero product links indicates listing parser drift",
    },
    {
      signal: "missing_prices",
      observable: summary.priceCoverage != null,
      note: "Track pricedCount/productCount on successful pages",
    },
    {
      signal: "empty_search",
      observable: !summary.block?.blocked,
      note: "Zero products without block/challenge indicates bad query or facet drift",
    },
    {
      signal: "store_selection_failure",
      observable: Boolean(summary.storeTopology?.cookieStoreSelected),
      note: "Missing storeSelected cookie or store mention mismatch indicates store scoping failure",
    },
    {
      signal: "identity_degradation",
      observable: summary.highConfidenceIdentityCount != null,
      note: "Track high-confidence /product/{id}/ URL extraction rate",
    },
  ];

  return {
    checks,
    recommendedMetrics: [
      "productCount",
      "pricedCount",
      "priceCoverage",
      "block.reasons",
      "storeTopology.cookieStoreSelected",
      "pagination.totalItems",
    ],
  };
}

function estimateProductionReadiness(summary = {}, access = {}) {
  let score = 0;

  if (access.headlessWorks || access.headedWorks) score += 20;
  if (!summary.block?.blocked) score += 15;
  if (summary.priceCoverage >= 0.9) score += 20;
  else if (summary.priceCoverage >= 0.5) score += 10;
  if (summary.highConfidenceIdentityCount >= summary.productCount * 0.8) score += 15;
  if (summary.storeTopology?.cookieStoreSelected) score += 10;
  if (summary.pagination?.hasNextLink || summary.pagination?.totalItems) score += 10;
  if (summary.standaloneGpuCount > 0) score += 10;

  let recommendation = "NOT SUITABLE";
  if (score >= 75) {
    recommendation = "READY";
  } else if (score >= 40) {
    recommendation = "NEEDS MORE RECON";
  }

  return {
    score,
    recommendation,
  };
}

module.exports = {
  MICROCENTER_HOST,
  MICROCENTER_BASE_URL,
  DEFAULT_STORE_ID,
  DEFAULT_SEARCH_QUERY,
  STORE_NAMES,
  FACETS,
  PRODUCT_ID_IN_URL_PATTERN,
  buildMicroCenterStoreCookies,
  buildMicroCenterSearchUrl,
  buildMicroCenterCategoryUrl,
  buildMicroCenterProductUrl,
  extractMicroCenterProductIdFromUrl,
  buildMicroCenterProductKey,
  assessMicroCenterProductIdentity,
  detectMicroCenterBlockPage,
  parseMicroCenterPrice,
  parseProductsFromEmbeddedAnalytics,
  parseProductsFromHtmlCards,
  mergeMicroCenterProducts,
  parseProductsFromSearchHtml,
  parseInventoryFromHtml,
  extractMicroCenterPaginationFromHtml,
  describeUrlFilters,
  classifyMicroCenterListingCategory,
  classifyMicroCenterListingCondition,
  classifyMicroCenterNetworkResponse,
  parseMicroCenterNetworkResponse,
  inspectStoreSelectionState,
  enrichMicroCenterProducts,
  summarizeMicroCenterStoreTopology,
  summarizeMicroCenterRecon,
  assessMicroCenterHealthSuitability,
  estimateProductionReadiness,
};
