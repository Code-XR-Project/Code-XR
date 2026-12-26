// == projectEvolutionRuntime.js | anomalyMarkers (assembled per manifest.json; see COMPONENTS.md) ==
  // Anomaly markers (#622). The host detects the unusual transitions once,
  // when it writes the movie (src/core/history/evolutionAnomalies.ts), and
  // ships them as `result.anomalies`; this part only DRAWS them: markers on
  // both timeline bars, previous/next-anomaly jumps, the top-anomalies list,
  // a line on the overlay, and a highlight on the responsible buildings.
  // There is no detection here on purpose: one algorithm, on the host.

  var ANOMALY_STYLE = {
    'churn-burst': { color: '#f97316', label: 'Churn burst' },
    'complexity-spike': { color: '#ef4444', label: 'Complexity spike' },
    'file-growth': { color: '#eab308', label: 'File growth' },
    'file-count-jump': { color: '#22c55e', label: 'Files added' },
    'mass-delete': { color: '#a855f7', label: 'Mass delete' },
    'mass-rename': { color: '#3b82f6', label: 'Mass rename' }
  };
  var ANOMALY_MARKER_POOL = 24;
  var ANOMALY_LIST_ROWS = 5;
  var ANOMALY_ROW_COLOR = '#172036';
  var ANOMALY_ROW_CURRENT = '#3b2f12';

  function anomalyStyle(kind) {
    return ANOMALY_STYLE[kind] || { color: '#94a3b8', label: 'Anomaly' };
  }

  // Only well-formed anomalies that land on a frame of THIS movie: a stale or
  // hand-edited manifest must never put a marker off the bar.
  function getAnomalies() {
    var frames = state.result?.frames || [];
    var list = Array.isArray(state.result?.anomalies) ? state.result.anomalies : [];
    return list.filter(function (anomaly) {
      var index = Number(anomaly?.frameIndex);
      return Number.isInteger(index) && index >= 0 && index < frames.length && !!ANOMALY_STYLE[anomaly.kind];
    });
  }

  function anomaliesAtFrame(frameIndex) {
    return getAnomalies()
      .filter(function (anomaly) { return Number(anomaly.frameIndex) === Number(frameIndex); })
      .sort(function (a, b) { return (Number(b.severity) || 0) - (Number(a.severity) || 0); });
  }

  function anomalyFrameIndexes() {
    var seen = {};
    return getAnomalies()
      .map(function (anomaly) { return Number(anomaly.frameIndex); })
      .filter(function (index) {
        if (seen[index]) { return false; }
        seen[index] = true;
        return true;
      })
      .sort(function (a, b) { return a - b; });
  }

  // The strongest anomaly of each frame, strongest frames first: the list
  // is for jumping, so one row per frame (a big refactor trips several
  // signals at once and would otherwise fill the list with one commit).
  function topAnomalies(limit) {
    var byFrame = {};
    getAnomalies().forEach(function (anomaly) {
      var key = String(anomaly.frameIndex);
      var best = byFrame[key];
      if (!best || (Number(anomaly.severity) || 0) > (Number(best.severity) || 0)) {
        byFrame[key] = anomaly;
      }
    });
    return Object.keys(byFrame)
      .map(function (key) { return byFrame[key]; })
      .sort(function (a, b) {
        return (Number(b.severity) || 0) - (Number(a.severity) || 0)
          || Number(a.frameIndex) - Number(b.frameIndex);
      })
      .slice(0, limit);
  }

  function describeAnomaly(anomaly, limit) {
    if (!anomaly) { return ''; }
    var others = anomaliesAtFrame(anomaly.frameIndex).length - 1;
    return compact('F' + (Number(anomaly.frameIndex) + 1) + '  ' + anomalyStyle(anomaly.kind).label
      + (others > 0 ? ' (+' + others + ' more)' : '')
      + ': ' + String(anomaly.explanation || ''), limit || 70);
  }

  // ── Timeline markers ────────────────────────────────────────────────────
  // A diamond above the bar for every frame that carries an anomaly, coloured
  // by its strongest one. Pooled like the ticks: created once, then moved.
  function buildAnomalyMarkers(store, barRoot) {
    store.anomalyMarkers = [];
    for (var index = 0; index < ANOMALY_MARKER_POOL; index += 1) {
      var marker = entity('a-plane', {
        position: '0 0.2 0.004',
        rotation: '0 0 45',
        width: 0.1,
        height: 0.1,
        material: 'color: #f97316; opacity: 0.98; shader: flat',
        visible: 'false',
        'data-codexr-role': 'project-evolution anomaly-marker'
      });
      barRoot.appendChild(marker);
      store.anomalyMarkers.push(marker);
    }
  }

  function renderAnomalyMarkers(store) {
    if (!store?.anomalyMarkers) { return; }
    var frames = state.result?.frames || [];
    var count = frames.length;
    var barWidth = store.width || TIMELINE_WIDTH;
    var indexes = anomalyFrameIndexes().slice(0, ANOMALY_MARKER_POOL);
    store.anomalyMarkers.forEach(function (marker, slot) {
      var frameIndex = indexes[slot];
      var active = frameIndex !== undefined && count > 0;
      setNodeVisible(marker, active);
      if (!active) { return; }
      var strongest = anomaliesAtFrame(frameIndex)[0];
      var ratio = count === 1 ? 0.5 : frameIndex / (count - 1);
      var current = frameIndex === state.frameIndex;
      var size = current ? 0.15 : 0.1;
      marker.setAttribute('position', ((ratio - 0.5) * barWidth) + ' 0.2 0.004');
      marker.setAttribute('width', size);
      marker.setAttribute('height', size);
      marker.setAttribute('material', 'color: ' + anomalyStyle(strongest?.kind).color + '; opacity: 0.98; shader: flat');
      marker.setAttribute('data-codexr-anomaly-frame', String(frameIndex));
    });
  }

  // ── Jumps ───────────────────────────────────────────────────────────────
  function jumpToAnomaly(direction) {
    var indexes = anomalyFrameIndexes();
    if (!indexes.length) {
      setStatus('This movie has no anomalies.', 'info');
      return Promise.resolve(false);
    }
    var current = state.frameIndex;
    var target = direction < 0
      ? indexes.filter(function (index) { return index < current; }).pop()
      : indexes.filter(function (index) { return index > current; })[0];
    if (target === undefined) {
      setStatus(direction < 0 ? 'No earlier anomaly.' : 'No later anomaly.', 'info');
      return Promise.resolve(false);
    }
    return jumpToAnomalyFrame(target);
  }

  function nextAnomaly() { return jumpToAnomaly(1); }
  function previousAnomaly() { return jumpToAnomaly(-1); }

  function jumpToAnomalyFrame(frameIndex) {
    var frames = state.result?.frames || [];
    var index = Number(frameIndex);
    // Seeking is locked while a chart/mapping change is being applied.
    if (!frames.length || state.applyingMapping || !Number.isInteger(index) || index < 0 || index >= frames.length) {
      return Promise.resolve(false);
    }
    movieByPerson(stop);
    var strongest = anomaliesAtFrame(index)[0];
    if (strongest) {
      setStatus(describeAnomaly(strongest, 54), 'info');
      state.anomalyStatus = { frameIndex: index, text: state.status };
    }
    return Promise.resolve(movieByPerson(seek, index));
  }

  // ── Panel section: header, jump buttons, top-anomalies list ─────────────
  function buildAnomalySection() {
    var sectionRoot = entity('a-entity', { position: '0 0 0.02', visible: 'false' });
    var top = PANEL_LAYOUT.anomalyHeaderHeight / 2;
    refs.anomalyHeader = smallText('Anomalies', (PANEL_LAYOUT.left + 0.15 - PANEL_LAYOUT.centerX) + ' ' + (-top) + ' 0.01', 2.7, '#fdba74', 'left', 38);
    sectionRoot.appendChild(refs.anomalyHeader);
    refs.anomalyNav = entity('a-entity', { position: '1.45 ' + (-top) + ' 0.01' });
    refs.anomalyNav.appendChild(button('< Anomaly', '-0.62 0 0', 1.16, previousAnomaly, '#7c2d12', { height: 0.3, textWidth: 1.5, wrapCount: 14 }));
    refs.anomalyNav.appendChild(button('Anomaly >', '0.62 0 0', 1.16, nextAnomaly, '#7c2d12', { height: 0.3, textWidth: 1.5, wrapCount: 14 }));
    sectionRoot.appendChild(refs.anomalyNav);
    refs.anomalyRows = [];
    for (var index = 0; index < ANOMALY_LIST_ROWS; index += 1) {
      var y = -(PANEL_LAYOUT.anomalyHeaderHeight + PANEL_LAYOUT.gap + (index * PANEL_LAYOUT.anomalyRowGap) + (PANEL_LAYOUT.anomalyRowHeight / 2));
      sectionRoot.appendChild(buildAnomalyRow(index, y));
    }
    return sectionRoot;
  }

  function buildAnomalyRow(slot, y) {
    var width = PANEL_LAYOUT.contentWidth;
    var row = entity('a-plane', {
      position: '0 ' + y + ' 0',
      width: width,
      height: PANEL_LAYOUT.anomalyRowHeight,
      material: 'color: ' + ANOMALY_ROW_COLOR + '; opacity: 0.95; shader: flat',
      class: 'babiaxraycasterclass codexr-project-evolution-button',
      'data-codexr-interactive': 'true',
      'data-codexr-role': 'project-evolution anomaly-row',
      visible: 'false'
    });
    var swatch = entity('a-plane', {
      position: (-(width / 2) + 0.1) + ' 0 0.01',
      width: 0.09,
      height: PANEL_LAYOUT.anomalyRowHeight - 0.08,
      material: 'color: #f97316; opacity: 1; shader: flat'
    });
    var label = smallText('', (-(width / 2) + 0.22) + ' 0 0.02', width - 0.3, '#e2e8f0', 'left', 74);
    row.appendChild(swatch);
    row.appendChild(label);
    var record = { el: row, swatch: swatch, label: label, anomaly: null };
    row.addEventListener('click', function () {
      if (record.anomaly) { void focusAnomaly(record.anomaly); }
    });
    refs.anomalyRows.push(record);
    return row;
  }

  /**
   * A row of the list: jumps to the anomaly's frame and, once it is on the
   * table, flies the desktop camera to the responsible buildings (#635).
   * Takes the anomaly, or its rank in the list (0 = the first row).
   */
  function focusAnomaly(anomalyOrRank) {
    var anomaly = typeof anomalyOrRank === 'number' ? topAnomalies(ANOMALY_LIST_ROWS)[anomalyOrRank] : anomalyOrRank;
    if (!anomaly) { return Promise.resolve(false); }
    return jumpToAnomalyFrame(anomaly.frameIndex).then(function (applied) {
      if (!applied) { return false; }
      state.lastAnomalyFlight = flyToEvolutionFiles(anomaly.files, describeAnomaly(anomaly, 54));
      return true;
    });
  }

  function anomalySectionHeight() {
    var rows = topAnomalies(ANOMALY_LIST_ROWS).length;
    return PANEL_LAYOUT.anomalyHeaderHeight + (rows ? PANEL_LAYOUT.gap + (rows * PANEL_LAYOUT.anomalyRowGap) : 0);
  }

  function renderAnomalySection() {
    if (!refs.anomalyRows) { return; }
    var all = getAnomalies();
    var here = anomaliesAtFrame(state.frameIndex);
    refs.anomalyHeader?.setAttribute('value', all.length
      ? 'Anomalies (' + all.length + ')' + (here.length ? ' | here: ' + anomalyStyle(here[0].kind).label : '')
      : 'No anomalies detected');
    setNodeVisible(refs.anomalyNav, all.length > 0);
    var top = topAnomalies(ANOMALY_LIST_ROWS);
    refs.anomalyRows.forEach(function (record, slot) {
      var anomaly = top[slot] || null;
      record.anomaly = anomaly;
      setNodeVisible(record.el, !!anomaly);
      if (!anomaly) { return; }
      var current = Number(anomaly.frameIndex) === state.frameIndex;
      record.el.setAttribute('material', 'color: ' + (current ? ANOMALY_ROW_CURRENT : ANOMALY_ROW_COLOR) + '; opacity: 0.95; shader: flat');
      record.swatch.setAttribute('material', 'color: ' + anomalyStyle(anomaly.kind).color + '; opacity: 1; shader: flat');
      record.label.setAttribute('value', describeAnomaly(anomaly, 74));
    });
  }

  // ── Building highlight ──────────────────────────────────────────────────
  // While the player stands on an anomaly frame, the buildings of the files
  // responsible get an outline, a tint and a marker floating above them.
  // Everything is a raw THREE child of the building's own mesh (no DOM
  // entity), so it follows the chart wherever it is moved, adds nothing to
  // the evolution root, and disappears with the building if Babia drops it.
  var HIGHLIGHT_BEACON_SIZE = 0.32;

  // The anomaly a jump described stays on the status line only while its
  // frame is the one shown: stepping, scrubbing or playing to another frame
  // left "F6 Churn burst ..." under frame 7. A newer message is left alone.
  function releaseAnomalyStatus(frameIndex) {
    var shown = state.anomalyStatus;
    if (!shown || shown.frameIndex === frameIndex) { return; }
    state.anomalyStatus = null;
    if (state.status === shown.text) { setStatus('', 'info'); }
  }

  function clearAnomalyHighlight() {
    (refs.anomalyHighlights || []).forEach(function (entry) {
      entry.objects.forEach(function (object) {
        object.parent?.remove?.(object);
        object.geometry?.dispose?.();
        object.material?.map?.dispose?.();
        object.material?.dispose?.();
      });
      if (entry.material && entry.emissive) {
        entry.material.emissive.copy(entry.emissive);
        entry.material.emissiveIntensity = entry.emissiveIntensity;
      }
    });
    refs.anomalyHighlights = [];
    state.highlightedFiles = [];
  }

  function beaconTexture(THREE) {
    if (refs.anomalyBeaconTexture) { return refs.anomalyBeaconTexture; }
    var canvas = doc().createElement?.('canvas');
    var context = canvas?.getContext?.('2d');
    if (!context) { return null; }
    canvas.width = 64;
    canvas.height = 64;
    context.fillStyle = '#ffffff';
    context.beginPath();
    context.moveTo(8, 10);
    context.lineTo(56, 10);
    context.lineTo(32, 56);
    context.closePath();
    context.fill();
    refs.anomalyBeaconTexture = new THREE.CanvasTexture(canvas);
    return refs.anomalyBeaconTexture;
  }

  function refreshAnomalyHighlight() {
    clearAnomalyHighlight();
    var THREE = root.THREE;
    var chart = refs.evolutionChart;
    var here = anomaliesAtFrame(state.frameIndex);
    if (!THREE || !chart?.querySelectorAll || !here.length || state.appliedFrameIndex !== state.frameIndex) {
      return 0;
    }
    // The strongest anomaly wins a file listed by several.
    var colorByFile = {};
    here.slice().reverse().forEach(function (anomaly) {
      (Array.isArray(anomaly.files) ? anomaly.files : []).forEach(function (file) {
        colorByFile[String(file)] = anomalyStyle(anomaly.kind).color;
      });
    });
    var highlighted = [];
    Array.prototype.forEach.call(chart.querySelectorAll('*'), function (element) {
      var raw = element.babiaRawData;
      var file = raw && raw.filePath ? String(raw.filePath) : '';
      if (!file || !colorByFile[file] || highlighted.indexOf(file) !== -1) { return; }
      var mesh = element.getObject3D?.('mesh');
      if (!mesh?.geometry) { return; }
      highlightBuilding(THREE, mesh, colorByFile[file]);
      highlighted.push(file);
    });
    state.highlightedFiles = highlighted;
    return highlighted.length;
  }

  function ignoreRaycast() {}

  function highlightBuilding(THREE, mesh, color) {
    mesh.geometry.computeBoundingBox?.();
    var box = mesh.geometry.boundingBox;
    if (!box) { return; }
    var size = box.getSize(new THREE.Vector3());
    var center = box.getCenter(new THREE.Vector3());
    var entry = { objects: [], material: null, emissive: null, emissiveIntensity: 1 };
    var outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x * 1.12, size.y * 1.04, size.z * 1.12)),
      new THREE.LineBasicMaterial({ color: color, transparent: true, opacity: 1 })
    );
    outline.position.copy(center);
    outline.renderOrder = 999;
    outline.name = 'codexr-anomaly-outline';
    // Decoration only: the building stays the pick target. A Sprite also
    // throws inside the cursor's raycaster, which sets no camera on it.
    outline.raycast = ignoreRaycast;
    mesh.add(outline);
    entry.objects.push(outline);

    var texture = beaconTexture(THREE);
    if (texture) {
      // Sized in world metres whatever the chart's (non-uniform) scale.
      var worldScale = mesh.getWorldScale(new THREE.Vector3());
      var beacon = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, color: color, transparent: true }));
      beacon.scale.set(
        HIGHLIGHT_BEACON_SIZE / (worldScale.x || 1),
        HIGHLIGHT_BEACON_SIZE / (worldScale.y || 1),
        1
      );
      beacon.position.set(center.x, box.max.y + ((HIGHLIGHT_BEACON_SIZE * 0.9) / (worldScale.y || 1)), center.z);
      beacon.renderOrder = 999;
      beacon.name = 'codexr-anomaly-beacon';
      beacon.raycast = ignoreRaycast;
      mesh.add(beacon);
      entry.objects.push(beacon);
    }

    var material = Array.isArray(mesh.material) ? null : mesh.material;
    if (material?.emissive?.clone) {
      entry.material = material;
      entry.emissive = material.emissive.clone();
      entry.emissiveIntensity = material.emissiveIntensity;
      material.emissive.set(color);
      material.emissiveIntensity = 0.55;
    }
    (refs.anomalyHighlights = refs.anomalyHighlights || []).push(entry);
  }

  // ── Fly to (#635, docs/xr/fly-to.md) ───────────────────────────────────
  /** The building entities of these files in the movie's chart, once each. */
  function evolutionFileEntities(paths) {
    var chart = refs.evolutionChart;
    var wanted = {};
    (Array.isArray(paths) ? paths : []).forEach(function (path) { wanted[String(path)] = true; });
    var found = [];
    var seen = {};
    if (!chart?.querySelectorAll) { return found; }
    Array.prototype.forEach.call(chart.querySelectorAll('*'), function (element) {
      var file = element.babiaRawData?.filePath ? String(element.babiaRawData.filePath) : '';
      if (!file || !wanted[file] || seen[file]) { return; }
      var mesh = element.getObject3D?.('mesh');
      if (!mesh) { return; }
      seen[file] = true;
      found.push(mesh);
    });
    return found;
  }

  /** Relative paths of the files the current frame draws (voice "focus on"). */
  function evolutionFileNames() {
    var chart = refs.evolutionChart;
    var names = [];
    if (!chart?.querySelectorAll) { return names; }
    Array.prototype.forEach.call(chart.querySelectorAll('*'), function (element) {
      var file = element.babiaRawData?.filePath;
      if (file && names.indexOf(String(file)) === -1) { names.push(String(file)); }
    });
    return names;
  }

  /**
   * Flies the desktop camera to frame these files' buildings together (the
   * centroid of an anomaly's responsible files); { flown, reason, files }.
   * Declines in a headset, where the highlight alone stays.
   */
  function flyToEvolutionFiles(paths, label) {
    var common = root.CodeXRCommonRuntime;
    var entities = evolutionFileEntities(paths);
    if (!entities.length || typeof common?.flyCameraToObjects !== 'function') {
      return { flown: false, reason: entities.length ? 'no-camera' : 'no-target', files: entities.length };
    }
    var result = common.flyCameraToObjects(entities, { label: String(label || '') });
    return { flown: !!result?.flown, reason: result?.reason || '', files: entities.length };
  }

  function getAnomalyState() {
    return {
      count: getAnomalies().length,
      frames: anomalyFrameIndexes(),
      atFrame: anomaliesAtFrame(state.frameIndex).map(function (anomaly) { return anomaly.kind; }),
      highlightedFiles: (state.highlightedFiles || []).slice(),
      lastFlight: state.lastAnomalyFlight ? Object.assign({}, state.lastAnomalyFlight) : null,
      listed: (refs.anomalyRows || [])
        .filter(function (record) { return !!record.anomaly; })
        .map(function (record) { return Number(record.anomaly.frameIndex); }),
      markers: [refs.timeline, refs.companionTimeline].map(function (store) {
        return (store?.anomalyMarkers || []).filter(function (marker) {
          return marker.getAttribute('visible') !== 'false' && marker.getAttribute('visible') !== false;
        }).length;
      })
    };
  }
