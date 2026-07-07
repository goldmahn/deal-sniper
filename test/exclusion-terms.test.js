const { test } = require("node:test");
const assert = require("node:assert/strict");

const { titleHasEccExclusion, titleHasExcludedTerm } = require("../src/exclusion-terms");
const { validateListingTitle } = require("../src/validation");

const DDR4_EXCLUDE_ECC = {
  generation: "DDR4",
  excludeTerms: ["ECC", "Registered", "RDIMM", "Server"],
};

test("ECC exclusion allows explicitly non-ECC desktop memory titles", () => {
  const accepted = [
    "Crucial 64GB Kit (2x32GB) DDR4 3200 Unbuffered Non-ECC UDIMM Desktop Memory",
    "G.SKILL 64GB (2 x 32GB) DDR4 3600 Non ECC Desktop Memory",
    "Patriot Viper Steel 64GB (2x32GB) DDR4 3600 NonECC Desktop Memory",
    "CORSAIR Vengeance LPX 64GB (2x32GB) DDR4 3600 UDIMM Non-ECC Desktop Memory",
    "GIGASTONE DDR4 RAM White RGB Game Turbo Desktop RAM 32GB (2x16GB) DDR4 RAM 16GB DDR4-3200MHz PC4-25600 CL16 1.35V 288 Pin Unbuffered Non ECC UDIMM for PC Gaming Desktop Memory (Desktop ONLY)",
  ];

  for (const title of accepted) {
    assert.equal(titleHasEccExclusion(title), false, title);
    const result = validateListingTitle(title, DDR4_EXCLUDE_ECC);
    assert.equal(result.validationPassed, true, title);
  }
});

test("ECC exclusion rejects true ECC and server memory titles", () => {
  const rejected = [
    "Kingston 64GB (2 x 32GB) DDR4 3200 ECC Registered Server Memory RDIMM",
    "Micron 64GB DDR4 3200 Registered ECC Memory",
    "Samsung 64GB DDR4 ECC UDIMM Server Memory",
    "Hynix 64GB DDR4 RDIMM ECC Registered Server Memory",
  ];

  for (const title of rejected) {
    assert.equal(titleHasEccExclusion(title), true, title);
    assert.equal(titleHasExcludedTerm(title, "ECC"), true, title);
    const result = validateListingTitle(title, DDR4_EXCLUDE_ECC);
    assert.equal(result.validationPassed, false, title);
  }
});

test("non-ECC exclusion terms still use word boundaries", () => {
  assert.equal(titleHasExcludedTerm("RTX 5070 Ti Gaming PC Desktop", "Gaming PC"), true);
  assert.equal(
    titleHasExcludedTerm(
      "ASUS TUF Gaming GeForce RTX 5070 Ti 16GB PCI Express 5.0 Graphics Card",
      "Gaming PC"
    ),
    false
  );
});
