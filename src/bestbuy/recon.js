const { parsePrice } = require("../price");

const BESTBUY_HOST = "www.bestbuy.com";
const BESTBUY_BASE_URL = `https://${BESTBUY_HOST}`;
const BESTBUY_SKU_IN_URL_PATTERN = /\/site\/[^/]+\/(\d+)\.p(?:\?|$|\/)/i;
const BESTBUY_SKU_FALLBACK_PATTERN = /\/(\d{6,})\.p(?:\?|$|\/)/i;
const BESTBUY_PRODUCT_URL_PATTERN =
  /\/product\/[^/]+\/(?:sku\/)?(\d{6,})(?:\/|$|\?)/i;
const APOLLO_PUSH_MARKER = 'ApolloSSRDataTransport")] ??= []).push(';

const BLOCK_PATTERNS = [
  { code: "access_denied", pattern: /access denied|forbidden|403 forbidden/i },
  { code: "captcha", pattern: /captcha|verify you are human|i'?m not a robot/i },
  {
    code: "bot_protection",
    pattern:
      /bot detection|unusual traffic|automated access|perimeterx|akamai|datadome|distil networks/i,
  },
  {
    code: "cloudflare_challenge",
    pattern:
      /just a moment|performing security verification|cloudflare|turnstile|ray id:/i,
  },
  {
    code: "region_prompt",
    pattern:
      /select (your )?country|choose (your )?country|visit best buy canada|not available in your country|geographic restriction/i,
  },
  {
    code: "something_went_wrong",
    pattern: /something went wrong|we'?re sorry|page not found|temporarily unavailable/i,
  },
];

const CONDITION_PATTERNS = {
  openBox: /\bopen[-\s]?box\b/i,
  refurbished: /\brefurb(?:ished)?\b/i,
  marketplace: /\bmarketplace\b|\bsold by\b|\bthird[-\s]?party seller\b/i,
};

const SOURCE_PRIORITY = {
  apollo_ssr: 5,
  embedded_json: 4,
  network: 3,
  suggest_products_fragment: 2,
  html_links: 1,
  dom: 0,
};

const PRICE_SOURCE_PRIORITY = {
  api: 4,
  pdp_xhr: 3,
  pdp_ssr: 2,
  search_ssr: 1,
  none: 0,
};

const DEFAULT_ENRICHMENT_LIMIT = 8;
const DEFAULT_ENRICHMENT_DELAY_MS = 2000;

function walkJson(value, visit) {
  if (Array.isArray(value)) {
    for (const item of value) {
      walkJson(item, visit);
    }
    return;
  }

  if (!value || typeof value !== "object") {
    return;
  }

  visit(value);
  for (const nested of Object.values(value)) {
    walkJson(nested, visit);
  }
}

function extractJsonObjectFromHtml(html, openIndex) {
  if (html[openIndex] !== "{") {
    return null;
  }

  let depth = 0;
  for (let end = openIndex; end < html.length; end += 1) {
    const ch = html[end];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const raw = html.slice(openIndex, end + 1).replace(/\bundefined\b/g, "null");
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function extractApolloSsrPushes(html) {
  const pushes = [];
  let searchFrom = 0;

  while (true) {
    const start = html.indexOf(APOLLO_PUSH_MARKER, searchFrom);
    if (start === -1) {
      break;
    }

    const jsonStart = start + APOLLO_PUSH_MARKER.length;
    const parsed = extractJsonObjectFromHtml(html, jsonStart);
    if (parsed) {
      pushes.push(parsed);
    }

    searchFrom = jsonStart + 1;
  }

  return pushes;
}

function extractBestBuySkuFromUrl(url) {
  if (!url) {
    return null;
  }

  const normalized = String(url);
  const productMatch = normalized.match(BESTBUY_PRODUCT_URL_PATTERN);
  if (productMatch) {
    return productMatch[1];
  }

  const primary = normalized.match(BESTBUY_SKU_IN_URL_PATTERN);
  if (primary) {
    return primary[1];
  }

  const fallback = normalized.match(BESTBUY_SKU_FALLBACK_PATTERN);
  return fallback ? fallback[1] : null;
}

function normalizeBestBuyUrl(url) {
  if (!url) {
    return null;
  }

  return buildBestBuyProductPageUrl({ url });
}

function buildBestBuyProductPageUrl({ sku = null, url = null, relativePdp = null } = {}) {
  const candidates = [url, relativePdp].filter(Boolean);

  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = new URL(candidate, BESTBUY_BASE_URL);
    } catch {
      continue;
    }

    if (!parsed.hostname.endsWith("bestbuy.com")) {
      continue;
    }

    parsed.hash = "";
    parsed.search = "";
    parsed.hostname = BESTBUY_HOST;
    parsed.protocol = "https:";

    const pathname = parsed.pathname;
    const siteMatch = pathname.match(/\/site\/([^/]+)\/(\d+)\.p$/i);
    if (siteMatch) {
      return `${BESTBUY_BASE_URL}/site/${siteMatch[1]}/${siteMatch[2]}.p`;
    }

    if (/\/product\/[^/]+\/sku\/\d+$/i.test(pathname)) {
      return `${BESTBUY_BASE_URL}${pathname}`;
    }

    if (/\/product\/[^/]+\/[^/]+$/i.test(pathname) && sku) {
      return `${BESTBUY_BASE_URL}${pathname}/sku/${sku}`;
    }

    if (pathname.includes("/product/")) {
      return `${BESTBUY_BASE_URL}${pathname}`;
    }
  }

  if (sku) {
    return `${BESTBUY_BASE_URL}/site/product/${sku}.p`;
  }

  return null;
}

function buildBestBuyProductKey(sku) {
  if (!sku) {
    return null;
  }

  return `bestbuy:sku:${String(sku).trim()}`;
}

function assessBestBuyProductIdentity({ sku, url }) {
  const skuFromUrl = extractBestBuySkuFromUrl(url);
  const resolvedSku = sku ?? skuFromUrl;

  if (!resolvedSku) {
    return {
      sku: null,
      productKey: null,
      confidence: "none",
      reason: "No SKU found in URL or payload",
    };
  }

  if (sku && skuFromUrl && String(sku) !== String(skuFromUrl)) {
    return {
      sku: resolvedSku,
      productKey: buildBestBuyProductKey(resolvedSku),
      confidence: "low",
      reason: "SKU mismatch between payload and URL",
    };
  }

  if (skuFromUrl) {
    return {
      sku: resolvedSku,
      productKey: buildBestBuyProductKey(resolvedSku),
      confidence: "high",
      reason: "SKU extracted from canonical Best Buy product URL",
    };
  }

  return {
    sku: resolvedSku,
    productKey: buildBestBuyProductKey(resolvedSku),
    confidence: "medium",
    reason: "SKU present in payload but URL pattern not verified",
  };
}

function detectBestBuyBlockPage({ bodyText = "", title = "", html = "", httpStatus = null }) {
  const visibleText = `${title}\n${bodyText}`.slice(0, 200000);
  const matches = [];

  for (const entry of BLOCK_PATTERNS) {
    if (entry.pattern.test(visibleText)) {
      matches.push(entry.code);
    }
  }

  if (httpStatus === 403) {
    matches.push("http_403");
  }
  if (httpStatus === 503) {
    matches.push("http_503");
  }

  return {
    blocked: matches.length > 0,
    reasons: [...new Set(matches)],
  };
}

function parseBestBuyPrice(text) {
  if (text == null) {
    return null;
  }

  let cleaned = String(text)
    .replace(/\bsave\b[\s\S]*$/i, "")
    .trim();

  const yourPriceMatch = cleaned.match(/\byour price\b\s*\$?([\d,]+(?:\.\d{2})?)/i);
  if (yourPriceMatch) {
    return parsePrice(yourPriceMatch[1]);
  }

  cleaned = cleaned.replace(/^\s*was\s+/i, "").trim();
  return parsePrice(cleaned);
}

function extractBestBuyPriceFromNode(node) {
  if (!node || typeof node !== "object") {
    return null;
  }

  if (node.customerPrice != null) {
    return Number(node.customerPrice);
  }

  if (node.displayableCustomerPrice != null) {
    return Number(node.displayableCustomerPrice);
  }

  if (node.price?.customerPrice != null) {
    return Number(node.price.customerPrice);
  }

  return null;
}

function classifyBestBuyListingCondition(title, extraText = "") {
  const haystack = `${title ?? ""} ${extraText ?? ""}`;
  const flags = {
    openBox: CONDITION_PATTERNS.openBox.test(haystack),
    refurbished: CONDITION_PATTERNS.refurbished.test(haystack),
    marketplace: CONDITION_PATTERNS.marketplace.test(haystack),
  };

  return {
    ...flags,
    isAlternateCondition: flags.openBox || flags.refurbished || flags.marketplace,
  };
}

function classifyBestBuyListingCategory({ title = "", whatItIs = [], extraText = "" }) {
  const types = Array.isArray(whatItIs) ? whatItIs : whatItIs ? [whatItIs] : [];
  const haystack = `${title} ${types.join(" ")} ${extraText}`.toLowerCase();

  const isGraphicsCard = types.some((entry) => /graphics card|video card/i.test(entry));
  const isPrebuiltType = types.some((entry) =>
    /desktop computer|laptop computer|gaming pc|all-in-one|tablet/i.test(entry)
  );
  const looksPrebuilt =
    isPrebuiltType ||
    /\bgaming pc\b|\bdesktop computer\b|\blaptop computer\b|\btower pc\b|\ball-in-one\b|\baio\b/i.test(
      haystack
    );
  const looksAccessory =
    /\bcable\b|\bbracket\b|\briser\b|\bbackplate\b|\bthermal paste\b|\bpower supply\b|\bpsu\b|\bmount\b/i.test(
      haystack
    );

  if (isGraphicsCard && !looksPrebuilt) {
    return "standalone_gpu";
  }
  if (looksPrebuilt) {
    return "prebuilt";
  }
  if (looksAccessory) {
    return "accessory";
  }
  if (/geforce rtx 5070 ti|graphics card|video card|\brtx 5070 ti\b/i.test(haystack)) {
    return "standalone_gpu";
  }

  return "other";
}

function isFallbackBestBuyProductUrl(url, sku) {
  if (!url || !sku) {
    return false;
  }

  return (
    url === `${BESTBUY_BASE_URL}/site/product/${sku}.p` ||
    url === `${BESTBUY_BASE_URL}/site/-/${sku}.p`
  );
}

function mergeBestBuyProductRecord(existing = {}, incoming = {}) {
  const sku = incoming.sku ?? existing.sku ?? null;
  const incomingUrl =
    incoming.url && !isFallbackBestBuyProductUrl(incoming.url, sku)
      ? incoming.url
      : null;
  const existingUrl =
    existing.url && !isFallbackBestBuyProductUrl(existing.url, sku)
      ? existing.url
      : null;

  return {
    ...existing,
    ...incoming,
    sku,
    title: incoming.title ?? existing.title ?? null,
    url: incomingUrl ?? existingUrl ?? incoming.url ?? existing.url ?? null,
    relativePdp: incoming.relativePdp ?? existing.relativePdp ?? null,
    whatItIs: incoming.whatItIs?.length ? incoming.whatItIs : existing.whatItIs ?? [],
    category: incoming.category ?? existing.category ?? null,
    conditionType: incoming.conditionType ?? existing.conditionType ?? null,
    openBoxCondition:
      incoming.openBoxCondition ?? existing.openBoxCondition ?? null,
    price: incoming.price ?? existing.price ?? null,
    source: incoming.source ?? existing.source ?? "apollo_ssr",
  };
}

function normalizeBestBuyParsedProduct(raw) {
  const sku = raw.sku ? String(raw.sku) : null;
  const url = buildBestBuyProductPageUrl({
    sku,
    url: raw.url ?? null,
    relativePdp: raw.relativePdp ?? null,
  });

  return {
    sku,
    title: raw.title ?? null,
    price: raw.price ?? null,
    url,
    relativePdp: raw.relativePdp ?? null,
    whatItIs: raw.whatItIs ?? [],
    category: raw.category ?? raw.whatItIs?.[0] ?? null,
    conditionType: raw.conditionType ?? null,
    openBoxCondition: raw.openBoxCondition ?? null,
    source: raw.source ?? "unknown",
    responseKind: raw.responseKind ?? null,
    responseUrl: raw.responseUrl ?? null,
  };
}

function buildRecordFromSearchProduct(product, priceNode = null) {
  if (!product?.skuId) {
    return null;
  }

  const title = product.name?.short ?? product.name?.title ?? null;
  const condition = classifyBestBuyListingCondition(
    title,
    product.openBoxCondition ?? priceNode?.openBoxCondition ?? ""
  );

  return normalizeBestBuyParsedProduct({
    sku: String(product.skuId),
    title,
    url: product.url?.skuSpecificUrl ?? product.url?.pdp ?? null,
    relativePdp: product.url?.relativePdp ?? null,
    price: extractBestBuyPriceFromNode(priceNode ?? product.price),
    whatItIs: product.whatItIs ?? [],
    category: product.whatItIs?.[0] ?? null,
    conditionType: product.condition?.type ?? null,
    openBoxCondition:
      product.openBoxCondition ?? priceNode?.openBoxCondition ?? null,
    source: "apollo_ssr",
    ...condition,
  });
}

function parseProductsFromApolloSsr(html) {
  const products = new Map();
  const prices = new Map();

  for (const push of extractApolloSsrPushes(html)) {
    walkJson(push, (node) => {
      if (node.__typename === "SearchProduct" && node.product?.skuId) {
        const record = buildRecordFromSearchProduct(node.product, node.price);
        if (record) {
          products.set(
            record.sku,
            mergeBestBuyProductRecord(products.get(record.sku) ?? {}, record)
          );
        }
      }

      if (node.__typename === "ItemPrice" && node.skuId) {
        prices.set(String(node.skuId), node);
      }

      if (node.__typename === "InboundBuyingOption" && node.product?.skuId) {
        const record = buildRecordFromSearchProduct(
          node.product,
          node.product.price ?? node.price
        );
        if (record) {
          products.set(
            record.sku,
            mergeBestBuyProductRecord(products.get(record.sku) ?? {}, record)
          );
        }
      }
    });
  }

  for (const [sku, priceNode] of prices.entries()) {
    const existing =
      products.get(sku) ??
      normalizeBestBuyParsedProduct({ sku, source: "apollo_ssr" });
    products.set(
      sku,
      mergeBestBuyProductRecord(existing, {
        sku,
        price: existing.price ?? extractBestBuyPriceFromNode(priceNode),
        openBoxCondition:
          existing.openBoxCondition ?? priceNode.openBoxCondition ?? null,
        source: "apollo_ssr",
      })
    );
  }

  return [...products.values()];
}

function parseProductsFromSuggestProductsFragment(payload) {
  const products = [];

  for (const item of payload?.products ?? []) {
    const sku = item.skuid ?? item.skuId ?? null;
    if (!sku) {
      continue;
    }

    const title = item.skushortlabel ?? item.altText ?? null;
    const relativeUrl = item.pdpUrl ?? null;

    products.push(
      normalizeBestBuyParsedProduct({
        sku: String(sku),
        title,
        url: relativeUrl ? `${BESTBUY_BASE_URL}${relativeUrl}` : null,
        price: null,
        source: "suggest_products_fragment",
      })
    );
  }

  return products;
}

function parseProductsFromEmbeddedJson(html) {
  const apolloProducts = parseProductsFromApolloSsr(html);
  if (apolloProducts.length > 0) {
    return apolloProducts;
  }

  const products = [];
  const seen = new Set();

  const skuBlocks = html.matchAll(
    /"skuId"\s*:\s*"?(\d{6,})"?[\s\S]{0,1200}?"(?:names|name)"\s*:\s*\{[\s\S]{0,400}?"short"\s*:\s*"((?:\\.|[^"\\])*)"/gi
  );

  for (const match of skuBlocks) {
    const sku = match[1];
    if (seen.has(sku)) {
      continue;
    }
    seen.add(sku);

    const title = match[2].replace(/\\"/g, '"').replace(/\\u0026/g, "&");
    products.push(
      normalizeBestBuyParsedProduct({
        sku,
        title,
        price: null,
        source: "embedded_json",
      })
    );
  }

  const priceBlocks = html.matchAll(
    /"skuId"\s*:\s*"?(\d{6,})"?[\s\S]{0,800}?"customerPrice"\s*:\s*([\d.]+)/gi
  );

  const priceBySku = new Map();
  for (const match of priceBlocks) {
    priceBySku.set(match[1], Number(match[2]));
  }

  for (const product of products) {
    if (priceBySku.has(product.sku)) {
      product.price = priceBySku.get(product.sku);
    }
  }

  return products;
}

