// == codexrCityRuntime.js | codeCityModel (assembled per manifest.json; see COMPONENTS.md) ==
  // -- The city chart: from the rows of an analysis to a city --------------------
  // The rows arrive as the tree babia-treebuilder makes of them. A leaf is a
  // building and a branch a folder; the five fields of the mapping say how big,
  // how tall and of which colour a building is, how many windows it has and how
  // much it glows. Pure functions, no scene.

  var CODE_CITY = {
    // Footprint weights: the layout takes 1 as the smallest building, so small
    // metrics are scaled up until the largest is this many times that.
    areaSpan: 400,
    // Every whole number up to here is exact in the shader.
    maxWindows: 16777216,
    maxGlow: 1.5,
    // The shares of the buildings where the ramp starts and ends. With one file far
    // above the rest, all the others would be the same green; with a few files
    // that have nothing to measure (a 0), the best of the others would be yellow.
    colorFrom: 0.25,
    colorShare: 0.95
  };
  // Low to high: green, yellow, orange, red.
  var METRIC_RAMP = ['#2fa35f', '#b9c23c', '#eda02f', '#d8392b'];
  // Text values, in order of appearance.
  var CATEGORY_COLORS = ['#3f8fd9', '#e0893a', '#4bab6a', '#c65fb0', '#d3bb3d', '#7d74d6', '#3fb3ad', '#d15a5a', '#93a84a', '#a87a55', '#6fa7c7', '#b48bd0'];
  // A building whose colour field says nothing.
  var NO_VALUE_COLOR = '#64748b';

  /** A size as a number (a number written as text too); null when it is not one. */
  function metricNumber(value) {
    if (value === undefined || value === null || typeof value === 'boolean') { return null; }
    if (typeof value === 'string' && value.trim() === '') { return null; }
    var number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function hasField(name) { return typeof name === 'string' && name !== '' && name !== 'none'; }

  function isBranch(node) { return Array.isArray(node?.children); }

  /** Only a leaf says where it is below the analysed folder. */
  function someLeafIsRelative(nodes) {
    return nodes.some(function (node) { return isBranch(node) ? someLeafIsRelative(node.children) : typeof node?.relativePath === 'string'; });
  }

  /**
   * The tree as a flat list of buildings and a map of folders, both with paths
   * of their own (`a/b/c`, unique) for the layout. The analysed folder (or
   * file) is the ground of the whole city, `ground`, not a district: every
   * other folder would only be a smaller copy of it.
   */
  function flattenTree(tree) {
    var nodes = (Array.isArray(tree) ? tree : []).filter(function (node) { return node && typeof node === 'object'; });
    var ground = null;
    // Without a path relative to the analysed folder, the folders over the first
    // fork (/home/ana/project) are all outside the project.
    var deep = !someLeafIsRelative(nodes);
    while (nodes.length === 1 && isBranch(nodes[0]) && (deep || !ground)) {
      ground = nodes[0];
      nodes = ground.children.filter(function (node) { return node && typeof node === 'object'; });
    }
    var buildings = [];
    var folders = new Map();
    var taken = new Set();
    var visit = function (node, parent, index) {
      var name = String(node.name ?? node.uid ?? index).replace(/\//g, '|') || '(unnamed)';
      var path = parent ? parent + '/' + name : name;
      for (var copy = 2; taken.has(path); copy += 1) { path = (parent ? parent + '/' : '') + name + '--' + copy; }
      taken.add(path);
      if (!isBranch(node)) { buildings.push({ path: path, name: name, raw: node }); return; }
      folders.set(path, node);
      node.children.forEach(function (child, at) { if (child && typeof child === 'object') { visit(child, path, at); } });
    };
    nodes.forEach(function (node, index) { visit(node, '', index); });
    return { ground: ground, buildings: buildings, folders: folders };
  }

  /** What the fields of the mapping say of each building; the same order as `buildings`. */
  function readMetrics(buildings, mapping) {
    return buildings.map(function (building) {
      var raw = building.raw;
      var number = function (field) { return hasField(field) ? metricNumber(raw[field]) : null; };
      var area = number(mapping.area);
      var windows = number(mapping.windows);
      var glow = number(mapping.glow);
      var color = hasField(mapping.color) ? raw[mapping.color] : null;
      return {
        area: area === null || area < 0 ? null : area,
        height: Math.max(0, number(mapping.height) ?? 0),
        color: color === undefined || color === '' ? null : color,
        windows: hasField(mapping.windows) ? Math.min(CODE_CITY.maxWindows, Math.floor(Math.max(0, windows ?? 0))) : -1,
        glow: Math.min(CODE_CITY.maxGlow, Math.max(0, glow ?? 0))
      };
    });
  }

  /** The scales of a city: what is its largest building, its tallest one, and where its colours start and end. */
  function metricDomain(metrics) {
    var numbers = [];
    var domain = { area: 0, height: 0, colorMin: Infinity, colorMax: -Infinity, categories: [], numeric: true };
    metrics.forEach(function (metric) {
      domain.area = Math.max(domain.area, metric.area ?? 0);
      domain.height = Math.max(domain.height, metric.height);
      if (metric.color === null) { return; }
      var number = metricNumber(metric.color);
      if (number === null) { domain.numeric = false; } else {
        numbers.push(number);
      }
      if (domain.categories.indexOf(String(metric.color)) < 0) { domain.categories.push(String(metric.color)); }
    });
    if (numbers.length) {
      numbers.sort(function (a, b) { return a - b; });
      var last = numbers.length - 1;
      domain.colorMin = numbers[Math.floor(last * CODE_CITY.colorFrom)];
      domain.colorMax = numbers[Math.ceil(last * CODE_CITY.colorShare)];
      // Almost all the same number: what tells the others apart is above it, or below.
      if (domain.colorMax === domain.colorMin) { domain.colorMax = numbers[last]; }
      if (domain.colorMax === domain.colorMin) { domain.colorMin = numbers[0]; }
    }
    return domain;
  }

  /** One scale for several cities drawn side by side: the same number looks the same in all of them. */
  function mergeDomains(domains) {
    return domains.reduce(function (merged, domain) {
      return {
        area: Math.max(merged.area, domain.area),
        height: Math.max(merged.height, domain.height),
        colorMin: Math.min(merged.colorMin, domain.colorMin),
        colorMax: Math.max(merged.colorMax, domain.colorMax),
        categories: merged.categories.concat(domain.categories.filter(function (name) { return merged.categories.indexOf(name) < 0; })),
        numeric: merged.numeric && domain.numeric
      };
    });
  }

  /** Green for the lowest number, red for the highest ones; one colour per text. */
  function metricColor(value, domain) {
    if (value === null) { return NO_VALUE_COLOR; }
    if (!domain.numeric) { return CATEGORY_COLORS[Math.max(0, domain.categories.indexOf(String(value))) % CATEGORY_COLORS.length]; }
    var span = domain.colorMax - domain.colorMin;
    return rampColor(METRIC_RAMP, span > 0 ? (metricNumber(value) - domain.colorMin) / span : 0);
  }

  /** The weights the layout sizes the footprints with: proportional to the metric. */
  function footprintWeights(metrics, domain) {
    var scale = domain.area > 0 ? Math.max(1, CODE_CITY.areaSpan / domain.area) : 0;
    return metrics.map(function (metric) { return Math.max(1, (metric.area ?? 0) * scale); });
  }

  /** The files of `buildings` laid out in `box`, buildings as the shared city takes them. `fill`: see layoutCity. */
  function planCity(buildings, metrics, domain, box, fill) {
    var weights = footprintWeights(metrics, domain);
    var layout = root.CodeXRCityLayout.layoutCity(buildings.map(function (building, index) {
      return { path: building.path, weight: weights[index] };
    }), [], box, false, fill);
    var files = buildings.map(function (building, index) {
      var rect = layout.files.get(building.path);
      var tall = domain.height > 0 ? metrics[index].height / domain.height : 0;
      return {
        path: building.path, name: building.name,
        x: rect.x, z: rect.z, w: rect.w, d: rect.d, y: rect.y,
        h: box.minHeight + (box.maxHeight - box.minHeight) * tall
      };
    });
    return { files: files, weights: weights, districts: layout.districts, plateHeight: layout.plateHeight, scale: layout.scale };
  }

  /** The metres a plan gives to a unit of side: what two cities have to share for the same number to take the same ground. */
  function unitSide(plan) { return plan.scale ? Math.sqrt(plan.scale.sx * plan.scale.sz) : Infinity; }

  /**
   * Draws the buildings of a plan with `unit` metres per unit of side and leaves
   * the terraces as they are: each city takes its whole box, and the one with
   * less in it has wider streets. `most`: the largest weight of all the cities.
   */
  function shareFootprints(plan, unit, most) {
    if (!plan.scale) { return; }
    var stretch = Math.sqrt(plan.scale.sx / plan.scale.sz);
    plan.files.forEach(function (file, index) {
      var side = root.CodeXRCityLayout.footprintSide(Math.sqrt(plan.weights[index]), Math.sqrt(most)) * unit;
      file.w = side * stretch;
      file.d = side / stretch;
    });
  }
