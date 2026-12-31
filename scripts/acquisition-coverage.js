// Read-only. Match observations to completed, non-overlapping scan windows.
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { parseLogContent } = require("../src/health/log-parser");

function completed(events) {
  const windows = [];
  let start;
  for (const event of events) {
    if (event.type === "scan_started") start = Date.parse(event.timestamp);
    if (event.type !== "scan_ended" || start === undefined) continue;
    const end = Date.parse(event.timestamp);
    if (!Number.isFinite(start + end) || end < start || start <= windows.at(-1)?.end) {
      throw new Error("Invalid or overlapping completed scans");
    }
    windows.push({ start, end });
    start = undefined;
  }
  if (!windows.length) throw new Error("No completed scans");
  return windows;
}

// Fraction of possible start times for a short event that include a sample.
// Assume continuous availability and uniform starts within the observed period.
function exposure(times, start, end, duration) {
  if (end <= start) return null;
  let covered = 0;
  let previous = start;
  for (const time of times) {
    covered += Math.min(time - previous, duration);
    previous = time;
  }
  return +(100 * covered / (end - start)).toFixed(2);
}

async function summarize(events, lines) {
  const windows = completed(events);
  const groups = new Map();
  let unmatched = 0, malformed = 0, rows = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    rows++;
    let row;
    try { row = JSON.parse(line); } catch { malformed++; continue; }
    const time = Date.parse(row?.checkedAt);
    if (!Number.isFinite(time) || !row.store || !row.watchName) { malformed++; continue; }
    let low = 0, high = windows.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (windows[mid].end < time) low = mid + 1;
      else high = mid;
    }
    if (!windows[low] || windows[low].start > time) { unmatched++; continue; }
    const key = JSON.stringify([row.store, row.watchName]);
    if (!groups.has(key)) groups.set(key, {
      store: row.store, watch: row.watchName, scans: new Set(), valid: new Set(), products: new Map(),
    });
    const g = groups.get(key);
    g.scans.add(low);
    if (row.validationPassed !== true || !Number.isFinite(row.price) || row.price <= 0 ||
        typeof row.productKey !== "string" || !row.productKey.trim()) continue;
    g.valid.add(low);
    if (!g.products.has(row.productKey)) g.products.set(row.productKey, new Map());
    const samples = g.products.get(row.productKey);
    samples.set(low, Math.min(time, samples.get(low) ?? Infinity));
  }
  const start = windows[0].start, end = windows.at(-1).end;
  const percent = times => exposure(times, start, end, 300000);
  const watches = Array.from(groups.values(), g => {
    const hits = Array.from(g.products.values(), samples =>
      percent([...samples.values()].sort((a, b) => a - b))).sort((a, b) => a - b);
    return {
      store: g.store, watch: g.watch, observedScans: g.scans.size,
      usableScans: g.valid.size, distinctKeys: hits.length,
      medianKey5minPct: !hits.length || end === start ? null :
        +((hits[Math.floor((hits.length - 1) / 2)] + hits[Math.floor(hits.length / 2)]) / 2).toFixed(2),
      bestKey5minPct: hits.at(-1) ?? null,
    };
  });
  return { rows, malformed, unmatched, scans: windows.length,
    start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    everyScan5minPct: percent(windows.map(w => w.start)), watches };
}

async function main(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Expected YYYY-MM");
  const root = path.resolve(__dirname, "..");
  const events = parseLogContent(fs.readFileSync(path.join(root, "logs", "dealsniper-" + month + ".log"), "utf8"));
  const input = fs.createReadStream(path.join(root, "data", "price-history-" + month + ".jsonl"));
  const result = await summarize(events, readline.createInterface({ input, crlfDelay: Infinity }));
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) main(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { summarize, exposure };
