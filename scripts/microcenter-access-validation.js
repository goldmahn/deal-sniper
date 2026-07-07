require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const {
  DEFAULT_STORE_ID,
  DEFAULT_SEARCH_QUERY,
  STORE_NAMES,
  buildMicroCenterSearchUrl,
  buildMicroCenterStoreCookies,
  detectMicroCenterBlockPage,
  inspectStoreSelectionState,
  parseProductsFromSearchHtml,
} = require("../src/microcenter/recon");

const storeId = process.env.MICROCENTER_STORE_ID || DEFAULT_STORE_ID;
const profileDir = path.join(__dirname, "..", ".playwright", "microcenter-profile");
const MANUAL_WAIT_MS = 10 * 60 * 1000;
const POLL_MS = 5000;
const BETWEEN_PHASES_MS = 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cookieSummary(cookies) {
  const names = cookies.map((cookie) => cookie.name).sort();
  const storeSelected = cookies.find((cookie) => cookie.name === "storeSelected")?.value ?? null;
  const clearance = cookies.some((cookie) => /cf_clearance|__cf_bm/i.test(cookie.name));
  return { names, storeSelected, clearanceCookiesPresent: clearance };
}

async function snapshotPage(page, httpStatus = null) {
  const bodyText = await page.locator("body").innerText();
  const pageTitle = await page.title();
  const html = await page.content();
  const block = detectMicroCenterBlockPage({
    bodyText,
    title: pageTitle,
    html,
    httpStatus,
  });
  const products = parseProductsFromSearchHtml(html);
  const cookies = await page.context().cookies("https://www.microcenter.com");
  const storeState = inspectStoreSelectionState({
    cookies,
    storage: { local: [], session: [] },
    url: page.url(),
    bodyText,
  });

  return {
    finalUrl: page.url(),
    pageTitle,
    httpStatus,
    block,
    productCount: products.length,
    pricedCount: products.filter((product) => product.price != null).length,
    storeSelected: storeState.cookieStoreSelected,
    cookies: cookieSummary(cookies),
    cloudflareShown: block.reasons.some((reason) =>
      /cloudflare|captcha|http_403/.test(reason)
    ),
  };
}

async function waitForManualClearance(page, initialStatus) {
  console.log("\n--- Manual clearance window ---");
  if (initialStatus.cloudflareShown) {
    console.log("Cloudflare/challenge detected.");
  }
  console.log(
    "If a challenge is visible, complete it manually in the browser window."
  );
  console.log(
    `Waiting up to ${MANUAL_WAIT_MS / 60000} minutes for the RTX 5070 Ti search page to load...\n`
  );

  const startedAt = Date.now();
  let latest = initialStatus;

  while (Date.now() - startedAt < MANUAL_WAIT_MS) {
    if (!latest.block.blocked && latest.productCount > 0) {
      console.log("Search page loaded with products.");
      return { ...latest, manualChallengeCompleted: latest.cloudflareShown };
    }

    await sleep(POLL_MS);
    latest = await snapshotPage(page);
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    console.log(
      `[${elapsed}s] title="${latest.pageTitle}" blocked=${latest.block.blocked} products=${latest.productCount} cfCookies=${latest.cookies.clearanceCookiesPresent}`
    );
  }

  return { ...latest, manualChallengeCompleted: false };
}

async function runHeadedPhase(searchUrl) {
  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    channel: "chromium",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });

  await context.addCookies(buildMicroCenterStoreCookies(storeId));
  const page = context.pages()[0] ?? (await context.newPage());

  try {
    const response = await page.goto(searchUrl, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    await sleep(3000);

    let status = await snapshotPage(page, response?.status() ?? null);
    if (status.block.blocked || status.productCount === 0) {
      status = await waitForManualClearance(page, status);
    } else {
      status.manualChallengeCompleted = status.cloudflareShown;
    }

    return status;
  } finally {
    await context.close();
  }
}

async function runHeadlessPhase(searchUrl) {
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    channel: "chromium",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });

  await context.addCookies(buildMicroCenterStoreCookies(storeId));
  const page = context.pages()[0] ?? (await context.newPage());

  try {
    const response = await page.goto(searchUrl, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    await sleep(5000);
    return snapshotPage(page, response?.status() ?? null);
  } finally {
    await context.close();
  }
}

