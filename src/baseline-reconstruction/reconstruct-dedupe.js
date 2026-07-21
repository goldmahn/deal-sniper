const {
  dedupeValidListingsByProductKey,
} = require("../identity/dedupe-by-product-key");

/**
 * Reproduce production contributor selection under current-policy validation.
 * Uses file order as a stand-in for scrape order (disclosed approximation).
 */
function reconstructDedupeForScan(records) {
  const listings = records.map((record, index) => ({
    __record: record,
    __index: index,
    productKey: record.canonicalProductIdentity,
    price: record.price,
    validationPassed: record.reconstructedValidationPassed === true,
    title: record._title,
    url: record.listingIdentity,
    store: record.retailer,
    watchName: record.watchName,
    checkedAt: record.observedAt,
  }));

  const validListings = listings.filter((listing) => listing.validationPassed);
  const { keptForCandidate, keptSet, duplicatesCollapsed } =
    dedupeValidListingsByProductKey(validListings);

  for (const listing of listings) {
    const record = listing.__record;
    if (!listing.validationPassed) {
      record.reconstructedDedupeRole = "not_applicable";
      continue;
    }
    if (!listing.productKey) {
      record.reconstructedDedupeRole = "kept";
      continue;
    }
    record.reconstructedDedupeRole = keptSet.has(listing)
      ? "kept"
      : "duplicate";
  }

  const contributors = keptForCandidate
    .map((listing) => listing.__record)
    .filter(
      (record) =>
        typeof record.price === "number" && Number.isFinite(record.price)
    );

  const candidate =
    contributors.reduce((best, record) => {
      if (record.price === null || record.price === undefined) {
        return best;
      }
      if (!best || record.price < best.price) {
        return record;
      }
      return best;
    }, null) ?? null;

  return {
    keptForCandidate: contributors,
    duplicatesCollapsed,
    candidate,
    orderingApproximation:
      "JSONL file order used as scrape-order stand-in for dedupe ties",
  };
}

module.exports = {
  reconstructDedupeForScan,
};