function parseProductsFromHtmlLinks(html) {
  const products = [];
  const seen = new Set();
  const linkPattern =
    /href="([^"]*(?:\/site\/[^"]+\/(\d+)\.p|\/product\/[^"]+\/sku\/(\d+))[^"]*)"/gi;

  for (const match of html.matchAll(linkPattern)) {
    const sku = match[2] ?? match[3];
    if (!sku || seen.has(sku)) {
      continue;
    }
    seen.add(sku);

    const href = match[1].startsWith("http")
      ? match[1]
      : `${BESTBUY_BASE_URL}${match[1]}`;

    products.push(
      normalizeBestBuyParsedProduct({
        sku,
        url: normalizeBestBuyUrl(href),
        source: "html_links",
      })
    );
  }

  return products;
}

function classifyBestBuyNetworkResponse(url) {
  if (/suggest\/v1\/fragment\/products\/www/i.test(url)) {
    return "suggest_products_fragment";
  }
  if (/suggest\/v1\/fragment\/suggest\/www/i.test(url)) {
    return "suggest_autocomplete";
  }
  if (/searchpage\.jsp/i.test(url)) {
    return "search_document";
  }
  if (/pricing|priceview|itemprice/i.test(url)) {
    return "pricing_api";
  }
  if (/fel-api\.prod\.browse\.bestbuy\.com/i.test(url)) {
    return "browse_api";
  }
  if (/\/product\//i.test(url)) {
    return "product_document";
  }
  if (/bestbuy\.com/i.test(url)) {
    return "other_bestbuy_json";
  }

  return "other";
}

