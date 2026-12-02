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
  //   city.setFloorOffsets(i, offsets|null)          extra Y per floor index
  //   city.floorInstances(i) -> [instance ids]       a building's floor slots
  //   city.hasFloors(i)

  var FLOOR_BUILD_MS = 900;
  var FLOOR_LIT_CAP = 16;
  var FLOOR_OUTLINE_PAD = 0.006;

  function floorCountOf(file) { return file?.floors?.length || 0; }

  function hasFloors(c, index) {
    return !!c.floorStart && floorCountOf(c.files[index]) > 0;
  }

  /** Keys that survive a dataset refresh: a floor is the same floor when path and name match. */
  function floorKey(file, floor) { return file.path + '#' + floor.name + '#' + floor.lineStart; }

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
      (file.floors || []).forEach(function (floor, k) {
        var slot = c.floorStart[index] + k;
        c.floorOwner[slot] = index;
        c.floorIndex[slot] = k;
        var key = floorKey(file, floor);
        c.floorKeys[key] = slot;
        // A refresh keeps what stood; a floor that is new to this revision starts unbuilt.
        var kept = previous && previous[key];
        c.floorWeights[slot] = kept ? kept.weight : (previous ? 0 : 1);
        c.floorTargets[slot] = kept ? kept.target : (previous ? 0 : 1);
        if (previous && !kept) { c.floorFresh[slot] = true; }
      });
    });
    var geometry = track(c, new T.BoxGeometry(1, 1, 1));
    geometry.translate(0, 0.5, 0);
    var material = track(c, new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.58, metalness: 0.06, flatShading: true }));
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
    var attach = function () { c.buildingsEl.setObject3D('floors', mesh); };
    if (c.buildingsEl.hasLoaded || typeof c.buildingsEl.setObject3D === 'function') { attach(); } else { c.buildingsEl.addEventListener('loaded', attach, { once: true }); }
  }

  /** Swaps in a refreshed dataset's floors (same layout), keeping what already stood. */
  function rebuildFloors(c, files) {
    var previous = {};
    if (c.floorStart) {
      Object.keys(c.floorKeys).forEach(function (key) {
        var slot = c.floorKeys[key];
        previous[key] = { weight: c.floorWeights[slot], target: c.floorTargets[slot] };
      });
    }
    if (c.floors) {
      c.buildingsEl.removeObject3D?.('floors');
      c.floors.dispose?.();
    }
    c.files = files;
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
    var layout = { y: c.baseY[index], w: file.w * FOOTPRINT_FILL, d: file.d * FOOTPRINT_FILL, rects: [] };
    for (var f = 0; f < count; f += 1) {
      var weight = Math.max(0, c.floorWeights[start + f]);
      var floorHeight = !hidden && total > 0 ? height * weight / total : 0;
      writeFloor(c, file, start + f, f, floorHeight, Number(offsets[f]) || 0, weight, layout);
    }
    c.floorRects[index] = layout.rects;
    c.floorsDirty = true;
  }

  function writeFloor(c, file, slot, floor, floorHeight, lift, weight, layout) {
    if (floorHeight <= 0.00005) {
      c.floors.setMatrixAt(slot, c.zero);
      return;
    }
    c.matrix.makeScale(layout.w, floorHeight, layout.d);
    c.matrix.setPosition(file.x, layout.y + lift, file.z);
    c.floors.setMatrixAt(slot, c.matrix);
    if (weight >= 0.999) { layout.rects.push({ floor: floor, y0: layout.y, y1: layout.y + floorHeight }); }
    layout.y += floorHeight;
  }

  function markFloorsDirty(c) {
    if (!c.floors) { return; }
    c.floors.instanceMatrix.needsUpdate = true;
    c.floors.boundingSphere = null;
    c.floors.boundingBox = null;
    if (c.floorColorsDirty && c.floors.instanceColor) { c.floors.instanceColor.needsUpdate = true; }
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
    writeFloors(c, index);
    return true;
  }

  function setFloorColor(c, index, floor, hex) {
    if (!hasFloors(c, index)) { return false; }
    var slot = c.floorStart[index] + floor;
    if (c.floorColorKeys[slot] === hex) { return false; }
    c.floorColorKeys[slot] = hex;
    c.floors.setColorAt(slot, c.color.set(hex));
    c.floorColorsDirty = true;
    return true;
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
      outline.scale.set(file.w * FOOTPRINT_FILL + FLOOR_OUTLINE_PAD, Math.max(0.002, rect.y1 - rect.y0), file.d * FOOTPRINT_FILL + FLOOR_OUTLINE_PAD);
      outline.position.set(file.x, rect.y0 + lift, file.z);
    });
  }

  /** Per-frame: floors being built grow; lit outlines breathe. Returns true while a floor moves. */
  function tickFloors(c, dt, timeMs) {
    var moved = {};
    Object.keys(c.floorAnims || {}).forEach(function (key) {
      var anim = c.floorAnims[key];
      anim.t = Math.min(1, anim.t + dt / anim.dur);
      c.floorWeights[key] = Math.max(0, anim.from + (anim.to - anim.from) * (anim.ease || easeOutBack)(anim.t));
      moved[anim.file] = true;
      if (anim.t >= 1) { c.floorWeights[key] = anim.to; delete c.floorAnims[key]; }
    });
    var files = Object.keys(moved);
    files.forEach(function (index) { writeFloors(c, Number(index)); });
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
        if (view.lit) { lit.push({ file: index, floor: view.floor, color: view.born ? '#f0fdf4' : '#f8fafc' }); }
      });
    });
    v.city.setLitFloors(lit);
    v.city.flush();
  }
