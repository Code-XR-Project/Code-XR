// == codexrCommonRuntime.js | normalChart (assembled per manifest.json; see COMPONENTS.md) ==
  // -- The normal chart ---------------------------------------------------------
  // The classic analysis the scene was generated with, which every other mode
  // parks and restores: one answer to "which entities are it".

  const NORMAL_CHART_ID_KEYS = ['normalEntityIds', 'visualizationEntityIds', 'chartEntityIds', 'chartEntityId', 'chartId'];

  /** Every id those `keys` of the scene's config hold (one or an array), in key order, repeats included. */
  function collectConfiguredIds(config, keys) {
    const ids = [];
    keys.forEach(function (key) {
      const value = config?.[key];
      if (Array.isArray(value)) {
        value.forEach(function (id) { if (id) { ids.push(String(id)); } });
      } else if (value) {
        ids.push(String(value));
      }
    });
    return ids;
  }

  function uniqueElements(elements) {
    return elements.filter(function (element, index) {
      return !!element && elements.indexOf(element) === index;
    });
  }

  /**
   * The entities of the normal chart, each once: the ones the config names, then
   * its selector, then the marked ones. `holderIdKeys`: config keys to look at
   * first (analysis-mode also counts the root that holds the chart).
   */
  function getNormalChartRoots(config, holderIdKeys) {
    const document = doc();
    if (!document) { return []; }
    const roots = collectConfiguredIds(config, (holderIdKeys || []).concat(NORMAL_CHART_ID_KEYS))
      .map(function (id) { return document.getElementById?.(id); });
    if (config?.chartSelector) { roots.push(document.querySelector?.(config.chartSelector)); }
    document.querySelectorAll?.('[data-codexr-normal-root="true"], [data-codexr-normal-visualization="true"]')
      .forEach(function (element) { roots.push(element); });
    return uniqueElements(roots);
  }