function parseBestBuyNetworkResponse(url, payload, html = "") {
  const kind = classifyBestBuyNetworkResponse(url);

  switch (kind) {
    case "suggest_products_fragment":
      return parseProductsFromSuggestProductsFragment(payload).map((product) => ({
        ...product,
        responseKind: kind,
        responseUrl: url,
      }));
    case "search_document":
      return parseProductsFromSearchHtml(html || payload).map((product) => ({
        ...product,
        responseKind: kind,
        responseUrl: url,
      }));
    case "suggest_autocomplete":
    case "pricing_api":
    case "other_bestbuy_json":
      if (typeof payload === "string") {
        return parseProductsFromEmbeddedJson(payload).map((product) => ({
          ...product,
          responseKind: kind,
          responseUrl: url,
        }));
      }
      if (payload && typeof payload === "object") {
        return parseProductsFromEmbeddedJson(JSON.stringify(payload)).map(
          (product) => ({
            ...product,
            responseKind: kind,
            responseUrl: url,
          })
        );
      }
      return [];
    default:
      return [];
  }
}

function parseProductsFromSearchHtml(html) {
  const apolloProducts = parseProductsFromApolloSsr(html);
  const embeddedProducts = parseProductsFromEmbeddedJson(html);
  const linkProducts = parseProductsFromHtmlLinks(html);

  return mergeBestBuyProducts(
    linkProducts,
    mergeBestBuyProducts(embeddedProducts, apolloProducts)
  );
}

