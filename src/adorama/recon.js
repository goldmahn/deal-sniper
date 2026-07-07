const { parsePrice } = require("../price");

const ADORAMA_HOST = "www.adorama.com";
const ADORAMA_BASE_URL = `https://${ADORAMA_HOST}`;
const DEFAULT_SEARCH_QUERY = "RTX 5070 Ti";
const DEFAULT_PER_PAGE = 24;

const PRODUCT_SKU_IN_SLUG_PATTERN = /\/p\/([a-z0-9]+)(?:\/|$|\?)/i;
const PRODUCT_LEGACY_HTML_PATTERN = /\/([a-z0-9]+)\.html(?:\?|$)/i;
const PRODUCT_SLUG_P_LINK_PATTERN =
  /href="((?:https:\/\/www\.adorama\.com)?\/[^"]+\/p\/([a-z0-9]+))"/gi;
const PRODUCT_LEGACY_LINK_PATTERN =
  /href="(?:https:\/\/www\.adorama\.com)?\/([a-z0-9]+)\.html"/gi;
const MARKDOWN_PRODUCT_LINK_PATTERN =
  /\]\((https:\/\/www\.adorama\.com\/[^)\s]+\/p\/[a-z0-9]+|https:\/\/www\.adorama\.com\/[a-z0-9]+\.html)\)/gi;
const SKU_LINE_PATTERN = /SKU:\s*([A-Z0-9]+)/gi;

const NON_PRODUCT_PATHS =
  /(?:^|\/)(?:sup|api|col|Als\.Mvc|images|static|captcha|cart|wishlist|logger)/i;

const CATEGORIES = {
  videoGraphicsCards: "/l/Computers/Computer-Components/Video-Graphics-Cards",
  used: "/l/Used",
};

const CONDITION_PATTERNS = {
  openBox: /\bopen[-\s]?box\b/i,
  refurbished: /\brefurb(?:ished)?\b/i,
  used: /\bused\b|\bpre-owned\b/i,
};

function normalizeAdoramaSku(value) {
  if (value == null || value === "") {
    return null;
  }

  return String(value).trim().toUpperCase();
}

