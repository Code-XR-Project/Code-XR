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
  //   getBuildingTop(i) -> {x, y, z}   getFootprint(i)
  //   setBuildingHeight(i, h, animate) setBuildingColor(i, hex)
  //   addScaffold(i, options) / removeScaffold(i)   setRoofTint(i, hex|null)
  //   demolish(i)   raise(i, h)   setFoundation(i, on)   setHazard(i, kind|null)
  //   setFadeTarget(i, alpha)  (see-through: a faded building moves from the
  //   opaque mesh to the ghost layer, see seeThrough.js)
  // Instanced buildings have no entity of their own: an intersection carries the
  // index as instanceId.

  var PLATE_STEP = 0.006;
  var FOOTPRINT_FILL = 0.86;
  var CITY_COMPONENT = 'codexr-city';
  var HAZARD_CAP = 80;
  // The rim round a roof: how far out, how tall, and how much of it stands above the roof.
  var PARAPET = { pad: 0.003, height: 0.0056, rise: 0.0026 };

  var NO_KEYS = [];

  /** True when `object` has an own enumerable key, without building the key list. */
  function hasOwnKeys(object) {
    for (var key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) { return true; }
    }
    return false;
  }

  // Resource tracking is shared (codexrCommonRuntime.js); releaseObject is Agent Flow's own.
  function track(owner, resource) { return common().trackResource(owner, resource); }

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
      // Its matrices and colours are buffers of its own.
      if (node.isInstancedMesh) { gone.add(node); }
    });
    gone.forEach(function (resource) { try { resource.dispose?.(); } catch { /* already gone */ } });
    if (owner?.disposables) { owner.disposables = owner.disposables.filter(function (resource) { return !gone.has(resource); }); }
  }

  function disposeTracked(owner) { common().disposeTracked(owner); }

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
    c.looks = c.files.map(buildingLook);
    c.facadeDetail = { value: state.facadeDetail === false ? 0 : 1 };
    var geometry = track(c, facadeGeometry(T, FACADE_STRIPS));
    c.facades = facadeAttribute(T, geometry, count);
    c.looks.forEach(function (look, index) { writeFacade(c.facades, index, look, 0, 3, FACADE_LIGHT.rest); });
    var material = track(c, patchFacadeMaterial(new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72, metalness: 0.04, flatShading: true }), c.facadeDetail));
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
    // The parapet: a thin rim round each roof, in the colour of what happened to
    // the file (setRoofTint) or plain concrete while nothing did.
    var roofGeometry = track(c, facadeGeometry(T, FACADE_STRIPS, true));
    c.roofFacades = facadeAttribute(T, roofGeometry, count);
    c.looks.forEach(function (look, index) { writeFacade(c.roofFacades, index, look, 0, 0, 0); });
    var roofs = new T.InstancedMesh(roofGeometry, track(c, patchPlanMaterial(new T.MeshBasicMaterial({ color: '#ffffff', side: T.DoubleSide }))), count);
    roofs.name = 'agentFlowRoofs';
    roofs.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    for (var i = 0; i < count; i += 1) { roofs.setMatrixAt(i, c.zero); roofs.setColorAt(i, c.color.set(COLORS.parapet)); }
    c.group.add(roofs);
    c.roofs = roofs;
    buildGhostLayer(c, count);
    buildRooftops(c);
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
    writeFloors(c, index);
    writeRoofMatrix(c, index);
  }

  /** The plan scale at the top of a building: its highest standing floor's, or 1. */
  function topScaleOf(c, index) { return c.topScales?.[index] || 1; }

  function writeRoofMatrix(c, index) {
    var file = c.files[index];
    var height = c.heights[index];
    var shown = height > 0.0005 && !c.hiddenRoofs?.[index] && !c.demolitions[index] && c.fade[index] >= FADE_OPAQUE;
    if (!shown) {
      c.roofs.setMatrixAt(index, c.zero);
    } else {
      var k = topScaleOf(c, index);
      var top = c.baseY[index] + height;
      c.matrix.makeScale(file.w * FOOTPRINT_FILL * k + PARAPET.pad, PARAPET.height, file.d * FOOTPRINT_FILL * k + PARAPET.pad);
      c.matrix.setPosition(file.x, top + PARAPET.rise - PARAPET.height, file.z);
      c.roofs.setMatrixAt(index, c.matrix);
    }
    writeRooftop(c, index, shown);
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
    flushRooftops(c);
  }

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutBack(t) { var s = 1.4; return 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2); }
