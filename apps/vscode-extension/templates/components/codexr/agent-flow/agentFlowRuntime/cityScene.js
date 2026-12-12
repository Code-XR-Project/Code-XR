// == agentFlowRuntime.js | cityScene (assembled per manifest.json; see COMPONENTS.md) ==
  // The `codexr-city` A-Frame component: the agent city chart.
  // City layout and look modeled on babia-boats from BabiaXR
  // (aframe-babia-components, GPL-3.0): folders are nested, elevated plates
  // ("quarters"), files are buildings standing on their deepest plate.
  //
  // One InstancedMesh for every building (per-instance colour and height),
  // one for the plates, one for roof tints. The buildings live on a child
  // entity that alone carries the raycaster class (hover tooltips); plates,
  // roofs, scaffolds and foundations are decoration.
  //
  // Everything else on the table (workers, effects, overlays) goes through the
  // API a city returns (createCity) and the component exposes:
  //   getBuildingTop(i) -> {x, y, z}   getBuildingEntity(i)   getFootprint(i)
  //   setBuildingHeight(i, h, animate) setBuildingColor(i, hex)
  //   addScaffold(i, options) / removeScaffold(i)   setRoofTint(i, hex|null)
  //   demolish(i)   raise(i, h)   setFoundation(i, on)   setHazard(i, kind|null)
  //   setFadeTarget(i, alpha)  (see-through: a faded building moves from the
  //   opaque mesh to the ghost layer, see seeThrough.js)
  // Instanced buildings have no entity of their own: getBuildingEntity returns
  // the shared buildings entity, with the index as instanceId on intersections.

  var PLATE_STEP = 0.006;
  var FOOTPRINT_FILL = 0.86;
  var CITY_COMPONENT = 'codexr-city';
  var HAZARD_CAP = 80;

  var NO_KEYS = [];

  /** True when `object` has an own enumerable key, without building the key list. */
  function hasOwnKeys(object) {
    for (var key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) { return true; }
    }
    return false;
  }

  function track(owner, resource) {
    if (resource) { owner.disposables.push(resource); }
    return resource;
  }

  /**
   * Disposes what an object owns (geometries and materials not marked shared)
   * and drops them from its owner's tracked list: an object rebuilt on every
   * refresh (workers, hangar, floors, timeline) must not leak a copy each time (#465).
   */
  function releaseObject(owner, object) {
    if (!object) { return; }
    var gone = new Set();
    object.traverse?.(function (node) {
      (Array.isArray(node.material) ? node.material : [node.material]).forEach(function (material) {
        if (material && !material.userData?.shared) { gone.add(material); }
      });
      // A Sprite shares one geometry with every other sprite in three: never dispose it.
      if (node.geometry && !node.isSprite && !node.geometry.userData?.shared) { gone.add(node.geometry); }
    });
    gone.forEach(function (resource) { try { resource.dispose?.(); } catch { /* already gone */ } });
    if (owner?.disposables) { owner.disposables = owner.disposables.filter(function (resource) { return !gone.has(resource); }); }
  }

  function disposeTracked(owner) {
    (owner?.disposables || []).forEach(function (resource) {
      try { resource.dispose?.(); } catch { /* already gone */ }
    });
    if (owner) { owner.disposables = []; }
  }

  function containingDepth(file, districts) {
    var depth = 0;
    districts.forEach(function (district) {
      if (Math.abs(file.x - district.x) <= district.w / 2 + 1e-4
        && Math.abs(file.z - district.z) <= district.d / 2 + 1e-4) {
        depth = Math.max(depth, district.depth);
      }
    });
    return depth;
  }

  function outsideStripRect(files, outside) {
    var box = null;
    files.forEach(function (file, index) {
      if (!outside[index]) { return; }
      var x0 = file.x - file.w / 2;
      var x1 = file.x + file.w / 2;
      var z0 = file.z - file.d / 2;
      var z1 = file.z + file.d / 2;
      box = box
        ? { x0: Math.min(box.x0, x0), x1: Math.max(box.x1, x1), z0: Math.min(box.z0, z0), z1: Math.max(box.z1, z1) }
        : { x0: x0, x1: x1, z0: z0, z1: z1 };
    });
    if (!box) { return null; }
    var pad = 0.04;
    return { x: (box.x0 + box.x1) / 2, z: (box.z0 + box.z1) / 2, w: box.x1 - box.x0 + pad * 2, d: box.z1 - box.z0 + pad * 2 };
  }

  /**
   * Plate thickness. The babia-style layout states each district's `y` (the
   * plate's bottom, (depth - 1) * plateHeight) and each file's `baseY`;
   * older datasets state neither and get the thin terraces.
   */
  function plateHeightOf(districts, explicit) {
    if (Number(explicit) > 0) { return Number(explicit); }
    var ratios = districts.filter(function (district) { return Number.isFinite(district.y) && district.depth > 1 && district.y > 0; })
      .map(function (district) { return district.y / (district.depth - 1); }).sort(function (a, b) { return a - b; });
    return ratios.length ? ratios[Math.floor(ratios.length / 2)] : PLATE_STEP;
  }

  function buildPlates(c) {
    var T = three();
    var districts = c.districts.slice().sort(function (a, b) { return a.depth - b.depth; });
    var strip = outsideStripRect(c.files, c.outside);
    var step = c.plateHeight;
    var plates = [{ x: 0, z: 0, w: CITY.width + 0.06, d: CITY.depth + 0.06, y0: -step, y1: 0, color: '#172131' }];
    districts.forEach(function (district) {
      // Explicit y: the plate spans [y, y + plateHeight]; else the top of a
      // depth-d terrace is at d * PLATE_STEP.
      var y0 = Number.isFinite(district.y) ? district.y : (district.depth - 1) * step;
      plates.push({ x: district.x, z: district.z, w: district.w, d: district.d, y0: y0, y1: y0 + step, color: districtTone(district.depth) });
    });
    if (strip) {
      plates.push({ x: strip.x, z: strip.z, w: strip.w, d: strip.d, y0: 0, y1: step, color: '#2f2a3d' });
    }
    var geometry = track(c, new T.BoxGeometry(1, 1, 1));
    geometry.translate(0, 0.5, 0);
    var material = track(c, new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0.02, flatShading: true }));
    var mesh = new T.InstancedMesh(geometry, material, plates.length);
    plates.forEach(function (plate, index) {
      c.matrix.makeScale(Math.max(0.001, plate.w), Math.max(0.0005, plate.y1 - plate.y0), Math.max(0.001, plate.d));
      c.matrix.setPosition(plate.x, plate.y0, plate.z);
      mesh.setMatrixAt(index, c.matrix);
      mesh.setColorAt(index, c.color.set(plate.color));
    });
    mesh.name = 'agentFlowPlates';
    c.group.add(mesh);
    c.plates = mesh;
    c.strip = strip;
  }

  function buildBuildings(c) {
    var T = three();
    var count = Math.max(1, c.files.length);
    var geometry = track(c, new T.BoxGeometry(1, 1, 1));
    geometry.translate(0, 0.5, 0);
    var material = track(c, new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.58, metalness: 0.06, flatShading: true }));
    var mesh = new T.InstancedMesh(geometry, material, count);
    mesh.name = 'agentFlowBuildings';
    mesh.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    c.files.forEach(function (file, index) {
      if (Number.isFinite(file.baseY)) {
        c.baseY[index] = file.baseY;
      } else {
        c.baseY[index] = (c.outside[index] ? 1 : containingDepth(file, c.districts)) * PLATE_STEP;
      }
    });
    c.zero = new T.Matrix4().makeScale(0.00001, 0.00001, 0.00001);
    // An InstancedMesh starts every instance at the identity matrix: a 1 m box at
    // the city's origin. A file with no height at the opened step (deleted by the
    // session, or not created yet) is never written by setBuildingHeight, so it
    // would stand there as a huge block. Every building starts hidden instead.
    for (var b = 0; b < count; b += 1) { mesh.setMatrixAt(b, c.zero); }
    if (!c.files.length) { mesh.count = 0; }
    c.buildings = mesh;
    // Roof tints: a thin cap per building, hidden (zero scale) until tinted.
    var roofs = new T.InstancedMesh(track(c, new T.BoxGeometry(1, 1, 1)), track(c, new T.MeshBasicMaterial({ color: '#ffffff' })), count);
    roofs.name = 'agentFlowRoofs';
    roofs.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    for (var i = 0; i < count; i += 1) { roofs.setMatrixAt(i, c.zero); roofs.setColorAt(i, c.color.set('#ffffff')); }
    c.group.add(roofs);
    c.roofs = roofs;
    buildGhostLayer(c, count);
    var el = entity('a-entity', {
      id: 'codexrAgentFlowBuildings',
      class: RAYCAST_CLASS,
      'data-codexr-interactive': 'true',
      'data-codexr-role': 'agent-flow buildings'
    });
    var attach = function () { el.setObject3D('mesh', mesh); };
    c.el.appendChild(el);
    if (el.hasLoaded || typeof el.setObject3D === 'function') { attach(); } else { el.addEventListener('loaded', attach, { once: true }); }
    c.buildingsEl = el;
  }

  function writeBuildingMatrix(c, index) {
    var file = c.files[index];
    var height = c.heights[index];
    var shown = height > 0.0005;
    var sink = c.demolitions[index];
    var w = file.w * FOOTPRINT_FILL;
    var d = file.d * FOOTPRINT_FILL;
    if (sink && shown) {
      // Crumbling: the block shrinks, leans and shakes while it sinks.
      var k = 1 - sink.t * 0.15;
      c.matrix.makeRotationZ(sink.lean * sink.t);
      c.matrix.scale(c.scratch.set(w * k, height, d * k));
      c.matrix.setPosition(file.x + Math.sin(sink.t * 60) * 0.004 * (1 - sink.t), c.baseY[index], file.z);
    } else {
      // A building with function floors is drawn by its floors (cityFloors.js); its own block hides.
      // A ghosted one is drawn whole by the ghost layer, floors or not.
      var ghosted = c.fade[index] < FADE_OPAQUE;
      var solid = shown && (ghosted || !drawnByFloors(c, index));
      c.matrix.makeScale(solid ? w : 0.00001, solid ? height : 0.00001, solid ? d : 0.00001);
      c.matrix.setPosition(file.x, c.baseY[index], file.z);
    }
    if (c.fade[index] < FADE_OPAQUE) {
      c.buildings.setMatrixAt(index, c.zero);
      c.ghosts.setMatrixAt(index, c.matrix);
    } else {
      c.buildings.setMatrixAt(index, c.matrix);
      c.ghosts.setMatrixAt(index, c.zero);
    }
    c.ghostsDirty = true;
    writeRoofMatrix(c, index);
    writeFloors(c, index);
  }

  function writeRoofMatrix(c, index) {
    var file = c.files[index];
    var tint = c.tints[index];
    var height = c.heights[index];
    if (!tint || height <= 0.0005 || c.hiddenRoofs?.[index] || c.fade[index] < FADE_OPAQUE) {
      c.roofs.setMatrixAt(index, c.zero);
    } else {
      c.matrix.makeScale(file.w * FOOTPRINT_FILL + 0.004, 0.006, file.d * FOOTPRINT_FILL + 0.004);
      c.matrix.setPosition(file.x, c.baseY[index] + height - 0.004, file.z);
      c.roofs.setMatrixAt(index, c.matrix);
    }
    c.roofsDirty = true;
  }

  function markBuildingsDirty(c) {
    c.buildings.instanceMatrix.needsUpdate = true;
    // three caches the bounds the raycaster tests first.
    c.buildings.boundingSphere = null;
    c.buildings.boundingBox = null;
    flushRoofs(c);
    flushGhosts(c);
  }

  function flushRoofs(c) {
    if (!c.roofsDirty) { return; }
    c.roofsDirty = false;
    c.roofs.instanceMatrix.needsUpdate = true;
    if (c.roofs.instanceColor) { c.roofs.instanceColor.needsUpdate = true; }
    c.roofs.boundingSphere = null;
  }

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutBack(t) { var s = 1.4; return 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2); }

  // -- Scaffolds (wireframe lattice + a tiny crane), foundations, hazard bands --

  /** A unit lattice: poles, floor rings and face braces in [-0.5,0.5]x[0,1]x[-0.5,0.5]. */
  function latticeGeometry(c) {
    if (c.latticeGeometry) { return c.latticeGeometry; }
    var T = three();
    var p = [];
    var corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    var levels = 6;
    corners.forEach(function (corner, i) {
      var next = corners[(i + 1) % 4];
      p.push(corner[0], 0, corner[1], corner[0], 1, corner[1]);
      p.push((corner[0] + next[0]) / 2, 0, (corner[1] + next[1]) / 2, (corner[0] + next[0]) / 2, 1, (corner[1] + next[1]) / 2);
      for (var level = 0; level <= levels; level += 1) {
        var y = level / levels;
        p.push(corner[0], y, corner[1], next[0], y, next[1]);
        if (level < levels) {
          var y2 = (level + 1) / levels;
          // Zig-zag braces, alternating per floor.
          if (level % 2 === 0) { p.push(corner[0], y, corner[1], (corner[0] + next[0]) / 2, y2, (corner[1] + next[1]) / 2); } else { p.push((corner[0] + next[0]) / 2, y, (corner[1] + next[1]) / 2, next[0], y2, next[1]); }
        }
      }
    });
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(p, 3));
    c.latticeGeometry = track(c, geometry);
    return geometry;
  }

  function sharedBox(c) {
    if (!c.unitBox) {
      var T = three();
      c.unitBox = track(c, new T.BoxGeometry(1, 1, 1));
    }
    return c.unitBox;
  }

  function cachedMaterial(c, key, make) {
    c.materials = c.materials || {};
    if (!c.materials[key]) { c.materials[key] = track(c, make()); }
    return c.materials[key];
  }

  function buildCrane(c, color) {
    var T = three();
    var crane = new T.Group();
    var steel = cachedMaterial(c, 'crane:' + color, function () { return new T.MeshBasicMaterial({ color: color }); });
    var mast = new T.Mesh(sharedBox(c), steel);
    mast.scale.set(0.006, 0.09, 0.006);
    mast.position.y = 0.045;
    var jib = new T.Group();
    jib.position.y = 0.09;
    var arm = new T.Mesh(sharedBox(c), steel);
    arm.scale.set(0.11, 0.005, 0.006);
    arm.position.x = 0.03;
    var counter = new T.Mesh(sharedBox(c), cachedMaterial(c, 'crane:counter', function () { return new T.MeshBasicMaterial({ color: '#475569' }); }));
    counter.scale.set(0.018, 0.012, 0.012);
    counter.position.x = -0.022;
    // One cable for every crane, like the lattice: a geometry per scaffold
    // stayed on the GPU (and in the tracked list) until the session closed.
    if (!c.cableGeometry) {
      c.cableGeometry = track(c, new T.BufferGeometry());
      c.cableGeometry.setAttribute('position', new T.Float32BufferAttribute([0.075, 0, 0, 0.075, -0.05, 0], 3));
    }
    var cable = new T.Line(c.cableGeometry, cachedMaterial(c, 'crane:cable', function () { return new T.LineBasicMaterial({ color: '#e2e8f0' }); }));
    var hook = new T.Mesh(sharedBox(c), steel);
    hook.scale.set(0.012, 0.008, 0.012);
    hook.position.set(0.075, -0.054, 0);
    jib.add(arm, counter, cable, hook);
    crane.add(mast, jib);
    crane.userData.jib = jib;
    crane.userData.hook = hook;
    return crane;
  }

  // A scaffold grows up from the base when the work starts and folds down
  // when it ends (#594), instead of popping in and out at full height.
  var SCAFFOLD_GROW_MS = 420;
  var SCAFFOLD_FOLD_MS = 360;

  function addScaffold(c, index, options) {
    if (!c.files[index] || c.scaffolds[index]) { return c.scaffolds[index] || null; }
    // Folding away from the previous step: the new one carries on from where it is.
    var folding = c.foldingScaffolds?.[index];
    var startGrow = state.motion ? 0 : 1;
    if (folding) {
      startGrow = folding.grow;
      c.group.remove(folding.group);
      delete c.foldingScaffolds[index];
    }
    var T = three();
    var color = options?.color || COLORS.write;
    var file = c.files[index];
    var group = new T.Group();
    var lattice = new T.LineSegments(latticeGeometry(c), cachedMaterial(c, 'lattice:' + color, function () {
      return new T.LineBasicMaterial({ color: color, transparent: true, opacity: 0.95, depthWrite: false });
    }));
    group.add(lattice);
    var crane = options?.crane === false ? null : buildCrane(c, '#facc15');
    if (crane) { group.add(crane); }
    group.position.set(file.x, c.baseY[index], file.z);
    c.group.add(group);
    var scaffold = { group: group, lattice: lattice, crane: crane, phase: Math.random() * 6, index: index, grow: startGrow };
    c.scaffolds[index] = scaffold;
    if (c.hiddenScaffolds?.[index]) { group.visible = false; }
    fitScaffold(c, scaffold);
    return scaffold;
  }

  function fitScaffold(c, scaffold) {
    var file = c.files[scaffold.index];
    var target = Math.max(c.heights[scaffold.index], c.heightAnims[scaffold.index]?.to || 0);
    var grow = scaffold.grow === undefined ? 1 : scaffold.grow;
    var height = (Math.max(0.05, target) * 1.08 + 0.02) * Math.max(0.0001, easeOutCubic(grow));
    scaffold.lattice.scale.set(file.w * FOOTPRINT_FILL + 0.03, height, file.d * FOOTPRINT_FILL + 0.03);
    if (scaffold.crane) {
      scaffold.crane.position.set(file.w * FOOTPRINT_FILL / 2 + 0.006, height, -file.d * FOOTPRINT_FILL / 2 - 0.006);
    }
  }

  function removeScaffold(c, index, instant) {
    var scaffold = c.scaffolds[index];
    if (!scaffold) { return; }
    delete c.scaffolds[index];
    if (instant || !state.motion || !scaffold.group.visible || scaffold.grow <= 0.01) {
      c.group.remove(scaffold.group);
      return;
    }
    // Folds down out of the books: hasScaffold/scaffoldIndexes no longer list it.
    c.foldingScaffolds = c.foldingScaffolds || {};
    if (c.foldingScaffolds[index]) { c.group.remove(c.foldingScaffolds[index].group); }
    c.foldingScaffolds[index] = scaffold;
  }

  function tickScaffolds(c, dt) {
    Object.keys(c.foldingScaffolds || {}).forEach(function (key) {
      var folding = c.foldingScaffolds[key];
      folding.grow = state.motion ? Math.max(0, folding.grow - dt / SCAFFOLD_FOLD_MS) : 0;
      if (folding.grow <= 0) { c.group.remove(folding.group); delete c.foldingScaffolds[key]; return; }
      fitScaffold(c, folding);
    });
    Object.keys(c.scaffolds).forEach(function (key) {
      var scaffold = c.scaffolds[key];
      if (scaffold.grow < 1) { scaffold.grow = state.motion ? Math.min(1, scaffold.grow + dt / SCAFFOLD_GROW_MS) : 1; }
      fitScaffold(c, scaffold);
      if (scaffold.crane && state.motion) {
        scaffold.phase += dt / 1000;
        scaffold.crane.userData.jib.rotation.y = Math.sin(scaffold.phase * 0.9) * 1.1 - 0.6;
        scaffold.crane.userData.hook.position.y = -0.04 - Math.abs(Math.sin(scaffold.phase * 1.7)) * 0.03;
      }
    });
  }

  // -- Demolition rubble (#594) ---------------------------------------------------
  //
  // A deleted building does not just sink: it breaks up top-down into slabs
  // that tip off and fall outward, the mirror of floors stacking up on a
  // write. The block sinks with an accelerating ease (t^2), so slab k (k = 0
  // at the top) breaks away exactly when the falling roof line reaches its
  // top: t_k = sqrt(k / n).

  var RUBBLE_SLABS_MAX = 9;

  function startRubble(c, index, durationMs) {
    clearRubble(c, index);
    var file = c.files[index];
    var height = c.heights[index];
    if (!file || height <= 0.0005) { return; }
    var T = three();
    var n = Math.max(3, Math.min(RUBBLE_SLABS_MAX, Math.round(height / 0.035)));
    var pitch = height / n;
    var w = file.w * FOOTPRINT_FILL;
    var d = file.d * FOOTPRINT_FILL;
    var material = new T.MeshStandardMaterial({ color: c.colorKeys[index] || '#94a3b8', roughness: 0.85, flatShading: true, transparent: true, opacity: 1 });
    var group = new T.Group();
    group.name = 'agentFlowRubble';
    var slabs = [];
    for (var k = 0; k < n; k += 1) {
      var slab = new T.Mesh(sharedBox(c), material);
      var angle = index * 2.399 + k * 1.7;
      slab.scale.set(w, pitch * 0.9, d);
      slab.visible = false;
      slab.userData = {
        y: c.baseY[index] + height - pitch * (k + 0.5),
        at: Math.sqrt(k / n),
        dir: { x: Math.cos(angle), z: Math.sin(angle) },
        spin: (k % 2 ? 1 : -1) * (0.9 + (k % 3) * 0.35)
      };
      group.add(slab);
      slabs.push(slab);
    }
    group.position.set(file.x, 0, file.z);
    c.group.add(group);
    var dur = Math.max(300, durationMs || 900);
    c.rubble = c.rubble || {};
    c.rubble[index] = { group: group, material: material, slabs: slabs, age: 0, dur: dur, fall: Math.max(320, dur * 0.5), spread: Math.max(w, d) * 0.9 + 0.04, floor: c.baseY[index] };
  }

  function clearRubble(c, index) {
    var rubble = c.rubble?.[index];
    if (!rubble) { return; }
    c.group.remove(rubble.group);
    try { rubble.material.dispose(); } catch { /* already gone */ }
    delete c.rubble[index];
  }

  /** Per-frame: falling slabs. Returns true while any slab still moves. */
  function tickRubble(c, dt) {
    var keys = Object.keys(c.rubble || {});
    keys.forEach(function (key) {
      var rubble = c.rubble[key];
      rubble.age += dt;
      if (c.colorKeys[key]) { rubble.material.color.set(c.colorKeys[key]); }
      var done = true;
      rubble.slabs.forEach(function (slab) {
        var data = slab.userData;
        var u = (rubble.age - data.at * rubble.dur) / rubble.fall;
        if (u < 0) { slab.visible = false; done = false; return; }
        if (u >= 1) { slab.visible = false; return; }
        done = false;
        slab.visible = true;
        var out = easeOutCubic(u) * rubble.spread;
        var y = Math.max(rubble.floor + 0.004, data.y - 0.32 * u * u);
        slab.position.set(data.dir.x * out, y, data.dir.z * out);
        slab.rotation.set(data.dir.z * data.spin * u, 0, -data.dir.x * data.spin * u);
      });
      rubble.material.opacity = Math.max(0, 1 - Math.max(0, rubble.age - rubble.dur * 0.6) / (rubble.fall + rubble.dur * 0.4));
      if (done) { clearRubble(c, Number(key)); }
    });
    return keys.length > 0;
  }

  function setFoundation(c, index, on) {
    var file = c.files[index];
    if (!file) { return; }
    if (!on) {
      if (c.foundations[index]) { c.group.remove(c.foundations[index]); delete c.foundations[index]; }
      return;
    }
    if (c.foundations[index]) { return; }
    var T = three();
    var slab = new T.Mesh(sharedBox(c), cachedMaterial(c, 'foundation', function () {
      return new T.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.95, flatShading: true });
    }));
    slab.scale.set(file.w * FOOTPRINT_FILL + 0.026, 0.008, file.d * FOOTPRINT_FILL + 0.026);
    slab.position.set(file.x, c.baseY[index] + 0.004, file.z);
    c.group.add(slab);
    c.foundations[index] = slab;
  }

  /** A striped band texture: yellow/black hazard, amber/black tape, red/white warning. */
  function stripeTexture(c, key, a, b) {
    c.stripes = c.stripes || {};
    if (c.stripes[key]) { return c.stripes[key]; }
    var T = three();
    var canvas = doc().createElement('canvas');
    canvas.width = 64;
    canvas.height = 16;
    var ctx = canvas.getContext?.('2d');
    if (ctx) {
      ctx.fillStyle = a;
      ctx.fillRect(0, 0, 64, 16);
      ctx.fillStyle = b;
      for (var x = -16; x < 64; x += 16) {
        ctx.beginPath();
        ctx.moveTo(x, 16);
        ctx.lineTo(x + 8, 16);
        ctx.lineTo(x + 16, 0);
        ctx.lineTo(x + 8, 0);
        ctx.closePath();
        ctx.fill();
      }
    }
    var texture = track(c, new T.CanvasTexture(canvas));
    texture.wrapS = T.RepeatWrapping;
    texture.wrapT = T.ClampToEdgeWrapping;
    c.stripes[key] = texture;
    return texture;
  }

  var HAZARD_STYLES = {
    blind: { a: '#facc15', b: '#111827', height: 0.022, lift: 0.0, pad: 0.006 },
    unread: { a: '#f59e0b', b: '#111827', height: 0.012, lift: 0.03, pad: 0.03 },
    warning: { a: '#ef4444', b: '#f8fafc', height: 0.014, lift: 0.05, pad: 0.04 }
  };

  /** An open box band (four faces, no lid) around a building base. */
  function bandGeometry(c) {
    if (c.bandGeometry) { return c.bandGeometry; }
    var T = three();
    var geometry = new T.CylinderGeometry(0.7071, 0.7071, 1, 4, 1, true);
    geometry.rotateY(Math.PI / 4);
    geometry.translate(0, 0.5, 0);
    c.bandGeometry = track(c, geometry);
    return geometry;
  }

  function setHazard(c, index, kind, slot) {
    var key = (slot || kind || 'blind') + ':' + index;
    var existing = c.hazards[key];
    if (!kind) {
      if (existing) { c.group.remove(existing); delete c.hazards[key]; }
      return;
    }
    if (existing || Object.keys(c.hazards).length >= HAZARD_CAP || !c.files[index]) { return; }
    var T = three();
    var style = HAZARD_STYLES[kind] || HAZARD_STYLES.blind;
    var file = c.files[index];
    var material = cachedMaterial(c, 'hazard:' + kind, function () {
      var texture = stripeTexture(c, kind, style.a, style.b);
      return new T.MeshBasicMaterial({ map: texture, side: T.DoubleSide, forceSinglePass: true, transparent: true, opacity: 1 });
    });
    var band = new T.Mesh(bandGeometry(c), material);
    band.scale.set(file.w * FOOTPRINT_FILL + style.pad, style.height, file.d * FOOTPRINT_FILL + style.pad);
    band.position.set(file.x, c.baseY[index] + style.lift, file.z);
    band.userData.kind = kind;
    c.group.add(band);
    c.hazards[key] = band;
  }

  function clearHazards(c, slot) {
    Object.keys(c.hazards).forEach(function (key) {
      if (key.indexOf(slot + ':') === 0) { c.group.remove(c.hazards[key]); delete c.hazards[key]; }
    });
  }

  function hazardIndexes(c, slot) {
    return Object.keys(c.hazards).filter(function (key) { return key.indexOf(slot + ':') === 0; }).map(function (key) { return Number(key.split(':')[1]); });
  }

  function tickHazards(c, timeMs) {
    var pulse = state.motion ? 0.55 + 0.45 * Math.abs(Math.sin(timeMs / 300)) : 1;
    var materials = c.materials || {};
    if (materials['hazard:unread']) { materials['hazard:unread'].opacity = pulse; }
    if (materials['hazard:warning']) { materials['hazard:warning'].opacity = pulse; }
    // The stripes crawl round the band, like tape in the wind.
    if (state.motion && c.stripes) {
      ['unread', 'warning'].forEach(function (key) { if (c.stripes[key]) { c.stripes[key].offset.x = (timeMs / 2500) % 1; } });
    }
  }

  // -- See-through ghost layer ----------------------------------------------------
  //
  // A building that hides the one an agent works on fades out: its instance
  // leaves the opaque mesh (zero matrix) for the ghost mesh, drawn after every
  // opaque object without writing depth, so whatever stands behind it stays
  // visible. Each ghost carries its own alpha (an instanced attribute patched
  // into the material), so buildings fade in and out independently. A light
  // outline keeps the faded block legible as a building rather than a smudge.

  var FADE_OPAQUE = 0.999;
  var FADE_MS = 260;
  var SEE_THROUGH_DEFAULT = 'transparent';
  // Two looks were prototyped for the same job (docs/agent-flow/see-through.md):
  // 'transparent' all but removes the block and keeps an outline; 'translucent'
  // is frosted glass that keeps the building's colour and volume. Transparent
  // won: frosted ghosts stack, and behind three of them the focus building is
  // washed out, which is the very thing the feature exists to prevent.
  var SEE_THROUGH_STYLES = {
    transparent: { name: 'transparent', alpha: 0.07, edges: 0.55, edgeColor: '#cbd5e1', tint: null, tintMix: 0 },
    translucent: { name: 'translucent', alpha: 0.42, edges: 0.3, edgeColor: '#e2e8f0', tint: '#cbd5e1', tintMix: 0.3 }
  };

  function ghostTint(c, hex) {
    var style = c.seeThroughStyle;
    return style.tint ? mixHex(hex, style.tint, style.tintMix) : hex;
  }

  function patchInstanceAlpha(material) {
    material.onBeforeCompile = function (shader) {
      shader.vertexShader = 'attribute float codexrAlpha;\nvarying float vCodexrAlpha;\n'
        + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vCodexrAlpha = codexrAlpha;');
      shader.fragmentShader = 'varying float vCodexrAlpha;\n'
        + shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.a *= vCodexrAlpha;');
    };
    material.customProgramCacheKey = function () { return 'codexr-instance-alpha'; };
    return material;
  }

  function buildGhostLayer(c, count) {
    var T = three();
    var geometry = track(c, new T.BoxGeometry(1, 1, 1));
    geometry.translate(0, 0.5, 0);
    c.ghostAlpha = new T.InstancedBufferAttribute(new Float32Array(count).fill(1), 1);
    c.ghostAlpha.setUsage?.(T.DynamicDrawUsage);
    geometry.setAttribute('codexrAlpha', c.ghostAlpha);
    var material = track(c, patchInstanceAlpha(new T.MeshStandardMaterial({
      color: '#ffffff', roughness: 0.35, metalness: 0.05, flatShading: true,
      transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true
    })));
    var ghosts = new T.InstancedMesh(geometry, material, count);
    ghosts.name = 'agentFlowGhostBuildings';
    ghosts.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    // After the opaque city and the translucent effects that sit inside it.
    ghosts.renderOrder = 2;
    for (var i = 0; i < count; i += 1) { ghosts.setMatrixAt(i, c.zero); ghosts.setColorAt(i, c.color.set('#ffffff')); }
    c.group.add(ghosts);
    c.ghosts = ghosts;
    var edgeGeometry = track(c, new T.BufferGeometry());
    var edgeMaterial = track(c, new T.LineBasicMaterial({ color: '#ffffff', vertexColors: true, transparent: true, depthWrite: false }));
    var edges = new T.LineSegments(edgeGeometry, edgeMaterial);
    edges.name = 'agentFlowGhostEdges';
    edges.renderOrder = 3;
    edges.frustumCulled = false;
    c.group.add(edges);
    c.ghostEdges = edges;
  }

  /** Moves one fade a frame closer to its target; settles it (and its mesh) on arrival. */
  function stepFade(c, index, dt) {
    var target = c.fadeTargets[index];
    if (target === undefined) { return; }
    var from = c.fade[index];
    var delta = dt / FADE_MS;
    var next = target > from ? Math.min(target, from + delta) : Math.max(target, from - delta);
    var crossed = (from < FADE_OPAQUE) !== (next < FADE_OPAQUE);
    c.fade[index] = next;
    if (Math.abs(next - target) < 1e-4) { c.fade[index] = target; delete c.fadeTargets[index]; }
    if (crossed || c.fade[index] >= FADE_OPAQUE || from >= FADE_OPAQUE) { writeBuildingMatrix(c, index); }
    writeGhostAlpha(c, index);
    // Other per-building layers (floors, extrusions) follow the fade here.
    c.onFadeChange.forEach(function (listener) {
      try { listener(index, c.fade[index]); } catch { /* a listener must not stall the city */ }
    });
  }

  /** Fade 1 -> 0 maps onto the style's alpha range, so a ghost never pops. */
  function writeGhostAlpha(c, index) {
    var fade = c.fade[index];
    var style = c.seeThroughStyle;
    c.ghostAlpha.setX(index, style.alpha + (1 - style.alpha) * fade);
    c.ghostsDirty = true;
  }

  function applyGhostStyle(c) {
    for (var i = 0; i < c.files.length; i += 1) {
      if (c.colorKeys[i]) { c.ghosts.setColorAt(i, c.color.set(ghostTint(c, c.colorKeys[i]))); }
      writeGhostAlpha(c, i);
    }
    if (c.ghosts.instanceColor) { c.ghosts.instanceColor.needsUpdate = true; }
    flushGhosts(c);
  }

  var BOX_EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];

  /** The outline of every faded building, rebuilt when a ghost moves or fades. */
  function rebuildGhostEdges(c) {
    var T = three();
    var style = c.seeThroughStyle;
    var positions = [];
    var colors = [];
    var rgb = c.color.set(style.edgeColor);
    for (var i = 0; i < c.files.length; i += 1) {
      var fade = c.fade[i];
      var height = c.heights[i];
      if (fade >= FADE_OPAQUE || height <= 0.0005 || !style.edges) { continue; }
      var file = c.files[i];
      var hw = file.w * FOOTPRINT_FILL / 2;
      var hd = file.d * FOOTPRINT_FILL / 2;
      var y0 = c.baseY[i];
      var y1 = y0 + height;
      var corners = [
        [file.x - hw, y0, file.z - hd], [file.x + hw, y0, file.z - hd], [file.x + hw, y0, file.z + hd], [file.x - hw, y0, file.z + hd],
        [file.x - hw, y1, file.z - hd], [file.x + hw, y1, file.z - hd], [file.x + hw, y1, file.z + hd], [file.x - hw, y1, file.z + hd]
      ];
      var alpha = style.edges * (1 - fade);
      BOX_EDGES.forEach(function (edge) {
        positions.push.apply(positions, corners[edge[0]]);
        positions.push.apply(positions, corners[edge[1]]);
        colors.push(rgb.r, rgb.g, rgb.b, alpha, rgb.r, rgb.g, rgb.b, alpha);
      });
    }
    var geometry = c.ghostEdges.geometry;
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 4));
    geometry.computeBoundingSphere?.();
    c.ghostEdges.visible = positions.length > 0;
  }

  function flushGhosts(c) {
    if (!c.ghostsDirty) { return; }
    c.ghostsDirty = false;
    c.ghosts.instanceMatrix.needsUpdate = true;
    c.ghostAlpha.needsUpdate = true;
    c.ghosts.boundingSphere = null;
    c.ghosts.boundingBox = null;
    rebuildGhostEdges(c);
  }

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
    buildFloors(c, null);
    el.object3D.add(group);
    el.codexrCity = c;
    return c;
  }

  var cityApi = {
    getBuildingTop: function (c, index) {
      var file = c.files[index];
      if (!file) { return { x: 0, y: 0.2, z: 0 }; }
      var height = Math.max(c.heights[index], c.heightAnims[index]?.to || 0);
      return { x: file.x, y: c.baseY[index] + height, z: file.z };
    },
    getBuildingBase: function (c, index) {
      var file = c.files[index];
      return file ? { x: file.x, y: c.baseY[index], z: file.z } : { x: 0, y: 0, z: 0 };
    },
    getFootprint: function (c, index) {
      var file = c.files[index];
      return file ? { w: file.w * FOOTPRINT_FILL, d: file.d * FOOTPRINT_FILL } : { w: 0, d: 0 };
    },
    getHeight: function (c, index) { return c.heights[index] || 0; },
    getBuildingEntity: function (c) { return c.buildingsEl; },
    setBuildingHeight: function (c, index, height, animate, durationMs) {
      if (!c.files[index]) { return false; }
      var target = Math.max(0, Number(height) || 0);
      if (Math.abs(target - c.heights[index]) < 1e-5 && !c.heightAnims[index]) { return false; }
      if (animate && state.motion) {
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
      if (hex) { c.roofs.setColorAt(index, c.color.set(hex)); }
      writeRoofMatrix(c, index);
    },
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
      c.heights[index] = Math.min(c.heights[index], 0.001);
      writeBuildingMatrix(c, index);
      c.heightAnims[index] = { from: c.heights[index], to: Math.max(0, height), t: 0, dur: Math.max(300, durationMs || 900), ease: easeOutBack };
    },
    setFoundation: setFoundation,
    setHazard: setHazard,
    clearHazards: clearHazards,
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
      paints[index] = paint;
      if (v.city.setBuildingColor(index, paint.hex)) { dirty = true; }
      v.city.setRoofTint(index, state.toggles.heat ? null : roofTintFor(fileState));
    });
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
    if (intersection?.object && intersection.object.name && intersection.object.name !== 'agentFlowBuildings') { return -1; }
    var id = intersection?.instanceId;
    return Number.isInteger(id) ? id : -1;
  }
