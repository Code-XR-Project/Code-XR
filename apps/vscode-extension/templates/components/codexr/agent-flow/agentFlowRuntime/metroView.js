// == agentFlowRuntime.js | metroView (assembled per manifest.json; see COMPONENTS.md) ==
  // The metro map on the table (#1550, docs/agent-flow/metro-map.md): a board
  // standing where the city was, with the turn being played in the middle and
  // the ones before and after it, small, above and below. A train per agent
  // goes along its line. metroMap.js plans the lines; here they are drawn.
  //
  // The city goes on underneath, hidden: its flights keep the pace of the
  // replay, and going back to it shows it as it would have been.

  var BOARD = {
    width: 4.8, height: 2.2, y: 1.25, z: -0.15, tilt: -13,
    background: '#0b1220', plate: '#111c30', edge: '#263449',
    // The current turn: from its top edge down to its bottom one, and where its map starts under the heading.
    top: 0.7, bottom: -0.76, mapTop: 0.3, mapBottom: -0.72,
    // The turns before and after it.
    sideColumns: 48,
    left: -2.08, right: 2.08, stepMax: 0.62,
    labelGap: 0.36, bareGap: 0.13,
    char: 0.042, wrap: 12,
    station: 0.036, sideStation: 0.015, line: 0.02, sideLine: 0.009
  };

  // How much smaller the card of a station is than the common tooltip.
  var METRO_CARD = 0.6;

  function metroEntity(v, parent, tag, attributes) {
    var node = entity(tag, attributes);
    parent.appendChild(node);
    return node;
  }

  function buildMetroBoard(v) {
    var T = three();
    var el = entity('a-entity', { position: '0 ' + BOARD.y + ' ' + BOARD.z, rotation: BOARD.tilt + ' 0 0', 'data-codexr-role': 'agent-flow metro map' });
    var board = metroEntity(v, el, 'a-entity', { 'codexr-text-batch': '' });
    var plane = function (y, height, color, z, width) {
      return metroEntity(v, board, 'a-plane', { position: '0 ' + y + ' ' + z, width: width || BOARD.width, height: height, material: 'color: ' + color + '; shader: flat; side: double' });
    };
    plane(0, BOARD.height + 0.03, ACCENT, -0.012, BOARD.width + 0.03);
    plane(0, BOARD.height, BOARD.background, -0.006);
    plane((BOARD.top + BOARD.bottom) / 2, BOARD.top - BOARD.bottom, BOARD.plate, -0.002, BOARD.width - 0.08);
    // What the pointer hits: the whole board, so one plane answers for every station.
    var surface = metroEntity(v, el, 'a-plane', {
      width: BOARD.width, height: BOARD.height, position: '0 0 0.02', class: RAYCAST_CLASS, 'data-codexr-interactive': 'true',
      material: 'color: #000000; opacity: 0.001; transparent: true; shader: flat; depthWrite: false'
    });
    var group = new T.Group();
    group.name = 'agentFlowMetro';
    board.setObject3D('agentFlowMetro', group);
    v.rootEl.appendChild(el);
    var metro = {
      el: el, board: board, surface: surface, group: group, texts: {}, models: {}, timeline: null, key: '', bands: [], lines: [], trains: {},
      places: {}, hover: null, card: null, disposables: []
    };
    surface.addEventListener('click', function (event) {
      var point = event?.detail?.intersection?.point;
      if (!point) { return; }
      event.stopPropagation?.();
      clickMetro(v, metroPoint(metro, point));
    });
    metro.halo = new T.Mesh(track(v, new T.RingGeometry(0.8, 1, 40)), track(v, new T.MeshBasicMaterial({ color: '#f8fafc', transparent: true, opacity: 0.9 })));
    metro.halo.position.z = 0.016;
    metro.halo.visible = false;
    group.add(metro.halo);
    return metro;
  }

  /** A text of the board, by name: one node per colour, because the batch keeps a label's first colour. */
  function metroText(metro, key, value, x, y, size, color, align, wrap) {
    var id = key + color + (align || 'center');
    var entry = metro.texts[id];
    if (!entry) {
      entry = metro.texts[id] = { node: text('', '0 0 0.018', size * wrap, color, align || 'center', wrap), at: '' };
      metro.board.appendChild(entry.node);
    }
    var at = x.toFixed(4) + ' ' + y.toFixed(4) + ' 0.018';
    if (entry.at !== at) { entry.at = at; entry.node.setAttribute('position', at); }
    setText(entry.node, value);
    if (!entry.shown) { entry.shown = true; setNodeVisible(entry.node, true); }
    entry.used = true;
  }

  // -- Where things go -------------------------------------------------------------

  /** Heights of the lanes of a map between `top` and `bottom`; `named`: which lanes have room for the names under them. */
  function metroRows(lanes, top, bottom, compactMap) {
    var rows = {};
    var gaps = [];
    var all = 0;
    for (var lane = lanes[1]; lane >= lanes[0]; lane -= 1) { all += BOARD.labelGap; }
    var roomy = !compactMap && all <= top - bottom + 0.02;
    var named = function (one) { return !compactMap && (roomy || one === 0); };
    for (lane = lanes[1]; lane >= lanes[0]; lane -= 1) { gaps.push(named(lane) ? BOARD.labelGap : BOARD.bareGap); }
    var total = gaps.reduce(function (sum, gap) { return sum + gap; }, 0);
    var scale = Math.min(1.25, (top - bottom) / total);
    var y = top - ((top - bottom) - total * scale) / 2;
    gaps.forEach(function (gap, order) {
      rows[lanes[1] - order] = y;
      y -= gap * scale;
    });
    return { y: rows, named: named };
  }

  function metroModelOf(v, metro, turn, columns) {
    if (metro.timeline !== v.timeline) { metro.timeline = v.timeline; metro.models = {}; metro.key = ''; }
    var key = turn.index + ':' + columns;
    metro.models[key] = metro.models[key] || metroModel(v.dataset, v.timeline, turn, columns);
    return metro.models[key];
  }

  /** The turns on the board around the playhead: [before, current, after] (null at the ends). */
  function metroTurns(v, index) {
    var turns = v.timeline.turns.filter(function (turn) { return turn.start >= 0; });
    var step = v.timeline.steps[Math.max(0, index)];
    var at = Math.max(0, turns.findIndex(function (turn) { return turn.index === step?.turn; }));
    return { list: [turns[at - 1] || null, turns[at] || null, turns[at + 1] || null], at: at, count: turns.length };
  }

  // -- The lines and the stations ------------------------------------------------

  /** A flat ribbon along a left-to-right line, in slices, so it can be drawn only as far as the train. */
  function metroRibbon(points, width) {
    var T = three();
    var samples = [];
    points.forEach(function (point, i) {
      if (!i) { samples.push(point); return; }
      var from = points[i - 1];
      var cuts = Math.max(1, Math.ceil((point[0] - from[0]) / 0.03));
      for (var c = 1; c <= cuts; c += 1) { samples.push([from[0] + (point[0] - from[0]) * c / cuts, from[1] + (point[1] - from[1]) * c / cuts]); }
    });
    var positions = [];
    var indices = [];
    samples.forEach(function (at, i) {
      var a = samples[Math.max(0, i - 1)];
      var b = samples[Math.min(samples.length - 1, i + 1)];
      var dx = b[0] - a[0];
      var dy = b[1] - a[1];
      var length = Math.hypot(dx, dy) || 1;
      var nx = -dy / length * width / 2;
      var ny = dx / length * width / 2;
      positions.push(at[0] + nx, at[1] + ny, 0, at[0] - nx, at[1] - ny, 0);
      if (i) { indices.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1); }
    });
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    return { geometry: geometry, xs: samples.map(function (at) { return at[0]; }) };
  }

  function addMetroLine(v, metro, band, line) {
    var T = three();
    var points = metroClip(metroBends(line.points, band.place), band.x0, band.x1);
    if (points.length < 2) { return; }
    var color = line.red ? METRO.red : v.timeline.actors[line.actor].color;
    var ribbon = metroRibbon(points, band.current ? BOARD.line : BOARD.sideLine);
    var ahead = new T.Mesh(ribbon.geometry, new T.MeshBasicMaterial({ color: mixHex(color, BOARD.plate, 0.74), side: T.DoubleSide }));
    ahead.position.z = 0.003 + (line.actor ? 0 : 0.001);
    metro.layer.add(ahead);
    var gone = new T.Mesh(ribbon.geometry.clone(), new T.MeshBasicMaterial({ color: color, side: T.DoubleSide }));
    gone.position.z = ahead.position.z + 0.003;
    metro.layer.add(gone);
    band.lines.push({ actor: line.actor, mesh: gone, xs: ribbon.xs, points: points });
  }

  /** How far a line has been travelled: up to `x`. */
  function drawMetroLine(line, x) {
    var slices = 0;
    while (slices < line.xs.length - 1 && line.xs[slices + 1] <= x + 1e-6) { slices += 1; }
    if (line.slices === slices) { return; }
    line.slices = slices;
    line.mesh.geometry.setDrawRange(0, slices * 6);
    line.mesh.visible = slices > 0;
  }

  /** One turn on the board: where its columns and lanes are, its lines and its stations. */
  function layoutMetroBand(v, metro, turn, order, index) {
    var current = order === 1;
    var model = metroModelOf(v, metro, turn, current ? METRO.columns : BOARD.sideColumns);
    var here = metroPlaces(model, index)[v.timeline.steps[Math.max(0, index)]?.actor] || model.stations[0];
    var page = metroPage(model.columns, here.column, current ? METRO.columns : BOARD.sideColumns);
    var side = (BOARD.height / 2 - BOARD.top) / 2;
    var centre = order === 0 ? BOARD.top + side : -BOARD.height / 2 + (BOARD.height / 2 + BOARD.bottom) / 2;
    var rows = current ? metroRows(model.lanes, BOARD.mapTop, BOARD.mapBottom)
      : metroRows(model.lanes, centre + 0.03, centre - 0.16, true);
    var columns = page.to - page.from;
    var step = Math.min(current ? BOARD.stepMax : 0.2, (BOARD.right - BOARD.left) / Math.max(1, columns));
    var band = {
      order: order, current: current, turn: turn, model: model, page: page, rows: rows, step: step, lines: [], centre: centre,
      place: function (column, lane) { return [BOARD.left + (column - page.from) * step, rows.y[lane]]; }
    };
    // A map that goes on in another page runs off to the edge.
    band.x0 = page.page > 0 ? BOARD.left - 0.2 : -Infinity;
    band.x1 = page.page < page.pages - 1 ? BOARD.right + 0.2 : Infinity;
    model.lines.forEach(function (line) { addMetroLine(v, metro, band, line); });
    band.stations = model.stations.filter(function (station) { return station.column >= page.from && station.column <= page.to; }).map(function (station) {
      var at = band.place(station.column, station.lane);
      return { station: station, band: band, x: at[0], y: at[1], r: current ? BOARD.station * (station.kind === 'delegate' ? 1.2 : 1) : BOARD.sideStation };
    });
    return band;
  }

  /** The page of the turn on show, when the playhead is on `index`. */
  function metroKey(v, metro, turns, index) {
    var turn = turns.list[1];
    if (!turn) { return 'none'; }
    var model = metroModelOf(v, metro, turn, METRO.columns);
    var here = metroPlaces(model, index)[v.timeline.steps[Math.max(0, index)]?.actor] || model.stations[0];
    return turn.index + ':' + metroPage(model.columns, here.column, METRO.columns).page;
  }

  function layoutMetro(v, metro, turns, index) {
    var T = three();
    clearMetroLayer(v, metro);
    metro.layer = new T.Group();
    metro.group.add(metro.layer);
    metro.bands = turns.list.map(function (turn, order) { return turn ? layoutMetroBand(v, metro, turn, order, index) : null; });
    metro.stops = [].concat.apply([], metro.bands.map(function (band) { return band ? band.stations : []; }));
    var disc = function (z) {
      var mesh = new T.InstancedMesh(new T.CircleGeometry(1, 28), new T.MeshBasicMaterial({ color: '#ffffff' }), Math.max(1, metro.stops.length));
      mesh.count = metro.stops.length;
      mesh.position.z = z;
      mesh.frustumCulled = false;
      metro.layer.add(mesh);
      return mesh;
    };
    metro.rims = disc(0.01);
    metro.cores = disc(0.013);
    metro.stops.forEach(function (stop, slot) {
      placePlane(v, metro.rims, slot, { x: stop.x, y: stop.y, w: stop.r, h: stop.r }, '#ffffff');
      placePlane(v, metro.cores, slot, { x: stop.x, y: stop.y, w: stop.r * 0.6, h: stop.r * 0.6 }, '#ffffff');
    });
    metro.rims.instanceMatrix.needsUpdate = true;
    metro.cores.instanceMatrix.needsUpdate = true;
  }

  function clearMetroLayer(v, metro) {
    if (!metro.layer) { return; }
    metro.group.remove(metro.layer);
    releaseObject(v, metro.layer);
    metro.layer = null;
    metro.stops = [];
    metro.bands = [];
  }

  /** Where the agent has been is bright; the road ahead is dim. A test run is a full disc. */
  function paintMetroStops(v, metro, index) {
    metro.stops.forEach(function (stop, slot) {
      var station = stop.station;
      var reached = station.steps[0] <= index;
      var ground = stop.band.current ? BOARD.plate : BOARD.background;
      var color = station.test === 'pass' ? COLORS.executeOk : kindColor(station.kind, station.failed);
      metro.rims.setColorAt(slot, v.color.set(reached ? color : mixHex(color, ground, 0.62)));
      var core = station.test ? color : reached ? '#f8fafc' : ground;
      metro.cores.setColorAt(slot, v.color.set(reached || !station.test ? core : mixHex(color, ground, 0.62)));
    });
    metro.rims.instanceColor.needsUpdate = true;
    metro.cores.instanceColor.needsUpdate = true;
  }

  // -- What is written on the board ------------------------------------------------

  /** "3 files, +40 / -5 lines  -  Tests: passed (2 runs)", once the turn is over at the playhead. */
  function metroResult(v, turn, index) {
    var found = turn.closed && index >= turn.end ? summaryOf(v.dataset, turn.index) : null;
    if (!found) { return ''; }
    var summary = found.summary;
    return [
      filesText(summary) + (summary.linesAdded !== null && summary.linesAdded !== undefined ? ', +' + summary.linesAdded + ' / -' + (summary.linesRemoved || 0) + ' lines' : ''),
      testsText(summary), formatDuration(summary.durationMs)
    ].join('  -  ');
  }

  function writeMetroHeading(v, metro, band, turns, index) {
    var turn = band.turn;
    var edge = BOARD.width / 2 - 0.1;
    var number = 'Turn ' + (turn.index + 1);
    var prompt = turn.prompt || 'No prompt';
    if (!band.current) {
      metroText(metro, 'side' + band.order, compact(number + '   ' + prompt, 70), -edge, band.centre + 0.11, 0.042, '#94a3b8', 'left', 70);
      metroText(metro, 'sideResult' + band.order, compact(metroResult(v, turn, index).split('  -  ').slice(0, 2).join('  -  '), 60), edge, band.centre + 0.11, 0.036, '#94a3b8', 'right', 60);
      return;
    }
    metroText(metro, 'number', number + ' of ' + turns.count, -edge, BOARD.top - 0.085, 0.062, '#6ee7b7', 'left', 16);
    metroText(metro, 'prompt', compact(prompt, 86), -edge + 0.66, BOARD.top - 0.085, 0.056, '#f8fafc', 'left', 86);
    var done = Math.max(0, band.model.stations.filter(function (station) { return station.steps[0] <= index; }).length);
    var result = metroResult(v, turn, index) || 'Station ' + done + ' of ' + band.model.stations.length;
    metroText(metro, 'result', compact(result, 100), -edge, BOARD.top - 0.185, 0.045, '#cbd5e1', 'left', 100);
    if (band.page.pages > 1) {
      metroText(metro, 'page', 'Part ' + (band.page.page + 1) + ' of ' + band.page.pages, edge, BOARD.top - 0.185, 0.045, '#94a3b8', 'right', 30);
    }
  }

  function writeMetroNames(v, metro, band, index) {
    band.stations.forEach(function (stop, slot) {
      var station = stop.station;
      if (!band.rows.named(station.lane)) { return; }
      var reached = station.steps[0] <= index;
      var wide = Math.min(22, Math.max(BOARD.wrap, Math.floor((band.step - 0.03) / BOARD.char)));
      var title = station.failed ? '#fda4af' : '#f1f5f9';
      metroText(metro, 'verb' + slot, compact(metroTitle(station), wide), stop.x, stop.y - 0.075, BOARD.char, reached ? title : '#94a3b8', 'center', 22);
      metroWrap(metroSubject(station, v.dataset, v.timeline), wide + 1, 2).forEach(function (line, row) {
        metroText(metro, 'name' + slot + '.' + row, line, stop.x, stop.y - 0.139 - row * 0.06, BOARD.char * 0.93, reached ? '#cbd5e1' : '#7c8aa5', 'center', 24);
      });
    });
    // Who a branch is, and why a detour, over the first station of each on this page.
    var caption = function (key, owner, words, color) {
      var first = band.stations.find(function (stop) { return owner.stations.indexOf(stop.station) >= 0; });
      if (!first) { return; }
      var label = compact(words, 40);
      var x = Math.min(first.x + 0.05, BOARD.width / 2 - 0.1 - label.length * 0.027);
      metroText(metro, key, label, x, first.y + 0.064, 0.036, color, 'left', 40);
    };
    band.model.branches.forEach(function (branch, order) {
      caption('branch' + order, branch, v.timeline.actors[branch.actor].label, v.timeline.actors[branch.actor].color);
    });
    band.model.detours.forEach(function (detour, order) {
      caption('detour' + order, detour, detour.open ? 'Tests still fail' : 'Repairing after the failed tests', '#fda4af');
    });
  }

  // -- The trains -------------------------------------------------------------------

  function metroTrain(v, metro, actor) {
    if (metro.trains[actor]) { return metro.trains[actor]; }
    var T = three();
    var shapes = workerGeometries(v);
    var color = v.timeline.actors[actor].color;
    var group = new T.Group();
    group.name = 'agentFlowMetroTrain-' + actor;
    var paint = function (hex) { return track(v, new T.MeshBasicMaterial({ color: hex })); };
    var hull = new T.Mesh(shapes.hull, paint(color));
    var dome = new T.Mesh(shapes.dome, paint(mixHex(color, '#ffffff', 0.7)));
    dome.position.y = 0.0055;
    var keel = new T.Mesh(shapes.keel, paint(mixHex(color, '#0b1220', 0.35)));
    keel.position.y = -0.0075;
    group.add(hull, dome, keel);
    group.scale.setScalar(actor ? 1.7 : 2.3);
    // Upright, whatever the board leans, and a little towards the viewer.
    group.rotation.x = -BOARD.tilt * Math.PI / 180 + 0.35;
    metro.group.add(group);
    metro.trains[actor] = { group: group, x: null, y: 0, from: 0, to: 0, t: 1, ms: 1 };
    return metro.trains[actor];
  }

  /** Every train to the station of its agent; `ms` over 0: along the line, in that time. */
  function sendMetroTrains(v, metro, band, index, ms) {
    var places = metroPlaces(band.model, index);
    metro.places = places;
    v.timeline.actors.forEach(function (lane) {
      var place = places[lane.index];
      var info = v.workerInfo?.[lane.index];
      var known = metro.trains[lane.index];
      // Before its first station the main train waits at the start of the line.
      if (!lane.index && !place) { place = band.model.stations[0]; }
      if (!place || (lane.index && info && !info.present)) {
        if (known) { known.group.visible = false; known.x = null; }
        return;
      }
      var train = metroTrain(v, metro, lane.index);
      train.group.visible = true;
      var to = band.place(place.column, place.lane)[0] - (places[lane.index] ? 0 : 0.16);
      var start = train.x;
      if (start === null) {
        var branch = band.model.branches.find(function (one) { return one.actor === lane.index; });
        start = branch?.from ? band.place(branch.from.column, 0)[0] : to - 0.2;
      }
      train.from = ms > 0 ? Math.max(BOARD.left - 0.2, start) : to;
      train.to = to;
      train.t = ms > 0 && Math.abs(to - train.from) > 1e-4 ? 0 : 1;
      train.ms = Math.max(1, ms);
      train.rest = band.place(place.column, place.lane)[1];
      train.lines = band.lines.filter(function (line) { return line.actor === lane.index; }).map(function (line) { return line.points; });
      moveMetroTrain(train, 0);
    });
    drawMetroRoads(v, metro, band, index);
  }

  function moveMetroTrain(train, dt) {
    train.t = Math.min(1, train.t + dt / train.ms);
    train.x = train.from + (train.to - train.from) * easeInOutCubic(train.t);
    train.y = train.t < 1 ? metroHeightAt(train.lines, train.x) ?? train.rest : train.rest;
    train.group.position.set(train.x, train.y + 0.1, 0.07);
  }

  /** The lines behind the trains; a branch that came back is followed by the train of the main line. */
  function drawMetroRoads(v, metro, band, index) {
    var main = metro.trains[0]?.x ?? -Infinity;
    var over = index >= band.turn.end;
    band.lines.forEach(function (line) {
      var place = metro.places[line.actor];
      var train = metro.trains[line.actor];
      var x = !place ? -Infinity : train && train.x !== null ? train.x : Math.max(main, band.place(place.column, 0)[0]);
      drawMetroLine(line, over && !(train && train.t < 1) ? Infinity : x);
    });
  }

  // -- The view --------------------------------------------------------------------

  /** Everything of the city out of sight. What shows itself meanwhile (a legend, a name) is caught before the frame is drawn. */
  function hideCity(v) {
    // Every frame: nothing is allocated here.
    v.cityAway = v.cityAway || [];
    var children = v.rootEl.object3D.children;
    for (var i = 0; i < children.length; i += 1) {
      var child = children[i];
      if (!child.visible || child.el === v.metro.el || child.el === v.lectern?.el || child.el === v.turnSummary?.card?.el) { continue; }
      child.visible = false;
      if (v.cityAway.indexOf(child) < 0) { v.cityAway.push(child); }
    }
  }

  /** Back in sight, each part as the city wants it by now. */
  function showCityAgain(v) {
    (v.cityAway || []).forEach(function (child) {
      // What was last asked of it: getAttribute would answer how it is now, hidden.
      child.visible = child.el === v.rootEl || child.el?.components?.visible?.data !== false;
    });
    v.cityAway = null;
  }

  function enterMetro(v) {
    v.metro = buildMetroBoard(v);
    // The rays reach what is hidden too: the buildings stop being a target.
    v.buildingsEl?.classList?.remove(RAYCAST_CLASS);
    hideCity(v);
    if (v.turnSummary?.turn >= 0) { hideTurnSummary(v); }
  }

  function dropMetro(v) {
    var metro = v.metro;
    if (!metro) { return; }
    setMetroCursor(v, false);
    clearMetroLayer(v, metro);
    // The shapes of the trains are the workers': only their paint goes, with the view.
    metro.el.parentNode?.removeChild(metro.el);
    v.metro = null;
  }

  function leaveMetro(v) {
    dropMetro(v);
    v.buildingsEl?.classList?.add(RAYCAST_CLASS);
    showCityAgain(v);
    if (v.turnSummary?.turn >= 0) { hideTurnSummary(v); }
  }

  function renderMetro(v, cityState, animate, options) {
    var metro = v.metro;
    var index = cityState.stepIndex;
    var turns = metroTurns(v, index);
    if (!turns.list[1]) { return; }
    var key = metroKey(v, metro, turns, index);
    var moved = metro.key !== key;
    if (moved) {
      metro.key = key;
      layoutMetro(v, metro, turns, index);
      // Another turn or page: the trains come in from the left.
      Object.keys(metro.trains).forEach(function (actor) { metro.trains[actor].x = null; });
    }
    var band = metro.bands[1];
    paintMetroStops(v, metro, index);
    Object.keys(metro.texts).forEach(function (id) { metro.texts[id].used = false; });
    metro.bands.forEach(function (one) { if (one) { writeMetroHeading(v, metro, one, turns, index); } });
    writeMetroNames(v, metro, band, index);
    Object.keys(metro.texts).forEach(function (id) {
      var entry = metro.texts[id];
      if (entry.shown && !entry.used) { entry.shown = false; setNodeVisible(entry.node, false); }
    });
    [0, 2].forEach(function (order) {
      (metro.bands[order]?.lines || []).forEach(function (line) { drawMetroLine(line, order ? -Infinity : Infinity); });
    });
    sendMetroTrains(v, metro, band, index, animate ? hopDuration(index) : 0);
    var step = v.timeline.steps[index];
    var stop = step ? band.stations.find(function (one) { return one.station === metro.places[step.actor]; }) : null;
    metro.halo.visible = !!stop;
    if (stop) { metro.halo.position.set(stop.x, stop.y, 0.016); metro.halo.scale.setScalar(stop.r * 1.45); }
    if (options?.reason !== 'refresh') { showMetroCard(v, null); }
  }

  function refreshMetro(v) {
    if (!v.metro || !v.cityState) { return; }
    v.metro.key = '';
    renderMetro(v, v.cityState, false, {});
  }

  function tickMetro(v, dt, time) {
    var metro = v.metro;
    if (!metro) { return; }
    hideCity(v);
    var band = metro.bands[1];
    var moving = false;
    for (var actor in metro.trains) {
      var train = metro.trains[actor];
      if (train.t < 1 && train.x !== null) { moveMetroTrain(train, dt); moving = true; }
    }
    if (moving && band) { drawMetroRoads(v, metro, band, v.cityState ? v.cityState.stepIndex : -1); }
    if (time - (metro.polledAt || 0) >= 90) { metro.polledAt = time; pollMetro(v, metro); }
  }

  // -- The pointer -----------------------------------------------------------------

  function metroPoint(metro, point) { return metro.board.object3D.worldToLocal(metro.scratch = (metro.scratch || new (three().Vector3)()).copy(point)); }

  /** What is at a point of the board: { stop } a station, { turn } a turn's own row, or null. */
  function metroUnder(metro, point) {
    var best = null;
    var reach = Infinity;
    (metro.stops || []).forEach(function (stop) {
      var distance = Math.hypot(stop.x - point.x, stop.y - point.y);
      if (distance < Math.max(0.03, stop.r * 2) && distance < reach) { best = stop; reach = distance; }
    });
    if (best) { return { stop: best }; }
    var order = point.y > BOARD.top ? 0 : point.y < BOARD.bottom ? 2 : point.y > BOARD.mapTop + 0.14 ? 1 : -1;
    return metro.bands[order] ? { band: metro.bands[order] } : null;
  }

  /** A station takes the playhead to its first step, a neighbour turn to its start; the heading opens the turn's card. */
  function clickMetro(v, point) {
    var under = metroUnder(v.metro, point);
    if (!under) { return; }
    if (under.stop) { playbackByPerson('seek', under.stop.station.steps[0]); return; }
    if (under.band.current) { toggleTurnSummaryByPerson(v, under.band.turn.index); return; }
    playbackByPerson('seek', under.band.turn.start);
  }

  function pollMetro(v, metro) {
    var under = null;
    raycasterEls(v).forEach(function (el) {
      var caster = el.components?.raycaster;
      if (under || !caster || caster.data?.enabled === false) { return; }
      var hit = caster.getIntersection?.(metro.surface);
      if (hit?.point) { under = metroUnder(metro, metroPoint(metro, hit.point)); }
    });
    setMetroCursor(v, !!under);
    if (metro.hover !== (under?.stop || null)) { showMetroCard(v, under?.stop || null); }
  }

  function setMetroCursor(v, on) {
    var canvas = v.rootEl.sceneEl?.canvas;
    if (!canvas?.style || v.metro.cursor === on) { return; }
    v.metro.cursor = on;
    canvas.style.cursor = on ? 'pointer' : '';
  }

  /** What happened at a station, for whoever points at it. */
  function metroCardModel(v, station) {
    var steps = station.steps.map(function (index) { return v.timeline.steps[index]; });
    var first = station.steps[0] + 1;
    var last = station.steps[station.steps.length - 1] + 1;
    var sum = function (key) { return steps.reduce(function (total, step) { return total + toNumber(step[key], 0); }, 0); };
    var step = station.step;
    var subject = station.files.length === 1 ? v.files[station.files[0]].path : metroSubject(station, v.dataset, v.timeline);
    var outcome = station.kind === 'write' && steps.some(function (one) { return one.added !== undefined || one.removed !== undefined; })
      ? '+' + sum('added') + ' / -' + sum('removed') + ' lines'
      : station.failed ? 'Failed' + (toNumber(step.exitCode, 0) ? ' (exit ' + step.exitCode + ')' : '')
        : station.files.length > 1 ? compact(station.files.map(function (file) { return v.files[file].name; }).join(', '), 62) : '';
    return {
      title: metroTitle(station),
      subtitle: subject.length > 36 && station.files.length === 1 ? '...' + subject.slice(-33) : subject,
      accentColor: station.test === 'pass' ? COLORS.executeOk : kindColor(station.kind, station.failed),
      primary: v.timeline.actors[station.actor].label + (last > first ? '  -  steps ' + first + ' to ' + last : '  -  step ' + first),
      secondary: outcome
    };
  }

  function showMetroCard(v, stop) {
    var metro = v.metro;
    metro.hover = stop;
    if (!stop) { if (metro.card) { setNodeVisible(metro.card.wrap, false); } return; }
    if (!metro.card) {
      var tooltip = common().createTooltip?.({ width: 2.2, height: 0.95, accentColor: ACCENT, raycastClass: '' });
      if (!tooltip) { return; }
      // Read from the table's front: fewer and bigger letters than in a legend.
      [tooltip.subtitle, tooltip.primary, tooltip.secondary].forEach(function (node) { node.setAttribute('wrap-count', 30); });
      var wrap = entity('a-entity', { scale: METRO_CARD + ' ' + METRO_CARD + ' ' + METRO_CARD, 'data-codexr-role': 'agent-flow metro card' });
      wrap.appendChild(tooltip.root);
      metro.el.appendChild(wrap);
      metro.card = { wrap: wrap, tooltip: tooltip };
    }
    common().updateTooltip(metro.card.tooltip, metroCardModel(v, stop.station), null, { width: 2.2, height: 0.95, titleLength: 26, subtitleLength: 36, primaryLength: 36, secondaryLength: 36, animationDuration: 120 });
    var height = metro.card.tooltip.height * METRO_CARD;
    // Over the station, or under it near the top of the board.
    var y = stop.y + 0.2 + height / 2;
    if (y + height / 2 > BOARD.height / 2 + 0.25) { y = stop.y - 0.1 - height / 2; }
    var x = Math.max(-BOARD.width / 2 + 0.7, Math.min(BOARD.width / 2 - 0.7, stop.x));
    metro.card.wrap.setAttribute('position', x + ' ' + y + ' 0.16');
    setNodeVisible(metro.card.wrap, true);
  }

  /** What the harness reads: the map on the board, or null. */
  function metroSnapshot(v) {
    var metro = v?.metro;
    var band = metro?.bands[1];
    if (!band) { return null; }
    return {
      turn: band.turn.index, page: band.page.page, pages: band.page.pages, stations: band.stations.length,
      at: v.cityState?.current ? metro.places[v.cityState.current.actor]?.verb : '',
      trains: Object.keys(metro.trains).filter(function (actor) { return metro.trains[actor].x !== null; }).map(function (actor) {
        return { actor: Number(actor), x: metro.trains[actor].x, moving: metro.trains[actor].t < 1 };
      }),
      drawn: band.lines.map(function (line) { return { actor: line.actor, slices: line.slices, of: line.xs.length - 1 }; }),
      card: metro.card && metro.hover ? metro.card.tooltip.title.getAttribute('value') : null,
      texts: Object.keys(metro.texts).filter(function (id) { return metro.texts[id].shown; }).length
    };
  }

  registerSceneView({
    id: 'metro', label: 'Metro map', toggles: [], files: false,
    available: function (v) { return v.timeline.count ? '' : 'The metro map needs a first step'; },
    enter: enterMetro, leave: leaveMetro, render: renderMetro, refresh: refreshMetro, tick: tickMetro, destroy: dropMetro,
    // The turn's card, asked for by hand: in front of the board, to its right.
    cardHome: function () { return { x: 1.45, y: 0.12, z: 0.85 }; },
    shot: function () { return { x: 0, y: BOARD.y, z: BOARD.z, label: 'Metro map' }; }
  });
