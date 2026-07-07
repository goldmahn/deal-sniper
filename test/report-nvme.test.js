const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  verdictLabel,
  investigateLowestPrice,
} = require("../scripts/report-nvme");

test("verdictLabel uses requested capacity for legitimate verdict", () => {
  assert.equal(verdictLabel("legitimate", 2), "Legitimate 2TB NVMe SSD");
  assert.equal(verdictLabel("legitimate", 4), "Legitimate 4TB NVMe SSD");
  assert.equal(verdictLabel("legitimate", 8), "Legitimate 8TB NVMe SSD");
});

test("verdictLabel keeps non-capacity verdicts unchanged", () => {
  assert.equal(
    verdictLabel("marketplace_anomaly", 8),
    "Marketplace anomaly (price unusually low for segment)"
  );
  assert.equal(
    verdictLabel("misclassified_item", 8),
    "Misclassified item (wrong capacity or search pollution)"
  );
});

test("investigateLowestPrice returns legitimate verdict for valid capacity match", () => {
  const result = investigateLowestPrice([
    {
      price: 1309.99,
      capacityAssessment: { status: "matches_expected" },
      currentValidationPassed: true,
    },
    {
      price: 1899.99,
      capacityAssessment: { status: "matches_expected" },
      currentValidationPassed: true,
    },
  ]);

  assert.equal(result.verdict, "legitimate");
  assert.equal(result.listing.price, 1309.99);
});