function sourcePriority(source = "") {
  const primary = String(source).split("+")[0];
  return SOURCE_PRIORITY[primary] ?? 0;
}

function mergeBestBuyProducts(primary, secondary) {
  const bySku = new Map();

  for (const rawProduct of [...primary, ...secondary]) {
    const product = normalizeBestBuyParsedProduct(rawProduct);
    if (!product.sku) {
      continue;
    }

    const existing = bySku.get(product.sku);
    if (!existing) {
      bySku.set(product.sku, product);
      continue;
    }

    const merged = mergeBestBuyProductRecord(existing, product);
    merged.responseKind = product.responseKind ?? existing.responseKind ?? null;
    merged.responseUrl = product.responseUrl ?? existing.responseUrl ?? null;
    merged.source = [existing.source, product.source]
      .filter(Boolean)
      .filter((value, index, array) => array.indexOf(value) === index)
      .join("+");

    bySku.set(product.sku, merged);
  }

  return [...bySku.values()];
}

function buildBestBuySuggestFragmentUrl(skuIds = []) {
  const ids = [...new Set(skuIds.map((sku) => String(sku).trim()).filter(Boolean))];
  if (ids.length === 0) {
    return null;
  }

  return `${BESTBUY_BASE_URL}/suggest/v1/fragment/products/www?skuids=${ids.join(",")}`;
}

