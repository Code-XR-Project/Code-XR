// == codexrCommonRuntime.js | dataAndResources (assembled per manifest.json; see COMPONENTS.md) ==
  /**
   * The url of a babia-queryjson value in either form: the parsed object, or
   * the raw declaration string ("url: ./data.json; ...") getAttribute returns
   * before A-Frame initialised the component. Any "url:" prefix that leaked
   * into the url itself is stripped, which also heals a value already corrupted
   * to "url: url: ./data.json".
   */
  function readQueryJsonUrl(value) {
    let raw = '';
    if (typeof value === 'string') {
      const match = /(?:^|;)\s*url\s*:\s*([^;]*)/.exec(value);
      raw = match ? match[1] : '';
    } else if (value && typeof value.url === 'string') {
      raw = value.url;
    }
    raw = raw.trim();
    while (/^url\s*:/i.test(raw)) {
      raw = raw.replace(/^url\s*:\s*/i, '');
    }
    return raw.trim();
  }

  /** Records a three.js resource (geometry, material, texture) on its owner's `disposables`; returns it. */
  function trackResource(owner, resource) {
    if (resource) { owner.disposables.push(resource); }
    return resource;
  }

  /** Disposes every resource tracked on `owner.disposables` and empties the list. */
  function disposeTracked(owner) {
    (owner?.disposables || []).forEach(function (resource) {
      try { resource.dispose?.(); } catch { /* already gone */ }
    });
    if (owner) { owner.disposables = []; }
  }

  // The charts that draw a city over the tree: ours and BabiaXR's. Both answer
  // to one contract (`boxes`, `figures`, `interactions`, `animation`,
  // `data.legend_scale`), so whoever reads one reads the other.
  const CITY_CHART_COMPONENTS = ['codexr-code-city', 'babia-boats'];

  function isCityChartComponent(name) { return CITY_CHART_COMPONENTS.includes(name); }

  /** The name of the city component an entity wears, or null. */
  function cityChartNameOf(entity) {
    return CITY_CHART_COMPONENTS.find(function (name) {
      return !!entity?.components?.[name] || !!entity?.getAttribute?.(name);
    }) || null;
  }

  /** The city component of an entity, once A-Frame has it, or null. */
  function cityChartOf(entity) { return entity?.components?.[cityChartNameOf(entity)] || null; }

  /**
   * A boats tree re-rooted at the analysed folder. Folder rows split their
   * full `filePath` (`/home/ana/proj/src/a.ts`, the shared tree contract,
   * chartPresentation.ts), so the tree starts at `home` and every folder above
   * the project became an empty terrace around the city. When every row's
   * split field ends with its own `relativePath` and all agree on the prefix
   * (the analysed folder), the single-child chain down to that folder is
   * dropped and the folder is the one top district. Nodes are returned as
   * they are (uid, name, data): only the levels above the folder go. Any row
   * that does not fit (no relativePath, another prefix, a file analysis'
   * `treePath`) leaves the tree unchanged.
   */
  function rerootBoatsTree(tree, rows, field) {
    if (!Array.isArray(tree) || tree.length !== 1 || !Array.isArray(rows) || !rows.length || !field) { return tree; }
    let rootParts = null;
    for (const row of rows) {
      const relative = String(row?.relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
      const parts = String(row?.[field] || '').split('/').filter(Boolean);
      if (!relative.length || parts.length <= relative.length) { return tree; }
      const offset = parts.length - relative.length;
      for (let index = 0; index < relative.length; index++) {
        if (parts[offset + index] !== relative[index]) { return tree; }
      }
      const prefix = parts.slice(0, offset);
      if (!rootParts) { rootParts = prefix; } else if (prefix.join('/') !== rootParts.join('/')) { return tree; }
    }
    if (!rootParts || rootParts.length < 2) { return tree; }
    let node = tree[0];
    for (let depth = 0; depth < rootParts.length; depth++) {
      if (!node || String(node.name) !== rootParts[depth] || !Array.isArray(node.children)) { return tree; }
      if (depth < rootParts.length - 1) {
        if (node.children.length !== 1) { return tree; }
        node = node.children[0];
      }
    }
    return [node];
  }
