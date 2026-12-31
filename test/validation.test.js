const { test } = require("node:test");
const assert = require("node:assert/strict");

const { validateListingTitle } = require("../src/validation");

test("no requirements always passes", () => {
  const result = validateListingTitle("anything goes", undefined);
  assert.equal(result.validationPassed, true);
  assert.deepEqual(result.validationReasons, []);
});

test("passes when title satisfies every requirement", () => {
  const result = validateListingTitle(
    "Corsair Vengeance DDR5 32GB (2 x 16GB) DDR5 6000",
    {
      generation: "DDR5",
      totalCapacityGB: 32,
      allowedKitLayouts: ["2x16"],
      excludeTerms: ["SO-DIMM", "Laptop"],
    }
  );
  assert.equal(result.validationPassed, true);
  assert.deepEqual(result.validationReasons, []);
});

test("flags missing generation", () => {
  const result = validateListingTitle("Some DDR4 32GB (2 x 16GB) kit", {
    generation: "DDR5",
  });
  assert.equal(result.validationPassed, false);
  assert.match(result.validationReasons[0], /missing generation/);
});

test("capacity match requires a word boundary (320GB != 32GB)", () => {
  const ok = validateListingTitle("DDR5 32GB kit", { totalCapacityGB: 32 });
  assert.equal(ok.validationPassed, true);

  const wrong = validateListingTitle("DDR5 320GB kit", { totalCapacityGB: 32 });
  assert.equal(wrong.validationPassed, false);
});

test("kit layout accepts parenthesized and bare forms", () => {
  for (const title of [
    "DDR5 (2 x 16GB)",
    "DDR5 2 x 16GB",
    "DDR5 2x16GB",
  ]) {
    const result = validateListingTitle(title, { allowedKitLayouts: ["2x16"] });
    assert.equal(result.validationPassed, true, `expected pass for: ${title}`);
  }
});

test("kit layout accepts any of several allowed layouts", () => {
  const result = validateListingTitle("DDR5 64GB (4 x 16GB)", {
    allowedKitLayouts: ["2x32", "4x16"],
  });
  assert.equal(result.validationPassed, true);
});

test("exclude terms reject the listing", () => {
  const result = validateListingTitle("DDR5 32GB SO-DIMM Laptop memory", {
    excludeTerms: ["SO-DIMM", "Laptop"],
  });
  assert.equal(result.validationPassed, false);
  assert.equal(result.validationReasons.length, 2);
});

test("exclude terms use word boundaries so Gaming PC does not match PCI Express", () => {
  const gpu = validateListingTitle(
    "ASUS TUF Gaming GeForce RTX 5070 Ti 16GB PCI Express 5.0 Graphics Card",
    { mustInclude: ["RTX", "5070 Ti"], excludeTerms: ["Gaming PC"] }
  );
  assert.equal(gpu.validationPassed, true);

  const prebuilt = validateListingTitle("RTX 5070 Ti Gaming PC Desktop", {
    mustInclude: ["RTX", "5070 Ti"],
    excludeTerms: ["Gaming PC"],
  });
  assert.equal(prebuilt.validationPassed, false);
});

test("accumulates multiple failure reasons", () => {
  const result = validateListingTitle("DDR4 16GB SO-DIMM", {
    generation: "DDR5",
    totalCapacityGB: 32,
    allowedKitLayouts: ["2x16"],
    excludeTerms: ["SO-DIMM"],
  });
  assert.equal(result.validationPassed, false);
  assert.equal(result.validationReasons.length, 4);
});

test("handles null title without throwing", () => {
  const result = validateListingTitle(null, { generation: "DDR5" });
  assert.equal(result.validationPassed, false);
});

test("mustInclude requires every listed term", () => {
  const pass = validateListingTitle(
    "ASUS TUF Gaming GeForce RTX 5070 Ti 16GB GDDR7",
    { mustInclude: ["RTX", "5070 Ti"] }
  );
  assert.equal(pass.validationPassed, true);

  const missingTi = validateListingTitle("MSI GeForce RTX 5070 12GB", {
    mustInclude: ["RTX", "5070 Ti"],
  });
  assert.equal(missingTi.validationPassed, false);
  assert.match(missingTi.validationReasons[0], /5070 Ti/);
});

test("mustInclude accepts compact multi-word terms without spaces", () => {
  const result = validateListingTitle("Gigabyte RTX5070Ti Gaming OC 16G", {
    mustInclude: ["RTX", "5070 Ti"],
  });
  assert.equal(result.validationPassed, true);
});

test("mustInclude works alongside RAM generation rules", () => {
  const result = validateListingTitle("Corsair Vengeance DDR5 32GB (2 x 16GB)", {
    generation: "DDR5",
    totalCapacityGB: 32,
    allowedKitLayouts: ["2x16"],
    mustInclude: ["DDR5"],
  });
  assert.equal(result.validationPassed, true);
});

test("mustInclude capacity terms are not special-cased in mustInclude anymore", () => {
  const pass = validateListingTitle(
    "Samsung 990 PRO 14TB NVMe M.2 PCIe Internal SSD",
    { mustInclude: ["NVMe"] }
  );
  assert.equal(pass.validationPassed, true);

  const withStorage = validateListingTitle(
    "Samsung 990 PRO 14TB NVMe M.2 PCIe Internal SSD",
    { storageCapacityTB: 4, mustInclude: ["NVMe"] }
  );
  assert.equal(withStorage.validationPassed, false);
});

