// == agentFlowRuntime.js | airfield (assembled per manifest.json; see COMPONENTS.md) ==
  // The sub-agents' airfield in the front-left corner (story #453): the test
  // tower doubles as the control tower, and a hangar stands beside it. When
  // the main agent delegates it docks on top of the tower and coordinates
  // (radar ring, `control` outfit); each sub-agent waits in its hangar bay,
  // takes off from its pad on its first step, flies its work and lands back
  // in its bay when it is done. A dashed radio link joins every sub-agent out
  // to the agent that sent it, and each of its steps sends a packet home.
  // Doors, bay lights and the radar are recomputed from the playhead
  // (syncAirfield), so seeking is exact; flights and packets are transient.

  var AIRFIELD_SEGMENTS = 28;
  var LINK_POINTS = 24;
  var BAY_COLORS = { idle: '#334155', ready: '#fbbf24', out: '#38bdf8', failed: '#ef4444' };

  /** Hangar footprint for the session's bays: { x, z (centre), width, length, height, bays }. */
  function hangarShape(v) {
    var bays = Math.max(1, v.timeline?.hangar?.bays || 0);
    var width = bays * HANGAR.bayWidth + 2 * HANGAR.margin;
    return { x: HANGAR.x, z: HANGAR.frontZ - width / 2, width: width, length: HANGAR.length, height: HANGAR.height, bays: bays };
  }

  /** Centre z of a bay (bays side by side across the mouth). */
  function bayZ(shape, bay) {
    return shape.z + (bay - (shape.bays - 1) / 2) * HANGAR.bayWidth;
  }

  function slotOf(v, actorIndex) {
    return v.timeline?.hangar?.slots?.[actorIndex] || { bay: 0, row: 0 };
  }

  /** Where a sub-agent waits inside the hangar (rows queue deeper inside). */
  function baySpot(v, actorIndex) {
    var shape = hangarShape(v);
    var slot = slotOf(v, actorIndex);
    var x = shape.x + shape.length * 0.12 - slot.row * 0.09;
    return { x: Math.max(shape.x - shape.length / 2 + 0.05, x), y: 0.022, z: bayZ(shape, slot.bay), ground: null, bay: true };
  }

  /** Its launch pad on the apron in front of its bay. */
  function padSpot(v, actorIndex) {
    var shape = hangarShape(v);
    var slot = slotOf(v, actorIndex);
    return { x: shape.x + shape.length / 2 + HANGAR.apron * 0.5, y: 0.024, z: bayZ(shape, slot.bay), ground: null };
  }

  /** The main agent's dock on top of the control tower. */
  function towerDock() {
    return { x: CONSOLE_PILLAR.x, y: CONSOLE_PILLAR.height + 0.1, z: CONSOLE_PILLAR.z, ground: null, dock: true };
  }

  function halfArchPoints(shape, x, from, to) {
    var points = [];
    for (var i = 0; i <= AIRFIELD_SEGMENTS; i += 1) {
      var angle = from + (to - from) * (i / AIRFIELD_SEGMENTS);
      points.push(x, Math.sin(angle) * shape.height, shape.z + Math.cos(angle) * shape.width / 2);
    }
    return points;
  }

  function lineStrip(v, points, color, opacity) {
    var T = three();
    var geometry = track(v, new T.BufferGeometry());
    geometry.setAttribute('position', new T.Float32BufferAttribute(points, 3));
    return new T.Line(geometry, track(v, new T.LineBasicMaterial({ color: color, transparent: opacity < 1, opacity: opacity })));
  }

  /** Half an ellipse (or a quarter) in the zy plane, for the back wall and the two doors. */
  function archPanel(v, shape, thetaStart, thetaLength, material) {
    var T = three();
    var geometry = new T.CircleGeometry(1, AIRFIELD_SEGMENTS, thetaStart, thetaLength);
    // xy-plane disc to the zy plane ((cos t, sin t) -> z = -cos t, y = sin t), stretched to the arch.
    geometry.rotateY(Math.PI / 2);
    geometry.scale(1, shape.height, shape.width / 2);
    return new T.Mesh(track(v, geometry), material);
  }

  /** An invisible box the pointer can hit (attached to the raycastable buildings entity). */
  function hitBox(v, name, centre, size) {
    var T = three();
    var mesh = new T.Mesh(unitBoxGeometry(v), track(v, new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false })));
    mesh.name = 'agentFlowStation';
    mesh.userData.station = name;
    mesh.scale.set(size.x, size.y, size.z);
    mesh.position.set(centre.x, centre.y, centre.z);
    return mesh;
  }

  function buildAirfield(v) {
    var T = three();
    var shape = hangarShape(v);
    var group = new T.Group();
    group.name = 'agentFlowAirfield';
    var front = shape.x + shape.length / 2;
    var back = shape.x - shape.length / 2;
    // The vault: an open half cylinder along x, squashed to the hangar's height.
    // (A cylinder's side runs (sin t, y, cos t): t in [0, pi] is its +x half,
    // which turning the axis onto x stands up as the vault.)
    var shellGeometry = new T.CylinderGeometry(1, 1, shape.length, AIRFIELD_SEGMENTS, 1, true, 0, Math.PI);
    shellGeometry.rotateZ(Math.PI / 2);
    shellGeometry.scale(1, shape.height, shape.width / 2);
    var shell = new T.Mesh(track(v, shellGeometry), track(v, new T.MeshStandardMaterial({
      color: '#94a3b8', roughness: 0.45, metalness: 0.35, side: T.DoubleSide, flatShading: true
    })));
    shell.position.set(shape.x, 0, shape.z);
    group.add(shell);
    var ribShape = { height: shape.height + 0.002, width: shape.width + 0.004, z: shape.z };
    for (var r = 0; r <= 4; r += 1) {
      group.add(lineStrip(v, halfArchPoints(ribShape, back + (r / 4) * shape.length, 0, Math.PI), '#475569', 1));
    }
    // Inside: a warm back wall and a dark floor with one marked bay per sub-agent slot.
    var wall = archPanel(v, shape, 0, Math.PI, track(v, new T.MeshStandardMaterial({ color: '#1e293b', emissive: '#f59e0b', emissiveIntensity: 0.18, roughness: 0.8, side: T.DoubleSide })));
    wall.position.set(back + 0.002, 0, shape.z);
    group.add(wall);
    var floor = new T.Mesh(unitBoxGeometry(v), track(v, new T.MeshStandardMaterial({ color: '#111827', roughness: 0.9 })));
    floor.scale.set(shape.length, 0.004, shape.width);
    floor.position.set(shape.x, 0.002, shape.z);
    group.add(floor);
    var apron = new T.Mesh(unitBoxGeometry(v), track(v, new T.MeshStandardMaterial({ color: '#1f2937', roughness: 0.9 })));
    apron.scale.set(HANGAR.apron, 0.003, shape.width);
    apron.position.set(front + HANGAR.apron / 2, 0.0015, shape.z);
    group.add(apron);
    var bays = [];
    for (var b = 0; b < shape.bays; b += 1) {
      var z = bayZ(shape, b);
      var lampMaterial = track(v, new T.MeshBasicMaterial({ color: BAY_COLORS.idle }));
      // The bay light: a strip across the bay's mouth, and the pad ring outside.
      var strip = new T.Mesh(unitBoxGeometry(v), lampMaterial);
      strip.scale.set(0.012, 0.004, HANGAR.bayWidth * 0.7);
      strip.position.set(front - 0.012, 0.006, z);
      var pad = new T.Mesh(new T.RingGeometry(0.036, 0.044, 32), lampMaterial);
      track(v, pad.geometry);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(front + HANGAR.apron * 0.5, 0.0045, z);
      var guide = [];
      for (var j = 0; j < 3; j += 1) {
        var light = new T.Mesh(unitBoxGeometry(v), track(v, new T.MeshBasicMaterial({ color: '#fbbf24' })));
        light.scale.set(0.007, 0.004, 0.007);
        light.position.set(front + 0.025 + j * 0.035, 0.005, z + 0.052);
        group.add(light);
        guide.push(light);
      }
      group.add(strip, pad);
      bays.push({ material: lampMaterial, state: 'idle' });
    }
    // Two doors, a quarter ellipse each, sliding sideways off the mouth.
    var doorMaterial = track(v, new T.MeshStandardMaterial({ color: '#64748b', roughness: 0.5, metalness: 0.4, side: T.DoubleSide, flatShading: true }));
    var doors = [archPanel(v, shape, 0, Math.PI / 2, doorMaterial), archPanel(v, shape, Math.PI / 2, Math.PI / 2, doorMaterial)];
    // A disc's angle t lands at z = -cos t after the turn: door 0 is the -z half, door 1 the +z half.
    doors.forEach(function (door) { door.position.set(front + 0.004, 0, shape.z); group.add(door); });
    // The radar ring around the tower cab while the main agent controls from it.
    var dock = towerDock();
    var radarMaterial = track(v, new T.MeshBasicMaterial({ color: kindColor('delegate'), transparent: true, opacity: 0, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending }));
    var radar = new T.Mesh(sharedRingGeometry(v), radarMaterial);
    radar.position.set(dock.x, CONSOLE_PILLAR.height + 0.08, dock.z);
    radar.visible = false;
    var sweep = new T.Mesh(sharedRingGeometry(v), radarMaterial.clone());
    track(v, sweep.material);
    sweep.position.copy(radar.position);
    sweep.visible = false;
    group.add(radar, sweep);
    v.group.add(group);
    var label = text('hangar', shape.x + ' 0.03 ' + (shape.z - shape.width / 2 - 0.06), 0.9, '#94a3b8', 'center', 20);
    label.setAttribute('rotation', '-60 0 0');
    v.rootEl.appendChild(label);
    // What the pointer hits for the hangar's and the tower's legends.
    var hits = new T.Group();
    hits.name = 'agentFlowStations';
    hits.add(hitBox(v, 'hangar', { x: shape.x + HANGAR.apron / 2, y: shape.height / 2, z: shape.z }, { x: shape.length + HANGAR.apron, y: shape.height, z: shape.width }));
    hits.add(hitBox(v, 'tower', { x: CONSOLE_PILLAR.x, y: (CONSOLE_PILLAR.height + 0.09) / 2, z: CONSOLE_PILLAR.z }, { x: 0.2, y: CONSOLE_PILLAR.height + 0.09, z: 0.2 }));
    var attach = function () { v.buildingsEl?.setObject3D?.('stations', hits); };
    if (v.buildingsEl?.hasLoaded || typeof v.buildingsEl?.setObject3D === 'function') { attach(); } else { v.buildingsEl?.addEventListener?.('loaded', attach, { once: true }); }
    v.airfield = {
      group: group, shape: shape, doors: doors, doorOpen: 0, doorTarget: 0, bays: bays, radar: radar, sweep: sweep,
      radarOn: false, radarPhase: 0, label: label, hits: hits, links: {}, packets: [], state: null
    };
  }

  function destroyAirfield(v) {
    var airfield = v?.airfield;
    if (!airfield) { return; }
    airfield.packets.forEach(function (packet) { airfield.group.remove(packet.mesh); disposeObject(packet.mesh); });
    v.buildingsEl?.removeObject3D?.('stations');
    releaseObject(v, airfield.hits);
    airfield.label?.parentNode?.removeChild?.(airfield.label);
    v.group.remove(airfield.group);
    releaseObject(v, airfield.group);
    v.airfield = null;
  }

  /** Doors, bay lights and the radar from the playhead (workersAt). */
  function syncAirfield(v, workers) {
    var airfield = v.airfield;
    if (!airfield) { return; }
    var field = airfieldAt(v.timeline, workers);
    airfield.state = field;
    airfield.doorTarget = field.doorsOpen ? 1 : 0;
    if (!state.motion) { airfield.doorOpen = airfield.doorTarget; placeDoors(airfield); }
    field.bays.forEach(function (bay, index) {
      var slot = airfield.bays[index];
      if (!slot) { return; }
      slot.state = bay.state;
      slot.material.color.set(BAY_COLORS[bay.state] || BAY_COLORS.idle);
    });
    airfield.radarOn = field.controller >= 0;
    var watcher = workers.find(function (info) { return info.monitoring && v.timeline.actors[info.actor]?.kind === 'main'; });
    airfield.monitoring = watcher
      ? workers.filter(function (info) { return info.parent === watcher.actor && (info.present || info.docked); }).length
      : 0;
    airfield.controlling = field.controller >= 0
      ? workers.filter(function (info) { return info.parent === field.controller && (info.present || info.docked); }).length
      : 0;
  }

  function placeDoors(airfield) {
    var shape = airfield.shape;
    var slide = easeInOutCubic(airfield.doorOpen) * (shape.width / 2 + 0.004);
    airfield.doors[0].position.z = shape.z - slide;
    airfield.doors[1].position.z = shape.z + slide;
  }

  /** True while a flight to or from the hangar keeps the doors open. */
  function hangarTraffic(v) {
    return (v.workers || []).some(function (worker) { return !!worker?.hop && !!worker.landing; });
  }

  function tickAirfield(v, dt, timeMs) {
    var airfield = v.airfield;
    if (!airfield) { return; }
    var target = airfield.doorTarget || (hangarTraffic(v) ? 1 : 0);
    if (airfield.doorOpen !== target) {
      airfield.doorOpen = state.motion ? approach(airfield.doorOpen, target, dt / 600) : target;
      placeDoors(airfield);
    }
    airfield.radar.visible = airfield.radarOn;
    airfield.sweep.visible = airfield.radarOn && state.motion;
    if (airfield.radarOn) {
      airfield.radar.scale.setScalar(0.11);
      airfield.radar.material.opacity = 0.55;
      if (state.motion) {
        airfield.radarPhase = (airfield.radarPhase + dt / 1400) % 1;
        airfield.sweep.scale.setScalar(0.11 + 0.14 * airfield.radarPhase);
        airfield.sweep.material.opacity = 0.5 * (1 - airfield.radarPhase);
      }
    }
    tickLinks(v);
    tickPackets(v, dt);
  }

  // -- Radio links between a sub-agent out and the agent that sent it ----------

  function linkFor(v, actorIndex, color) {
    var airfield = v.airfield;
    if (airfield.links[actorIndex]) { return airfield.links[actorIndex]; }
    var T = three();
    var geometry = track(v, new T.BufferGeometry());
    geometry.setAttribute('position', new T.Float32BufferAttribute(new Array(LINK_POINTS * 3).fill(0), 3));
    var line = new T.Line(geometry, track(v, new T.LineDashedMaterial({ color: color, dashSize: 0.035, gapSize: 0.022, transparent: true, opacity: 0.85, depthWrite: false })));
    line.name = 'agentFlowRadioLink-' + actorIndex;
    line.visible = false;
    line.frustumCulled = false;
    airfield.group.add(line);
    airfield.links[actorIndex] = { line: line, color: color };
    return airfield.links[actorIndex];
  }

  /** The curve of a link: from the controller's antenna up and over to the sub-agent. */
  function linkCurve(from, to) {
    var top = { x: from.x, y: from.y + 0.03, z: from.z };
    var distance = Math.hypot(to.x - top.x, to.z - top.z);
    var control = { x: (top.x + to.x) / 2, y: Math.max(top.y, to.y) + 0.08 + distance * 0.05, z: (top.z + to.z) / 2 };
    return { from: top, control: control, to: to };
  }

  /** The sub-agents out that report to a worker on the table: [{ actor, parent }]. */
  function radioPairs(v) {
    var pairs = [];
    (v.workerInfo || []).forEach(function (info) {
      if (!info.present || info.parent === null || info.parent === undefined) { return; }
      var worker = v.workers?.[info.actor];
      var parent = v.workers?.[info.parent];
      if (!worker?.group.visible || !parent?.group.visible || worker.landing) { return; }
      pairs.push({ actor: info.actor, worker: worker, parent: parent });
    });
    return pairs;
  }

  function tickLinks(v) {
    var airfield = v.airfield;
    var live = {};
    radioPairs(v).forEach(function (pair) {
      var link = linkFor(v, pair.actor, pair.worker.color);
      var curve = linkCurve(pair.parent.group.position, pair.worker.group.position);
      var positions = link.line.geometry.attributes.position;
      for (var i = 0; i < LINK_POINTS; i += 1) {
        var p = bezierPoint(curve.from, curve.control, curve.to, i / (LINK_POINTS - 1));
        positions.setXYZ(i, p.x, p.y, p.z);
      }
      positions.needsUpdate = true;
      link.line.computeLineDistances();
      link.line.visible = true;
      link.curve = curve;
      live[pair.actor] = true;
    });
    Object.keys(airfield.links).forEach(function (key) {
      if (!live[key]) { airfield.links[key].line.visible = false; airfield.links[key].curve = null; }
    });
  }

  /** A sub-agent's step: a packet runs home along its link (a report). */
  function sendPacket(v, actorIndex, durationMs) {
    var airfield = v.airfield;
    if (!airfield || !state.motion || !canSpawn(v)) { return; }
    var link = airfield.links[actorIndex];
    var T = three();
    var mesh = new T.Mesh(sharedGeometry(v, 'packet', function () { return new T.SphereGeometry(0.009, 10, 8); }),
      new T.MeshBasicMaterial({ color: actorColor(actorIndex) }));
    mesh.visible = false;
    airfield.group.add(mesh);
    airfield.packets.push({ mesh: mesh, actor: actorIndex, t: 0, dur: Math.max(400, durationMs), link: link });
  }

  function tickPackets(v, dt) {
    var airfield = v.airfield;
    if (!airfield.packets.length) { return; }
    airfield.packets = airfield.packets.filter(function (packet) {
      packet.t = Math.min(1, packet.t + dt / packet.dur);
      var curve = airfield.links[packet.actor]?.curve;
      if (curve) {
        // Home: from the sub-agent back to the controller.
        var p = bezierPoint(curve.to, curve.control, curve.from, easeInOutCubic(packet.t));
        packet.mesh.position.set(p.x, p.y, p.z);
        packet.mesh.visible = true;
      }
      if (packet.t >= 1 || !curve) {
        airfield.group.remove(packet.mesh);
        disposeObject(packet.mesh);
        return false;
      }
      return true;
    });
  }

  /** Test hook: the airfield as plain data (doors settle to their target). */
  function airfieldSnapshot(v) {
    var airfield = v?.airfield;
    if (!airfield?.state) { return null; }
    return {
      doors: airfield.doorTarget,
      bays: airfield.state.bays.map(function (bay) { return bay.state; }),
      controller: airfield.state.controller,
      links: Object.keys(airfield.links).filter(function (key) { return airfield.links[key].line.visible; }).map(Number).sort()
    };
  }

  // -- Legends of the stations (hangar, control tower) -------------------------

  function stationAnchor(v, station) {
    if (isPlanetStation(station)) { return planetAnchor(v, station); }
    if (isDistrictStation(station)) { return districtAnchor(v, station); }
    if (station === 'hangar') {
      var shape = hangarShape(v);
      return { x: shape.x, y: shape.height, z: shape.z };
    }
    return { x: CONSOLE_PILLAR.x, y: CONSOLE_PILLAR.height + 0.09, z: CONSOLE_PILLAR.z };
  }

  function subagentStatus(v, info) {
    if (info.docked) { return 'in bay'; }
    var lane = v.timeline.actors[info.actor];
    var done = lane ? lane.steps.filter(function (index) { return index <= (v.cityState?.stepIndex ?? -1); }).length : 0;
    if (info.present) { return 'out  ' + done + ' steps'; }
    if (info.finished) { return (v.timeline.steps[lane.lastIndex]?.failed ? 'failed  ' : 'back  ') + done + ' steps'; }
    return 'not yet';
  }

  function stationCardModel(v, station, pinned) {
    if (isPlanetStation(station)) { return planetCardModel(v, station, pinned); }
    if (isDistrictStation(station)) { return districtCardModel(v, station, pinned); }
    var workers = v.workerInfo || workersAt(v.timeline, v.cityState?.stepIndex ?? -1);
    var subs = workers.filter(function (info) { return v.timeline.actors[info.actor]?.kind !== 'main'; });
    if (station === 'hangar') {
      var out = subs.filter(function (info) { return info.present; }).length;
      var docked = subs.filter(function (info) { return info.docked; }).length;
      var back = subs.filter(function (info) { return info.finished; }).length;
      var rows = subs.slice(0, 8).map(function (info) {
        return { label: compact(v.timeline.actors[info.actor].label, 14), value: subagentStatus(v, info) };
      });
      if (!rows.length) { rows.push({ label: 'Sub-agents', value: 'none' }); }
      return {
        title: 'Hangar',
        subtitle: (pinned ? 'Pinned  ' : '') + out + ' out  ' + docked + ' in bay  ' + back + ' back',
        accentColor: kindColor('delegate'),
        rows: rows
      };
    }
    var at = v.cityState?.stepIndex ?? -1;
    var runs = 0;
    var lastRun = null;
    for (var i = 0; i <= at && i < v.timeline.count; i += 1) {
      if (v.timeline.steps[i].kind === 'execute') { runs += 1; lastRun = v.timeline.steps[i]; }
    }
    var controlling = v.airfield?.controlling || 0;
    var monitoring = v.airfield?.monitoring || 0;
    var plural = function (n) { return n + (n === 1 ? ' sub-agent' : ' sub-agents'); };
    var status = controlling ? 'Controlling ' + plural(controlling)
      : (monitoring ? 'Monitoring ' + plural(monitoring) + ' on the fly' : 'Runs and sub-agents');
    return {
      title: 'Control tower',
      subtitle: (pinned ? 'Pinned  ' : '') + status,
      accentColor: controlling || monitoring ? kindColor('delegate') : (lastRun ? (lastRun.failed ? COLORS.executeFailed : COLORS.executeOk) : ACCENT),
      rows: [
        { label: 'Runs', value: String(runs) },
        { label: 'Last run', value: lastRun ? (lastRun.failed ? 'failed' : 'ok') : '-' },
        { label: 'Controlling', value: String(controlling) },
        { label: 'Monitoring', value: String(monitoring) },
        { label: 'Sub-agents', value: String(subs.filter(function (info) { return info.present || info.docked || info.finished; }).length) }
      ]
    };
  }
