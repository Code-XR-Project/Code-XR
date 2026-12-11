// == forecastRuntime.js | weather (assembled per manifest.json; see COMPONENTS.md) ==
  // The weather layer, in five draw calls plus one per storm bolt:
  //   clouds   one InstancedMesh of soft puffs (storm, rain, overcast cells)
  //   rain     one LineSegments whose positions are rewritten in place
  //   bolts    one ribbon mesh per storm, shown only while it flashes
  //   glints   one InstancedMesh of tiny stars over the calmest big roofs
  //   sun      one sprite halo in the far corner of the sky
  // Plus one PointLight that jumps to whichever storm is flashing (a fixed
  // light count: three never recompiles a shader for it). No allocation per
  // frame: every matrix, colour and vector is reused.

  var OVERCAST_CELLS = 8;
  var GLINTS = 14;

  function cellRadius(lot, kind) {
    var base = Math.sqrt(Math.max(1e-6, lot.w * lot.d)) * 0.95;
    var radius = Math.max(SKY.minRadius, Math.min(SKY.maxRadius, base));
    return kind === 'storm' ? radius * 1.3 : (kind === 'cloud' ? radius * 0.8 : radius);
  }

  /** Which files get which sky (pure; the harness and tests read it). */
  function weatherCells(files) {
    var cells = [];
    var rain = files.map(function (file, index) { return { file: file, index: index }; })
      .filter(function (entry) { return entry.file.weather === 'rain'; })
      .sort(function (a, b) { return a.file.rankChange - b.file.rankChange; })
      .slice(0, RAIN.maxCells);
    var overcast = files.map(function (file, index) { return { file: file, index: index }; })
      .filter(function (entry) { return entry.file.weather === 'cloud'; })
      .sort(function (a, b) { return a.file.rankChange - b.file.rankChange; })
      .slice(0, OVERCAST_CELLS);
    files.forEach(function (file, index) { if (file.weather === 'storm') { cells.push({ index: index, kind: 'storm' }); } });
    rain.forEach(function (entry) { cells.push({ index: entry.index, kind: 'rain' }); });
    overcast.forEach(function (entry) { cells.push({ index: entry.index, kind: 'cloud' }); });
    return cells;
  }

  /** The calm, big buildings that catch the sun. */
  function glintIndexes(v) {
    return v.files.map(function (file, index) { return { file: file, index: index }; })
      .filter(function (entry) { return entry.file.weather === 'clear'; })
      .sort(function (a, b) { return (v.heights[b.index] - v.heights[a.index]) || (a.index - b.index); })
      .slice(0, GLINTS)
      .map(function (entry) { return entry.index; });
  }

  function boltGeometry(T, from, to, random) {
    // A jagged path down from the cloud, drawn as two crossed ribbons so it
    // reads from any side; one short branch.
    var points = [];
    var segments = 7;
    for (var s = 0; s <= segments; s += 1) {
      var t = s / segments;
      var jitter = s === 0 || s === segments ? 0 : (random() - 0.5) * 0.06;
      points.push([from.x + (to.x - from.x) * t + jitter, from.y + (to.y - from.y) * t, from.z + (to.z - from.z) * t + (random() - 0.5) * 0.02]);
    }
    var branchStart = points[3];
    var branch = [branchStart, [branchStart[0] + 0.05, branchStart[1] - 0.07, branchStart[2]], [branchStart[0] + 0.07, branchStart[1] - 0.12, branchStart[2]]];
    var positions = [];
    function ribbon(path, width) {
      for (var i = 0; i < path.length - 1; i += 1) {
        var a = path[i];
        var b = path[i + 1];
        [[width, 0], [0, width]].forEach(function (offset) {
          var ox = offset[0] / 2;
          var oz = offset[1] / 2;
          positions.push(
            a[0] - ox, a[1], a[2] - oz, a[0] + ox, a[1], a[2] + oz, b[0] + ox, b[1], b[2] + oz,
            a[0] - ox, a[1], a[2] - oz, b[0] + ox, b[1], b[2] + oz, b[0] - ox, b[1], b[2] - oz
          );
        });
      }
    }
    ribbon(points, 0.024);
    ribbon(branch, 0.013);
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    return geometry;
  }

  function sunTexture(T) {
    var canvas = doc().createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    var context = canvas.getContext?.('2d');
    if (!context) { return null; }
    var gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(255, 244, 214, 1)');
    gradient.addColorStop(0.18, 'rgba(253, 224, 138, 0.95)');
    gradient.addColorStop(0.42, 'rgba(251, 191, 36, 0.28)');
    gradient.addColorStop(1, 'rgba(251, 191, 36, 0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 128, 128);
    var texture = new T.CanvasTexture(canvas);
    return texture;
  }

  function buildWeather(v) {
    var T = three();
    var random = seededRandom(hashString(v.dataset.history?.head || v.dataset.rootName || 'forecast'));
    var cells = weatherCells(v.files).map(function (cell) {
      var lot = v.lots[cell.index];
      var radius = cellRadius(lot, cell.kind);
      var floor = cell.kind === 'storm' ? SKY.stormY : (cell.kind === 'rain' ? SKY.rainY : SKY.cloudY);
      return Object.assign(cell, {
        x: lot.x,
        z: lot.z,
        y: Math.max(floor, v.tops[cell.index] + radius + 0.12),
        radius: radius,
        seed: random() * Math.PI * 2,
        puffStart: 0,
        puffCount: cell.kind === 'storm' ? SKY.puffs + 1 : (cell.kind === 'rain' ? SKY.puffs : 3),
        nextFlash: cell.kind === 'storm' ? 400 + random() * 2600 : Infinity,
        flashUntil: 0,
        bolt: null
      });
    });
    var weather = { cells: cells, puffs: [], drops: 0, flashes: 0, lastFlashIndex: -1 };
    v.weather = weather;

    // Clouds.
    var puffTotal = cells.reduce(function (sum, cell) { return sum + cell.puffCount; }, 0);
    var puffGeometry = trackResource(v, new T.IcosahedronGeometry(1, 2));
    var cloudMaterial = trackResource(v, new T.MeshStandardMaterial({ roughness: 1, metalness: 0, transparent: true, opacity: 0.93, depthWrite: true }));
    var clouds = new T.InstancedMesh(puffGeometry, cloudMaterial, Math.max(1, puffTotal));
    clouds.count = puffTotal;
    clouds.name = 'forecastClouds';
    var offset = 0;
    cells.forEach(function (cell) {
      cell.puffStart = offset;
      for (var p = 0; p < cell.puffCount; p += 1) {
        var angle = (p / cell.puffCount) * Math.PI * 2 + random();
        var spread = p === 0 ? 0 : cell.radius * (0.45 + random() * 0.35);
        weather.puffs.push({
          cell: cell,
          dx: Math.cos(angle) * spread,
          dy: (p === 0 ? 0.25 : random() * 0.3) * cell.radius,
          dz: Math.sin(angle) * spread * 0.7,
          scale: cell.radius * (p === 0 ? 0.85 : 0.5 + random() * 0.3)
        });
        offset += 1;
      }
    });
    v.clouds = clouds;
    v.group.add(clouds);
    paintClouds(v, 0);
    placeClouds(v, 0);

    // Rain under rain and storm cells.
    var dropCells = cells.filter(function (cell) { return cell.kind !== 'cloud'; });
    var drops = [];
    dropCells.forEach(function (cell) {
      var count = cell.kind === 'storm' ? RAIN.stormDrops : RAIN.dropsPerCell;
      for (var d = 0; d < count; d += 1) {
        var r = Math.sqrt(random()) * cell.radius * 0.85;
        var a = random() * Math.PI * 2;
        drops.push({ cell: cell, dx: Math.cos(a) * r, dz: Math.sin(a) * r * 0.75, phase: random() });
      }
    });
    weather.dropList = drops;
    weather.drops = drops.length;
    var rainPositions = new Float32Array(Math.max(1, drops.length) * 6);
    var rainGeometry = trackResource(v, new T.BufferGeometry());
    var rainAttribute = new T.BufferAttribute(rainPositions, 3);
    rainAttribute.setUsage?.(T.DynamicDrawUsage);
    rainGeometry.setAttribute('position', rainAttribute);
    var rainMaterial = trackResource(v, new T.LineBasicMaterial({ color: COLORS.rain, transparent: true, opacity: 0.8, depthWrite: false }));
    var rain = new T.LineSegments(rainGeometry, rainMaterial);
    rain.frustumCulled = false;
    rain.name = 'forecastRain';
    v.rain = rain;
    v.rainPositions = rainPositions;
    v.group.add(rain);
    placeRain(v, 370);

    // Lightning: one ribbon per storm, hidden between flashes.
    cells.filter(function (cell) { return cell.kind === 'storm'; }).forEach(function (cell) {
      var geometry = trackResource(v, boltGeometry(T, { x: cell.x, y: cell.y - cell.radius * 0.35, z: cell.z }, { x: cell.x + (random() - 0.5) * 0.03, y: v.tops[cell.index] + 0.004, z: cell.z }, random));
      var material = trackResource(v, new T.MeshBasicMaterial({ color: COLORS.bolt, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }));
      var mesh = new T.Mesh(geometry, material);
      mesh.visible = false;
      mesh.name = 'forecastBolt';
      cell.bolt = mesh;
      v.group.add(mesh);
    });
    v.flashLight = new T.PointLight('#c7d2fe', 0, 2.4, 2);
    v.group.add(v.flashLight);

    // Glints on the calmest big roofs, and the sun they answer to.
    var glints = glintIndexes(v);
    var glintGeometry = trackResource(v, new T.OctahedronGeometry(1, 0));
    var glintMaterial = trackResource(v, new T.MeshBasicMaterial({ color: COLORS.glint, transparent: true, opacity: 0.95, blending: T.AdditiveBlending, depthWrite: false }));
    var glintMesh = new T.InstancedMesh(glintGeometry, glintMaterial, Math.max(1, glints.length));
    glintMesh.count = glints.length;
    glintMesh.name = 'forecastGlints';
    weather.glints = glints.map(function (index) { return { index: index, phase: random() * Math.PI * 2 }; });
    v.glints = glintMesh;
    v.group.add(glintMesh);
    placeGlints(v, 0);

    var texture = sunTexture(T);
    if (texture) {
      trackResource(v, texture);
      var sunMaterial = trackResource(v, new T.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, blending: T.AdditiveBlending }));
      var sun = new T.Sprite(sunMaterial);
      sun.position.set(CITY.width / 2 + 0.25, 1.18, -CITY.depth / 2 - 0.25);
      sun.scale.set(0.75, 0.75, 1);
      sun.name = 'forecastSun';
      v.sun = sun;
      v.group.add(sun);
    }
  }

  function paintClouds(v, flashMix) {
    var clouds = v.clouds;
    if (!clouds) { return; }
    v.weather.cells.forEach(function (cell) {
      var base = cell.kind === 'storm' ? COLORS.stormCloud : (cell.kind === 'rain' ? COLORS.rainCloud : COLORS.overcast);
      var mix = cell.kind === 'storm' && cell.flashing ? flashMix : 0;
      var hex = mix > 0 ? mixHex(base, COLORS.stormFlash, mix) : base;
      for (var p = 0; p < cell.puffCount; p += 1) {
        // Puffs higher in the cloud are lighter: it reads as volume.
        var shade = v.weather.puffs[cell.puffStart + p].dy / Math.max(1e-6, cell.radius * 0.3);
        clouds.setColorAt(cell.puffStart + p, v.color.set(mixHex(hex, '#ffffff', 0.08 * shade)));
      }
    });
    if (clouds.instanceColor) { clouds.instanceColor.needsUpdate = true; }
  }

  function placeClouds(v, timeMs) {
    var t = timeMs / 1000;
    v.weather.puffs.forEach(function (puff, i) {
      var cell = puff.cell;
      var bob = state.motion ? Math.sin(t * 0.55 + cell.seed) * 0.008 : 0;
      var drift = state.motion ? Math.sin(t * 0.21 + cell.seed * 2) * 0.01 : 0;
      v.matrix.makeScale(puff.scale, puff.scale * 0.62, puff.scale * 0.8);
      v.matrix.setPosition(cell.x + puff.dx + drift, cell.y + puff.dy + bob, cell.z + puff.dz);
      v.clouds.setMatrixAt(i, v.matrix);
    });
    v.clouds.instanceMatrix.needsUpdate = true;
  }

  function placeRain(v, timeMs) {
    var positions = v.rainPositions;
    var list = v.weather.dropList;
    var t = timeMs / 1000;
    for (var i = 0; i < list.length; i += 1) {
      var drop = list[i];
      var cell = drop.cell;
      var top = cell.y - cell.radius * 0.3;
      var bottom = v.tops[cell.index] + 0.004;
      var span = Math.max(0.05, top - bottom);
      var fall = ((drop.phase + t * RAIN.speed / span) % 1) * span;
      var y = top - fall;
      var o = i * 6;
      positions[o] = cell.x + drop.dx;
      positions[o + 1] = y;
      positions[o + 2] = cell.z + drop.dz;
      positions[o + 3] = cell.x + drop.dx - 0.006;
      positions[o + 4] = Math.max(bottom, y - RAIN.length);
      positions[o + 5] = cell.z + drop.dz;
    }
    v.rain.geometry.attributes.position.needsUpdate = true;
  }

  function placeGlints(v, timeMs) {
    var t = timeMs / 1000;
    v.weather.glints.forEach(function (glint, i) {
      var top = buildingTop(v, glint.index);
      var twinkle = state.motion ? Math.max(0, Math.sin(t * 2.2 + glint.phase)) : 0.7;
      var size = 0.006 + 0.012 * twinkle;
      v.matrix.makeRotationY(t * 0.8 + glint.phase);
      v.matrix.scale(v.vector.set(size, size * 1.8, size));
      v.matrix.setPosition(top.x, top.y + 0.03, top.z);
      v.glints.setMatrixAt(i, v.matrix);
    });
    v.glints.instanceMatrix.needsUpdate = true;
  }

  /** Lightning: each storm flashes at its own irregular pace; reduced motion keeps a steady, dim bolt. */
  function tickLightning(v, timeMs) {
    var weather = v.weather;
    var light = v.flashLight;
    var strongest = 0;
    var repaint = false;
    weather.cells.forEach(function (cell) {
      if (cell.kind !== 'storm' || !cell.bolt) { return; }
      if (!state.motion) {
        cell.bolt.visible = true;
        cell.bolt.material.opacity = 0.55;
        if (cell.flashing) { cell.flashing = false; repaint = true; }
        return;
      }
      if (timeMs >= cell.nextFlash) {
        cell.flashUntil = timeMs + LIGHTNING.flashMs;
        cell.flashStart = timeMs;
        var gap = LIGHTNING.minGapMs + ((Math.sin(cell.seed * 1000 + timeMs) + 1) / 2) * (LIGHTNING.maxGapMs - LIGHTNING.minGapMs);
        cell.nextFlash = timeMs + gap;
        weather.flashes += 1;
        weather.lastFlashIndex = cell.index;
      }
      var flashing = timeMs < cell.flashUntil;
      if (flashing) {
        // Two strokes: a bright one, a dip, a second one.
        var k = (timeMs - cell.flashStart) / LIGHTNING.flashMs;
        var intensity = k < 0.35 ? 1 : (k < 0.5 ? 0.25 : 0.85 * (1 - k) / 0.5);
        cell.bolt.visible = true;
        cell.bolt.material.opacity = intensity;
        if (intensity > strongest) {
          strongest = intensity;
          light.position.set(cell.x, cell.y - cell.radius * 0.5, cell.z);
        }
      } else if (cell.bolt.visible) {
        cell.bolt.visible = false;
      }
      if (flashing !== !!cell.flashing) { cell.flashing = flashing; repaint = true; }
    });
    light.intensity = strongest * 2.6;
    if (repaint || strongest > 0) { paintClouds(v, Math.min(1, strongest * 0.75)); }
  }

  function tickWeather(v, timeMs) {
    if (!v?.weather) { return; }
    if (state.motion) {
      placeClouds(v, timeMs);
      placeRain(v, timeMs);
      placeGlints(v, timeMs);
    }
    tickLightning(v, timeMs);
  }

  /** Re-applies the static pose when motion is turned off (reduced motion). */
  function settleWeather(v) {
    if (!v?.weather) { return; }
    placeClouds(v, 0);
    placeRain(v, 370);
    placeGlints(v, 0);
    tickLightning(v, 0);
  }

  function weatherSnapshot(v) {
    if (!v?.weather) { return null; }
    var counts = { storm: 0, rain: 0, cloud: 0 };
    v.weather.cells.forEach(function (cell) { counts[cell.kind] += 1; });
    return {
      cells: counts,
      puffs: v.weather.puffs.length,
      drops: v.weather.drops,
      bolts: v.weather.cells.filter(function (cell) { return !!cell.bolt; }).length,
      flashes: v.weather.flashes,
      glints: v.weather.glints.length,
      sun: !!v.sun
    };
  }
