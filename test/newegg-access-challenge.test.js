const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  checkNeweggSearch,
  classifyNeweggZeroResultReason,
  detectNeweggAccessChallenge,
  formatNeweggZeroResultWarn,
  mapNeweggItems,
} = require("../src/stores/newegg");
const {
  clearLogRoot,
  getLogPath,
  setLogRoot,
} = require("../src/logger");

const FIXTURE_DIR = path.join(__dirname, "fixtures", "newegg");

function loadFixture(name) {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), "utf8");
}

function titleFromHtml(html) {
  const match = html.match(/<title>([^<]*)<\/title>/i);
  return match ? match[1] : "";
}

function bodyTextFromHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function signalsFromFixture(name, httpStatus) {
  const html = loadFixture(name);
  return {
    html,
    title: titleFromHtml(html),
    bodyText: bodyTextFromHtml(html),
    httpStatus,
  };
}

/** Minimal Playwright-shaped page that drives checkNeweggSearch offline. */
function mockPageFromSignals(signals, { cellCount = 0 } = {}) {
  const itemLocator = {
    count: async () => cellCount,
    evaluateAll: async (fn) => {
      if (cellCount === 0) {
        return fn([]);
      }
      // Not used by zero-card diagnostic cases.
      return fn([]);
    },
  };
  const bodyLocator = {
    innerText: async () => signals.bodyText,
  };
  return {
    goto: async () => ({
      status: () => signals.httpStatus,
    }),
    waitForSelector: async () => {
      if (cellCount === 0) {
        throw new Error("Timeout 15000ms exceeded.");
      }
    },
    locator: (selector) => {
      if (selector === ".item-cell") {
        return itemLocator;
      }
      if (selector === "body") {
        return bodyLocator;
      }
      throw new Error(`unexpected selector ${selector}`);
    },
    title: async () => signals.title,
    content: async () => signals.html,
  };
}

afterEach(() => {
  clearLogRoot();
});

async function captureAdapterWarn(product, signals, opts) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "newegg-diag-"));
  setLogRoot(tmpRoot);
  const page = mockPageFromSignals(signals, opts);
  await checkNeweggSearch(page, product);
  const logText = fs.readFileSync(getLogPath(), "utf8");
  const lines = logText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const warnLine = lines.find((line) => line.includes("WARN newegg scrape"));
  assert.ok(warnLine, `expected WARN newegg scrape in log:\n${logText}`);
  // Strip timestamp prefix written by writeLog.
  const body = warnLine.replace(/^\[[^\]]+\]\s*/, "");
  return { body, logText, tmpRoot };
}

const PRODUCT = {
  name: "DDR5 32GB Desktop RAM Newegg Category",
  url: "https://www.newegg.com/p/pl?d=DDR5+32GB+desktop+memory",
};

test("403 + Turnstile / Just a moment → bot_block_or_captcha (adapter log)", async () => {
  const signals = signalsFromFixture("challenge-403-turnstile.html", 403);
  const expected = formatNeweggZeroResultWarn(PRODUCT, signals);

  assert.equal(classifyNeweggZeroResultReason(signals), "bot_block_or_captcha");
  assert.match(expected, /likely=bot_block_or_captcha/);
  assert.match(expected, /httpStatus=403/);
  assert.match(expected, /turnstile|just_a_moment|security_verification/);

  const { body } = await captureAdapterWarn(PRODUCT, signals);
  assert.equal(body, expected);
});

test("Just a moment title without status still → bot_block_or_captcha (adapter log)", async () => {
  const signals = signalsFromFixture("challenge-403-turnstile.html", null);
  const expected = formatNeweggZeroResultWarn(PRODUCT, signals);
  assert.equal(classifyNeweggZeroResultReason(signals), "bot_block_or_captcha");

  const { body } = await captureAdapterWarn(PRODUCT, signals);
  assert.equal(body, expected);
  assert.match(body, /likely=bot_block_or_captcha/);
  assert.match(body, /httpStatus=unknown/);
});

test("plain 403 → access_denied (adapter log)", async () => {
  const signals = signalsFromFixture("plain-403.html", 403);
  const detection = detectNeweggAccessChallenge(signals);
  assert.equal(detection.challenged, false);
  assert.equal(detection.likely, "access_denied");

  const expected = formatNeweggZeroResultWarn(PRODUCT, signals);
  assert.match(expected, /likely=access_denied/);
  assert.match(expected, /httpStatus=403/);

  const { body } = await captureAdapterWarn(PRODUCT, signals);
  assert.equal(body, expected);
});

test("plain 429 → rate_limited (adapter log)", async () => {
  const signals = {
    title: "Newegg.com",
    bodyText: "Too many requests",
    html: "<html><body>Too many requests</body></html>",
    httpStatus: 429,
  };
  assert.equal(classifyNeweggZeroResultReason(signals), "rate_limited");

  const expected = formatNeweggZeroResultWarn(PRODUCT, signals);
  assert.match(expected, /likely=rate_limited/);
  assert.match(expected, /httpStatus=429/);

  const { body } = await captureAdapterWarn(PRODUCT, signals);
  assert.equal(body, expected);
});

