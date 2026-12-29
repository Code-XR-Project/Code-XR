// == agentFlowRuntime.js | legendCards (assembled per manifest.json; see COMPONENTS.md) ==
  // -- Legends: hover and pinned cards (docs/agent-flow/legends.md) ------------
  // A legend is the common Code-XR card (same chrome as every other analysis)
  // for the building, with a second card beside it for the floor
  // (function) when one is pointed. Hover shows one; a click pins it (it stays
  // while the pointer moves on); a click on the pinned building unpins it.
  // Cards float in the legend band above the skyline and hang a leader line
  // down to the roof or the floor they describe.

  var LEGEND = { width: 1.7, scale: 0.36, gap: 0.04, stackGap: 0.03 };

  function createLeader(v, role) {
    var line = entity('a-entity', { visible: 'false', 'data-codexr-role': 'agent-flow legend leader ' + role });
    var marker = entity('a-sphere', {
      visible: 'false', radius: 0.018, 'segments-width': 10, 'segments-height': 6,
      'data-codexr-role': 'agent-flow legend marker ' + role,
      material: 'color: ' + ACCENT + '; shader: flat; opacity: 0.95; transparent: true'
    });
    v.rootEl.appendChild(line);
    v.rootEl.appendChild(marker);
    return { line: line, marker: marker, key: '', owner: v, tracked: false };
  }

  /**
   * A-Frame's `line` component builds its geometry and material on first use
   * and never disposes them on remove: the view tracks them, so destroyView
   * (disposeTracked) frees them instead of leaving one pair per rebuild.
   * destroyView also calls it once more for every leader (trackLeaderLines),
   * for a line whose component initialised after its last draw.
   */
  function trackLeaderLine(leader) {
    if (leader.tracked || !leader.owner?.disposables) { return; }
    var object = leader.line.getObject3D?.('line');
    if (!object) { return; }
    track(leader.owner, object.geometry);
    track(leader.owner, object.material);
    leader.tracked = true;
  }

  /** Draws (or hides, with from = null) a leader from a card's bottom edge to its target. */
  function setLeader(leader, from, to, color) {
    if (!leader) { return; }
    if (!from || !to || to.y === null || to.y === undefined) {
      setNodeVisible(leader.line, false);
      setNodeVisible(leader.marker, false);
      leader.key = '';
      return;
    }
    var start = from.x.toFixed(4) + ' ' + from.y.toFixed(4) + ' ' + from.z.toFixed(4);
    var end = to.x.toFixed(4) + ' ' + to.y.toFixed(4) + ' ' + to.z.toFixed(4);
    var key = start + '|' + end + '|' + color;
    if (leader.key !== key) {
      leader.line.setAttribute('line', { start: start, end: end, color: color, opacity: 0.85 });
      leader.marker.setAttribute('position', end);
      leader.marker.setAttribute('material', 'color', color);
      leader.key = key;
    }
    setNodeVisible(leader.line, true);
    setNodeVisible(leader.marker, true);
    // The component may only initialise once the entity has loaded: retried on every draw.
    trackLeaderLine(leader);
  }

  function ensureLegend(v, role) {
    v.legends = v.legends || {};
    if (v.legends[role] !== undefined) { return v.legends[role]; }
    var common = root.CodeXRCommonRuntime;
    if (!common?.createTooltip) { v.legends[role] = null; return null; }
    var wrap = entity('a-entity', {
      visible: 'false', scale: LEGEND.scale + ' ' + LEGEND.scale + ' ' + LEGEND.scale,
      'data-codexr-role': 'agent-flow legend ' + role
    });
    // raycastClass '' : a card never swallows the pointer meant for the city.
    var building = common.createTooltip({ width: LEGEND.width, height: 0.6, accentColor: ACCENT, raycastClass: '' });
    var floor = common.createTooltip({ width: LEGEND.width, height: 0.6, accentColor: ACCENT, raycastClass: '' });
    building.root.setAttribute('data-codexr-role', 'agent-flow legend building card');
    floor.root.setAttribute('data-codexr-role', 'agent-flow legend floor card');
    wrap.appendChild(building.root);
    wrap.appendChild(floor.root);
    v.rootEl.appendChild(wrap);
    v.legends[role] = {
      role: role, wrap: wrap, building: building, floor: floor, leader: createLeader(v, role),
      file: -1, floorIndex: -1, station: null, height: 0, color: ACCENT
    };
    return v.legends[role];
  }

  /** "Floor 3 of 12  L40-58" */
  function floorSubtitle(file, floor, floorIndex) {
    return 'Floor ' + (floorIndex + 1) + ' of ' + file.floors.length + '  L' + floor.lineStart + '-' + floor.lineEnd;
  }

  function standingFloorCount(v, fileIndex) {
    var file = v.files[fileIndex];
    if (!file?.floors?.length) { return 0; }
    var rects = v.city?.getFloorRects ? v.city.getFloorRects(fileIndex) : null;
    return rects && rects.length ? rects.length : file.floors.length;
  }

  /** Lines of code at the playhead (fileState.loc), else the analysed count. */
  function historicLoc(file, fileState) {
    return Number.isFinite(fileState?.loc) ? fileState.loc : file.loc;
  }

  /** `T1 T4`, or how many and the last one when they do not fit in the row. */
  function turnsText(turns) {
    var names = turns.map(function (t) { return 'T' + (t + 1); });
    var all = names.join(' ');
    return all.length > CARD_OPTIONS.rowValueLength ? names.length + ', last ' + names[names.length - 1] : all || '-';
  }

  /** The change so far at the playhead: 'none' before the first write. */
  function historicDelta(file, fileState) {
    if (!fileState) { return file.delta ? formatSigned(file.delta.codeLines) + ' lines' : 'none'; }
    if (!(fileState.touches?.writes > 0) || !Number.isFinite(fileState.loc) || !Number.isFinite(fileState.baseLoc)) { return 'none'; }
    return formatSigned(fileState.loc - fileState.baseLoc) + ' lines';
  }

  function buildingCardModel(v, fileIndex, fileState, pinned) {
    var file = v.files[fileIndex];
    var touches = fileState ? fileState.touches : { reads: 0, writes: 0, searches: 0 };
    var where = file.dir || v.dataset.rootName || '(root)';
    var floors = file.floors?.length ? standingFloorCount(v, fileIndex) + ' / ' + file.floors.length : '-';
    return {
      title: file.name,
      subtitle: (pinned ? 'Pinned  ' : '') + where,
      accentColor: state.toggles.heat ? heatColor(fileState, v.outside[fileIndex]) : ACCENT,
      rows: [
        { label: 'LOC', value: String(historicLoc(file, fileState)) },
        { label: 'Delta', value: historicDelta(file, fileState) },
        { label: 'Reads', value: String(touches.reads) },
        { label: 'Writes', value: String(touches.writes) },
        { label: 'Functions', value: floors }
      ].concat(dependencyRows(v, fileIndex) || [
        { label: 'Searches', value: String(touches.searches) },
        { label: 'Turns', value: turnsText(fileState?.turns || []) },
        { label: 'Dependents', value: file.dependents < 0 ? '?' : String(file.dependents) }
      ], [
        { label: 'Scope', value: fileState?.deleted ? 'deleted' : (v.outside[fileIndex] ? 'outside' : (file.created ? (fileState && !fileState.visible ? 'not yet' : 'created') : 'analysed')) }
      ])
    };
  }

  function floorCardModel(v, fileIndex, fileState, floorIndex) {
    var file = v.files[fileIndex];
    var floor = floorIndex >= 0 ? file.floors?.[floorIndex] : null;
    if (!floor) { return null; }
    var touches = fileState?.floors?.[floorIndex] || { reads: 0, writes: 0, lastKind: null };
    var lit = touches.lastKind === 'write' ? COLORS.write : (touches.lastKind === 'read' ? COLORS.read : ACCENT);
    return {
      title: compact(floor.name, 40) + '()',
      subtitle: floorSubtitle(file, floor, floorIndex),
      accentColor: lit,
      rows: [
        { label: 'Lines', value: String(Math.max(1, floor.lineEnd - floor.lineStart + 1)) },
        { label: 'Origin', value: floor.bornStep >= 0 ? 'new' : 'existing' },
        { label: 'Reads', value: String(touches.reads) },
        { label: 'Writes', value: String(touches.writes) },
        { label: 'Last', value: touches.lastKind || '-' }
      ]
    };
  }

  /** Both cards of a legend: { building, floor|null }; a pinned one's cards carry their `editor` target. */
  function legendModel(v, fileIndex, floorIndex, pinned) {
    var fileState = v.cityState?.files[fileIndex];
    var floor = Number.isInteger(floorIndex) ? floorIndex : -1;
    var model = { building: buildingCardModel(v, fileIndex, fileState, !!pinned), floor: floorCardModel(v, fileIndex, fileState, floor) };
    if (pinned && common()?.canOpenInEditor?.()) {
      model.building.editor = editorTargetOf(v.files[fileIndex], -1);
      if (model.floor) { model.floor.editor = editorTargetOf(v.files[fileIndex], floor); }
    }
    return model;
  }

  // -- Open in editor (#526): the pinned cards' one action ----------------------
  // Same contract as the drill-down inspector and the dependency graph (#16):
  // the Code-XR IDE embeds the scene beside its editor and exposes
  // CodeXRHostBridge; anywhere else a page on this machine asks the analysis
  // server over the room, which opens the file in VS Code or the IDE. A guest
  // through a tunnel or the LAN, or an offline export, gets no button (the
  // server would refuse it anyway). Paths are relative to the analysed root.

  /**
   * What a card opens: the file, at the function's first line for a floor
   * card. Null for a file the session deleted (nothing left to open); a
   * function it removed opens its file without a line, its span is gone.
   */
  function editorTargetOf(file, floorIndex) {
    if (!file?.path || file.deleted) { return null; }
    var floor = floorIndex >= 0 ? file.floors?.[floorIndex] : null;
    return floor && floor.diedStep < 0 && floor.lineStart > 0 ? { path: file.path, line: floor.lineStart } : { path: file.path };
  }

  // Same look as the drill-down inspector's "Open in editor" (COLORS.editor there).
  var EDITOR_BUTTON = { width: 1.3, height: 0.24, footer: 0.3, color: '#0f766e' };

  /** The card's button, made on first use; clickable (raycaster class) only while it shows. */
  function syncEditorButton(card, target) {
    if (!target && !card.editorButton) { return; }
    if (!card.editorButton) {
      var el = entity('a-plane', {
        visible: 'false', width: EDITOR_BUTTON.width, height: EDITOR_BUTTON.height,
        material: 'color: ' + EDITOR_BUTTON.color + '; opacity: 0.97; shader: flat',
        'data-codexr-interactive': 'true'
      });
      el.appendChild(text('Open in editor', '0 0 0.01', 1.5, '#ffffff', 'center', 22));
      el.addEventListener('click', function (event) {
        event?.stopPropagation?.();
        if (card.editorButton.target) { common()?.openInEditor(card.editorButton.target); }
      });
      card.root.appendChild(el);
      card.editorButton = { el: el, target: null };
    }
    var button = card.editorButton;
    button.target = target || null;
    if (target) {
      // On the card's own (dynamic) bottom edge, in the footer it reserved.
      button.el.setAttribute('position', '0 ' + (-(card.height / 2) + 0.17).toFixed(3) + ' 0.02');
      button.el.setAttribute('class', RAYCAST_CLASS + ' ' + BUTTON_CLASS);
      button.el.setAttribute('data-codexr-role', 'agent-flow legend open-in-editor');
    } else {
      button.el.removeAttribute('class');
    }
    setNodeVisible(button.el, !!target);
  }

  function withFooter(options, target) {
    if (!target) { return options; }
    var copy = {};
    Object.keys(options).forEach(function (key) { copy[key] = options[key]; });
    copy.footerReserve = EDITOR_BUTTON.footer;
    return copy;
  }

  /** Kept for the harness: the floor card when a floor is pointed, else the building card. */
  function tooltipModel(v, fileIndex, fileState, floorIndex) {
    var model = legendModel(v, fileIndex, floorIndex, false);
    return model.floor || model.building;
  }

  var CARD_OPTIONS = { width: LEGEND.width, columns: 2, rowStep: 0.15, animationDuration: 120, titleLength: 34, subtitleLength: 46, rowValueLength: 16 };
  var FLOOR_CARD_OPTIONS = { width: LEGEND.width, columns: 2, rowStep: 0.15, animationDuration: 120, titleLength: 34, subtitleLength: 46, rowValueLength: 16, minHeight: 0.5 };

  /**
   * Fills a legend's cards and lays them out inside the wrap, bottom edges at
   * y = 0: the building card alone is centred; with a floor pointed the two
   * stand side by side, building on the left and floor on the right (the wrap
   * faces the viewer, so its x is the viewer's right).
   */
  function fillLegend(legend, model) {
    var common = root.CodeXRCommonRuntime;
    common.updateTooltip(legend.building, model.building, null, withFooter(CARD_OPTIONS, model.building.editor));
    syncEditorButton(legend.building, model.building.editor);
    var buildingHeight = legend.building.height;
    var height = buildingHeight;
    var width = LEGEND.width;
    if (model.floor) {
      common.updateTooltip(legend.floor, model.floor, null, withFooter(FLOOR_CARD_OPTIONS, model.floor.editor));
      syncEditorButton(legend.floor, model.floor.editor);
      var floorHeight = legend.floor.height;
      var offset = (LEGEND.width + LEGEND.stackGap / LEGEND.scale) / 2;
      legend.building.root.setAttribute('position', (-offset) + ' ' + (buildingHeight / 2) + ' 0');
      legend.floor.root.setAttribute('position', offset + ' ' + (floorHeight / 2) + ' 0');
      height = Math.max(buildingHeight, floorHeight);
      width = 2 * LEGEND.width + LEGEND.stackGap / LEGEND.scale;
      legend.color = model.floor.accentColor;
    } else {
      legend.building.root.setAttribute('position', '0 ' + (buildingHeight / 2) + ' 0');
      common.hideTooltip(legend.floor);
      syncEditorButton(legend.floor, null);
      legend.color = model.building.accentColor;
    }
    legend.height = height * LEGEND.scale;
    legend.width = width * LEGEND.scale;
  }

  /** A legend on a building or on a station: the airfield's ('hangar', 'tower'), a planet or a district. */
  function legendShown(legend) {
    return !!legend && !legend.away && (legend.file >= 0 || !!legend.station);
  }

  function legendCards(v, legend, pinned) {
    // The risky-edit card brings its own model (forecastWeather.js).
    if (legend.custom) { return { building: legend.custom, floor: null }; }
    return legend.station
      ? { building: stationCardModel(v, legend.station, pinned), floor: null }
      : legendModel(v, legend.file, legend.floorIndex, pinned);
  }

  function showLegend(v, role, fileIndex, floorIndex, station) {
    var legend = ensureLegend(v, role);
    if (!legend) { return; }
    legend.station = station || null;
    legend.away = false;
    markDistrict(v, role, legend.station);
    if (!legend.station && (fileIndex < 0 || !v.files[fileIndex])) {
      legend.file = -1;
      legend.floorIndex = -1;
      // A hidden card's buttons must not catch the pointer either.
      syncEditorButton(legend.building, null);
      syncEditorButton(legend.floor, null);
      setNodeVisible(legend.wrap, false);
      setLeader(legend.leader, null);
      return;
    }
    legend.file = legend.station ? -1 : fileIndex;
    legend.floorIndex = !legend.station && Number.isInteger(floorIndex) ? floorIndex : -1;
    fillLegend(legend, legendCards(v, legend, role === 'pinned'));
    setNodeVisible(legend.wrap, true);
    drawLegendOverScene(legend);
  }

  // -- Drawn over the city (#1140 follow-up) -----------------------------------
  // On its roof, a card had the neighbours between the viewer and it cut
  // through its lower half and its "Open in editor" button (Adrian's test,
  // 2026-12-21). An object legend is drawn over the scene, as the common
  // rules say (CodeXRCommonRuntime.drawOverScene): after the city, no depth
  // test, the hover card over the pinned one. A card's materials are reset
  // by their components on each refill, so faceLegends applies it again
  // every frame (it writes only what changed).
  var LEGEND_RENDER_ORDER = { pinned: 0, hover: 500 };

  function drawLegendOverScene(legend) {
    var common = root.CodeXRCommonRuntime;
    var offset = legend ? LEGEND_RENDER_ORDER[legend.role] : undefined;
    if (!common?.drawOverScene || offset === undefined || !legend.wrap?.object3D) { return; }
    common.drawOverScene(legend.wrap.object3D, (common.OBJECT_LEGEND?.renderOrder || 1000) + offset);
  }

  /**
   * The height a leader lands at on a building as it stands now: the middle
   * of the pointed floor, else the roof. While the floor accordion has the
   * building out, both follow it: the floor with its offset, the roof as the
   * opened stack's top (#1137). Allocates nothing with a real city.
   */
  function leaderEndY(v, fileIndex, floorIndex) {
    if (floorIndex >= 0 && !placesOf(v)) {
      if (v.city?.getFloorMidY) {
        var mid = v.city.getFloorMidY(fileIndex, floorIndex);
        if (mid !== null && mid !== undefined) { return mid; }
      } else if (v.city?.getFloorRects) {
        var rect = v.city.getFloorRects(fileIndex).find(function (entry) { return entry.floor === floorIndex; });
        if (rect) { return (rect.y0 + rect.y1) / 2; }
      }
    }
    var opened = accordionTopY(v, fileIndex);
    return opened !== null ? opened : roofPoint(v, fileIndex).y;
  }

  /** Where a legend's leader lands: the middle of the pointed floor, else the roof (both as they stand now). */
  function legendTarget(v, fileIndex, floorIndex) {
    var roof = roofPoint(v, fileIndex);
    roof.y = leaderEndY(v, fileIndex, floorIndex);
    return roof;
  }

  /** The camera in table-local coordinates, or null without one. */
  var viewerEyeScratch = null;

  /** Returns a shared scratch vector (followViewer runs every frame): read it, do not keep it. */
  function viewerEye(v) {
    var camera = v?.rootEl?.sceneEl?.camera;
    var T = three();
    if (!camera?.getWorldPosition || !v.rootEl.object3D || !T) { return null; }
    var eye = camera.getWorldPosition(viewerEyeScratch || (viewerEyeScratch = new T.Vector3()));
    v.rootEl.object3D.updateWorldMatrix(true, false);
    v.rootEl.object3D.worldToLocal(eye);
    return eye;
  }

  /** The viewer's right, flat on the table (city-local), or +x without a camera. */
  function viewerRight(v, from) {
    var eye = viewerEye(v);
    if (!eye) { return { x: 1, z: 0 }; }
    // Seen from `from` (a point on the table) when given, else from the table's centre.
    eye.x -= from ? from.x : 0;
    eye.z -= from ? from.z : 0;
    var length = Math.hypot(eye.x, eye.z);
    if (length < 1e-6) { return { x: 1, z: 0 }; }
    // Toward the eye is (eye.x, eye.z); its right-hand perpendicular.
    return { x: eye.z / length, z: -eye.x / length };
  }
