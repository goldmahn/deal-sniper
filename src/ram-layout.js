function layoutDetails(moduleCount, capacityPerModuleGB) {
  const modules = Number(moduleCount);
  const perModule = Number(capacityPerModuleGB);

  if (!Number.isFinite(modules) || !Number.isFinite(perModule) || modules <= 0 || perModule <= 0) {
    return null;
  }

  return {
    moduleCount: modules,
    capacityPerModuleGB: perModule,
    totalCapacityGB: modules * perModule,
    normalizedLayout: `${modules}x${perModule}`,
  };
}

function addLayout(layouts, moduleCount, capacityPerModuleGB) {
  const details = layoutDetails(moduleCount, capacityPerModuleGB);
  if (!details) {
    return;
  }

  const existing = layouts.get(details.normalizedLayout);
  if (!existing) {
    layouts.set(details.normalizedLayout, details);
  }
}

function parseRamKitLayouts(title) {
  const normalizedTitle = String(title ?? "");
  const layouts = new Map();

  const countFirstPatterns = [
    /\(\s*(\d+)\s*[x×]\s*(\d+)\s*gb\s*\)/gi,
    /\b(\d+)\s*[x×]\s*(\d+)\s*gb\b/gi,
  ];

  for (const pattern of countFirstPatterns) {
    for (const match of normalizedTitle.matchAll(pattern)) {
      addLayout(layouts, match[1], match[2]);
    }
  }

  for (const match of normalizedTitle.matchAll(/\b(\d+)\s*gb\s*[x×]\s*(\d+)\b/gi)) {
    addLayout(layouts, match[2], match[1]);
  }

  for (const match of normalizedTitle.matchAll(/\b(\d+)\s*gb\s*\(\s*(\d+)[\s-]*pack\s*\)/gi)) {
    addLayout(layouts, match[2], match[1]);
  }

  for (const match of normalizedTitle.matchAll(/\b(\d+)\s*gb\s+(\d+)[\s-]*pack\b/gi)) {
    addLayout(layouts, match[2], match[1]);
  }

  for (const match of normalizedTitle.matchAll(/\bkit\s+of\s+(\d+)\s+(\d+)\s*gb\b/gi)) {
    addLayout(layouts, match[1], match[2]);
  }

  for (const match of normalizedTitle.matchAll(
    /\b(\d+)\s*gb\s+kit\s*\(\s*(\d+)\s*[x×]\s*(\d+)\s*gb\s*\)/gi
  )) {
    addLayout(layouts, match[2], match[3]);
  }

  return [...layouts.values()];
}

function parseRamKitLayout(title) {
  const layouts = parseRamKitLayouts(title);
  return layouts[0] ?? null;
}

function titleMatchesKitLayout(title, layout) {
  const allowed = String(layout).toLowerCase();
  return parseRamKitLayouts(title).some(
    (candidate) => candidate.normalizedLayout.toLowerCase() === allowed
  );
}

module.exports = {
  layoutDetails,
  parseRamKitLayout,
  parseRamKitLayouts,
  titleMatchesKitLayout,
};
