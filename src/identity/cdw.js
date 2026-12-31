const { assessCdwProductIdentity } = require("../cdw/recon");

function buildCdwListingIdentity({ productId, url }) {
  const identity = assessCdwProductIdentity({ productId, url });

  let productKeySource = "none";
  if (identity.confidence === "high" || identity.confidence === "medium") {
    productKeySource = "cdw_product_id";
  } else if (identity.confidence === "low") {
    productKeySource = "cdw_product_id_mismatch";
  }

  return {
    productId: identity.productId,
    productKey: identity.productKey,
    productKeySource,
    identityConfidence: identity.confidence === "none" ? "low" : identity.confidence,
  };
}

function enrichCdwListingIdentity(listing) {
  if (listing.store !== "cdw") {
    return listing;
  }

  return Object.assign(
    listing,
    buildCdwListingIdentity({
      productId: listing.productId,
      url: listing.url,
    })
  );
}

module.exports = {
  enrichCdwListingIdentity,
  buildCdwListingIdentity,
};
