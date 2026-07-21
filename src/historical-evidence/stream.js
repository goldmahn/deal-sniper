const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { normalizeObservation } = require("./normalize");

/**
 * Stream a JSONL file line-by-line without loading the whole file.
 * Calls onObservation for each successfully normalized row.
 */
async function streamHistoryFile(filePath, { onObservation, onMalformed, onBlank } = {}) {
  if (!fs.existsSync(filePath)) {
    const error = new Error(`History file not found: ${filePath}`);
    error.code = "HISTORY_MISSING";
    throw error;
  }

  const sourceLabel = path.basename(filePath);
  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  let lineNumber = 0;

  for await (const line of rl) {
    lineNumber += 1;
    if (!line.trim()) {
      onBlank?.({ sourceFile: filePath, sourceLabel, lineNumber });
      continue;
    }

    let raw;
    try {
      raw = JSON.parse(line);
    } catch (error) {
      onMalformed?.({
        sourceFile: filePath,
        sourceLabel,
        lineNumber,
        message: error.message,
      });
      continue;
    }

    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      onMalformed?.({
        sourceFile: filePath,
        sourceLabel,
        lineNumber,
        message: "JSON value is not an object",
      });
      continue;
    }

    const observation = normalizeObservation(raw, {
      sourceFile: filePath,
      sourceLabel,
    });
    onObservation?.(observation, { lineNumber });
  }

  return { sourceFile: filePath, sourceLabel, lineNumber };
}

module.exports = {
  streamHistoryFile,
};
