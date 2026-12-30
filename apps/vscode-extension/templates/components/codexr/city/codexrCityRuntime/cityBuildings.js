// == codexrCityRuntime.js | cityBuildings (assembled per manifest.json; see COMPONENTS.md) ==
  // The meshes of the buildings. A city `c` holds:
  //   files [{ path, name, x, z, w, d, h, floors }]   the footprints, in metres
  //   baseY, heights                                  per file, the ground under it and how tall it is
  //   group                                           where the meshes hang
  //   matrix, color, zero                             scratch objects, and the matrix of what is not shown
  //   facadeDetail { value }                          rooms and brick on the facades (1) or not (0)
  //   disposables                                     what to release with it

  var PLATE_STEP = 0.006;
  var FOOTPRINT_FILL = 0.86;
  // The rim round a roof: how far out, how tall, and how much of it stands above the roof.
  var PARAPET = { pad: 0.003, height: 0.0056, rise: 0.0026, color: '#75839a' };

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

  function outsideStripRect(files, outside, districts) {
    var box = null;
    // Older datasets count the files of the root folder as outside too: those stand in the city, not on the strip.
    var cityEnd = (districts || []).reduce(function (max, district) { return Math.max(max, district.x + district.w / 2); }, -Infinity);
    files.forEach(function (file, index) {
      if (!outside[index] || file.x < cityEnd) { return; }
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

  /**
   * The walls (`c.buildings`) and the parapets (`c.roofs`), one InstancedMesh
   * each, every building hidden until its matrix is written. `variant` as in
   * patchFacadeMaterial.
   */
  function buildCityBuildings(c, variant) {
    var T = three();
    var count = Math.max(1, c.files.length);
    // An InstancedMesh starts every instance at the identity matrix: a 1 m box at
    // the city's origin. A file with no height at the opened step (deleted by the
    // session, or not created yet) is never written by setBuildingHeight, so it
    // would stand there as a huge block. Every building starts hidden instead.
    c.zero = new T.Matrix4().makeScale(0.00001, 0.00001, 0.00001);
    c.looks = c.files.map(buildingLook);
    var geometry = track(c, facadeGeometry(T, FACADE_STRIPS));
    c.facades = facadeAttribute(T, geometry, count);
    c.looks.forEach(function (look, index) { writeFacade(c.facades, index, look, 0, 3, FACADE_LIGHT.rest); });
    var material = track(c, patchFacadeMaterial(new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.72, metalness: 0.04, flatShading: true }), c.facadeDetail, variant));
    var mesh = new T.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    for (var b = 0; b < count; b += 1) { mesh.setMatrixAt(b, c.zero); }
    if (!c.files.length) { mesh.count = 0; }
    c.buildings = mesh;
    // The parapet: a thin rim round each roof, plain concrete unless somebody
    // paints it (Agent Flow does, with what happened to the file).
    var roofGeometry = track(c, facadeGeometry(T, FACADE_STRIPS, true));
    c.roofFacades = facadeAttribute(T, roofGeometry, count);
    c.looks.forEach(function (look, index) { writeFacade(c.roofFacades, index, look, 0, 0, 0); });
    var roofs = new T.InstancedMesh(roofGeometry, track(c, patchPlanMaterial(new T.MeshBasicMaterial({ color: '#ffffff', side: T.DoubleSide }))), count);
    roofs.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    for (var i = 0; i < count; i += 1) { roofs.setMatrixAt(i, c.zero); roofs.setColorAt(i, c.color.set(PARAPET.color)); }
    c.group.add(roofs);
    c.roofs = roofs;
  }

  /** The plan scale at the top of a building: its highest standing floor's, or 1. */
  function topScaleOf(c, index) { return c.topScales?.[index] || 1; }

  /** Puts a building's parapet and rooftop where its roof is now, or away. */
  function writeCityRoof(c, index, shown) {
    var file = c.files[index];
    if (!shown) {
      c.roofs.setMatrixAt(index, c.zero);
    } else {
      var k = topScaleOf(c, index);
      var top = c.baseY[index] + c.heights[index];
      c.matrix.makeScale(file.w * FOOTPRINT_FILL * k + PARAPET.pad, PARAPET.height, file.d * FOOTPRINT_FILL * k + PARAPET.pad);
      c.matrix.setPosition(file.x, top + PARAPET.rise - PARAPET.height, file.z);
      c.roofs.setMatrixAt(index, c.matrix);
    }
    writeRooftop(c, index, shown);
  }
