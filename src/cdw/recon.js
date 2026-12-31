const { parsePrice } = require("../price");

const CDW_HOST = "www.cdw.com";
const CDW_BASE_URL = `https://${CDW_HOST}`;
const DEFAULT_SEARCH_QUERY = "RTX 5070 Ti";

const PRODUCT_ID_IN_URL_PATTERN = /\/product\/[^/]+\/(\d+)(?:\/|$|\?)/i;
const PRODUCT_LINK_PATTERN =
  /href="(\/product\/[^"]+\/(\d+))(?:\?[^"]*)?"/gi;
const SEARCH_RESULT_BLOCK_PATTERN =
  /<div class="search-result coupon-check"[^>]*data-product-code="(\d+)"[\s\S]*?(?=<div class="search-result coupon-check"|$)/gi;
const DATA_EDC_PRICE_PATTERN =
  /data-edc="(\d+)"[^>]*data-price="([\d.]+)"/gi;
const CDW_CODE_PATTERN = /CDW#:\s*(\d+)/i;
const MFG_CODE_PATTERN = /MFG#:\s*([^<|]+)/i;
const TAG_DATA_PATTERN = /window\.cdwTagManagementData\s*=\s*(\{[\s\S]*?\});/i;

const CATEGORIES = {
  videoCards: "/category/computer-accessories/monitors-projectors/video-cards/1872181",
};

const CONDITION_PATTERNS = {
  openBox: /\bopen[-\s]?box\b/i,
  refurbished: /\brefurb(?:ished)?\b/i,
  used: /\bused\b|\bpre-owned\b|\breconditioned\b/i,
};

function buildCdwSearchUrl({ query = DEFAULT_SEARCH_QUERY, page = 1 } = {}) {
  const parsed = new URL(`${CDW_BASE_URL}/search/`);
  parsed.searchParams.set("key", query);
  if (page > 1) {
    parsed.searchParams.set("pcurrent", String(page));
  }
  return parsed.toString();
}

function buildCdwCategoryUrl(categoryPath, { page = 1 } = {}) {
  const parsed = new URL(
    `${CDW_BASE_URL}${categoryPath.startsWith("/") ? categoryPath : `/${categoryPath}`}`
  );
  if (page > 1) {
    parsed.searchParams.set("pcurrent", String(page));
  }
  return parsed.toString();
}

function buildCdwProductUrl({ productId, slug = null } = {}) {
  if (!productId) {
    return null;
  }

  if (slug) {
    return `${CDW_BASE_URL}/product/${slug}/${productId}`;
  }

  return `${CDW_BASE_URL}/product/${productId}`;
}

function normalizeCdwUrl(url, baseUrl = CDW_BASE_URL) {
  if (!url) {
    return null;
  }

  try {
    const parsed = new URL(url, baseUrl);
    if (!/cdw\.com/i.test(parsed.hostname)) {
      return null;
    }

    parsed.hash = "";
    parsed.search = "";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function extractCdwProductIdFromUrl(url) {
  if (!url) {
    return null;
  }

  const match = String(url).match(PRODUCT_ID_IN_URL_PATTERN);
  return match ? match[1] : null;
}

function buildCdwProductKey(productId) {
  if (!productId) {
    return null;
  }

  return `cdw:product:${String(productId).trim()}`;
}

function assessCdwProductIdentity({ productId, url }) {
  const idFromUrl = extractCdwProductIdFromUrl(url);
  const resolvedId = productId ?? idFromUrl;

  if (!resolvedId) {
    return {
      productId: null,
      productKey: null,
      confidence: "none",
      reason: "No CDW product id found in URL or payload",
    };
  }

  if (productId && idFromUrl && String(productId) !== String(idFromUrl)) {
    return {
      productId: resolvedId,
      productKey: buildCdwProductKey(resolvedId),
      confidence: "low",
      reason: "Product id mismatch between payload and URL",
    };
  }

  if (/\/product\//i.test(url ?? "") || /^\d+$/.test(String(resolvedId))) {
    return {
      productId: String(resolvedId),
      productKey: buildCdwProductKey(resolvedId),
      confidence: "high",
      reason: "Canonical /product/{slug}/{id} URL or CDW# code",
    };
  }

  return {
    productId: String(resolvedId),
    productKey: buildCdwProductKey(resolvedId),
    confidence: "medium",
    reason: "Product id present without canonical URL",
  };
}

function detectCdwBlockPage({ bodyText = "", title = "", html = "", httpStatus = null } = {}) {
  const bodyHaystack = `${title}\n${bodyText}`.toLowerCase();
  const reasons = [];
  const informational = [];

  if (/just a moment|performing security verification|access denied|press & hold/i.test(bodyHaystack)) {
    reasons.push("access_denied");
  }
  if (/verify you are human|i'?m not a robot|captcha/i.test(bodyHaystack)) {
    reasons.push("captcha");
  }
  if (/cloudflare|ray id:/i.test(bodyHaystack)) {
    reasons.push("cloudflare_challenge");
  }
  if (/akamai|edgesuite/i.test(html) && reasons.length > 0) {
    informational.push("akamai");
  } else if (/akamai|edgesuite/i.test(html)) {
    informational.push("akamai");
  }

  if (httpStatus === 403 || httpStatus === 429) {
    reasons.push(httpStatus === 429 ? "http_429" : "http_403");
  }

  return {
    blocked: reasons.length > 0,
    reasons: [...new Set(reasons)],
    informational: [...new Set(informational)],
  };
}

function parseCdwPrice(value) {
  if (value == null || value === "") {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  return parsePrice(String(value));
}

function parseCdwTagManagementData(html) {
  const match = html.match(TAG_DATA_PATTERN);
  if (!match) {
    return null;
  }

  try {
    return JSON.parse(match[1].replace(/'/g, '"'));
  } catch {
    return null;
  }
}

function parseProductsFromDataEdcPrices(html) {
  const pricesById = new Map();

  for (const match of html.matchAll(DATA_EDC_PRICE_PATTERN)) {
    pricesById.set(match[1], parseCdwPrice(match[2]));
  }

  return pricesById;
}

function parseProductsFromSearchResultBlocks(html) {
  const products = [];
  const seen = new Set();
  const pricesById = parseProductsFromDataEdcPrices(html);

  for (const match of html.matchAll(SEARCH_RESULT_BLOCK_PATTERN)) {
    const productId = match[1];
    if (seen.has(productId)) {
      continue;
    }

    const block = match[0];
    const linkMatch = block.match(
      /class="search-result-product-url"[^>]*href="([^"]+)"[^>]*>([^<]+)</i
    );
    const url = normalizeCdwUrl(linkMatch?.[1] ?? buildCdwProductUrl({ productId }));
    const title = linkMatch?.[2]?.replace(/\s+/g, " ").trim() ?? null;
    const mfgMatch = block.match(MFG_CODE_PATTERN);
    const slug = url?.split("/product/")[1]?.replace(/\/\d+$/, "") ?? null;

    seen.add(productId);
    products.push({
      productId,
      title,
      price: pricesById.get(productId) ?? null,
      url,
      slug,
      mfgCode: mfgMatch ? mfgMatch[1].trim() : null,
      source: "html_search_result",
    });
  }

  return products;
}

function parseProductsFromHtmlLinks(html) {
  const products = [];
  const seen = new Set();

  for (const match of html.matchAll(PRODUCT_LINK_PATTERN)) {
    const productId = match[2];
    if (seen.has(productId)) {
      continue;
    }

    seen.add(productId);
    products.push({
      productId,
      title: null,
      price: null,
      url: normalizeCdwUrl(match[1]),
      source: "html_product_link",
    });
  }

  return products;
}

function mergeCdwProducts(primary, secondary) {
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
      url: rawProduct.url ?? existing?.url ?? buildCdwProductUrl({ productId, slug: rawProduct.slug ?? existing?.slug }),
      slug: rawProduct.slug ?? existing?.slug ?? null,
      mfgCode: rawProduct.mfgCode ?? existing?.mfgCode ?? null,
      category: rawProduct.category ?? existing?.category ?? null,
      source: [existing?.source, rawProduct.source].filter(Boolean).join("+") || rawProduct.source,
    };

    byId.set(productId, merged);
  }

  return [...byId.values()];
}

function parseProductsFromSearchHtml(html) {
  return mergeCdwProducts(
    parseProductsFromSearchResultBlocks(html),
    parseProductsFromHtmlLinks(html)
  );
}

function extractCdwPaginationFromHtml(html, baseUrl = CDW_BASE_URL) {
  const parsedBase = new URL(baseUrl, CDW_BASE_URL);
  const currentPage = Number(parsedBase.searchParams.get("pcurrent")) || 1;
  const tagData = parseCdwTagManagementData(html);
  const rangeMatch = html.match(/(\d+)\s*-\s*(\d+)\s+of\s+(\d+)/i);
  const nextMatch = html.match(/pcurrent=(\d+)/i);

  return {
    currentPage,
    pageParam: "pcurrent",
    totalResults:
      tagData?.search_results_count != null
        ? Number(tagData.search_results_count)
        : rangeMatch
          ? Number(rangeMatch[3].replace(/,/g, ""))
          : null,
    visibleStart: rangeMatch ? Number(rangeMatch[1]) : null,
    visibleEnd: rangeMatch ? Number(rangeMatch[2]) : null,
    nextPage: nextMatch ? Number(nextMatch[1]) : null,
    nextPageUrl: nextMatch
      ? (() => {
          const next = new URL(parsedBase.toString());
          next.searchParams.set("pcurrent", nextMatch[1]);
          return next.toString();
        })()
      : null,
    hasNextLink: Boolean(nextMatch),
  };
}

function titleMatchesSearchQuery(title = "", searchQuery = "") {
  if (!searchQuery) {
    return true;
  }

  const haystack = String(title).toLowerCase();
  const tokens = String(searchQuery)
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length >= 2);

  return tokens.every((token) => haystack.includes(token));
}

function classifyCdwListingCondition(title = "", extraText = "") {
  const haystack = `${title} ${extraText}`;
  return {
    openBox: CONDITION_PATTERNS.openBox.test(haystack),
    refurbished: CONDITION_PATTERNS.refurbished.test(haystack),
    used: CONDITION_PATTERNS.used.test(haystack),
    isAlternateCondition:
      CONDITION_PATTERNS.openBox.test(haystack) ||
      CONDITION_PATTERNS.refurbished.test(haystack) ||
      CONDITION_PATTERNS.used.test(haystack),
  };
}

function classifyCdwListingCategory({
  title = "",
  category = "",
  searchQuery = null,
} = {}) {
  const haystack = `${title} ${category}`.toLowerCase();

  if (CONDITION_PATTERNS.openBox.test(haystack)) {
    return "open_box";
  }
  if (CONDITION_PATTERNS.used.test(haystack)) {
    return "used";
  }
  if (CONDITION_PATTERNS.refurbished.test(haystack)) {
    return "refurbished";
  }

  const looksPrebuilt =
    /\bgaming pc\b|\bgaming desktop\b|\bdesktop computer\b|\bworkstation pc\b|\btower pc\b/i.test(
      haystack
    );
  const looksAccessory =
    /\b(cable|adapter|bracket|riser|backplate|mounting kit|thermal paste|power supply)\b/i.test(
      haystack
    );
  const looksGpu =
    /\bgraphics card\b|\bvideo card\b|\bgeforce rtx\b|\bradeon rx\b|\bworkstation graphics\b/i.test(
      haystack
    ) || /video cards|graphics cards/i.test(category);

  if (looksGpu && !looksPrebuilt) {
    if (searchQuery && !titleMatchesSearchQuery(title, searchQuery)) {
      return "unrelated_gpu";
    }
    return "standalone_gpu";
  }
  if (looksPrebuilt) {
    return "prebuilt";
  }
  if (looksAccessory) {
    return "accessory";
  }

  return "other";
}

function classifyCdwNetworkResponse(url) {
  if (/\/api\/|\/ecomm\//i.test(url)) {
    return "cdw_api";
  }
  if (/\/search\//i.test(url)) {
    return "search_document";
  }
  if (/\/product\//i.test(url)) {
    return "product_document";
  }
  if (/cdw\.com/i.test(url)) {
    return "other_cdw";
  }

  return "other";
}

function enrichCdwProducts(products = [], { searchQuery = DEFAULT_SEARCH_QUERY } = {}) {
  return products.map((product) => {
    const identity = assessCdwProductIdentity({
      productId: product.productId,
      url: product.url,
    });
    const listingCategory = classifyCdwListingCategory({
      title: product.title,
      category: product.category,
      searchQuery,
    });
    const condition = classifyCdwListingCondition(product.title, product.mfgCode ?? "");

    return {
      ...product,
      identity,
      listingCategory,
      condition,
    };
  });
}

function summarizeCdwAccessPhase({ block = {}, httpStatus = null, finalUrl = null, productCount = 0 } = {}) {
  return {
    headlessWorks: false,
    headedWorks: false,
    searchReachable: !block.blocked && httpStatus === 200,
    akamai: block.informational?.includes("akamai") || block.reasons.includes("http_403"),
    cloudflare: block.reasons.some((reason) => /cloudflare/.test(reason)),
    captcha: block.reasons.some((reason) => /captcha/.test(reason)),
    blocked: block.blocked,
    blockReasons: block.reasons,
    informationalSignals: block.informational ?? [],
    finalUrl,
    httpStatus,
    phasePassed: !block.blocked && httpStatus === 200 && productCount > 0,
  };
}

function summarizeCdwRecon({
  products = [],
  pagination = {},
  block = {},
  access = {},
  networkResponses = [],
  searchQuery = DEFAULT_SEARCH_QUERY,
} = {}) {
  const enriched = enrichCdwProducts(products, { searchQuery });
  const withPrice = enriched.filter((product) => product.price != null);
  const withHighConfidence = enriched.filter(
    (product) => product.identity.confidence === "high"
  );

  const listingCounts = enriched.reduce((acc, product) => {
    acc[product.listingCategory] = (acc[product.listingCategory] ?? 0) + 1;
    return acc;
  }, {});

  const priceSources = enriched.reduce((acc, product) => {
    const source = product.source?.split("+")[0] ?? "unknown";
    acc[source] = (acc[source] ?? 0) + 1;
    return acc;
  }, {});

  return {
    productCount: enriched.length,
    pricedCount: withPrice.length,
    priceCoverage: enriched.length ? withPrice.length / enriched.length : 0,
    highConfidenceIdentityCount: withHighConfidence.length,
    standaloneGpuCount: listingCounts.standalone_gpu ?? 0,
    unrelatedGpuCount: listingCounts.unrelated_gpu ?? 0,
    listingCategoryCounts: listingCounts,
    priceSourceCounts: priceSources,
    pagination,
    block,
    access,
    networkResponses,
    products: enriched,
  };
}

function assessCdwHealthSuitability(summary = {}) {
  return {
    checks: [
      {
        signal: "blocked_pages",
        observable: summary.block != null,
        note: "Detect Akamai/403 challenge pages before parsing",
      },
      {
        signal: "selector_drift",
        observable: summary.productCount > 0,
        note: "Zero parsed search-result blocks after successful page load indicates drift",
      },
      {
        signal: "missing_prices",
        observable: summary.priceCoverage != null,
        note: "Track pricedCount/productCount; CDW prices come from data-edc/data-price",
      },
      {
        signal: "empty_search",
        observable: !summary.block?.blocked,
        note: "Zero products without block page indicates query/filter drift",
      },
      {
        signal: "pagination_failure",
        observable: summary.pagination?.totalResults != null,
        note: "Missing pcurrent links while totalResults > visible page size indicates pagination drift",
      },
      {
        signal: "identity_degradation",
        observable: summary.highConfidenceIdentityCount != null,
        note: "Track high-confidence cdw:product:{id} extraction rate",
      },
    ],
  };
}

function estimateCdwProductionReadiness(summary = {}, access = {}) {
  let score = 0;

  if (access.headlessWorks) score += 20;
  else if (access.headedWorks) score += 10;
  if (access.phasePassed) score += 10;
  if (summary.priceCoverage >= 0.9) score += 20;
  else if (summary.priceCoverage >= 0.5) score += 10;
  if (summary.highConfidenceIdentityCount >= summary.productCount * 0.8) score += 15;
  if (summary.pagination?.hasNextLink || summary.pagination?.totalResults) score += 10;
  if (summary.standaloneGpuCount > 0) score += 10;
  if (summary.standaloneGpuCount > summary.unrelatedGpuCount) score += 5;

  let recommendation = "NOT SUITABLE";
  if (score >= 75 && access.phasePassed && access.headlessWorks) {
    recommendation = "READY";
  } else if (score >= 35 || access.phasePassed) {
    recommendation = "NEEDS MORE RECON";
  }

  if (!access.phasePassed) {
    recommendation = "NOT SUITABLE";
    score = Math.min(score, 25);
  }

  return { score, recommendation };
}

module.exports = {
  CDW_HOST,
  CDW_BASE_URL,
  DEFAULT_SEARCH_QUERY,
  CATEGORIES,
  PRODUCT_ID_IN_URL_PATTERN,
  buildCdwSearchUrl,
  buildCdwCategoryUrl,
  buildCdwProductUrl,
  normalizeCdwUrl,
  extractCdwProductIdFromUrl,
  buildCdwProductKey,
  assessCdwProductIdentity,
  detectCdwBlockPage,
  parseCdwPrice,
  parseCdwTagManagementData,
  parseProductsFromSearchResultBlocks,
  parseProductsFromHtmlLinks,
  mergeCdwProducts,
  parseProductsFromSearchHtml,
  extractCdwPaginationFromHtml,
  classifyCdwListingCategory,
  classifyCdwListingCondition,
  classifyCdwNetworkResponse,
  enrichCdwProducts,
  summarizeCdwAccessPhase,
  summarizeCdwRecon,
  assessCdwHealthSuitability,
  estimateCdwProductionReadiness,
};
