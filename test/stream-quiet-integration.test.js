const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { buildHealthReport } = require("../src/health");
const { processHealthAlerts } = require("../src/health/alerts");
const { loadHealthAlertsConfig } = require("../src/health/alerts-config");

test("streamed empty scans escalate nine watches once and respect persisted quiet cooldown", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stream-quiet-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, "data");
  fs.mkdirSync(data);
  fs.mkdirSync(path.join(root, "logs"));
  for (const file of ["baselines.json", "product-baselines.json"]) {
    fs.writeFileSync(path.join(data, file), "{}");
  }
  fs.writeFileSync(path.join(data, "price-history-2026-11.jsonl"), "");
  const watches = Array.from({ length: 9 }, (_, i) => ({
    name: "Watch " + i, store: "newegg",
  }));
  const messages = [];
  let logText = "";
  for (const [index, minute] of ["00", "15", "30"].entries()) {
    const start = "2026-11-29T18:" + minute + ":00.000Z";
    const now = new Date(Date.parse(start) + 10000);
    logText += "[" + start + "] Scan started watches=9 headless=true\n";
    logText += "[" + now.toISOString() + "] Scan ended durationSec=10 watches=9 listingsScraped=0 listingsValid=0 duplicatesCollapsed=0 candidates=0 alerts=0 telegramSends=0\n";
    const report = buildHealthReport({
      root, now, logText, watches, watchRunning: true, telegramConfigured: true,
    });
    assert.equal(report.layers.watch.watches.length, 9);
    for (const watch of report.layers.watch.watches) {
      assert.equal(watch.metrics.consecutiveZeroScrape, index + 1);
      assert.equal(watch.status, index === 0 ? "WARNING" : "CRITICAL");
    }
    await processHealthAlerts({
      root, now, report, config: loadHealthAlertsConfig({}),
      sendTelegram: async (message) => { messages.push(message); },
    });
    assert.equal(messages.length, index === 0 ? 0 : 1);
  }
  assert.match(messages[0], /newegg/i);
  assert.equal(fs.existsSync(path.join(data, "alert-state.json")), false);
});