async function runAccessValidation() {
  const searchUrl = buildMicroCenterSearchUrl({
    query: DEFAULT_SEARCH_QUERY,
    storeId,
    rpp: 24,
  });

  console.log("=== Micro Center Final Access Validation ===\n");
  console.log(`Store: ${storeId} (${STORE_NAMES[storeId] ?? "unknown"})`);
  console.log(`Profile: ${profileDir}`);
  console.log(`Search URL: ${searchUrl}`);

  console.log("\nPhase 1: headed session (manual clearance if needed)");
  const headed = await runHeadedPhase(searchUrl);

  console.log("\nClosing browser. Waiting 60 seconds before headless check...");
  await sleep(BETWEEN_PHASES_MS);

  console.log("\nPhase 2: headless session (same profile)");
  const headless = await runHeadlessPhase(searchUrl);

  const headedSuccess = !headed.block.blocked && headed.productCount > 0;
  const headlessSuccess = !headless.block.blocked && headless.productCount > 0;
  const storePreserved =
    headed.storeSelected === String(storeId) && headless.storeSelected === String(storeId);
  const clearanceReused =
    headed.cookies.clearanceCookiesPresent && headless.cookies.clearanceCookiesPresent;

  let recommendation = "NOT SUITABLE";
  let productionReadiness = "NOT SUITABLE";
  if (headlessSuccess) {
    recommendation = "CONDITIONAL";
    productionReadiness = "CONDITIONAL";
  } else if (headedSuccess) {
    recommendation = "NOT SUITABLE";
    productionReadiness = "NOT SUITABLE";
  }

  console.log("\n=== Validation Report ===");
  console.log(`1. Manual challenge completed? ${headedSuccess ? "yes" : headed.cloudflareShown ? "no (still blocked or empty)" : "not required / not observed"}`);
  console.log(`2. Persistent profile retained clearance? ${headedSuccess ? "yes" : "no"}`);
  console.log(`3. Headless session reused clearance? ${headlessSuccess ? "yes" : "no"}`);
  console.log(
    `4. Production realistically possible? ${headlessSuccess ? "possibly, with manual session bootstrap" : "not from this environment without manual headed pass each time"}`
  );
  console.log(`5. Final recommendation: ${recommendation}`);

  console.log("\n--- Headed phase ---");
  console.log(`Cloudflare shown: ${headed.cloudflareShown ? "yes" : "no"}`);
  console.log(`Search loaded: ${headedSuccess ? "yes" : "no"}`);
  console.log(`Products: ${headed.productCount} | Prices: ${headed.pricedCount}`);
  console.log(`Store 181 preserved: ${headed.storeSelected === String(storeId) ? "yes" : "no"}`);
  console.log(`CF clearance cookies after headed: ${headed.cookies.clearanceCookiesPresent ? "yes" : "no"}`);

  console.log("\n--- Headless phase (after 60s) ---");
  console.log(`Cloudflare shown: ${headless.cloudflareShown ? "yes" : "no"}`);
  console.log(`Search loaded: ${headlessSuccess ? "yes" : "no"}`);
  console.log(`Products: ${headless.productCount} | Prices: ${headless.pricedCount}`);
  console.log(`Store 181 preserved: ${headless.storeSelected === String(storeId) ? "yes" : "no"}`);
  console.log(`Cookies reused: ${headless.cookies.names.length > 0 ? "yes" : "no"}`);
  console.log(`CF clearance cookies in headless: ${headless.cookies.clearanceCookiesPresent ? "yes" : "no"}`);
  console.log(`Headless inherited clearance: ${headlessSuccess ? "yes" : "no"}`);

  console.log(`\nProduction readiness: ${productionReadiness}`);
  if (productionReadiness === "CONDITIONAL") {
    console.log(
      "Requires an initial manually established browser session. Clearance cookie lifetime is Cloudflare-controlled (often hours, not guaranteed across IP/browser updates)."
    );
  } else {
    console.log(
      "Recon complete. Access blocked by Cloudflare. No further engineering effort recommended at this time."
    );
  }

  if (!headlessSuccess) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  runAccessValidation().catch((error) => {
    console.error("Access validation failed:", error.message);
    process.exit(1);
  });
}

module.exports = { runAccessValidation };
