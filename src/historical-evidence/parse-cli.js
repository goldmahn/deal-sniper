function parseIsoBound(value, { endOfDay = false } = {}) {
  if (value == null || value === "") {
    return null;
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return endOfDay ? `${text}T23:59:59.999Z` : `${text}T00:00:00.000Z`;
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    const error = new Error(`Invalid date/time: ${value}`);
    error.code = "INVALID_DATE";
    throw error;
  }
  return date.toISOString();
}

/**
 * Parse CLI argv for the historical evidence report.
 * Unknown flags are rejected to keep runs deterministic and intentional.
 */
function parseHistoricalEvidenceArgs(argv) {
  const args = {
    from: null,
    to: null,
    historyPaths: [],
    allHistory: false,
    confidenceAuditPath: null,
    baselinesPath: null,
    productBaselinesPath: null,
    productsPath: null,
    outputPath: null,
    includeGeneratedAt: false,
    help: false,
  };

  const tokens = [...argv];
  while (tokens.length > 0) {
    const token = tokens.shift();

    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    if (token === "--all-history") {
      args.allHistory = true;
      continue;
    }
    if (token === "--include-generated-at") {
      args.includeGeneratedAt = true;
      continue;
    }
    if (token === "--from") {
      args.from = parseIsoBound(requireValue(token, tokens.shift()), {
        endOfDay: false,
      });
      continue;
    }
    if (token === "--to") {
      args.to = parseIsoBound(requireValue(token, tokens.shift()), {
        endOfDay: true,
      });
      continue;
    }
    if (token === "--history") {
      args.historyPaths.push(pathResolve(requireValue(token, tokens.shift())));
      continue;
    }
    if (token === "--confidence-audit") {
      args.confidenceAuditPath = pathResolve(
        requireValue(token, tokens.shift())
      );
      continue;
    }
    if (token === "--baselines") {
      args.baselinesPath = pathResolve(requireValue(token, tokens.shift()));
      continue;
    }
    if (token === "--product-baselines") {
      args.productBaselinesPath = pathResolve(
        requireValue(token, tokens.shift())
      );
      continue;
    }
    if (token === "--products") {
      args.productsPath = pathResolve(requireValue(token, tokens.shift()));
      continue;
    }
    if (token === "--output") {
      args.outputPath = pathResolve(requireValue(token, tokens.shift()));
      continue;
    }

    const error = new Error(`Unknown argument: ${token}`);
    error.code = "UNKNOWN_ARG";
    throw error;
  }

  if (args.from && args.to && args.from > args.to) {
    const error = new Error("--from must be <= --to");
    error.code = "INVALID_DATE_RANGE";
    throw error;
  }

  return args;
}

function requireValue(flag, value) {
  if (value == null || value.startsWith("--")) {
    const error = new Error(`Missing value for ${flag}`);
    error.code = "MISSING_ARG_VALUE";
    throw error;
  }
  return value;
}

function pathResolve(value) {
  const path = require("path");
  return path.resolve(value);
}

function formatUsage() {
  return `Usage: npm run report:historical-evidence -- [options]

Read-only retrospective evidence report over Deal Sniper history.

Options:
  --from <ISO|YYYY-MM-DD>     Inclusive lower bound on checkedAt
  --to <ISO|YYYY-MM-DD>       Inclusive upper bound on checkedAt
  --history <path>            History JSONL path (repeatable)
  --all-history               Include all monthly files + legacy if present
  --confidence-audit <path>   Override confidence-audit.jsonl
  --baselines <path>          Override baselines.json
  --product-baselines <path>  Override product-baselines.json
  --products <path>           Override products.json
  --output <path>             Write report to this path (fails if exists; rejects any path under repo data/)
  --include-generated-at      Include a non-deterministic generatedAt header
  --help                      Show this help

Default history: latest monthly data/price-history-YYYY-MM.jsonl only.
Does not write under data/ (including nested paths). Refuses to overwrite an existing --output file.
`;
}

module.exports = {
  parseHistoricalEvidenceArgs,
  parseIsoBound,
  formatUsage,
};