function classifyBestBuyEnrichmentError(message = "") {
  const text = String(message);

  if (/ERR_HTTP2_PROTOCOL_ERROR|HTTP2_PROTOCOL_ERROR|http2/i.test(text)) {
    return { code: "pdp_http2_error", blocked: true };
  }
  if (/timeout|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(text)) {
    return { code: "pdp_timeout", blocked: true };
  }
  if (/403|forbidden|access denied|captcha|bot detection|unusual traffic/i.test(text)) {
    return { code: "pdp_access_denied", blocked: true };
  }
  if (/net::ERR_|ENOTFOUND|ECONNRESET|Failed to fetch/i.test(text)) {
    return { code: "pdp_network_error", blocked: true };
  }

  return { code: "pdp_error", blocked: false };
}

function preferJsonProductsOverDom(jsonProducts, domProducts) {
  return mergeBestBuyProducts(domProducts, jsonProducts);
}

function buildBestBuySearchPageUrl(searchUrl, pageNumber = 1) {
  const parsed = new URL(searchUrl, BESTBUY_BASE_URL);

  if (pageNumber <= 1) {
    parsed.searchParams.delete("cp");
  } else {
    parsed.searchParams.set("cp", String(pageNumber));
  }

  return parsed.toString();
}

function parseBestBuyPaginationFromUrl(url) {
  const parsed = new URL(url, BESTBUY_BASE_URL);
  const currentPage = Number(parsed.searchParams.get("cp")) || 1;

  return {
    currentPage,
    pageParam: "cp",
    query: parsed.searchParams.get("st") ?? parsed.searchParams.get("id") ?? null,
    searchParams: Object.fromEntries(parsed.searchParams.entries()),
  };
}

