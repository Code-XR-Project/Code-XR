// == drillDownRuntime.js | inspectorCard (assembled per manifest.json; see COMPONENTS.md) ==
  // Resting the pointer on a building or a district of the chart previews
  // its card (what it is, where it is, its metrics); clicking it pins the
  // card, with Analyze / Open in editor, and several can be pinned at once.
  // Pointer events reach us through the scene (A-Frame's cursor events
  // bubble), so Babia's highlight keeps working untouched; Babia's own
  // legend, which the card replaces, is hidden. Every card keeps turning
  // toward the camera of whoever looks at it: each viewer's scene draws its
  // own, the clicked ones for everyone in the room (sharedPins.js).

  /** `side`: the city of the comparison that is looked at, '' elsewhere. */
  function viewContext(side) {
    var entityState = tableEntity() || {};
    var drilled = followsTarget();
    var config = readMappingConfig();
    var kind = drilled
      ? entityState.target?.kind
      : (entityState.homeKind || config.targetType);
    var currentPath = drilled ? entityState.targetPath : entityState.homePath;
    // A drilled folder's tree is built on `drillPath` (`<folder>/<relative path>`):
    // its district uids hang from the folder's parent.
    var treeBase = drilled && entityState.treeField === 'drillPath' ? parentPath(entityState.targetPath) : '';
    return {
      viewKind: kind === 'file' ? 'file' : 'directory', rootPath: entityState.rootPath || '', currentPath: currentPath || '', treeBase: treeBase || '',
      side: side || '', versioned: isHistoryMode(currentMode())
    };
  }

  function readMappingConfig() {
    var script = doc()?.getElementById?.('codexr-tooling-config-xr-mapping-ui');
    try { return JSON.parse(script?.textContent || '{}') || {}; } catch { return {}; }
  }

  /** True when the table already shows exactly this target. */
  function isShowing(kind, absolutePath) {
    var context = viewContext();
    var relative = relativeTo(context.rootPath, absolutePath);
    var entityState = tableEntity();
    var shown = followsTarget() ? entityState?.target : (entityState ? { kind: entityState.homeKind, relativePath: entityState.homeRelativePath } : null);
    return !!shown && relative !== null && shown.kind === kind && shown.relativePath === relative;
  }

  function requestOpen(kind, absolutePath) {
    closeCard();
    if (send('drilldown-open', { path: absolutePath, kind: kind })) {
      showPendingLocally(relativeTo(tableEntity()?.rootPath, absolutePath) || baseName(absolutePath));
    }
  }

  function cardActions(target, metrics, raw) {
    var actions = [];
    var entityState = tableEntity();
    var outsideReason = 'Outside ' + (entityState?.rootLabel || 'the analysed folder');
    var insideKnown = !entityState?.rootPath || target.inside;
    if (target.type === 'folder' || target.type === 'file') {
      if (target.type === 'file') {
        var showingFile = isShowing('file', target.path);
        actions.push({
          label: showingFile ? 'Showing' : 'Analyze file',
          color: COLORS.analyze,
          enabled: insideKnown && !showingFile,
          run: function () { requestOpen('file', target.path); }
        });
      }
      var folderInside = !entityState?.rootPath || target.folderRelativePath !== null;
      var showingFolder = isShowing('directory', target.folderPath);
      actions.push({
        label: showingFolder ? 'Showing' : 'Analyze folder',
        color: COLORS.analyze,
        enabled: folderInside && !showingFolder,
        run: function () { requestOpen('directory', target.folderPath); }
      });
    }
    if (target.filePath && common()?.canOpenInEditor?.()) {
      actions.push({
        label: 'Open in editor',
        color: COLORS.editor,
        enabled: true,
        run: function () { common().openInEditor(target.line ? { path: target.filePath, line: target.line } : { path: target.filePath }); }
      });
    }
    // #591: a note for the agent (sceneNotes.js), on files and folders of the project.
    if (canAddNote(target) && insideKnown) {
      var noteMetricLines = noteMetrics(target, metrics, raw);
      actions.push({
        label: 'Add note',
        color: COLORS.note,
        enabled: true,
        run: function () { beginNote(target, noteMetricLines); }
      });
    }
    // #1000: talk to the building (buildingTalk.js), files of the project only.
    if (target.type === 'file' && insideKnown && canTalk(target)) {
      actions.push({
        label: 'Ask',
        color: TALK_COLORS.accentButton,
        enabled: true,
        run: function () { beginTalk(target, buildingOf(target.relativePath || target.filePath)?.element || null); }
      });
    }
    return { actions: actions, note: insideKnown ? '' : outsideReason };
  }

  function cardTitle(target) {
    var prefix = target.type === 'folder' ? 'Folder' : target.type === 'function' ? 'Function' : 'File';
    return prefix + ': ' + compactMiddle(target.label, 30);
  }

  function cardSubtitle(target) {
    if (target.type === 'function') {
      var lines = target.line ? 'Lines ' + target.line + (target.lineEnd ? '-' + target.lineEnd : '') : '';
      return [lines, compactMiddle(baseName(target.filePath), 30)].filter(Boolean).join('  ·  ');
    }
    var relative = target.relativePath;
    return relative === null ? compactMiddle(target.path, 44) : (relative ? compactMiddle(relative, 44) : (tableEntity()?.rootLabel || ''));
  }

  /** Yaw (degrees) that turns a card at `position` toward the camera. */
  function yawToward(scene, position) {
    var three = root.AFRAME?.THREE || root.THREE;
    var camera = scene?.camera;
    if (!three || !camera?.getWorldPosition || !position) { return 0; }
    var eye = new three.Vector3();
    camera.getWorldPosition(eye);
    return Math.atan2(eye.x - position.x, eye.z - position.z) * 180 / Math.PI;
  }

  /** World y of the chart's highest point, so the card floats clear of every building. */
  function chartTopOf(chart) {
    var three = root.AFRAME?.THREE || root.THREE;
    if (!three?.Box3 || !chart?.object3D) { return null; }
    var box = new three.Box3().setFromObject(chart.object3D);
    return box.isEmpty() ? null : box.max.y;
  }

  function formatMetric(value) {
    return typeof value === 'number' ? String(Math.round(value * 100) / 100) : String(value);
  }

  /** "field (height): value" lines of a building, from the chart's own mapping. */
  function chartMetrics(chart, raw) {
    if (!raw || Array.isArray(raw.children)) { return []; }
    var mapping = chart?.getAttribute?.(cityNameOf(chart));
    if (!mapping || typeof mapping !== 'object') { return []; }
    // windows/glow (BabiaXR 1.5.0) only when mapped: `none` names no field.
    return [['height', mapping.height], ['area', mapping.area], ['color', mapping.color],
      ['windows', mapping.windows], ['glow', mapping.glow]]
      .filter(function (pair) { return pair[1] && pair[1] !== 'none' && raw[pair[1]] !== undefined && raw[pair[1]] !== null; })
      .map(function (pair) { return compact(pair[1], 28) + ' (' + pair[0] + '): ' + formatMetric(raw[pair[1]]); });
  }

  /** Vertical layout of the card: rows from the top, buttons at the bottom. */
  function cardLayout(metricCount, hasNote, withButtons, buttonRows) {
    var rows = metricCount + (hasNote ? 1 : 0);
    var extraButtonRows = withButtons === false ? 0 : Math.max(0, (buttonRows || 1) - 1);
    // A preview has no button row: it is that much shorter.
    var height = (withButtons === false ? CARD.height - 0.3 : CARD.height) + rows * CARD.row + extraButtonRows * CARD.buttonRow;
    var top = height / 2;
    var title = top - 0.18;
    var subtitle = title - 0.18;
    var firstRow = subtitle - 0.17;
    return {
      height: height,
      title: title,
      subtitle: subtitle,
      row: function (index) { return firstRow - index * CARD.row; },
      buttons: -top + 0.21
    };
  }

  function cardFrame(layout, position, record) {
    var card = entity('a-entity', {
      'data-codexr-role': record.pinned ? 'drill-down inspector' : 'drill-down preview',
      'data-codexr-card-key': record.key,
      position: position ? position.x.toFixed(3) + ' ' + position.y.toFixed(3) + ' ' + position.z.toFixed(3) : '0 2.2 -17'
    });
    card.appendChild(entity('a-plane', {
      width: CARD.width, height: layout.height,
      // Opaque: a translucent card let the text of a panel behind it show through.
      material: 'color: ' + COLORS.panel + '; shader: flat'
    }));
    card.appendChild(entity('a-plane', {
      position: '0 ' + (layout.height / 2 - 0.012) + ' 0.004', width: CARD.width, height: 0.024,
      material: 'color: ' + (record.pinned ? ACCENT : COLORS.muted) + '; shader: flat'
    }));
    if (record.pinned) {
      var close = button('X', (CARD.width / 2 - 0.13) + ' ' + (layout.height / 2 - 0.13) + ' 0.012', 0.18, function () { closeRecordByPerson(record); }, COLORS.close, { height: 0.18 });
      close.el.setAttribute('data-codexr-role', 'drill-down close');
      card.appendChild(close.el);
    }
    return card;
  }

  function appendCardText(card, target, spec, metrics, layout) {
    var left = -CARD.width / 2 + 0.1;
    card.appendChild(text(cardTitle(target), left + ' ' + layout.title + ' 0.01', 2.2, COLORS.current, 'left', 34));
    card.appendChild(text(cardSubtitle(target), left + ' ' + layout.subtitle + ' 0.01', 1.9, COLORS.muted, 'left', 44));
    metrics.forEach(function (line, index) {
      var row = text(line, left + ' ' + layout.row(index) + ' 0.01', 1.9, COLORS.text, 'left', 44);
      row.setAttribute('data-codexr-role', 'drill-down metric');
      card.appendChild(row);
    });
    if (spec.note) {
      card.appendChild(text(spec.note, left + ' ' + layout.row(metrics.length) + ' 0.01', 1.9, COLORS.error, 'left', 44));
    }
  }

  /** Button rows of a card: at most CARD.buttonsPerRow each, so the labels keep their size. */
  function buttonRowsOf(actionCount) {
    return Math.max(1, Math.ceil(actionCount / CARD.buttonsPerRow));
  }

  function appendCardActions(card, actions, y) {
    var rows = buttonRowsOf(actions.length);
    for (var row = 0; row < rows; row += 1) {
      appendActionRow(card, actions.slice(row * CARD.buttonsPerRow, (row + 1) * CARD.buttonsPerRow), y + (rows - 1 - row) * CARD.buttonRow);
    }
  }

  function appendActionRow(card, actions, y) {
    var count = actions.length;
    var gap = 0.06;
    var widthEach = count ? Math.min(0.98, (CARD.width - 0.16 - gap * (count - 1)) / count) : 0;
    var startX = -((widthEach * count) + gap * (count - 1)) / 2 + widthEach / 2;
    actions.forEach(function (action, index) {
      var handle = button(action.label, (startX + index * (widthEach + gap)).toFixed(3) + ' ' + y.toFixed(3) + ' 0.012', widthEach, action.run, action.color, { height: 0.26 });
      setButtonEnabled(handle, action.enabled);
      handle.el.setAttribute('data-codexr-role', 'drill-down action ' + action.label.toLowerCase().replace(/\s+/g, '-'));
      card.appendChild(handle.el);
    });
  }

  // ── Cards: one hover preview, several pinned ──────────────────────
  // Resting the pointer on a building shows a PREVIEW: what it is and its
  // metrics, no buttons (nothing to aim at, so it never steals the pointer)
  // and gone as soon as the pointer leaves. A click PINS a card: it keeps its
  // buttons and stays until its X, a second click on the same building, or
  // the table changing. Several can be pinned at once, up to MAX_PINNED; the
  // oldest gives way to a new one past that.
  var MAX_PINNED = 6;

  function cardKeyOf(target) {
    return target.type + ':' + target.path + ':' + targetMark(target);
  }

  function pinnedRecord(key) {
    return (refs.pinned || []).find(function (record) { return record.key === key; }) || null;
  }

  function removeRecordEntity(record) {
    if (record?.labelId) { refs.placer?.remove(record.labelId); record.labelId = null; }
    record?.el?.parentNode?.removeChild?.(record.el);
    record?.leader?.parentNode?.removeChild?.(record.leader);
    if (record) { record.el = null; record.leader = null; }
  }

  function closePreview() {
    cancelClose();
    removeRecordEntity(refs.preview);
    refs.preview = null;
  }

  function closeRecord(record) {
    if (!record) { return; }
    if (record === refs.preview) { closePreview(); return; }
    removeRecordEntity(record);
    refs.pinned = (refs.pinned || []).filter(function (other) { return other !== record; });
  }

  /** Every card, preview and pinned: the table changed or a target is being analysed. */
  function closeCard() {
    cancelHover();
    closePreview();
    (refs.pinned || []).forEach(removeRecordEntity);
    refs.pinned = [];
  }

  /** Horizontal unit vector from the camera toward `position` ({ x, z }); straight ahead without a camera. */
  function viewDirection(scene, position) {
    var three = root.AFRAME?.THREE || root.THREE;
    var camera = scene?.camera;
    if (!three || !camera?.getWorldPosition || !position) { return { x: 0, z: -1 }; }
    var eye = new three.Vector3();
    camera.getWorldPosition(eye);
    var dx = position.x - eye.x;
    var dz = position.z - eye.z;
    var length = Math.sqrt(dx * dx + dz * dz);
    return length > 1e-6 ? { x: dx / length, z: dz / length } : { x: 0, z: -1 };
  }

  function overlapsPinned(spot, height) {
    return (refs.pinned || []).some(function (record) {
      if (!record.at) { return false; }
      var dx = record.at.x - spot.x;
      var dz = record.at.z - spot.z;
      return Math.sqrt(dx * dx + dz * dz) < CARD.width * 0.95 && Math.abs(record.at.y - spot.y) < (record.height + height) / 2 + 0.04;
    });
  }

  /**
   * Where a pinned card of `height` over `position` goes so it clears the
   * pinned cards already there: beside them first (right, left, then one
   * further out, as the viewer sees it), so a row of neighbours stays at eye
   * level; above them only when the row is full.
   */
  function freeSpot(position, height, direction) {
    var right = { x: -direction.z, z: direction.x };
    var step = CARD.width + 0.12;
    var offsets = [0, 1, -1, 2, -2];
    for (var index = 0; index < offsets.length; index += 1) {
      var spot = { x: position.x + right.x * step * offsets[index], y: position.y, z: position.z + right.z * step * offsets[index] };
      if (!overlapsPinned(spot, height)) { return spot; }
    }
    var lifted = { x: position.x, y: position.y, z: position.z };
    for (var guard = 0; guard <= (refs.pinned || []).length && overlapsPinned(lifted, height); guard += 1) {
      var highest = (refs.pinned || []).reduce(function (top, record) {
        return record.at ? Math.max(top, record.at.y + record.height / 2) : top;
      }, lifted.y);
      lifted.y = highest + height / 2 + 0.08;
    }
    return lifted;
  }

  /** Top centre of what a card is about (the building or the district), in world space. */
  function anchorOf(element) {
    var three = root.AFRAME?.THREE || root.THREE;
    if (!three?.Box3 || !element?.object3D) { return null; }
    var box = new three.Box3().setFromObject(element.object3D);
    if (box.isEmpty()) { return null; }
    return { x: (box.min.x + box.max.x) / 2, y: box.max.y, z: (box.min.z + box.max.z) / 2 };
  }

  /**
   * Top centre of a building or district in world space, from its own box
   * (the entity's geometry): what Babia hangs on it (a district's tall
   * highlight box) must not lift the card out of reach (#1140).
   */
  function topOf(element) {
    var three = root.AFRAME?.THREE || root.THREE;
    var height = Number(element?.getAttribute?.('geometry')?.height);
    if (!three?.Vector3 || !element?.object3D?.localToWorld || !Number.isFinite(height)) { return anchorOf(element); }
    element.object3D.updateWorldMatrix?.(true, false);
    var top = element.object3D.localToWorld(new three.Vector3(0, height / 2, 0));
    return { x: top.x, y: top.y, z: top.z };
  }

  function leaderSpec(from, to) {
    var format = function (point) { return point.x.toFixed(3) + ' ' + point.y.toFixed(3) + ' ' + point.z.toFixed(3); };
    return 'start: ' + format(from) + '; end: ' + format(to) + '; color: ' + ACCENT + '; opacity: 0.85';
  }

  /** A thin line from a pinned card down to its building, so several cards read at a glance. */
  function leaderLine(from, to) {
    return entity('a-entity', { 'data-codexr-role': 'drill-down leader', line: leaderSpec(from, to) });
  }

  // ── Placement: the shared object-legend rules (#1140) ─────────────
  // A card used to float over the top of the whole chart, out of reach of
  // the building it describes, and the pointer moving up to it passed
  // through it (cards do not catch the pointer) onto the buildings behind,
  // swapping the preview for one further back. Now, like every object
  // legend (CodeXRCommonRuntime.OBJECT_LEGEND): home right over the
  // building's own top, the common label placer steps it aside only by
  // about its size when the chart covers it, and the pointer on a card holds it.

  /** The cards' placer (one per scene), or null without the common runtime. */
  function cardPlacer() {
    if (refs.placer) { return refs.placer; }
    var shared = common();
    refs.placer = shared?.createLabelPlacer ? shared.createLabelPlacer({
      camera: function () { return sceneEl()?.camera; },
      occluders: function () {
        return PICKABLE_CHART_IDS.map(function (id) { return doc()?.getElementById?.(id)?.object3D; }).filter(Boolean);
      }
    }) : null;
    return refs.placer;
  }

  /** Where a card of `height` goes over the top of what it describes (its origin is its centre). */
  function cardHome(top, height) {
    var shared = common();
    if (shared?.objectLegendHome) { return shared.objectLegendHome(top, { lift: height / 2 }); }
    return top ? { x: top.x, y: top.y + 0.05 + height / 2, z: top.z } : null;
  }

  function registerCard(record, card, home) {
    var placer = cardPlacer();
    if (!placer || !home) { return; }
    record.labelId = (record.pinned ? 'pinned:' : 'preview:') + record.key;
    placer.add(record.labelId, {
      el: card, width: CARD.width, height: record.height, pivot: { x: 0.5, y: 0.5 }, priority: record.pinned ? 10 : 11,
      candidates: common()?.OBJECT_LEGEND?.candidates || 'near',
      // Drawn over the chart (drawCardOverScene): no building covers it, only another card moves it.
      overScene: common()?.OBJECT_LEGEND?.overScene !== false,
      // The leader follows the card's bottom edge wherever the placer puts it.
      onPlace: function (at) {
        if (record.leader && record.anchor) { record.leader.setAttribute('line', leaderSpec(record.anchor, { x: at.x, y: at.y - record.height / 2, z: at.z })); }
      }
    });
    placer.setHome(record.labelId, home);
  }

  /** Once per frame, whichever card's face-viewer tick comes first: steps the placer and looks for new data. */
  var lastCardsTick = null;
  var CARD_REFRESH_MS = 250;
  function tickCards(time, delta) {
    if (time === lastCardsTick) { return; }
    lastCardsTick = time;
    refs.placer?.tick(time, delta);
    // Not from inside a tick: it takes entities out of the scene. Nor on every frame, for a chart that takes long to come back.
    if (!state.refreshTimer && cardsBehind()) {
      state.refreshTimer = root.setTimeout?.(function () { state.refreshTimer = null; refreshCards(); }, CARD_REFRESH_MS) || null;
    }
  }

  /** The pointer ray behind a cursor event (mouse, gaze or controller), or null. */
  function pointerRay(cursorEl) {
    return cursorEl?.components?.raycaster?.raycaster?.ray || null;
  }

  /**
   * True when the cursor's ray rests on a card (preview or pinned). A card is
   * drawn over the chart, so it takes the pointer before any building, the
   * one in front of it included: what the viewer sees on top is what the
   * pointer is on (the building the cursor entered no longer decides).
   */
  function pointerOnCard(cursorEl) {
    var placer = refs.placer;
    var ray = pointerRay(cursorEl);
    if (!placer?.labelOnRay || !ray) { return false; }
    var ids = (refs.pinned || []).concat(refs.preview ? [refs.preview] : []).map(function (record) { return record.labelId; }).filter(Boolean);
    return !!(ids.length && placer.labelOnRay(ray.origin, ray.direction, ids));
  }

  /**
   * The enabled card button (X, Open in editor, Ask...) under the cursor's
   * ray, or null. A building in front of a card is nearer, so the cursor
   * hands it the click; the card is drawn over it, and the button the
   * viewer sees under the pointer is the one that takes the click.
   */
  function cardButtonOnRay(cursorEl) {
    var raycaster = cursorEl?.components?.raycaster?.raycaster;
    var shared = common();
    if (!raycaster || !shared?.buttonOnRay) { return null; }
    var buttons = [];
    (refs.pinned || []).concat(refs.preview ? [refs.preview] : []).forEach(function (record) {
      var found = record.el?.querySelectorAll ? record.el.querySelectorAll('.codexr-drill-down-button.' + RAYCAST_CLASS) : [];
      for (var i = 0; i < found.length; i += 1) { buttons.push(found[i]); }
    });
    return buttons.length ? shared.buttonOnRay(raycaster, buttons) : null;
  }

  // ── Drawn over the chart (#1140 follow-up) ────────────────────────
  // On its building's top, a card had the taller neighbours between the
  // viewer and it cut through its lower half and its buttons (Adrian's
  // test, 2026-12-21). Like every object legend it is drawn over the scene
  // (CodeXRCommonRuntime.drawOverScene): after the chart, no depth test.
  // The preview goes over the pinned cards, a newer pinned card over an
  // older one. Applied every frame by the face-viewer tick: a button's
  // material component resets it when the button is enabled or disabled.
  var CARD_RENDER_STEP = 100;

  function drawCardOverScene(cardEl) {
    var shared = common();
    if (!shared?.drawOverScene || !cardEl?.object3D) { return; }
    var pinned = refs.pinned || [];
    var slot = refs.preview?.el === cardEl ? MAX_PINNED + 1 : pinned.findIndex(function (record) { return record.el === cardEl; });
    if (slot < 0) { return; }
    shared.drawOverScene(cardEl.object3D, (shared.OBJECT_LEGEND?.renderOrder || 1000) + slot * CARD_RENDER_STEP);
  }

  function buildCard(record, element, chart, raw) {
    var scene = sceneEl();
    if (!scene) { return null; }
    var target = record.target;
    var metrics = chartMetrics(chart, raw);
    var spec = record.pinned ? cardActions(target, metrics, raw) : { actions: [], note: '' };
    var layout = cardLayout(metrics.length, !!spec.note || !record.pinned, record.pinned, buttonRowsOf(spec.actions.length));
    var top = topOf(element);
    var position = top ? cardHome(top, layout.height) : null;
    if (position) {
      var direction = viewDirection(scene, position);
      if (record.pinned) {
        var spot = freeSpot(position, layout.height, direction);
        position.x = spot.x; position.y = spot.y; position.z = spot.z;
      } else {
        // The preview is what the pointer is on right now: never pushed
        // aside, but pulled a little toward the viewer so it reads in front
        // of any pinned card behind it.
        position.x -= direction.x * CARD.previewPull;
        position.z -= direction.z * CARD.previewPull;
      }
    }
    var card = cardFrame(layout, position, record);
    appendCardText(card, target, record.pinned ? spec : { note: '' }, metrics, layout);
    if (record.pinned) {
      appendCardActions(card, spec.actions, layout.buttons);
    } else {
      var hint = text('Click to pin  ·  open several at once', (-CARD.width / 2 + 0.1) + ' ' + layout.row(metrics.length) + ' 0.01', 1.9, COLORS.muted, 'left', 44);
      hint.setAttribute('data-codexr-role', 'drill-down hint');
      card.appendChild(hint);
    }
    // Turned toward the viewer from the position it is given: the entity's
    // own object3D is not placed until A-Frame loads it, a frame later.
    card.setAttribute('rotation', '0 ' + yawToward(scene, position).toFixed(1) + ' 0');
    // Then it follows this viewer's camera, frame by frame (XR included).
    if (ensureFaceViewerComponent()) { card.setAttribute(FACE_VIEWER, ''); }
    scene.appendChild(card);
    var anchor = record.pinned && position ? top : null;
    if (anchor) {
      record.anchor = anchor;
      record.leader = leaderLine(anchor, { x: position.x, y: position.y - layout.height / 2, z: position.z });
      scene.appendChild(record.leader);
    }
    record.el = card;
    record.drawnFrom = { element: element, raw: raw, figure: element.babiaFigure };
    record.at = position ? { x: position.x, y: position.y, z: position.z } : null;
    record.height = layout.height;
    registerCard(record, card, record.at);
    return card;
  }

  /** Shows the hover preview of a pick (replacing another one); a pinned target needs none. */
  function showPreview(pick) {
    var key = cardKeyOf(pick.target);
    cancelClose();
    if (refs.preview?.key === key) { refs.preview.element = pick.element; return refs.preview; }
    closePreview();
    if (pinnedRecord(key)) { return null; }
    var record = { key: key, target: pick.target, pinned: false, element: pick.element, el: null };
    if (!buildCard(record, pick.picked.element, pick.chart, pick.picked.raw)) { return null; }
    refs.preview = record;
    return record;
  }

  /** A click: pins the card of what was clicked, or unpins it when it already is. */
  function togglePinned(pick) {
    var key = cardKeyOf(pick.target);
    var existing = pinnedRecord(key);
    closePreview();
    if (existing) { closeRecord(existing); return null; }
    var record = { key: key, target: pick.target, pinned: true, el: null };
    if (!buildCard(record, pick.picked.element, pick.chart, pick.picked.raw)) { return null; }
    refs.pinned = (refs.pinned || []).concat([record]);
    while (refs.pinned.length > MAX_PINNED) { closeRecord(refs.pinned[0]); }
    return record;
  }

  // ── Following the data ────────────────────────────────────────────
  // A chart that reads its data again keeps its boxes and changes what hangs
  // on them (`babiaRawData`, `babiaFigure`), while they grow or shrink into
  // place. A card is a picture of one moment, so it is drawn again then, over
  // the building's new top; one whose file or folder is gone closes.

  function openRecords() { return (refs.pinned || []).concat(refs.preview ? [refs.preview] : []); }

  function chartsOnTable() {
    return tableCharts().map(function (chart) { return doc()?.getElementById?.(chart.id); }).filter(Boolean);
  }

  /** Does a card show what its building was, now that the charts are at rest? */
  function cardsBehind() {
    if (chartsOnTable().some(function (chart) { return root.CodeXRCommonRuntime?.cityChartOf?.(chart)?.animation; })) { return false; }
    return openRecords().some(isBehind);
  }

  function isBehind(record) {
    var from = record.drawnFrom;
    return from.element.isConnected === false || from.element.babiaRawData !== from.raw || from.element.babiaFigure !== from.figure;
  }

  /** The movie is at a version without the file or folder it was opened on. */
  function tableIsEmpty() {
    if (currentMode() !== 'project-evolution') { return false; }
    var movie = root.CodeXRProjectEvolutionRuntime?.getState?.();
    return !!movie?.result?.drill && movie.result.frames?.[movie.frameIndex]?.missingTarget === true;
  }

  function refreshCards() {
    var picks = null;
    openRecords().filter(isBehind).forEach(function (record) {
      var element = record.drawnFrom.element;
      var pick = null;
      if (element.isConnected !== false && element.babiaRawData) {
        var chart = pickableChartOf(element);
        var target = targetFromRaw(element.babiaRawData, viewContext(sideOfChart(chart)));
        pick = target && { element: element, raw: element.babiaRawData, chart: chart, target: target };
      } else {
        picks = picks || picksByKey();
        // An empty chart is one being built again: its boxes come later.
        // Not the one of a version without the file; the room opens the cards again when it is back (sharedPins.js).
        if (!Object.keys(picks).length && !tableIsEmpty()) { return; }
        var found = picks[sharedCardOf(record.target).key];
        pick = found && { element: found.element, raw: found.picked.raw, chart: found.chart, target: found.target };
      }
      if (!pick) { closeRecord(record); return; }
      removeRecordEntity(record);
      // Its own old place must not push it aside.
      record.at = null;
      record.key = cardKeyOf(pick.target);
      record.target = pick.target;
      if (!record.pinned) { record.element = pick.element; }
      buildCard(record, pick.element, pick.chart, pick.raw);
    });
  }

  /** Is `node` part of a card (preview or pinned)? Their buttons are not the chart's. */
  function insideAnyCard(node) {
    var records = (refs.pinned || []).concat(refs.preview ? [refs.preview] : []);
    return records.some(function (record) { return record.el && (record.el === node || record.el.contains?.(node)); });
  }

  // ── Facing each viewer ────────────────────────────────────────────
  // A card turns about its vertical axis toward the scene's own camera every
  // frame. Each scene draws its own cards, so in a shared room every person
  // sees the clicked ones (sharedPins.js) facing them. A component, not a timer: only
  // A-Frame's tick keeps running inside an immersive session.
  var FACE_VIEWER = 'codexr-face-viewer';

  function ensureFaceViewerComponent() {
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent) { return false; }
    if (aframe.components?.[FACE_VIEWER]) { return true; }
    aframe.registerComponent(FACE_VIEWER, {
      init: function () {
        var three = aframe.THREE || root.THREE;
        this.eye = three ? new three.Vector3() : null;
        this.here = three ? new three.Vector3() : null;
      },
      tick: function (time, delta) {
        tickCards(time, delta);
        drawCardOverScene(this.el);
        var camera = this.el.sceneEl?.camera;
        var object = this.el.object3D;
        if (!camera?.getWorldPosition || !object || !this.eye) { return; }
        camera.getWorldPosition(this.eye);
        object.getWorldPosition(this.here);
        object.rotation.y = faceYaw(this.here, this.eye);
      }
    });
    return true;
  }

  /** Yaw (radians) that turns something at `from` toward `to`, about the vertical axis. */
  function faceYaw(from, to) {
    return Math.atan2(to.x - from.x, to.z - from.z);
  }

  // ── Pointer: hover previews, clicks pin ──────────────────────────
  // The pointer (mouse cursor or a controller's ray) resting on a building or
  // a district for HOVER_OPEN_MS shows its preview, so a pointer only passing
  // over the chart opens nothing; once one is showing, moving to a neighbour
  // swaps it after HOVER_SWAP_MS. Leaving hides it after HOVER_CLOSE_MS, the
  // gap the cursor leaves between one building and the next, so sliding along
  // the chart does not flicker.
  var HOVER_OPEN_MS = 180;
  var HOVER_SWAP_MS = 60;
  var HOVER_CLOSE_MS = 90;
  // While the pointer rests on the preview card, how often it is checked again.
  var HOVER_HOLD_MS = 150;

  // A city (ours, and babia-boats before it) has no `legend` switch: it draws
  // a legend for every building and district on hover and on click, and
  // redraws the clicked ones on each update. It sizes them with
  // `legend_scale`, so 0 hides them all; in the views with cards the card
  // shows the same metrics and more. The previous value comes back on leaving
  // those views (MUTED_LEGEND_SCALE, configAndState).

  /** The city component of the chart: ours or BabiaXR's, which answer alike. */
  function cityNameOf(chart) { return root.CodeXRCommonRuntime?.cityChartNameOf?.(chart) || 'codexr-code-city'; }

  function boatsLegendScale(chart) {
    var data = chart?.getAttribute?.(cityNameOf(chart));
    if (data && typeof data === 'object') { return data.legend_scale; }
    var match = typeof data === 'string' ? /(?:^|;)\s*legend_scale\s*:\s*([^;]+)/.exec(data) : null;
    return match ? Number(match[1]) : (data ? undefined : null);
  }

  // A click on a building pins Babia's own legend too (its click handler runs
  // before ours, in the capture phase), and only Babia's X-less second click
  // unpins it. With legend_scale at 0 that pin is invisible, so closing our
  // card left it behind unseen; the next time the scale came back (opening
  // the analysis selector, any other analysis) it floated over the empty
  // table, a chart-less "trainer.py" box nobody could close. In the cards'
  // views the card IS the pin: Babia's are dropped as they happen, and
  // before the scale is ever given back.

  /** Unpins every building and district Babia pinned on `chart`; returns how many. */
  function dropBabiaPins(chart) {
    var boats = chart?.components?.[cityNameOf(chart)];
    var interactions = boats?.interactions;
    if (!boats?.boxes?.forEach || typeof interactions?.drop !== 'function') { return 0; }
    var pinned = [];
    boats.boxes.forEach(function (element) { if (element?.alreadyActive) { pinned.push(element); } });
    pinned.forEach(function (element) { interactions.drop(element); });
    if (pinned.length && typeof interactions.update === 'function') { interactions.update(); }
    return pinned.length;
  }

  function dropAllBabiaPins() {
    return PICKABLE_CHART_IDS.reduce(function (count, id) {
      return count + dropBabiaPins(doc()?.getElementById?.(id));
    }, 0);
  }

  /** Mutes (navigable views) or restores Babia's legends on our charts; returns how many changed. */
  function syncBabiaLegends() {
    var mute = isNavigableMode();
    var changed = 0;
    PICKABLE_CHART_IDS.forEach(function (id) {
      var chart = doc()?.getElementById?.(id);
      var scale = boatsLegendScale(chart);
      if (scale === null) { return; }
      // Pins made while muted were never seen: none may surface either way.
      if (mute || scale === MUTED_LEGEND_SCALE) { dropBabiaPins(chart); }
      if (mute && scale !== MUTED_LEGEND_SCALE) {
        chart.__codexrLegendScale = scale === undefined ? 1 : scale;
        chart.setAttribute(cityNameOf(chart), 'legend_scale', MUTED_LEGEND_SCALE);
        changed += 1;
      } else if (!mute && scale === MUTED_LEGEND_SCALE && chart.__codexrLegendScale !== undefined) {
        chart.setAttribute(cityNameOf(chart), 'legend_scale', chart.__codexrLegendScale);
        chart.__codexrLegendScale = undefined;
        changed += 1;
      }
    });
    return changed;
  }

  /** What a pointer event on the chart stands for, or null when it is not ours to handle. */
  function pickFromEvent(event) {
    if (!isNavigableMode()) { return null; }
    var element = event?.target;
    if (!element || element.nodeType !== 1) { return null; }
    if (insideAnyCard(element)) { return null; }
    var chart = pickableChartOf(element);
    if (!chart) { return null; }
    var picked = findRawData(element, chart);
    if (!picked) { return null; }
    var target = targetFromRaw(picked.raw, viewContext(sideOfChart(chart)));
    if (!target) { return null; }
    return { element: element, picked: picked, chart: chart, target: target };
  }

  function ensureState() {
    if (!isHistoryMode(currentMode()) && !state.entity && !state.stateRequested) { requestState(); }
  }

  function cancelHover() {
    if (state.hoverTimer) { root.clearTimeout?.(state.hoverTimer); }
    state.hoverTimer = null;
    state.hoverElement = null;
  }

  function cancelClose() {
    if (state.closeTimer) { root.clearTimeout?.(state.closeTimer); }
    state.closeTimer = null;
  }

  function handleSceneHover(event) {
    var pick = pickFromEvent(event);
    if (!pick) { return; }
    // Reaching for a card crosses the buildings behind it: they open nothing (#1140).
    if (pointerOnCard(event?.detail?.cursorEl)) { cancelHover(); return; }
    cancelHover();
    cancelClose();
    if (pinnedRecord(cardKeyOf(pick.target))) { closePreview(); return; }
    if (refs.preview?.key === cardKeyOf(pick.target)) { refs.preview.element = pick.element; return; }
    state.hoverElement = pick.element;
    state.hoverTimer = root.setTimeout?.(function () {
      state.hoverTimer = null;
      if (state.hoverElement !== pick.element || !isNavigableMode()) { return; }
      state.hoverElement = null;
      ensureState();
      showPreview(pick);
    }, refs.preview ? HOVER_SWAP_MS : HOVER_OPEN_MS) || null;
  }

  function handleSceneLeave(event) {
    var element = event?.target;
    if (!element) { return; }
    if (element === state.hoverElement) { cancelHover(); }
    if (refs.preview && refs.preview.element === element) {
      var cursorEl = event?.detail?.cursorEl || null;
      cancelClose();
      // The pointer left the building for its card: the preview stays while the pointer is on it (#1140).
      var check = function () {
        state.closeTimer = null;
        if (refs.preview && pointerOnCard(cursorEl)) {
          state.closeTimer = root.setTimeout?.(check, HOVER_HOLD_MS) || null;
          return;
        }
        closePreview();
      };
      state.closeTimer = root.setTimeout?.(check, HOVER_CLOSE_MS) || null;
      if (!state.closeTimer) { closePreview(); }
    }
  }

  function handleSceneClick(event) {
    // Babia has already pinned its own (muted) legend for this click.
    if (isNavigableMode()) { dropAllBabiaPins(); }
    var pick = pickFromEvent(event);
    if (!pick) { return; }
    // A click on a card's face is not a click on the building behind (or in
    // front of) it (#1140); on one of its buttons, it is that button's.
    if (pointerOnCard(event?.detail?.cursorEl)) {
      var pressed = cardButtonOnRay(event?.detail?.cursorEl);
      if (pressed?.emit) { pressed.emit('click', { cursorEl: event?.detail?.cursorEl || null, forwarded: true }); }
      return;
    }
    cancelHover();
    ensureState();
    togglePinnedByPerson(pick);
  }

  function bindSceneClicks() {
    var scene = sceneEl();
    if (state.sceneClickBound || !scene) { return !!state.sceneClickBound; }
    scene.addEventListener('click', handleSceneClick);
    scene.addEventListener('mouseenter', handleSceneHover);
    scene.addEventListener('mouseleave', handleSceneLeave);
    state.sceneClickBound = true;
    syncBabiaLegends();
    state.disposables.push(function () {
      scene.removeEventListener('click', handleSceneClick);
      scene.removeEventListener('mouseenter', handleSceneHover);
      scene.removeEventListener('mouseleave', handleSceneLeave);
      cancelHover();
      cancelClose();
      state.sceneClickBound = false;
    });
    return true;
  }
