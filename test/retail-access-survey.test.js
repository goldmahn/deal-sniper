const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  classifyAccessVerdict,
  countProductLikeLinks,
  detectBlockedPage,
  detectProtectionSignals,
  hasStableProductUrls,
  hasVisiblePrices,
  rankRetailers,
  recommendTopReconTargets,
} = require("../scripts/retail-access-survey");

test("detectProtectionSignals flags Cloudflare and Akamai markers", () => {
  const signals = detectProtectionSignals({
    title: "Just a moment...",
    bodyText: "Performing security verification",
    html: "challenge-platform cloudflare",
  });
  assert.equal(signals.includes("cloudflare"), true);
});

test("detectBlockedPage treats HTTP 403 challenge body as hard block", () => {
  const block = detectBlockedPage({
    bodyText: "Press & Hold to confirm you are a human (and not a bot).",
    title: "Access to this page has been denied",
    httpStatus: 403,
    protectionSignals: ["akamai"],
  });
  assert.equal(block.blocked, true);
  assert.equal(block.hardBlock, true);
});

test("countProductLikeLinks counts generic product anchors", () => {
  const html = `
    <a href="/product/123/foo">A</a>
    <a href="/p/abc">B</a>
    <a href="/help/support">skip</a>
    <a href="/item/999">C</a>
  `;
  assert.equal(countProductLikeLinks(html), 3);
});

test("hasVisiblePrices and hasStableProductUrls detect listing signals", () => {
  const body = "MSI GPU $899.99 free shipping";
  const html = '<a href="/product/123/msi.html">GPU</a>';
  assert.equal(hasVisiblePrices(body), true);
  assert.equal(hasStableProductUrls(html), true);
});

test("classifyAccessVerdict ranks ACCESS_OK for healthy listing pages", () => {
  assert.equal(
    classifyAccessVerdict({
      httpStatus: 200,
      playwrightStatus: 200,
      blocked: false,
      productLinkCount: 8,
      pricesVisible: true,
      stableProductUrls: true,
    }),
    "ACCESS_OK"
  );
});

test("classifyAccessVerdict ranks BLOCKED for challenge pages", () => {
  assert.equal(
    classifyAccessVerdict({
      httpStatus: 403,
      playwrightStatus: 403,
      blocked: true,
      hardBlock: true,
      productLinkCount: 0,
      pricesVisible: false,
      stableProductUrls: false,
    }),
    "BLOCKED"
  );
});

test("rankRetailers and recommendTopReconTargets prefer ACCESS_OK over PARTIAL", () => {
  const results = [
    {
      name: "BlockedShop",
      verdict: "BLOCKED",
      productLinkCount: 0,
      pricesVisible: false,
      stableProductUrls: false,
      blocked: true,
      httpStatus: 403,
      playwrightStatus: 403,
    },
    {
      name: "GoodShop",
      role: null,
      verdict: "ACCESS_OK",
      productLinkCount: 12,
      pricesVisible: true,
      stableProductUrls: true,
      blocked: false,
      httpStatus: 200,
      playwrightStatus: 200,
    },
    {
      name: "PartialShop",
      verdict: "PARTIAL",
      productLinkCount: 4,
      pricesVisible: true,
      stableProductUrls: true,
      blocked: false,
      httpStatus: 200,
      playwrightStatus: 200,
    },
    {
      name: "Newegg",
      role: "control",
      verdict: "ACCESS_OK",
      productLinkCount: 20,
      pricesVisible: true,
      stableProductUrls: true,
      blocked: false,
      httpStatus: 200,
      playwrightStatus: 200,
    },
  ];

  assert.equal(rankRetailers(results)[0].name, "GoodShop");
  assert.deepEqual(
    recommendTopReconTargets(results, 2).map((result) => result.name),
    ["GoodShop", "PartialShop"]
  );
});
