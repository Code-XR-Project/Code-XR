// == agentFlowRuntime.js | cityObject (assembled per manifest.json; see COMPONENTS.md) ==
  // -- The city object ----------------------------------------------------------

  /**
   * Builds the city on `el` (an a-entity) from {files, districts, outside,
   * plateHeight}. Synchronous, so the view can use it at once; the component
   * reuses the city when it initializes later.
   */
  function createCity(el, data) {
    var T = three();
    var files = data.files || [];
    var count = Math.max(1, files.length);
    var group = new T.Group();
    group.name = 'agentFlowCityChart';
    var c = {
      el: el, group: group, files: files, districts: data.districts || [], outside: data.outside || [],
      disposables: [], matrix: new T.Matrix4(), color: new T.Color(), scratch: new T.Vector3(),
      baseY: new Float32Array(count), heights: new Float32Array(count), heightAnims: {},
      colorKeys: new Array(count).fill(''), tints: new Array(count).fill(null),
      demolitions: {}, scaffolds: {}, foundations: {}, hazards: {},
      fade: new Float32Array(count).fill(1), fadeTargets: {}, onFadeChange: [], seeThroughStyle: SEE_THROUGH_STYLES[SEE_THROUGH_DEFAULT]
    };
    c.plateHeight = plateHeightOf(c.districts, data.plateHeight);
    buildPlates(c);
    buildBuildings(c);
    attachPlates(c);
    buildStreetNames(c);
    buildFloors(c, null);
    el.object3D.add(group);
    el.codexrCity = c;
    return c;
  }

  // `c.places` ({ x, y, z, r } by file) stands the files somewhere else than in
  // their building while another view is on the table (dependencyView.js).
  var cityApi = {
    getBuildingTop: function (c, index) {
      var file = c.files[index];
      if (!file) { return { x: 0, y: 0.2, z: 0 }; }
      if (c.places) { return { x: c.places.x[index], y: c.places.y[index] + c.places.r[index], z: c.places.z[index] }; }
      var height = Math.max(c.heights[index], c.heightAnims[index]?.to || 0);
      return { x: file.x, y: c.baseY[index] + height, z: file.z };
    },
    getBuildingBase: function (c, index) {
      var file = c.files[index];
      if (file && c.places) { return { x: c.places.x[index], y: c.places.y[index] - c.places.r[index], z: c.places.z[index] }; }
      return file ? { x: file.x, y: c.baseY[index], z: file.z } : { x: 0, y: 0, z: 0 };
    },
    getFootprint: function (c, index) {
      var file = c.files[index];
      if (file && c.places) { return { w: c.places.r[index] * 2, d: c.places.r[index] * 2 }; }
      return file ? { w: file.w * FOOTPRINT_FILL, d: file.d * FOOTPRINT_FILL } : { w: 0, d: 0 };
    },
    /** The plan at roof level: smaller than the footprint on a tower that steps in. */
    getTopFootprint: function (c, index) {
      var foot = cityApi.getFootprint(c, index);
      var scale = c.places ? 0.5 : topScaleOf(c, index);
      return { w: foot.w * scale, d: foot.d * scale };
    },
    getHeight: function (c, index) { return c.heights[index] || 0; },
    setBuildingHeight: function (c, index, height, animate, durationMs) {
      if (!c.files[index]) { return false; }
      var target = Math.max(0, Number(height) || 0);
      if (Math.abs(target - c.heights[index]) < 1e-5 && !c.heightAnims[index]) { return false; }
      if (animate && state.motion) {
        // Coming down already: the demolition ends it, with its rubble.
        if (target === 0 && c.heightAnims[index]?.demolish) { return false; }
        delete c.demolitions[index];
        c.heightAnims[index] = { from: c.heights[index], to: target, t: 0, dur: Math.max(120, durationMs || 600), ease: easeOutCubic };
        return false;
      }
      delete c.heightAnims[index];
      delete c.demolitions[index];
      clearRubble(c, index);
      c.heights[index] = target;
      writeBuildingMatrix(c, index);
      return true;
    },
    setBuildingColor: function (c, index, hex) {
      if (c.colorKeys[index] === hex) { return false; }
      c.colorKeys[index] = hex;
      c.buildings.setColorAt(index, c.color.set(hex));
      c.ghosts.setColorAt(index, c.color.set(ghostTint(c, hex)));
      c.colorsDirty = true;
      return true;
    },
    /** See-through: eases a building toward `alpha` (1 = opaque, solid again). */
    setFadeTarget: function (c, index, alpha) {
      if (!c.files[index]) { return; }
      var target = Math.max(0, Math.min(1, Number(alpha)));
      if (!Number.isFinite(target)) { return; }
      var current = c.fadeTargets[index];
      if (current === target || (current === undefined && Math.abs(c.fade[index] - target) < 1e-4)) { return; }
      c.fadeTargets[index] = target;
      if (!state.motion) { stepFade(c, Number(index), 1e9); }
    },
    getFade: function (c, index) { return c.fade[index] === undefined ? 1 : c.fade[index]; },
    fadedIndexes: function (c) {
      var result = [];
      for (var i = 0; i < c.files.length; i += 1) { if (c.fade[i] < FADE_OPAQUE) { result.push(i); } }
      return result;
    },
    /** Swaps the ghost look (alpha, edges, tint) and re-applies it to every faded building. */
    setSeeThroughStyle: function (c, name) {
      var style = SEE_THROUGH_STYLES[name];
      if (!style || style === c.seeThroughStyle) { return false; }
      c.seeThroughStyle = style;
      applyGhostStyle(c);
      return true;
    },
    getSeeThroughStyle: function (c) { return c.seeThroughStyle.name; },
    setRoofTint: function (c, index, hex) {
      if (!c.files[index] || c.tints[index] === (hex || null)) { return; }
      c.tints[index] = hex || null;
      c.roofs.setColorAt(index, c.color.set(hex || COLORS.parapet));
      writeRoofMatrix(c, index);
    },
    /** The share of a building's windows that are lit (facadeLight). */
    setBuildingLight: function (c, index, light) {
      setFacadeLight(c.facades, index, light);
      setFacadeLight(c.ghostFacades, index, light);
    },
    /** Rooms and brick only while the scene has frames to spare. */
    setFacadeDetail: function (c, on) { c.facadeDetail.value = on ? 1 : 0; },
    setRooftopsVisible: setRooftopsVisible,
    addScaffold: addScaffold,
    removeScaffold: removeScaffold,
    hasScaffold: function (c, index) { return !!c.scaffolds[index]; },
    /** Shows or hides a building's roof tint (the accordion hides it while the floors are out). */
    setRoofVisible: function (c, index, visible) {
      c.hiddenRoofs = c.hiddenRoofs || {};
      if (!!visible === !c.hiddenRoofs[index]) { return; }
      if (visible) { delete c.hiddenRoofs[index]; } else { c.hiddenRoofs[index] = true; }
      if (c.files[index]) { writeRoofMatrix(c, index); flushRoofs(c); }
    },
    /** Shows or hides a building's scaffold without removing it (the accordion hides it while open). */
    setScaffoldVisible: function (c, index, visible) {
      c.hiddenScaffolds = c.hiddenScaffolds || {};
      if (visible) { delete c.hiddenScaffolds[index]; } else { c.hiddenScaffolds[index] = true; }
      if (c.scaffolds[index]) { c.scaffolds[index].group.visible = !!visible; }
    },
    scaffoldIndexes: function (c) { return Object.keys(c.scaffolds).map(Number); },
    /** Buildings whose rubble is still falling (tests, seeks). */
    rubbleIndexes: function (c) { return Object.keys(c.rubble || {}).map(Number); },
    /** Crumbles a building: it leans, shrinks and sinks to nothing. */
    demolish: function (c, index, durationMs) {
      if (!c.files[index] || c.heights[index] <= 0.0005) { return; }
      if (!state.motion) { cityApi.setBuildingHeight(c, index, 0, false); return; }
      var dur = Math.max(300, durationMs || 900);
      // A slight lean only: the slabs breaking off the top carry the collapse.
      c.demolitions[index] = { t: 0, lean: (index % 2 ? 1 : -1) * 0.08 };
      startRubble(c, index, dur);
      c.heightAnims[index] = { from: c.heights[index], to: 0, t: 0, dur: dur, ease: function (t) { return t * t; }, demolish: true };
    },
    /** Raises a new building from its foundation to `height`. */
    raise: function (c, index, height, durationMs) {
      if (!c.files[index]) { return; }
      cityApi.setFoundation(c, index, true);
      if (!state.motion) { cityApi.setBuildingHeight(c, index, height, false); return; }
      delete c.demolitions[index];
      c.heights[index] = Math.min(c.heights[index], 0.001);
      writeBuildingMatrix(c, index);
      c.heightAnims[index] = { from: c.heights[index], to: Math.max(0, height), t: 0, dur: Math.max(300, durationMs || 900), ease: easeOutBack };
    },
    setFoundation: setFoundation,
    setHazard: setHazard,
    hazardIndexes: hazardIndexes,
    isAnimating: function (c) { return hasOwnKeys(c.heightAnims); },
    /** Per-frame: height tweens, crumbling, crane swing, tape pulse. Returns true while heights move. */
    tick: function (c, dt, timeMs) {
      // An idle city allocated two empty arrays a frame here (#475).
      var keys = hasOwnKeys(c.heightAnims) ? Object.keys(c.heightAnims) : NO_KEYS;
      keys.forEach(function (key) {
        var anim = c.heightAnims[key];
        anim.t = Math.min(1, anim.t + dt / anim.dur);
        var eased = (anim.ease || easeOutCubic)(anim.t);
        c.heights[key] = Math.max(0, anim.from + (anim.to - anim.from) * eased);
        if (c.demolitions[key]) { c.demolitions[key].t = anim.t; }
        writeBuildingMatrix(c, Number(key));
        if (anim.t >= 1) {
          delete c.heightAnims[key];
          if (anim.demolish) { delete c.demolitions[key]; c.heights[key] = 0; writeBuildingMatrix(c, Number(key)); }
        }
      });
      var fading = hasOwnKeys(c.fadeTargets) ? Object.keys(c.fadeTargets) : NO_KEYS;
      fading.forEach(function (key) { stepFade(c, Number(key), dt); });
      if (keys.length || fading.length) { markBuildingsDirty(c); }
      tickScaffolds(c, dt);
      var rubbleMoving = tickRubble(c, dt);
      tickHazards(c, timeMs || 0);
      flushRoofs(c);
      var floorsMoving = tickFloors(c, dt, timeMs || 0);
      return keys.length > 0 || fading.length > 0 || floorsMoving || rubbleMoving;
    },
    /** Pushes pending colour and matrix writes to the GPU. */
    flush: function (c) {
      writeDirtyFloorFiles(c);
      c.buildingsMoved = false;
      markBuildingsDirty(c);
      if (c.colorsDirty && c.buildings.instanceColor) { c.buildings.instanceColor.needsUpdate = true; }
      if (c.colorsDirty && c.ghosts.instanceColor) { c.ghosts.instanceColor.needsUpdate = true; }
      c.colorsDirty = false;
      markFloorsDirty(c);
    },
    dispose: function (c) {
      Object.keys(c.rubble || {}).forEach(function (key) { clearRubble(c, Number(key)); });
      c.group.parent?.remove(c.group);
      c.buildingsEl?.parentNode?.removeChild?.(c.buildingsEl);
      c.streetNamesEl?.parentNode?.removeChild?.(c.streetNamesEl);
      disposeTracked(c);
      if (c.el) { c.el.codexrCity = null; }
    }
  };

  /** Binds the API to one city: city.getBuildingTop(i) and so on. */
  function bindCityApi(c) {
    var bound = {};
    Object.keys(cityApi).forEach(function (name) {
      // Called many times per frame: forwarding through apply + concat built two arrays a call (#475).
      var method = cityApi[name];
      bound[name] = function (a, b, d, e, f, g) { return method(c, a, b, d, e, f, g); };
    });
    bound.state = c;
    return bound;
  }

  var AFRAME_LIFECYCLE = ['init', 'update', 'remove', 'tick', 'tock', 'play', 'pause'];

  function registerCityComponent() {
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent || aframe.components?.[CITY_COMPONENT]) { return; }
    aframe.registerComponent(CITY_COMPONENT, {
      init: function () {
        var c = this.el.codexrCity || (this.el.codexrCityData ? createCity(this.el, this.el.codexrCityData) : null);
        if (!c) { return; }
        var api = c.api || (c.api = bindCityApi(c));
        var component = this;
        // A-Frame calls a component's tick(time, delta) every frame: copying the
        // city's tick(dt, time) there fed it the clock as dt, finishing every
        // tween (heights, fades, floors) on the next frame. The view drives the
        // city's tick, so lifecycle names stay A-Frame's.
        Object.keys(api).forEach(function (name) {
          if (AFRAME_LIFECYCLE.indexOf(name) === -1) { component[name] = api[name]; }
        });
      },
      remove: function () {
        if (this.el.codexrCity && !this.el.codexrCity.external) { cityApi.dispose(this.el.codexrCity); }
      }
    });
  }

  /** Mounts a city entity under the view's root and returns its bound API. */
  function mountCity(v) {
    var el = entity('a-entity', { id: 'codexrAgentFlowCity', 'data-codexr-role': 'agent-flow city' });
    el.codexrCityData = { files: v.files, districts: v.dataset.districts, outside: v.outside, plateHeight: v.dataset.plateHeight };
    var c = createCity(el, el.codexrCityData);
    // The view owns the lifecycle (destroyView disposes it), not the component.
    c.external = true;
    c.api = bindCityApi(c);
    el.setAttribute(CITY_COMPONENT, '');
    v.rootEl.appendChild(el);
    v.cityEl = el;
    v.city = c.api;
    // Shared read-only views the overlays (turn rings, delta caps) draw from.
    v.baseY = c.baseY;
    v.heights = c.heights;
    v.heightAnims = c.heightAnims;
    v.matrix = new (three().Matrix4)();
    v.color = new (three().Color)();
    v.buildingsEl = c.buildingsEl;
    return v.city;
  }

  /** Heights straight to the state (seek, static mode) or tweened (forward step). */
  function applyHeights(v, cityState, animate, durationMs) {
    var changed = false;
    cityState.files.forEach(function (fileState, index) {
      var target = fileState.visible && !fileState.deleted ? fileState.height : 0;
      var current = v.heights[index];
      if (animate && state.motion) {
        if (fileState.deleted && current > 0.0005 && !v.heightAnims[index]) { v.city.demolish(index, durationMs * 1.3); return; }
        if (current <= 0.0005 && target > 0.0005 && v.files[index].created) { v.city.raise(index, target, durationMs * 1.4); return; }
      }
      if (v.city.setBuildingHeight(index, target, animate, durationMs)) { changed = true; }
    });
    if (changed) { v.city.flush(); }
  }

  /**
   * Per-instance colours for the current view (replay tint or heat), plus roof
   * tints, then the function floors (cityFloors.js). `animate`: a floor the
   * current step builds grows in.
   */
  function applyColors(v, cityState, animate) {
    var focus = {};
    var current = cityState.current;
    if (current && !state.toggles.heat && current.kind !== 'execute') {
      current.files.forEach(function (fileIndex) { focus[fileIndex] = current.failed ? 'failed' : current.kind; });
    }
    // A file the step deletes is torn down in the "removed" red, not built in orange (#594).
    if (current && !state.toggles.heat) {
      (current.deletes || []).forEach(function (fileIndex) { focus[fileIndex] = 'delete'; });
    }
    var unread = state.toggles.blast ? unreadDependentSet(v, cityState) : {};
    var involved = state.toggles.blast ? blastInvolvedSet(v, cityState) : null;
    var dirty = false;
    var paints = [];
    var context = { focus: focus, unread: unread, involved: involved };
    cityState.files.forEach(function (fileState, index) {
      var paint = buildingPaint(v, fileState, index, context);
      // The heat view speaks in colours only: lights would water them down.
      paint.light = state.toggles.heat ? 0 : facadeLight(fileState.touches, !!focus[index]);
      paints[index] = paint;
      if (v.city.setBuildingColor(index, paint.hex)) { dirty = true; }
      v.city.setRoofTint(index, state.toggles.heat ? null : roofTintFor(fileState));
      v.city.setBuildingLight(index, paint.light);
    });
    // The heat view stacks its delta caps on the roofs.
    v.city.setRooftopsVisible(!state.toggles.heat);
    if (dirty) { v.city.flush(); }
    applyFloors(v, cityState, paints, !!animate);
  }

  /**
   * One building's colour, and whether a view owns it (heat, blast radius, a
   * failure): then its floors only two-tone it.
   */
  function buildingPaint(v, fileState, index, context) {
    var unread = !!context.unread[index];
    var focus = context.focus[index];
    var hex;
    if (unread) {
      hex = COLORS.unread;
    } else if (focus === 'failed') {
      hex = COLORS.failed;
    } else if (state.toggles.heat) {
      hex = heatColor(fileState, v.outside[index]);
    } else {
      hex = replayColor(fileState, v.outside[index], focus);
    }
    var override = unread || focus === 'failed' || state.toggles.heat;
    // Blast radius: everything outside the written files and their
    // dependents steps back so the amber oversight signal carries.
    if (context.involved && !context.involved[index] && !unread) { return { hex: mixHex(hex, '#0b1220', 0.6), override: true }; }
    return { hex: hex, override: override };
  }

  /** Roofs keep what happened to them: cyan read, orange written, green created. */
  function roofTintFor(fileState) {
    if (fileState.deleted) { return null; }
    if (fileState.created && fileState.touches.writes > 0) { return COLORS.created; }
    if (fileState.touches.writes > 0) { return COLORS.write; }
    if (fileState.touches.reads > 0) { return COLORS.read; }
    return null;
  }

  /** Dependents of files written so far that the agent never touched (the oversight signal). */
  function unreadDependentSet(v, cityState) {
    var result = {};
    v.dataset.blastRadius.forEach(function (entry) {
      if (!(cityState.files[entry.file]?.touches.writes > 0)) { return; }
      entry.dependents.forEach(function (dependent) {
        if (cityState.files[dependent] && cityState.files[dependent].lastIndex < 0) { result[dependent] = true; }
      });
    });
    return result;
  }

  /** Written files with a blast radius, plus every dependent of theirs. */
  function blastInvolvedSet(v, cityState) {
    var result = {};
    v.dataset.blastRadius.forEach(function (entry) {
      if (!(cityState.files[entry.file]?.touches.writes > 0)) { return; }
      result[entry.file] = true;
      entry.dependents.forEach(function (dependent) { result[dependent] = true; });
    });
    return result;
  }

  function roofPoint(v, fileIndex) { return v.city.getBuildingTop(fileIndex); }

  function centroidOf(v, fileIndexes) {
    if (!fileIndexes.length) { return { x: 0, y: 0.3, z: 0 }; }
    var sum = { x: 0, y: 0, z: 0 };
    fileIndexes.forEach(function (index) {
      var roof = roofPoint(v, index);
      sum.x += roof.x;
      sum.z += roof.z;
      sum.y = Math.max(sum.y, roof.y);
    });
    return { x: sum.x / fileIndexes.length, y: sum.y, z: sum.z / fileIndexes.length };
  }

  /** The building under a raycaster intersection, or -1. */
  function fileFromIntersection(intersection) {
    var floor = floorFromIntersection(intersection);
    if (floor) { return floor.file; }
    if (intersection?.object && intersection.object.name && intersection.object.name !== 'agentFlowBuildings' && intersection.object.name !== 'agentFlowStars') { return -1; }
    var id = intersection?.instanceId;
    return Number.isInteger(id) ? id : -1;
  }