function decodeHtmlEntities(value) {
  return String(value)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractBestBuyPaginationFromHtml(html, currentUrl) {
  const info = parseBestBuyPaginationFromUrl(currentUrl);
  const nextHref =
    html.match(/class="[^"]*sku-list-page-next[^"]*"[^>]*href="([^"]+)"/i)?.[1] ??
    html.match(/aria-label="Next page"[^>]*href="([^"]+)"/i)?.[1] ??
    null;

  let nextPageUrl = null;
  if (nextHref) {
    const decoded = decodeHtmlEntities(nextHref);
    nextPageUrl = decoded.startsWith("http")
      ? decoded
      : `${BESTBUY_BASE_URL}${decoded}`;
  } else {
    nextPageUrl = buildBestBuySearchPageUrl(currentUrl, info.currentPage + 1);
  }

  return {
    ...info,
    nextPageUrl,
    hasNextLink: Boolean(nextHref),
    paginationStable: info.pageParam === "cp",
  };
}

function describeBestBuyResponseFields(products) {
  const fields = new Set();

  for (const product of products) {
    for (const key of [
      "sku",
      "title",
      "price",
      "url",
      "whatItIs",
      "category",
      "conditionType",
      "openBoxCondition",
    ]) {
      const value = product[key];
      if (value == null) {
        continue;
      }
      if (Array.isArray(value) && value.length === 0) {
        continue;
      }
      fields.add(key);
    }
  }

  return [...fields].sort();
}

function enrichBestBuyParsedProducts(products) {
  return products.map((product) => {
    const normalized = normalizeBestBuyParsedProduct(product);
    const listingCategory = classifyBestBuyListingCategory({
      title: normalized.title,
      whatItIs: normalized.whatItIs,
      extraText: product.cardText ?? "",
    });
    const condition = classifyBestBuyListingCondition(
      normalized.title,
      product.cardText ?? normalized.openBoxCondition ?? ""
    );
    const identity = assessBestBuyProductIdentity({
      sku: normalized.sku,
      url: normalized.url,
    });

    return {
      ...normalized,
      identity,
      listingCategory,
      condition,
    };
  });
}

function detectBestBuyProductPageBlock(context) {
  const block = detectBestBuyBlockPage(context);
  const haystack = `${context.title ?? ""}\n${context.bodyText ?? ""}`.toLowerCase();

  if (/product not found|we couldn't find that page|page unavailable/i.test(haystack)) {
    block.blocked = true;
    block.reasons.push("product_not_found");
  }

  return block;
}

function parseProductPageFromApolloSsr(html, targetSku) {
  const sku = String(targetSku);
  let priceNode = null;
  let productNode = null;

  for (const push of extractApolloSsrPushes(html)) {
    walkJson(push, (node) => {
      if (node.__typename === "ItemPrice" && String(node.skuId) === sku) {
        priceNode = node;
      }

      if (
        (node.__typename === "Product" || node.__typename === "SearchProduct") &&
        node.product?.skuId &&
        String(node.product.skuId) === sku
      ) {
        productNode = node.product;
      } else if (node.__typename === "Product" && String(node.skuId) === sku) {
        productNode = node;
      }
    });
  }

  if (!priceNode && !productNode) {
    return null;
  }

  const title = productNode?.name?.short ?? productNode?.name?.title ?? null;

  return {
    sku,
    title,
    price: extractBestBuyPriceFromNode(priceNode ?? productNode?.price),
    whatItIs: productNode?.whatItIs ?? [],
    conditionType: productNode?.condition?.type ?? null,
    openBoxCondition:
      priceNode?.openBoxCondition ?? productNode?.openBoxCondition ?? null,
    source: "pdp_ssr",
  };
}

function parseBestBuyPdpNetworkResponse(url, payload, targetSku) {
  const sku = String(targetSku);
  const kind = classifyBestBuyNetworkResponse(url);
  let price = null;
  let openBoxCondition = null;

  if (payload && typeof payload === "object") {
    walkJson(payload, (node) => {
      if (node.__typename === "ItemPrice" && String(node.skuId) === sku) {
        price = extractBestBuyPriceFromNode(node);
        openBoxCondition = node.openBoxCondition ?? openBoxCondition;
      }
    });
  }

  if (price == null && payload) {
    const embedded = parseProductsFromEmbeddedJson(
      typeof payload === "string" ? payload : JSON.stringify(payload)
    );
    const match = embedded.find((product) => product.sku === sku);
    if (match?.price != null) {
      price = match.price;
      openBoxCondition = match.openBoxCondition ?? openBoxCondition;
    }
  }

  if (price == null) {
    return null;
  }

  const source = kind === "pricing_api" || kind === "browse_api" ? "api" : "pdp_xhr";

  return {
    sku,
    price,
    openBoxCondition,
    source,
    responseKind: kind,
    responseUrl: url,
  };
}

