const test = require("node:test");
const assert = require("node:assert/strict");
const { exposure, summarize } = require("../scripts/acquisition-coverage");

const windowAt = ms => [
  { type: "scan_started", timestamp: new Date(ms).toISOString() },
  { type: "scan_ended", timestamp: new Date(ms + 60000).toISOString() },
];
const events = [...windowAt(0), ...windowAt(540000)];
const row = (ms, extra = {}) => JSON.stringify({
  checkedAt: new Date(ms).toISOString(), store: "sample", watchName: "GPU",
  productKey: "one", price: 10, validationPassed: true, ...extra,
});

test("exposure clips to start and counts overlapping intervals once", () => {
  assert.equal(exposure([1,2,9], 0,10,3), 50);
  assert.equal(exposure([], 0,10,3), 0);
  assert.equal(exposure([1], 1,1,3), null);
});

test("matches unordered rows and samples each key only once per completed scan", async () => {
  const report = await summarize(events, [row(600000), row(30000), row(0), row(30000, {productKey:"two"})]);
  assert.equal(report.watches[0].distinctKeys, 2);
  assert.equal(report.watches[0].bestKey5minPct, 50);
  assert.equal(report.watches[0].medianKey5minPct, 27.5);
  assert.equal(report.watches[0].usableScans, 2);
});

test("counts malformed, unmatched and invalid observations separately", async () => {
  const report = await summarize(events, ["", "{", "null", row(61000), row(0, {price:0}),
    row(1, {validationPassed:false}), row(2, {productKey:null})]);
  assert.equal(report.malformed, 2);
  assert.equal(report.unmatched, 1);
  assert.equal(report.watches[0].observedScans, 1);
  assert.equal(report.watches[0].usableScans, 0);
  assert.equal(report.watches[0].medianKey5minPct, null);
});

test("same product across stores remains separate and incomplete scans add no coverage", async () => {
  const report = await summarize([...events, windowAt(700000)[0]], [
    row(0), row(0, {store:"other"}), row(705000),
  ]);
  assert.equal(report.scans, 2);
  assert.equal(report.watches.length, 2);
  assert.equal(report.unmatched, 1);
  await assert.rejects(summarize([], []), /No completed/);
  await assert.rejects(summarize([...windowAt(0), ...windowAt(500)], []), /overlapping/);
});
