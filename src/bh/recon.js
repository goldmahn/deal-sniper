const { parsePrice } = require("../price");

const BH_HOST = "www.bhphotovideo.com";
const BH_BASE_URL = `https://${BH_HOST}`;
const DEFAULT_SEARCH_QUERY = "RTX 5070 Ti";
const PRODUCT_SKU_IN_URL_PATTERN = /\/c\/product\/(\d+-(?:REG|USE))(?:\/|\.html|$|\?)/i;
const PRODUCT_LINK_PATTERN = /href="(\/c\/product\/(\d+-(?:REG|USE))\/[^"]+)"/gi;

const CATEGORIES = {
  computerMemory: "/c/buy/Computer-Memory/ci/13341",
  graphicCards: "/c/products/Graphic-Cards/ci/6567",
};

const BLOCK_PATTERNS = [
  { code: "cloudflare_challenge", pattern: /just a moment|performing security verification|cloudflare|ray id:/i },
  { code: "turnstile", pattern: /turnstile|cf-chl|challenge-platform/i },
  { code: "captcha", pattern: /verify you are human|i'?m not a robot|captcha/i },
  { code: "access_denied", pattern: /access denied|forbidden|403 forbidden/i },
  { code: "bot_protection", pattern: /unusual traffic|automated access|bot detection/i },
  { code: "rate_limited", pattern: /too many requests|rate limit|slow down/i },
];

const CONDITION_PATTERNS = {
  openBox: /\bopen[-\s]?box\b/i,
  refurbished: /\brefurb(?:ished)?\b/i,
  used: /\bused\b|\bpre-owned\b/i,
};

function buildBhSearchUrl({
  query = DEFAULT_SEARCH_QUERY,
  page = 1,
  sort = null,
  filters = null,
} = {}) {
  const parsed = new URL(`${BH_BASE_URL}/c/search`);
  parsed.searchParams.set("q", query);
  parsed.searchParams.set("sts", "ma");
  if (sort) {
    parsed.searchParams.set("sort", sort);
  }
  if (filters) {
    parsed.searchParams.set("filters", filters);
  }
  if (page > 1) {
    parsed.searchParams.set("page", String(page));
  }
  return parsed.toString();
}

function buildBhCategoryUrl(categoryPath, { page = 1 } = {}) {
  const parsed = new URL(
    `${BH_BASE_URL}${categoryPath.startsWith("/") ? categoryPath : `/${categoryPath}`}`
  );
  if (page > 1) {
    parsed.searchParams.set("page", String(page));
  }
  return parsed.toString();
}

function buildBhProductUrl({ sku, slug = null } = {}) {
  if (!sku) {
    return null;
  }

  const path = slug
    ? `/c/product/${sku}/${slug}.html`
    : `/c/product/${sku}/product.html`;
  return `${BH_BASE_URL}${path}`;
}

function extractBhSkuFromUrl(url) {
  if (!url) {
    return null;
  }

  const match = String(url).match(PRODUCT_SKU_IN_URL_PATTERN);
  return match ? match[1] : null;
}

function buildBhProductKey(sku) {
  if (!sku) {
    return null;
  }

  return `bh:product:${String(sku).trim()}`;
}

function assessBhProductIdentity({ sku, url }) {
  const skuFromUrl = extractBhSkuFromUrl(url);
  const resolvedSku = sku ?? skuFromUrl;

  if (!resolvedSku) {
    return {
      sku: null,
      productKey: null,
      confidence: "none",
      reason: "No B&H sku found in URL or payload",
    };
  }

  if (sku && skuFromUrl && String(sku) !== String(skuFromUrl)) {
    return {
      sku: resolvedSku,
      productKey: buildBhProductKey(resolvedSku),
      confidence: "low",
      reason: "SKU mismatch between payload and URL",
    };
  }

  if (/-REG$/i.test(resolvedSku)) {
    return {
      sku: resolvedSku,
      productKey: buildBhProductKey(resolvedSku),
      confidence: "high",
      reason: "Canonical /c/product/{sku}-REG/ URL",
    };
  }

  if (/-USE$/i.test(resolvedSku)) {
    return {
      sku: resolvedSku,
      productKey: buildBhProductKey(resolvedSku),
      confidence: "high",
      reason: "Canonical used-product /c/product/{sku}-USE/ URL",
    };
  }

  return {
    sku: resolvedSku,
    productKey: buildBhProductKey(resolvedSku),
    confidence: "medium",
    reason: "Product sku present but suffix unexpected",
  };
}

function detectBhBlockPage({ bodyText = "", title = "", html = "", httpStatus = null } = {}) {
  const haystack = `${title}\n${bodyText}\n${html}`;
  const reasons = [];

  for (const entry of BLOCK_PATTERNS) {
    if (entry.pattern.test(haystack)) {
      reasons.push(entry.code);
    }
  }

  if (httpStatus === 403 || httpStatus === 429) {
    reasons.push(httpStatus === 429 ? "http_429" : "http_403");
  }

  return {
    blocked: reasons.length > 0,
    reasons: [...new Set(reasons)],
  };
}

function parseBhPrice(value) {
  if (value == null || value === "") {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  return parsePrice(String(value));
}

function parseProductsFromHtmlLinks(html) {
  const products = [];
  const seen = new Set();

  for (const match of html.matchAll(PRODUCT_LINK_PATTERN)) {
    const sku = match[2];
    if (seen.has(sku)) {
      continue;
    }

    seen.add(sku);
    products.push({
      sku,
      title: null,
      price: null,
      url: `${BH_BASE_URL}${match[1].split("?")[0]}`,
      source: "html_link",
    });
  }

  return products;
}

function parseProductsFromListingHtml(html) {
  const products = parseProductsFromHtmlLinks(html);

  for (const product of products) {
    const slug = product.url.split("/").slice(-1)[0]?.replace(/\.html.*/, "") ?? "";
    const windowPattern = new RegExp(
      `${product.sku.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]{0,2500}?\\$\\s*([\\d,]+(?:\\.\\d{2})?)`,
      "i"
    );
    const titlePattern = new RegExp(
      `${product.sku.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]{0,1200}?<h[1-6][^>]*>([^<]+)</h`,
      "i"
    );

    const priceMatch = html.match(windowPattern);
    if (priceMatch) {
      product.price = parseBhPrice(priceMatch[1]);
      product.source = `${product.source}+html_price`;
    }

    const titleMatch = html.match(titlePattern);
    if (titleMatch) {
      product.title = titleMatch[1].replace(/\s+/g, " ").trim();
      product.source = `${product.source}+html_title`;
    }

    if (slug && slug !== "product") {
      product.slug = slug;
    }
  }

  return products;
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
        const sku = extractBhSkuFromUrl(url) ?? node.sku ?? null;
        if (!sku || seen.has(sku)) {
          continue;
        }

        seen.add(sku);
        products.push({
          sku: String(sku),
          title: node.name ?? null,
          price: parseBhPrice(node.offers?.price ?? node.offers?.lowPrice ?? null),
          url: url ? (url.startsWith("http") ? url : `${BH_BASE_URL}${url}`) : null,
          source: "ld_json",
        });
      }
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }

  return products;
}

