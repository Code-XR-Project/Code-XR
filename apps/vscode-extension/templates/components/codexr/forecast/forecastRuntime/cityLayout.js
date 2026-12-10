// == forecastRuntime.js | cityLayout (assembled per manifest.json; see COMPONENTS.md) ==
  // A squarified treemap of the folder tree (Bruls, Huizing & van Wijk):
  // every folder is a district plate, every file a lot whose area follows
  // its size. Pure: plain numbers in, rectangles out (tested in Node).

  var DISTRICT_PAD = 0.03;
  var LOT_FILL = 0.8;
  var MAX_PADDED_DEPTH = 4;

  function fileWeight(file) {
    return Math.sqrt(Math.max(12, Number(file.loc) || 0));
  }

  /** Folder tree of the files; a chain of single-folder levels collapses into one. */
  function buildTree(files) {
    var tree = { name: '', path: '', folders: {}, files: [], weight: 0 };
    files.forEach(function (file, index) {
      var parts = String(file.path).split('/');
      parts.pop();
      var node = tree;
      parts.forEach(function (part) {
        if (!node.folders[part]) {
          node.folders[part] = { name: part, path: node.path ? node.path + '/' + part : part, folders: {}, files: [], weight: 0 };
        }
        node = node.folders[part];
      });
      node.files.push({ index: index, weight: fileWeight(file) });
    });
    (function sum(node) {
      node.weight = node.files.reduce(function (total, file) { return total + file.weight; }, 0);
      Object.keys(node.folders).forEach(function (key) { node.weight += sum(node.folders[key]); });
      return node.weight;
    })(tree);
    (function collapse(node) {
      Object.keys(node.folders).forEach(function (key) {
        var child = node.folders[key];
        while (!child.files.length && Object.keys(child.folders).length === 1) {
          var only = child.folders[Object.keys(child.folders)[0]];
          only.name = child.name + '/' + only.name;
          child = only;
        }
        node.folders[key] = child;
        collapse(child);
      });
    })(tree);
    return tree;
  }

  function worstRatio(row, side) {
    var total = row.reduce(function (sum, item) { return sum + item.area; }, 0);
    var max = 0;
    var min = Infinity;
    row.forEach(function (item) { max = Math.max(max, item.area); min = Math.min(min, item.area); });
    var s2 = side * side;
    var t2 = total * total;
    return Math.max(s2 * max / t2, t2 / (s2 * min));
  }

  /**
   * Squarify `items` ({weight}) into rect {x, z, w, d} (x, z the min corner).
   * Returns rects in the items' order.
   */
  function squarify(items, rect) {
    var out = new Array(items.length);
    var total = items.reduce(function (sum, item) { return sum + item.weight; }, 0);
    if (!items.length || total <= 0) { return out; }
    var scale = (rect.w * rect.d) / total;
    var queue = items.map(function (item, index) { return { index: index, area: item.weight * scale }; })
      .sort(function (a, b) { return b.area - a.area || a.index - b.index; });
    var free = { x: rect.x, z: rect.z, w: rect.w, d: rect.d };
    var row = [];
    function layoutRow() {
      var area = row.reduce(function (sum, item) { return sum + item.area; }, 0);
      var horizontal = free.w >= free.d;
      var thickness = area / (horizontal ? free.d : free.w);
      var offset = 0;
      row.forEach(function (item) {
        var length = item.area / Math.max(1e-12, thickness);
        out[item.index] = horizontal
          ? { x: free.x, z: free.z + offset, w: thickness, d: length }
          : { x: free.x + offset, z: free.z, w: length, d: thickness };
        offset += length;
      });
      if (horizontal) { free.x += thickness; free.w -= thickness; } else { free.z += thickness; free.d -= thickness; }
      row = [];
    }
    queue.forEach(function (item) {
      var side = Math.min(free.w, free.d);
      if (row.length && worstRatio(row.concat([item]), side) > worstRatio(row, side)) { layoutRow(); }
      row.push(item);
    });
    if (row.length) { layoutRow(); }
    return out;
  }

  /**
   * The city: districts {x, z, w, d, depth, name, path} and one lot per file
   * {x, z, w, d} (centres, in table metres around the city centre).
   */
  function layoutCity(files, box) {
    var size = box || CITY;
    var lots = new Array(files.length);
    var districts = [];
    var tree = buildTree(files);
    function place(node, rect, depth) {
      var children = Object.keys(node.folders).sort().map(function (key) { return { folder: node.folders[key], weight: node.folders[key].weight }; })
        .concat(node.files.map(function (file) { return { file: file, weight: file.weight }; }));
      var rects = squarify(children, rect);
      children.forEach(function (child, i) {
        var r = rects[i];
        if (!r) { return; }
        if (child.folder) {
          var pad = depth < MAX_PADDED_DEPTH ? Math.min(DISTRICT_PAD, r.w * 0.12, r.d * 0.12) : 0;
          districts.push({ x: r.x + r.w / 2, z: r.z + r.d / 2, w: r.w, d: r.d, depth: depth, name: child.folder.name, path: child.folder.path });
          place(child.folder, { x: r.x + pad, z: r.z + pad, w: Math.max(1e-6, r.w - 2 * pad), d: Math.max(1e-6, r.d - 2 * pad) }, depth + 1);
        } else {
          lots[child.file.index] = { x: r.x + r.w / 2, z: r.z + r.d / 2, w: r.w * LOT_FILL, d: r.d * LOT_FILL, depth: depth };
        }
      });
    }
    place(tree, { x: -size.width / 2, z: -size.depth / 2, w: size.width, d: size.depth }, 0);
    return { lots: lots, districts: districts };
  }