function normalizeAdoramaUrl(url, baseUrl = ADORAMA_BASE_URL) {
  if (!url) {
    return null;
  }

  try {
    const parsed = new URL(url, baseUrl);
    if (!/adorama\.com/i.test(parsed.hostname)) {
      return null;
    }

    parsed.hash = "";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function buildAdoramaSearchUrl({
  query = DEFAULT_SEARCH_QUERY,
  page = 1,
  perPage = DEFAULT_PER_PAGE,
  filters = null,
} = {}) {
  const parsed = new URL(`${ADORAMA_BASE_URL}/l/`);
  parsed.searchParams.set("searchinfo", query);
  if (filters) {
    parsed.searchParams.set("sel", filters);
  }
  if (page > 1) {
    parsed.searchParams.set("startAt", String((page - 1) * perPage));
  }
  if (perPage !== DEFAULT_PER_PAGE) {
    parsed.searchParams.set("perPage", String(perPage));
  }
  return parsed.toString();
}

function buildAdoramaCategoryUrl(categoryPath, { page = 1, perPage = DEFAULT_PER_PAGE } = {}) {
  const parsed = new URL(
    `${ADORAMA_BASE_URL}${categoryPath.startsWith("/") ? categoryPath : `/${categoryPath}`}`
  );
  if (page > 1) {
    parsed.searchParams.set("startAt", String((page - 1) * perPage));
  }
  if (perPage !== DEFAULT_PER_PAGE) {
    parsed.searchParams.set("perPage", String(perPage));
  }
  return parsed.toString();
}

function buildAdoramaProductUrl({ sku, slug = null } = {}) {
  const normalizedSku = normalizeAdoramaSku(sku);
  if (!normalizedSku) {
    return null;
  }

  if (slug) {
    return `${ADORAMA_BASE_URL}/${slug}/p/${normalizedSku.toLowerCase()}`;
  }

  return `${ADORAMA_BASE_URL}/${normalizedSku.toLowerCase()}.html`;
}

function extractAdoramaSkuFromUrl(url) {
  if (!url) {
    return null;
  }

  const value = String(url);
  const slugMatch = value.match(PRODUCT_SKU_IN_SLUG_PATTERN);
  if (slugMatch) {
    return normalizeAdoramaSku(slugMatch[1]);
  }

  const legacyMatch = value.match(PRODUCT_LEGACY_HTML_PATTERN);
  if (!legacyMatch || NON_PRODUCT_PATHS.test(value)) {
    return null;
  }

  return normalizeAdoramaSku(legacyMatch[1]);
}

function buildAdoramaProductKey(sku) {
  const normalizedSku = normalizeAdoramaSku(sku);
  if (!normalizedSku) {
    return null;
  }

  return `adorama:sku:${normalizedSku}`;
}

function assessAdoramaProductIdentity({ sku, url }) {
  const skuFromUrl = extractAdoramaSkuFromUrl(url);
  const resolvedSku = normalizeAdoramaSku(sku ?? skuFromUrl);

  if (!resolvedSku) {
    return {
      sku: null,
      productKey: null,
      confidence: "none",
      reason: "No Adorama SKU found in URL or payload",
    };
  }

  if (sku && skuFromUrl && normalizeAdoramaSku(sku) !== skuFromUrl) {
    return {
      sku: resolvedSku,
      productKey: buildAdoramaProductKey(resolvedSku),
      confidence: "low",
      reason: "SKU mismatch between payload and URL",
    };
  }

  if (/\/p\//i.test(url ?? "") || /\.html$/i.test(url ?? "")) {
    return {
      sku: resolvedSku,
      productKey: buildAdoramaProductKey(resolvedSku),
      confidence: "high",
      reason: "Canonical Adorama product URL with embedded SKU",
    };
  }

  return {
    sku: resolvedSku,
    productKey: buildAdoramaProductKey(resolvedSku),
    confidence: "medium",
    reason: "SKU present without canonical product URL",
  };
}

function detectAdoramaBlockPage({ bodyText = "", title = "", html = "", httpStatus = null } = {}) {
  const bodyHaystack = `${title}\n${bodyText}`.toLowerCase();
  const reasons = [];
  const informational = [];

  if (/press & hold|access to this page has been denied/i.test(bodyHaystack)) {
    reasons.push("akamai_press_hold");
  }
  if (/confirm you are a human|\(and not a bot\)/i.test(bodyText)) {
    reasons.push("bot_protection");
  }
  if (/verify you are human|i'?m not a robot/i.test(bodyHaystack)) {
    reasons.push("captcha");
  }
  if (/access denied|forbidden|403 forbidden/i.test(bodyHaystack)) {
    reasons.push("access_denied");
  }
  if (/too many requests|rate limit|slow down/i.test(bodyText)) {
    reasons.push("rate_limited");
  }
  if (/just a moment|performing security verification|cloudflare|ray id:/i.test(bodyHaystack)) {
    reasons.push("cloudflare_challenge");
  }
  if (/datadome/i.test(html)) {
    informational.push("datadome");
  }
  if (/perimeterx|px-captcha|human security/i.test(html)) {
    informational.push("perimeterx");
  }
  if (/captcha-tracking|ty0ejule|akamai/i.test(html)) {
    informational.push("akamai_bot_manager");
  }

  if (httpStatus === 403) {
    reasons.push("http_403");
  }
  if (httpStatus === 429) {
    reasons.push("http_429");
    reasons.push("rate_limited");
  }

  return {
    blocked: reasons.length > 0,
    reasons: [...new Set(reasons)],
    informational: [...new Set(informational)],
  };
}

function parseAdoramaPrice(value) {
  if (value == null || value === "") {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  return parsePrice(String(value));
}

function parseAdoramaListingPrices(section = "") {
  const cleaned = section.replace(/Save(?:\*{1,2})?\$[\d,]+(?:\.\d{2})?(?:\*{1,2})?/gi, "");
  const prices = [...cleaned.matchAll(/\$\s*([\d,]+(?:\.\d{2})?)/g)]
    .map((match) => parseAdoramaPrice(match[1]))
    .filter((price) => price != null);

  if (prices.length === 0) {
    return {
      price: null,
      listPrice: null,
      savings: null,
      onSale: false,
    };
  }

  const onSale = /\bsave\b/i.test(section) && prices.length >= 2;
  if (!onSale) {
    return {
      price: prices[0],
      listPrice: null,
      savings: null,
      onSale: false,
    };
  }

  const sorted = [...prices].sort((a, b) => a - b);
  const price = sorted[0];
  const listPrice = sorted[sorted.length - 1];
  const savings = listPrice > price ? Number((listPrice - price).toFixed(2)) : null;

  return {
    price,
    listPrice,
    savings,
    onSale: true,
  };
}

function titleFromListingSection(section, sku, skuOffset = null) {
  const skuMarker = `SKU: ${sku}`;
  const markerIndex =
    skuOffset != null && skuOffset >= 0 ? skuOffset : section.indexOf(skuMarker);
  const beforeSku = markerIndex >= 0 ? section.slice(0, markerIndex) : section;
  const markdownMatches = [...beforeSku.matchAll(/##\s*\[([^\]]+)\]\(([^)]+)\)/gi)];
  if (markdownMatches.length > 0) {
    const last = markdownMatches[markdownMatches.length - 1];
    return {
      title: last[1].replace(/\s+/g, " ").trim(),
      url: normalizeAdoramaUrl(last[2]),
    };
  }

  const headingMatches = [...beforeSku.matchAll(/<h[1-6][^>]*>([^<]+)</gi)];
  if (headingMatches.length > 0) {
    const last = headingMatches[headingMatches.length - 1];
    return {
      title: last[1].replace(/\s+/g, " ").trim(),
      url: buildAdoramaProductUrl({ sku }),
    };
  }

  return { title: null, url: buildAdoramaProductUrl({ sku }) };
}

function parseProductsFromSkuBlocks(html) {
  const products = [];
  const seen = new Set();
  const matches = [...html.matchAll(SKU_LINE_PATTERN)];

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const sku = normalizeAdoramaSku(match[1]);
    if (!sku || seen.has(sku)) {
      continue;
    }

    const start = Math.max(0, match.index - 1200);
    const end = matches[index + 1]?.index ?? Math.min(html.length, match.index + 2500);
    const section = html.slice(start, end);
    const sectionAfterSku = html.slice(match.index, end);
    const { title, url } = titleFromListingSection(section, sku, match.index - start);
    const pricing = parseAdoramaListingPrices(sectionAfterSku);

    seen.add(sku);
    products.push({
      sku,
      title,
      price: pricing.price,
      listPrice: pricing.listPrice,
      savings: pricing.savings,
      onSale: pricing.onSale,
      url,
      source: "html_sku_block",
    });
  }

  return products;
}

function parseProductsFromHtmlLinks(html) {
  const products = [];
  const seen = new Set();

  for (const match of html.matchAll(PRODUCT_SLUG_P_LINK_PATTERN)) {
    const sku = normalizeAdoramaSku(match[2]);
    if (!sku || seen.has(sku)) {
      continue;
    }

    seen.add(sku);
    products.push({
      sku,
      title: null,
      price: null,
      url: normalizeAdoramaUrl(match[1]),
      source: "html_slug_p_link",
    });
  }

  for (const match of html.matchAll(PRODUCT_LEGACY_LINK_PATTERN)) {
    const path = match[0];
    if (NON_PRODUCT_PATHS.test(path)) {
      continue;
    }

    const sku = normalizeAdoramaSku(match[1]);
    if (!sku || seen.has(sku)) {
      continue;
    }

    seen.add(sku);
    products.push({
      sku,
      title: null,
      price: null,
      url: normalizeAdoramaUrl(`${ADORAMA_BASE_URL}/${sku.toLowerCase()}.html`),
      source: "html_legacy_link",
    });
  }

  for (const match of html.matchAll(MARKDOWN_PRODUCT_LINK_PATTERN)) {
    const url = normalizeAdoramaUrl(match[1]);
    const sku = extractAdoramaSkuFromUrl(url);
    if (!sku || seen.has(sku)) {
      continue;
    }

    seen.add(sku);
    products.push({
      sku,
      title: null,
      price: null,
      url,
      source: "markdown_link",
    });
  }

  return products;
}

function parseProductsFromListingHtml(html) {
  return mergeAdoramaProducts(parseProductsFromSkuBlocks(html), parseProductsFromHtmlLinks(html));
}

function parseProductsFromLdJson(html) {
  const products = [];
  const seen = new Set();
  const scriptPattern =
    /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;

  for (const match of html.matchAll(scriptPattern)) {
    try {
      const payload = JSON.parse(match[1]);
      const nodes = Array.isArray(payload)
        ? payload
        : payload["@graph"]
          ? payload["@graph"]
          : [payload];

      for (const node of nodes) {
        if (node["@type"] !== "Product" && node["@type"] !== "ProductGroup") {
          continue;
        }

        const url = node.url ?? node.offers?.url ?? null;
        const sku = normalizeAdoramaSku(extractAdoramaSkuFromUrl(url) ?? node.sku ?? null);
        if (!sku || seen.has(sku)) {
          continue;
        }

        seen.add(sku);
        products.push({
          sku,
          title: node.name ?? null,
          price: parseAdoramaPrice(node.offers?.price ?? node.offers?.lowPrice ?? null),
          url: normalizeAdoramaUrl(url),
          source: "ld_json",
        });
      }
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }

  return products;
}

function mergeAdoramaProducts(primary, secondary) {
  const bySku = new Map();

  for (const rawProduct of [...primary, ...secondary]) {
    const sku = normalizeAdoramaSku(rawProduct.sku);
    if (!sku) {
      continue;
    }

    const existing = bySku.get(sku);
    const merged = {
      sku,
      title: rawProduct.title ?? existing?.title ?? null,
      price: rawProduct.price ?? existing?.price ?? null,
      listPrice: rawProduct.listPrice ?? existing?.listPrice ?? null,
      savings: rawProduct.savings ?? existing?.savings ?? null,
      onSale: rawProduct.onSale ?? existing?.onSale ?? false,
      url: rawProduct.url ?? existing?.url ?? buildAdoramaProductUrl({ sku }),
      brand: rawProduct.brand ?? existing?.brand ?? null,
      category: rawProduct.category ?? existing?.category ?? null,
      source: [existing?.source, rawProduct.source].filter(Boolean).join("+") || rawProduct.source,
    };

    bySku.set(sku, merged);
  }

  return [...bySku.values()];
}

function parseProductsFromSearchHtml(html) {
  return mergeAdoramaProducts(
    parseProductsFromListingHtml(html),
    mergeAdoramaProducts(parseProductsFromHtmlLinks(html), parseProductsFromLdJson(html))
  );
}

function extractAdoramaPaginationFromHtml(html, baseUrl = ADORAMA_BASE_URL) {
  const parsedBase = new URL(baseUrl, ADORAMA_BASE_URL);
  const perPage = Number(parsedBase.searchParams.get("perPage")) || DEFAULT_PER_PAGE;
  const startAt = Number(parsedBase.searchParams.get("startAt")) || 0;
  const currentPage = Math.floor(startAt / perPage) + 1;
  const totalMatch = html.match(/#\s*([\d,]+)\s+results/i) ?? html.match(/([\d,]+)\s+results/i);
  const nextMatch = html.match(/startAt=(\d+)/i);

  return {
    currentPage,
    pageParam: "startAt",
    perPage,
    startAt,
    totalResults: totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : null,
    nextStartAt: nextMatch ? Number(nextMatch[1]) : null,
    nextPageUrl: nextMatch
      ? (() => {
          const next = new URL(parsedBase.toString());
          next.searchParams.set("startAt", nextMatch[1]);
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

function classifyAdoramaListingCondition(title = "", extraText = "", sku = "") {
  const haystack = `${title} ${extraText} ${sku}`;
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

function classifyAdoramaListingCategory({
  title = "",
  category = "",
  sku = "",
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
    /\bgaming pc\b|\bgaming desktop\b|\bdesktop computer\b|\bdesktop with\b|\btower pc\b|\ball-in-one\b|\blaptop\b|\bnotebook\b|\bworkstation pc\b/i.test(
      haystack
    );
  const looksAccessory =
    /\b(cable|adapter|bracket|riser|backplate|mounting kit|thermal paste|power supply)\b/i.test(
      haystack
    );
  const looksGpu =
    /\bgraphics card\b|\bvideo card\b|\bgeforce rtx\b|\bradeon rx\b|\bworkstation graphics\b/i.test(
      haystack
    ) || /video graphics cards|graphics cards/i.test(category);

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

function classifyAdoramaNetworkResponse(url) {
  if (/\/api\//i.test(url)) {
    return "adorama_api";
  }
  if (/\/l\/\?/i.test(url) || /searchinfo=/i.test(url)) {
    return "search_document";
  }
  if (/\.html$/i.test(url) || /\/p\//i.test(url)) {
    return "product_document";
  }
  if (/captcha|ty0ejule|akamai/i.test(url)) {
    return "bot_challenge";
  }
  if (/adorama\.com/i.test(url)) {
    return "other_adorama";
  }

  return "other";
}

function enrichAdoramaProducts(products = [], { searchQuery = DEFAULT_SEARCH_QUERY } = {}) {
  return products.map((product) => {
    const identity = assessAdoramaProductIdentity({
      sku: product.sku,
      url: product.url,
    });
    const listingCategory = classifyAdoramaListingCategory({
      title: product.title,
      category: product.category,
      sku: product.sku,
      searchQuery,
    });
    const condition = classifyAdoramaListingCondition(
      product.title,
      product.category ?? "",
      product.sku
    );

    return {
      ...product,
      identity,
      listingCategory,
      condition,
    };
  });
}

function summarizeAdoramaAccessPhase({ block = {}, httpStatus = null, finalUrl = null, productCount = 0 } = {}) {
  return {
    headlessWorks: false,
    headedWorks: false,
    searchReachable: !block.blocked && httpStatus === 200,
    productPageReachable: false,
    akamai: block.reasons.some((reason) => /akamai|http_403|bot_protection/.test(reason)),
    perimeterx: block.informational?.includes("perimeterx") || block.reasons.includes("perimeterx"),
    datadome: block.informational?.includes("datadome") || block.reasons.includes("datadome"),
    cloudflare: block.reasons.some((reason) => /cloudflare/.test(reason)),
    captcha: block.reasons.some((reason) => /captcha|bot_protection/.test(reason)),
    rateLimited: block.reasons.includes("rate_limited") || httpStatus === 429,
    blocked: block.blocked,
    blockReasons: block.reasons,
    informationalSignals: block.informational ?? [],
    finalUrl,
    httpStatus,
    phasePassed: !block.blocked && httpStatus === 200 && productCount > 0,
  };
}

function summarizeAdoramaRecon({
  products = [],
  pagination = {},
  block = {},
  access = {},
  networkResponses = [],
  searchQuery = DEFAULT_SEARCH_QUERY,
} = {}) {
  const enriched = enrichAdoramaProducts(products, { searchQuery });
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

function assessAdoramaHealthSuitability(summary = {}) {
  return {
    checks: [
      {
        signal: "blocked_pages",
        observable: summary.block != null,
        note: "Detect Akamai press-hold / HTTP 403 challenge pages before parsing",
      },
      {
        signal: "selector_drift",
        observable: summary.productCount > 0,
        note: "Zero parsed SKU blocks after successful page load indicates listing markup drift",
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
        signal: "pagination_failure",
        observable: summary.pagination?.totalResults != null,
        note: "Missing startAt/perPage links while totalResults > perPage indicates pagination drift",
      },
      {
        signal: "identity_degradation",
        observable: summary.highConfidenceIdentityCount != null,
        note: "Track high-confidence adorama:sku:{id} extraction rate",
      },
      {
        signal: "validation_collapse",
        observable: summary.standaloneGpuCount != null,
        note: "Rising unrelated_gpu/prebuilt share on GPU searches indicates classification drift",
      },
    ],
  };
}

function estimateAdoramaProductionReadiness(summary = {}, access = {}) {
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
  ADORAMA_HOST,
  ADORAMA_BASE_URL,
  DEFAULT_SEARCH_QUERY,
  DEFAULT_PER_PAGE,
  CATEGORIES,
  PRODUCT_SKU_IN_SLUG_PATTERN,
  buildAdoramaSearchUrl,
  buildAdoramaCategoryUrl,
  buildAdoramaProductUrl,
  normalizeAdoramaUrl,
  extractAdoramaSkuFromUrl,
  buildAdoramaProductKey,
  assessAdoramaProductIdentity,
  detectAdoramaBlockPage,
  parseAdoramaPrice,
  parseAdoramaListingPrices,
  parseProductsFromSkuBlocks,
  parseProductsFromHtmlLinks,
  parseProductsFromListingHtml,
  parseProductsFromLdJson,
  mergeAdoramaProducts,
  parseProductsFromSearchHtml,
  extractAdoramaPaginationFromHtml,
  classifyAdoramaListingCategory,
  classifyAdoramaListingCondition,
  classifyAdoramaNetworkResponse,
  enrichAdoramaProducts,
  summarizeAdoramaAccessPhase,
  summarizeAdoramaRecon,
  assessAdoramaHealthSuitability,
  estimateAdoramaProductionReadiness,
};
