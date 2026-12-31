const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  enrichCdwListingIdentity,
  buildCdwListingIdentity,
} = require("../src/identity/cdw");

test("buildCdwListingIdentity maps high-confidence CDW ids to product keys", () => {
  const identity = buildCdwListingIdentity({
    productId: "9070743",
    url: "https://www.cdw.com/product/gigabyte-geforce-rtx-5070-ti/9070743",
  });

  assert.equal(identity.productKey, "cdw:product:9070743");
  assert.equal(identity.productKeySource, "cdw_product_id");
  assert.equal(identity.identityConfidence, "high");
});

test("buildCdwListingIdentity falls back to URL extraction", () => {
  const identity = buildCdwListingIdentity({
    url: "https://www.cdw.com/product/gigabyte-geforce-rtx-5070-ti/9070743",
  });

  assert.equal(identity.productId, "9070743");
  assert.equal(identity.productKey, "cdw:product:9070743");
});

test("enrichCdwListingIdentity mutates cdw listings and skips others", () => {
  const cdw = {
    store: "cdw",
    productId: "9070743",
    url: "https://www.cdw.com/product/gigabyte-geforce-rtx-5070-ti/9070743",
    title: "GPU",
  };

  enrichCdwListingIdentity(cdw);
  assert.equal(cdw.productKey, "cdw:product:9070743");

  const other = { store: "newegg", url: "https://www.newegg.com/p/ABC", title: "GPU" };
  enrichCdwListingIdentity(other);
  assert.equal(other.productKey, undefined);
});
