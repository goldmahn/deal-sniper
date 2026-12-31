const { writeLog } = require("../logger");
const {
  detectCdwBlockPage,
  parseProductsFromSearchHtml,
} = require("../cdw/recon");

const CDW_RESULT_LIMIT = 15;
const CDW_SETTLE_MS = 2000;

function mapCdwItems(rawProducts, product, now = () => new Date().toISOString()) {
  return rawProducts
    .filter((item) => item.title && item.url && item.price != null)
    .map((item) => ({
      checkedAt: now(),
      watchName: product.name,
      store: "cdw",
      title: item.title,
      url: item.url,
      price: item.price,
      targetPrice: product.targetPrice ?? null,
      shippingText: "",
      productId: item.productId ?? null,
      mfgCode: item.mfgCode ?? null,
    }));
}

async function checkCdwSearch(page, product) {
  const response = await page.goto(product.url, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });

  try {
    await page.waitForSelector(".search-result-product-url, [data-edc]", {
      timeout: 15000,
    });
  } catch {
    // Reported below when zero products are parsed.
  }

  await new Promise((resolve) => setTimeout(resolve, CDW_SETTLE_MS));

  const html = await page.content();
  const httpStatus = response?.status() ?? null;
  let bodyText = "";
  let pageTitle = "";

  try {
    bodyText = await page.locator("body").innerText();
    pageTitle = await page.title();
  } catch {
    // Non-fatal; block detection falls back to HTML/status.
  }

  const block = detectCdwBlockPage({
    bodyText,
    title: pageTitle,
    html,
    httpStatus,
  });
  const parsed = parseProductsFromSearchHtml(html);

  if (block.blocked || parsed.length === 0) {
    const reason = block.blocked
      ? `blocked:${block.reasons.join(",")}`
      : "selector_change_or_no_results";
    writeLog(
      `WARN cdw scrape found ${parsed.length} products watch="${product.name}" likely=${reason} url=${product.url}`
    );
  }

  if (block.blocked) {
    return [];
  }

  return mapCdwItems(parsed.slice(0, CDW_RESULT_LIMIT), product);
}

module.exports = { checkCdwSearch, mapCdwItems };
