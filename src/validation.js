const { validateStorageCapacity } = require("./storage-capacity");
const { titleHasExcludedTerm } = require("./exclusion-terms");
const { titleMatchesKitLayout } = require("./ram-layout");

function titleHasCapacityGB(title, capacityGB) {
  const pattern = new RegExp(`\\b${capacityGB}\\s*gb\\b`, "i");
  return pattern.test(title);
}

function titleIncludesTerm(title, term) {
  const titleLower = title.toLowerCase();
  const termLower = term.toLowerCase();

  if (titleLower.includes(termLower)) {
    return true;
  }

  if (/\s/.test(termLower)) {
    const compactTitle = titleLower.replace(/\s+/g, "");
    const compactTerm = termLower.replace(/\s+/g, "");
    return compactTitle.includes(compactTerm);
  }

  return false;
}

function titleIncludesNvMeOrInternalPcieM2(title) {
  if (titleIncludesTerm(title, "NVMe")) {
    return true;
  }

  const haystack = String(title ?? "").toLowerCase();
  const looksM2 = /\bm\.?\s*2\b|\bm2\b/.test(haystack);
  const looksPcie = /\bpcie\b|\bpci-express\b|\bgen\s*\d/.test(haystack);
  const looksExternal = /\bexternal\b|\bportable\b|\benclosure\b|\busb\b|\bdock\b/.test(
    haystack
  );

  return looksM2 && looksPcie && !looksExternal;
}

function titleSatisfiesMustIncludeTerm(title, term) {
  if (String(term).toLowerCase() === "nvme") {
    return titleIncludesNvMeOrInternalPcieM2(title);
  }

  return titleIncludesTerm(title, term);
}

function validateListingTitle(title, requirements) {
  if (!requirements) {
    return { validationPassed: true, validationReasons: [] };
  }

  const reasons = [];
  const normalizedTitle = title ?? "";

  if (requirements.generation) {
    const generation = requirements.generation.toLowerCase();
    if (!normalizedTitle.toLowerCase().includes(generation)) {
      reasons.push(`missing generation: ${requirements.generation}`);
    }
  }

  if (requirements.totalCapacityGB != null) {
    if (!titleHasCapacityGB(normalizedTitle, requirements.totalCapacityGB)) {
      reasons.push(`missing capacity: ${requirements.totalCapacityGB}GB`);
    }
  }

  if (requirements.allowedKitLayouts?.length) {
    const hasLayout = requirements.allowedKitLayouts.some((layout) =>
      titleMatchesKitLayout(normalizedTitle, layout)
    );

    if (!hasLayout) {
      reasons.push(
        `missing kit layout (allowed: ${requirements.allowedKitLayouts.join(", ")})`
      );
    }
  }

  if (requirements.storageCapacityTB != null) {
    const capacityValidation = validateStorageCapacity(
      normalizedTitle,
      requirements.storageCapacityTB
    );

    if (!capacityValidation.validationPassed) {
      reasons.push(...capacityValidation.validationReasons);
    }
  }

  if (requirements.mustInclude?.length) {
    for (const term of requirements.mustInclude) {
      if (!titleSatisfiesMustIncludeTerm(normalizedTitle, term)) {
        reasons.push(`missing required term: ${term}`);
      }
    }
  }

  if (requirements.excludeTerms?.length) {
    for (const term of requirements.excludeTerms) {
      if (titleHasExcludedTerm(normalizedTitle, term)) {
        reasons.push(`excluded term: ${term}`);
      }
    }
  }

  return {
    validationPassed: reasons.length === 0,
    validationReasons: reasons,
  };
}

module.exports = { validateListingTitle, titleIncludesNvMeOrInternalPcieM2 };
