// == agentFlowRuntime.js | cityFloors (assembled per manifest.json; see COMPONENTS.md) ==
  // The function floors of the city (floorModel.js is the pure side): ONE
  // InstancedMesh for every floor of every building, each file owning a
  // contiguous range of instances in floor order. A building with floors
  // hides its own instance (cityScene.writeBuildingMatrix) and the floors
  // take its place: same footprint, its current height split by the floors'
  // weights (1 standing, 0 not built yet, tweened while a floor is built).
  //
  // The floors mesh hangs off the buildings entity, so the same raycaster
  // finds it; fileFromIntersection maps a floor instance back to its file.
  //
  // Hooks for other parts (the accordion, the see-through neighbours):
  //   city.getFloorRects(i) -> [{ floor, y0, y1 }]   visible floors, no offsets
  //   city.getStandingFloorRects(i)                 the same where they stand now, offsets included
  //   city.getFloorMidY(i, floor) -> y | null         one floor's middle, offset included
  //   city.setFloorOffsets(i, offsets|null)          extra Y per floor index
  //   city.floorInstances(i) -> [instance ids]       a building's floor slots
  //   city.hasFloors(i)

  var FLOOR_BUILD_MS = 900;
  var FLOOR_LIT_CAP = 16;
  var FLOOR_OUTLINE_PAD = 0.006;
  // Below this summed weight no floor is drawn and the block stands instead: one
  // threshold for both, or the two draw the same box and fight for a few frames.
  var FLOOR_TOTAL_EPS = 0.0005;

  function floorCountOf(file) { return file?.floors?.length || 0; }

  function hasFloors(c, index) {
    return !!c.floorStart && floorCountOf(c.files[index]) > 0;
  }

  /**
   * True when the floors draw the building: it has floors and at least one
   * of them has some height. With none standing the block stays, or a
   * building with height would be drawn by nothing at all (#465).
   */
  function drawnByFloors(c, index) {
    if (!hasFloors(c, index)) { return false; }
    return floorWeightTotal(c, c.floorStart[index], floorCountOf(c.files[index])) > FLOOR_TOTAL_EPS;
  }

  /**
   * Keys that survive a dataset refresh: a floor is the same floor when path,
   * name and its rank among the file's functions of that name match. Not its
   * line: an edit above a function moves it down, and a floor keyed on its
   * line came back as "new" after every re-analysis, rebuilt from nothing
   * (#465).
   */
  function floorKey(file, floor, rank) { return file.path + '#' + floor.name + '#' + (rank || 0); }

  /** Which of the file's functions of its name floor `index` is (0 for the first). */
  function floorRank(file, index) {
    var name = file.floors[index].name;
    return file.floors.slice(0, index).filter(function (floor) { return floor.name === name; }).length;
  }

  /** The floor of `file` with that name and rank, or -1. */
  function floorOfRank(file, name, rank) {
    var left = rank;
    return (file?.floors || []).findIndex(function (floor) {
      if (floor?.name !== name) { return false; }
      left -= 1;
      return left < 0;
    });
  }

  /** Where floor `index` of `before` is in `after` (the same file, fresher data), by that key; -1 when it is gone. */
  function sameFloorIn(before, after, index) {
    return before?.floors?.[index] ? floorOfRank(after, before.floors[index].name, floorRank(before, index)) : -1;
  }

  function buildFloors(c, previous) {
    var T = three();
    var total = 0;
    c.floorStart = new Int32Array(c.files.length);
    c.files.forEach(function (file, index) { c.floorStart[index] = total; total += floorCountOf(file); });
    c.floorTotal = total;
    c.floorOwner = new Int32Array(Math.max(1, total));
    c.floorIndex = new Int32Array(Math.max(1, total));
    c.floorWeights = new Float32Array(Math.max(1, total));
    c.floorTargets = new Float32Array(Math.max(1, total));
    c.floorColorKeys = new Array(Math.max(1, total)).fill('');
    c.floorAnims = {};
    c.floorFresh = {};
    c.floorOffsets = c.floorOffsets || {};
    c.floorRects = {};
    c.floorKeys = {};
    c.files.forEach(function (file, index) {
      var ranks = {};
      (file.floors || []).forEach(function (floor, k) {
        var slot = c.floorStart[index] + k;
        c.floorOwner[slot] = index;
        c.floorIndex[slot] = k;
        var rank = ranks[floor.name] || 0;
        ranks[floor.name] = rank + 1;
        var key = floorKey(file, floor, rank);
        c.floorKeys[key] = slot;
        // A refresh keeps what stood (a build cut short lands where it was going); a floor
        // that is new to a file that already had floors starts unbuilt. A file whose floors
        // arrive for the first time (the functions are read after the session opens) gets
        // them standing: they are not new code, the city just learnt about them (#465).
        var kept = previous && previous.keys[key];
        var known = !!previous && !!previous.paths[file.path];
        c.floorWeights[slot] = kept ? kept.target : (known ? 0 : 1);
        c.floorTargets[slot] = kept ? kept.target : (known ? 0 : 1);
        if (known && !kept) { c.floorFresh[slot] = true; }
      });
    });
    var geometry = track(c, facadeGeometry(T, 1));
    c.floorFacades = facadeAttribute(T, geometry, total);
    c.floorLights = new Float32Array(Math.max(1, total)).fill(FACADE_LIGHT.rest);
    var material = track(c, patchFacadeMaterial(new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72, metalness: 0.04, flatShading: true }), c.facadeDetail, 'square'));
    var mesh = new T.InstancedMesh(geometry, material, Math.max(1, total));
    mesh.name = 'agentFlowFloors';
    mesh.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    mesh.userData.floorOwner = c.floorOwner;
    mesh.userData.floorIndex = c.floorIndex;
    for (var i = 0; i < Math.max(1, total); i += 1) {
      mesh.setMatrixAt(i, c.zero);
      mesh.setColorAt(i, c.color.set(COLORS.base));
    }
    if (!total) { mesh.count = 0; }
    c.floors = mesh;
    buildCurvedFloors(c, total);
    var attach = function () { c.buildingsEl.setObject3D('floors', mesh); };
    if (c.buildingsEl.hasLoaded || typeof c.buildingsEl.setObject3D === 'function') { attach(); } else { c.buildingsEl.addEventListener('loaded', attach, { once: true }); }
  }

  /**
   * The floors of the round and cut-corner towers, drawn with the finer
   * geometry they need. A city has thousands of floors and few of them are
   * curved: the rest stay 12 triangles each. Every floor keeps its slot in the
   * main mesh, which the raycaster tests and which folds the curved ones away.
   */
  function buildCurvedFloors(c, total) {
    var T = three();
    c.curvedSlots = new Int32Array(Math.max(1, total)).fill(-1);
    var count = 0;
    for (var slot = 0; slot < total; slot += 1) {
      if (c.looks[c.floorOwner[slot]].plan !== 'square') { c.curvedSlots[slot] = count; count += 1; }
    }
    c.curvedFloors = null;
    if (!count) { return; }
    var geometry = track(c, facadeGeometry(T, FACADE_STRIPS));
    c.curvedFacades = facadeAttribute(T, geometry, count);
    var material = track(c, patchFacadeMaterial(new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72, metalness: 0.04, flatShading: true }), c.facadeDetail));
    var mesh = new T.InstancedMesh(geometry, material, count);
    mesh.name = 'agentFlowCurvedFloors';
    mesh.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    mesh.raycast = function () {};
    for (var i = 0; i < count; i += 1) { mesh.setMatrixAt(i, c.zero); mesh.setColorAt(i, c.color.set(COLORS.base)); }
    c.group.add(mesh);
    c.curvedFloors = mesh;
  }

  /** Runs `write(mesh, facades, slot)` on a floor's instance and on its curved twin, if it has one. */
  function onFloor(c, slot, write) {
    write(c.floors, c.floorFacades, slot);
    if (c.curvedFloors && c.curvedSlots[slot] >= 0) { write(c.curvedFloors, c.curvedFacades, c.curvedSlots[slot]); }
  }

  /** Swaps in a refreshed dataset's floors (same layout), keeping what already stood. */
  function rebuildFloors(c, files) {
    var previous = { keys: {}, paths: {} };
    if (c.floorStart) {
      Object.keys(c.floorKeys).forEach(function (key) {
        var slot = c.floorKeys[key];
        previous.keys[key] = { weight: c.floorWeights[slot], target: c.floorTargets[slot] };
        previous.paths[c.files[c.floorOwner[slot]].path] = true;
      });
    }
    if (c.floors) {
      c.buildingsEl.removeObject3D?.('floors');
      c.floors.dispose?.();
      releaseObject(c, c.floors);
      if (c.curvedFloors) { c.group.remove(c.curvedFloors); releaseObject(c, c.curvedFloors); }
    }
    c.files = files;
    refreshLooks(c);
    buildFloors(c, previous);
    c.files.forEach(function (file, index) { writeBuildingMatrix(c, index); });
    markFloorsDirty(c);
  }

  function floorWeightTotal(c, start, count) {
    var total = 0;
    for (var k = 0; k < count; k += 1) { total += Math.max(0, c.floorWeights[start + k]); }
    return total;
  }

  /** Writes one building's floor matrices from its height, the floors' weights and any offsets. */
  function writeFloors(c, index) {
    var file = c.files[index];
    var count = floorCountOf(file);
    if (!count || !c.floors) { return; }
    var start = c.floorStart[index];
    var height = c.heights[index];
    // A ghosted building (see-through) drops its floors: the ghost layer shows its volume.
    var hidden = height <= 0.0005 || !!c.demolitions[index] || (c.fade && c.fade[index] < FADE_OPAQUE);
    var total = floorWeightTotal(c, start, count);
    var offsets = c.floorOffsets[index] || [];
    var layout = { y: c.baseY[index], w: file.w * FOOTPRINT_FILL, d: file.d * FOOTPRINT_FILL, rects: [], look: c.looks[index], count: count, scale: 1, ground: 1, rank: 0 };
    for (var f = 0; f < count; f += 1) {
      var weight = Math.max(0, c.floorWeights[start + f]);
      var floorHeight = !hidden && total > FLOOR_TOTAL_EPS ? height * weight / total : 0;
      writeFloor(c, file, start + f, f, floorHeight, Number(offsets[f]) || 0, weight, layout);
    }
    c.floorRects[index] = layout.rects;
    c.topScales = c.topScales || {};
    c.topScales[index] = layout.scale;
    c.floorsDirty = true;
  }

  function writeFloor(c, file, slot, floor, floorHeight, lift, weight, layout) {
    if (floorHeight <= 0.00005) {
      onFloor(c, slot, function (mesh, facades, at) { mesh.setMatrixAt(at, c.zero); });
      return;
    }
    layout.scale = floorPlanScale(layout.look, floor, layout.count);
    c.matrix.makeScale(layout.w * layout.scale, floorHeight, layout.d * layout.scale);
    c.matrix.setPosition(file.x, layout.y + lift, file.z);
    onFloor(c, slot, function (mesh, facades, at) {
      mesh.setMatrixAt(at, c.matrix);
      writeFacade(facades, at, layout.look, floor, layout.ground + FACADE_DARK_FLOOR * (layout.rank % 2), c.floorLights[slot]);
    });
    layout.ground = 0;
    layout.rank += 1;
    if (weight >= 0.999) { layout.rects.push({ floor: floor, y0: layout.y, y1: layout.y + floorHeight, scale: layout.scale }); }
    layout.y += floorHeight;
  }

  /** Writes every building whose floors stood up or came down since the last flush. */
  function writeDirtyFloorFiles(c) {
    var files = Object.keys(c.floorDirtyFiles || {});
    if (!files.length) { return false; }
    c.floorDirtyFiles = {};
    files.forEach(function (index) { writeBuildingMatrix(c, Number(index)); });
    c.buildingsMoved = true;
    return true;
  }

  function markFloorsDirty(c) {
    if (!c.floors) { return; }
    c.floors.instanceMatrix.needsUpdate = true;
    c.floors.boundingSphere = null;
    c.floors.boundingBox = null;
    if (c.floorColorsDirty && c.floors.instanceColor) { c.floors.instanceColor.needsUpdate = true; }
    if (c.curvedFloors) {
      c.curvedFloors.instanceMatrix.needsUpdate = true;
      c.curvedFloors.boundingSphere = null;
      if (c.floorColorsDirty) { c.curvedFloors.instanceColor.needsUpdate = true; }
    }
    c.floorColorsDirty = false;
    c.floorsDirty = false;
  }

  /** Stands a floor up (1) or takes it down (0); a build in motion grows it from nothing. */
  function setFloorStanding(c, index, floor, standing, animate) {
    if (!hasFloors(c, index) || floor < 0 || floor >= floorCountOf(c.files[index])) { return false; }
    var slot = c.floorStart[index] + floor;
    var target = standing ? 1 : 0;
    if (c.floorTargets[slot] === target && !c.floorAnims[slot]) { return false; }
    c.floorTargets[slot] = target;
    if (animate && state.motion) {
      // Built: grows from nothing. Removed: shrinks away.
      c.floorAnims[slot] = { from: c.floorWeights[slot], to: target, t: 0, dur: FLOOR_BUILD_MS, file: index, ease: target === 1 ? easeOutBack : easeOutCubic };
      return true;
    }
    delete c.floorAnims[slot];
    c.floorWeights[slot] = target;
    // The block shows or hides with the first and last standing floor; written
    // once per building at the flush, not once per floor (a seek can flip hundreds).
    c.floorDirtyFiles = c.floorDirtyFiles || {};
    c.floorDirtyFiles[index] = true;
    return true;
  }

  function setFloorColor(c, index, floor, hex) {
    if (!hasFloors(c, index)) { return false; }
    var slot = c.floorStart[index] + floor;
    if (c.floorColorKeys[slot] === hex) { return false; }
    c.floorColorKeys[slot] = hex;
    onFloor(c, slot, function (mesh, facades, at) { mesh.setColorAt(at, c.color.set(hex)); });
    c.floorColorsDirty = true;
    return true;
  }

  /** The share of a floor's windows that are lit: where the agent has been, and where it is now. */
  function setFloorLight(c, index, floor, light) {
    if (!hasFloors(c, index)) { return; }
    var slot = c.floorStart[index] + floor;
    c.floorLights[slot] = light;
    onFloor(c, slot, function (mesh, facades, at) { setFacadeLight(facades, at, light); });
  }

  /** The lit floors get a crisp outline so "exactly that floor" reads from across the room. */
  function setLitFloors(c, list) {
    var T = three();
    c.floorOutlines = c.floorOutlines || [];
    var wanted = (list || []).slice(0, FLOOR_LIT_CAP);
    while (c.floorOutlines.length < wanted.length) {
      if (!c.edgesGeometry) {
        var box = new T.BoxGeometry(1, 1, 1);
        box.translate(0, 0.5, 0);
        c.edgesGeometry = track(c, new T.EdgesGeometry(box));
        box.dispose();
      }
      var material = track(c, new T.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 1, depthWrite: false }));
      var outline = new T.LineSegments(c.edgesGeometry, material);
      outline.name = 'agentFlowFloorOutline';
      outline.renderOrder = 3;
      c.group.add(outline);
      c.floorOutlines.push(outline);
    }
    c.floorOutlines.forEach(function (outline, i) {
      var entry = wanted[i];
      outline.userData.target = entry || null;
      outline.visible = !!entry;
      if (entry) { outline.material.color.set(entry.color || '#ffffff'); }
    });
    positionOutlines(c);
  }

  function positionOutlines(c) {
    (c.floorOutlines || []).forEach(function (outline) {
      var target = outline.userData.target;
      if (!target) { return; }
      var rect = (c.floorRects[target.file] || []).find(function (entry) { return entry.floor === target.floor; });
      var file = c.files[target.file];
      if (!rect || !file) { outline.visible = false; return; }
      var lift = Number(c.floorOffsets[target.file]?.[target.floor]) || 0;
      outline.visible = true;
      outline.scale.set(file.w * FOOTPRINT_FILL * rect.scale + FLOOR_OUTLINE_PAD, Math.max(0.002, rect.y1 - rect.y0), file.d * FOOTPRINT_FILL * rect.scale + FLOOR_OUTLINE_PAD);
      outline.position.set(file.x, rect.y0 + lift, file.z);
    });
  }

  /** Per-frame: floors being built grow; lit outlines breathe. Returns true while a floor moves. */
  function tickFloors(c, dt, timeMs) {
    writeDirtyFloorFiles(c);
    var moved = {};
    Object.keys(c.floorAnims || {}).forEach(function (key) {
      var anim = c.floorAnims[key];
      anim.t = Math.min(1, anim.t + dt / anim.dur);
      c.floorWeights[key] = Math.max(0, anim.from + (anim.to - anim.from) * (anim.ease || easeOutBack)(anim.t));
      moved[anim.file] = true;
      if (anim.t >= 1) { c.floorWeights[key] = anim.to; delete c.floorAnims[key]; }
    });
    var files = Object.keys(moved);
    files.forEach(function (index) { writeBuildingMatrix(c, Number(index)); });
    if (files.length || c.buildingsMoved) { c.buildingsMoved = false; markBuildingsDirty(c); }
    if (c.floorsDirty || c.floorColorsDirty) { markFloorsDirty(c); }
    if (c.floorOutlines?.length) {
      positionOutlines(c);
      var pulse = state.motion ? 0.55 + 0.45 * Math.abs(Math.sin((timeMs || 0) / 260)) : 1;
      c.floorOutlines.forEach(function (outline) { outline.material.opacity = pulse; });
    }
    return files.length > 0;
  }

  /** The floor a raycaster intersection hit, as { file, floor }, or null. */
  function floorFromIntersection(intersection) {
    var object = intersection?.object;
    if (!object || object.name !== 'agentFlowFloors' || !Number.isInteger(intersection.instanceId)) { return null; }
    return { file: object.userData.floorOwner[intersection.instanceId], floor: object.userData.floorIndex[intersection.instanceId] };
  }

  var floorApi = {
    hasFloors: hasFloors,
    getFloorRects: function (c, index) { return (c.floorRects[index] || []).map(function (rect) { return { floor: rect.floor, y0: rect.y0, y1: rect.y1 }; }); },
    getStandingFloorRects: function (c, index) {
      var offsets = c.floorOffsets[index];
      return (c.floorRects[index] || []).map(function (rect) {
        var lift = Number(offsets?.[rect.floor]) || 0;
        return { floor: rect.floor, y0: rect.y0 + lift, y1: rect.y1 + lift };
      });
    },
    /**
     * The middle of one floor as it stands now, its accordion offset included
     * (getFloorRects gives the folded rects), or null when it is not standing.
     * Allocates nothing: the legend leaders read it while the stack moves (#1137).
     */
    getFloorMidY: function (c, index, floor) {
      var rects = c.floorRects[index];
      if (!rects) { return null; }
      for (var k = 0; k < rects.length; k += 1) {
        if (rects[k].floor === floor) { return (rects[k].y0 + rects[k].y1) / 2 + (Number(c.floorOffsets[index]?.[floor]) || 0); }
      }
      return null;
    },
    setFloorOffsets: function (c, index, offsets) {
      if (!hasFloors(c, index)) { return; }
      if (offsets && offsets.some(function (value) { return Number(value) !== 0; })) { c.floorOffsets[index] = offsets.slice(); } else { delete c.floorOffsets[index]; }
      writeFloors(c, index);
      markFloorsDirty(c);
      positionOutlines(c);
    },
    floorInstances: function (c, index) {
      var list = [];
      for (var k = 0; k < floorCountOf(c.files[index]); k += 1) { list.push(c.floorStart[index] + k); }
      return list;
    },
    setFloorStanding: setFloorStanding,
    setFloorColor: setFloorColor,
    setFloorLight: setFloorLight,
    setLitFloors: setLitFloors,
    rebuildFloors: rebuildFloors,
    /** True once for a floor that arrived with a live refresh (it is built in front of the viewer). */
    consumeFresh: function (c, index, floor) {
      if (!hasFloors(c, index)) { return false; }
      var slot = c.floorStart[index] + floor;
      if (!c.floorFresh[slot]) { return false; }
      delete c.floorFresh[slot];
      return true;
    },
    isFloorAnimating: function (c) { return Object.keys(c.floorAnims || {}).length > 0; }
  };
  Object.keys(floorApi).forEach(function (name) { cityApi[name] = floorApi[name]; });

  /**
   * Stands up the floors built by the playhead, paints them and outlines the
   * lit ones. `animate`: a floor the current step builds grows from nothing.
   */
  function applyFloors(v, cityState, colors, animate) {
    var current = cityState.current;
    var seq = current ? current.seq : -Infinity;
    var lit = [];
    v.files.forEach(function (file, index) {
      if (!v.city.hasFloors(index)) { return; }
      file.floors.forEach(function (floor, k) {
        var stands = floorStands(file, k, seq);
        // A step that builds or removes the function plays it; any other change (a seek) is instant.
        var builds = animate && current && current.kind === 'write' && (floor.bornStep === current.seq || floor.diedStep === current.seq);
        if (stands && v.city.consumeFresh(index, k)) { builds = true; }
        v.city.setFloorStanding(index, k, stands, builds);
      });
      var paint = colors[index];
      floorViewsAt(file, cityState.files[index], current, paint.hex, v.outside[index], paint.override).forEach(function (view) {
        v.city.setFloorColor(index, view.floor, view.color);
        v.city.setFloorLight(index, view.floor, state.toggles.heat ? 0 : floorLight(cityState.files[index], view.floor, view.lit, paint.light));
        // A deleted building has no floor left to outline (it crumbles, #594).
        if (view.lit && !cityState.files[index]?.deleted) { lit.push({ file: index, floor: view.floor, color: view.born ? '#f0fdf4' : '#f8fafc' }); }
      });
    });
    v.city.setLitFloors(lit);
    v.city.flush();
  }
