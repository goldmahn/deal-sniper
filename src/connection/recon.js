const { parsePrice } = require("../price");

const CONNECTION_HOST = "www.connection.com";
const CONNECTION_BASE_URL = `https://${CONNECTION_HOST}`;
const DEFAULT_SEARCH_QUERY = "RTX 5070 Ti";

const ITEM_NUMBER_IN_URL_PATTERN = /\/(?:product|ip|IP)\/[^/]+\/(\d+)(?:\/|$|\?)/i;
const ITEM_NUMBER_LINE_PATTERN = /Item\s*#:\s*(\d+)/gi;
const PRODUCT_LINK_PATTERN =
  /href="((?:https:\/\/www\.connection\.com)?\/(?:product|IP|ip)\/[^"]+\/(\d+))(?:\?[^"]*)?"/gi;
const SEARCH_RESULT_BLOCK_PATTERN =
  /Item\s*#:\s*(\d+)[\s\S]{0,4000}?(?=Item\s*#:|$)/gi;
const MFR_PART_PATTERN = /Mfr Part#:\s*([^<\n|]+)/i;
const PRICE_PATTERN = /\$\s*([\d,]+(?:\.\d{2})?)/g;

const CATEGORIES = {
  videoCards: "/category/video-cards/100017",
};

const CONDITION_PATTERNS = {
  openBox: /\bopen[-\s]?box\b/i,
  refurbished: /\brefurb(?:ished)?\b/i,
  used: /\bused\b|\bpre-owned\b|\breconditioned\b/i,
};

function buildConnectionSearchUrl({ query = DEFAULT_SEARCH_QUERY, page = 1 } = {}) {
  const parsed = new URL(`${CONNECTION_BASE_URL}/search`);
  parsed.searchParams.set("term", query);
  if (page > 1) {
    parsed.searchParams.set("page", String(page));
  }
  return parsed.toString();
}

function buildConnectionCategoryUrl(categoryPath, { page = 1 } = {}) {
  const parsed = new URL(
    `${CONNECTION_BASE_URL}${categoryPath.startsWith("/") ? categoryPath : `/${categoryPath}`}`
  );
  if (page > 1) {
    parsed.searchParams.set("page", String(page));
  }
  return parsed.toString();
}

function buildConnectionProductUrl({ itemNumber, slug = null } = {}) {
  if (!itemNumber) {
    return null;
  }

  if (slug) {
    return `${CONNECTION_BASE_URL}/product/${slug}/${itemNumber}`;
  }

  return `${CONNECTION_BASE_URL}/product/${itemNumber}`;
}

function normalizeConnectionUrl(url, baseUrl = CONNECTION_BASE_URL) {
  if (!url) {
    return null;
  }

  try {
    const parsed = new URL(url, baseUrl);
    if (!/connection\.com/i.test(parsed.hostname)) {
      return null;
    }

    parsed.hash = "";
    parsed.search = "";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function extractConnectionItemNumberFromUrl(url) {
  if (!url) {
    return null;
  }

  const match = String(url).match(ITEM_NUMBER_IN_URL_PATTERN);
  return match ? match[1] : null;
}

function buildConnectionProductKey(itemNumber) {
  if (!itemNumber) {
    return null;
  }

  return `connection:item:${String(itemNumber).trim()}`;
}

function assessConnectionProductIdentity({ itemNumber, url }) {
  const idFromUrl = extractConnectionItemNumberFromUrl(url);
  const resolvedId = itemNumber ?? idFromUrl;

  if (!resolvedId) {
    return {
      itemNumber: null,
      productKey: null,
      confidence: "none",
      reason: "No Connection item number found in URL or payload",
    };
  }

  if (itemNumber && idFromUrl && String(itemNumber) !== String(idFromUrl)) {
    return {
      itemNumber: resolvedId,
      productKey: buildConnectionProductKey(resolvedId),
      confidence: "low",
      reason: "Item number mismatch between payload and URL",
    };
  }

  if (/\/product\//i.test(url ?? "") || /^\d+$/.test(String(resolvedId))) {
    return {
      itemNumber: String(resolvedId),
      productKey: buildConnectionProductKey(resolvedId),
      confidence: "high",
      reason: "Canonical Connection product URL or Item # line",
    };
  }

  return {
    itemNumber: String(resolvedId),
    productKey: buildConnectionProductKey(resolvedId),
    confidence: "medium",
    reason: "Item number present without canonical URL",
  };
}

function detectConnectionBlockPage({ bodyText = "", title = "", html = "", httpStatus = null } = {}) {
  const bodyHaystack = `${title}\n${bodyText}`.toLowerCase();
  const reasons = [];
  const informational = [];

  if (/access denied|don't have permission|edgesuite|akamai/i.test(bodyHaystack)) {
    reasons.push("akamai_access_denied");
  }
  if (/just a moment|performing security verification|press & hold/i.test(bodyHaystack)) {
    reasons.push("bot_challenge");
  }
  if (/verify you are human|i'?m not a robot|captcha/i.test(bodyHaystack)) {
    reasons.push("captcha");
  }
  if (/cloudflare|ray id:/i.test(bodyHaystack)) {
    reasons.push("cloudflare_challenge");
  }
  if (/errors\.edgesuite\.net/i.test(html)) {
    informational.push("akamai_edgesuite");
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

function parseConnectionPrice(value) {
  if (value == null || value === "") {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  return parsePrice(String(value));
}

function parseConnectionListingPrices(section = "") {
  const prices = [...section.matchAll(/\$\s*([\d,]+(?:\.\d{2})?)/g)]
    .map((match) => parseConnectionPrice(match[1]))
    .filter((price) => price != null);

  if (prices.length === 0) {
    return { price: null, listPrice: null, onSale: false };
  }

  const sorted = [...prices].sort((a, b) => a - b);
  return {
    price: sorted[0],
    listPrice: sorted.length > 1 ? sorted[sorted.length - 1] : null,
    onSale: sorted.length > 1 && sorted[sorted.length - 1] > sorted[0],
  };
}

function titleFromConnectionSection(preItemSection, sectionAfterItem = "") {
  const headings = [...preItemSection.matchAll(/<h[1-6][^>]*>([^<]+)</gi)];
  const heading =
    (headings.length > 0 ? headings[headings.length - 1][1] : null) ??
    preItemSection.match(/\n([A-Z][^\n]{20,180}GeForce[^\n]+)\n/i)?.[1];
  const linkMatch = `${preItemSection}${sectionAfterItem}`.match(
    /href="((?:https:\/\/www\.connection\.com)?\/(?:product|IP|ip)\/[^"]+\/\d+)"/i
  );
  return {
    title: heading ? heading.replace(/\s+/g, " ").trim() : null,
    url: linkMatch ? normalizeConnectionUrl(linkMatch[1]) : null,
  };
}

function parseProductsFromItemBlocks(html) {
  const products = [];
  const seen = new Set();

  for (const match of html.matchAll(ITEM_NUMBER_LINE_PATTERN)) {
    const itemNumber = match[1];
    if (seen.has(itemNumber)) {
      continue;
    }

    const start = Math.max(0, match.index - 500);
    const end = Math.min(html.length, match.index + 4000);
    const preItemSection = html.slice(start, match.index);
    const sectionAfterItem = html.slice(match.index, end);
    const { title, url } = titleFromConnectionSection(preItemSection, sectionAfterItem);
    const pricing = parseConnectionListingPrices(sectionAfterItem);
    const mfgMatch = sectionAfterItem.match(MFR_PART_PATTERN);

    seen.add(itemNumber);
    products.push({
      itemNumber,
      title,
      price: pricing.price,
      listPrice: pricing.listPrice,
      onSale: pricing.onSale,
      url: url ?? buildConnectionProductUrl({ itemNumber }),
      mfgPart: mfgMatch ? mfgMatch[1].trim() : null,
      source: "html_item_block",
    });
  }

  return products;
}

function parseProductsFromHtmlLinks(html) {
  const products = [];
  const seen = new Set();

  for (const match of html.matchAll(PRODUCT_LINK_PATTERN)) {
    const itemNumber = match[2];
    if (seen.has(itemNumber)) {
      continue;
    }

    seen.add(itemNumber);
    products.push({
      itemNumber,
      title: null,
      price: null,
      url: normalizeConnectionUrl(match[1]),
      source: "html_product_link",
    });
  }

  return products;
}

function mergeConnectionProducts(primary, secondary) {
  const byId = new Map();

  for (const rawProduct of [...primary, ...secondary]) {
    const itemNumber = rawProduct.itemNumber ? String(rawProduct.itemNumber) : null;
    if (!itemNumber) {
      continue;
    }

    const existing = byId.get(itemNumber);
    const merged = {
      itemNumber,
      title: rawProduct.title ?? existing?.title ?? null,
      price: rawProduct.price ?? existing?.price ?? null,
      listPrice: rawProduct.listPrice ?? existing?.listPrice ?? null,
      onSale: rawProduct.onSale ?? existing?.onSale ?? false,
      url: rawProduct.url ?? existing?.url ?? buildConnectionProductUrl({ itemNumber }),
      mfgPart: rawProduct.mfgPart ?? existing?.mfgPart ?? null,
      category: rawProduct.category ?? existing?.category ?? null,
      source: [existing?.source, rawProduct.source].filter(Boolean).join("+") || rawProduct.source,
    };

    byId.set(itemNumber, merged);
  }

  return [...byId.values()];
}

function parseProductsFromSearchHtml(html) {
  return mergeConnectionProducts(parseProductsFromItemBlocks(html), parseProductsFromHtmlLinks(html));
}

function extractConnectionPaginationFromHtml(html, baseUrl = CONNECTION_BASE_URL) {
  const parsedBase = new URL(baseUrl, CONNECTION_BASE_URL);
  const currentPage = Number(parsedBase.searchParams.get("page")) || 1;
  const rangeMatch = html.match(/(\d+)\s*-\s*(\d+)\s+of\s+([\d,]+)\s+Results/i);
  const nextMatch = html.match(/[?&]page=(\d+)/i);

  return {
    currentPage,
    pageParam: "page",
    totalResults: rangeMatch ? Number(rangeMatch[3].replace(/,/g, "")) : null,
    visibleStart: rangeMatch ? Number(rangeMatch[1]) : null,
    visibleEnd: rangeMatch ? Number(rangeMatch[2]) : null,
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

function classifyConnectionListingCondition(title = "", extraText = "") {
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

function classifyConnectionListingCategory({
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

function classifyConnectionNetworkResponse(url) {
  if (/\/api\//i.test(url)) {
    return "connection_api";
  }
  if (/\/search/i.test(url)) {
    return "search_document";
  }
  if (/\/product\//i.test(url)) {
    return "product_document";
  }
  if (/connection\.com/i.test(url)) {
    return "other_connection";
  }

  return "other";
}

function enrichConnectionProducts(products = [], { searchQuery = DEFAULT_SEARCH_QUERY } = {}) {
  return products.map((product) => {
    const identity = assessConnectionProductIdentity({
      itemNumber: product.itemNumber,
      url: product.url,
    });
    const listingCategory = classifyConnectionListingCategory({
      title: product.title,
      category: product.category,
      searchQuery,
    });
    const condition = classifyConnectionListingCondition(product.title, product.mfgPart ?? "");

    return {
      ...product,
      identity,
      listingCategory,
      condition,
    };
  });
}

function summarizeConnectionAccessPhase({
  block = {},
  httpStatus = null,
  finalUrl = null,
  productCount = 0,
} = {}) {
  return {
    headlessWorks: false,
    headedWorks: false,
    searchReachable: !block.blocked && httpStatus === 200,
    akamai: block.reasons.some((reason) => /akamai|http_403/.test(reason)),
    cloudflare: block.reasons.some((reason) => /cloudflare/.test(reason)),
    captcha: block.reasons.some((reason) => /captcha|bot_challenge/.test(reason)),
    blocked: block.blocked,
    blockReasons: block.reasons,
    informationalSignals: block.informational ?? [],
    finalUrl,
    httpStatus,
    phasePassed: !block.blocked && httpStatus === 200 && productCount > 0,
  };
}

function summarizeConnectionRecon({
  products = [],
  pagination = {},
  block = {},
  access = {},
  networkResponses = [],
  searchQuery = DEFAULT_SEARCH_QUERY,
} = {}) {
  const enriched = enrichConnectionProducts(products, { searchQuery });
  const withPrice = enriched.filter((product) => product.price != null);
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
    priceCoverage: enriched.length ? withPrice.length / enriched.length : 0,
    highConfidenceIdentityCount: withHighConfidence.length,
    standaloneGpuCount: listingCounts.standalone_gpu ?? 0,
    unrelatedGpuCount: listingCounts.unrelated_gpu ?? 0,
    listingCategoryCounts: listingCounts,
    pagination,
    block,
    access,
    networkResponses,
    products: enriched,
  };
}

function assessConnectionHealthSuitability(summary = {}) {
  return {
    checks: [
      {
        signal: "blocked_pages",
        observable: summary.block != null,
        note: "Detect Akamai Access Denied before parsing",
      },
      {
        signal: "selector_drift",
        observable: summary.productCount > 0,
        note: "Zero parsed Item # blocks after successful page load indicates drift",
      },
      {
        signal: "missing_prices",
        observable: summary.priceCoverage != null,
        note: "Track pricedCount/productCount on successful search pages",
      },
      {
        signal: "empty_search",
        observable: !summary.block?.blocked,
        note: "Zero products without block page indicates query/filter drift",
      },
      {
        signal: "identity_degradation",
        observable: summary.highConfidenceIdentityCount != null,
        note: "Track high-confidence connection:item:{id} extraction rate",
      },
    ],
  };
}

function estimateConnectionProductionReadiness(summary = {}, access = {}) {
  let score = 0;

  if (access.headlessWorks) score += 20;
  else if (access.headedWorks) score += 10;
  if (access.phasePassed) score += 10;
  if (summary.priceCoverage >= 0.9) score += 20;
  else if (summary.priceCoverage >= 0.5) score += 10;
  if (summary.highConfidenceIdentityCount >= summary.productCount * 0.8) score += 15;
  if (summary.pagination?.hasNextLink || summary.pagination?.totalResults) score += 10;
  if (summary.standaloneGpuCount > 0) score += 10;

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
  CONNECTION_HOST,
  CONNECTION_BASE_URL,
  DEFAULT_SEARCH_QUERY,
  CATEGORIES,
  ITEM_NUMBER_IN_URL_PATTERN,
  buildConnectionSearchUrl,
  buildConnectionCategoryUrl,
  buildConnectionProductUrl,
  normalizeConnectionUrl,
  extractConnectionItemNumberFromUrl,
  buildConnectionProductKey,
  assessConnectionProductIdentity,
  detectConnectionBlockPage,
  parseConnectionPrice,
  parseProductsFromItemBlocks,
  parseProductsFromHtmlLinks,
  mergeConnectionProducts,
  parseProductsFromSearchHtml,
  extractConnectionPaginationFromHtml,
  classifyConnectionListingCategory,
  classifyConnectionListingCondition,
  classifyConnectionNetworkResponse,
  enrichConnectionProducts,
  summarizeConnectionAccessPhase,
  summarizeConnectionRecon,
  assessConnectionHealthSuitability,
  estimateConnectionProductionReadiness,
};