function mergeBestBuyPriceSources(sources = {}) {
  let winner = { price: null, priceSource: "none" };

  for (const [source, price] of Object.entries(sources)) {
    if (price == null || !Number.isFinite(Number(price))) {
      continue;
    }

    const normalizedSource = source in PRICE_SOURCE_PRIORITY ? source : "none";
    if (
      PRICE_SOURCE_PRIORITY[normalizedSource] >
      PRICE_SOURCE_PRIORITY[winner.priceSource]
    ) {
      winner = {
        price: Number(price),
        priceSource: normalizedSource,
      };
    }
  }

  return winner;
}

function selectStandaloneGpusForEnrichment(products, limit = DEFAULT_ENRICHMENT_LIMIT) {
  return enrichBestBuyParsedProducts(products)
    .filter((product) => product.listingCategory === "standalone_gpu")
    .sort((left, right) => {
      const leftNeedsPrice = left.price == null ? 0 : 1;
      const rightNeedsPrice = right.price == null ? 0 : 1;
      if (leftNeedsPrice !== rightNeedsPrice) {
        return leftNeedsPrice - rightNeedsPrice;
      }

      const leftNeedsUrl = isFallbackBestBuyProductUrl(left.url, left.sku) ? 0 : 1;
      const rightNeedsUrl = isFallbackBestBuyProductUrl(right.url, right.sku) ? 0 : 1;
      if (leftNeedsUrl !== rightNeedsUrl) {
        return leftNeedsUrl - rightNeedsUrl;
      }

      return String(left.sku).localeCompare(String(right.sku));
    })
    .slice(0, limit);
}

function buildBestBuyEnrichmentRow(product, enrichment = {}) {
  const listingCategory =
    product.listingCategory ??
    classifyBestBuyListingCategory({
      title: product.title,
      whatItIs: product.whatItIs ?? [],
    });
  const condition = classifyBestBuyListingCondition(
    enrichment.title ?? product.title,
    enrichment.openBoxCondition ?? product.openBoxCondition ?? ""
  );
  const searchPrice = product.price ?? null;
  const merged = mergeBestBuyPriceSources({
    search_ssr: searchPrice,
    pdp_ssr: enrichment.pdpSsrPrice ?? null,
    pdp_xhr: enrichment.pdpXhrPrice ?? null,
    api: enrichment.apiPrice ?? null,
  });

  return {
    skuId: product.sku,
    title: enrichment.title ?? product.title ?? null,
    url:
      product.url ??
      buildBestBuyProductPageUrl({
        sku: product.sku,
        url: product.url,
        relativePdp: product.relativePdp,
      }),
    searchPrice,
    enrichedPrice:
      merged.priceSource === "search_ssr" ? null : merged.price,
    finalPrice: merged.price,
    priceSource: merged.priceSource,
    openBoxCondition:
      enrichment.openBoxCondition ?? product.openBoxCondition ?? null,
    openBox: condition.openBox,
    refurbished: condition.refurbished,
    marketplace: condition.marketplace,
    listingCategory,
    blockReasons: enrichment.blockReasons ?? [],
    error: enrichment.error ?? null,
    errorCode: enrichment.errorCode ?? null,
  };
}

