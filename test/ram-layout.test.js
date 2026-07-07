const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  parseRamKitLayout,
  parseRamKitLayouts,
  titleMatchesKitLayout,
} = require("../src/ram-layout");

test("parseRamKitLayout recognizes count-first kit forms", () => {
  const forms = [
    "DDR4 64GB (2 x 32GB) Desktop Memory",
    "DDR4 2x32GB Kit",
    "DDR4 2 x 32GB Desktop Memory",
    "DDR4 2×32GB Desktop Memory",
  ];

  for (const title of forms) {
    const layout = parseRamKitLayout(title);
    assert.equal(layout?.normalizedLayout, "2x32", title);
    assert.equal(layout?.moduleCount, 2);
    assert.equal(layout?.capacityPerModuleGB, 32);
    assert.equal(layout?.totalCapacityGB, 64);
  }
});

test("parseRamKitLayout recognizes capacity-first and pack phrasing", () => {
  const cases = [
    ["Patriot 32GB x 2 DDR4 3600 Desktop Kit", "2x32"],
    ["Patriot 32GBx2 DDR4 3600 Desktop Kit", "2x32"],
    ["Crucial 32 GB (2-Pack) DDR4 3600 Desktop Memory 64GB Total", "2x32"],
    ["TeamGroup 32GB 2-Pack DDR4 3600 Desktop Memory 64GB", "2x32"],
    ["Silicon Power Kit of 2 32GB DDR4 3600 Desktop Memory 64GB", "2x32"],
    ["Kingston 64GB Kit (2x32GB) DDR4 3600 Desktop Memory", "2x32"],
  ];

  for (const [title, expected] of cases) {
    const layout = parseRamKitLayout(title);
    assert.equal(layout?.normalizedLayout, expected, title);
  }
});

test("parseRamKitLayouts keeps distinct layouts without weakening to 2x32", () => {
  assert.deepEqual(
    parseRamKitLayouts("CORSAIR Vengeance LPX 64GB (4 x 16GB) DDR4 3600").map(
      (layout) => layout.normalizedLayout
    ),
    ["4x16"]
  );
  assert.deepEqual(
    parseRamKitLayouts("G.SKILL Ripjaws 32GB (2 x 16GB) DDR4 3600").map(
      (layout) => layout.normalizedLayout
    ),
    ["2x16"]
  );
  assert.deepEqual(
    parseRamKitLayouts("ADATA 128GB (4 x 32GB) DDR4 3200 Server Memory").map(
      (layout) => layout.normalizedLayout
    ),
    ["4x32"]
  );
});

test("titleMatchesKitLayout only matches the requested normalized layout", () => {
  assert.equal(titleMatchesKitLayout("DDR4 64GB (2 x 32GB)", "2x32"), true);
  assert.equal(titleMatchesKitLayout("DDR4 64GB (4 x 16GB)", "2x32"), false);
  assert.equal(titleMatchesKitLayout("DDR4 32GB (2 x 16GB)", "2x32"), false);
  assert.equal(titleMatchesKitLayout("DDR4 64GB 1 x 64GB", "2x32"), false);
});
