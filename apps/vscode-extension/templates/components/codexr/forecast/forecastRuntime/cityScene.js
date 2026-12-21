// == forecastRuntime.js | cityScene (assembled per manifest.json; see COMPONENTS.md) ==
  // The city: one InstancedMesh for every building (per-instance colour),
  // one for the district plates, one ground slab. Only the buildings entity
  // carries the raycaster class (hover); everything else is decoration.

  var PLATE_STEP = 0.007;
  var PLATE_HEIGHT = 0.008;

  // Resource tracking is shared (codexrCommonRuntime.js).
  function trackResource(owner, resource) { return common().trackResource(owner, resource); }

  /** Building heights: complexity when the classic analysis gave it to most files, lines otherwise. */
  function heightModel(files) {
    var withComplexity = files.filter(function (file) { return Number.isFinite(file.complexity) && file.complexity > 0; }).length;
    var metric = withComplexity >= files.length * 0.5 ? 'complexity' : 'loc';
    var max = files.reduce(function (top, file) { return Math.max(top, Math.log1p(Math.max(0, Number(file[metric]) || 0))); }, 0) || 1;
    return {
      metric: metric,
      heightOf: function (file) {
        var value = Math.log1p(Math.max(0, Number(file[metric]) || 0)) / max;
        return CITY.minHeight + (CITY.maxHeight - CITY.minHeight) * Math.pow(value, 1.35);
      }
    };
  }

  /** Percentile of every file for one target: 1 for the riskiest, 0 for the calmest. */
  function percentiles(files, target) {
    var key = target === 'change' ? 'rankChange' : 'rankFix';
    var n = Math.max(1, files.length - 1);
    return files.map(function (file) { return 1 - (Math.max(1, file[key] || files.length) - 1) / n; });
  }

  function plateBaseY(depth) { return depth * PLATE_STEP; }

  function buildCity(v) {
    var T = three();
    var files = v.files;
    var layout = layoutCity(files, CITY);
    var heights = heightModel(files);
    v.layout = layout;
    v.heightMetric = heights.metric;
    v.lots = layout.lots;
    v.heights = new Float32Array(files.length);
    v.baseY = new Float32Array(files.length);
    v.tops = new Float32Array(files.length);
    v.matrix = new T.Matrix4();
    v.color = new T.Color();
    v.vector = new T.Vector3();

    var ground = new T.Mesh(
      trackResource(v, new T.BoxGeometry(CITY.width + 0.16, 0.012, CITY.depth + 0.16)),
      trackResource(v, new T.MeshStandardMaterial({ color: '#111a27', roughness: 0.9, metalness: 0.05 }))
    );
    ground.position.set(0, -0.004, 0);
    v.group.add(ground);

    var unitBox = trackResource(v, new T.BoxGeometry(1, 1, 1));
    unitBox.translate(0, 0.5, 0);
    var plateMaterial = trackResource(v, new T.MeshStandardMaterial({ roughness: 0.85, metalness: 0.05 }));
    var plates = new T.InstancedMesh(unitBox, plateMaterial, Math.max(1, layout.districts.length));
    plates.count = layout.districts.length;
    layout.districts.forEach(function (district, i) {
      v.matrix.makeScale(district.w, PLATE_HEIGHT, district.d);
      v.matrix.setPosition(district.x, plateBaseY(district.depth), district.z);
      plates.setMatrixAt(i, v.matrix);
      plates.setColorAt(i, v.color.set(COLORS.plate[Math.min(COLORS.plate.length - 1, district.depth)]));
    });
    plates.name = 'forecastPlates';
    v.group.add(plates);
    v.plates = plates;

    var buildingMaterial = trackResource(v, new T.MeshStandardMaterial({ roughness: 0.58, metalness: 0.12 }));
    var buildings = new T.InstancedMesh(unitBox, buildingMaterial, Math.max(1, files.length));
    buildings.count = files.length;
    buildings.name = 'forecastBuildings';
    files.forEach(function (file, i) {
      var lot = layout.lots[i];
      var height = heights.heightOf(file);
      var base = plateBaseY(lot.depth) + PLATE_HEIGHT;
      v.heights[i] = height;
      v.baseY[i] = base;
      v.tops[i] = base + height;
      v.matrix.makeScale(lot.w, height, lot.d);
      v.matrix.setPosition(lot.x, base, lot.z);
      buildings.setMatrixAt(i, v.matrix);
      buildings.setColorAt(i, v.color.set('#334155'));
    });
    buildings.instanceMatrix.needsUpdate = true;
    v.buildings = buildings;
    // The buildings live on their own entity: the only one the pointer tests.
    v.buildingsEl.setObject3D('mesh', buildings);
    paintCity(v);
  }

  /** Colours every building by the percentile of the selected risk; the hovered one glows white. */
  function paintCity(v) {
    if (!v?.buildings) { return; }
    var p = percentiles(v.files, state.target);
    v.percentiles = p;
    for (var i = 0; i < v.files.length; i += 1) {
      var hex = state.layer === 'knowledge' ? knowledgeColor(v.files[i], state.focusAuthor)
        : (state.layer === 'climate' ? climateColor(v.files[i], outsideFocusDistrict(v.files[i]))
          : (state.layer === 'team' ? teamColor(v, i) : riskColor(p[i])));
      if (i === v.hoverIndex || v.files[i].path === state.focusPath || v.tourHighlight?.[i]) { hex = mixHex(hex, COLORS.hover, 0.55); }
      // A Briefing tour stop lights its files and dims the rest of the city (#646).
      else if (v.tourHighlight) { hex = mixHex(hex, '#0b1220', 0.62); }
      v.buildings.setColorAt(i, v.color.set(hex));
    }
    if (v.buildings.instanceColor) { v.buildings.instanceColor.needsUpdate = true; }
  }

  function buildingTop(v, index) {
    var lot = v.lots[index];
    return { x: lot.x, y: v.tops[index], z: lot.z };
  }

  /** World bounds ({ minX .. maxZ }) of a building, for the shared "fly to" (#635); null when it is not drawn. */
  function buildingWorldBounds(v, index) {
    var lot = v?.lots?.[index];
    var T = three();
    if (!lot || !T || !v.group) { return null; }
    v.group.updateMatrixWorld?.(true);
    var box = new T.Box3();
    var corner = new T.Vector3();
    for (var i = 0; i < 8; i += 1) {
      corner.set(lot.x + (i & 1 ? 0.5 : -0.5) * lot.w, i & 2 ? v.tops[index] : v.baseY[index], lot.z + (i & 4 ? 0.5 : -0.5) * lot.d);
      box.expandByPoint(v.group.localToWorld(corner));
    }
    return { minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z };
  }

  /** World bounds of the file card where it stands (its home over the building), or null when it is hidden. */
  function cardWorldBounds(v) {
    var T = three();
    var card = v?.card;
    var parent = card?.el?.object3D?.parent;
    if (!T || !parent || !v.cardPosition || v.cardIndex < 0) { return null; }
    parent.updateMatrixWorld?.(true);
    var center = parent.localToWorld(new T.Vector3(v.cardPosition.x, v.cardPosition.y, v.cardPosition.z));
    var scale = new T.Vector3();
    parent.getWorldScale(scale);
    var half = ((CARD.width + 0.02) / 2) * scale.x;
    var halfH = ((card.height + 0.02) / 2) * scale.y;
    // A plane facing the front of the table: thin in depth.
    return { minX: center.x - half, minY: center.y - halfH, minZ: center.z - 0.05, maxX: center.x + half, maxY: center.y + halfH, maxZ: center.z + 0.05 };
  }

  /**
   * Flies the desktop camera to a building (CodeXRCommonRuntime.flyCameraTo,
   * docs/xr/fly-to.md); null when it cannot. When the building's card is up
   * (a top-10 row, "Show in XR", voice "fly to") the card is framed too, the
   * way the briefing tour frames a building and its caption card: framing
   * only the building left the camera so close that the card, which floats
   * over the clouds, filled the view and was cut off at the top (#923).
   */
  function flyToBuilding(v, index) {
    var flyTo = root.CodeXRCommonRuntime?.flyCameraTo;
    var bounds = buildingWorldBounds(v, index);
    if (typeof flyTo !== 'function' || !bounds) { return null; }
    var card = v.cardIndex === index ? cardWorldBounds(v) : null;
    var framing = card
      ? { elevation: 0.62, margin: 1, minDistance: 1.8 }
      // A building among its neighbours: from higher up and farther back than
      // the default, so the street around it stays in the picture.
      : { elevation: 0.85, margin: 3.2, minDistance: 2.4 };
    if (card) {
      bounds = unionBounds({ minX: bounds.minX - 0.1, minY: bounds.minY, minZ: bounds.minZ - 0.1, maxX: bounds.maxX + 0.1, maxY: bounds.maxY, maxZ: bounds.maxZ + 0.1 }, card);
    }
    return flyTo(bounds, Object.assign({ label: v.files[index]?.path || '', reduced: !state.motion ? true : undefined }, framing));
  }

  /** The building under a raycaster intersection, or -1. */
  function fileFromIntersection(intersection) {
    if (!intersection?.object || intersection.object.name !== 'forecastBuildings') { return -1; }
    return Number.isInteger(intersection.instanceId) ? intersection.instanceId : -1;
  }

  function disposeTracked(owner) { common().disposeTracked(owner); }