test("CF branding / Ray ID alone with 403 is access_denied, not challenge", async () => {
  const signals = signalsFromFixture("cf-branding-only.html", 403);
  const detection = detectNeweggAccessChallenge(signals);
  assert.equal(detection.challenged, false);
  assert.equal(detection.likely, "access_denied");
  assert.ok(detection.informational.includes("cloudflare_branding"));
  assert.equal(detection.reasons.includes("turnstile"), false);
  assert.equal(detection.reasons.includes("just_a_moment"), false);

  const { body } = await captureAdapterWarn(PRODUCT, signals);
  assert.equal(body, formatNeweggZeroResultWarn(PRODUCT, signals));
  assert.match(body, /likely=access_denied/);
  assert.match(body, /cloudflare_branding/);
  assert.doesNotMatch(body, /likely=bot_block_or_captcha/);
});

test("CF branding / Ray ID alone with 200 empty SERP stays selector_change_or_no_results", async () => {
  const signals = signalsFromFixture("cf-branding-only.html", 200);
  assert.equal(
    classifyNeweggZeroResultReason(signals),
    "selector_change_or_no_results"
  );

  const { body } = await captureAdapterWarn(PRODUCT, signals);
  assert.equal(body, formatNeweggZeroResultWarn(PRODUCT, signals));
  assert.match(body, /likely=selector_change_or_no_results/);
});

test("empty-results fixture: 200 → selector_change_or_no_results (adapter log)", async () => {
  const signals = signalsFromFixture("empty-results.html", 200);
  assert.equal(detectNeweggAccessChallenge(signals).challenged, false);
  assert.equal(/class=["']item-cell["']/.test(signals.html), false);

  const { body } = await captureAdapterWarn(PRODUCT, signals);
  assert.equal(body, formatNeweggZeroResultWarn(PRODUCT, signals));
  assert.match(body, /likely=selector_change_or_no_results/);
  assert.match(body, /httpStatus=200/);
});

test("product-listing fixture: cards present → no zero-card WARN; mapNeweggItems works", async () => {
  const html = loadFixture("product-listing.html");
  const signals = {
    html,
    title: titleFromHtml(html),
    bodyText: bodyTextFromHtml(html),
    httpStatus: 200,
  };
  assert.equal(detectNeweggAccessChallenge(signals).challenged, false);
  assert.equal((html.match(/class="item-cell"/g) || []).length, 2);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "newegg-diag-prod-"));
  setLogRoot(tmpRoot);

  // Simulate a successful listing page: cells present, so adapter must not WARN.
  const page = {
    goto: async () => ({ status: () => 200 }),
    waitForSelector: async () => {},
    locator: (selector) => {
      if (selector === ".item-cell") {
        return {
          count: async () => 2,
          evaluateAll: async () => [
            {
              title: "Corsair Vengeance DDR5 32GB (2x16GB) 6000MHz",
              url: "https://www.newegg.com/p/N82E16820236835",
              priceWhole: "129",
              priceFraction: ".99",
              shippingText: "Free Shipping",
            },
            {
              title: "G.Skill Flare X5 DDR5 32GB (2x16GB) 6000MHz",
              url: "https://www.newegg.com/p/N82E16820239999",
              priceWhole: "119",
              priceFraction: ".99",
              shippingText: "$3.99 Shipping",
            },
          ],
        };
      }
      throw new Error(`unexpected selector ${selector}`);
    },
    title: async () => signals.title,
    content: async () => signals.html,
  };

  const rows = await checkNeweggSearch(page, {
    name: "DDR5 Fixture",
    url: PRODUCT.url,
    targetPrice: 100,
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].price, 129.99);

  const logPath = getLogPath();
  if (fs.existsSync(logPath)) {
    assert.doesNotMatch(fs.readFileSync(logPath, "utf8"), /WARN newegg scrape/);
  }

  const mapped = mapNeweggItems(
    [
      {
        title: "Corsair Vengeance DDR5 32GB (2x16GB) 6000MHz",
        url: "https://www.newegg.com/p/N82E16820236835",
        priceWhole: "129",
        priceFraction: ".99",
        shippingText: "Free Shipping",
      },
    ],
    { name: "DDR5 Fixture", targetPrice: 100 },
    () => "2026-11-29T00:00:00.000Z"
  );
  assert.equal(mapped[0].store, "newegg");
});

test("classic captcha title still → bot_block_or_captcha", () => {
  const signals = {
    title: "Are you a human?",
    bodyText: "",
    html: "",
    httpStatus: 200,
  };
  assert.equal(classifyNeweggZeroResultReason(signals), "bot_block_or_captcha");
  assert.match(
    formatNeweggZeroResultWarn(PRODUCT, signals),
    /likely=bot_block_or_captcha/
  );
});
