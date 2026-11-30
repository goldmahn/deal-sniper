const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const {
  classifyNeweggZeroResultReason,
  detectNeweggAccessChallenge,
  mapNeweggItems,
} = require("../src/stores/newegg");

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

test("challenge fixture: 403 + Just a moment / Turnstile → bot_block_or_captcha", () => {
  const html = loadFixture("challenge-403-turnstile.html");
  const title = titleFromHtml(html);
  const bodyText = bodyTextFromHtml(html);

  const detection = detectNeweggAccessChallenge({
    title,
    bodyText,
    html,
    httpStatus: 403,
  });

  assert.equal(detection.challenged, true);
  assert.ok(detection.reasons.includes("http_403"));
  assert.ok(
    detection.reasons.includes("just_a_moment") ||
      detection.reasons.includes("turnstile") ||
      detection.reasons.includes("security_verification")
  );
  assert.equal(
    classifyNeweggZeroResultReason({ title, bodyText, html, httpStatus: 403 }),
    "bot_block_or_captcha"
  );
});

test("challenge fixture without status still flags Just a moment title", () => {
  const html = loadFixture("challenge-403-turnstile.html");
  const title = titleFromHtml(html);

  const detection = detectNeweggAccessChallenge({
    title,
    bodyText: bodyTextFromHtml(html),
    html,
    httpStatus: null,
  });

  assert.equal(detection.challenged, true);
  assert.ok(detection.reasons.includes("title_block_heuristic"));
  assert.equal(
    classifyNeweggZeroResultReason({
      title,
      bodyText: bodyTextFromHtml(html),
      html,
      httpStatus: null,
    }),
    "bot_block_or_captcha"
  );
});

test("empty-results fixture: 200 + empty SERP → selector_change_or_no_results", () => {
  const html = loadFixture("empty-results.html");
  const title = titleFromHtml(html);
  const bodyText = bodyTextFromHtml(html);

  const detection = detectNeweggAccessChallenge({
    title,
    bodyText,
    html,
    httpStatus: 200,
  });

  assert.equal(detection.challenged, false);
  assert.equal(/class=["']item-cell["']/.test(html), false);
  assert.equal(
    classifyNeweggZeroResultReason({ title, bodyText, html, httpStatus: 200 }),
    "selector_change_or_no_results"
  );
});

test("product-listing fixture: 200 + item-cell cards parse via mapNeweggItems", () => {
  const html = loadFixture("product-listing.html");
  const title = titleFromHtml(html);

  const detection = detectNeweggAccessChallenge({
    title,
    bodyText: bodyTextFromHtml(html),
    html,
    httpStatus: 200,
  });
  assert.equal(detection.challenged, false);

  // Offline stand-in for the Playwright .item-cell evaluateAll scrape.
  const rawItems = [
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
  ];

  assert.match(html, /\.item-cell|class="item-cell"/);
  assert.equal((html.match(/class="item-cell"/g) || []).length, 2);
  assert.equal((html.match(/class="item-title"/g) || []).length, 2);

  const rows = mapNeweggItems(rawItems, { name: "DDR5 Fixture", targetPrice: 100 }, () =>
    "2026-11-29T00:00:00.000Z"
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].price, 129.99);
  assert.equal(rows[1].price, 119.99);
  assert.equal(rows[0].store, "newegg");
});

test("bare 403 without challenge markers is not access challenge", () => {
  const detection = detectNeweggAccessChallenge({
    title: "Newegg.com",
    bodyText: "Something went wrong",
    html: "<html><body>Something went wrong</body></html>",
    httpStatus: 403,
  });
  assert.equal(detection.challenged, false);
  assert.equal(
    classifyNeweggZeroResultReason({
      title: "Newegg.com",
      bodyText: "Something went wrong",
      html: "<html><body>Something went wrong</body></html>",
      httpStatus: 403,
    }),
    "selector_change_or_no_results"
  );
});

test("classic captcha title still classifies as bot_block_or_captcha", () => {
  assert.equal(
    classifyNeweggZeroResultReason({
      title: "Are you a human?",
      bodyText: "",
      html: "",
      httpStatus: 200,
    }),
    "bot_block_or_captcha"
  );
});