function summarizeBestBuyPriceEnrichment(rows, durationMs = 0) {
  const standaloneRows = rows.filter(
    (row) => row.listingCategory === "standalone_gpu"
  );
  const count = standaloneRows.length || 1;

  const withSearchPrice = standaloneRows.filter((row) => row.searchPrice != null).length;
  const withEnrichedPrice = standaloneRows.filter(
    (row) =>
      row.enrichedPrice != null &&
      row.priceSource !== "search_ssr" &&
      row.priceSource !== "none"
  ).length;
  const withFinalPrice = standaloneRows.filter((row) => row.finalPrice != null).length;
  const missingSearchPriceRows = standaloneRows.filter((row) => row.searchPrice == null);
  const missingSearchCount = missingSearchPriceRows.length || 1;
  const withFinalAfterMissingSearch = missingSearchPriceRows.filter(
    (row) => row.finalPrice != null
  ).length;
  const blocked = rows.filter((row) => row.blockReasons?.length > 0).length;
  const errored = rows.filter((row) => row.error).length;
  const pdpAccessBlocked = rows.filter((row) =>
    /pdp_http2_error|pdp_timeout|pdp_access_denied|pdp_network_error/.test(
      row.errorCode ?? ""
    )
  ).length;

  return {
    standaloneGpuCount: standaloneRows.length,
    attemptedCount: rows.length,
    searchPriceCoverage: withSearchPrice / count,
    enrichedPriceCoverage: withEnrichedPrice / count,
    finalPriceCoverage: withFinalPrice / count,
    missingSearchPriceCount: missingSearchPriceRows.length,
    missingSearchFinalCoverage: withFinalAfterMissingSearch / missingSearchCount,
    blockedCount: blocked,
    errorCount: errored,
    pdpAccessBlockedCount: pdpAccessBlocked,
    durationMs,
    productionReady:
      withEnrichedPrice / count >= 0.8 ||
      (missingSearchPriceRows.length > 0 &&
        withFinalAfterMissingSearch / missingSearchCount >= 0.8),
    keepInRecon:
      withFinalPrice / count < 0.5 &&
      (missingSearchPriceRows.length === 0 ||
        withFinalAfterMissingSearch / missingSearchCount < 0.5),
    rows,
  };
}

function summarizeBestBuyRecon({
  domProducts = [],
  jsonProducts = [],
  networkResponses = [],
}) {
  const enriched = enrichBestBuyParsedProducts(
    preferJsonProductsOverDom(jsonProducts, domProducts)
  );

  const counts = enriched.reduce(
    (acc, product) => {
      acc.listingCategory[product.listingCategory] =
        (acc.listingCategory[product.listingCategory] ?? 0) + 1;
      return acc;
    },
    { listingCategory: {} }
  );

  return {
    domCount: domProducts.length,
    jsonCount: jsonProducts.length,
    mergedCount: enriched.length,
    withSku: enriched.filter((product) => product.sku).length,
    withPrice: enriched.filter((product) => product.price != null).length,
    withTitle: enriched.filter((product) => product.title).length,
    standaloneGpuCount: enriched.filter(
      (product) => product.listingCategory === "standalone_gpu"
    ).length,
    prebuiltCount: enriched.filter(
      (product) => product.listingCategory === "prebuilt"
    ).length,
    accessoryCount: enriched.filter(
      (product) => product.listingCategory === "accessory"
    ).length,
    otherCount: enriched.filter((product) => product.listingCategory === "other")
      .length,
    listingCategoryCounts: counts.listingCategory,
    networkResponses,
    products: enriched,
  };
}

module.exports = {
  APOLLO_PUSH_MARKER,
  BESTBUY_HOST,
  BESTBUY_SKU_IN_URL_PATTERN,
  BLOCK_PATTERNS,
  DEFAULT_ENRICHMENT_LIMIT,
  DEFAULT_ENRICHMENT_DELAY_MS,
  PRICE_SOURCE_PRIORITY,
  extractApolloSsrPushes,
  extractBestBuySkuFromUrl,
  normalizeBestBuyUrl,
  buildBestBuyProductPageUrl,
  buildBestBuySuggestFragmentUrl,
  buildBestBuyProductKey,
  assessBestBuyProductIdentity,
  detectBestBuyBlockPage,
  detectBestBuyProductPageBlock,
  parseBestBuyPrice,
  extractBestBuyPriceFromNode,
  classifyBestBuyListingCondition,
  classifyBestBuyListingCategory,
  classifyBestBuyNetworkResponse,
  parseBestBuyNetworkResponse,
  parseProductPageFromApolloSsr,
  parseBestBuyPdpNetworkResponse,
  isFallbackBestBuyProductUrl,
  mergeBestBuyProductRecord,
  mergeBestBuyPriceSources,
  classifyBestBuyEnrichmentError,
  parseProductsFromApolloSsr,
  parseProductsFromSuggestProductsFragment,
  parseProductsFromEmbeddedJson,
  parseProductsFromHtmlLinks,
  parseProductsFromSearchHtml,
  mergeBestBuyProducts,
  preferJsonProductsOverDom,
  buildBestBuySearchPageUrl,
  parseBestBuyPaginationFromUrl,
  extractBestBuyPaginationFromHtml,
  describeBestBuyResponseFields,
  enrichBestBuyParsedProducts,
  selectStandaloneGpusForEnrichment,
  buildBestBuyEnrichmentRow,
  summarizeBestBuyPriceEnrichment,
  summarizeBestBuyRecon,
  walkJson,
};
