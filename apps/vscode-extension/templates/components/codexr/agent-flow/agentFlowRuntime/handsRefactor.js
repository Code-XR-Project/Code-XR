// == agentFlowRuntime.js | handsRefactor (assembled per manifest.json; see COMPONENTS.md) ==
  // Refactor with your hands (epic #1015, HR2 #1017, HR3 #1018, HR4 #1019;
  // docs/agent-flow/hands-refactor.md). A floor is a function: pick it up and
  // drop it on another building (a file) to ask the agent to move it there.
  //
  //   mouse        press and hold a floor (REFACTOR.holdMs), carry, release
  //   controller   grip on a floor (at once) or hold the trigger, point, release
  //   hand         pinch on a floor (within REFACTOR.pinchReach), move, open
  //
  // While carrying, a ghost of the floor follows the pointer, the building
  // under it is outlined and a bar shows where the function would land
  // between its floors. A drop opens a card with what would move where; the
  // host computes the impact (scene-refactor-preview) and only "Send to
  // agent" sends it: through CodeXRHostBridge.proposeRefactor in the Code-XR
  // IDE's scene view, else as the room message `scene-refactor` from a page on
  // this machine. A guest's page never offers the gesture, but everyone in the
  // room sees what is carried and over which building (sharedTable.js); the
  // card stays with who carried it. Nothing here edits
  // code: the agent does, through its own permission prompt.
  //
  // Proposals still waiting (scene-refactor-markers) leave a dashed frame on
  // the target building and an outline round the source floor.
  //
  // The message shapes are defined once, in core/agent-prompts/handsRefactor.ts
  // (runtimes never import host code); the pure parts below are tested in
  // test/analysis/agentFlowHandsRefactor.test.cjs.

  var REFACTOR = {
    holdMs: 450,
    // A mouse that moves further than this during the hold was turning the camera, not picking.
    holdSlopPx: 6,
    // A pinch this close (metres, world) to a floor's box grabs it.
    pinchReach: 0.06,
    ghostOpacity: 0.55,
    // How far past the city a carried floor still lies on the table, table-local units.
    tableMargin: 0.3,
    ghostScale: 0.82,
    barHeight: 0.006,
    cardLift: 0.3,
    cardScale: 0.46,
    cardWidth: 1.9,
    noticeMs: 2600,
    markerCap: 12
  };
  var REFACTOR_MESSAGES = {
    preview: 'scene-refactor-preview',
    previewResult: 'scene-refactor-preview-result',
    propose: 'scene-refactor',
    added: 'scene-refactor-added',
    refused: 'scene-refactor-refused'
  };
  var REFACTOR_MARKERS_KIND = 'scene-refactor-markers';
  var REFACTOR_COLORS = { ghost: '#38bdf8', target: '#38bdf8', bar: '#facc15', marker: '#d6a74a', source: '#94a3b8', send: '#0f766e', cancel: '#475569' };

  // -- Pure parts ---------------------------------------------------------------

  /**
   * Where a carried function would land on a building with these visible floor
   * rects (bottom to top, table-local y) when the pointer is at height `y`:
   * the gap nearest to `y`. Returns the floors below and above that gap
   * (`after`/`before`, floor indexes or -1) and the gap's height.
   */
  function refactorSlotAt(rects, y) {
    var list = Array.isArray(rects) ? rects.slice().sort(function (a, b) { return a.y0 - b.y0; }) : [];
    if (!list.length) { return { after: -1, before: -1, y: null }; }
    var best = null;
    for (var gap = 0; gap <= list.length; gap += 1) {
      var gapY = gap === 0 ? list[0].y0 : list[gap - 1].y1;
      var distance = Math.abs(Number(y) - gapY);
      if (!best || distance < best.distance) {
        best = { distance: distance, after: gap > 0 ? list[gap - 1].floor : -1, before: gap < list.length ? list[gap].floor : -1, y: gapY };
      }
    }
    return { after: best.after, before: best.before, y: best.y };
  }

  /** A floor that can be picked up: a function still standing in a file still there. */
  function refactorSourceOk(files, fileIndex, floorIndex) {
    var file = files?.[fileIndex];
    var floor = file?.floors?.[floorIndex];
    return !!file && !!floor && !file.deleted && !!file.path && !(floor.diedStep >= 0) && floor.lineStart > 0;
  }

  // The language families a move may cross, by extension (the host checks
  // again with its own language table): JavaScript, TypeScript and Vue
  // together, C, C++ and Objective-C together, every other code language
  // alone. An extension not listed (Markdown, a config file...) is not judged here.
  var REFACTOR_FAMILIES = {
    js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', vue: 'js',
    c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', hh: 'c', hxx: 'c', m: 'c', mm: 'c',
    py: 'py', java: 'java', kt: 'kotlin', kts: 'kotlin', go: 'go', rs: 'rust', rb: 'ruby', php: 'php',
    cs: 'csharp', swift: 'swift', scala: 'scala', lua: 'lua', dart: 'dart', r: 'r', jl: 'julia', pl: 'perl', sh: 'shell'
  };

  function refactorFamily(path) {
    var match = /\.([a-z0-9]+)$/i.exec(String(path || ''));
    return match ? (REFACTOR_FAMILIES[match[1].toLowerCase()] || null) : null;
  }

  /** False only when both files have a known extension of different families: the host would refuse it. */
  function refactorSameFamily(sourcePath, targetPath) {
    var a = refactorFamily(sourcePath);
    var b = refactorFamily(targetPath);
    return a === null || b === null || a === b;
  }

  /**
   * The proposal for dropping floor `floorIndex` of `sourceIndex` on
   * `targetIndex` in the gap `slot` (refactorSlotAt), or null when that drop
   * means nothing (the same building, a deleted file, no such floor).
   * Paths are as the dataset names them: relative to the analysed folder.
   */
  function buildRefactorProposal(files, sourceIndex, floorIndex, targetIndex, slot) {
    if (!refactorSourceOk(files, sourceIndex, floorIndex)) { return null; }
    var target = files?.[targetIndex];
    if (!target || target.deleted || !target.path || targetIndex === sourceIndex || target.path === files[sourceIndex].path) { return null; }
    if (!refactorSameFamily(files[sourceIndex].path, target.path)) { return null; }
    var floor = files[sourceIndex].floors[floorIndex];
    var nameAt = function (index) { return index >= 0 && target.floors?.[index] ? String(target.floors[index].name) : null; };
    return {
      op: 'move-function',
      source: { path: files[sourceIndex].path, name: String(floor.name), lineStart: floor.lineStart, lineEnd: Math.max(floor.lineStart, floor.lineEnd) },
      target: { path: target.path, after: nameAt(slot?.after ?? -1), before: nameAt(slot?.before ?? -1) }
    };
  }

  /** "between a() and b()", "after a()", "before b()", or where the agent sees fit. */
  function refactorPlaceText(target) {
    if (target.after && target.before) { return 'between ' + target.after + '() and ' + target.before + '()'; }
    if (target.after) { return 'after ' + target.after + '()'; }
    if (target.before) { return 'before ' + target.before + '()'; }
    return 'where it fits best';
  }

  function baseName(path) {
    var parts = String(path || '').split('/');
    return parts[parts.length - 1] || String(path || '');
  }

  /**
   * The card for a dropped proposal: title, subtitle and a grid of rows. The
   * rows follow the preview as it arrives: 'pending' (asking the host),
   * a preview object, or a refusal { message }.
   */
  function refactorCardModel(proposal, preview, status) {
    var source = proposal.source;
    var lines = source.lineEnd - source.lineStart + 1;
    var rows = [
      { label: 'From', value: baseName(source.path) },
      { label: 'Lines', value: source.lineStart + '-' + source.lineEnd + ' (' + lines + ')' }
    ];
    var subtitle = 'to ' + baseName(proposal.target.path) + ', ' + refactorPlaceText(proposal.target);
    if (status === 'sent') {
      rows.push({ label: 'Status', value: 'Sent to agent' });
      return { title: 'Move ' + source.name + '()', subtitle: subtitle, rows: rows, note: 'The agent asks before it edits anything.' };
    }
    if (preview && preview.message) {
      rows.push({ label: 'Status', value: 'Not possible' });
      return { title: 'Move ' + source.name + '()', subtitle: subtitle, rows: rows, note: String(preview.message), blocked: true };
    }
    if (!preview || status === 'pending') {
      rows.push({ label: 'Callers', value: 'checking...' });
      return { title: 'Move ' + source.name + '()', subtitle: subtitle, rows: rows, note: status === 'offline' ? 'No impact preview here: the host is not reachable.' : 'Checking the impact on the project...' };
    }
    var callers = preview.callerCount === 0 ? 'none' : (preview.callersCapped ? '>= ' : '') + preview.callerCount + ' file' + (preview.callerCount === 1 ? '' : 's');
    rows.push({ label: 'Callers', value: callers });
    rows.push({ label: 'Language', value: preview.sourceLanguage || '?' });
    rows.push({ label: 'Source', value: preview.sourceLinesBefore + ' > ' + preview.sourceLinesAfter + ' lines' });
    rows.push({ label: 'Target', value: preview.targetLinesBefore + ' > ' + preview.targetLinesAfter + ' lines' });
    var warnings = Array.isArray(preview.warnings) ? preview.warnings : [];
    var note = warnings.length ? 'Note: ' + warnings[0].detail
      : (preview.callers?.length ? 'Mentioned in ' + preview.callers.slice(0, 3).map(baseName).join(', ') + (preview.callerCount > 3 ? ', ...' : '') : 'Nothing else mentions it.');
    return { title: 'Move ' + source.name + '()', subtitle: subtitle, rows: rows, note: note };
  }

  /**
   * The gesture as a state machine, with no scene in it: press/move/release
   * from any pointer, tick for the hold timer. States: idle, holding (a press
   * on a floor that becomes a pick-up after holdMs unless it moved or ended),
   * carrying, then back to idle with `onDrop` or `onCancel`.
   *   press({ pointer, pick: { file, floor }, immediate, x, y }, now)
   *   move({ x, y }) (mouse slop only)   tick(now)   release(over)   cancel()
   */
  function createRefactorGesture(options) {
    var opts = options || {};
    var holdMs = opts.holdMs ?? REFACTOR.holdMs;
    var slop = opts.holdSlopPx ?? REFACTOR.holdSlopPx;
    var g = { state: 'idle', pointer: null, pick: null, startedAt: 0, x: 0, y: 0 };
    function reset() { g.state = 'idle'; g.pointer = null; g.pick = null; }
    function startCarry() {
      g.state = 'carrying';
      opts.onPickUp?.(g.pick, g.pointer);
    }
    return {
      get state() { return g.state; },
      get pointer() { return g.pointer; },
      get pick() { return g.pick; },
      press: function (input, now) {
        if (g.state !== 'idle' || !input?.pick || !(input.pick.file >= 0) || !(input.pick.floor >= 0)) { return false; }
        if (opts.canPick && !opts.canPick(input.pick)) { return false; }
        g.pointer = input.pointer || null;
        g.pick = { file: input.pick.file, floor: input.pick.floor };
        g.startedAt = Number(now) || 0;
        g.x = Number(input.x) || 0;
        g.y = Number(input.y) || 0;
        g.state = 'holding';
        if (input.immediate) { startCarry(); }
        return true;
      },
      move: function (input) {
        if (g.state !== 'holding' || input?.x === undefined) { return; }
        if (Math.abs(Number(input.x) - g.x) > slop || Math.abs(Number(input.y) - g.y) > slop) { reset(); }
      },
      /** A hold whose pointer left its floor is no pick-up. */
      still: function (pick) {
        if (g.state === 'holding' && (!pick || pick.file !== g.pick.file || pick.floor !== g.pick.floor)) { reset(); }
      },
      tick: function (now) {
        if (g.state === 'holding' && (Number(now) || 0) - g.startedAt >= holdMs) { startCarry(); return true; }
        return false;
      },
      /** Ends a press: a drop when carrying (onDrop gets the pick and `over`), else nothing happened (a click). */
      release: function (over) {
        var was = g.state;
        var pick = g.pick;
        var pointer = g.pointer;
        reset();
        if (was === 'carrying') { opts.onDrop?.(pick, over || null, pointer); return 'drop'; }
        return was === 'holding' ? 'click' : 'none';
      },
      cancel: function () {
        var was = g.state;
        var pick = g.pick;
        reset();
        if (was === 'carrying') { opts.onCancel?.(pick); }
        return was !== 'idle';
      }
    };
  }

  // -- Scene glue ------------------------------------------------------------

  var refactorState = { markers: [], requestSeq: 0, bound: false };

  function refactorObject(v) { return v?.buildingsEl?.object3D || null; }

  /** A THREE object of ours on the buildings' frame that the pointer rays never hit. */
  function refactorMesh(v, object) {
    object.raycast = function () {};
    object.traverse?.(function (child) { child.raycast = function () {}; });
    refactorObject(v)?.add(object);
    return object;
  }

  function lineBox(T, color, dashed) {
    var geometry = new T.EdgesGeometry(new T.BoxGeometry(1, 1, 1));
    geometry.translate(0, 0.5, 0);
    var material = dashed
      ? new T.LineDashedMaterial({ color: color, dashSize: 0.04, gapSize: 0.025, transparent: true, opacity: 0.95 })
      : new T.LineBasicMaterial({ color: color, transparent: true, opacity: 0.95 });
    var lines = new T.LineSegments(geometry, material);
    if (dashed) { lines.computeLineDistances(); }
    return lines;
  }

  function ensureRefactorVisuals(v) {
    if (v.refactor?.visuals) { return v.refactor.visuals; }
    var T = three();
    if (!T || !refactorObject(v)) { return null; }
    var ghostGeometry = track(v, new T.BoxGeometry(1, 1, 1));
    ghostGeometry.translate(0, 0.5, 0);
    var ghost = new T.Mesh(ghostGeometry, track(v, new T.MeshBasicMaterial({ color: REFACTOR_COLORS.ghost, transparent: true, opacity: REFACTOR.ghostOpacity, depthWrite: false })));
    ghost.name = 'agentFlowRefactorGhost';
    var target = lineBox(T, REFACTOR_COLORS.target, false);
    target.name = 'agentFlowRefactorTarget';
    var source = lineBox(T, REFACTOR_COLORS.source, true);
    source.name = 'agentFlowRefactorSource';
    var barGeometry = track(v, new T.BoxGeometry(1, 1, 1));
    var bar = new T.Mesh(barGeometry, track(v, new T.MeshBasicMaterial({ color: REFACTOR_COLORS.bar })));
    bar.name = 'agentFlowRefactorBar';
    [target, source].forEach(function (lines) { track(v, lines.geometry); track(v, lines.material); });
    [ghost, target, source, bar].forEach(function (object) { object.visible = false; refactorMesh(v, object); });
    v.refactor = v.refactor || {};
    v.refactor.visuals = { ghost: ghost, target: target, source: source, bar: bar, markers: [] };
    return v.refactor.visuals;
  }

  /** A building's floors where they stand now: the accordion may have lifted them. */
  function standingFloorRects(v, fileIndex) {
    return v.city.getStandingFloorRects?.(fileIndex) || v.city.getFloorRects?.(fileIndex) || [];
  }

  /** The top of a building as it stands now, the opened accordion included. */
  function standingTopY(v, fileIndex) {
    return accordionTopY(v, fileIndex) ?? v.city.getBuildingTop(fileIndex).y;
  }

  function floorRect(v, fileIndex, floorIndex) {
    var rects = standingFloorRects(v, fileIndex);
    for (var i = 0; i < rects.length; i += 1) { if (rects[i].floor === floorIndex) { return rects[i]; } }
    return null;
  }

  /** Places a line box round building `fileIndex`, from y0 to y1 (table-local), padded. */
  function frameBuilding(v, lines, fileIndex, y0, y1, pad) {
    var base = v.city.getBuildingBase(fileIndex);
    var foot = v.city.getFootprint(fileIndex);
    var p = pad || 0;
    lines.position.set(base.x, y0 - p, base.z);
    lines.scale.set(foot.w + p * 2, Math.max(0.004, y1 - y0 + p * 2), foot.d + p * 2);
    lines.visible = true;
  }

  /** The pick under one pointer entity's ray: { file, floor, point } (point world), or null. */
  function pickUnder(v, pointerEl) {
    var raycaster = pointerEl?.components?.raycaster;
    if (!raycaster || raycaster.data?.enabled === false) { return null; }
    var intersection = raycaster.getIntersection?.(v.buildingsEl);
    if (!intersection) { return null; }
    var pick = pickFromIntersection(intersection);
    return pick.file >= 0 ? { file: pick.file, floor: pick.floor, point: intersection.point } : null;
  }

  function toLocal(v, worldPoint) {
    var object = refactorObject(v);
    if (!object || !worldPoint) { return null; }
    object.updateWorldMatrix?.(true, false);
    return object.worldToLocal(worldPoint.clone ? worldPoint.clone() : new (three().Vector3)(worldPoint.x, worldPoint.y, worldPoint.z));
  }

  /** A pointer's ray in table-local units: { origin, direction (unit) }, or null. */
  function localRay(v, pointerEl) {
    var ray = pointerEl?.components?.raycaster?.raycaster?.ray;
    var object = refactorObject(v);
    if (!three() || !ray || !object) { return null; }
    object.updateWorldMatrix?.(true, false);
    return ray.clone().applyMatrix4(new (three().Matrix4)().copy(object.matrixWorld).invert());
  }

  /**
   * Where a carried floor is when the ray meets no building: on the table (the
   * plane at the source's foot) or, when the ray passes over it or beside it,
   * in the air as far along the ray as it was last. It always is somewhere:
   * without a place nobody would see it, neither who carries it nor the others
   * (#1590).
   */
  function carriedPoint(ray, reach, footY) {
    var from = ray.origin;
    var to = ray.direction;
    var at = function (distance) { return { x: from.x + to.x * distance, y: from.y + to.y * distance, z: from.z + to.z * distance }; };
    var table = to.y < 0 && from.y > footY ? at((footY - from.y) / to.y) : null;
    var onTable = table && Math.abs(table.x) <= CITY.width / 2 + REFACTOR.tableMargin && Math.abs(table.z) <= CITY.depth / 2 + REFACTOR.tableMargin;
    return onTable ? table : at(reach);
  }

  /** The building whose footprint holds a table-local point (and not far above its roof), or -1. */
  function buildingAtLocal(v, point) {
    if (!point) { return -1; }
    for (var i = 0; i < v.files.length; i += 1) {
      var base = v.city.getBuildingBase(i);
      var foot = v.city.getFootprint(i);
      if (Math.abs(point.x - base.x) <= foot.w / 2 && Math.abs(point.z - base.z) <= foot.d / 2 && point.y >= base.y - 0.02 && point.y <= standingTopY(v, i) + 0.12) { return i; }
    }
    return -1;
  }

  /** The floor nearest a table-local point within `reach` (table-local units), for a pinch: { file, floor } or null. */
  function floorNearLocal(v, point, reach) {
    var best = null;
    for (var i = 0; i < v.files.length; i += 1) {
      var rects = standingFloorRects(v, i);
      if (!rects.length) { continue; }
      var base = v.city.getBuildingBase(i);
      var foot = v.city.getFootprint(i);
      var dx = Math.max(0, Math.abs(point.x - base.x) - foot.w / 2);
      var dz = Math.max(0, Math.abs(point.z - base.z) - foot.d / 2);
      rects.forEach(function (rect) {
        var dy = point.y < rect.y0 ? rect.y0 - point.y : (point.y > rect.y1 ? point.y - rect.y1 : 0);
        var distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (distance <= reach && (!best || distance < best.distance)) { best = { file: i, floor: rect.floor, distance: distance }; }
      });
    }
    return best ? { file: best.file, floor: best.floor } : null;
  }

  function worldScale(v) {
    var T = three();
    var object = refactorObject(v);
    if (!T || !object) { return 1; }
    var scale = object.getWorldScale(new T.Vector3());
    return Math.max(1e-6, (Math.abs(scale.x) + Math.abs(scale.z)) / 2);
  }

  /** Stops the mouse from turning the camera while it carries; returns whether it could turn before (null without look-controls). */
  function pauseLookControls() {
    var head = doc()?.querySelector?.('[look-controls]');
    var controls = head?.components?.['look-controls'];
    if (!controls) { return null; }
    var was = controls.data?.enabled !== false;
    if (was) { head.setAttribute('look-controls', 'enabled', false); }
    return was;
  }

  /** Gives the camera back only if the carry took it: a page that had look-controls off keeps them off. */
  function resumeLookControls(was) {
    var head = doc()?.querySelector?.('[look-controls]');
    if (was && head?.components?.['look-controls']) { head.setAttribute('look-controls', 'enabled', true); }
  }

  /**
   * The carried floor's ghost, the target frame and the insertion bar for where
   * `carry` is now (this person's, or somebody else's of the room).
   * `hitFile` is the building the ray hit, when it hit one:
   * it wins over the footprint test, which cannot tell two touching lots apart.
   */
  function updateCarry(v, carry, local, hitFile) {
    var visuals = ensureRefactorVisuals(v);
    if (!visuals || !carry) { return; }
    carry.at = local;
    frameCarrySource(v, visuals, carry);
    var foot = v.city.getFootprint(carry.file);
    var height = carry.height;
    var ghostW = foot.w * REFACTOR.ghostScale;
    var ghostD = foot.d * REFACTOR.ghostScale;
    carry.hit = hitFile >= 0 ? hitFile : -1;
    var target = hitFile >= 0 ? hitFile : (local ? buildingAtLocal(v, local) : -1);
    if (target === carry.file) { target = -1; }
    if (target >= 0 && !buildRefactorProposal(v.files, carry.file, carry.floor, target, null)) { target = -1; }
    carry.target = target;
    visuals.ghost.visible = !!local;
    if (target >= 0) {
      var base = v.city.getBuildingBase(target);
      var topY = standingTopY(v, target);
      var tfoot = v.city.getFootprint(target);
      var slot = refactorSlotAt(standingFloorRects(v, target), local.y);
      carry.slot = slot;
      frameBuilding(v, visuals.target, target, base.y, topY, 0.012);
      var barY = slot.y === null ? topY : slot.y;
      visuals.bar.position.set(base.x, barY - REFACTOR.barHeight / 2, base.z);
      visuals.bar.scale.set(tfoot.w + 0.03, REFACTOR.barHeight, tfoot.d + 0.03);
      visuals.bar.visible = true;
      // The ghost hovers just beside the target, at the gap: where it will land.
      // Beside the target, no wider than it: a big source floor would otherwise cover the neighbours.
      ghostW = Math.min(ghostW, tfoot.w);
      ghostD = Math.min(ghostD, tfoot.d);
      visuals.ghost.position.set(base.x + tfoot.w / 2 + ghostW / 2 + 0.02, barY - height / 2, base.z);
    } else {
      carry.slot = null;
      visuals.target.visible = false;
      visuals.bar.visible = false;
      if (local) { visuals.ghost.position.set(local.x, local.y, local.z); }
    }
    visuals.ghost.scale.set(ghostW, Math.max(0.01, height), ghostD);
  }

  function hideCarry(v) {
    var visuals = v.refactor?.visuals;
    if (!visuals) { return; }
    visuals.ghost.visible = false;
    visuals.target.visible = false;
    visuals.bar.visible = false;
    visuals.source.visible = false;
    renderRefactorMarkers(v);
  }

  /** The outline of where the carried floor was taken from. */
  function frameCarrySource(v, visuals, carry) {
    var rect = floorRect(v, carry.file, carry.floor);
    visuals.source.visible = !!rect;
    if (rect) { frameBuilding(v, visuals.source, carry.file, rect.y0, rect.y1, 0.006); }
  }

  /** A carried floor. */
  function createCarry(v, pick) {
    var rect = floorRect(v, pick.file, pick.floor);
    return { file: pick.file, floor: pick.floor, height: rect ? Math.max(0.012, rect.y1 - rect.y0) : 0.03, target: -1, slot: null, at: null };
  }

  function startCarry(v, pick, pointer) {
    v.refactor.seen = null;
    v.refactor.carry = Object.assign(createCarry(v, pick), { pointer: pointer, local: null });
    v.refactor.carry.lookWas = pointer?.kind === 'mouse' ? pauseLookControls() : null;
    v.refactor.suppressClickUntil = now() + 400;
    setStatus('Carrying ' + (v.files[pick.file]?.floors?.[pick.floor]?.name || 'function') + '(): drop it on another building, or press Escape.');
    updateCarry(v, v.refactor.carry, null);
    shareCarry(v);
  }

  /** Fresher data of the same session: what is carried is still the same function, or it is let go when it is gone. */
  function keepCarriedFloor(v, filesBefore) {
    var gesture = v.refactor?.gesture;
    var held = v.refactor?.carry || gesture?.pick;
    if (held) {
      var name = filesBefore[held.file]?.floors?.[held.floor]?.name;
      var floor = sameFloorIn(filesBefore[held.file], v.files[held.file], held.floor);
      if (!refactorSourceOk(v.files, held.file, floor)) {
        var carrying = gesture.state === 'carrying';
        gesture.cancel();
        if (carrying) { setStatus(name + '() is not there any more: nothing was sent.'); }
      } else {
        [v.refactor.carry, gesture.pick].forEach(function (one) { if (one) { one.floor = floor; } });
      }
    }
    if (v.refactor?.carry) { updateCarry(v, v.refactor.carry, v.refactor.carry.at, v.refactor.carry.hit); }
    var seen = v.refactor?.seen;
    if (seen) {
      seen.floor = sameFloorIn(filesBefore[seen.file], v.files[seen.file], seen.floor);
      if (seen.floor < 0) { endSeenCarry(v); }
    }
  }

  function endCarry(v) {
    resumeLookControls(v.refactor?.carry?.lookWas);
    if (v.refactor) {
      if (v.refactor.carry) { shareCarryEnd(); }
      v.refactor.carry = null;
      v.refactor.suppressClickUntil = now() + 400;
    }
    hideCarry(v);
  }

  /** True right after a pick-up or a drop: the cursor's click that follows is ours, not a pin. */
  function refactorSwallowsClick(v) {
    return !!v?.refactor && (v.refactor.carry || now() < (v.refactor.suppressClickUntil || 0));
  }

  // -- The card ---------------------------------------------------------------

  function cardButton(v, card, label, color, x, onPress) {
    var el = entity('a-plane', {
      width: 0.82, height: 0.22, position: x + ' 0 0.02',
      material: 'color: ' + color + '; opacity: 0.97; shader: flat',
      // Clickable (the raycaster class) only while the card shows: renderRefactorCard.
      'data-codexr-role': 'agent-flow refactor ' + label.toLowerCase()
    });
    el.appendChild(text(label, '0 0 0.01', 1.4, '#ffffff', 'center', 20));
    common().pressable(el, onPress);
    // No pointer reaches it until the card shows: renderRefactorCard.
    el.setAttribute('class', '');
    card.buttons.appendChild(el);
    return el;
  }

  function ensureRefactorCard(v) {
    if (v.refactor.card !== undefined) { return v.refactor.card; }
    var shared = common();
    if (!shared?.createTooltip) { v.refactor.card = null; return null; }
    var wrap = entity('a-entity', {
      visible: 'false', scale: REFACTOR.cardScale + ' ' + REFACTOR.cardScale + ' ' + REFACTOR.cardScale,
      'data-codexr-role': 'agent-flow refactor card'
    });
    var tooltip = shared.createTooltip({ width: REFACTOR.cardWidth, height: 0.8, accentColor: REFACTOR_COLORS.ghost, raycastClass: '' });
    tooltip.root.setAttribute('data-codexr-role', 'agent-flow refactor card body');
    wrap.appendChild(tooltip.root);
    var note = text('', '0 0 0.02', REFACTOR.cardWidth - 0.3, '#cbd5e1', 'center', 46);
    note.setAttribute('data-codexr-role', 'agent-flow refactor card note');
    wrap.appendChild(note);
    var buttons = entity('a-entity', { 'data-codexr-role': 'agent-flow refactor card buttons' });
    wrap.appendChild(buttons);
    v.rootEl.appendChild(wrap);
    var card = { wrap: wrap, tooltip: tooltip, note: note, buttons: buttons };
    card.send = cardButton(v, card, 'Send to agent', REFACTOR_COLORS.send, -0.46, function () { sendRefactor(v); });
    card.cancel = cardButton(v, card, 'Cancel', REFACTOR_COLORS.cancel, 0.46, function () { closeRefactorCard(v, 'cancelled'); });
    v.refactor.card = card;
    return card;
  }

  function cardPosition(v, targetIndex) {
    var top = v.city.getBuildingTop(targetIndex);
    var T = three();
    var object = refactorObject(v);
    var rootObject = v.rootEl.object3D;
    if (!T || !object || !rootObject) { return { x: top.x, y: top.y + REFACTOR.cardLift, z: top.z }; }
    object.updateWorldMatrix?.(true, false);
    var world = object.localToWorld(new T.Vector3(top.x, top.y + REFACTOR.cardLift, top.z));
    return rootObject.worldToLocal(world);
  }

  function renderRefactorCard(v) {
    var open = v.refactor?.open;
    var card = open ? ensureRefactorCard(v) : v.refactor?.card;
    if (!card) { return; }
    if (!open) {
      setNodeVisible(card.wrap, false);
      [card.send, card.cancel].forEach(function (button) { button.removeAttribute('class'); });
      return;
    }
    var model = refactorCardModel(open.proposal, open.preview, open.status);
    common().updateTooltip(card.tooltip, model, null, { width: REFACTOR.cardWidth, columns: 2, rowStep: 0.15, titleLength: 36, subtitleLength: 52, rowValueLength: 18, footerReserve: 0.62 });
    var bottom = -(card.tooltip.height || 1) / 2;
    setText(card.note, model.note || '', model.blocked ? '#fca5a5' : '#cbd5e1');
    card.note.setAttribute('position', '0 ' + (bottom + 0.44).toFixed(3) + ' 0.03');
    card.buttons.setAttribute('position', '0 ' + (bottom + 0.17).toFixed(3) + ' 0.01');
    var canSend = open.status !== 'sent' && open.status !== 'sending' && !model.blocked;
    setNodeVisible(card.send, canSend);
    card.send.setAttribute('class', canSend ? RAYCAST_CLASS + ' ' + BUTTON_CLASS : '');
    card.cancel.setAttribute('class', RAYCAST_CLASS + ' ' + BUTTON_CLASS);
    setText(card.cancel.children?.[0] || card.cancel.firstChild, open.status === 'sent' ? 'Close' : 'Cancel');
    var at = cardPosition(v, open.target);
    // Its bottom edge (buttons included) at the lift above the roof, not its centre: a tall card would sink into the building.
    at.y += (card.tooltip.height || 1) * REFACTOR.cardScale / 2;
    card.wrap.setAttribute('position', at.x.toFixed(4) + ' ' + at.y.toFixed(4) + ' ' + at.z.toFixed(4));
    setNodeVisible(card.wrap, true);
  }

  function openRefactorCard(v, proposal, targetIndex) {
    var sink = common()?.hostRoute?.('proposeRefactor');
    var requestId = 'r' + (refactorState.requestSeq += 1);
    v.refactor.open = { proposal: proposal, target: targetIndex, preview: null, status: 'pending', requestId: requestId };
    var connection = client();
    if (connection?.sendMessage && !connection.isOfflineExport?.() && sink) {
      if (connection.sendMessage(REFACTOR_MESSAGES.preview, { requestId: requestId, proposal: proposal }) === false) { v.refactor.open.status = 'offline'; }
    } else {
      v.refactor.open.status = 'offline';
    }
    renderRefactorCard(v);
    setStatus('Move ' + proposal.source.name + '() to ' + baseName(proposal.target.path) + '? Check the card, then Send to agent or Cancel.');
  }

  function closeRefactorCard(v, why) {
    if (!v.refactor?.open) { return; }
    v.refactor.open = null;
    root.clearTimeout?.(v.refactor.closeTimer);
    renderRefactorCard(v);
    if (why === 'cancelled') { setStatus('Refactor cancelled. Nothing was sent.'); }
  }

  function sendRefactor(v) {
    var open = v.refactor?.open;
    if (!open || open.status === 'sent' || open.status === 'sending') { return; }
    var sink = common()?.hostRoute?.('proposeRefactor');
    var payload = JSON.parse(JSON.stringify(open.proposal));
    if (sink === 'bridge') {
      root.CodeXRHostBridge.proposeRefactor(payload);
      open.status = 'sent';
    } else if (sink === 'room') {
      if (client().sendMessage(REFACTOR_MESSAGES.propose, { proposal: payload }) === false) {
        setStatus('Not connected to the Code-XR server yet. Try again in a moment.', true);
        return;
      }
      open.status = 'sending';
    } else {
      return;
    }
    if (open.status === 'sent') { refactorSent(v); } else { renderRefactorCard(v); }
  }

  function refactorSent(v) {
    var open = v.refactor?.open;
    if (!open) { return; }
    open.status = 'sent';
    // Marked at once; the host's own marker list replaces this one when it arrives.
    refactorState.markers = refactorState.markers.filter(function (marker) {
      return !(marker.source === open.proposal.source.path && marker.name === open.proposal.source.name);
    }).concat([{ source: open.proposal.source.path, name: open.proposal.source.name, target: open.proposal.target.path }]);
    renderRefactorMarkers(v);
    renderRefactorCard(v);
    setStatus('Sent to your agent: it will ask before it edits anything.');
    root.clearTimeout?.(v.refactor.closeTimer);
    v.refactor.closeTimer = root.setTimeout?.(function () { if (v.refactor?.open === open) { closeRefactorCard(v, 'sent'); } }, REFACTOR.noticeMs);
  }

  // -- Markers ----------------------------------------------------------------

  function fileIndexOfPath(v, path) {
    for (var i = 0; i < v.files.length; i += 1) { if (v.files[i].path === path) { return i; } }
    return -1;
  }

  function floorIndexOfName(file, name) {
    var floors = file?.floors || [];
    for (var i = 0; i < floors.length; i += 1) { if (floors[i].name === name && !(floors[i].diedStep >= 0)) { return i; } }
    return -1;
  }

  /** The dashed frames of the proposals still waiting, on their target buildings, and an outline round each source floor. */
  function renderRefactorMarkers(v) {
    var T = three();
    if (!T || !v?.city || !refactorObject(v)) { return; }
    var visuals = ensureRefactorVisuals(v);
    if (!visuals) { return; }
    var wanted = refactorState.markers.slice(0, REFACTOR.markerCap);
    while (visuals.markers.length < wanted.length * 2) {
      var lines = lineBox(T, visuals.markers.length % 2 ? REFACTOR_COLORS.source : REFACTOR_COLORS.marker, true);
      track(v, lines.geometry);
      track(v, lines.material);
      lines.name = 'agentFlowRefactorMarker';
      lines.visible = false;
      refactorMesh(v, lines);
      visuals.markers.push(lines);
    }
    visuals.markers.forEach(function (lines) { lines.visible = false; });
    var shown = 0;
    wanted.forEach(function (marker, i) {
      var target = fileIndexOfPath(v, marker.target);
      if (target < 0) { return; }
      var base = v.city.getBuildingBase(target);
      frameBuilding(v, visuals.markers[i * 2], target, base.y, standingTopY(v, target), 0.02);
      shown += 1;
      var source = fileIndexOfPath(v, marker.source);
      var floor = source >= 0 ? floorIndexOfName(v.files[source], marker.name) : -1;
      var rect = floor >= 0 ? floorRect(v, source, floor) : null;
      if (rect) { frameBuilding(v, visuals.markers[i * 2 + 1], source, rect.y0, rect.y1, 0.006); }
    });
    v.refactor.markersShown = shown;
  }

  // -- Input ------------------------------------------------------------------

  function pointerKindOf(el) {
    var cursor = el?.components?.cursor?.data || el?.getAttribute?.('cursor');
    return cursor?.rayOrigin === 'mouse' ? 'mouse' : 'controller';
  }

  function canPickFloor(v, pick) {
    return !v.refactor?.open && !!common()?.hostRoute?.('proposeRefactor') && refactorSourceOk(v.files, pick.file, pick.floor);
  }

  function dropCarry(v, pick) {
    var carry = v.refactor?.carry;
    var target = carry ? carry.target : -1;
    var slot = carry ? carry.slot : null;
    endCarry(v);
    var proposal = target >= 0 ? buildRefactorProposal(v.files, pick.file, pick.floor, target, slot) : null;
    if (!proposal) {
      setStatus('Dropped on nothing: the function stays where it is.');
      return;
    }
    openRefactorCard(v, proposal, target);
  }

  function bindRefactorInput(v) {
    if (!v.buildingsEl?.addEventListener) { return; }
    v.refactor = v.refactor || {};
    var gesture = createRefactorGesture({
      canPick: function (pick) { return canPickFloor(v, pick); },
      onPickUp: function (pick, pointer) { startCarry(v, pick, pointer); },
      onDrop: function (pick) { dropCarry(v, pick); },
      onCancel: function () { endCarry(v); setStatus('Put back. Nothing was sent.'); }
    });
    v.refactor.gesture = gesture;
    var listeners = [];
    var on = function (target, type, handler) {
      if (!target?.addEventListener) { return; }
      target.addEventListener(type, handler);
      listeners.push(function () { target.removeEventListener?.(type, handler); });
    };
    var lastMouse = { x: 0, y: 0 };
    on(root, 'mousemove', function (event) {
      lastMouse = { x: event.clientX, y: event.clientY };
      gesture.move(lastMouse);
    });
    // The cursor (mouse, or a controller's trigger) presses on the buildings.
    on(v.buildingsEl, 'mousedown', function (event) {
      var intersection = event?.detail?.intersection;
      var pointerEl = event?.detail?.cursorEl || null;
      if (!intersection) { return; }
      var pick = pickFromIntersection(intersection);
      if (pick.floor < 0) { return; }
      var kind = pointerKindOf(pointerEl);
      gesture.press({ pointer: { kind: kind, el: pointerEl }, pick: pick, x: lastMouse.x, y: lastMouse.y }, now());
    });
    var release = function () {
      if (gesture.state === 'idle') { return; }
      gesture.release(null);
    };
    on(root, 'mouseup', release);
    on(v.rootEl.sceneEl, 'mouseup', release);
    // Controllers: grip grabs the floor under that controller's laser at once.
    var controllers = Array.prototype.slice.call(doc()?.querySelectorAll?.('[laser-controls]') || []);
    controllers.forEach(function (el) {
      on(el, 'gripdown', function () { v.refactor.pendingGrip = el; });
      on(el, 'gripup', function () {
        v.refactor.pendingGrip = null;
        if (gesture.pointer?.el === el) { gesture.release(null); }
      });
      on(el, 'triggerup', function () { if (gesture.pointer?.el === el) { gesture.release(null); } });
      ['bbuttondown', 'ybuttondown'].forEach(function (type) {
        on(el, type, function () { if (!gesture.cancel()) { closeRefactorCard(v, 'cancelled'); } });
      });
    });
    // Hands: a pinch on a floor grabs it, opening the pinch drops it.
    var hands = Array.prototype.slice.call(doc()?.querySelectorAll?.('[hand-tracking-controls]') || []);
    hands.forEach(function (el) {
      on(el, 'pinchstarted', function (event) {
        var local = toLocal(v, event?.detail?.position);
        if (!local || v.refactor.open) { return; }
        var pick = floorNearLocal(v, local, REFACTOR.pinchReach / worldScale(v));
        if (pick) { gesture.press({ pointer: { kind: 'hand', el: el }, pick: pick, immediate: true }, now()); }
      });
      on(el, 'pinchmoved', function (event) {
        if (gesture.pointer?.el !== el || !v.refactor.carry) { return; }
        v.refactor.carry.local = toLocal(v, event?.detail?.position);
      });
      on(el, 'pinchended', function () { if (gesture.pointer?.el === el) { gesture.release(null); } });
    });
    on(doc(), 'keydown', function (event) {
      if (event?.key !== 'Escape') { return; }
      if (gesture.cancel() || v.refactor.open) {
        closeRefactorCard(v, 'cancelled');
        event.preventDefault?.();
      }
    });
    v.unbindRefactorInput = function () {
      listeners.forEach(function (off) { off(); });
      listeners = [];
      if (gesture.state === 'carrying') { resumeLookControls(v.refactor?.carry?.lookWas); }
      gesture.cancel();
    };
  }

  /** Per frame: the hold timer, a pending grip, the carried ghost following its pointer. */
  function tickRefactor(v) {
    drawSeenCarry(v);
    // The accordion moves the floors the markers are drawn round.
    if (v.accordionMoving && refactorState.markers.length) { renderRefactorMarkers(v); }
    var r = v.refactor;
    var gesture = r?.gesture;
    if (!gesture) { return; }
    if (r.pendingGrip && gesture.state === 'idle') {
      var grip = pickUnder(v, r.pendingGrip);
      var el = r.pendingGrip;
      r.pendingGrip = null;
      if (grip && grip.floor >= 0) { gesture.press({ pointer: { kind: 'controller', el: el }, pick: grip, immediate: true }, now()); }
    }
    if (gesture.state === 'holding') {
      var pointer = gesture.pointer;
      if (pointer?.kind !== 'hand') { gesture.still(pickUnder(v, pointer?.el)); }
      gesture.tick(now());
    }
    if (gesture.state !== 'carrying' || !r.carry) { return; }
    var local = null;
    var hitFile = -1;
    if (r.carry.pointer?.kind === 'hand') {
      local = r.carry.local;
    } else {
      var hit = pickUnder(v, r.carry.pointer?.el);
      var ray = localRay(v, r.carry.pointer?.el);
      local = hit ? toLocal(v, hit.point) : (ray ? carriedPoint(ray, r.carry.reach || CITY.depth, v.city.getBuildingBase(r.carry.file).y) : r.carry.at);
      if (hit && ray && local) { r.carry.reach = Math.hypot(local.x - ray.origin.x, local.y - ray.origin.y, local.z - ray.origin.z); }
      hitFile = hit ? hit.file : -1;
    }
    updateCarry(v, r.carry, local, hitFile);
    tellCarry(v);
  }

  function faceRefactorCard(v, camera) {
    var card = v.refactor?.card;
    if (card && v.refactor.open) { faceYaw(card.wrap, camera); }
  }

  function destroyRefactor(v) {
    v.unbindRefactorInput?.();
    v.unbindRefactorInput = null;
    if (v.refactor) {
      root.clearTimeout?.(v.refactor.closeTimer);
      var visuals = v.refactor.visuals;
      if (visuals) {
        [visuals.ghost, visuals.target, visuals.source, visuals.bar].concat(visuals.markers).forEach(function (object) { object.parent?.remove(object); });
      }
      v.refactor.card?.wrap?.parentNode?.removeChild?.(v.refactor.card.wrap);
    }
    v.refactor = null;
  }

  // -- Host replies (registered once, see registerCollaboration) -----------------

  function handleRefactorPreviewResult(message) {
    var payload = message?.payload || message || {};
    var open = view?.refactor?.open;
    if (!open || payload.requestId !== open.requestId || open.status === 'sent' || open.status === 'sending') { return; }
    open.preview = payload.ok ? payload.preview : { message: String(payload.message || 'The host refused this move.') };
    open.status = 'ready';
    renderRefactorCard(view);
  }

  function handleRefactorAdded() {
    if (view?.refactor?.open?.status === 'sending') { refactorSent(view); }
  }

  function handleRefactorRefused(message) {
    var open = view?.refactor?.open;
    if (!open || open.status !== 'sending') { return; }
    var payload = message?.payload || message || {};
    open.status = 'ready';
    open.preview = { message: String(payload.message || 'The host refused this move.') };
    renderRefactorCard(view);
  }

  function applyRefactorMarkers(entity) {
    refactorState.markers = (Array.isArray(entity.items) ? entity.items : []).filter(function (item) {
      return item && typeof item.source === 'string' && typeof item.name === 'string' && typeof item.target === 'string';
    }).map(function (item) { return { source: item.source, name: item.name, target: item.target }; });
    if (view) { renderRefactorMarkers(view); }
  }

  function registerRefactorMessages(connection) {
    state.disposables.push(connection.onMessage?.(REFACTOR_MESSAGES.previewResult, handleRefactorPreviewResult));
    state.disposables.push(connection.onMessage?.(REFACTOR_MESSAGES.added, handleRefactorAdded));
    state.disposables.push(connection.onMessage?.(REFACTOR_MESSAGES.refused, handleRefactorRefused));
    connection.registerEntityRuntime?.({ entityKind: REFACTOR_MARKERS_KIND, entityId: 'main', applySharedState: applyRefactorMarkers });
  }

  /** For the harness and the acceptance scenarios: the gesture's state and what the scene shows. */
  function refactorSnapshot(v) {
    var r = v?.refactor;
    var visuals = r?.visuals;
    return {
      gesture: r?.gesture?.state || 'idle',
      carrying: r?.carry ? { file: r.carry.file, floor: r.carry.floor, target: r.carry.target, slot: r.carry.slot, hit: r.carry.hit ?? -1 } : null,
      seen: r?.seen ? { file: v.files[r.seen.file].path, over: v.files[r.seen.over]?.path || null } : null,
      ghost: !!visuals?.ghost?.visible,
      targetFrame: !!visuals?.target?.visible,
      bar: !!visuals?.bar?.visible,
      card: r?.open ? { proposal: JSON.parse(JSON.stringify(r.open.proposal)), status: r.open.status, preview: r.open.preview ? JSON.parse(JSON.stringify(r.open.preview)) : null, model: refactorCardModel(r.open.proposal, r.open.preview, r.open.status) } : null,
      markers: refactorState.markers.slice(),
      markersShown: r?.markersShown || 0,
      sink: common()?.hostRoute?.('proposeRefactor') || null
    };
  }
