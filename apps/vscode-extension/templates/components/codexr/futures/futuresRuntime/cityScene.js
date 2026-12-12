// == futuresRuntime.js | cityScene (assembled per manifest.json; see COMPONENTS.md) ==
  // Every city at once, in four instanced meshes whatever the number of files
  // or futures: the ground slabs, the district plates, the solid buildings
  // and the ghosts of deleted files (translucent). Only the buildings and
  // ghosts entities carry the raycaster class (hover, laser).

  function newBuffer(T, geometry, material, capacity, name) {
    var mesh = new T.InstancedMesh(geometry, material, Math.max(1, capacity));
    mesh.count = 0;
    mesh.name = name;
    return mesh;
  }

  function pushInstance(v, mesh, box, color) {
    var i = mesh.count;
    v.matrix.makeScale(box.w, box.h, box.d);
    v.matrix.setPosition(box.x, box.y, box.z);
    mesh.setMatrixAt(i, v.matrix);
    mesh.setColorAt(i, v.color.set(color));
    mesh.count = i + 1;
    return i;
  }

  function countSolids(dataset) {
    var solids = 0;
    var ghosts = 0;
    dataset.cities.forEach(function (city) {
      city.buildings.forEach(function (building) {
        if (!building) { return; }
        if (building.ghost) { ghosts += 1; } else { solids += 1; }
      });
    });
    return { solids: solids, ghosts: ghosts };
  }

  function buildMeshes(v) {
    var T = three();
    var dataset = v.dataset;
    var counts = countSolids(dataset);
    var unitBox = trackResource(v, new T.BoxGeometry(1, 1, 1));
    unitBox.translate(0, 0.5, 0);
    v.matrix = new T.Matrix4();
    v.color = new T.Color();
    var flat = function (options) { return trackResource(v, new T.MeshStandardMaterial(options)); };
    v.grounds = newBuffer(T, unitBox, flat({ roughness: 0.9, metalness: 0.05 }), dataset.cities.length, 'futuresGrounds');
    v.plates = newBuffer(T, unitBox, flat({ roughness: 0.85, metalness: 0.05 }), dataset.districts.length * dataset.cities.length, 'futuresPlates');
    v.buildings = newBuffer(T, unitBox, flat({ roughness: 0.55, metalness: 0.12 }), counts.solids, 'futuresBuildings');
    v.ghosts = newBuffer(T, unitBox, flat({ roughness: 0.6, metalness: 0, transparent: true, opacity: 0.28, depthWrite: false }), counts.ghosts, 'futuresGhosts');
    v.group.add(v.grounds);
    v.group.add(v.plates);
    v.buildingsEl.setObject3D('mesh', v.buildings);
    v.ghostsEl.setObject3D('mesh', v.ghosts);
    // instance -> { city, file } for the pointer; and the inverse for repainting.
    v.solidRefs = [];
    v.ghostRefs = [];
    v.instanceOf = {};
  }

  /** Lays out every city: its slab, its plates, its buildings. */
  function buildCities(v) {
    buildMeshes(v);
    var dataset = v.dataset;
    var layout = slotLayout(dataset.cities.length);
    v.layout = layout;
    v.tops = {};
    dataset.cities.forEach(function (city, c) {
      var slot = layout.slots[c];
      pushInstance(v, v.grounds, { x: slot.x, y: -0.006, z: slot.z, w: layout.size + 0.06, h: 0.008, d: layout.size + 0.06 }, COLORS.ground);
      dataset.districts.forEach(function (district) {
        var r = placeLot(district, slot, layout.size);
        pushInstance(v, v.plates, { x: r.x, y: plateBaseY(district.depth), z: r.z, w: r.w, h: HEIGHT.plate, d: r.d }, COLORS.plate[Math.min(COLORS.plate.length - 1, district.depth)]);
      });
      city.buildings.forEach(function (building, f) {
        if (building) { addBuilding(v, c, f, building, slot); }
      });
    });
    [v.grounds, v.plates, v.buildings, v.ghosts].forEach(function (mesh) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) { mesh.instanceColor.needsUpdate = true; }
    });
  }

  function addBuilding(v, c, f, building, slot) {
    var lot = v.dataset.lots[f];
    if (!lot) { return; }
    var r = placeLot(lot, slot, v.layout.size);
    var base = plateBaseY(lot.depth) + HEIGHT.plate;
    var height = buildingHeight(building.height, v.layout.maxHeight);
    var ghost = !!building.ghost;
    var mesh = ghost ? v.ghosts : v.buildings;
    var grow = ghost ? 1.06 : 1;
    var index = pushInstance(v, mesh, { x: r.x, y: base, z: r.z, w: r.w * grow, h: height, d: r.d * grow }, ghost ? COLORS.ghost : building.color);
    (ghost ? v.ghostRefs : v.solidRefs)[index] = { city: c, file: f };
    v.instanceOf[c + ':' + f] = { ghost: ghost, index: index };
    v.tops[c + ':' + f] = { x: r.x, y: base + height, z: r.z, w: r.w, d: r.d, base: base };
  }

  /** Repaints the hovered building white-ish and restores the previous one. */
  function paintHover(v, previous, next) {
    [previous, next].forEach(function (ref, order) {
      if (!ref) { return; }
      var where = v.instanceOf[ref.city + ':' + ref.file];
      var building = v.dataset.cities[ref.city]?.buildings[ref.file];
      if (!where || !building) { return; }
      var mesh = where.ghost ? v.ghosts : v.buildings;
      var base = where.ghost ? COLORS.ghost : building.color;
      mesh.setColorAt(where.index, v.color.set(order === 1 ? mixHex(base, COLORS.hover, 0.55) : base));
      if (mesh.instanceColor) { mesh.instanceColor.needsUpdate = true; }
    });
  }

  function mixHex(a, b, t) {
    var x = new (three().Color)(a);
    return '#' + x.lerp(new (three().Color)(b), t).getHexString();
  }

  /** The building under a raycaster intersection ({ city, file }) or null. */
  function refFromIntersection(v, intersection) {
    var object = intersection?.object;
    if (!object || !Number.isInteger(intersection.instanceId)) { return null; }
    if (object.name === 'futuresBuildings') { return v.solidRefs[intersection.instanceId] || null; }
    if (object.name === 'futuresGhosts') { return v.ghostRefs[intersection.instanceId] || null; }
    return null;
  }

  /** World bounds ({ minX .. maxZ }) of a city with its plaque, for the shared "fly to"; null when not drawn. */
  function cityWorldBounds(v, c) {
    var T = three();
    var slot = v?.layout?.slots?.[c];
    if (!slot || !T || !refs.root?.object3D) { return null; }
    refs.root.object3D.updateMatrixWorld?.(true);
    var half = v.layout.size / 2;
    var box = new T.Box3();
    var corner = new T.Vector3();
    var top = plaqueTop(v);
    for (var i = 0; i < 8; i += 1) {
      corner.set(slot.x + (i & 1 ? half : -half), i & 2 ? top : 0, slot.z + (i & 4 ? half : -half - PLAQUE.gap));
      box.expandByPoint(refs.root.object3D.localToWorld(corner));
    }
    return { minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z };
  }

  /** Flies the desktop camera to one city (CodeXRCommonRuntime.flyCameraTo); null when it cannot. */
  function flyToCity(v, c) {
    var flyTo = common()?.flyCameraTo;
    var bounds = cityWorldBounds(v, c);
    if (typeof flyTo !== 'function' || !bounds) { return null; }
    var city = v.dataset.cities[c];
    return flyTo(bounds, { label: city ? city.plaque.title : '', elevation: 0.7, margin: 1.15, minDistance: 1.4, reduced: !state.motion ? true : undefined });
  }
