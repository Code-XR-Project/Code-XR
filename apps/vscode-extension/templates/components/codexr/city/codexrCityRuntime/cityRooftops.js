// == codexrCityRuntime.js | cityRooftops (assembled per manifest.json; see COMPONENTS.md) ==
  // What stands on the roofs: air conditioning, stairwells, water tanks,
  // masts, solar panels and helipads. Decoration only, chosen from the file's
  // path, small enough not to change how tall a building reads. One
  // InstancedMesh per kind, off the raycaster like the plates.

  var ROOFTOP_KINDS = ['cooling', 'stairs', 'tank', 'mast', 'solar', 'helipad'];
  // A roof narrower than this (metres) stays bare.
  var ROOFTOP_MIN_SIDE = 0.05;
  // The places on a roof, as shares of its half sides: near the corners, clear of the middle.
  var ROOFTOP_SPOTS = [[-0.42, -0.42], [0.42, -0.4], [0.4, 0.42], [-0.4, 0.4]];

  /** The boxes and cylinders of one kind, in metres: [shape, size, position, colour, turn about x]. */
  var ROOFTOP_PARTS = {
    cooling: [
      ['box', [0.017, 0.008, 0.011], [0, 0.005, 0], '#b8c2cd'], ['box', [0.018, 0.001, 0.012], [0, 0.0005, 0], '#4b5563'],
      ['tube', [0.0036, 0.0036, 0.0012, 8], [-0.004, 0.0095, 0], '#374151'], ['tube', [0.0036, 0.0036, 0.0012, 8], [0.0045, 0.0095, 0], '#374151']
    ],
    stairs: [
      ['box', [0.015, 0.013, 0.013], [0, 0.0065, 0], '#94a3b8'], ['box', [0.017, 0.0014, 0.015], [0, 0.0137, 0], '#64748b'],
      ['box', [0.0052, 0.0088, 0.0006], [0, 0.0044, 0.0067], '#1f2937']
    ],
    tank: [
      ['tube', [0.0066, 0.0066, 0.012, 10], [0, 0.0135, 0], '#8a6242'], ['tube', [0.0004, 0.0074, 0.0046, 10], [0, 0.0218, 0], '#5f4630'],
      ['tube', [0.0069, 0.0069, 0.0008, 10], [0, 0.0105, 0], '#3f3f46'], ['tube', [0.0069, 0.0069, 0.0008, 10], [0, 0.0165, 0], '#3f3f46'],
      ['box', [0.0011, 0.0078, 0.0011], [-0.0042, 0.0039, -0.0042], '#4b5563'], ['box', [0.0011, 0.0078, 0.0011], [0.0042, 0.0039, -0.0042], '#4b5563'],
      ['box', [0.0011, 0.0078, 0.0011], [0.0042, 0.0039, 0.0042], '#4b5563'], ['box', [0.0011, 0.0078, 0.0011], [-0.0042, 0.0039, 0.0042], '#4b5563']
    ],
    mast: [
      ['tube', [0.0004, 0.0011, 0.042, 5], [0, 0.021, 0], '#cbd5e1'], ['box', [0.011, 0.0007, 0.0007], [0, 0.026, 0], '#cbd5e1'],
      ['box', [0.007, 0.0007, 0.0007], [0, 0.033, 0], '#cbd5e1'], ['box', [0.0052, 0.0026, 0.0052], [0, 0.0013, 0], '#64748b'],
      ['tube', [0.0009, 0.0009, 0.0018, 6], [0, 0.0428, 0], '#ef4444']
    ],
    solar: [
      ['box', [0.024, 0.0007, 0.0085], [0, 0.0042, -0.0056], '#1e3a6e', 0.45], ['box', [0.024, 0.0007, 0.0085], [0, 0.0042, 0.0062], '#1e3a6e', 0.45],
      ['box', [0.024, 0.0009, 0.0007], [0, 0.0062, -0.0095], '#cbd5e1'], ['box', [0.024, 0.0009, 0.0007], [0, 0.0062, 0.0023], '#cbd5e1']
    ],
    helipad: [
      ['tube', [0.0205, 0.0215, 0.0022, 16], [0, 0.0011, 0], '#475569'], ['tube', [0.0165, 0.0165, 0.0004, 16], [0, 0.0024, 0], '#e2e8f0'],
      ['tube', [0.0145, 0.0145, 0.0004, 16], [0, 0.0027, 0], '#475569'], ['box', [0.0022, 0.0004, 0.013], [-0.0042, 0.0031, 0], '#e2e8f0'],
      ['box', [0.0022, 0.0004, 0.013], [0.0042, 0.0031, 0], '#e2e8f0'], ['box', [0.0064, 0.0004, 0.0022], [0, 0.0031, 0], '#e2e8f0']
    ]
  };

  /** One kind's parts in a single geometry, with their colours in the vertices. */
  function rooftopGeometry(T, kind) {
    var positions = [];
    var normals = [];
    var colors = [];
    var color = new T.Color();
    ROOFTOP_PARTS[kind].forEach(function (part) {
      var size = part[1];
      var source = part[0] === 'box' ? new T.BoxGeometry(size[0], size[1], size[2]) : new T.CylinderGeometry(size[0], size[1], size[2], size[3]);
      if (part[4]) { source.rotateX(part[4]); }
      source.translate(part[2][0], part[2][1], part[2][2]);
      var flat = source.toNonIndexed();
      color.set(part[3]);
      positions.push.apply(positions, flat.attributes.position.array);
      normals.push.apply(normals, flat.attributes.normal.array);
      for (var i = 0; i < flat.attributes.position.count; i += 1) { colors.push(color.r, color.g, color.b); }
      source.dispose();
      flat.dispose();
    });
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    return geometry;
  }

  /**
   * What stands on a roof of `side` metres (its shorter one): a list of
   * { kind, spot } with spots in shares of the half sides. A helipad takes
   * the middle of a large roof and nothing else fits with it.
   */
  function rooftopPlan(path, side) {
    if (!(side >= ROOFTOP_MIN_SIDE)) { return []; }
    var dice = facadeHash(path + '#roof');
    if (side > 0.1 && dice < 0.12) { return [{ kind: 'helipad', spot: [0, 0] }]; }
    var wanted = side > 0.16 ? 4 : (side > 0.1 ? 3 : 1);
    var small = ['cooling', 'cooling', 'stairs', 'tank', 'mast', 'solar'];
    var plan = [];
    var turn = Math.floor(dice * 4);
    for (var i = 0; i < wanted; i += 1) {
      var roll = facadeHash(path + '#roof' + i);
      if (roll > 0.82) { continue; }
      plan.push({ kind: pickFrom(small, roll / 0.82), spot: ROOFTOP_SPOTS[(turn + i) % 4] });
    }
    return plan;
  }

  function buildRooftops(c) {
    var T = three();
    var used = {};
    c.rooftops = {};
    c.rooftopItems = c.files.map(function (file, index) {
      // Sized for the narrowest the roof can be, so nothing hangs over the edge when a floor comes or goes.
      var steps = FACADE_PROFILES[c.looks[index].profile];
      var scale = steps.length ? steps[steps.length - 1][1] : 1;
      var round = c.looks[index].plan === 'square' ? 1 : 0.8;
      return rooftopPlan(String(file.path || index), Math.min(file.w, file.d) * FOOTPRINT_FILL * scale * round).map(function (item) {
        used[item.kind] = (used[item.kind] || 0) + 1;
        return { kind: item.kind, slot: used[item.kind] - 1, x: item.spot[0] * round, z: item.spot[1] * round };
      });
    });
    var material = track(c, new T.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.8, metalness: 0.05 }));
    ROOFTOP_KINDS.forEach(function (kind) {
      if (!used[kind]) { return; }
      var mesh = new T.InstancedMesh(track(c, rooftopGeometry(T, kind)), material, used[kind]);
      mesh.name = 'codexrCityRooftops';
      mesh.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
      for (var i = 0; i < used[kind]; i += 1) { mesh.setMatrixAt(i, c.zero); }
      c.group.add(mesh);
      c.rooftops[kind] = mesh;
    });
  }

  /** Puts a building's rooftop where its roof is now, or away. */
  function writeRooftop(c, index, shown) {
    var file = c.files[index];
    (c.rooftopItems?.[index] || []).forEach(function (item) {
      var mesh = c.rooftops[item.kind];
      if (!shown) {
        mesh.setMatrixAt(item.slot, c.zero);
      } else {
        var half = FOOTPRINT_FILL * topScaleOf(c, index) / 2;
        // `c.rooftopScales`: how grown what stands on each roof is; full size without it.
        var size = c.rooftopScales ? Math.max(0.00001, c.rooftopScales[index]) : 1;
        c.matrix.makeScale(size, size, size);
        c.matrix.setPosition(file.x + item.x * file.w * half, c.baseY[index] + c.heights[index], file.z + item.z * file.d * half);
        mesh.setMatrixAt(item.slot, c.matrix);
      }
    });
  }

  function flushRooftops(c) {
    Object.keys(c.rooftops || {}).forEach(function (kind) {
      c.rooftops[kind].instanceMatrix.needsUpdate = true;
      c.rooftops[kind].boundingSphere = null;
    });
  }

  function setRooftopsVisible(c, visible) {
    Object.keys(c.rooftops || {}).forEach(function (kind) { c.rooftops[kind].visible = !!visible; });
  }
