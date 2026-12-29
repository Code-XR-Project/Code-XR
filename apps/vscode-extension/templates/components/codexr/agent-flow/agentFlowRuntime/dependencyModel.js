// == agentFlowRuntime.js | dependencyModel (assembled per manifest.json; see COMPONENTS.md) ==
  // The dependencies of the project as a thing to stand on (#1548,
  // docs/agent-flow/dependencies-view.md): pure functions, no scene.
  //
  // Every file with a dependency is a star over its own lot of the city, so
  // the place learnt in the city still holds. Its height is what it stands on:
  // a file that uses nothing is at the bottom, and every other one is a level
  // over the highest file it uses. A change below shakes what is above it.

  var STAR = {
    // Heights over the table: the lowest and the highest level, and the room a level likes to have.
    low: 0.26, high: 0.98, levelGap: 0.14,
    minRadius: 0.011, maxRadius: 0.05,
    // Of the lot's shorter side, so that two neighbours never touch.
    fill: 0.44,
    // The UFO's centre over the centre of its star: constant, so growing stars do not move it.
    hover: 0.17,
    // The size a file without dependencies keeps, lying on its lot.
    restScale: 0.6
  };

  /** Who uses whom: { uses[i], usedBy[i], pairs }, each list sorted and without repeats. */
  function dependencyLists(count, pairs) {
    var uses = [];
    var usedBy = [];
    for (var i = 0; i < count; i += 1) { uses.push([]); usedBy.push([]); }
    var seen = new Set();
    var kept = [];
    (pairs || []).forEach(function (pair) {
      var key = pair[0] * count + pair[1];
      if (pair[0] === pair[1] || seen.has(key)) { return; }
      seen.add(key);
      kept.push([pair[0], pair[1]]);
      uses[pair[0]].push(pair[1]);
      usedBy[pair[1]].push(pair[0]);
    });
    var ascending = function (a, b) { return a - b; };
    uses.forEach(function (list) { list.sort(ascending); });
    usedBy.forEach(function (list) { list.sort(ascending); });
    return { uses: uses, usedBy: usedBy, pairs: kept };
  }

  /**
   * The groups of files that use each other in a circle (strongly connected
   * components, Tarjan), without recursion: a long chain of files must not
   * overflow the stack. They come out users last, so levels are one pass.
   */
  function dependencyGroups(uses) {
    var order = 0;
    var index = new Array(uses.length).fill(-1);
    var low = new Array(uses.length).fill(0);
    var open = new Array(uses.length).fill(false);
    var stack = [];
    var groups = [];
    var close = function (node) {
      var group = [];
      var member;
      do { member = stack.pop(); open[member] = false; group.push(member); } while (member !== node);
      groups.push(group);
    };
    var visit = function (start) {
      var path = [{ node: start, next: 0 }];
      while (path.length) {
        var top = path[path.length - 1];
        var node = top.node;
        if (index[node] < 0) { index[node] = low[node] = order; order += 1; stack.push(node); open[node] = true; }
        if (top.next < uses[node].length) {
          var used = uses[node][top.next];
          top.next += 1;
          if (index[used] < 0) { path.push({ node: used, next: 0 }); } else if (open[used]) { low[node] = Math.min(low[node], index[used]); }
          continue;
        }
        path.pop();
        if (path.length) { var user = path[path.length - 1].node; low[user] = Math.min(low[user], low[node]); }
        if (low[node] === index[node]) { close(node); }
      }
    };
    for (var i = 0; i < uses.length; i += 1) { if (index[i] < 0) { visit(i); } }
    return groups;
  }

  /** { uses, usedBy, pairs, level[i] (-1 without dependencies), top, connected, circular[i] }. */
  function dependencyGraph(count, pairs) {
    var graph = dependencyLists(count, pairs);
    graph.level = new Array(count).fill(-1);
    graph.circular = new Array(count).fill(false);
    graph.top = 0;
    graph.connected = 0;
    dependencyGroups(graph.uses).forEach(function (group) {
      var inside = new Set(group);
      var level = 0;
      var alone = true;
      group.forEach(function (node) {
        if (graph.uses[node].length || graph.usedBy[node].length) { alone = false; }
        graph.uses[node].forEach(function (used) { if (!inside.has(used)) { level = Math.max(level, graph.level[used] + 1); } });
      });
      if (alone) { return; }
      group.forEach(function (node) { graph.level[node] = level; graph.circular[node] = group.length > 1; });
      graph.top = Math.max(graph.top, level);
      graph.connected += group.length;
    });
    return graph;
  }

  /** Every file a change in `index` can reach: those that use it, those that use them, and so on. */
  function dependencyReach(graph, index) {
    var seen = new Set([index]);
    var queue = [index];
    for (var i = 0; i < queue.length; i += 1) {
      graph.usedBy[queue[i]].forEach(function (user) { if (!seen.has(user)) { seen.add(user); queue.push(user); } });
    }
    seen.delete(index);
    return Array.from(seen);
  }

  function starRadius(file) {
    return Math.max(STAR.minRadius, Math.min(STAR.maxRadius, Math.min(file.w, file.d) * STAR.fill));
  }

  /** The size a star has with `loc` lines: its area is its lines, as a building's lot is. */
  function starRadiusAt(full, file, loc) {
    if (!(file.loc > 0) || !(loc >= 0)) { return full; }
    return Math.max(STAR.minRadius * 0.7, Math.min(STAR.maxRadius * 1.25, full * Math.sqrt(loc / file.loc)));
  }

  /** The height of every level: evenly apart, using the room there is. */
  function levelHeight(level, top) {
    var gap = top > 0 ? Math.min(STAR.levelGap, (STAR.high - STAR.low) / top) : 0;
    return STAR.low + level * gap;
  }

  /**
   * Where each star is (table-local): over its lot, at its level. A file
   * without dependencies stays on the ground, half sunk in its lot.
   * Returns { x, y, z, r, top }: arrays by file, and the height of the sky's ceiling.
   */
  function starPlaces(files, graph, baseY) {
    var places = { x: [], y: [], z: [], r: [], top: STAR.low };
    files.forEach(function (file, index) {
      var radius = starRadius(file);
      var level = graph.level[index];
      var y = level < 0 ? (baseY[index] || 0) : levelHeight(level, graph.top);
      if (level < 0) { radius *= STAR.restScale; }
      places.x.push(file.x);
      places.y.push(y);
      places.z.push(file.z);
      places.r.push(radius);
      places.top = Math.max(places.top, y + radius);
    });
    return places;
  }

  /**
   * What each dependency is telling now, by pair of `graph.pairs`:
   *   'gone'    one of its files is not there at this step
   *   'uses'    a file being looked at uses the other one
   *   'usedBy'  a file being looked at is used by the other one
   *   'unread'  its used file was changed, and the agent never opened the user
   *   'reached' its used file was changed, and the agent knows the user
   *   'plain'   nothing
   * `lit` marks the files being looked at (worked on, pointed at or pinned).
   */
  function dependencyRoles(graph, fileStates, lit) {
    var standing = function (index) { var file = fileStates[index]; return !!file && file.visible && !file.deleted; };
    return graph.pairs.map(function (pair) {
      var user = fileStates[pair[0]];
      var used = fileStates[pair[1]];
      if (!standing(pair[0]) || !standing(pair[1])) { return 'gone'; }
      if (lit[pair[1]]) { return used.touches.writes > 0 && !opened(user) ? 'unread' : 'usedBy'; }
      if (lit[pair[0]]) { return 'uses'; }
      if (used.touches.writes > 0) { return opened(user) ? 'reached' : 'unread'; }
      return 'plain';
    });
  }

  /** Read or changed; found in a search is not opened. */
  function opened(fileState) { return fileState.touches.reads + fileState.touches.writes > 0; }

  /** The files that use a changed file and that the agent neither read nor changed. */
  function unreadUsers(graph, fileStates) {
    var found = {};
    graph.pairs.forEach(function (pair) {
      var user = fileStates[pair[0]];
      var used = fileStates[pair[1]];
      if (!user || !used || used.deleted || !(used.touches.writes > 0)) { return; }
      if (user.visible && !user.deleted && !opened(user)) { found[pair[0]] = true; }
    });
    return found;
  }
