// == agentFlowRuntime.js | citySite (assembled per manifest.json; see COMPONENTS.md) ==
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
