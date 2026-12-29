// == agentFlowRuntime.js | sceneOverlays (assembled per manifest.json; see COMPONENTS.md) ==
  // The static summaries that answer questions without playing anything
  // (research.md section 3.2): turn rings, Heat delta caps, deletion ghosts,
  // blast-radius arcs with the unread dependents, and the agent's path. Plus
  // the current-step label, floating in the legend band above the skyline
  // (skyLayers.js), as the building legends do (legendCards.js,
  // legendLayout.js). All decoration: none of it carries the raycaster class.

  function ringCount(v) { return v.files.reduce(function (sum, file) { return sum + Math.max(1, file.turns.length); }, 0) || 1; }

  /** A long live session puts more rings on the city than there was room for. */
  function refreshTurnRings(v) {
    if (ringCount(v) <= v.rings.capacity) { return; }
    var mesh = v.rings.mesh;
    if (v.buildingsEl?.getObject3D?.('turnRings') === mesh) { v.buildingsEl.removeObject3D('turnRings'); }
    mesh.parent?.remove(mesh);
    releaseObject(v, mesh);
    buildTurnRings(v);
  }

  function buildTurnRings(v) {
    var T = three();
    var capacity = ringCount(v) + v.files.length;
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

  var RING_SPACING = 0.017;

  /** Many turns share the building's height (never less than ten rings' room): stacked without end they made a tower over it. */
  function ringSpacing(height, count) {
    return Math.min(RING_SPACING, Math.max(height, RING_SPACING * 10) / count);
  }

  function updateTurnRings(v, cityState) {
    var rings = v.rings;
    var turnCount = Math.max(1, v.timeline.turns.length);
    var used = 0;
    if (state.toggles.rings && !placesOf(v)) {
      cityState.files.forEach(function (fileState, index) {
        if (!fileState.turns.length || v.heights[index] <= 0.0005) { return; }
        var file = v.files[index];
        var spacing = ringSpacing(fileState.height, fileState.turns.length);
        var thickness = Math.min(0.007, spacing * 0.6);
        fileState.turns.slice().sort(function (a, b) { return a - b; }).forEach(function (turn, level) {
          if (used >= rings.capacity) { return; }
          v.matrix.makeScale(file.w * FOOTPRINT_FILL + 0.024, thickness, file.d * FOOTPRINT_FILL + 0.024);
          v.matrix.setPosition(file.x, v.baseY[index] + 0.012 + level * spacing, file.z);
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

  /** Files edited or removed since the view was built (a live session) get their cap and their outline too. */
  function refreshFileMarks(v) {
    var written = capFiles(v);
    if (written.length > v.caps.capacity) {
      v.group.remove(v.caps.mesh);
      releaseObject(v, v.caps.mesh);
      buildDeltaCaps(v);
    }
    v.caps.maxAbs = largestDelta(written);
    v.files.forEach(function (file, index) {
      var ghost = v.ghosts[index];
      if (file.deleted && !ghost) { buildGhost(v, file, index); }
      if (!file.deleted && ghost) {
        v.group.remove(ghost);
        releaseObject(v, ghost);
        delete v.ghosts[index];
      }
    });
  }

  function capFiles(v) { return v.files.filter(function (file) { return file.touches.writes > 0 || file.delta; }); }

  function largestDelta(files) {
    return files.reduce(function (max, file) { return Math.max(max, Math.abs(file.delta?.codeLines || 0)); }, 1);
  }

  function buildDeltaCaps(v) {
    var T = three();
    var written = capFiles(v);
    // Room to grow: a live session edits more files.
    var capacity = Math.min(v.files.length, written.length * 2 + 16) || 1;
    var mesh = new T.InstancedMesh(
      track(v, new T.BoxGeometry(1, 1, 1)),
      track(v, new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4, metalness: 0.1, emissive: '#1f2937', emissiveIntensity: 0.4 })),
      capacity
    );
    mesh.count = 0;
    v.group.add(mesh);
    v.caps = {
      mesh: mesh,
      capacity: capacity,
      maxAbs: largestDelta(written)
    };
  }

  function updateDeltaCaps(v, cityState) {
    var caps = v.caps;
    var used = 0;
    if (state.toggles.heat && !placesOf(v)) {
      cityState.files.forEach(function (fileState, index) {
        var file = v.files[index];
        if (!(fileState.touches.writes > 0) || !file.delta || fileState.deleted || v.heights[index] <= 0.0005) { return; }
        var style = deltaCapStyle(file.delta.codeLines, caps.maxAbs);
        var top = v.city.getTopFootprint(index);
        v.matrix.makeScale(top.w + 0.012, style.thickness, top.d + 0.012);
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
    v.ghosts = {};
    v.files.forEach(function (file, index) { if (file.deleted) { buildGhost(v, file, index); } });
  }

  function buildGhost(v, file, index) {
    var T = three();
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
      var shown = !!cityState.files[key]?.deleted && !placesOf(v);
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
    if (state.toggles.blast && !placesOf(v)) {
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
    var show = state.toggles.trail && !placesOf(v) && !state.toggles.blast && atEnd && v.timeline.count > 0 && !state.playback?.getState().playing;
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
