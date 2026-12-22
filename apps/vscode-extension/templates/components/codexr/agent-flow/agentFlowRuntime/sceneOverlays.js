// == agentFlowRuntime.js | sceneOverlays (assembled per manifest.json; see COMPONENTS.md) ==
  // The static summaries that answer questions without playing anything
  // (research.md section 3.2): turn rings, Heat delta caps, deletion ghosts,
  // blast-radius arcs with the unread dependents, and the agent's path. Plus
  // the current-step label and the building legends (hover and pinned), both
  // floating in the legend band above the skyline (skyLayers.js). All
  // decoration: none of it carries the raycaster class.

  function buildTurnRings(v) {
    var T = three();
    var capacity = v.files.reduce(function (sum, file) { return sum + Math.max(1, file.turns.length); }, 0) || 1;
    var geometry = track(v, new T.BoxGeometry(1, 1, 1));
    var mesh = new T.InstancedMesh(geometry, track(v, new T.MeshBasicMaterial({ color: '#ffffff' })), capacity);
    mesh.count = 0;
    mesh.name = 'agentFlowTurnRings';
    // On the buildings entity, like the airfield's stations: a click on a ring
    // opens its turn's summary (#1127, turnSummary.js). Same table-local frame.
    var attach = function () { v.buildingsEl.setObject3D('turnRings', mesh); };
    if (!v.buildingsEl?.setObject3D && !v.buildingsEl?.addEventListener) { v.group.add(mesh); }
    else if (v.buildingsEl.hasLoaded || typeof v.buildingsEl.setObject3D === 'function') { attach(); }
    else { v.buildingsEl.addEventListener('loaded', attach, { once: true }); }
    v.rings = { mesh: mesh, capacity: capacity, turns: [] };
    mesh.userData.turns = v.rings.turns;
  }

  function updateTurnRings(v, cityState) {
    var rings = v.rings;
    var turnCount = Math.max(1, v.timeline.turns.length);
    var used = 0;
    if (state.toggles.rings) {
      cityState.files.forEach(function (fileState, index) {
        if (!fileState.turns.length || v.heights[index] <= 0.0005) { return; }
        var file = v.files[index];
        fileState.turns.slice().sort(function (a, b) { return a - b; }).forEach(function (turn, level) {
          if (used >= rings.capacity) { return; }
          v.matrix.makeScale(file.w * FOOTPRINT_FILL + 0.024, 0.007, file.d * FOOTPRINT_FILL + 0.024);
          v.matrix.setPosition(file.x, v.baseY[index] + 0.012 + level * 0.017, file.z);
          rings.mesh.setMatrixAt(used, v.matrix);
          rings.mesh.setColorAt(used, v.color.set(turnColor(turnOrder(v, turn), turnCount)));
          rings.turns[used] = turn;
          used += 1;
        });
      });
    }
    rings.mesh.count = used;
    rings.mesh.instanceMatrix.needsUpdate = true;
    // three caches an InstancedMesh's bounds: stale (or empty, from a first frame with none) they cull it (#465).
    rings.mesh.boundingSphere = null;
    rings.mesh.boundingBox = null;
    if (rings.mesh.instanceColor) { rings.mesh.instanceColor.needsUpdate = true; }
  }

  function turnOrder(v, turnIndex) {
    var turn = v.timeline.turns.find(function (candidate) { return candidate.index === turnIndex; });
    return turn ? turn.order : 0;
  }

  function buildDeltaCaps(v) {
    var T = three();
    var written = v.files.filter(function (file) { return file.touches.writes > 0 || file.delta; });
    var mesh = new T.InstancedMesh(
      track(v, new T.BoxGeometry(1, 1, 1)),
      track(v, new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4, metalness: 0.1, emissive: '#1f2937', emissiveIntensity: 0.4 })),
      Math.max(1, written.length)
    );
    mesh.count = 0;
    v.group.add(mesh);
    v.caps = {
      mesh: mesh,
      maxAbs: written.reduce(function (max, file) { return Math.max(max, Math.abs(file.delta?.codeLines || 0)); }, 1)
    };
  }

  function updateDeltaCaps(v, cityState) {
    var caps = v.caps;
    var used = 0;
    if (state.toggles.heat) {
      cityState.files.forEach(function (fileState, index) {
        var file = v.files[index];
        if (!(fileState.touches.writes > 0) || !file.delta || fileState.deleted || v.heights[index] <= 0.0005) { return; }
        var style = deltaCapStyle(file.delta.codeLines, caps.maxAbs);
        v.matrix.makeScale(file.w * FOOTPRINT_FILL + 0.012, style.thickness, file.d * FOOTPRINT_FILL + 0.012);
        v.matrix.setPosition(file.x, v.baseY[index] + v.heights[index] + style.thickness / 2, file.z);
        caps.mesh.setMatrixAt(used, v.matrix);
        caps.mesh.setColorAt(used, v.color.set(style.color));
        used += 1;
      });
    }
    caps.mesh.count = used;
    caps.mesh.instanceMatrix.needsUpdate = true;
    // three caches an InstancedMesh's bounds: stale (or empty, from a first frame with none) they cull it (#465).
    caps.mesh.boundingSphere = null;
    caps.mesh.boundingBox = null;
    if (caps.mesh.instanceColor) { caps.mesh.instanceColor.needsUpdate = true; }
  }

  function buildGhosts(v) {
    var T = three();
    v.ghosts = {};
    v.files.forEach(function (file, index) {
      if (!file.deleted) { return; }
      var height = Math.max(0.06, file.h);
      var box = new T.BoxGeometry(file.w * FOOTPRINT_FILL, height, file.d * FOOTPRINT_FILL);
      box.translate(0, height / 2, 0);
      var lines = new T.LineSegments(track(v, new T.EdgesGeometry(box)), track(v, new T.LineBasicMaterial({
        color: '#94a3b8', transparent: true, opacity: 0.55, depthWrite: false
      })));
      box.dispose();
      lines.position.set(file.x, v.baseY[index], file.z);
      lines.visible = false;
      v.group.add(lines);
      v.ghosts[index] = lines;
    });
  }

  var GHOST_OPACITY = 0.55;

  /**
   * The outline a deleted file leaves on its lot. Deleted by the step being
   * played, it fades in once the rubble has come down (#594); a seek shows it at once.
   */
  function updateGhosts(v, cityState) {
    var current = cityState.current;
    Object.keys(v.ghosts).forEach(function (key) {
      var lines = v.ghosts[key];
      var shown = !!cityState.files[key]?.deleted;
      var falling = shown && !lines.visible && state.motion && v.city?.rubbleIndexes?.().indexOf(Number(key)) >= 0 &&
        (current?.deletes || []).indexOf(Number(key)) >= 0;
      lines.visible = shown;
      lines.material.opacity = falling ? 0 : GHOST_OPACITY;
      if (falling) {
        addEffect(v, new (three().Group)(), 1800, function (t) {
          lines.material.opacity = GHOST_OPACITY * Math.max(0, Math.min(1, (t - 0.5) / 0.5));
        });
      }
    });
  }

  function arcPoints(from, to, lift, segments) {
    var control = { x: (from.x + to.x) / 2, y: Math.max(from.y, to.y) + lift, z: (from.z + to.z) / 2 };
    var points = [];
    for (var i = 0; i <= segments; i += 1) { points.push(bezierPoint(from, control, to, i / segments)); }
    return points;
  }

  /** Line-segment geometry for arcs, colour + alpha per arc. */
  function arcGeometry(arcs) {
    var T = three();
    var positions = [];
    var colors = [];
    var color = new T.Color();
    arcs.forEach(function (arc) {
      color.set(arc.color);
      for (var i = 0; i < arc.points.length - 1; i += 1) {
        [arc.points[i], arc.points[i + 1]].forEach(function (point, end) {
          positions.push(point.x, point.y, point.z);
          var fade = arc.fadeEnds ? 0.35 + 0.65 * Math.sin(Math.PI * ((i + end) / (arc.points.length - 1))) : 1;
          colors.push(color.r, color.g, color.b, arc.alpha * fade);
        });
      }
    });
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 4));
    return geometry;
  }

  function replaceArcLines(v, key, arcs) {
    var T = three();
    if (v[key]) {
      v.group.remove(v[key]);
      v[key].geometry.dispose();
      v[key].material.dispose();
      v[key] = null;
    }
    if (!arcs.length) { return; }
    v[key] = new T.LineSegments(arcGeometry(arcs), new T.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    v[key].frustumCulled = false;
    v.group.add(v[key]);
  }

  var BLAST_TUBE_LIMIT = 160;

  /** Thick arcs (tubes): a 1 px line is unreadable at table distance. */
  function replaceArcTubes(v, key, arcs, radius) {
    var T = three();
    if (v[key]) {
      v.group.remove(v[key]);
      v[key].children.forEach(function (mesh) { mesh.geometry.dispose(); mesh.material.dispose(); });
      v[key] = null;
    }
    if (!arcs.length) { return; }
    var group = new T.Group();
    arcs.slice(0, BLAST_TUBE_LIMIT).forEach(function (arc) {
      var curve = new T.CatmullRomCurve3(arc.points.map(function (point) { return new T.Vector3(point.x, point.y, point.z); }));
      var mesh = new T.Mesh(
        new T.TubeGeometry(curve, Math.max(8, arc.points.length), radius, 6, false),
        new T.MeshBasicMaterial({ color: arc.color, transparent: true, opacity: arc.alpha, depthWrite: false })
      );
      mesh.frustumCulled = false;
      group.add(mesh);
    });
    v[key] = group;
    v.group.add(group);
  }

  function updateBlastRadius(v, cityState) {
    var arcs = [];
    var unread = [];
    if (state.toggles.blast) {
      var unreadSet = unreadDependentSet(v, cityState);
      v.dataset.blastRadius.forEach(function (entry) {
        if (!(cityState.files[entry.file]?.touches.writes > 0)) { return; }
        var from = roofPoint(v, entry.file);
        entry.dependents.forEach(function (dependent) {
          var to = roofPoint(v, dependent);
          var distance = Math.hypot(to.x - from.x, to.z - from.z);
          arcs.push({
            points: arcPoints(from, to, 0.18 + distance * 0.35, 28),
            color: unreadSet[dependent] ? COLORS.unread : '#fdba74',
            alpha: unreadSet[dependent] ? 0.95 : 0.7
          });
        });
      });
      unread = Object.keys(unreadSet).map(Number);
    }
    replaceArcTubes(v, 'blastLines', arcs, 0.009);
    updateUnreadHalos(v, unread);
  }

  /** Unread dependents wear amber hazard tape (drawn by the city, see syncSite); this keeps the count. */
  function updateUnreadHalos(v, unread) {
    v.unreadCount = unread.length;
  }

  /** The agent's path as faint arcs, brighter for moves it made more often. */
  function updateAgentPath(v, cityState) {
    var atEnd = cityState.stepIndex >= v.timeline.count - 1;
    // Blast radius owns the sky while it is on: two families of arcs at once
    // read as noise.
    var show = state.toggles.trail && !state.toggles.blast && atEnd && v.timeline.count > 0 && !state.playback?.getState().playing;
    if (!show) {
      replaceArcLines(v, 'pathLines', []);
      return;
    }
    if (v.pathLines) { return; }
    var maxCount = v.dataset.transitions.reduce(function (max, move) { return Math.max(max, Number(move.count) || 1); }, 1);
    var arcs = v.dataset.transitions.filter(function (move) { return move.from !== move.to; }).map(function (move) {
      var from = roofPoint(v, move.from);
      var to = roofPoint(v, move.to);
      var weight = (Number(move.count) || 1) / maxCount;
      return {
        points: arcPoints(from, to, 0.1 + Math.hypot(to.x - from.x, to.z - from.z) * 0.2, 22),
        color: mixHex('#7dd3fc', COLORS.probe, weight),
        alpha: 0.28 + weight * 0.55,
        fadeEnds: true
      };
    });
    replaceArcLines(v, 'pathLines', arcs);
  }

  // -- Floating label over the current building --------------------------------
  // It floats in the legend band (skyLayers.js), above every roof, with a
  // leader line down to what the step works on.

  var LABEL = { width: 1.0, height: 0.2 };

  function buildFloatingLabel(v) {
    var label = entity('a-entity', { visible: 'false', 'data-codexr-role': 'agent-flow current-step-label' });
    var backing = entity('a-plane', { width: LABEL.width, height: LABEL.height, material: 'color: #0b1220; opacity: 0.86; transparent: true; shader: flat' });
    var accent = entity('a-plane', { position: '-0.49 0 0.001', width: 0.02, height: LABEL.height, material: 'color: ' + COLORS.read + '; shader: flat' });
    var title = text('', '-0.45 0.042 0.002', 0.95, '#f8fafc', 'left', 30);
    var verb = text('', '-0.45 -0.048 0.002', 0.85, COLORS.read, 'left', 34);
    label.appendChild(backing);
    label.appendChild(accent);
    label.appendChild(title);
    label.appendChild(verb);
    v.rootEl.appendChild(label);
    v.label = { el: label, backing: backing, accent: accent, title: title, verb: verb, anchor: null, target: null, color: COLORS.read, leader: createLeader(v, 'current-step-label') };
  }

  /** How many sub-agents the step's worker monitors on the fly at the playhead (0: none). */
  function watchedSubagents(v, cityState, actor) {
    var at = Number.isInteger(cityState?.stepIndex) ? cityState.stepIndex : -1;
    if (at < 0 || !v.timeline) { return 0; }
    var infos = workersAt(v.timeline, at);
    var mine = infos.find(function (info) { return info.actor === actor; });
    if (!mine || !mine.monitoring) { return 0; }
    return infos.filter(function (info) { return info.parent === actor && (info.present || info.docked); }).length;
  }

  function updateFloatingLabel(v, cityState) {
    var step = cityState.current;
    var label = v.label;
    if (!step) {
      setNodeVisible(label.el, false);
      label.anchor = null;
      label.target = null;
      label.file = -1;
      layoutLegends(v);
      return;
    }
    var color = kindColor(step.kind, step.failed);
    var title;
    var target;
    if (step.target.type === 'console') {
      title = compact(step.command || step.title, 34);
      target = { x: CONSOLE_PILLAR.x, y: CONSOLE_PILLAR.height, z: CONSOLE_PILLAR.z };
    } else if (step.target.type === 'none') {
      title = compact(step.title, 34);
      var rest = workerRest(v, step.actor) || { x: 0, y: 0.3, z: 0 };
      // The worker is the subject: no leader, the label just floats over it.
      target = { x: rest.x, y: null, z: rest.z };
    } else {
      var primary = step.target.type === 'file' ? step.target.primary : step.target.files[0];
      title = step.target.type === 'files' ? compact(step.title, 34) : compact(v.files[primary]?.name || step.title, 34);
      target = step.target.type === 'files' ? centroidOf(v, step.target.files) : roofPoint(v, primary);
      if (step.target.type === 'files') { target = { x: target.x, y: null, z: target.z }; } else { target.y = leaderEndY(v, primary, -1); }
    }
    // The building the leader lands on: layoutLegends follows it as it opens (#1137).
    label.file = step.target.type === 'file' ? step.target.primary : -1;
    setText(label.title, title);
    var watching = watchedSubagents(v, cityState, step.actor);
    var verb = stepVerb(step, v.files[step.files[0]]);
    // Working on while its sub-agents are out (#544): the label says so, not only the tower card.
    if (watching > 0) { verb += '  -  monitoring ' + watching + (watching === 1 ? ' sub-agent' : ' sub-agents') + ' on the fly'; }
    setText(label.verb, verb, color);
    label.accent.setAttribute('material', 'color', color);
    label.color = color;
    label.target = target;
    setNodeVisible(label.el, true);
    layoutLegends(v);
  }

  function faceYaw(el, camera) {
    if (!el?.object3D || !camera?.getWorldPosition) { return; }
    var T = three();
    var target = camera.getWorldPosition(v3(T));
    var parent = el.object3D.parent;
    if (parent) {
      parent.updateWorldMatrix(true, false);
      parent.worldToLocal(target);
    }
    el.object3D.rotation.set(0, Math.atan2(target.x - el.object3D.position.x, target.z - el.object3D.position.z), 0);
  }

  var scratchVector = null;
  function v3(T) {
    scratchVector = scratchVector || new T.Vector3();
    return scratchVector.set(0, 0, 0);
  }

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
        { label: 'Searches', value: String(touches.searches) },
        { label: 'Functions', value: floors },
        { label: 'Turns', value: fileState?.turns.length ? fileState.turns.map(function (t) { return 'T' + (t + 1); }).join(' ') : '-' },
        { label: 'Dependents', value: file.dependents < 0 ? '?' : String(file.dependents) },
        { label: 'Scope', value: fileState?.deleted ? 'deleted' : (v.outside[fileIndex] ? 'outside' : (file.created ? (fileState && !fileState.visible ? 'not yet' : 'created') : 'analysed')) }
      ]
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
    if (pinned && canOpenInEditor()) {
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

  function canOpenInEditor() {
    if (typeof root.CodeXRHostBridge?.openInEditor === 'function') { return true; }
    var host = String(root.location?.hostname || '');
    var local = host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
    var connection = client();
    return local && typeof connection?.sendMessage === 'function' && !connection.isOfflineExport?.();
  }

  function openInEditor(request) {
    var hostBridge = root.CodeXRHostBridge;
    if (typeof hostBridge?.openInEditor === 'function') { hostBridge.openInEditor(request); return; }
    client()?.sendMessage?.('open-in-editor', request);
  }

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
        if (card.editorButton.target) { openInEditor(card.editorButton.target); }
      });
      card.root.appendChild(el);
      card.editorButton = { el: el, target: null };
    }
    var button = card.editorButton;
    button.target = target || null;
    if (target) {
      // On the card's own (dynamic) bottom edge, in the footer it reserved.
      button.el.setAttribute('position', '0 ' + (-(card.height / 2) + 0.17).toFixed(3) + ' 0.02');
      button.el.setAttribute('class', RAYCAST_CLASS + ' codexr-agent-flow-button');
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

  /** A legend on a building or on a station of the airfield ('hangar', 'tower'). */
  function legendShown(legend) {
    return !!legend && (legend.file >= 0 || !!legend.station);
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
    if (floorIndex >= 0) {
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

  // -- Readable labels (#611) ---------------------------------------------------
  // Every floating text of the mode (step label, legends, UFO name tags,
  // planet plates) goes through one shared placer (CodeXRCommonRuntime):
  // its own layout gives the home spot, and the placer moves it to a nearby
  // spot whenever a building, a UFO, a planet or another label covers it from
  // where the viewer stands. Lower priority keeps its spot first.

  // A UFO's name tag goes before the planet plates: it is nearer and stays
  // beside its saucer (near candidates only); a far plate steps out instead.
  var LABEL_PRIORITY = { risk: 9, pinned: 10, hover: 11, step: 12, summary: 13, ufoTag: 20, planetPlate: 30 };

  /** The view's placer (null without the common runtime: labels stay at home). */
  function labelPlacer(v) {
    if (!v) { return null; }
    if (v.placer !== undefined) { return v.placer; }
    var common = root.CodeXRCommonRuntime;
    v.placer = common?.createLabelPlacer ? common.createLabelPlacer({
      camera: function () { return v.rootEl?.sceneEl?.camera; },
      // The whole mode: city, UFOs, planets, airfield (labels are skipped by the placer).
      occluders: function () { return v.rootEl?.object3D ? [v.rootEl.object3D] : []; }
    }) : null;
    return v.placer;
  }

  /**
   * Puts a label at `home` (its parent's coordinates) through the placer,
   * registering it on first use. spec: { width, height, pivot, priority,
   * allowBelow, onPlace }. Without a placer it sits at home, as before.
   */
  function placeLabel(v, id, el, spec, home) {
    if (!el || !home) { return; }
    var placer = labelPlacer(v);
    if (!placer || !el.object3D) {
      el.setAttribute('position', home.x + ' ' + home.y + ' ' + home.z);
      spec.onPlace?.(home);
      return;
    }
    // A label whose candidates change (a card moving from a planet to a building) registers again; add keeps its spot.
    var candidates = spec.candidates || null;
    if (!placer.has(id) || (placer.candidatesOf ? placer.candidatesOf(id) : candidates) !== candidates) {
      placer.add(id, Object.assign({ el: el }, spec));
    } else {
      placer.setSize(id, spec.width, spec.height);
    }
    placer.setHome(id, home);
    // What hangs off the label (a leader to a roof that grew) follows even when it did not move.
    spec.onPlace?.(placer.positionOf(id) || home);
  }

  function forgetLabel(v, id) { v?.placer?.remove(id); }

  // -- Object legends (#1140): the shared rules of CodeXRCommonRuntime --------
  // A building's card used to float in the legend band over the whole
  // skyline: far from a short building, and the pointer moving up to it
  // crossed the city behind, so the card jumped back or closed as the viewer
  // reached for it. It now sits over its own roof, steps aside only by about
  // its size, and holds while the pointer is on it (pointerOnLegend).

  function objectLegendHome(top) {
    var common = root.CodeXRCommonRuntime;
    return common?.objectLegendHome ? common.objectLegendHome(top) : (top ? { x: top.x, y: top.y + 0.05, z: top.z } : null);
  }

  function objectLegendCandidates() { return root.CodeXRCommonRuntime?.OBJECT_LEGEND?.candidates || 'near'; }

  /** The top a legend stands on: the roof as it stands now (the opened accordion's top), or the station's anchor. */
  function legendRoof(v, legend, target) {
    if (legend.station || !target) { return target; }
    return { x: target.x, y: leaderEndY(v, legend.file, -1), z: target.z };
  }

  var LEGEND_LABEL_IDS = ['legend:hover', 'legend:pinned'];

  /**
   * The raycaster component of an enabled pointer (mouse, gaze, controller)
   * whose ray crosses a shown building card, or null. The card is drawn over
   * the city, so it takes the pointer before any building, even one standing
   * in front of it: what the viewer sees on top is what the pointer is on.
   */
  function legendPointer(v) {
    var placer = v?.placer;
    if (!placer?.labelOnRay) { return null; }
    var els = raycasterEls(v);
    for (var i = 0; i < els.length; i += 1) {
      var caster = els[i].components?.raycaster;
      var ray = caster && caster.data?.enabled !== false ? caster.raycaster?.ray : null;
      if (ray && placer.labelOnRay(ray.origin, ray.direction, LEGEND_LABEL_IDS)) { return caster; }
    }
    return null;
  }

  function pointerOnLegend(v) { return !!legendPointer(v); }

  /** The "Open in editor" buttons of the shown building cards that have one. */
  function legendEditorButtons(v) {
    var buttons = [];
    ['pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      if (!legendShown(legend)) { return; }
      [legend.building, legend.floor].forEach(function (card) {
        if (card?.editorButton?.target) { buttons.push(card.editorButton); }
      });
    });
    return buttons;
  }

  /**
   * A click the cursor delivered to the city while its ray was on a card: a
   * building in front of the card is nearer, so the cursor hands it the
   * click, but the card is drawn over it. The button under the ray (if any)
   * takes it; anywhere else on the card the click does nothing.
   */
  function clickOnLegend(v, caster) {
    var common = root.CodeXRCommonRuntime;
    var buttons = legendEditorButtons(v);
    var el = common?.buttonOnRay && buttons.length
      ? common.buttonOnRay(caster.raycaster, buttons.map(function (button) { return button.el; }))
      : null;
    var button = el ? buttons.find(function (candidate) { return candidate.el === el; }) : null;
    if (button?.target) { openInEditor(button.target); }
    return button || null;
  }

  /**
   * Places the step label in the band above the skyline and anchors each
   * building legend right over its own roof (#1140; the risky-edit card
   * keeps the band). In the band, one item that would overlap an earlier one
   * slides sideways (across the viewer's line of sight) rather than climbing
   * on top of it; it only stacks when no side is free. Building legends do
   * not slide: two that meet are parted by the shared placer.
   */
  function layoutLegends(v) {
    if (!v?.rootEl) { return; }
    var base = legendAltitude(v);
    var right = viewerRight(v);
    v.legendRight = right;
    var placed = [];
    // Apart means apart as the viewer sees them: across the line of sight. Two
    // cards at different depths (a planet's at the back of the sky, a
    // building's at the front) still cover each other when they line up (#604).
    function clashes(x, z, y, halfWidth, height) {
      return placed.some(function (other) {
        var across = Math.abs((x - other.x) * right.x + (z - other.z) * right.z);
        var apart = across >= halfWidth + other.halfWidth + 0.04;
        var overlapY = y < other.y + other.height + LEGEND.gap && other.y < y + height + LEGEND.gap;
        return !apart && overlapY;
      });
    }
    function place(x, z, halfWidth, height) {
      var widest = placed.reduce(function (max, other) { return Math.max(max, other.halfWidth); }, 0);
      var step = halfWidth + widest + 0.06;
      var slots = [0, 1, -1, 2, -2];
      for (var k = 0; k < slots.length; k += 1) {
        var sx = x + right.x * step * slots[k];
        var sz = z + right.z * step * slots[k];
        if (!clashes(sx, sz, base, halfWidth, height)) {
          placed.push({ x: sx, z: sz, halfWidth: halfWidth, y: base, height: height });
          return { x: sx, y: base, z: sz };
        }
      }
      var y = base;
      while (clashes(x, z, y, halfWidth, height)) {
        y = Math.max.apply(null, placed.map(function (other) { return other.y + other.height; })) + LEGEND.gap;
      }
      placed.push({ x: x, z: z, halfWidth: halfWidth, y: y, height: height });
      return { x: x, y: y, z: z };
    }
    var label = v.label;
    // The step's building may be opening or folding (the accordion): its roof moves.
    if (label && label.target && label.file >= 0 && label.target.y !== null && v.files?.[label.file]) {
      label.target.y = leaderEndY(v, label.file, -1);
    }
    if (label && label.target) {
      var spot = place(label.target.x, label.target.z, LABEL.width / 2, LABEL.height);
      label.anchor = { x: spot.x, y: spot.y + LABEL.height / 2, z: spot.z };
      placeLabel(v, 'step-label', label.el, {
        width: LABEL.width, height: LABEL.height, priority: LABEL_PRIORITY.step,
        // The leader leaves the label's bottom edge wherever the placer put it.
        onPlace: function (at) {
          var target = v.label?.target;
          setLeader(v.label?.leader, !target || target.y === null ? null : { x: at.x, y: at.y - LABEL.height / 2, z: at.z }, target, v.label?.color);
        }
      }, label.anchor);
    } else if (label) {
      setLeader(label.leader, null);
    }
    ['risk', 'pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      if (!legendShown(legend)) { return; }
      // A planet's card stands right over its name plate, out of the legend band:
      // down in the band it sat in front of the other planets (#604).
      var over = isPlanetStation(legend.station) ? planetCardSpot(v, legend.station) : null;
      var target = over ? null : (legend.station ? stationAnchor(v, legend.station) : legendTarget(v, legend.file, legend.floorIndex));
      // A building's (or station's) card is anchored right over its own roof,
      // as every object legend is (#1140): nothing in its home depends on
      // where the viewer stands, so moving the camera never moves it; the
      // shared placer alone steps it aside when something covers it. The
      // risky-edit card keeps its slot in the band.
      var home = over || role === 'risk' ? null : objectLegendHome(legendRoof(v, legend, target));
      var at = over || home || place(target.x, target.z, (legend.width || LEGEND.width * LEGEND.scale) / 2, legend.height);
      legend.leaderTarget = target;
      placeLabel(v, 'legend:' + role, legend.wrap, {
        width: legend.width || LEGEND.width * LEGEND.scale, height: legend.height || 0.2,
        pivot: { x: 0.5, y: 0 }, priority: LABEL_PRIORITY[role],
        candidates: home ? objectLegendCandidates() : null,
        // Drawn over the city: no building covers it, only another label moves it (#1140).
        overScene: !!home && root.CodeXRCommonRuntime?.OBJECT_LEGEND?.overScene !== false,
        onPlace: function (spot) {
          var shown = v.legends?.[role];
          if (!shown) { return; }
          setLeader(shown.leader, shown.leaderTarget ? leaderStart(spot, shown.height, shown.leaderTarget) : null, shown.leaderTarget, shown.color);
        }
      }, at);
    });
  }

  /**
   * Where a card's leader leaves it: its bottom edge, or its top edge when
   * the target is above the card (a planet in the sky), so the line never
   * crosses the card's text (#604).
   */
  function leaderStart(at, height, target) {
    var top = at.y + (height || 0);
    return target && target.y > top ? { x: at.x, y: top, z: at.z } : at;
  }

  /** Relayout when the viewer walks round the table far enough to change "sideways". */
  function followViewer(v) {
    if (!v?.legendRight || !(v.label?.target || legendShown(v.legends?.risk) || legendShown(v.legends?.pinned) || legendShown(v.legends?.hover))) { return; }
    var now = viewerRight(v);
    if (now.x * v.legendRight.x + now.z * v.legendRight.z < 0.985) { layoutLegends(v); }
  }

  function samePick(pin, fileIndex, station) {
    return !!pin && (station ? pin.station === station : (!pin.station && pin.file === fileIndex));
  }

  /**
   * Hover (showTooltip keeps its name: the harness drives it). `station`
   * ('hangar' or 'tower') points an airfield station instead of a building.
   */
  function showTooltip(v, fileIndex, floorIndex, station) {
    var floor = Number.isInteger(floorIndex) ? floorIndex : -1;
    var pointed = station || null;
    if (v.hoverFile === fileIndex && v.hoverFloor === floor && (v.hoverStation || null) === pointed) { return; }
    v.hoverFile = pointed ? -1 : fileIndex;
    v.hoverFloor = pointed ? -1 : floor;
    v.hoverStation = pointed;
    // The pinned building (or station) already has its card: no second one over it.
    if (samePick(v.pin, fileIndex, pointed)) {
      showLegend(v, 'hover', -1, -1);
    } else {
      showLegend(v, 'hover', v.hoverFile, floor, pointed);
    }
    layoutLegends(v);
  }

  /** Click: pin a building's (or station's) legend, or unpin it when it is the pinned one. */
  function togglePin(v, fileIndex, floorIndex, station) {
    if (!v) { return null; }
    var pointed = station || null;
    if (!pointed && (!Number.isInteger(fileIndex) || fileIndex < 0 || !v.files[fileIndex])) { return null; }
    var floor = Number.isInteger(floorIndex) && !pointed ? floorIndex : -1;
    if (samePick(v.pin, fileIndex, pointed)) { return setPin(v, null); }
    return setPin(v, pointed ? { file: -1, floor: -1, station: pointed } : { file: fileIndex, floor: floor });
  }

  /** The one legend kept open: { file, floor, station }, or null for none. */
  function setPin(v, pin) {
    if (!pin && !v.pin) { return null; }
    v.pin = pin;
    if (pin) {
      showLegend(v, 'pinned', pin.file, pin.floor, pin.station);
    } else {
      showLegend(v, 'pinned', -1, -1);
    }
    // The pointer may be on it: a pinned building has no second card, an unpinned one gets its hover card back.
    if (samePick(pin, v.hoverFile, v.hoverStation || null)) {
      showLegend(v, 'hover', -1, -1);
    } else {
      showLegend(v, 'hover', v.hoverFile, v.hoverFloor, v.hoverStation);
    }
    layoutLegends(v);
    return v.pin;
  }

  /** The values at the new playhead, the cards where they were. */
  function refreshLegends(v) {
    ['pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      if (legendShown(legend)) { fillLegend(legend, legendCards(v, legend, role === 'pinned')); }
    });
    layoutLegends(v);
  }

  function faceLegends(v, camera) {
    ['risk', 'pinned', 'hover'].forEach(function (role) {
      var legend = v.legends?.[role];
      if (legendShown(legend)) {
        faceYaw(legend.wrap, camera);
        drawLegendOverScene(legend);
      }
    });
  }

  function legendLeaders(v) {
    return [v.label?.leader].concat(['risk', 'pinned', 'hover'].map(function (role) { return v.legends?.[role]?.leader; }))
      .filter(Boolean);
  }

  /** Tracks every leader line the view drew, so disposeTracked frees them (see trackLeaderLine). */
  function trackLeaderLines(v) { legendLeaders(v).forEach(trackLeaderLine); }

  function legendNodes(v) {
    var nodes = [];
    ['risk', 'pinned', 'hover'].forEach(function (role) {
      var wrap = v.legends?.[role]?.wrap;
      if (wrap) { nodes.push(wrap); }
    });
    legendLeaders(v).forEach(function (leader) { nodes.push(leader.line, leader.marker); });
    return nodes;
  }

  /** The building (and floor), or the airfield station, under a pointer intersection: { file, floor, station }. */
  function pickFromIntersection(intersection) {
    var station = intersection?.object?.userData?.station || null;
    // A turn ring: no building, the turn it stands for (#1127).
    if (intersection?.object?.name === 'agentFlowTurnRings') {
      var ringTurn = intersection.object.userData?.turns?.[intersection.instanceId];
      return { file: -1, floor: -1, station: null, turn: Number.isInteger(ringTurn) ? ringTurn : -1 };
    }
    if (station) { return { file: -1, floor: -1, station: station }; }
    return { file: fileFromIntersection(intersection), floor: floorFromIntersection(intersection)?.floor ?? -1, station: null };
  }

  /** Clicks on the buildings entity pin; one listener per view, removed with it. */
  function bindLegendClicks(v) {
    if (!v.buildingsEl?.addEventListener) { return; }
    var handler = function (event) {
      // A floor just picked up or dropped (handsRefactor.js): the cursor's click is part of that gesture.
      if (refactorSwallowsClick(v)) { event?.stopPropagation?.(); return; }
      // A click on a card is not a click on the building behind (or in front of) it (#1140);
      // on its button, it is the button's.
      var onCard = legendPointer(v);
      if (onCard) { event?.stopPropagation?.(); clickOnLegend(v, onCard); return; }
      var pick = event?.detail?.intersection ? pickFromIntersection(event.detail.intersection) : { file: v.hoverFile, floor: v.hoverFloor, station: v.hoverStation };
      if (pick.turn >= 0) {
        event.stopPropagation?.();
        toggleTurnSummaryByPerson(v, pick.turn);
        return;
      }
      if (pick.file < 0 && !pick.station) { return; }
      event.stopPropagation?.();
      togglePinByPerson(v, pick.file, pick.floor, pick.station);
    };
    v.buildingsEl.addEventListener('click', handler);
    v.unbindLegendClicks = function () { v.buildingsEl?.removeEventListener?.('click', handler); };
  }

  /**
   * The entities carrying a raycaster, queried again only after the document
   * changed (pollHover runs every 90 ms; a selector walk over the whole scene
   * each time was garbage). Without MutationObserver: queried every poll.
   */
  function raycasterEls(v) {
    var d = doc();
    if (v.raycasterEls) { return v.raycasterEls; }
    var found = d?.querySelectorAll ? d.querySelectorAll('[raycaster]') : [];
    var Observer = root.MutationObserver;
    if (!Observer || !d?.documentElement) { return found; }
    if (!v.raycasterObserver) {
      v.raycasterObserver = new Observer(function () { v.raycasterEls = null; });
      v.raycasterObserver.observe(d.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['raycaster'] });
    }
    v.raycasterEls = found;
    return found;
  }

  /** Polls the active pointer: instanced buildings emit no per-instance mouseenter. */
  function pollHover(v, timeMs) {
    if (!v.buildingsEl || timeMs - (v.lastHoverPoll || 0) < 90) { return; }
    v.lastHoverPoll = timeMs;
    var hovered = -1;
    var hoveredFloor = -1;
    var hoveredStation = null;
    var hoveredTurn = -1;
    raycasterEls(v).forEach(function (el) {
      var caster = el.components?.raycaster;
      // The turn chips under the timeline (#1127): mouse cursor or controller ray.
      if (hoveredTurn < 0 && caster && caster.data?.enabled !== false) { hoveredTurn = turnChipUnder(v, caster); }
    });
    setTurnChipHover(v, hoveredTurn);
    // The pointer went from the building up to its card: the card stays (#1140).
    if (legendShown(v.legends?.hover) || legendShown(v.legends?.pinned)) {
      if (pointerOnLegend(v)) { return; }
    }
    raycasterEls(v).forEach(function (el) {
      var raycaster = el.components?.raycaster;
      if (hovered >= 0 || hoveredStation || !raycaster || raycaster.data?.enabled === false) { return; }
      var pick = pickFromIntersection(raycaster.getIntersection?.(v.buildingsEl));
      hovered = pick.file;
      hoveredFloor = pick.floor;
      hoveredStation = pick.station;
    });
    showTooltip(v, hovered, hoveredFloor, hoveredStation);
  }
