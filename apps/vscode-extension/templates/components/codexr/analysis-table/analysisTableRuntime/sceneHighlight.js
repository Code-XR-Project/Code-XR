// == analysisTableRuntime.js | sceneHighlight (assembled per manifest.json; see COMPONENTS.md) ==
  // #541 (O38): "Show in scene" for an agent turn. The host (the Code-XR IDE,
  // or VS Code) asks the analysis server, which sends `highlight-in-scene` to
  // the room (core/server/analysis/sceneHighlight.ts defines it):
  //   { action: 'set', files: [{ path, functions? }] }   paths relative to the analysed folder
  //   { action: 'clear' }
  // In the classic city each matching chart element gets a thin steel outline
  // and a roof plate (a function's element when the chart draws functions); in
  // Agent Flow the matching buildings and their function floors do (boxes from
  // CodeXRAgentFlowRuntime.highlightBox). Other analyses show nothing. The
  // outlines stay until the host clears them, the next highlight replaces
  // them, Escape is pressed in the scene, or the scene switches analysis.
  // Flat, unlit, no glow: the steel-slate look. Shares the local-page rule and
  // the path normalisation of sceneReveal.js (same runtime scope).
  var HIGHLIGHT_MESSAGE = 'highlight-in-scene';
  var HIGHLIGHT_ROOT_ID = 'codexr-highlight-root';
  var HIGHLIGHT_MODES = ['single', 'agent-flow'];
  var HIGHLIGHT_COLORS = {
    edge: '#7b93ab',
    functionEdge: '#a9bccd',
    plate: '#5d748c',
    labelLight: '#e2e8f0',
    labelDark: '#334155'
  };
  var HIGHLIGHT_LABEL_CAP = 12;
  var HIGHLIGHT_TARGET_CAP = 200;
  var HIGHLIGHT_WATCH_MS = 1000;
  var highlightState = { files: null, mode: null, rootEl: null, signature: '', watch: null, registered: false, keyBound: false, count: 0 };

  function highlightBaseName(value) {
    var normalized = normalizeRevealPath(value);
    return normalized.slice(normalized.lastIndexOf('/') + 1);
  }

  /** Validated `files` of a `set` payload (relative paths, function names), or null. */
  function highlightFilesOf(payload) {
    if (!payload || payload.action !== 'set' || !Array.isArray(payload.files)) { return null; }
    var files = [];
    payload.files.forEach(function (entry) {
      var path = normalizeRevealPath(entry?.path);
      if (!path || path.indexOf('..') === 0) { return; }
      var functions = Array.isArray(entry.functions)
        ? entry.functions.filter(function (name) { return typeof name === 'string' && name.trim() !== ''; }).map(function (name) { return name.trim(); })
        : [];
      files.push({ path: path, functions: functions });
    });
    return files.length ? files : null;
  }

  /**
   * A matcher from a path the scene carries (relative, absolute, or a bare
   * file name) to the requested file it stands for, or null. An exact
   * relative path wins, then the same path in another case (Windows and macOS
   * fold it), then an absolute path ending in the requested one at a folder
   * boundary; a bare file name matches only when one requested file has it.
   */
  function highlightPathMatcher(files) {
    var exact = {};
    var folded = {};
    var byName = {};
    (files || []).forEach(function (file) {
      exact[file.path] = file;
      folded[file.path.toLowerCase()] = folded[file.path.toLowerCase()] || file;
      var name = highlightBaseName(file.path).toLowerCase();
      byName[name] = byName[name] === undefined ? file : null;
    });
    return function (candidate) {
      var raw = String(candidate == null ? '' : candidate).replace(/\\/g, '/');
      var path = normalizeRevealPath(raw);
      if (!path) { return null; }
      if (exact[path]) { return exact[path]; }
      var lower = path.toLowerCase();
      if (folded[lower]) { return folded[lower]; }
      var absolute = /^\//.test(raw) || /^[a-zA-Z]:\//.test(raw);
      if (absolute) {
        var match = null;
        (files || []).forEach(function (file) {
          var tail = '/' + file.path.toLowerCase();
          if (!match && ('/' + lower).slice(-tail.length) === tail) { match = file; }
        });
        return match;
      }
      return path.indexOf('/') === -1 ? byName[lower] || null : null;
    };
  }

  /** Whether `name` (a function as the scene names it) is one of `wanted`: exact, or the same last segment (`Foo.bar` / `Foo::bar` / `bar`). */
  function highlightFunctionMatches(wanted, name) {
    if (!wanted || !wanted.length || typeof name !== 'string' || !name) { return false; }
    var last = function (value) { var parts = String(value).split(/::|\.|#/); return parts[parts.length - 1]; };
    return wanted.some(function (candidate) { return candidate === name || last(candidate) === last(name); });
  }

  function highlightMode() {
    return revealMode();
  }

  function highlightSupported(mode) {
    return HIGHLIGHT_MODES.indexOf(mode) !== -1;
  }

  function worldBoxOf(element) {
    var THREE = root.AFRAME?.THREE;
    if (!THREE || !element?.object3D) { return null; }
    var box = new THREE.Box3().setFromObject(element.object3D);
    if (box.isEmpty()) { return null; }
    return { min: { x: box.min.x, y: box.min.y, z: box.min.z }, max: { x: box.max.x, y: box.max.y, z: box.max.z } };
  }

  /** The classic chart's elements for `files`: file rows by path, function rows by file and name. */
  function classicHighlightTargets(files) {
    var chart = root.document?.getElementById?.('chart');
    if (!chart?.querySelectorAll) { return []; }
    var match = highlightPathMatcher(files);
    var targets = [];
    var elements = chart.querySelectorAll('*');
    for (var index = 0; index < elements.length && targets.length < HIGHLIGHT_TARGET_CAP; index++) {
      var element = elements[index];
      var raw = element.babiaRawData;
      var target = null;
      if (raw && typeof raw === 'object' && !Array.isArray(raw.children)) {
        if (raw.functionName !== undefined) {
          var owner = match(raw.relativePath || raw.filePath || '');
          if (owner && highlightFunctionMatches(owner.functions, String(raw.functionName))) {
            target = { kind: 'function', path: owner.path, label: String(raw.functionName) };
          }
        } else {
          var file = match(raw.relativePath || raw.filePath || raw.fileName || '');
          if (file) { target = { kind: 'file', path: file.path, label: highlightBaseName(file.path) }; }
        }
      } else if (!raw) {
        var label = element.getAttribute?.('babia-name');
        var labelled = label ? match(label) : null;
        if (labelled) { target = { kind: 'file', path: labelled.path, label: highlightBaseName(labelled.path) }; }
      }
      if (target) {
        target.box = worldBoxOf(element);
        if (target.box) { targets.push(target); }
      }
    }
    return targets;
  }

  /** Agent Flow's buildings for `files`, and their function floors when the request names functions. */
  function agentFlowHighlightTargets(files) {
    var runtime = root.CodeXRAgentFlowRuntime;
    if (typeof runtime?.highlightEntities !== 'function' || typeof runtime.highlightBox !== 'function') { return []; }
    var match = highlightPathMatcher(files);
    var targets = [];
    (runtime.highlightEntities() || []).forEach(function (entity) {
      if (entity.deleted || targets.length >= HIGHLIGHT_TARGET_CAP) { return; }
      var file = match(entity.path);
      if (!file) { return; }
      var box = runtime.highlightBox(entity.index);
      if (box) { targets.push({ kind: 'file', path: file.path, label: highlightBaseName(file.path), box: box }); }
      (entity.functions || []).forEach(function (fn) {
        if (fn.gone || !highlightFunctionMatches(file.functions, fn.name)) { return; }
        var floorBox = runtime.highlightBox(entity.index, fn.floor);
        if (floorBox) { targets.push({ kind: 'function', path: file.path, label: fn.name, box: floorBox }); }
      });
    });
    return targets;
  }

  function highlightTargetsFor(mode, files) {
    if (mode === 'agent-flow') { return agentFlowHighlightTargets(files); }
    if (mode === 'single') { return classicHighlightTargets(files); }
    return [];
  }

  function highlightSignature(targets) {
    return targets.map(function (target) {
      var b = target.box;
      return [target.kind, target.label, b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map(function (value) {
        return typeof value === 'number' ? value.toFixed(3) : value;
      }).join(':');
    }).join('|');
  }

  /** A box outline: edge lines where THREE has them, else A-Frame's wireframe box. */
  function outlineEntity(doc, size, color) {
    var THREE = root.AFRAME?.THREE;
    var outline = doc.createElement('a-entity');
    outline.setAttribute('data-codexr-role', 'highlight-outline');
    if (THREE?.EdgesGeometry && THREE.BoxGeometry && THREE.LineSegments && THREE.LineBasicMaterial && typeof outline.setObject3D === 'function') {
      var edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z));
      outline.setObject3D('mesh', new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: color })));
    } else {
      outline.setAttribute('geometry', 'primitive: box; width: ' + size.x + '; height: ' + size.y + '; depth: ' + size.z);
      outline.setAttribute('material', 'color: ' + color + '; shader: flat; wireframe: true');
    }
    return outline;
  }

  function drawHighlight(targets, mode) {
    var doc = root.document;
    var scene = doc?.querySelector?.('a-scene');
    removeHighlightRoot();
    if (!scene || !targets.length) { return 0; }
    var group = doc.createElement('a-entity');
    group.id = HIGHLIGHT_ROOT_ID;
    group.setAttribute('id', HIGHLIGHT_ROOT_ID);
    group.setAttribute('data-codexr-role', 'scene-highlight');
    var labels = 0;
    targets.forEach(function (target) {
      var b = target.box;
      var size = { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z };
      var span = Math.max(size.x, size.z);
      var pad = Math.min(Math.max(span * 0.04, 0.004), 0.05);
      var item = doc.createElement('a-entity');
      item.setAttribute('data-codexr-role', 'highlight-' + target.kind);
      item.setAttribute('data-codexr-path', target.path);
      item.setAttribute('position', ((b.min.x + b.max.x) / 2) + ' ' + ((b.min.y + b.max.y) / 2) + ' ' + ((b.min.z + b.max.z) / 2));
      var padded = { x: size.x + pad * 2, y: size.y + pad * 2, z: size.z + pad * 2 };
      item.appendChild(outlineEntity(doc, padded, target.kind === 'function' ? HIGHLIGHT_COLORS.functionEdge : HIGHLIGHT_COLORS.edge));
      if (target.kind === 'file') {
        var thickness = Math.max(Math.min(span * 0.05, 0.03), 0.004);
        var plate = doc.createElement('a-entity');
        plate.setAttribute('data-codexr-role', 'highlight-plate');
        plate.setAttribute('geometry', 'primitive: box; width: ' + padded.x + '; height: ' + thickness + '; depth: ' + padded.z);
        plate.setAttribute('material', 'color: ' + HIGHLIGHT_COLORS.plate + '; shader: flat; opacity: 0.9; transparent: true');
        plate.setAttribute('position', '0 ' + (size.y / 2 + pad + thickness / 2) + ' 0');
        item.appendChild(plate);
      }
      if (labels < HIGHLIGHT_LABEL_CAP) {
        labels++;
        var label = doc.createElement('a-text');
        label.setAttribute('data-codexr-role', 'highlight-label');
        label.setAttribute('value', target.label);
        label.setAttribute('align', 'center');
        label.setAttribute('baseline', 'bottom');
        label.setAttribute('side', 'double');
        label.setAttribute('color', mode === 'agent-flow' ? HIGHLIGHT_COLORS.labelLight : HIGHLIGHT_COLORS.labelDark);
        label.setAttribute('width', String(Math.min(Math.max(span * 4, 0.6), 3)));
        label.setAttribute('position', '0 ' + (size.y / 2 + pad * 3 + 0.02) + ' 0');
        item.appendChild(label);
      }
      group.appendChild(item);
    });
    scene.appendChild(group);
    highlightState.rootEl = group;
    return targets.length;
  }

  function removeHighlightRoot() {
    if (highlightState.rootEl?.parentNode) { highlightState.rootEl.parentNode.removeChild(highlightState.rootEl); }
    highlightState.rootEl = null;
  }

  function stopHighlightWatch() {
    if (highlightState.watch) { root.clearInterval?.(highlightState.watch); }
    highlightState.watch = null;
  }

  /** Takes every outline away and forgets the request. */
  function clearHighlight() {
    stopHighlightWatch();
    removeHighlightRoot();
    highlightState.files = null;
    highlightState.mode = null;
    highlightState.signature = '';
    highlightState.count = 0;
  }

  /**
   * Once a second while a highlight shows: a switch to another analysis clears
   * it; a city that moved (a live refresh, Agent Flow's playback) redraws it.
   */
  function watchHighlight() {
    if (!highlightState.files) { return; }
    var mode = highlightMode();
    if (mode !== highlightState.mode) {
      clearHighlight();
      return;
    }
    var targets = highlightTargetsFor(mode, highlightState.files);
    var signature = highlightSignature(targets);
    if (signature !== highlightState.signature) {
      highlightState.signature = signature;
      highlightState.count = drawHighlight(targets, mode);
    }
  }

  /** Applies a `highlight-in-scene` payload; returns how many outlines show (0 for a clear or an analysis without them). */
  function applyHighlight(payload) {
    if (payload?.action === 'clear') {
      clearHighlight();
      return 0;
    }
    var files = highlightFilesOf(payload);
    var mode = highlightMode();
    clearHighlight();
    if (!files || !highlightSupported(mode)) { return 0; }
    highlightState.files = files;
    highlightState.mode = mode;
    var targets = highlightTargetsFor(mode, files);
    highlightState.signature = highlightSignature(targets);
    highlightState.count = drawHighlight(targets, mode);
    // Kept while nothing matched yet too: an Agent Flow city still loading fills in.
    highlightState.watch = root.setInterval?.(watchHighlight, HIGHLIGHT_WATCH_MS) || null;
    return highlightState.count;
  }

  function bindHighlightEscape() {
    var doc = root.document;
    if (highlightState.keyBound || typeof doc?.addEventListener !== 'function') { return; }
    highlightState.keyBound = true;
    doc.addEventListener('keydown', function (event) {
      if (event?.key === 'Escape' && highlightState.files) { clearHighlight(); }
    });
  }

  function registerSceneHighlight(attempt) {
    if (highlightState.registered || !root.CodeXRCommonRuntime?.isHostComputerPage?.()) { return; }
    var client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (typeof client?.onMessage !== 'function') {
      if (attempt < 60) { root.setTimeout?.(function () { registerSceneHighlight(attempt + 1); }, attempt < 30 ? 100 : 1000)?.unref?.(); }
      return;
    }
    highlightState.registered = true;
    bindHighlightEscape();
    client.onMessage(HIGHLIGHT_MESSAGE, function (message) {
      applyHighlight(message?.payload);
    });
  }

  root.CodeXRSceneHighlight = {
    apply: applyHighlight,
    clear: clearHighlight,
    getState: function () {
      return { active: !!highlightState.files, mode: highlightState.mode, count: highlightState.count, files: (highlightState.files || []).map(function (file) { return file.path; }) };
    },
    __testing: {
      highlightFilesOf: highlightFilesOf,
      highlightPathMatcher: highlightPathMatcher,
      highlightFunctionMatches: highlightFunctionMatches,
      classicHighlightTargets: classicHighlightTargets,
      agentFlowHighlightTargets: agentFlowHighlightTargets,
      watchHighlight: watchHighlight,
      HIGHLIGHT_MESSAGE: HIGHLIGHT_MESSAGE,
      HIGHLIGHT_COLORS: HIGHLIGHT_COLORS,
      reset: function () { clearHighlight(); highlightState.registered = false; }
    }
  };
  if (root.document) { registerSceneHighlight(0); }