function mergeBhProducts(primary, secondary) {
  const bySku = new Map();

  for (const rawProduct of [...primary, ...secondary]) {
    const sku = rawProduct.sku ? String(rawProduct.sku) : null;
    if (!sku) {
      continue;
    }

    const existing = bySku.get(sku);
    const merged = {
      sku,
      title: rawProduct.title ?? existing?.title ?? null,
      price: rawProduct.price ?? existing?.price ?? null,
      url: rawProduct.url ?? existing?.url ?? buildBhProductUrl({ sku, slug: rawProduct.slug ?? existing?.slug }),
      slug: rawProduct.slug ?? existing?.slug ?? null,
      brand: rawProduct.brand ?? existing?.brand ?? null,
      category: rawProduct.category ?? existing?.category ?? null,
      source: [existing?.source, rawProduct.source].filter(Boolean).join("+") || rawProduct.source,
    };

    bySku.set(sku, merged);
  }

  return [...bySku.values()];
}

function parseProductsFromSearchHtml(html) {
  return mergeBhProducts(
    parseProductsFromListingHtml(html),
    mergeBhProducts(parseProductsFromHtmlLinks(html), parseProductsFromLdJson(html))
  );
}

function extractBhPaginationFromHtml(html, baseUrl = BH_BASE_URL) {
  const parsedBase = new URL(baseUrl, BH_BASE_URL);
  const currentPage = Number(parsedBase.searchParams.get("page")) || 1;
  const totalMatch = html.match(/(\d[\d,]*)\s+Results/i);
  const nextMatch = html.match(/[?&]page=(\d+)/i);

  return {
    currentPage,
    pageParam: "page",
    totalResults: totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : null,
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

function classifyBhListingCondition(title = "", extraText = "", sku = "") {
  const haystack = `${title} ${extraText} ${sku}`;
  return {
    openBox: CONDITION_PATTERNS.openBox.test(haystack),
    refurbished: CONDITION_PATTERNS.refurbished.test(haystack),
    used: CONDITION_PATTERNS.used.test(haystack) || /-USE$/i.test(sku),
    isAlternateCondition:
      CONDITION_PATTERNS.openBox.test(haystack) ||
      CONDITION_PATTERNS.refurbished.test(haystack) ||
      CONDITION_PATTERNS.used.test(haystack) ||
      /-USE$/i.test(sku),
  };
}

function classifyBhListingCategory({ title = "", category = "", sku = "" } = {}) {
  const haystack = `${title} ${category}`.toLowerCase();

  if (CONDITION_PATTERNS.openBox.test(haystack)) {
    return "open_box";
  }
  if (CONDITION_PATTERNS.used.test(haystack) || /-USE$/i.test(sku)) {
    return "used";
  }
  if (CONDITION_PATTERNS.refurbished.test(haystack)) {
    return "refurbished";
  }

  const looksPrebuilt =
    /\bgaming pc\b|\bdesktop computer\b|\btower pc\b|\ball-in-one\b|\bworkstation pc\b/i.test(
      haystack
    );
  const looksAccessory =
    /\b(cable|adapter|bracket|riser|backplate|mounting kit|thermal paste)\b/i.test(
      haystack
    );
  const looksGpu =
    /\bgraphics card\b|\bvideo card\b|\bgeforce rtx\b|\bradeon rx\b|\bworkstation graphics\b/i.test(
      haystack
    ) || /graphic cards|graphics cards/i.test(category);

  if (looksGpu && !looksPrebuilt) {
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

function classifyBhNetworkResponse(url) {
  if (/\/api\//i.test(url)) {
    return "bh_api";
  }
  if (/search_results|\/c\/search/i.test(url)) {
    return "search_document";
  }
  if (/\/c\/product\//i.test(url)) {
    return "product_document";
  }
  if (/bhphotovideo\.com/i.test(url)) {
    return "other_bh";
  }

  return "other";
}

function enrichBhProducts(products = []) {
  return products.map((product) => {
    const identity = assessBhProductIdentity({
      sku: product.sku,
      url: product.url,
    });
    const listingCategory = classifyBhListingCategory({
      title: product.title,
      category: product.category,
      sku: product.sku,
    });
    const condition = classifyBhListingCondition(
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

function summarizeBhAccessPhase({ block = {}, httpStatus = null, finalUrl = null } = {}) {
  return {
    headlessWorks: false,
    headedWorks: false,
    searchReachable: !block.blocked && httpStatus === 200,
    cloudflare: block.reasons.some((reason) =>
      /cloudflare|turnstile|http_403/.test(reason)
    ),
    captcha: block.reasons.some((reason) => /captcha|turnstile/.test(reason)),
    rateLimited: block.reasons.includes("rate_limited") || httpStatus === 429,
    blocked: block.blocked,
    blockReasons: block.reasons,
    finalUrl,
    httpStatus,
    phasePassed: !block.blocked && httpStatus === 200,
  };
}

function summarizeBhRecon({
  products = [],
  pagination = {},
  block = {},
  access = {},
  networkResponses = [],
} = {}) {
  const enriched = enrichBhProducts(products);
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
    listingCategoryCounts: listingCounts,
    pagination,
    block,
    access,
    networkResponses,
    products: enriched,
  };
}

function assessBhHealthSuitability(summary = {}) {
  return {
    checks: [
      {
        signal: "selector_drift",
        observable: summary.productCount > 0,
        note: "Zero parsed /c/product/ links after successful page load indicates drift",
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
        note: "Track high-confidence bh:product:{sku}-REG extraction rate",
      },
      {
        signal: "pricing_failures",
        observable: summary.priceCoverage != null,
        note: "Sudden drop in priceCoverage indicates listing parser or Aperture markup change",
      },
    ],
  };
}

function estimateBhProductionReadiness(summary = {}, access = {}) {
  let score = 0;

  if (access.headlessWorks || access.headedWorks) score += 20;
  if (access.phasePassed) score += 10;
  if (summary.priceCoverage >= 0.9) score += 25;
  else if (summary.priceCoverage >= 0.5) score += 12;
  if (summary.highConfidenceIdentityCount >= summary.productCount * 0.8) score += 20;
  if (summary.pagination?.hasNextLink || summary.pagination?.totalResults) score += 10;
  if (summary.standaloneGpuCount > 0) score += 15;

  let recommendation = "NOT SUITABLE";
  if (score >= 75 && access.phasePassed) {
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
  BH_HOST,
  BH_BASE_URL,
  DEFAULT_SEARCH_QUERY,
  CATEGORIES,
  PRODUCT_SKU_IN_URL_PATTERN,
  buildBhSearchUrl,
  buildBhCategoryUrl,
  buildBhProductUrl,
  extractBhSkuFromUrl,
  buildBhProductKey,
  assessBhProductIdentity,
  detectBhBlockPage,
  parseBhPrice,
  parseProductsFromHtmlLinks,
  parseProductsFromListingHtml,
  parseProductsFromLdJson,
  mergeBhProducts,
  parseProductsFromSearchHtml,
  extractBhPaginationFromHtml,
  classifyBhListingCategory,
  classifyBhListingCondition,
  classifyBhNetworkResponse,
  enrichBhProducts,
  summarizeBhAccessPhase,
  summarizeBhRecon,
  assessBhHealthSuitability,
  estimateBhProductionReadiness,
};
