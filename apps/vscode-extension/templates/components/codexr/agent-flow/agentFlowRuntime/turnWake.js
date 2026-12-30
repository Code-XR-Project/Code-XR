// == agentFlowRuntime.js | turnWake (assembled per manifest.json; see COMPONENTS.md) ==
  // The wake (#1547, docs/agent-flow/wake.md): the turns in the air over the
  // city, where height is time. The UFOs keep their lane over the roofs and
  // what they did rises behind them: a line per agent with a bead at every
  // stop. The older, the higher, inside a turn and between turns; two past
  // turns stay in sight and fade, the rest is gone, so a long session never
  // becomes a web.
  //
  // Everything is drawn from two numbers: `at`, the playhead in steps (it
  // moves between two while a UFO flies), and `turn`, the turn being played
  // (it moves between two as one gives way to the next). A seek sets both, so
  // any position looks the same however it was reached.

  var WAKE = {
    /** How much a whole turn rises, and how far apart two turns are. */
    turnHeight: 0.26, turnGap: 0.36,
    /** A short turn does not stretch to the whole height: a step rises at most turnHeight / this. */
    minSteps: 8,
    /** Past turns kept in sight. */
    past: 2,
    lineNow: 0.0105, linePast: 0.0055, beadNow: 0.043, beadPast: 0.026,
    drop: 0.0035, sides: 5, samples: 8, numbers: 9, turnMs: 1100,
    mainLine: '#e8eef6', glass: '#7dd3fc'
  };
  var WAKE_RANK = { failed: 5, write: 4, execute: 3, read: 2, search: 1 };

  /** On the table now: the switch is on, the city is the view shown and the blast radius does not need the air. */
  function wakeShown(v) { return !!state.toggles.wake && !state.toggles.blast && !!v && shownSceneView(v).id === CITY_VIEW; }

  // -- The plan, with no drawing in it ------------------------------------------

  /**
   * The stops of a turn, in the order of time. Steps of an agent in a row on
   * the same place are one stop. Waiting, sending a sub-agent and calling an
   * MCP server are not stops: the UFO is not over the code then.
   */
  function wakeStops(timeline, turn) {
    var stops = [];
    var lastOf = {};
    if (!turn || turn.start < 0) { return stops; }
    for (var i = turn.start; i <= turn.end; i += 1) {
      var step = timeline.steps[i];
      if (step.turn !== turn.index || step.kind === 'wait' || step.kind === 'delegate' || step.kind === 'mcp' || step.target.type === 'none') { continue; }
      var place = step.target.type === 'file' ? 'file:' + step.target.primary : step.target.type + ':' + (step.target.files || []).join(',');
      var last = lastOf[step.actor];
      if (last && last.place === place) {
        last.steps.push(i);
        continue;
      }
      last = { place: place, actor: step.actor, step: i, steps: [i], from: last ? last.order : -1, order: stops.length };
      lastOf[step.actor] = last;
      stops.push(last);
    }
    return stops;
  }

  /** What a stop did so far, the most telling step first: a failure, then a write, a run, a read, a search. */
  function wakeStopStep(timeline, stop, index) {
    var rank = function (step) { return step.failed ? WAKE_RANK.failed : WAKE_RANK[step.kind] || 0; };
    return stop.steps.reduce(function (best, i) {
      var step = timeline.steps[i];
      return i > index || (best && rank(step) <= rank(best)) ? best : step;
    }, null) || timeline.steps[stop.step];
  }

  /** How much one step rises in this turn. */
  function wakeRise(turn) { return WAKE.turnHeight / Math.max(WAKE.minSteps, turn.end - turn.start); }

  /**
   * The turns in sight at the playhead, each with how high it floats over the
   * UFO lane (its first step; a later one is lower, by wakeRise), how solid it
   * is, and `now`: 1 the turn being played, 0 a past one.
   */
  function wakeLayers(timeline, at, turnAt) {
    var layers = [];
    if (at < 0) { return layers; }
    for (var order = Math.max(0, Math.ceil(turnAt) - WAKE.past - 1); order <= Math.ceil(turnAt) && order < timeline.turns.length; order += 1) {
      var turn = timeline.turns[order];
      var age = turnAt - order;
      var opacity = age < 0 ? clamp01(1 + age) : Math.max(0.3, 1 - 0.42 * age) * clamp01(WAKE.past + 1 - age);
      if (turn.start < 0 || opacity < 0.01) { continue; }
      layers.push({
        order: order, turn: turn, opacity: opacity, now: clamp01(1 - Math.abs(age)),
        y: wakeRise(turn) * Math.max(0, Math.min(at, turn.end) - turn.start) + WAKE.turnGap * Math.max(0, age)
      });
    }
    return layers;
  }

  function clamp01(value) { return Math.min(1, Math.max(0, value)); }

  /** The highest the wake can reach: what floats over the city goes above it. */
  function wakeTop(v) { return ufoAltitude(v) + WAKE.turnHeight + WAKE.turnGap * WAKE.past; }

  /** The highest the turn being played can reach: the step label goes right above it. */
  function wakeNowTop(v) { return ufoAltitude(v) + WAKE.turnHeight; }

  // -- Drawing ------------------------------------------------------------------

  function wakeMaterial(color) {
    return new (three().MeshBasicMaterial)({ color: color || '#ffffff', transparent: true, depthWrite: false });
  }

  function wakeMesh(group, mesh, order) {
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    // Lines of light, not matter: a label reads through them and need not step aside.
    mesh.userData.codexrLabelIgnore = true;
    group.add(mesh);
    return mesh;
  }

  /** The lines of a turn as one tube mesh, leg after leg in the order they are flown. */
  function wakeLines(v, stops) {
    var T = three();
    var legs = stops.filter(function (stop) { return stop.from >= 0; });
    var rings = WAKE.samples + 1;
    var count = legs.length * rings * WAKE.sides;
    var lines = { legs: legs, centre: new Float32Array(count * 3), out: new Float32Array(count * 3), radius: 0 };
    var colors = new Float32Array(count * 3);
    var index = [];
    var up = new T.Vector3(0, 1, 0);
    var tangent = new T.Vector3();
    var normal = new T.Vector3();
    var binormal = new T.Vector3();
    var color = new T.Color();
    legs.forEach(function (stop, leg) {
      var from = stops[stop.from];
      var control = flightControl(from, stop, (from.y + stop.y) / 2);
      var lane = v.timeline.actors[stop.actor];
      color.set(lane.kind === 'main' ? WAKE.mainLine : lane.color);
      for (var ring = 0; ring < rings; ring += 1) {
        var t = ring / WAKE.samples;
        var point = bezierPoint(from, control, stop, t);
        tangent.set((1 - t) * (control.x - from.x) + t * (stop.x - control.x), (1 - t) * (control.y - from.y) + t * (stop.y - control.y), (1 - t) * (control.z - from.z) + t * (stop.z - control.z)).normalize();
        normal.crossVectors(tangent, up);
        if (normal.lengthSq() < 1e-8) { normal.set(1, 0, 0); }
        normal.normalize();
        binormal.crossVectors(tangent, normal);
        for (var side = 0; side < WAKE.sides; side += 1) {
          var angle = (side / WAKE.sides) * Math.PI * 2;
          var vertex = (leg * rings + ring) * WAKE.sides + side;
          lines.centre.set([point.x, point.y, point.z], vertex * 3);
          lines.out.set([
            normal.x * Math.cos(angle) + binormal.x * Math.sin(angle),
            normal.y * Math.cos(angle) + binormal.y * Math.sin(angle),
            normal.z * Math.cos(angle) + binormal.z * Math.sin(angle)
          ], vertex * 3);
          color.toArray(colors, vertex * 3);
          if (ring < WAKE.samples) {
            var next = (leg * rings + ring) * WAKE.sides + ((side + 1) % WAKE.sides);
            index.push(vertex, vertex + WAKE.sides, next, next, vertex + WAKE.sides, next + WAKE.sides);
          }
        }
      }
    });
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute('color', new T.BufferAttribute(colors, 3));
    geometry.setIndex(index);
    lines.mesh = new T.Mesh(geometry, wakeMaterial());
    lines.mesh.material.vertexColors = true;
    return lines;
  }

  function setWakeRadius(lines, radius) {
    // In a few sizes: the tubes are written again only while a turn becomes a past one.
    var wanted = Math.round(radius * 1000) / 1000;
    if (lines.radius === wanted) { return; }
    lines.radius = wanted;
    var position = lines.mesh.geometry.attributes.position;
    for (var i = 0; i < position.array.length; i += 1) { position.array[i] = lines.centre[i] + lines.out[i] * wanted; }
    position.needsUpdate = true;
  }

  /** One turn in the air: its lines, its beads, the drops to the roofs, a faint pane of glass and its name. */
  function buildWakeLayer(v, turn) {
    var T = three();
    var group = new T.Group();
    group.name = 'agentFlowWake-' + turn.order;
    var rise = wakeRise(turn);
    var memo = {};
    // A stop is where the UFO was: the same spot it flies to.
    var stops = wakeStops(v.timeline, turn).map(function (stop) {
      var spot = spotForStep(v, stop.step, memo);
      return Object.assign(stop, { x: spot.x, y: -rise * (stop.step - turn.start), z: spot.z });
    });
    var layer = { order: turn.order, timeline: v.timeline, group: group, stops: stops, painted: -2, numbers: [] };
    var glass = new T.PlaneGeometry(CITY.width + 0.05, CITY.depth + 0.15);
    glass.rotateX(-Math.PI / 2);
    layer.pane = wakeMesh(group, new T.Mesh(glass, wakeMaterial(WAKE.glass)), 3);
    layer.pane.material.side = T.DoubleSide;
    layer.edge = wakeMesh(group, new T.LineSegments(new T.EdgesGeometry(glass), new T.LineBasicMaterial({ color: WAKE.glass, transparent: true, depthWrite: false })), 3);
    layer.lines = wakeLines(v, stops);
    wakeMesh(group, layer.lines.mesh, 5);
    var many = Math.max(1, stops.length);
    layer.drops = wakeMesh(group, new T.InstancedMesh(sharedGeometry(v, 'wakeDrop', function () { return new T.CylinderGeometry(1, 1, 1, 6).translate(0, -0.5, 0); }), wakeMaterial(), many), 4);
    layer.beads = wakeMesh(group, new T.InstancedMesh(sharedGeometry(v, 'wakeBead', function () { return new T.SphereGeometry(1, 16, 12); }), wakeMaterial(), many), 6);
    layer.label = text('', '0 0 0', 1.5, '#cfe6f7', 'right', 22);
    layer.label.setAttribute('data-codexr-role', 'agent-flow wake-label');
    v.rootEl.appendChild(layer.label);
    v.group.add(group);
    return layer;
  }

  function dropWakeLayer(v, layer) {
    v.group.remove(layer.group);
    releaseObject(v, layer.group);
    removeNode(layer.label);
  }

  /** The number of a stop on its bead, as a small picture kept for the next ones. */
  function wakeNumberTexture(v, number) {
    v.wakeNumbers = v.wakeNumbers || {};
    if (!v.wakeNumbers[number]) {
      var canvas = doc().createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      var ctx = canvas.getContext?.('2d');
      if (ctx) {
        ctx.fillStyle = '#07101e';
        ctx.font = '700 ' + (number > 99 ? 30 : 40) + 'px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(number), 32, 34);
      }
      v.wakeNumbers[number] = track(v, new (three().CanvasTexture)(canvas));
    }
    return v.wakeNumbers[number];
  }

  /** The last stops of the turn being played carry their number. */
  function drawWakeNumbers(v, layer, place, reached) {
    var T = three();
    for (var slot = 0; slot < WAKE.numbers; slot += 1) {
      var order = reached - 1 - slot;
      var sprite = layer.numbers[slot];
      if (order < 0 || place.now < 0.6) {
        if (sprite) { sprite.visible = false; }
        continue;
      }
      if (!sprite) {
        sprite = layer.numbers[slot] = wakeMesh(layer.group, new T.Sprite(new T.SpriteMaterial({ transparent: true, depthWrite: false })), 7);
      }
      var stop = layer.stops[order];
      var map = wakeNumberTexture(v, order + 1);
      if (sprite.material.map !== map) { sprite.material.map = map; sprite.material.needsUpdate = true; }
      sprite.visible = true;
      sprite.position.set(stop.x, stop.y, stop.z);
      sprite.scale.setScalar(WAKE.beadNow * 1.7 * stop.grown);
      sprite.material.opacity = (place.now - 0.6) / 0.4;
    }
  }

  function drawWakeLayer(v, layer, place) {
    var T = three();
    var wake = v.wake;
    var step = Math.floor(wake.at + 1e-6);
    layer.group.position.y = wake.lane + place.y;
    layer.pane.material.opacity = 0.055 * place.opacity;
    layer.edge.material.opacity = 0.55 * place.opacity;
    // The leg being flown is drawn up to the UFO; they come in the order of time, so it is always the last one.
    var legs = layer.lines.legs;
    var flown = 0;
    while (flown < legs.length && legs[flown].step <= wake.at + 1e-6) { flown += 1; }
    var part = flown < legs.length ? Math.floor(clamp01(wake.at - legs[flown].step + 1) * WAKE.samples) : 0;
    setWakeRadius(layer.lines, WAKE.linePast + (WAKE.lineNow - WAKE.linePast) * place.now);
    layer.lines.mesh.geometry.setDrawRange(0, (flown * WAKE.samples + part) * WAKE.sides * 6);
    layer.lines.mesh.material.opacity = place.opacity * (0.85 + 0.15 * place.now);
    // A bead stays where the UFO leaves from; under the UFO itself there is none yet.
    var size = WAKE.beadPast + (WAKE.beadNow - WAKE.beadPast) * place.now;
    var matrix = new T.Matrix4();
    var reached = 0;
    var drops = place.now > 0.05;
    layer.stops.forEach(function (stop, order) {
      stop.grown = easeOutCubic(clamp01((wake.at - stop.step) * 3));
      if (stop.grown <= 0) { return; }
      reached = order + 1;
      matrix.makeScale(size * stop.grown, size * stop.grown, size * stop.grown).setPosition(stop.x, stop.y, stop.z);
      layer.beads.setMatrixAt(order, matrix);
      if (drops) {
        var ground = wakeGround(v, stop);
        matrix.makeScale(WAKE.drop, Math.max(0.001, layer.group.position.y + stop.y - ground), WAKE.drop).setPosition(stop.x, stop.y, stop.z);
        layer.drops.setMatrixAt(order, matrix);
      }
    });
    if (layer.painted !== step) {
      layer.painted = step;
      var color = new T.Color();
      layer.stops.forEach(function (stop, order) {
        var shown = wakeStopStep(v.timeline, stop, step);
        color.set(kindColor(shown.kind, shown.failed));
        layer.beads.setColorAt(order, color);
        layer.drops.setColorAt(order, color);
      });
      if (layer.beads.instanceColor) { layer.beads.instanceColor.needsUpdate = true; }
      if (layer.drops.instanceColor) { layer.drops.instanceColor.needsUpdate = true; }
    }
    layer.beads.count = reached;
    layer.beads.visible = reached > 0;
    layer.beads.instanceMatrix.needsUpdate = true;
    layer.beads.material.opacity = Math.min(1, place.opacity * 1.25);
    layer.drops.count = reached;
    layer.drops.visible = drops && reached > 0;
    layer.drops.instanceMatrix.needsUpdate = true;
    layer.drops.material.opacity = 0.5 * place.now * place.opacity;
    drawWakeNumbers(v, layer, place, reached);
    setText(layer.label, 'Turn ' + (place.turn.index + 1) + (place.now > 0.5 ? ', now' : ''));
    // At the back left corner of its pane, away from the lines, the planets and the turn card.
    layer.label.setAttribute('text', 'opacity', Math.min(1, place.opacity * 1.5));
    layer.label.setAttribute('position', { x: -CITY.width / 2 - 0.08, y: layer.group.position.y, z: -CITY.depth / 2 });
    layer.reached = reached;
  }

  /** What is under a stop: the roof as it is now, the tower, the middle of several files. */
  function wakeGround(v, stop) {
    var target = v.timeline.steps[stop.step].target;
    if (target.type === 'file') { return v.city.getBuildingTop(target.primary).y; }
    return target.type === 'files' ? centroidOf(v, target.files).y : CONSOLE_PILLAR.height;
  }

  function dropWake(v) {
    if (!v?.wake) { return; }
    v.wake.layers.forEach(function (layer) { dropWakeLayer(v, layer); });
    v.wake = null;
  }

  function drawWake(v) {
    var wake = v.wake;
    var places = wakeLayers(v.timeline, wake.at, wake.turn);
    wake.layers = wake.layers.filter(function (layer) {
      var kept = layer.timeline === v.timeline && places.some(function (place) { return place.order === layer.order; });
      if (!kept) { dropWakeLayer(v, layer); }
      return kept;
    });
    places.forEach(function (place) {
      var layer = wake.layers.find(function (known) { return known.order === place.order; });
      if (!layer) {
        layer = buildWakeLayer(v, place.turn);
        wake.layers.push(layer);
      }
      drawWakeLayer(v, layer, place);
    });
  }

  /**
   * Where the wake starts from: the lane of the UFO that works at the playhead,
   * or the one it flies to. The skyline alone is not enough while a building
   * opens or closes under it (the accordion).
   */
  function wakeLane(v) {
    var actor = v.cityState.current ? v.cityState.current.actor : 0;
    var worker = v.workers?.[actor];
    var spot = worker?.present ? worker.hop?.to || worker.rest : null;
    return spot?.ground ? spot.y + ufoAltitude(v) - cruiseAltitude(v, actor) : ufoAltitude(v);
  }

  function wakeTurnAt(v, index) {
    var turn = v.timeline.steps[index]?.turn;
    return Math.max(0, v.timeline.turns.findIndex(function (entry) { return entry.index === turn; }));
  }

  /** The playhead moved to `index`: at once, or with the UFO that flies there for `hopMs`. The next frame draws it. */
  function moveWake(v, index, hopMs) {
    if (!wakeShown(v)) { dropWake(v); return; }
    var turn = wakeTurnAt(v, index);
    var wake = v.wake;
    if (!wake || !hopMs) {
      v.wake = { layers: wake?.layers || [], at: index, turn: turn, hop: null, shift: null, lane: wakeLane(v), dirty: true };
      return;
    }
    wake.hop = { from: wake.at, to: index, lane: wake.lane, t: 0, dur: Math.max(140, hopMs) };
    if (turn !== (wake.shift ? wake.shift.to : wake.turn)) {
      wake.shift = { from: wake.turn, to: turn, t: 0, dur: Math.max(hopMs, WAKE.turnMs) };
    }
  }

  /** The switch, the view on the table, the roofs or the data changed: the wake appears, goes or is drawn again. */
  function syncWake(v) {
    if (!v?.cityState) { return; }
    if (!wakeShown(v) || !v.wake) { moveWake(v, v.cityState.stepIndex, 0); return; }
    v.wake.dirty = true;
  }

  function wakeMoving(v) { return !!v?.wake && !!(v.wake.hop || v.wake.shift || v.wake.dirty); }

  function tickWake(v, dt, camera) {
    var wake = v.wake;
    if (!wake) { return; }
    if (v.accordionMoving) { wake.dirty = true; }
    var moved = wakeMoving(v);
    var hop = wake.hop;
    if (hop) {
      hop.t = Math.min(1, hop.t + dt / hop.dur);
      wake.at = hop.from + (hop.to - hop.from) * easeInOutCubic(hop.t);
      if (hop.t >= 1) { wake.hop = null; }
    }
    var shift = wake.shift;
    if (shift) {
      shift.t = Math.min(1, shift.t + dt / shift.dur);
      wake.turn = shift.from + (shift.to - shift.from) * easeInOutCubic(shift.t);
      if (shift.t >= 1) { wake.shift = null; }
    }
    if (moved) {
      // A building that opens (the accordion) lifts the lane: the wake goes there with the UFO, not at once.
      var lane = wakeLane(v);
      wake.lane = hop ? hop.lane + (lane - hop.lane) * easeInOutCubic(hop.t) : wake.lane + (lane - wake.lane) * Math.min(1, dt / 120);
      var arrived = Math.abs(lane - wake.lane) < 0.001;
      if (arrived) { wake.lane = lane; }
      drawWake(v);
      wake.dirty = !arrived;
    }
    wake.layers.forEach(function (layer) { faceYaw(layer.label, camera); });
  }

  /** What the wake shows, as plain data (the timeline invariant and the tests). */
  function wakeSnapshot(v) {
    if (!v?.wake) { return null; }
    return v.wake.layers.slice().sort(function (a, b) { return a.order - b.order; }).map(function (layer) {
      return { turn: layer.order, y: round4(layer.group.position.y - v.wake.lane), stops: layer.reached, opacity: round4(layer.beads.material.opacity) };
    });
  }
