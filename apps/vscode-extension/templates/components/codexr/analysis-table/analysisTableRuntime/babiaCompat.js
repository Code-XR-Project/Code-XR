// == analysisTableRuntime.js | babiaCompat (assembled per manifest.json; see COMPONENTS.md) ==
  // BabiaXR 1.3.4 resizes an axis by animating `line__<axis>axis.end` with
  // A-Frame's `animation` component. Under A-Frame 1.7.1 that animation never
  // changes the multi-property `line.end`, so an axis keeps the length of its
  // FIRST build forever: a chart that shrinks (20-row slice after an all-rows
  // build, a re-analysis, a remap, an evolution frame) leaves its axis hanging
  // off the table. Every axis line is therefore written directly; the labels
  // keep Babia's fade, which animates a plain number and works.
  var BABIA_AXIS_COMPONENT_NAMES = ['babia-axis-x', 'babia-axis-y', 'babia-axis-z'];
  var BABIA_COMPAT_PATCH_FLAG = '__codexrDirectLine';

  // A resized axis changes the chart's footprint without any event the
  // containment listens to, so a chart first built over more rows kept the
  // scale fitted to the long axis (a sliver for ~15 s on 400 rows). Ask the
  // enclosing containment for a re-fit once the burst of axis updates (x, y,
  // labels) is over; the delay clears requestRenormalize's debounce window.
  var AXIS_RESIZE_REFIT_DELAY_MS = 320;
  var AXIS_RESIZE_TIMER_KEY = '__codexrAxisResizeRefitTimer';

  function findContainmentComponent(el) {
    var node = el;
    while (node) {
      var component = node.components && node.components[COMPONENT_NAME];
      if (component) {
        return component;
      }
      node = node.parentNode;
    }
    return null;
  }

  function notifyContainmentOfAxisResize(el) {
    var component = findContainmentComponent(el);
    if (!component || typeof component.requestRenormalize !== 'function' || typeof setTimeout !== 'function') {
      return false;
    }
    if (component[AXIS_RESIZE_TIMER_KEY]) {
      clearTimeout(component[AXIS_RESIZE_TIMER_KEY]);
    }
    component[AXIS_RESIZE_TIMER_KEY] = setTimeout(function () {
      component[AXIS_RESIZE_TIMER_KEY] = null;
      component.requestRenormalize('babia-axis-resized');
    }, AXIS_RESIZE_REFIT_DELAY_MS);
    return true;
  }

  function patchBabiaAxisPrototype(axis) {
    var proto = axis ? Object.getPrototypeOf(axis) : null;
    if (!proto || typeof proto.updateLine !== 'function' || proto.updateLine[BABIA_COMPAT_PATCH_FLAG]) {
      return false;
    }
    var originalUpdateLine = proto.updateLine;
    var directUpdateLine = function (length, color) {
      var anim = this.anim;
      this.anim = false;
      try {
        return originalUpdateLine.call(this, length, color);
      } finally {
        this.anim = anim;
        notifyContainmentOfAxisResize(this.el);
      }
    };
    directUpdateLine[BABIA_COMPAT_PATCH_FLAG] = true;
    proto.updateLine = directUpdateLine;
    return true;
  }

  function installBabiaAxisLineCompat(aframe) {
    var patched = [];
    if (!aframe || !aframe.components) {
      return patched;
    }
    BABIA_AXIS_COMPONENT_NAMES.forEach(function (name) {
      var registered = aframe.components[name];
      var Component = registered && registered.Component;
      var proto = Component && Component.prototype;
      if (!proto || typeof proto.init !== 'function' || proto.init[BABIA_COMPAT_PATCH_FLAG]) {
        return;
      }
      var originalInit = proto.init;
      var patchedInit = function () {
        var result = originalInit.apply(this, arguments);
        // The Axis class is private to the Babia bundle; its prototype is
        // reachable only through an instance, so the first one patches it.
        patchBabiaAxisPrototype(this.axis);
        return result;
      };
      patchedInit[BABIA_COMPAT_PATCH_FLAG] = true;
      proto.init = patchedInit;
      patched.push(name);
    });
    return patched;
  }

  // Babia sets whatever file answers, in the order they answer: a movie frame,
  // a drilled folder or a re-analysis asked for first and answered last stayed
  // on the table under the title of the newer one. Only the last request of
  // each producer reaches its charts.
  function installBabiaLastRequestWins(proto) {
    if (typeof proto.getJSON !== 'function') { return; }
    var originalGetJSON = proto.getJSON;
    proto.getJSON = function (url) {
      var component = this;
      var request = component.__codexrRequest = (component.__codexrRequest || 0) + 1;
      // The original, with a NotiBuffer that asks first.
      var reader = Object.create(component);
      reader.notiBuffer = {
        set: function (rows) {
          if (request === component.__codexrRequest) { component.notiBuffer.set(rows); }
        }
      };
      return originalGetJSON.call(reader, url);
    };
  }

  // `babia-queryjson` with neither `data` nor `url` fetches the empty URL,
  // i.e. the scene page itself, and fails parsing it as JSON. Generated
  // scenes declare the row slice that way on purpose: an EMPTY producer, so
  // the chart reading it waits for the first real slice instead of building
  // over all rows (or over an empty array, which yields -Infinity axes).
  function installBabiaQueryJsonCompat(aframe) {
    var registered = aframe && aframe.components && aframe.components['babia-queryjson'];
    var proto = registered && registered.Component && registered.Component.prototype;
    if (!proto || typeof proto.update !== 'function' || proto.update[BABIA_COMPAT_PATCH_FLAG]) {
      return false;
    }
    var originalUpdate = proto.update;
    var patchedUpdate = function () {
      var data = this.data || {};
      if (!data.data && !data.url) {
        return undefined;
      }
      return originalUpdate.apply(this, arguments);
    };
    patchedUpdate[BABIA_COMPAT_PATCH_FLAG] = true;
    proto.update = patchedUpdate;
    installBabiaLastRequestWins(proto);
    return true;
  }

  // BabiaXR 1.3.4 pie/doughnut legends: each slice's `mouseleave` runs
  // `chartEl.removeChild(legend)`, but a rebuild (re-analysis, pie <-> donut,
  // remap) has already emptied the chart, legend included. The old slice
  // still gets its `mouseleave` when the cursor moves on, and removeChild
  // throws an uncaught NotFoundError (CHARTS-16). Only that one case is
  // swallowed: a hover legend that is no longer a child of the chart.
  var BABIA_LEGEND_CHART_COMPONENT_NAMES = ['babia-pie', 'babia-doughnut'];
  var BABIA_LEGEND_CLASS = 'babiaxrLegend';

  function isDetachedBabiaLegend(parent, child) {
    return !!child && child.parentNode !== parent
      && !!child.classList && typeof child.classList.contains === 'function'
      && child.classList.contains(BABIA_LEGEND_CLASS);
  }

  function guardBabiaLegendRemoval(el) {
    if (!el || typeof el.removeChild !== 'function' || el.removeChild[BABIA_COMPAT_PATCH_FLAG]) {
      return false;
    }
    var originalRemoveChild = el.removeChild;
    var guardedRemoveChild = function (child) {
      if (isDetachedBabiaLegend(this, child)) {
        return child;
      }
      return originalRemoveChild.call(this, child);
    };
    guardedRemoveChild[BABIA_COMPAT_PATCH_FLAG] = true;
    el.removeChild = guardedRemoveChild;
    return true;
  }

  function installBabiaLegendCompat(aframe) {
    var patched = [];
    if (!aframe || !aframe.components) {
      return patched;
    }
    BABIA_LEGEND_CHART_COMPONENT_NAMES.forEach(function (name) {
      var registered = aframe.components[name];
      var proto = registered && registered.Component && registered.Component.prototype;
      if (!proto || typeof proto.init !== 'function' || proto.init[BABIA_COMPAT_PATCH_FLAG]) {
        return;
      }
      var originalInit = proto.init;
      var patchedInit = function () {
        guardBabiaLegendRemoval(this.el);
        return originalInit.apply(this, arguments);
      };
      patchedInit[BABIA_COMPAT_PATCH_FLAG] = true;
      proto.init = patchedInit;
      patched.push(name);
    });
    return patched;
  }

  // With no rows these charts measure the tallest of nothing: cylinders throw
  // half-way and bubbles draw NaN, with the axes of the previous rows left on
  // the table. There is nothing to build: the containment is asked to look
  // again, and it hides the chart and says that there is no data.
  var BABIA_AXIS_CHART_COMPONENT_NAMES = ['babia-bars', 'babia-barsmap', 'babia-cyls', 'babia-cylsmap', 'babia-bubbles'];

  // They look each label up in a plain object, where `constructor` (every
  // class of JavaScript) and `toString` are always found: bars and cylinders
  // stopped at that function, and bubbles placed it nowhere. While they draw,
  // such a label ends in a space, which nobody sees.
  function withoutInheritedLabels(rows, fields) {
    if (!Array.isArray(rows)) { return rows; }
    var isInherited = function (row, field) { return typeof row?.[field] === 'string' && row[field] in Object.prototype; };
    return rows.map(function (row) {
      var inherited = fields.filter(function (field) { return isInherited(row, field); });
      if (!inherited.length) { return row; }
      var copy = Object.assign({}, row);
      inherited.forEach(function (field) { copy[field] = row[field] + ' '; });
      return copy;
    });
  }

  function installBabiaAxisChartCompat(aframe) {
    BABIA_AXIS_CHART_COMPONENT_NAMES.forEach(function (name) {
      var registered = aframe && aframe.components && aframe.components[name];
      var proto = registered && registered.Component && registered.Component.prototype;
      if (!proto || typeof proto.updateChart !== 'function' || proto.updateChart[BABIA_COMPAT_PATCH_FLAG]) {
        return;
      }
      var originalUpdateChart = proto.updateChart;
      var patchedUpdateChart = function () {
        var rows = this.currentData || this.newData;
        if (Array.isArray(rows) && rows.length === 0) {
          notifyContainmentOfAxisResize(this.el);
          return undefined;
        }
        var source = this.currentData ? 'currentData' : 'newData';
        this[source] = withoutInheritedLabels(rows, [this.data?.x_axis, this.data?.z_axis]);
        try {
          return originalUpdateChart.apply(this, arguments);
        } finally {
          this[source] = rows;
        }
      };
      patchedUpdateChart[BABIA_COMPAT_PATCH_FLAG] = true;
      proto.updateChart = patchedUpdateChart;
    });
  }

  // babia-cylsmap adds 0.25 to its lists of label places, which makes texts of
  // them: '1' and '0.25' are read as 10.25, and the only label of the Z axis (a
  // project of one language) was drawn ten times too far. The numbers, again.
  function readShiftedTicks(ticks) {
    var shifted = typeof ticks === 'string' && /^(.+)0\.25$/.exec(ticks);
    return shifted ? shifted[1].split(',').map(function (tick) { return Number(tick) + 0.25; }) : ticks;
  }

  function installBabiaCylsmapAxisCompat(aframe) {
    var proto = aframe?.components?.['babia-cylsmap']?.Component?.prototype;
    if (typeof proto?.updateAxis !== 'function' || proto.updateAxis[BABIA_COMPAT_PATCH_FLAG]) { return; }
    var originalUpdateAxis = proto.updateAxis;
    var patchedUpdateAxis = function (xLabels, xTicks, xLength, maxValue, zLabels, zTicks, zLength) {
      return originalUpdateAxis.call(this, xLabels, readShiftedTicks(xTicks), xLength, maxValue,
        zLabels, readShiftedTicks(zTicks), zLength);
    };
    patchedUpdateAxis[BABIA_COMPAT_PATCH_FLAG] = true;
    proto.updateAxis = patchedUpdateAxis;
  }

  // babia-treebuilder splits the full path of every row, so a folder analysis
  // of /home/ana/proj grew a district for home, ana and every folder above
  // the project: empty terraces stacked under the city. The tree it hands its
  // consumers (the scene chart, the evolution movie) is re-rooted at the
  // analysed folder (CodeXRCommonRuntime.rerootBoatsTree); uids and names are
  // untouched, so picking, drill-down and collaboration keep their keys.
  function installBabiaTreeBuilderCompat(aframe) {
    var registered = aframe && aframe.components && aframe.components['babia-treebuilder'];
    var proto = registered && registered.Component && registered.Component.prototype;
    if (!proto || typeof proto.processData !== 'function' || proto.processData[BABIA_COMPAT_PATCH_FLAG]) {
      return false;
    }
    var originalProcessData = proto.processData;
    var patchedProcessData = function (rows) {
      var buffer = this.notiBuffer;
      var reroot = root.CodeXRCommonRuntime && root.CodeXRCommonRuntime.rerootBoatsTree;
      var settings = this.data || {};
      // Going from a folder to a file puts other rows behind the same source
      // before this tree is taken away: they have no path to build it with.
      if (Array.isArray(rows) && rows.length && settings.field
        && rows.every(function (row) { return typeof row?.[settings.field] !== 'string'; })) {
        return undefined;
      }
      if (!buffer || typeof buffer.set !== 'function' || typeof reroot !== 'function' || settings.build_root) {
        return originalProcessData.apply(this, arguments);
      }
      var hadOwnSet = Object.prototype.hasOwnProperty.call(buffer, 'set');
      var originalSet = buffer.set;
      buffer.set = function (tree) {
        return originalSet.call(this, reroot(tree, rows, settings.field));
      };
      try {
        return originalProcessData.apply(this, arguments);
      } finally {
        if (hadOwnSet) { buffer.set = originalSet; } else { delete buffer.set; }
      }
    };
    patchedProcessData[BABIA_COMPAT_PATCH_FLAG] = true;
    proto.processData = patchedProcessData;
    return true;
  }

  // Boats takes the size of a building from its field as it comes: one "N/A", or
  // one negative area (a balance), was a size that is not a number for every
  // building after it, and the scale of the table stayed broken with any other
  // field. While it draws, a number written as a text is one, and what cannot be
  // a size is no value, which it draws with the smallest one.
  function drawableBoatValue(value, isSize) {
    if (value === undefined || value === null) { return value; }
    var number = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
    return isFinite(number) && !(isSize && number < 0) ? number : null;
  }

  // A row that has something in this field is a district for BabiaXR. In the
  // data of a person it can be a number: the children of each family.
  var BOATS_BRANCH_FIELD = 'children';
  var BOATS_COUNT_FIELD = 'children ';
  var BOATS_FIELD_SETTINGS = ['height', 'area', 'width', 'depth', 'color', 'windows', 'glow'];

  function withCountedChildren(data) {
    var counted = BOATS_FIELD_SETTINGS.filter(function (setting) { return data[setting] === BOATS_BRANCH_FIELD; });
    return counted.length === 0 ? data : counted.reduce(function (copy, setting) {
      copy[setting] = BOATS_COUNT_FIELD;
      return copy;
    }, Object.assign({}, data));
  }

  function withDrawableBoats(tree, data, originals) {
    var sizes = data.area ? [data.area] : [data.width, data.depth];
    var fields = [data.height, data.windows, data.glow].concat(sizes);
    return tree.map(function (node) {
      if (Array.isArray(node?.children)) {
        var children = withDrawableBoats(node.children, data, originals);
        return children.every(function (child, index) { return child === node.children[index]; })
          ? node : Object.assign({}, node, { children: children });
      }
      var copy = node;
      if (node?.children !== undefined) {
        copy = Object.assign({}, node, { children: null });
        copy[BOATS_COUNT_FIELD] = node.children;
      }
      fields.forEach(function (field) {
        var value = copy && field ? copy[field] : undefined;
        var drawn = drawableBoatValue(value, sizes.indexOf(field) >= 0);
        if (drawn === value) { return; }
        if (copy === node) { copy = Object.assign({}, node); }
        copy[field] = drawn;
      });
      if (copy !== node) { originals.set(copy, node); }
      return copy;
    });
  }

  function installBabiaBoatsCompat(aframe) {
    var proto = aframe?.components?.['babia-boats']?.Component?.prototype;
    if (typeof proto?.processData !== 'function' || proto.processData[BABIA_COMPAT_PATCH_FLAG]) { return false; }
    var originalProcessData = proto.processData;
    var patchedProcessData = function (tree) {
      if (!Array.isArray(tree)) { return originalProcessData.apply(this, arguments); }
      var originals = new Map();
      var settings = this.data;
      var result;
      this.data = withCountedChildren(settings || {});
      try {
        result = originalProcessData.call(this, withDrawableBoats(tree, this.data, originals));
      } finally {
        this.data = settings;
        this.newData = tree;
      }
      // The label of a building says what its file has.
      if (originals.size) {
        this.boxes?.forEach?.(function (box) {
          var node = originals.get(box.babiaRawData);
          if (node) { box.babiaRawData = box.babiaFigure.rawData = node; }
        });
      }
      return result;
    };
    patchedProcessData[BABIA_COMPAT_PATCH_FLAG] = true;
    proto.processData = patchedProcessData;
    return true;
  }

  var CHART_SOURCE_PRODUCER_COMPONENTS = ['babia-queryjson', 'babia-treebuilder', 'babia-filter'];

  /**
   * Rows the chart's data source currently holds: 0 when the producer has an
   * empty array, null when it cannot tell (no producer yet, no data yet, or a
   * shape it does not know). Containment uses it to tell an empty dataset
   * (nothing to draw: say so) from geometry that is still being built.
   */
  function resolveChartSourceRowCount(el) {
    var components = el && el.components;
    if (!components) {
      return null;
    }
    var names = Object.keys(components);
    for (var i = 0; i < names.length; i += 1) {
      var name = names[i];
      if ((name.indexOf('babia-') !== 0 && name !== CODE_CITY_COMPONENT_NAME) || CHART_SOURCE_PRODUCER_COMPONENTS.indexOf(name) !== -1) {
        continue;
      }
      var from = components[name] && components[name].data && components[name].data.from;
      if (!from || typeof from !== 'string') {
        continue;
      }
      var doc = el.ownerDocument || root.document;
      var producerEl = doc && typeof doc.getElementById === 'function' ? doc.getElementById(from) : null;
      if (!producerEl || !producerEl.components) {
        return null;
      }
      for (var j = 0; j < CHART_SOURCE_PRODUCER_COMPONENTS.length; j += 1) {
        var producer = producerEl.components[CHART_SOURCE_PRODUCER_COMPONENTS[j]];
        var buffered = producer && producer.notiBuffer ? producer.notiBuffer.data : undefined;
        if (Array.isArray(buffered)) {
          return buffered.length;
        }
      }
      return null;
    }
    return null;
  }

  installBabiaAxisLineCompat(AFRAME);
  installBabiaQueryJsonCompat(AFRAME);
  installBabiaLegendCompat(AFRAME);
  installBabiaTreeBuilderCompat(AFRAME);
  installBabiaAxisChartCompat(AFRAME);
  installBabiaCylsmapAxisCompat(AFRAME);
  installBabiaBoatsCompat(AFRAME);

