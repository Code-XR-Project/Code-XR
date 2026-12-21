// == agentFlowRuntime.js | pointer (assembled per manifest.json; see COMPONENTS.md) ==
  // #1141 (docs/agent-flow/pointing.md): "look here". The chat's agent
  // (focus_file of the Agent Kit) or the editor's "Reveal in XR scene" names
  // a file; its building is lit by a beacon, its legend is pinned and, when
  // asked, the desktop camera flies to it. The request arrives through
  // analysis-table's sceneReveal.js, local pages only.
  //
  // The request is kept by path, not by index: a live refresh reorders or
  // rebuilds the city and the beacon finds its building again. It goes away
  // with the next request, Escape, the person's own pin or unpin, the next
  // prompt (an agent's) or POINTER.editorMs (the editor's).

  var POINTER = {
    color: '#fde68a',
    // The column reaches the band of the legends, at least this high.
    minBeam: 0.16,
    editorMs: 8000,
    // A request for a city still loading waits this long.
    pendingMs: 20000,
    // How long the Director leaves the camera on what was pointed at.
    directorHoldMs: 9000,
    elevation: 0.42
  };

  function pointerPath(value) {
    return String(value || '').replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '');
  }

  /** The building of `path`: the exact path, else the same one in another case (Windows, macOS); -1 when the city has none. */
  function pointerFileIndex(files, path) {
    var wanted = pointerPath(path);
    var folded = wanted.toLowerCase();
    var loose = -1;
    for (var i = 0; wanted && i < (files || []).length; i += 1) {
      var candidate = pointerPath(files[i]?.path);
      if (candidate === wanted) { return i; }
      if (loose < 0 && candidate.toLowerCase() === folded) { loose = i; }
    }
    return loose;
  }

  /** The floor of function `name` (`Foo.bar`, `Foo::bar` and `bar` are the same function); -1 when it has none standing. */
  function pointerFloorIndex(file, name) {
    var last = function (value) { return String(value || '').replace(/\(.*$/, '').split(/::|\.|#/).pop().trim(); };
    var wanted = last(name);
    if (!wanted) { return -1; }
    var floors = file?.floors || [];
    var standing = function (floor) { return !(Number(floor?.diedStep) >= 0); };
    var exact = floors.findIndex(function (floor) { return standing(floor) && floor.name === name; });
    return exact >= 0 ? exact : floors.findIndex(function (floor) { return standing(floor) && last(floor.name) === wanted; });
  }

  /**
   * Whether the person prompted after `since` (epoch ms). By the turns' own
   * clock, not their count: the dataset runs seconds behind the chat, so the
   * very turn the agent points from often arrives after the request. Only
   * pages of this machine are pointed at, so both clocks are the same one.
   */
  function promptedSince(since) {
    var turns = state.dataset?.turns || [];
    return turns.length > 0 && Number(turns[turns.length - 1].startedAt) > since;
  }

  /**
   * Points at a file: { path, functionName, by, fly }. `by` names the agent
   * that points (empty: the editor). Returns { shown, flight, reason }; a
   * city still loading answers 'pending' and points once it stands.
   */
  function pointAt(request) {
    clearPointer();
    var path = pointerPath(request?.path);
    if (!path) { return { shown: false, flight: null, reason: 'no-target' }; }
    state.pointer = {
      path: path, functionName: String(request.functionName || ''), by: String(request.by || ''), fly: !!request.fly,
      at: now(), epoch: Date.now(), view: null, files: null, file: -1, floor: -1, applied: false, flight: null
    };
    if (!view?.cityState) { return { shown: false, flight: null, reason: 'pending' }; }
    return applyPointer(view);
  }

  /** Finds the building in the view on show, pins its legend and lights it; the flight happens once per request. */
  function applyPointer(v) {
    var p = state.pointer;
    var first = !p.applied;
    p.view = v;
    p.files = v.files;
    p.file = pointerFileIndex(v.files, p.path);
    p.floor = p.file >= 0 && p.functionName ? pointerFloorIndex(v.files[p.file], p.functionName) : -1;
    var box = p.file >= 0 ? highlightBoxOf(v, p.file) : null;
    if (!box) {
      if (first) { clearPointer(); }
      return { shown: false, flight: null, reason: p.file >= 0 ? 'not-standing' : 'no-target' };
    }
    p.applied = true;
    v.pin = null;
    togglePin(v, p.file, p.floor);
    ensureBeacon(v);
    tickPointer(v, v.clockAt || 0);
    if (first && p.by) {
      p.status = compact(p.by + ' points at ' + v.files[p.file].name, 90);
      setStatus(p.status, false);
    }
    if (first && p.fly) { p.flight = flyToPointer(v, box); }
    return { shown: true, flight: p.flight, reason: '' };
  }

  /** The desktop flight, framing the building with its legend; a headset declines it. */
  function flyToPointer(v, box) {
    var flyTo = root.CodeXRCommonRuntime?.flyCameraTo;
    if (typeof flyTo !== 'function') { return { flown: false, reason: 'no-runtime' }; }
    var legend = v.legends?.pinned;
    var rise = legendAltitude(v) + (legend?.height || 0) - v.city.getBuildingTop(state.pointer.file).y;
    var flight = flyTo({
      minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y + Math.max(0, rise), maxZ: box.max.z
    }, { label: state.pointer.path, reduced: directorReducedMotion(), elevation: POINTER.elevation, margin: 1.25 }) || { flown: false, reason: 'no-camera' };
    // The viewer asked for the Director: it lends the camera and takes it back.
    if (flight.flown) { holdDirector(POINTER.directorHoldMs, state.pointer.by ? state.pointer.by + ' points at ' + v.files[state.pointer.file].name : 'Showing ' + v.files[state.pointer.file].name); }
    return flight;
  }

  /** The beacon: a column of light over the roof, and a ring at the foot or around the named function's floor. */
  function ensureBeacon(v) {
    if (v.beacon) { return v.beacon; }
    var T = three();
    var material = function (opacity) {
      return new T.MeshBasicMaterial({ color: POINTER.color, transparent: true, opacity: opacity, depthWrite: false, side: T.DoubleSide, forceSinglePass: true });
    };
    var columnGeometry = new T.CylinderGeometry(1, 1, 1, 28, 1, true);
    columnGeometry.translate(0, 0.5, 0);
    var ringGeometry = new T.RingGeometry(0.86, 1, 48);
    ringGeometry.rotateX(-Math.PI / 2);
    var group = new T.Group();
    group.name = 'agentFlowPointer';
    var column = new T.Mesh(columnGeometry, material(0.2));
    var core = new T.Mesh(columnGeometry, material(0.42));
    var ring = new T.Mesh(ringGeometry, material(0.95));
    group.add(column, core, ring);
    v.group.add(group);
    v.beacon = { group: group, column: column, core: core, ring: ring };
    return v.beacon;
  }

  function removeBeacon(v) {
    if (!v?.beacon) { return; }
    v.group.remove(v.beacon.group);
    disposeObject(v.beacon.group);
    v.beacon = null;
  }

  /** Ends the pointing: the beacon goes, and the legend it pinned when it is still that one. */
  function clearPointer() {
    var p = state.pointer;
    state.pointer = null;
    if (!p?.view || p.view !== view) { return; }
    if (p.status && state.status === p.status) { setStatus('', false); }
    removeBeacon(view);
    if (p.applied && samePick(view.pin, p.file, null)) { togglePin(view, p.file, p.floor); }
  }

  /** Whether the request on show has run its course. */
  function pointerExpired(p, v) {
    var age = now() - p.at;
    if (!p.applied) { return age > POINTER.pendingMs; }
    // Unpinned, or another building or station pinned: the person moved on.
    if (p.view === v && !samePick(v.pin, p.file, null)) { return true; }
    if (!p.by) { return age > POINTER.editorMs; }
    return promptedSince(p.epoch);
  }

  /** Every frame: follows the building (it grows, moves in a refresh, opens its floors). */
  function tickPointer(v, time) {
    var p = state.pointer;
    if (!p) { return; }
    if (pointerExpired(p, v)) { clearPointer(); return; }
    if (p.view !== v || p.files !== v.files) {
      if (v.cityState) { applyPointer(v); }
      return;
    }
    var beacon = v.beacon;
    var c = v.city.state;
    var file = c?.files?.[p.file];
    if (!beacon || !file) { return; }
    var base = c.baseY[p.file] || 0;
    var height = c.heights[p.file] || 0;
    beacon.group.visible = height > 0.0005;
    if (!beacon.group.visible) { return; }
    var radius = Math.hypot(file.w, file.d) * FOOTPRINT_FILL / 2 + 0.02;
    var opened = accordionTop(v, p.file);
    var roof = opened ? opened.y : base + height;
    var rise = Math.max(POINTER.minBeam, legendAltitude(v) - roof);
    var beat = state.motion ? Math.sin((Number(time) || 0) / 420) : 0;
    beacon.group.position.set(file.x, 0, file.z);
    beacon.column.position.y = roof;
    beacon.column.scale.set(radius, rise, radius);
    beacon.core.position.y = roof;
    beacon.core.scale.set(radius * 0.4, rise, radius * 0.4);
    beacon.column.material.opacity = 0.2 + beat * 0.06;
    beacon.core.material.opacity = 0.42 + beat * 0.1;
    var floorY = p.floor >= 0 ? v.city.getFloorMidY?.(p.file, p.floor) : null;
    beacon.ring.position.y = Number.isFinite(floorY) ? floorY : base + 0.006;
    beacon.ring.scale.setScalar(radius * (1.25 + beat * 0.08));
  }

  function bindPointerInput() {
    var onKey = function (event) {
      if (event?.key === 'Escape' && state.pointer && !event.defaultPrevented) { clearPointer(); }
    };
    doc()?.addEventListener?.('keydown', onKey);
    state.disposables.push(function () { doc()?.removeEventListener?.('keydown', onKey); });
  }

  /** What the harness and getState() read: the request on show, or null. */
  function pointerSnapshot() {
    var p = state.pointer;
    if (!p) { return null; }
    return { path: p.path, by: p.by, file: p.file, floor: p.floor, applied: p.applied, lit: !!p.view?.beacon?.group.visible, flight: p.flight };
  }
