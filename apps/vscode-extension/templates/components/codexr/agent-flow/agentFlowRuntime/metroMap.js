// == agentFlowRuntime.js | metroMap (assembled per manifest.json; see COMPONENTS.md) ==
  // The plan of one turn as a metro map (#1550, docs/agent-flow/metro-map.md).
  // Pure: timeline + turn -> stations on a grid (column = order, lane = who, or
  // the detour after a failed test) and the lines that join them. metroView.js
  // draws it.

  var METRO = {
    // Columns on the board at once: past this the map turns the page.
    columns: 10,
    red: '#f43f5e'
  };

  /** The verdict of the test runs among a turn's steps, by step: { index: 'pass' | 'fail' }. */
  function metroTestRuns(dataset, turnIndex, steps) {
    var runs = {};
    (summaryOf(dataset, turnIndex)?.summary.tests || []).forEach(function (run) { runs[run.seq] = run.result; });
    var found = {};
    steps.forEach(function (step) {
      if (runs[step.seq] === 'pass' || runs[step.seq] === 'fail') { found[step.index] = runs[step.seq]; }
    });
    return found;
  }

  /** What a write did: the word on its station. */
  function metroWriteVerb(step, files) {
    if (step.deletes?.length) { return step.creates?.length ? 'Move' : 'Delete'; }
    var file = files[step.files[0]];
    return step.creates?.length || (file?.created && file.firstStep === step.seq) ? 'Create' : 'Edit';
  }

  function metroVerb(step, files, test) {
    if (test) { return test === 'pass' ? 'Tests pass' : 'Tests fail'; }
    if (step.kind === 'write') { return metroWriteVerb(step, files); }
    if (step.kind === 'wait') { return step.status === 'failed' ? 'Rejected' : 'Waiting'; }
    var words = { read: 'Read', search: 'Search', execute: 'Run', delegate: 'Delegate', mcp: 'MCP' };
    return words[step.kind] || compact(step.tool || step.kind, 12);
  }

  /** Whether step `next` can share the station of the steps before it. `loose`: the same kind is enough. */
  function metroSameStop(station, next, verb, test, loose) {
    if (!station || test || station.test || next.failed || station.failed || station.kind !== next.kind) { return false; }
    if (next.kind === 'delegate') { return true; }
    if (station.verb !== verb) { return false; }
    return loose || station.files.join() === next.files.join() && (next.files.length > 0 || next.kind !== 'execute');
  }

  /** A turn's steps as stations, in order; `loose` joins every run of the same kind of one agent. */
  function metroStations(dataset, steps, tests, loose) {
    var stations = [];
    var last = {};
    var granted = {};
    steps.forEach(function (step) {
      var test = tests[step.index] || null;
      var verb = metroVerb(step, dataset.files, test);
      var before = last[step.actor];
      // A permission that was given is part of what it was asked for.
      if (step.kind === 'wait' && step.status === 'done') { (granted[step.actor] = granted[step.actor] || []).push(step.index); return; }
      if (metroSameStop(before, step, verb, test, loose) && !granted[step.actor]) {
        before.steps.push(step.index);
        before.count += 1;
        step.files.forEach(function (file) { if (before.files.indexOf(file) < 0) { before.files.push(file); } });
        before.step = step;
        return;
      }
      var station = {
        actor: step.actor, kind: step.kind, verb: verb, test: test, failed: !!step.failed || test === 'fail',
        steps: (granted[step.actor] || []).concat(step.index), count: 1, files: step.files.slice(), step: step, column: 0, lane: 0, detour: false
      };
      granted[step.actor] = null;
      last[step.actor] = station;
      stations.push(station);
    });
    return stations;
  }

  /**
   * After a failed test the main agent is on a detour until the tests pass:
   * the stations in between are marked, and one entry per detour comes back,
   * `open` when the tests never passed in this turn.
   */
  function metroDetours(stations) {
    var main = stations.filter(function (station) { return station.actor === 0; });
    var detours = [];
    var current = null;
    main.forEach(function (station) {
      if (current && station.test === 'pass') { current.open = false; current = null; return; }
      if (current) { station.detour = true; current.stations.push(station); return; }
      if (station.test === 'fail') { current = { from: station, stations: [], open: true }; detours.push(current); }
    });
    return detours.filter(function (detour) { return detour.stations.length > 0; });
  }

  /** The sub-agents of a turn: the station they leave from (null: they were already out) and their own stations. */
  function metroBranches(timeline, turn, stations) {
    var branches = [];
    timeline.actors.forEach(function (lane) {
      var own = stations.filter(function (station) { return station.actor === lane.index; });
      if (lane.index === 0 || !own.length) { return; }
      var from = stations.find(function (station) { return station.steps.indexOf(lane.spawnIndex) >= 0 && station.actor !== lane.index; }) || null;
      var end = timeline.steps[lane.lastIndex];
      branches.push({
        actor: lane.index, parent: from ? from.actor : 0, from: from, stations: own, lane: 0, to: null,
        // Back on the line when its last step was in this turn and is over.
        ended: end.turn === turn.index && end.status !== 'running'
      });
    });
    return branches;
  }

  /** The station of its parent (or of the main agent) where a finished branch comes back, or null: after the last one. */
  function metroJoin(branch, stations) {
    var last = branch.stations[branch.stations.length - 1].step.index;
    var after = function (actor) {
      return stations.find(function (station) { return station.actor === actor && station.steps[0] > last; }) || null;
    };
    var home = after(branch.parent);
    if (!home && branch.parent !== 0) { branch.parent = 0; home = after(0); }
    return home;
  }

  /** Columns in the order of time: agents working at once share them, and nobody comes back before leaving. */
  function metroColumns(stations, branches) {
    var lastOf = {};
    var top = -1;
    stations.forEach(function (station) {
      var column = Math.max(top, 0, (lastOf[station.actor] ?? -1) + 1);
      branches.forEach(function (branch) {
        if (branch.stations[0] === station && branch.from) { column = Math.max(column, branch.from.column + 1); }
        if (branch.to === station) { column = Math.max(column, lastOf[branch.actor] + 1); }
      });
      station.column = column;
      lastOf[station.actor] = column;
      top = Math.max(top, column);
    });
    return top + 1;
  }

  /** A free lane for each branch and detour: +1 is above the main line, -1 below. */
  function metroLanes(branches, detours) {
    var spans = branches.map(function (branch) { return { owner: branch, order: [-1, 1, -2, 2, -3, 3, -4, 4] }; })
      .concat(detours.map(function (detour) { return { owner: detour, order: [1, -1, 2, -2, 3, -3, 4, -4] }; }));
    spans.forEach(function (span) {
      span.first = span.owner.stations[0].column;
      span.last = span.owner.stations[span.owner.stations.length - 1].column;
    });
    spans.sort(function (a, b) { return a.first - b.first; });
    var busy = {};
    spans.forEach(function (span) {
      var free = span.order.find(function (lane) { return busy[lane] === undefined || busy[lane] + 1 < span.first; });
      // More at once than lanes: with the one that ends first.
      var lane = free !== undefined ? free : span.order.reduce(function (best, one) { return busy[one] < busy[best] ? one : best; });
      busy[lane] = Math.max(busy[lane] ?? -1, span.last);
      span.owner.lane = lane;
      span.owner.stations.forEach(function (station) { station.lane = lane; });
    });
  }

  /** A line over the grid, cut where its colour changes: [{ actor, red, points: [[column, lane]...] }]. */
  function metroPieces(actor, nodes) {
    var pieces = [];
    for (var i = 1; i < nodes.length; i += 1) {
      var red = !!(nodes[i - 1].detour || nodes[i].detour);
      var piece = pieces[pieces.length - 1];
      if (!piece || piece.red !== red) {
        piece = { actor: actor, red: red, points: [[nodes[i - 1].column, nodes[i - 1].lane]] };
        pieces.push(piece);
      }
      piece.points.push([nodes[i].column, nodes[i].lane]);
    }
    return pieces;
  }

  /**
   * The map of a turn: { turn, stations, columns, lanes: [lowest, highest],
   * lines, detours, branches }. `maxColumns`: over it, runs of the same kind
   * of step share a station.
   */
  function metroModel(dataset, timeline, turn, maxColumns) {
    var steps = timeline.steps.filter(function (step) { return step.turn === turn.index; });
    var tests = metroTestRuns(dataset, turn.index, steps);
    var model = null;
    [false, true].some(function (loose) {
      var stations = metroStations(dataset, steps, tests, loose);
      var detours = metroDetours(stations);
      var branches = metroBranches(timeline, turn, stations);
      branches.forEach(function (branch) { branch.to = branch.ended ? metroJoin(branch, stations) : null; });
      model = { turn: turn, stations: stations, detours: detours, branches: branches, columns: metroColumns(stations, branches) };
      return model.columns <= maxColumns;
    });
    metroLanes(model.branches, model.detours);
    var main = model.stations.filter(function (station) { return station.actor === 0; });
    // Branches that end after the last station of the main line: the line goes on to meet them.
    var late = model.branches.filter(function (branch) { return branch.ended && !branch.to && main.length; });
    if (late.length) {
      main.push({ column: model.columns, lane: main[main.length - 1].detour ? main[main.length - 1].lane : 0, detour: main[main.length - 1].detour });
      late.forEach(function (branch) { branch.to = main[main.length - 1]; });
      model.columns += 1;
    }
    model.lines = metroPieces(0, main);
    model.branches.forEach(function (branch) {
      model.lines = model.lines.concat(metroPieces(branch.actor, [branch.from, branch.to].reduce(function (nodes, end, side) {
        return !end ? nodes : side ? nodes.concat({ column: end.column, lane: end.lane }) : [{ column: end.column, lane: end.lane }].concat(nodes);
      }, branch.stations.map(function (station) { return { column: station.column, lane: station.lane }; }))));
    });
    var used = model.stations.map(function (station) { return station.lane; }).concat(0);
    model.lanes = [Math.min.apply(null, used), Math.max.apply(null, used)];
    return model;
  }

  /** The station each agent is at when the playhead is on `index`: { actor: station }. */
  function metroPlaces(model, index) {
    var places = {};
    model.stations.forEach(function (station) { if (station.steps[0] <= index) { places[station.actor] = station; } });
    return places;
  }

  /** The columns shown: { from, to, page, pages }. The last column of a page is the first of the next. */
  function metroPage(columns, column, size) {
    if (columns <= size) { return { from: 0, to: Math.max(0, columns - 1), page: 0, pages: 1 }; }
    var pages = Math.ceil((columns - 1) / (size - 1));
    var page = Math.max(0, Math.min(pages - 1, Math.floor(column / (size - 1))));
    var from = Math.min(page * (size - 1), columns - size);
    return { from: from, to: from + size - 1, page: page, pages: pages };
  }

  /** A line as the metro draws it, in board metres: straight along the lanes, 45 degrees between two of them. */
  function metroBends(points, place) {
    var bent = [];
    points.forEach(function (point, order) {
      var here = place(point[0], point[1]);
      var before = bent[bent.length - 1];
      if (order && Math.abs(before[1] - here[1]) > 1e-6) {
        // Next to the station that is off the main line, so the slope clears the names under the others.
        var run = Math.min(Math.abs(here[1] - before[1]), (here[0] - before[0]) * 0.55);
        var middle = (here[0] + before[0]) / 2;
        bent.push([middle - run / 2, before[1]], [middle + run / 2, here[1]]);
      }
      bent.push(here);
    });
    return bent;
  }

  /** The part of a left-to-right line between two x, or [] when it is all outside. */
  function metroClip(points, x0, x1) {
    var out = [];
    for (var i = 1; i < points.length; i += 1) {
      var a = points[i - 1];
      var b = points[i];
      if (b[0] <= x0 || a[0] >= x1 || b[0] - a[0] < 1e-9) { continue; }
      var at = function (x) { return [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])]; };
      if (!out.length) { out.push(at(Math.max(a[0], x0))); }
      out.push(at(Math.min(b[0], x1)));
    }
    return out;
  }

  /** Height of the lines of an agent at `x`: where its train is on the way between two stations. */
  function metroHeightAt(lines, x) {
    for (var l = 0; l < lines.length; l += 1) {
      var points = lines[l];
      for (var i = 1; i < points.length; i += 1) {
        if (x >= points[i - 1][0] - 1e-6 && x <= points[i][0] + 1e-6) {
          var width = points[i][0] - points[i - 1][0];
          return width < 1e-9 ? points[i][1] : points[i - 1][1] + (points[i][1] - points[i - 1][1]) * (x - points[i - 1][0]) / width;
        }
      }
    }
    return null;
  }

  /** A name in `rows` rows of `width` characters, cut where a file name breaks (camel humps, dots, dashes). */
  function metroWrap(value, width, rows) {
    var parts = String(value || '').match(/[A-Z]?[^A-Z\s._\-/]*[\s._\-/]*/g).filter(Boolean);
    var lines = [''];
    parts.forEach(function (part) {
      var last = lines.length - 1;
      if ((lines[last] + part).trim().length <= width || !lines[last]) { lines[last] += part; } else { lines.push(part); }
    });
    var tail = lines[lines.length - 1].trim();
    // An extension alone in its row reads as another name.
    if (lines.length > 1 && tail.length < 4 && lines.length <= rows) { lines.splice(-2, 2, lines[lines.length - 2] + tail); width += 4; }
    if (lines.length > rows) {
      // The end of a file name says as much as its start.
      lines = lines.slice(0, rows - 1).concat(lines.slice(rows - 1).join(''));
    }
    return lines.map(function (line) { return compact(line.trim(), width); });
  }

  /** What a station is about: its file, how many, the command, the agents it sent. */
  function metroSubject(station, dataset, timeline) {
    if (station.kind === 'delegate') {
      var sent = station.steps.map(function (index) { return timeline.steps[index].spawns; }).filter(function (actor) { return actor !== null; });
      return sent.length === 1 ? timeline.actors[sent[0]].label : sent.length ? sent.length + ' agents' : station.step.title;
    }
    if (station.kind === 'execute') { return station.step.command || station.step.title; }
    if (station.kind === 'mcp') { return station.step.mcpTool || station.step.title; }
    if (station.kind === 'search' && station.steps.length === 1) { return station.step.title; }
    if (station.files.length === 1 || station.verb === 'Move') { return dataset.files[station.files[station.files.length - 1]].name; }
    return station.files.length ? station.files.length + ' files' : station.step.title;
  }

  function metroTitle(station) {
    return station.verb + (station.count > 1 && !station.test && station.kind !== 'execute' ? ' x' + station.count : '');
  }
