function titleHasEccExclusion(title) {
  const lower = String(title ?? "").toLowerCase();
  const withoutNonEcc = lower.replace(/\bnon[\s-]*ecc\b/g, " ");

  if (/\bregistered\s+ecc\b/.test(withoutNonEcc)) {
    return true;
  }

  if (/\becc\s+registered\b/.test(withoutNonEcc)) {
    return true;
  }

  if (/\becc\s+(?:udimm|rdimm|lrdimm|sodimm|memory|dram|ram)\b/.test(withoutNonEcc)) {
    return true;
  }

  if (/\b(?:udimm|rdimm|lrdimm)\s+ecc\b/.test(withoutNonEcc)) {
    return true;
  }

  return /\becc\b/.test(withoutNonEcc);
}

function titleHasExcludedTerm(title, term) {
  if (String(term).toLowerCase() === "ecc") {
    return titleHasEccExclusion(title);
  }

  const titleLower = String(title ?? "").toLowerCase();
  const termLower = String(term).toLowerCase();
  const escaped = termLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\b${escaped.replace(/\s+/g, "\\s+")}\\b`, "i");

  return pattern.test(titleLower);
}

module.exports = {
  titleHasEccExclusion,
  titleHasExcludedTerm,
};