const DDR4_64GB_REQUIREMENTS = {
  generation: "DDR4",
  totalCapacityGB: 64,
  allowedKitLayouts: ["2x32"],
  excludeTerms: [
    "SO-DIMM",
    "SODIMM",
    "Laptop",
    "Notebook",
    "Mac",
    "ECC",
    "Registered",
    "RDIMM",
    "Server",
    "Refurbished",
  ],
};

test("DDR4 64GB watch accepts desktop 2x32 kits from common brands", () => {
  const titles = [
    "Kingston FURY Beast 64GB (2 x 32GB) 3600MHz DDR4 CL18 Desktop Memory Kit",
    "Crucial Pro 64GB Kit (2x32GB) DDR4 3200MHz CL22 Desktop Memory",
    "G.SKILL Ripjaws V Series 64GB (2 x 32GB) 288-Pin PC RAM DDR4 3600 (PC4 28800)",
    "CORSAIR Vengeance LPX 64GB (2x32GB) DDR4 3600 (PC4-28800) C18 Dual Channel Desktop Memory",
    "TeamGroup T-Create Classic 64GB Kit (2 x 32GB) 3200MHz (PC4 25600) CL22 DDR4 Desktop Memory",
    "Silicon Power XPOWER Zenith RGB 64GB (2x32GB) 3600MHz DDR4 CL18 Desktop Memory",
    "Patriot Viper Steel 64GB (2 x 32GB) 3600MHz DDR4 C18 Desktop Gaming Memory Kit",
    "Crucial 32GB x 2 DDR4 3600 64GB Desktop Memory Kit Unbuffered Non-ECC UDIMM",
    "ADATA 32GB 2-Pack DDR4 3600 Desktop Memory 64GB Kit",
    "KingSpec Kit of 2 32GB DDR4 3600 Desktop Memory 64GB",
  ];

  for (const title of titles) {
    const result = validateListingTitle(title, DDR4_64GB_REQUIREMENTS);
    assert.equal(result.validationPassed, true, title);
  }
});

test("DDR4 64GB watch rejects wrong layouts and capacity kits", () => {
  const rejectTitles = [
    "CORSAIR Vengeance LPX 64GB (4 x 16GB) 288-Pin PC RAM DDR4 3600 Desktop Memory",
    "G.SKILL Ripjaws 32GB (2 x 16GB) 288-Pin DDR4 3600 Desktop Memory",
    "ADATA 128GB (4 x 32GB) 288-Pin DDR4 3200 Desktop Memory",
    "KingSpec DDR4 64GB 1 x 64GB Desktop Memory Module",
  ];

  for (const title of rejectTitles) {
    const result = validateListingTitle(title, DDR4_64GB_REQUIREMENTS);
    assert.equal(result.validationPassed, false, title);
  }
});

test("DDR4 64GB watch rejects laptop SO-DIMM, ECC/server, and refurbished listings", () => {
  const rejectTitles = [
    "Crucial 64GB Kit (2x32GB) DDR4 3200MHz Laptop SO-DIMM Memory",
    "Kingston 64GB (2 x 32GB) DDR4 3200 ECC Registered Server Memory RDIMM",
    "REFURBISHED Corsair Vengeance LPX 64GB (2x32GB) DDR4 3600 Desktop Memory",
    "Corsair Vengeance DDR5 64GB (2 x 32GB) 6000MHz Desktop Memory",
  ];

  for (const title of rejectTitles) {
    const result = validateListingTitle(title, DDR4_64GB_REQUIREMENTS);
    assert.equal(result.validationPassed, false, title);
  }
});

test("4TB NVMe SSD watch rejects external and SATA listings", () => {
  const requirements = {
    storageCapacityTB: 4,
    mustInclude: ["NVMe"],
    excludeTerms: [
      "External",
      "Portable",
      "Enclosure",
      "Adapter",
      "Dock",
      "SATA",
      "2.5",
      "HDD",
      "Hard Drive",
      "Refurbished",
      "Open Box",
      "Used",
    ],
  };

  const internal = validateListingTitle(
    "Crucial T500 4TB NVMe M.2 PCIe Gen4 Internal SSD",
    requirements
  );
  assert.equal(internal.validationPassed, true);

  const pcieM2 = validateListingTitle(
    "SAMSUNG SSD 9100 PRO 2TB, PCIe 5.0x4 M.2 2280, Seq. Read Speeds Up to 14,800 MB/s",
    { storageCapacityTB: 2, mustInclude: ["NVMe"], excludeTerms: requirements.excludeTerms }
  );
  assert.equal(pcieM2.validationPassed, true);

  const external = validateListingTitle(
    "SanDisk 4TB NVMe External Portable SSD USB-C",
    requirements
  );
  assert.equal(external.validationPassed, false);

  const sata = validateListingTitle(
    "Team Group 4TB SATA III 2.5 inch Internal SSD",
    requirements
  );
  assert.equal(sata.validationPassed, false);
});
