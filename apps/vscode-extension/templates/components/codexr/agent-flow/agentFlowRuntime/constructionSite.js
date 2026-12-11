// == agentFlowRuntime.js | constructionSite (assembled per manifest.json; see COMPONENTS.md) ==
  // The construction site on top of the city: every agent is a UFO cruising
  // above the skyline (the main agent emerald, each subagent its own colour),
  // working in parallel. A UFO glides from target to target at its altitude
  // (skyLayers.js: above the highest roof, below the legends) and beams down
  // on the building it works on: a light cone and a halo on the roof. A worker's action lasts until that worker's next step, so
  // several stay busy at once: a scanning cone on a read, a radar ripple and
  // beacons on a search, scaffolding with a crane and new floors on a write,
  // the test tower on a run, a thought bubble, an amber "!" while waiting for
  // permission. Persistent site marks (scaffolds, foundations, hazard stripes,
  // tape) are recomputed from the playhead (syncSite), so seeking is exact.
  // Everything on the buildings goes through the codexr-city API (v.city).

  var WORKER_HOVER = 0.006;
  var MAIN_HOME = { x: -2.3, y: 0, z: 1.42 };
  // Subagents fly a little lower than the main UFO, in three layers, so
  // saucers crossing each other never meet.
  var UFO_LAYER_STEP = 0.03;

  // -- Test tower (the control station every run goes to; also the control tower
  // the main agent coordinates its sub-agents from, see airfield.js) ----------

  function buildTestTower(v) {
    var T = three();
    var tower = new T.Group();
    var x = CONSOLE_PILLAR.x;
    var z = CONSOLE_PILLAR.z;
    var h = CONSOLE_PILLAR.height;
    var steel = track(v, new T.MeshStandardMaterial({ color: '#475569', roughness: 0.5, metalness: 0.4, flatShading: true }));
    var box = unitBoxGeometry(v);
    var leg = 0.07;
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (corner) {
      var post = new T.Mesh(box, steel);
      post.scale.set(0.008, h, 0.008);
      post.position.set(corner[0] * leg, h / 2, corner[1] * leg);
      tower.add(post);
    });
    // Cross bracing as lines (a lattice reads as "structure", not a block).
    var brace = [];
    for (var level = 0; level < 4; level += 1) {
      var y0 = (level / 4) * h;
      var y1 = ((level + 1) / 4) * h;
      [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]].forEach(function (s) {
        brace.push(s[0] * leg, y0, s[1] * leg, s[2] * leg, y1, s[3] * leg);
        brace.push(s[0] * leg, y1, s[1] * leg, s[2] * leg, y1, s[3] * leg);
      });
    }
    var braceGeometry = track(v, new T.BufferGeometry());
    braceGeometry.setAttribute('position', new T.Float32BufferAttribute(brace, 3));
    tower.add(new T.LineSegments(braceGeometry, track(v, new T.LineBasicMaterial({ color: '#64748b' }))));
    var cabinMaterial = track(v, new T.MeshStandardMaterial({
      color: '#1e293b', roughness: 0.45, metalness: 0.3, emissive: '#0f766e', emissiveIntensity: 0.22, flatShading: true
    }));
    var cabin = new T.Mesh(box, cabinMaterial);
    cabin.scale.set(0.12, 0.07, 0.12);
    cabin.position.set(0, h + 0.035, 0);
    tower.add(cabin);
    var deck = new T.Mesh(box, track(v, new T.MeshBasicMaterial({ color: '#64748b' })));
    deck.scale.set(0.2, 0.008, 0.2);
    deck.position.set(0, h + 0.074, 0);
    tower.add(deck);
    // The light stack on the front face: chases while a run is going.
    var lights = [];
    for (var i = 0; i < 6; i += 1) {
      var lamp = new T.Mesh(box, new T.MeshBasicMaterial({ color: '#1f2937' }));
      lamp.scale.set(0.03, 0.022, 0.006);
      lamp.position.set(0, 0.05 + i * 0.045, leg + 0.006);
      tower.add(lamp);
      lights.push(lamp);
    }
    var siren = new T.Group();
    siren.position.set(0, h + 0.1, 0);
    var sirenBody = new T.Mesh(track(v, new T.CylinderGeometry(0.014, 0.018, 0.026, 12)), new T.MeshBasicMaterial({ color: '#7f1d1d' }));
    var sirenGlow = new T.Sprite(new T.SpriteMaterial({ map: glowTexture(v), color: COLORS.executeFailed, transparent: true, depthWrite: false, blending: T.AdditiveBlending }));
    sirenGlow.scale.set(0.16, 0.16, 0.16);
    var sirenBeam = new T.Mesh(track(v, new T.ConeGeometry(0.05, 0.22, 16, 1, true)), new T.MeshBasicMaterial({
      color: COLORS.executeFailed, transparent: true, opacity: 0.3, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending
    }));
    sirenBeam.rotation.z = Math.PI / 2;
    sirenBeam.position.x = 0.11;
    var beamPivot = new T.Group();
    beamPivot.add(sirenBeam);
    siren.add(sirenBody, sirenGlow, beamPivot);
    siren.visible = false;
    tower.add(siren);
    var check = new T.Sprite(new T.SpriteMaterial({ map: badgeTexture(v, 'check'), transparent: true, depthWrite: false }));
    check.scale.set(0.1, 0.1, 0.1);
    check.position.set(0, h + 0.2, 0);
    check.visible = false;
    tower.add(check);
    tower.position.set(x, 0, z);
    v.group.add(tower);
    v.tower = { group: tower, lights: lights, siren: siren, sirenGlow: sirenGlow, beamPivot: beamPivot, check: check, mode: 'idle', since: 0, phase: 0 };
    v.pillar = { body: cabin, cap: deck, material: cabinMaterial, idleCap: '#64748b', flash: null, lastColor: null };
    // At the foot of the tower, so it never collides with a worker's name tag on the deck.
    var label = text('control tower', x + ' 0.03 ' + (z + 0.17), 0.9, '#94a3b8', 'center', 20);
    label.setAttribute('rotation', '-60 0 0');
    v.rootEl.appendChild(label);
    v.pillarLabel = label;
  }

  function towerDeck(v, actorIndex) {
    var angle = (actorIndex || 0) * 2.1;
    var radius = actorIndex ? 0.055 : 0;
    return { x: CONSOLE_PILLAR.x + Math.cos(angle) * radius, y: CONSOLE_PILLAR.height + 0.078, z: CONSOLE_PILLAR.z + Math.sin(angle) * radius };
  }

  function setTowerMode(v, mode) {
    if (!v.tower || v.tower.mode === mode) { return; }
    v.tower.mode = mode;
    v.tower.since = 0;
  }

  function tickTower(v, dt) {
    var tower = v.tower;
    if (!tower) { return; }
    tower.since += dt;
    tower.phase += dt / 1000;
    var mode = tower.mode;
    // A run shows its lights running first, then its result.
    var running = mode !== 'idle' && state.motion && tower.since < 900;
    tower.lights.forEach(function (lamp, i) {
      var color = '#1f2937';
      if (running) {
        color = Math.floor(tower.phase * 14) % tower.lights.length === i ? '#fde68a' : '#334155';
      } else if (mode === 'ok') {
        color = COLORS.executeOk;
      } else if (mode === 'failed') {
        color = Math.floor(tower.phase * 4) % 2 === i % 2 ? COLORS.executeFailed : '#450a0a';
      }
      lamp.material.color.set(color);
    });
    tower.siren.visible = mode === 'failed' && !running;
    if (tower.siren.visible) {
      tower.beamPivot.rotation.y = state.motion ? tower.phase * 5 : 0.6;
      var blink = state.motion ? 0.6 + 0.4 * Math.abs(Math.sin(tower.phase * 6)) : 1;
      tower.sirenGlow.scale.setScalar(0.16 * blink + 0.04);
    }
    tower.check.visible = mode === 'ok' && !running;
    if (tower.check.visible) {
      var pop = state.motion ? easeOutBack(Math.min(1, (tower.since - 900) / 300)) : 1;
      tower.check.scale.setScalar(0.1 * Math.max(0.01, pop));
    }
  }

  function flashPillar(v, failed, durationMs) {
    if (!v.pillar) { return; }
    v.pillar.flash = { color: failed ? COLORS.executeFailed : COLORS.executeOk, t: 0, dur: Math.max(300, durationMs * 1.6) };
    pulseRing(v, { x: CONSOLE_PILLAR.x, y: 0.004, z: CONSOLE_PILLAR.z }, failed ? COLORS.executeFailed : COLORS.executeOk, 0.1, 0.4, durationMs * 1.4);
  }

  function tickPillar(v, dt) {
    var pillar = v.pillar;
    if (!pillar?.flash) { return; }
    var flash = pillar.flash;
    flash.t = Math.min(1, flash.t + dt / flash.dur);
    pillar.material.emissive.set(flash.color);
    pillar.material.emissiveIntensity = 0.15 + 1.4 * (1 - flash.t);
    pillar.cap.material.color.set(mixHex(pillar.idleCap, flash.color, 1 - flash.t));
    if (flash.t >= 1) {
      pillar.flash = null;
      pillar.material.emissive.set(pillar.lastColor || '#0f766e');
      pillar.material.emissiveIntensity = 0.22;
      pillar.cap.material.color.set(pillar.lastColor || pillar.idleCap);
    }
  }

  // -- Canvas badges (no font dependence: drawn as shapes) ----------------------

  function badgeTexture(v, kind) {
    v.badges = v.badges || {};
    if (v.badges[kind]) { return v.badges[kind]; }
    var T = three();
    var canvas = doc().createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    var ctx = canvas.getContext?.('2d');
    if (ctx) {
      var fill = { check: COLORS.executeOk, wait: '#f59e0b', rejected: COLORS.failed, bubble: '#f8fafc' }[kind] || '#ffffff';
      ctx.beginPath();
      ctx.arc(64, 64, 56, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#0b1220';
      ctx.stroke();
      ctx.fillStyle = '#0b1220';
      ctx.strokeStyle = '#0b1220';
      if (kind === 'check') {
        ctx.lineWidth = 16;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(36, 66);
        ctx.lineTo(56, 86);
        ctx.lineTo(94, 44);
        ctx.stroke();
      } else if (kind === 'wait' || kind === 'rejected') {
        ctx.fillRect(54, 26, 20, 50);
        ctx.fillRect(54, 86, 20, 18);
      } else if (kind === 'bubble') {
        [40, 64, 88].forEach(function (cx) { ctx.beginPath(); ctx.arc(cx, 64, 10, 0, Math.PI * 2); ctx.fill(); });
      }
    }
    v.badges[kind] = track(v, new T.CanvasTexture(canvas));
    return v.badges[kind];
  }

  // -- Workers -----------------------------------------------------------------

  function workerGeometries(v) {
    if (v.workerGeometries) { return v.workerGeometries; }
    var T = three();
    var shared = function (geometry) { geometry.userData.shared = true; return track(v, geometry); };
    var ring = new T.TorusGeometry(0.036, 0.0022, 6, 32);
    ring.rotateX(Math.PI / 2);
    // The saucer: a flattened lens, a glass dome and a keel underneath.
    var hull = new T.SphereGeometry(0.034, 24, 10);
    hull.scale(1, 0.24, 1);
    var dome = new T.SphereGeometry(0.0145, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    var keel = new T.CylinderGeometry(0.014, 0.009, 0.007, 16);
    var beamCone = new T.CylinderGeometry(0.5, 1, 1, 28, 1, true);
    beamCone.translate(0, -0.5, 0);
    var halo = new T.RingGeometry(0.78, 1, 40);
    halo.rotateX(-Math.PI / 2);
    v.workerGeometries = {
      ring: shared(ring),
      hull: shared(hull),
      dome: shared(dome),
      keel: shared(keel),
      lamp: shared(new T.SphereGeometry(0.0034, 8, 6)),
      beam: shared(beamCone),
      halo: shared(halo)
    };
    return v.workerGeometries;
  }

  function createWorker(v, lane) {
    var T = three();
    var g = workerGeometries(v);
    var group = new T.Group();
    group.name = 'agentFlowWorker-' + lane.index;
    // body: banks into the flight; lights: the rim lamps, spinning.
    var body = new T.Group();
    var paint = track(v, new T.MeshStandardMaterial({ color: mixHex(lane.color, '#cbd5e1', 0.35), roughness: 0.35, metalness: 0.45, flatShading: true }));
    var glass = track(v, new T.MeshStandardMaterial({ color: mixHex(lane.color, '#ffffff', 0.55), roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.82, emissive: lane.color, emissiveIntensity: 0.35 }));
    var under = track(v, new T.MeshBasicMaterial({ color: mixHex(lane.color, '#ffffff', 0.25) }));
    var hull = new T.Mesh(g.hull, paint);
    var dome = new T.Mesh(g.dome, glass);
    dome.position.y = 0.0055;
    var keel = new T.Mesh(g.keel, under);
    keel.position.y = -0.0075;
    var lights = new T.Group();
    var lampMaterial = track(v, new T.MeshBasicMaterial({ color: mixHex(lane.color, '#ffffff', 0.4) }));
    for (var i = 0; i < 10; i += 1) {
      var angle = (i / 10) * Math.PI * 2;
      var lamp = new T.Mesh(g.lamp, lampMaterial);
      lamp.position.set(Math.cos(angle) * 0.03, -0.0005, Math.sin(angle) * 0.03);
      lights.add(lamp);
    }
    var ringMaterial = track(v, new T.MeshBasicMaterial({ color: lane.color, transparent: true, opacity: 0.7, depthWrite: false, blending: T.AdditiveBlending }));
    var ring = new T.Mesh(g.ring, ringMaterial);
    ring.position.y = -0.001;
    body.add(hull, dome, keel, lights, ring);
    var glow = new T.Sprite(track(v, new T.SpriteMaterial({ map: glowTexture(v), color: lane.color, transparent: true, depthWrite: false, blending: T.AdditiveBlending, opacity: 0.5 })));
    glow.scale.set(0.11, 0.06, 0.11);
    glow.position.y = -0.006;
    group.add(body, glow);
    var scale = lane.kind === 'main' ? 2.3 : 1.8;
    group.scale.setScalar(scale);
    group.visible = false;
    v.group.add(group);
    // The tractor beam: a cone from under the saucer down to the roof and a
    // halo on the roof. In the table group (not the saucer's), so it stays
    // upright while the saucer banks and does not scale with its pop-in.
    var beamMaterial = track(v, new T.MeshBasicMaterial({ color: lane.color, transparent: true, opacity: 0, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending }));
    var haloMaterial = track(v, new T.MeshBasicMaterial({ color: lane.color, transparent: true, opacity: 0, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending }));
    var beam = { group: new T.Group(), cone: new T.Mesh(g.beam, beamMaterial), halo: new T.Mesh(g.halo, haloMaterial), pulse: new T.Mesh(g.halo, haloMaterial.clone()), level: 0, color: lane.color };
    track(v, beam.pulse.material);
    beam.group.name = 'agentFlowUfoBeam-' + lane.index;
    beam.group.add(beam.cone, beam.halo, beam.pulse);
    beam.group.visible = false;
    v.group.add(beam.group);
    // Name tag: a small dark card with a colour stripe, turned to the viewer.
    var tag = entity('a-entity', { visible: 'false', scale: '1.9 1.9 1.9', 'data-codexr-role': 'agent-flow worker-tag' });
    var label = compact(lane.label, lane.kind === 'main' ? 22 : 26);
    var width = Math.max(0.16, Math.min(0.46, 0.05 + label.length * 0.0125));
    tag.appendChild(entity('a-plane', { width: width, height: 0.046, material: 'color: #0b1220; opacity: 0.88; transparent: true; shader: flat' }));
    tag.appendChild(entity('a-plane', { position: (-width / 2 + 0.004) + ' 0 0.001', width: 0.008, height: 0.046, material: 'color: ' + lane.color + '; shader: flat' }));
    tag.appendChild(text(label, (-width / 2 + 0.014) + ' 0 0.002', 0.36, '#f8fafc', 'left', 30));
    v.rootEl.appendChild(tag);
    return {
      actor: lane.index, lane: lane, color: lane.color, group: group, body: body, ring: ring, lights: lights, glow: glow, tag: tag, tagWidth: width * 1.9, beam: beam,
      scale: scale, rest: null, hop: null, phase: lane.index * 1.7, present: false, docked: false, landing: false, route: null, pop: 1,
      props: [], propKey: '', spot: null, beamColor: lane.color, bank: { x: 0, z: 0 },
      materials: { paint: paint, glass: glass, under: under, ring: ringMaterial, lamp: lampMaterial, glow: glow.material }, skin: { key: '', color: lane.color, from: null, t: 1, outfits: {} }
    };
  }

  function ensureWorker(v, actorIndex) {
    v.workers = v.workers || [];
    if (v.workers[actorIndex]) { return v.workers[actorIndex]; }
    var lane = v.timeline.actors[actorIndex];
    if (!lane) { return null; }
    var shown = v.workers.filter(Boolean).length;
    if (shown >= WORKER_CAP && lane.kind !== 'main') { return null; }
    v.workers[actorIndex] = createWorker(v, lane);
    return v.workers[actorIndex];
  }

  function destroyWorkers(v) {
    (v.workers || []).forEach(function (worker) {
      if (!worker) { return; }
      clearWorkerProps(v, worker);
      v.group.remove(worker.group);
      releaseObject(v, worker.group);
      if (worker.beam) { v.group.remove(worker.beam.group); releaseObject(v, worker.beam.group); }
      forgetLabel(v, 'ufo-tag:' + worker.actor);
      worker.tag?.parentNode?.removeChild?.(worker.tag);
    });
    v.workers = [];
  }

  function slotOffset(actorIndex) {
    if (!actorIndex) { return { x: 0, z: 0 }; }
    var angle = actorIndex * 2.4;
    return { x: Math.cos(angle) * 0.03, z: Math.sin(angle) * 0.03 };
  }

  /** The altitude a worker's UFO cruises at: the sky layer, subagents a little lower. */
  function cruiseAltitude(v, actorIndex) {
    var layer = actorIndex ? 1 + ((actorIndex - 1) % 3) : 0;
    return ufoAltitude(v) - layer * UFO_LAYER_STEP;
  }

  /**
   * Where a step puts its worker (table-local); deterministic, memoized per
   * render. The UFO hovers over its target at its cruise altitude; `ground`
   * is what it beams down on (radius 0: no beam).
   */
  function spotForStep(v, stepIndex, memo) {
    if (memo && memo[stepIndex]) { return memo[stepIndex]; }
    var step = v.timeline.steps[stepIndex];
    var spot = null;
    if (step && step.kind === 'delegate' && v.timeline.actors[step.actor]?.kind === 'main') {
      // Delegating: the main agent docks on top of the control tower and coordinates from there.
      spot = towerDock();
    } else if (step && step.kind === 'mcp' && mcpRelaySpot(v, step.mcp, step.actor)) {
      // An MCP call: under the server's planet, dish up (mcpSky.js).
      spot = mcpRelaySpot(v, step.mcp, step.actor);
    } else if (step) {
      var slot = slotOffset(step.actor);
      var ground = null;
      if (step.target.type === 'console') {
        var deck = towerDeck(v, step.actor);
        ground = { x: deck.x, y: deck.y, z: deck.z, radius: 0.05, file: -1 };
      } else if (step.target.type === 'files') {
        var centre = centroidOf(v, step.target.files);
        ground = { x: centre.x + slot.x, y: centre.y, z: centre.z + slot.z, radius: 0, file: -1 };
      } else if (step.target.type === 'file') {
        var top = v.city.getBuildingTop(step.target.primary);
        var foot = v.city.getFootprint(step.target.primary);
        ground = { x: top.x, y: top.y, z: top.z, radius: Math.max(foot.w, foot.d) * 0.62 + 0.012, file: step.target.primary };
      }
      if (ground) {
        // Over the target, nudged by the slot so two UFOs on one building do not merge.
        var nudge = ground.file >= 0 ? 0.5 : 1;
        spot = { x: ground.x + slot.x * nudge, y: cruiseAltitude(v, step.actor), z: ground.z + slot.z * nudge, ground: ground };
      } else if (step.actorPrev !== null) {
        spot = spotForStep(v, step.actorPrev, memo);
      } else {
        spot = startSpot(v, step.actor, memo);
      }
      if (step.kind === 'wait' && step.failed && spot) {
        // Rejected: the UFO backs off and switches its beam off.
        spot = { x: spot.x, y: spot.y, z: spot.z + 0.07, ground: null };
      }
    }
    if (memo) { memo[stepIndex] = spot; }
    return spot;
  }

  /** Before its first step: the main agent waits at home, a sub-agent in its hangar bay. */
  function startSpot(v, actorIndex) {
    var lane = v.timeline.actors[actorIndex];
    if (!lane || lane.kind === 'main') { return { x: MAIN_HOME.x, y: cruiseAltitude(v, actorIndex), z: MAIN_HOME.z, ground: null }; }
    return baySpot(v, actorIndex);
  }

  function workerSpot(v, info, memo) {
    if (info.docked) { return baySpot(v, info.actor); }
    if (!info.present) { return null; }
    return info.step ? spotForStep(v, info.stepIndex, memo) : startSpot(v, info.actor);
  }

  /**
   * #609: UFOs at the same place share it side by side instead of stacking.
   * Present workers whose spots fall within CROWD_GAP of each other (on the
   * table plane) line up side by side across the viewer's line of sight, in
   * actor order, a saucer's width apart, at one altitude; each keeps its
   * beam target. Returns the spots by actor.
   */
  // A main saucer is 0.17 wide (0.036 ring radius x 2.3): a clear gap between rims.
  var CROWD_GAP = 0.22;
  var CROWD_TAG_GAP = 0.02;

  function crowdSpots(v, workers, memo) {
    var spots = {};
    var free = [];
    workers.forEach(function (info) {
      if (!info || info.docked || !info.present) { return; }
      var spot = workerSpot(v, info, memo);
      spots[info.actor] = spot;
      if (spot) { free.push(info.actor); }
    });
    crowdGroups(spots, free).forEach(function (group) {
      // Across the line of sight from the viewer to this crowd, not to the table's centre.
      spreadGroup(spots, group, viewerRight(v, spots[group[0]]));
    });
    return spots;
  }

  /** The actors whose spots touch, chained: a sees b, b sees c puts all three together. */
  function crowdGroups(spots, actors) {
    var groups = [];
    actors.forEach(function (actor) {
      var spot = spots[actor];
      var home = groups.filter(function (group) {
        return group.some(function (other) { return Math.hypot(spots[other].x - spot.x, spots[other].z - spot.z) < CROWD_GAP; });
      });
      var merged = [actor];
      home.forEach(function (group) { merged = merged.concat(group); groups.splice(groups.indexOf(group), 1); });
      groups.push(merged.sort(function (a, b) { return a - b; }));
    });
    return groups.filter(function (group) { return group.length > 1; });
  }

  /** In a row across the viewer's line of sight, a saucer's gap apart, round the group's centre. */
  function spreadGroup(spots, group, right) {
    var n = group.length;
    var across = right || { x: 1, z: 0 };
    var cx = group.reduce(function (sum, actor) { return sum + spots[actor].x; }, 0) / n;
    var cz = group.reduce(function (sum, actor) { return sum + spots[actor].z; }, 0) / n;
    // One altitude for the whole row (the highest of them): side by side, not a staircase.
    var top = group.reduce(function (best, actor) { return spots[actor].y > spots[best].y ? actor : best; }, group[0]);
    var cy = spots[top].y;
    group.forEach(function (actor, k) {
      var offset = (k - (n - 1) / 2) * CROWD_GAP;
      var spot = spots[actor];
      spots[actor] = {
        x: cx + across.x * offset, y: cy, z: cz + across.z * offset, ground: spot.ground,
        crowded: true, crowdRank: k, laneActor: top, crowd: { actors: group.slice(), x: cx, z: cz, right: { x: across.x, z: across.z } },
      };
    });
  }

  /**
   * Where each name tag of a crowd goes: ranks alternate above and below the
   * saucers (0 above, 1 below, 2 above...), and the tags of one row sit side
   * by side in rank order round the crowd's centre, so no two texts cover each
   * other. Stacking them upward climbed into the legend band (#609).
   * Returns per rank { along, below }, `along` on the row's right axis.
   */
  function crowdTagLayout(widths) {
    var rows = [[], []];
    widths.forEach(function (width, rank) { rows[rank % 2].push(rank); });
    var layout = [];
    rows.forEach(function (ranks, row) {
      var total = ranks.reduce(function (sum, rank) { return sum + widths[rank]; }, 0) + CROWD_TAG_GAP * Math.max(0, ranks.length - 1);
      var cursor = -total / 2;
      ranks.forEach(function (rank) {
        layout[rank] = { along: cursor + widths[rank] / 2, below: row === 1 };
        cursor += widths[rank] + CROWD_TAG_GAP;
      });
    });
    return layout;
  }

  /** Shows a worker parked in its bay (docked: lit, no name tag) or hides it. */
  function showDocked(v, worker, info) {
    worker.present = false;
    worker.docked = true;
    worker.landing = false;
    worker.group.visible = true;
    setNodeVisible(worker.tag, false);
    var bay = baySpot(v, info.actor);
    worker.rest = bay;
    setWorkerPosition(worker, bay);
  }

  function setWorkerPosition(worker, point) {
    worker.group.position.set(point.x, point.y + WORKER_HOVER, point.z);
  }

  /** Seek: every worker straight to where the playhead puts it; trail rebuilt. */
  function placeWorkersAt(v, index, workers) {
    var memo = {};
    var spots = crowdSpots(v, workers, memo);
    workers.forEach(function (info) {
      var worker = info.present || info.docked ? ensureWorker(v, info.actor) : v.workers?.[info.actor];
      if (!worker) { return; }
      worker.hop = null;
      worker.route = null;
      worker.landing = false;
      worker.pop = 1;
      if (info.docked) {
        showDocked(v, worker, info);
        worker.group.scale.setScalar(worker.scale);
        return;
      }
      worker.docked = false;
      worker.present = info.present;
      var spot = spots[info.actor] || workerSpot(v, info, memo);
      if (spot) { worker.rest = spot; setWorkerPosition(worker, spot); }
      worker.group.scale.setScalar(worker.scale);
      worker.group.visible = info.present;
      setNodeVisible(worker.tag, info.present);
    });
    rebuildTrail(v, index, memo);
  }

  function rebuildTrail(v, index, memo) {
    var hops = [];
    var previous = {};
    var start = Math.max(0, index - TRAIL_HOPS * 2);
    for (var i = start; i <= index; i += 1) {
      var step = v.timeline.steps[i];
      if (!step || step.target.type === 'none') { continue; }
      var spot = spotForStep(v, i, memo);
      var from = previous[step.actor] || (step.actorPrev !== null ? spotForStep(v, step.actorPrev, memo) : startSpot(v, step.actor));
      // Each leg of the flight in the colour of what the UFO flew there to do.
      if (spot && from) { hops.push({ from: lift(from), to: lift(spot), color: actionColor(v, step) }); }
      previous[step.actor] = spot;
    }
    v.trail.hops = hops.slice(-TRAIL_HOPS);
    refreshTrail(v);
  }

  /** Trail points run just under the saucers' rims. */
  function lift(point) { return { x: point.x, y: point.y - 0.004, z: point.z }; }

  /**
   * Forward single step: the stepping worker hops to its new spot (the
   * transport waits for that hop). A delegate lights a sub-agent up in its
   * hangar bay; on its first step it taxis out to its pad and lifts off; a
   * finished sub-agent flies back, lands on its pad and rolls into its bay.
   * A sub-agent's step also sends a packet home along its radio link. Other
   * workers keep working where they are.
   */
  function animateWorkers(v, index, workers, step, durationMs, onDone) {
    var memo = {};
    var waited = false;
    var spots = crowdSpots(v, workers, memo);
    workers.forEach(function (info) {
      var worker = info.present || info.docked ? ensureWorker(v, info.actor) : v.workers?.[info.actor];
      if (!worker) { return; }
      var spot = spots[info.actor] || workerSpot(v, info, memo);
      var stepping = step && info.actor === step.actor;
      if (info.docked) {
        if (!worker.docked) {
          // Called in: the bay lights up and its saucer powers on.
          showDocked(v, worker, info);
          worker.pop = state.motion ? 0 : 1;
        }
        return;
      }
      if (!info.present) {
        if (worker.present && state.motion && worker.lane.kind !== 'main') {
          // Done: back to the airfield, down on its pad, into its bay.
          var pad = padSpot(v, info.actor);
          var from = worker.group.position;
          worker.landing = true;
          startRoute(v, worker, [
            { to: pad, share: 0.75, control: { x: pad.x, y: from.y, z: pad.z }, silent: true },
            { to: baySpot(v, info.actor), share: 0.25, silent: true }
          ], durationMs * 2.2, null, null, function () { parkWorker(v, worker); });
        } else {
          parkWorker(v, worker);
        }
        worker.present = false;
        worker.docked = false;
        return;
      }
      var appearing = !worker.present;
      var fromHangar = appearing && worker.lane.kind !== 'main';
      var wasShown = worker.group.visible;
      worker.present = true;
      worker.docked = false;
      worker.group.visible = true;
      setNodeVisible(worker.tag, true);
      if (appearing && !fromHangar) {
        // The main agent comes down from higher up.
        var origin = { x: spot.x, y: spot.y + 0.2, z: spot.z };
        worker.rest = origin;
        setWorkerPosition(worker, origin);
        worker.pop = state.motion ? 0 : 1;
      } else if (fromHangar && !wasShown) {
        worker.pop = state.motion ? 0 : 1;
      }
      if (fromHangar && (!worker.rest || !worker.rest.bay)) {
        // Never seen docked (a dataset without its delegate): it starts in its bay all the same.
        var bay = baySpot(v, info.actor);
        worker.rest = bay;
        setWorkerPosition(worker, bay);
      }
      if (!spot) { return; }
      var color = actionColor(v, info.step) || worker.color;
      if (!state.motion || samePoint(worker.rest, spot)) {
        if (worker.rest && !samePoint(worker.rest, spot) && stepping) { pushTrailHop(v, lift(worker.rest), lift(spot), color); }
        worker.rest = spot;
        setWorkerPosition(worker, spot);
        return;
      }
      if (fromHangar) {
        // Taxi to the pad, then a vertical lift-off curving into the cruise.
        var launchPad = padSpot(v, info.actor);
        worker.landing = true;
        startRoute(v, worker, [
          { to: launchPad, share: 0.3, silent: true },
          { to: spot, share: 0.7, control: { x: launchPad.x, y: spot.y, z: launchPad.z } }
        ], durationMs * 1.8, stepping ? onDone : null, color, function () { worker.landing = false; });
        if (stepping) { waited = true; }
        return;
      }
      if (stepping) {
        waited = true;
        startHop(v, worker, spot, durationMs, onDone, false, color);
      } else {
        startHop(v, worker, spot, durationMs * 1.4, null, false, color);
      }
    });
    if (step && v.timeline.actors[step.actor]?.kind !== 'main') { sendPacket(v, step.actor, durationMs * 3); }
    refreshTrail(v);
    if (!waited) {
      var arrived = step ? workerSpot(v, workers[step.actor] || {}, memo) : null;
      try {
        spawnArrivalEffects(v, step, durationMs * 2, arrived ? (arrived.ground || arrived) : null);
      } finally {
        onDone?.();
      }
    }
  }

  /** Back in its bay: hidden behind the closing doors. */
  function parkWorker(v, worker) {
    worker.landing = false;
    worker.docked = false;
    worker.route = null;
    // A hidden worker is not ticked: a hop left here would never land (nor release the transport).
    var orphan = worker.hop;
    worker.hop = null;
    worker.group.visible = false;
    setNodeVisible(worker.tag, false);
    orphan?.onDone?.();
  }

  function startHop(v, worker, to, durationMs, onDone, silent, color, control) {
    // From where it is now: a hop cut short by the next one does not jump back to its last landing.
    var from = worker.hop && worker.group ? { x: worker.group.position.x, y: worker.group.position.y - WORKER_HOVER, z: worker.group.position.z, ground: null } : (worker.rest || to);
    // A replaced hop still owes its callback (the transport may be waiting on it).
    var owed = worker.hop?.onDone;
    if (owed) { worker.hop.onDone = null; owed(); }
    worker.hop = { from: from, to: to, t: 0, eased: 0, dur: Math.max(140, durationMs), onDone: onDone, silent: !!silent, liftFrom: lift(from), liftTo: lift(to), color: color || worker.color, control: control || null };
  }

  /**
   * A flight in legs ({ to, share, control?, silent? }) over `durationMs`:
   * `onDone` (the transport) fires when the last leg lands, `onEnd` after it.
   */
  function startRoute(v, worker, legs, durationMs, onDone, color, onEnd) {
    var queue = legs.map(function (leg) { return Object.assign({}, leg); });
    worker.route = { legs: queue, dur: durationMs, onDone: onDone, color: color, onEnd: onEnd };
    nextLeg(v, worker);
  }

  function nextLeg(v, worker) {
    var route = worker.route;
    var leg = route?.legs.shift();
    if (!leg) { return false; }
    var last = !route.legs.length;
    startHop(v, worker, leg.to, route.dur * leg.share, last ? route.onDone : null, leg.silent, route.color, leg.control);
    worker.hop.last = last;
    return true;
  }

  function tickWorkers(v, dt, timeMs, camera) {
    var moved = false;
    (v.workers || []).forEach(function (worker) {
      if (!worker || !worker.group.visible) { return; }
      worker.phase += dt / 1000;
      if (worker.hop) {
        var hop = worker.hop;
        hop.t = Math.min(1, hop.t + dt / hop.dur);
        hop.eased = easeInOutCubic(hop.t);
        var point = bezierPoint(hop.from, hop.control || hopControl(hop.from, hop.to), hop.to, hop.eased);
        var beforeX = worker.group.position.x;
        var beforeZ = worker.group.position.z;
        setWorkerPosition(worker, point);
        // Bank into the flight: tilt towards the direction of travel, by speed.
        var dx = worker.group.position.x - beforeX;
        var dz = worker.group.position.z - beforeZ;
        var speed = dt > 0 ? Math.hypot(dx, dz) / dt * 1000 : 0;
        var lean = Math.min(0.32, speed * 0.35);
        if (speed > 1e-4) {
          worker.bank.x = (dz / Math.hypot(dx, dz)) * lean;
          worker.bank.z = -(dx / Math.hypot(dx, dz)) * lean;
        }
        moved = true;
        if (hop.t >= 1) {
          worker.hop = null;
          worker.rest = hop.to;
          if (!hop.silent) {
            pushTrailHop(v, hop.liftFrom, hop.liftTo, hop.color);
          }
          if (hop.onDone) {
            try {
              spawnArrivalEffects(v, v.cityState?.current, hop.dur * 2, hop.to.ground || hop.to);
            } finally {
              // Whatever an effect throws, the transport waiting on this hop is released.
              hop.onDone();
            }
          }
          // A route flies on to its next leg; after its last one, its end.
          if (worker.route && !nextLeg(v, worker)) {
            var onEnd = worker.route.onEnd;
            worker.route = null;
            onEnd?.();
          }
        }
      } else if (worker.rest && !worker.docked) {
        // A building opening as an accordion (#412) rises under a hovering
        // UFO: the UFO climbs with the sky lane so the stack never swallows it.
        // In a crowd (#609) it keeps the row's lane, not its own.
        var laneOf = worker.rest.laneActor ?? worker.actor;
        var lane = worker.rest.ground && worker.rest.ground.file >= 0 ? cruiseAltitude(v, laneOf) : null;
        if (lane !== null && Math.abs(lane - worker.rest.y) > 0.0005) {
          worker.rest = Object.assign({}, worker.rest, { y: lane });
          if (!state.motion) { setWorkerPosition(worker, worker.rest); }
        }
        if (state.motion) {
          worker.group.position.y = worker.rest.y + WORKER_HOVER + Math.sin(worker.phase * 2.6) * 0.004;
        }
      }
      if (!worker.hop) {
        // Level out once it stops.
        var settle = state.motion ? Math.max(0, 1 - dt / 300) : 0;
        worker.bank.x *= settle;
        worker.bank.z *= settle;
      }
      worker.body.rotation.x = worker.bank.x;
      worker.body.rotation.z = worker.bank.z;
      if (state.motion) {
        worker.lights.rotation.y += dt / 350;
        worker.ring.rotation.y -= dt / 700;
      }
      var size = worker.scale;
      if (worker.pop < 1) {
        worker.pop = Math.min(1, worker.pop + dt / 420);
        size *= Math.max(0.01, easeOutBack(worker.pop));
      }
      worker.group.scale.setScalar(size);
      if (worker.tag?.object3D) {
        var p = worker.group.position;
        // Over the dome, still well under the legend layer.
        // In a crowd the name tags alternate above and below the saucers, side by side in each row (#609).
        var crowd = worker.rest?.crowded ? worker.rest.crowd : null;
        var tagX = p.x;
        var tagY = p.y + 0.06 * worker.scale;
        var tagZ = p.z;
        if (crowd) {
          var slot = crowdTagLayout(crowd.actors.map(function (actor) { return v.workers[actor]?.tagWidth || 0.3; }))[crowd.actors.indexOf(worker.actor)];
          if (slot) {
            tagX = crowd.x + crowd.right.x * slot.along;
            tagZ = crowd.z + crowd.right.z * slot.along;
            // Under the keel, as far below the saucer as the upper tag is above it.
            if (slot.below) { tagY = p.y - 0.06 * worker.scale; }
          }
        }
        // Its home; the placer (#611) nudges it aside when a roof, a saucer or a card covers it.
        placeLabel(v, 'ufo-tag:' + worker.actor, worker.tag, {
          width: worker.tagWidth || 0.3, height: 0.046 * 1.9, priority: LABEL_PRIORITY.ufoTag, candidates: UFO_TAG_CANDIDATES
        }, { x: tagX, y: tagY, z: tagZ });
        faceYaw(worker.tag, camera);
      }
      tickSkin(worker, dt, timeMs);
      tickMonitor(worker, dt, timeMs);
      tickBeam(v, worker, dt, timeMs);
      tickWorkerProps(v, worker, dt, timeMs, camera);
    });
    (v.workers || []).forEach(function (worker) {
      if (worker && !worker.group.visible && worker.beam) { worker.beam.level = 0; worker.beam.group.visible = false; }
    });
    if (moved) { refreshTrail(v); }
  }

  // Where a UFO's name tag may go when its home is covered, in tag sizes
  // (dx widths along the viewer's right, dy heights up), nearest first: the
  // common 'near' ring and the spots under the saucer, then a step further
  // out. Seen from above, the step label's card (three tags wide) lines up
  // with the saucer under it, and none of the near spots clears it (#611).
  var UFO_TAG_CANDIDATES = [
    [0, 0.6], [0.6, 0], [-0.6, 0], [0, 1.2], [0.6, 0.6], [-0.6, 0.6],
    [0, -0.6], [0.6, -0.6], [-0.6, -0.6],
    [0, -1.2], [1.15, -0.6], [-1.15, -0.6], [1.15, 0], [-1.15, 0], [0, -1.8], [1.7, -0.6], [-1.7, -0.6],
    [1.7, 0], [-1.7, 0], [1.15, -1.2], [-1.15, -1.2], [0, -2.4], [2.3, -0.6], [-2.3, -0.6], [2.3, 0], [-2.3, 0]
  ];

  /**
   * The tractor beam of a hovering UFO: fades in once it stops over a
   * target with a ground (a building, the test tower), out while it flies.
   * Follows the roof live, so a building growing under a write stays lit.
   */
  function tickBeam(v, worker, dt, timeMs) {
    var beam = worker.beam;
    if (!beam) { return; }
    var ground = !worker.hop && worker.present ? worker.rest?.ground : null;
    var on = !!(ground && ground.radius > 0);
    var target = on ? 1 : 0;
    beam.level = state.motion ? approach(beam.level, target, dt / 260) : target;
    beam.group.visible = beam.level > 0.01;
    if (!beam.group.visible) { return; }
    var opened = ground && ground.file >= 0 ? accordionTop(v, ground.file) : null;
    var floorY = ground ? (opened ? opened.y : (ground.file >= 0 ? v.city.getBuildingTop(ground.file).y : ground.y)) : beam.floorY;
    if (ground) { beam.floorY = floorY; beam.radius = ground.radius; beam.x = ground.x; beam.z = ground.z; }
    var p = worker.group.position;
    var topY = p.y - 0.008 * worker.scale;
    var length = Math.max(0.01, topY - floorY);
    var radius = beam.radius || 0.05;
    // The cone hangs straight under the saucer; the halo sits on the target's centre.
    beam.group.position.set(beam.x, floorY, beam.z);
    beam.cone.position.set(p.x - beam.x, length, p.z - beam.z);
    beam.cone.scale.set(radius, length, radius);
    beam.cone.material.color.set(worker.beamColor);
    beam.halo.material.color.set(worker.beamColor);
    beam.pulse.material.color.set(worker.beamColor);
    beam.halo.position.set(0, 0.004, 0);
    beam.halo.scale.setScalar(radius);
    var flicker = state.motion ? 0.03 * Math.sin(timeMs / 150 + worker.phase) : 0;
    beam.cone.material.opacity = (0.1 + flicker * 0.6) * beam.level;
    beam.halo.material.opacity = 0.85 * beam.level;
    // A ring of light running down the beam onto the roof, over and over.
    var k = state.motion ? ((timeMs + worker.phase * 1000) / 1100) % 1 : 0.85;
    beam.pulse.position.set((p.x - beam.x) * (1 - k), 0.004 + length * (1 - k), (p.z - beam.z) * (1 - k));
    beam.pulse.scale.setScalar(radius * (0.5 + 0.5 * k));
    beam.pulse.material.opacity = 0.7 * beam.level * Math.sin(k * Math.PI);
  }

  function approach(value, target, rate) {
    if (value < target) { return Math.min(target, value + rate); }
    return Math.max(target, value - rate);
  }

  // -- Per-worker action props (what the worker is doing right now) ------------

  function clearWorkerProps(v, worker) {
    worker.props.forEach(function (prop) {
      prop.object.parent?.remove(prop.object);
      disposeObject(prop.object);
    });
    worker.props = [];
    worker.propKey = '';
  }

  function addProp(v, worker, object, tick, parent) {
    if (!canSpawn(v)) { disposeObject(object); return null; }
    (parent || v.group).add(object);
    var prop = { object: object, tick: tick || null, age: 0 };
    worker.props.push(prop);
    return prop;
  }

  function bandGeometryOf(v) {
    return sharedGeometry(v, 'band', function () {
      var geometry = new (three().CylinderGeometry)(0.7071, 0.7071, 1, 4, 1, true);
      geometry.rotateY(Math.PI / 4);
      return geometry;
    });
  }

  function glowMaterial(color, opacity) {
    var T = three();
    return new T.MeshBasicMaterial({ color: color, transparent: true, opacity: opacity, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending });
  }

  /** Height of a file before and after one write step (for the new-floor stack). */
  function writeHeights(v, step, fileIndex) {
    var file = v.files[fileIndex];
    var plan = v.timeline.writePlan[fileIndex];
    if (!plan) { return null; }
    var previousShare = 0;
    var hadPrevious = false;
    Object.keys(plan.shares).forEach(function (key) {
      if (Number(key) < step.index) { previousShare = Math.max(previousShare, plan.shares[key]); hadPrevious = true; }
    });
    var share = plan.shares[step.index] === undefined ? 1 : plan.shares[step.index];
    var before = file.created && !hadPrevious ? 0 : heightForLoc(file, plan.baseLoc + plan.totalDelta * previousShare);
    var after = heightForLoc(file, plan.baseLoc + plan.totalDelta * share);
    return { before: before, after: after };
  }

  /**
   * The span a read scans, live: the opened accordion stack while it is out
   * (its first floor's foot to its top), else the folded building.
   */
  function readSpan(v, fileIndex) {
    var opened = accordionTop(v, fileIndex);
    var open = v.accordion;
    if (opened && open?.layout) {
      var eased = easeInOutCubic(Math.max(0, Math.min(1, open.t)));
      return { top: opened.y, bottom: v.baseY[fileIndex] + open.layout.lift * eased };
    }
    return { top: v.city.getBuildingTop(fileIndex).y, bottom: v.city.getBuildingBase(fileIndex).y };
  }

  function buildReadProps(v, worker, step) {
    var T = three();
    var fileIndex = step.files[0];
    if (fileIndex === undefined) { return; }
    var top = v.city.getBuildingTop(fileIndex);
    var base = v.city.getBuildingBase(fileIndex);
    var foot = v.city.getFootprint(fileIndex);
    var height = Math.max(0.03, top.y - base.y);
    // The UFO's beam (read colour) is the scanning cone. A bright band sweeps
    // down the building, top to base, with a soft wake above it: the part
    // already read. On an opened accordion it scans the opened stack (#594).
    // First pass paced to the step, then it keeps looping while the read lasts.
    var pace = effectPace();
    var firstPass = 900 * pace;
    var cycle = 1500 * pace;
    var sweep = new T.Mesh(bandGeometryOf(v), glowMaterial(COLORS.read, 0.95));
    sweep.scale.set(foot.w + 0.02, 0.006, foot.d + 0.02);
    sweep.position.set(top.x, top.y, top.z);
    var wake = new T.Mesh(unitBoxGeometry(v), glowMaterial(COLORS.read, 0));
    wake.position.set(top.x, top.y, top.z);
    var group = new T.Group();
    group.add(wake, sweep);
    addProp(v, worker, group, function (prop) {
      var span = readSpan(v, fileIndex);
      var tall = Math.max(0.01, span.top - span.bottom);
      var k = 0.5;
      var fade = 1;
      if (state.motion) {
        if (prop.age < firstPass) {
          k = easeInOutCubic(prop.age / firstPass);
        } else {
          var u = ((prop.age - firstPass) % cycle) / cycle;
          // Scan for 80 % of the cycle, then the wake fades before the next pass.
          k = u < 0.8 ? easeInOutCubic(u / 0.8) : 1;
          fade = u < 0.8 ? 1 : 1 - (u - 0.8) / 0.2;
        }
      }
      var y = span.top - tall * k;
      sweep.position.y = y;
      sweep.material.opacity = 0.95 * fade;
      var wakeH = Math.max(0.001, span.top - y);
      wake.scale.set(foot.w + 0.012, wakeH, foot.d + 0.012);
      wake.position.y = y + wakeH / 2;
      wake.material.opacity = 0.3 * fade;
    });
    if (accordionOwns(v, step, fileIndex)) { return; }
    if (Number(step.line) > 0) {
      var loc = Math.max(1, v.files[fileIndex].loc, Number(step.line));
      var share = Math.min(1, Math.max(0, Number(step.line) / loc));
      var band = new T.Mesh(bandGeometryOf(v), new T.MeshBasicMaterial({ color: '#a5f3fc', side: T.DoubleSide }));
      band.scale.set(foot.w + 0.016, Math.max(0.008, height * 0.06), foot.d + 0.016);
      band.position.set(top.x, top.y - height * share, top.z);
      addProp(v, worker, band, null);
    }
  }

  function buildSearchProps(v, worker, step) {
    var T = three();
    var origin = worker.rest || centroidOf(v, step.files);
    // Radar ripple across the table from under the worker.
    [0, 0.5].forEach(function (offset) {
      var ring = new T.Mesh(sharedRingGeometry(v), glowMaterial(COLORS.search, 0));
      ring.position.set(origin.x, 0.014, origin.z);
      addProp(v, worker, ring, function (prop) {
        var k = state.motion ? ((prop.age / 1600) + offset) % 1 : 0.6;
        ring.scale.setScalar(0.05 + 0.95 * k);
        ring.material.opacity = 0.8 * (1 - k);
      });
    });
    // Every match gets a beacon (#457): a tall beam with a bright bulb and a
    // glowing cap on its roof, so a search reads at a glance from across the
    // room. They stay lit, softly pulsing, for as long as the search lasts.
    step.files.slice(0, 24).forEach(function (fileIndex, order) {
      var top = v.city.getBuildingTop(fileIndex);
      var foot = v.city.getFootprint(fileIndex);
      var beacon = new T.Group();
      var cap = new T.Mesh(unitBoxGeometry(v), glowMaterial(COLORS.search, 0.55));
      cap.scale.set(foot.w + 0.03, 0.012, foot.d + 0.03);
      cap.position.y = 0.006;
      var beam = new T.Mesh(unitBoxGeometry(v), glowMaterial(COLORS.search, 0.9));
      beam.scale.set(0.014, 0.34, 0.014);
      beam.position.y = 0.17;
      var bulb = new T.Sprite(new T.SpriteMaterial({ map: glowTexture(v), color: COLORS.search, transparent: true, depthWrite: false, blending: T.AdditiveBlending }));
      bulb.scale.set(0.13, 0.13, 0.13);
      bulb.position.y = 0.35;
      beacon.add(cap, beam, bulb);
      beacon.position.set(top.x, top.y, top.z);
      var delay = order * 60;
      addProp(v, worker, beacon, function (prop) {
        if (!state.motion) { beacon.scale.set(1, 1, 1); return; }
        var t = Math.max(0, prop.age - delay);
        var rise = easeOutBack(Math.min(1, t / 320));
        var pulse = 0.75 + 0.25 * Math.sin(t / 260);
        beam.scale.y = 0.34 * Math.max(0.01, rise);
        beam.position.y = 0.17 * Math.max(0.01, rise);
        bulb.position.y = 0.35 * Math.max(0.01, rise);
        bulb.material.opacity = pulse;
        cap.material.opacity = 0.35 + 0.3 * pulse;
      });
    });
  }

  function buildWriteProps(v, worker, step) {
    var T = three();
    step.files.slice(0, 3).forEach(function (fileIndex) {
      // An opened building shows the write on its lit floor instead.
      if (accordionOwns(v, step, fileIndex)) { return; }
      var heights = writeHeights(v, step, fileIndex);
      if (!heights || heights.after <= heights.before + 0.004) { return; }
      var base = v.city.getBuildingBase(fileIndex);
      var foot = v.city.getFootprint(fileIndex);
      var grow = heights.after - heights.before;
      var floors = Math.max(1, Math.min(10, Math.round(grow / 0.016)));
      var pitch = grow / floors;
      var created = v.files[fileIndex].created && heights.before === 0;
      var color = created ? COLORS.created : COLORS.write;
      var stack = new T.Group();
      var material = new T.MeshStandardMaterial({ color: color, roughness: 0.5, flatShading: true, emissive: created ? '#14532d' : '#7c2d12', emissiveIntensity: 0.35, transparent: true, opacity: 1 });
      var slabs = [];
      for (var i = 0; i < floors; i += 1) {
        var slab = new T.Mesh(unitBoxGeometry(v), material);
        slab.scale.set(foot.w + 0.008, pitch * 0.78, foot.d + 0.008);
        slab.position.set(0, heights.before + pitch * (i + 0.5), 0);
        slab.userData.rest = heights.before + pitch * (i + 0.5);
        slab.userData.landed = !state.motion;
        slab.visible = !state.motion;
        stack.add(slab);
        slabs.push(slab);
      }
      stack.position.set(base.x, base.y, base.z);
      // New floors are lowered from above, one after another, and land with a
      // small puff (#594): delivered by the crane rather than scaled in place.
      var pace = effectPace();
      var stagger = 110 * pace;
      var drop = 300 * pace;
      var fall = 0.09 + Math.min(0.12, grow * 0.5);
      addProp(v, worker, stack, function (prop) {
        slabs.forEach(function (slab, i) {
          var rest = slab.userData.rest;
          if (!state.motion) { slab.visible = true; slab.position.y = rest; return; }
          var u = (prop.age - i * stagger) / drop;
          slab.visible = u > 0;
          if (u <= 0) { return; }
          var t = Math.min(1, u);
          slab.position.y = rest + fall * (1 - t * t);
          if (t >= 1 && !slab.userData.landed) {
            slab.userData.landed = true;
            var radius = Math.max(foot.w, foot.d) * 0.62;
            pulseRing(v, { x: base.x, y: base.y + rest - pitch * 0.39, z: base.z }, color, radius, radius * 1.5, 260 * pace);
          }
        });
      });
    });
  }

  function buildBadgeProp(v, worker, kind, pulse) {
    var T = three();
    var sprite = new T.Sprite(new T.SpriteMaterial({ map: badgeTexture(v, kind), transparent: true, depthWrite: false }));
    var size = kind === 'bubble' ? 0.075 : 0.07;
    sprite.scale.set(size, kind === 'bubble' ? size * 0.75 : size, 1);
    // Beside the saucer, above its rim and below the legend layer.
    sprite.position.set(0, 0.09, 0);
    // A post holding the "!" sign up, like a placard.
    var holder = new T.Group();
    holder.add(sprite);
    if (kind !== 'bubble') {
      var post = new T.Mesh(unitBoxGeometry(v), new T.MeshBasicMaterial({ color: '#94a3b8' }));
      post.scale.set(0.003, 0.07, 0.003);
      post.position.set(0, 0.045, 0);
      holder.add(post);
    }
    addProp(v, worker, holder, function (prop, dt, timeMs) {
      var p = worker.group.position;
      holder.position.set(p.x + 0.05 * worker.scale, p.y, p.z);
      holder.scale.setScalar(worker.scale * 0.8);
      if (!state.motion) { return; }
      if (pulse) {
        var k = 1 + 0.18 * Math.abs(Math.sin(timeMs / 260));
        sprite.scale.set(size * k, size * k, 1);
      } else {
        sprite.position.y = 0.09 + Math.sin(timeMs / 400) * 0.006;
      }
    });
  }

  // -- Skins: the UFO dresses for what it is doing ------------------------------
  //
  // Hull and dome take the action's colour (the rim ring and the name tag keep
  // the agent's own colour, so several agents still read apart) and the saucer
  // wears an accessory: reading glasses on a read, a magnifying glass on a
  // search, a hard hat on a write, a rotating beacon on a run, thought orbs
  // while thinking, an hourglass while waiting, two antennas on a delegate.

  var SKIN_KINDS = ['read', 'search', 'write', 'execute', 'think', 'wait', 'delegate', 'control', 'mcp'];

  /**
   * The skin of a step: { kind, color }; idle is the agent's own colour.
   * `controlling`: a delegate whose sub-agents are still docked or out wears
   * the control outfit (headset and a turning radar dish).
   */
  function skinFor(v, worker, step, controlling) {
    if (!step) { return { kind: 'idle', color: worker.color }; }
    if (controlling && step.kind === 'delegate') { return { kind: 'control', color: kindColor('delegate') }; }
    var kind = step.kind;
    if (kind === 'execute') { return { kind: 'execute', color: step.failed ? COLORS.executeFailed : COLORS.executeOk }; }
    if (kind === 'write') {
      // Writing a new file: the same green as its foundation and scaffold.
      // Decided from the step itself (no earlier write to the file), so the
      // live skin and a trail rebuilt after a seek agree.
      var created = (step.files || []).some(function (fileIndex) {
        if (!v.files[fileIndex]?.created) { return false; }
        var shares = v.timeline?.writePlan?.[fileIndex]?.shares || {};
        return !Object.keys(shares).some(function (key) { return Number(key) < step.index; });
      });
      return { kind: 'write', color: created ? COLORS.created : COLORS.write };
    }
    if (kind === 'mcp') { return { kind: 'mcp', color: step.failed ? COLORS.failed : COLORS.mcp }; }
    if (kind === 'read' || kind === 'search' || kind === 'think' || kind === 'wait' || kind === 'delegate') {
      return { kind: kind, color: kindColor(kind, step.failed && kind !== 'wait') };
    }
    return { kind: 'think', color: COLORS.think };
  }

  function skinMaterial(v, color, options) {
    var T = three();
    return track(v, new T.MeshStandardMaterial(Object.assign({ color: color, roughness: 0.45, metalness: 0.2, flatShading: true }, options || {})));
  }

  /** Builds an accessory once per worker and kind; returns { group, tick }. */
  function buildOutfit(v, kind) {
    var T = three();
    var group = new T.Group();
    var tick = null;
    var dark = skinMaterial(v, '#0f172a', { metalness: 0.6, roughness: 0.3 });
    if (kind === 'read') {
      // Round reading glasses across the front of the dome.
      var lens = track(v, new T.MeshBasicMaterial({ color: '#e0f2fe', transparent: true, opacity: 0.45, depthWrite: false }));
      var rim = new T.TorusGeometry(0.0052, 0.0011, 6, 18);
      var disc = new T.CircleGeometry(0.0052, 18);
      [-1, 1].forEach(function (side) {
        var frame = new T.Mesh(track(v, rim), dark);
        frame.position.set(side * 0.0062, 0.0105, 0.0128);
        var glassDisc = new T.Mesh(track(v, disc), lens);
        glassDisc.position.copy(frame.position);
        glassDisc.position.z += 0.0002;
        var arm = new T.Mesh(track(v, new T.BoxGeometry(0.0012, 0.0012, 0.009)), dark);
        arm.position.set(side * 0.0112, 0.0105, 0.0085);
        group.add(frame, glassDisc, arm);
      });
      var bridge = new T.Mesh(track(v, new T.BoxGeometry(0.0028, 0.0011, 0.0011)), dark);
      bridge.position.set(0, 0.0112, 0.0128);
      group.add(bridge);
    } else if (kind === 'search') {
      // A magnifying glass held out to the side, sweeping.
      var holder = new T.Group();
      var ring = new T.Mesh(track(v, new T.TorusGeometry(0.0085, 0.0016, 8, 24)), skinMaterial(v, '#e2e8f0', { metalness: 0.7, roughness: 0.25 }));
      var glassFace = new T.Mesh(track(v, new T.CircleGeometry(0.0085, 24)), track(v, new T.MeshBasicMaterial({ color: '#ede9fe', transparent: true, opacity: 0.4, side: T.DoubleSide, forceSinglePass: true, depthWrite: false })));
      var handle = new T.Mesh(track(v, new T.CylinderGeometry(0.0014, 0.0018, 0.014, 8)), dark);
      handle.position.y = -0.0155;
      holder.add(ring, glassFace, handle);
      holder.position.set(0.04, 0.006, 0.004);
      holder.rotation.z = -0.5;
      group.add(holder);
      tick = function (timeMs) { holder.rotation.y = state.motion ? Math.sin(timeMs / 380) * 0.7 : 0; };
    } else if (kind === 'write') {
      // A construction hard hat on the dome.
      var hat = skinMaterial(v, '#facc15', { roughness: 0.35 });
      var crown = new T.Mesh(track(v, new T.SphereGeometry(0.0158, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2)), hat);
      crown.position.y = 0.0075;
      var brim = new T.Mesh(track(v, new T.CylinderGeometry(0.0205, 0.0205, 0.0016, 24)), hat);
      brim.position.set(0, 0.0078, 0.002);
      var ridge = new T.Mesh(track(v, new T.BoxGeometry(0.0026, 0.0035, 0.03)), hat);
      ridge.position.y = 0.0222;
      group.add(crown, brim, ridge);
    } else if (kind === 'execute') {
      // A rotating beacon light on top: the test is running.
      var base = new T.Mesh(track(v, new T.CylinderGeometry(0.0045, 0.0055, 0.004, 12)), dark);
      base.position.y = 0.0205;
      var bulbMaterial = track(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9 }));
      var bulb = new T.Mesh(track(v, new T.SphereGeometry(0.0042, 12, 8)), bulbMaterial);
      bulb.position.y = 0.0255;
      var flare = new T.Mesh(track(v, new T.ConeGeometry(0.009, 0.03, 10, 1, true)), track(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending })));
      flare.rotation.z = Math.PI / 2;
      flare.position.set(0.015, 0, 0);
      var spinner = new T.Group();
      spinner.position.y = 0.0255;
      spinner.add(flare);
      group.add(base, bulb, spinner);
      group.userData.tint = [bulbMaterial, flare.material];
      tick = function (timeMs) { spinner.rotation.y = state.motion ? timeMs / 160 : 0.6; };
    } else if (kind === 'think') {
      // Thought orbs circling the dome.
      var orbs = new T.Group();
      var orbMaterial = track(v, new T.MeshBasicMaterial({ color: '#f8fafc' }));
      [0.0028, 0.0036, 0.0046].forEach(function (radius, i) {
        var orb = new T.Mesh(track(v, new T.SphereGeometry(radius, 10, 8)), orbMaterial);
        var angle = (i / 3) * Math.PI * 2;
        orb.position.set(Math.cos(angle) * 0.022, 0.016 + i * 0.003, Math.sin(angle) * 0.022);
        orbs.add(orb);
      });
      group.add(orbs);
      tick = function (timeMs) { orbs.rotation.y = state.motion ? timeMs / 900 : 0; };
    } else if (kind === 'wait') {
      // An hourglass on top, turning over every few seconds.
      var sand = skinMaterial(v, '#fde68a', { emissive: '#b45309', emissiveIntensity: 0.4 });
      var frameMaterial = skinMaterial(v, '#78350f', { roughness: 0.6 });
      var glassGroup = new T.Group();
      var top = new T.Mesh(track(v, new T.ConeGeometry(0.0062, 0.0075, 12)), sand);
      top.rotation.x = Math.PI;
      top.position.y = 0.0038;
      var bottom = new T.Mesh(track(v, new T.ConeGeometry(0.0062, 0.0075, 12)), sand);
      bottom.position.y = -0.0038;
      var capA = new T.Mesh(track(v, new T.CylinderGeometry(0.0075, 0.0075, 0.0015, 12)), frameMaterial);
      capA.position.y = 0.0083;
      var capB = capA.clone();
      capB.position.y = -0.0083;
      glassGroup.add(top, bottom, capA, capB);
      glassGroup.position.y = 0.034;
      glassGroup.scale.setScalar(1.4);
      group.add(glassGroup);
      tick = function (timeMs) {
        if (!state.motion) { glassGroup.rotation.z = 0; return; }
        var phase = (timeMs / 2600) % 1;
        glassGroup.rotation.z = phase > 0.8 ? Math.PI * easeInOutCubic((phase - 0.8) / 0.2) : 0;
      };
    } else if (kind === 'delegate') {
      // Two antennas with blinking tips: calling a helper in.
      var tipMaterial = track(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 1 }));
      [-1, 1].forEach(function (side) {
        var mast = new T.Mesh(track(v, new T.CylinderGeometry(0.0008, 0.0008, 0.02, 6)), dark);
        mast.position.set(side * 0.006, 0.024, 0);
        mast.rotation.z = -side * 0.35;
        var tip = new T.Mesh(track(v, new T.SphereGeometry(0.0026, 8, 6)), tipMaterial);
        tip.position.set(side * 0.0095, 0.0335, 0);
        group.add(mast, tip);
      });
      tick = function (timeMs) { tipMaterial.opacity = state.motion ? 0.45 + 0.55 * Math.abs(Math.sin(timeMs / 220)) : 1; };
    } else if (kind === 'control') {
      // A headset over the dome with a boom mic, and a radar dish turning on top.
      var band = new T.Mesh(track(v, new T.TorusGeometry(0.0155, 0.0014, 6, 24, Math.PI)), dark);
      band.position.y = 0.0075;
      var cups = skinMaterial(v, '#e2e8f0', { metalness: 0.5, roughness: 0.3 });
      [-1, 1].forEach(function (side) {
        var cup = new T.Mesh(track(v, new T.CylinderGeometry(0.0045, 0.0045, 0.003, 12)), cups);
        cup.rotation.z = Math.PI / 2;
        cup.position.set(side * 0.0158, 0.0078, 0);
        group.add(cup);
      });
      var boom = new T.Mesh(track(v, new T.CylinderGeometry(0.0007, 0.0007, 0.012, 6)), dark);
      boom.rotation.x = Math.PI / 2;
      boom.rotation.y = 0.5;
      boom.position.set(0.0135, 0.0055, 0.006);
      var dishPivot = new T.Group();
      dishPivot.position.y = 0.0235;
      var mast2 = new T.Mesh(track(v, new T.CylinderGeometry(0.0009, 0.0009, 0.008, 6)), dark);
      mast2.position.y = -0.004;
      var dish = new T.Mesh(track(v, new T.SphereGeometry(0.0075, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2.6)), skinMaterial(v, '#f8fafc', { side: T.DoubleSide, metalness: 0.4, roughness: 0.3 }));
      dish.rotation.x = -Math.PI / 2.4;
      dishPivot.add(mast2, dish);
      group.add(band, boom, dishPivot);
      tick = function (timeMs) { dishPivot.rotation.y = state.motion ? timeMs / 500 : 0.8; };
    } else if (kind === 'mcp') {
      // A satellite dish aimed at the server's planet (mcpSky.js aims it).
      tick = buildMcpOutfit(v, group, dark);
    }
    group.name = 'agentFlowSkin-' + kind;
    return { group: group, tick: tick };
  }

  /** The colour of the action a step does (its skin colour): rings, trail. */
  function actionColor(v, step) {
    return step ? skinFor(v, { color: actorColor(step.actor) }, step).color : null;
  }

  /** Dresses a worker for a step (or idle): action colour plus accessory. */
  function setWorkerSkin(v, worker, step, controlling) {
    var skin = skinFor(v, worker, step, controlling);
    var key = skin.kind + ':' + skin.color;
    if (worker.skin.key === key) { return; }
    var T = three();
    worker.skin.key = key;
    worker.skin.kind = skin.kind;
    worker.skin.from = new T.Color(worker.skin.color);
    worker.skin.color = skin.color;
    worker.skin.t = state.motion && worker.group.visible ? 0 : 1;
    Object.keys(worker.skin.outfits).forEach(function (kind) { worker.skin.outfits[kind].group.visible = false; });
    if (skin.kind !== 'idle') {
      var outfit = worker.skin.outfits[skin.kind];
      if (!outfit) {
        outfit = buildOutfit(v, skin.kind);
        worker.skin.outfits[skin.kind] = outfit;
        worker.body.add(outfit.group);
      }
      outfit.group.visible = true;
      (outfit.group.userData.tint || []).forEach(function (material) { material.color.set(skin.color); });
      outfit.pop = worker.skin.t;
    }
    worker.beamColor = skin.color;
    paintSkin(worker);
  }

  /** Blends hull and dome from the previous action colour to the current one. */
  function paintSkin(worker) {
    var T = three();
    var target = new T.Color(worker.skin.color);
    var colour = worker.skin.from ? worker.skin.from.clone().lerp(target, easeInOutCubic(worker.skin.t)) : target;
    var hex = '#' + colour.getHexString();
    worker.materials.paint.color.set(mixHex(hex, '#cbd5e1', 0.3));
    worker.materials.glass.color.set(mixHex(hex, '#ffffff', 0.55));
    worker.materials.glass.emissive.set(hex);
    worker.materials.under.color.set(mixHex(hex, '#ffffff', 0.25));
    // The rim ring, its lamps and the glow follow the action too; the agent
    // keeps its own colour on the name tag's stripe.
    worker.materials.ring.color.set(hex);
    worker.materials.lamp.color.set(mixHex(hex, '#ffffff', 0.4));
    worker.materials.glow.color.set(hex);
  }

  function tickSkin(worker, dt, timeMs) {
    var skin = worker.skin;
    if (skin.t < 1) {
      skin.t = Math.min(1, skin.t + dt / 320);
      paintSkin(worker);
    }
    var outfit = skin.kind && skin.kind !== 'idle' ? skin.outfits[skin.kind] : null;
    if (!outfit) { return; }
    if (outfit.pop < 1) {
      outfit.pop = Math.min(1, outfit.pop + dt / 360);
      outfit.group.scale.setScalar(Math.max(0.01, easeOutBack(outfit.pop)));
    } else {
      outfit.group.scale.setScalar(1);
    }
    outfit.tick?.(timeMs);
  }

  /**
   * Monitoring on the fly: a worker that works on while its sub-agents are
   * out keeps its action outfit and adds a watch kit on the back of the hull,
   * a mast with a turning radar dish, and a radar ring sweeping out from
   * under the saucer. The radio links and report packets already follow its
   * UFO (airfield.js), so it is seen watching them wherever it works.
   */
  function buildMonitorKit(v, worker) {
    var T = three();
    var color = kindColor('delegate');
    var kit = new T.Group();
    kit.name = 'agentFlowMonitorKit';
    var dark = skinMaterial(v, '#1e293b', { metalness: 0.6, roughness: 0.4 });
    var mast = new T.Mesh(track(v, new T.CylinderGeometry(0.0009, 0.0009, 0.018, 6)), dark);
    mast.position.set(0, 0.012, -0.022);
    var pivot = new T.Group();
    pivot.position.set(0, 0.022, -0.022);
    var dish = new T.Mesh(track(v, new T.SphereGeometry(0.0068, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2.6)), skinMaterial(v, '#f8fafc', { side: T.DoubleSide, metalness: 0.4, roughness: 0.3 }));
    dish.rotation.x = -Math.PI / 2.4;
    var lamp = new T.Mesh(track(v, new T.SphereGeometry(0.0022, 8, 6)), track(v, new T.MeshBasicMaterial({ color: color, transparent: true })));
    lamp.position.y = 0.004;
    pivot.add(dish, lamp);
    var sweepMaterial = track(v, new T.MeshBasicMaterial({ color: color, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending }));
    var sweep = new T.Mesh(track(v, new T.TorusGeometry(0.04, 0.0012, 6, 40)), sweepMaterial);
    sweep.rotation.x = Math.PI / 2;
    sweep.position.y = -0.004;
    kit.add(mast, pivot, sweep);
    kit.visible = false;
    worker.body.add(kit);
    return { group: kit, pivot: pivot, lamp: lamp, sweep: sweep, phase: 0 };
  }

  function setWorkerMonitor(v, worker, monitoring) {
    worker.monitoring = !!monitoring;
    if (!worker.monitoring && !worker.monitor) { return; }
    worker.monitor = worker.monitor || buildMonitorKit(v, worker);
    worker.monitor.group.visible = worker.monitoring;
  }

  function tickMonitor(worker, dt, timeMs) {
    var kit = worker.monitor;
    if (!kit || !kit.group.visible) { return; }
    kit.pivot.rotation.y = state.motion ? timeMs / 450 : 0.8;
    kit.lamp.material.opacity = state.motion ? 0.45 + 0.55 * Math.abs(Math.sin(timeMs / 260)) : 1;
    if (!state.motion) {
      kit.sweep.scale.setScalar(1.25);
      kit.sweep.material.opacity = 0.45;
      return;
    }
    kit.phase = (kit.phase + dt / 1500) % 1;
    kit.sweep.scale.setScalar(1 + kit.phase * 1.4);
    kit.sweep.material.opacity = 0.6 * (1 - kit.phase);
  }

  /** (Re)builds a worker's props when its current action changes. */
  function syncWorkerProps(v, worker, info) {
    var step = info.active ? info.step : null;
    var key = step ? step.index + ':' + step.status + ':' + (state.motion ? 1 : 0) + ':' + (info.controlling ? 'c' : '') : 'idle';
    if (worker.propKey === key) { return; }
    clearWorkerProps(v, worker);
    worker.propKey = key;
    setWorkerSkin(v, worker, step, info.controlling);
    if (!step || !worker.group.visible) { return; }
    if (step.kind === 'read') { buildReadProps(v, worker, step); }
    if (step.kind === 'search') { buildSearchProps(v, worker, step); }
    if (step.kind === 'write') { buildWriteProps(v, worker, step); }
    if (step.kind === 'think') { buildBadgeProp(v, worker, 'bubble', false); }
    if (step.kind === 'wait') { buildBadgeProp(v, worker, step.failed ? 'rejected' : 'wait', step.status === 'running' || !step.failed); }
  }

  function tickWorkerProps(v, worker, dt, timeMs, camera) {
    worker.props.forEach(function (prop) {
      prop.age += dt;
      prop.tick?.(prop, dt, timeMs, camera);
    });
  }

  // -- Site state from the playhead -------------------------------------------

  /** Files written in a turn up to (and including) a step. */
  function writtenInTurn(v, step) {
    var files = {};
    for (var i = step.index; i >= 0; i -= 1) {
      var other = v.timeline.steps[i];
      if (other.turn !== step.turn) { break; }
      if (other.kind === 'write') { other.files.forEach(function (fileIndex) { files[fileIndex] = true; }); }
    }
    return Object.keys(files).map(Number);
  }

  /**
   * Everything the playhead implies on the site: scaffolds on active writes,
   * foundations under created files, hazard stripes on blind writes, amber
   * tape round unread dependents, red tape after a failed run, the tower
   * state and each worker's props.
   */
  function syncSite(v, cityState, workers) {
    var scaffolds = {};
    var warning = {};
    var tower = 'idle';
    workers.forEach(function (info) {
      if (!info.active || !info.step) { return; }
      var step = info.step;
      if (step.kind === 'write') {
        step.files.forEach(function (fileIndex) {
          // A file the step deletes is torn down, not built: no scaffold, no crane (#594).
          if (step.deletes && step.deletes.indexOf(fileIndex) >= 0) { return; }
          var created = v.files[fileIndex].created && cityState.files[fileIndex]?.touches.writes <= 1;
          scaffolds[fileIndex] = created ? COLORS.created : '#fdba74';
        });
      }
      if (step.kind === 'execute') {
        tower = step.failed ? 'failed' : 'ok';
        if (step.failed) { writtenInTurn(v, step).forEach(function (fileIndex) { warning[fileIndex] = true; }); }
      }
    });
    v.city.scaffoldIndexes().forEach(function (fileIndex) {
      if (!scaffolds[fileIndex]) { v.city.removeScaffold(fileIndex); }
    });
    Object.keys(scaffolds).forEach(function (key) {
      v.city.addScaffold(Number(key), { color: scaffolds[key], crane: true });
    });
    setTowerMode(v, tower);
    var unread = state.toggles.blast ? unreadDependentSet(v, cityState) : {};
    cityState.files.forEach(function (fileState, index) {
      var standing = fileState.visible && !fileState.deleted;
      v.city.setFoundation(index, standing && v.files[index].created);
      v.city.setHazard(index, standing && fileState.blind ? 'blind' : null, 'blind');
      v.city.setHazard(index, standing && unread[index] ? 'unread' : null, 'unread');
      v.city.setHazard(index, standing && warning[index] ? 'warning' : null, 'warning');
    });
    workers.forEach(function (info) {
      var worker = v.workers?.[info.actor];
      if (worker) { syncWorkerProps(v, worker, info); setWorkerMonitor(v, worker, info.monitoring); }
    });
    syncAirfield(v, workers);
    syncMcpSky(v, workers);
  }

  /** The worker standing for a step's actor (for labels), or null. */
  function workerRest(v, actorIndex) {
    var worker = v.workers?.[actorIndex];
    return worker?.rest || null;
  }
