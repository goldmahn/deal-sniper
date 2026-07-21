const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  writeLog,
  getLogPath,
  getProductionLogPath,
  getConfiguredLogRoot,
  setLogRoot,
} = require("../src/logger");

const { processHealthAlerts } = require("../src/health/alerts");
const { HEALTH } = require("../src/health/levels");
const { applyHealthPolicy } = require("../src/health/index");

const tempRoots = [];
const suiteLogRoot = getConfiguredLogRoot();

after(() => {
  setLogRoot(suiteLogRoot);
  for (const root of tempRoots) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function makeTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dealsniper-logger-"));
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  tempRoots.push(root);
  return root;
}

async function withIsolatedLogRoot(root, fn) {
  const previous = getConfiguredLogRoot();
  setLogRoot(root);
  try {
    return await fn();
  } finally {
    setLogRoot(previous);
  }
}

function snapshotProductionLog() {
  const productionPath = getProductionLogPath();
  if (!fs.existsSync(productionPath)) {
    return { path: productionPath, exists: false, size: 0, mtimeMs: 0 };
  }
  const stat = fs.statSync(productionPath);
  return {
    path: productionPath,
    exists: true,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

test("getProductionLogPath always points at the package monthly log", async () => {
  const root = makeTempRoot();
  await withIsolatedLogRoot(root, () => {
    const production = getProductionLogPath();
    assert.match(production, /logs[/\\]dealsniper-\d{4}-\d{2}\.log$/);
    assert.equal(
      path.dirname(path.dirname(production)),
      path.join(__dirname, "..")
    );
    assert.notEqual(getLogPath(), production);
    assert.ok(getLogPath().startsWith(root));
  });
});

test("writeLog with setLogRoot does not append to the production monthly log", async () => {
  const before = snapshotProductionLog();
  const root = makeTempRoot();

  await withIsolatedLogRoot(root, () => {
    writeLog("logger-isolation regression marker");
    const isolatedPath = getLogPath();
    assert.ok(fs.existsSync(isolatedPath));
    const contents = fs.readFileSync(isolatedPath, "utf8");
    assert.match(contents, /logger-isolation regression marker/);

    const after = snapshotProductionLog();
    assert.equal(after.path, before.path);
    assert.equal(after.exists, before.exists);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
  });
});

test("processHealthAlerts with isolated log root leaves production log untouched", async () => {
  const before = snapshotProductionLog();
  const root = makeTempRoot();

  await withIsolatedLogRoot(root, async () => {
    const report = applyHealthPolicy({
      operationalStatus: HEALTH.GREEN,
      overallStatus: HEALTH.GREEN,
      generatedAt: "2026-07-21T12:00:00.000Z",
      layers: {
        watch: { status: HEALTH.GREEN, watches: [] },
        store: { status: HEALTH.GREEN, stores: [] },
        system: { status: HEALTH.GREEN, issues: [] },
        data: {
          status: HEALTH.GREEN,
          liveStatus: HEALTH.GREEN,
          historicalStatus: HEALTH.GREEN,
          issues: [],
        },
      },
    });

    await processHealthAlerts({
      report,
      root,
      now: new Date("2026-07-21T12:00:00.000Z"),
      config: {
        enabled: true,
        dailyDigestHour: 20,
        warningConsecutive: 3,
        warningCooldownMs: 24 * 60 * 60 * 1000,
        criticalCooldownMs: 60 * 60 * 1000,
      },
      sendTelegram: async () => {},
    });

    const after = snapshotProductionLog();
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);

    const isolatedLog = getLogPath();
    assert.ok(fs.existsSync(isolatedLog));
    assert.match(fs.readFileSync(isolatedLog, "utf8"), /Health alerts entered/);
  });
});
