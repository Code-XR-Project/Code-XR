// == agentFlowRuntime.js | dependencyAgents (assembled per manifest.json; see COMPONENTS.md) ==
  // What the agents do on the stars of the dependencies view (#1548): the
  // props a UFO works with there, instead of the city's scaffolds and
  // beacons, and the names of the files around the one being looked at.
  // The UFOs themselves (flight, skins, trail, beam) are the city's.

  /** The UFO hovers right over its star, a sub-agent's a little lower: the constant height is the star's centre. */
  function starHoverY(v, fileIndex, actorIndex) {
    var layer = actorIndex ? 1 + ((actorIndex - 1) % 3) : 0;
    return placesOf(v).y[fileIndex] + STAR.hover - layer * UFO_LAYER_STEP * 0.6;
  }

  function starTorus(v, thickness) {
    return sharedGeometry(v, 'star-torus-' + thickness, function () {
      var geometry = new (three().TorusGeometry)(1, thickness, 6, 40);
      geometry.rotateX(Math.PI / 2);
      return geometry;
    });
  }

  /** Where a star is drawn now (it may be on its way up) and its size. */
  function starNow(v, index) {
    var sky = v.starSky;
    return { x: sky.drawn.x[index], y: sky.drawn.y[index], z: sky.drawn.z[index], r: Math.max(STAR.minRadius, sky.radius.to[index]) };
  }

  /** The props of one step on the stars; think and wait keep the city's signs. */
  function buildStarProps(v, worker, step) {
    if (step.kind === 'read') { buildStarScan(v, worker, step.files[0], COLORS.read, -1); }
    if (step.kind === 'write') {
      step.files.slice(0, 3).forEach(function (index) {
        if (step.deletes && step.deletes.indexOf(index) >= 0) { return; }
        buildStarScan(v, worker, index, v.cityState.files[index].created ? COLORS.created : COLORS.write, 1);
      });
    }
    if (step.kind === 'read' || step.kind === 'write') { buildFunctionOrbit(v, worker, step, step.files[0]); }
    if (step.kind === 'search') { step.files.slice(0, 24).forEach(function (index, order) { buildStarSight(v, worker, index, order); }); }
  }

  /** A ring that runs over the star: down while it is read, up while it is written. */
  function buildStarScan(v, worker, index, color, direction) {
    if (index === undefined) { return; }
    var T = three();
    var ring = new T.Mesh(starTorus(v, 0.09), glowMaterial(color, 0.95));
    var cycle = 1300 * effectPace();
    addProp(v, worker, ring, function (prop) {
      if (!v.starSky) { ring.visible = false; return; }
      var star = starNow(v, index);
      var k = state.motion ? easeInOutCubic((prop.age % cycle) / cycle) : 0.5;
      var along = (k * 2 - 1) * direction * 0.96;
      ring.position.set(star.x, star.y + along * star.r, star.z);
      ring.scale.setScalar(Math.sqrt(Math.max(0.01, 1 - along * along)) * star.r + 0.004);
      ring.material.opacity = state.motion ? 0.95 * Math.sin(Math.max(0.02, k) * Math.PI) : 0.95;
    });
  }

  /** A sight that closes on every file a search found, facing whoever looks. */
  function buildStarSight(v, worker, index, order) {
    var T = three();
    var geometry = sharedGeometry(v, 'star-sight', function () {
      var arcs = [];
      for (var i = 0; i < 4; i += 1) { arcs.push([i * Math.PI / 2 + 0.25, Math.PI / 2 - 0.5]); }
      var points = [];
      arcs.forEach(function (arc) {
        for (var s = 0; s < 8; s += 1) {
          var a = arc[0] + arc[1] * s / 8;
          var b = arc[0] + arc[1] * (s + 1) / 8;
          [[a, 0.86], [b, 0.86], [b, 1], [a, 0.86], [b, 1], [a, 1]].forEach(function (p) { points.push(Math.cos(p[0]) * p[1], Math.sin(p[0]) * p[1], 0); });
        }
      });
      var shape = new T.BufferGeometry();
      shape.setAttribute('position', new T.Float32BufferAttribute(points, 3));
      return shape;
    });
    var sight = new T.Mesh(geometry, glowMaterial(COLORS.search, 0.95));
    addProp(v, worker, sight, function (prop, dt, timeMs, camera) {
      if (!v.starSky) { sight.visible = false; return; }
      var star = starNow(v, index);
      var t = state.motion ? Math.max(0, Math.min(1, (prop.age - order * 60) / 420)) : 1;
      sight.position.set(star.x, star.y, star.z);
      sight.scale.setScalar((star.r * 1.9 + 0.012) * (1 + 1.6 * (1 - easeOutCubic(t))));
      sight.material.opacity = 0.95 * t;
      faceViewer(v, sight, camera);
      if (state.motion) { sight.rotateZ(timeMs / 2600); }
    });
  }

  /** Turns a flat mark of the table's group to the camera, up and down too. */
  function faceViewer(v, object, camera) {
    if (!camera?.getWorldPosition) { return; }
    // The group only stands on the table: it is not turned, so the camera's world orientation is its own.
    object.quaternion.copy(camera.getWorldQuaternion(v.faceQuaternion || (v.faceQuaternion = new (three().Quaternion)())));
  }

  var ORBIT = { cap: 28, bead: 0.0042, lit: 0.0072 };

  /** The functions of the file worked on, as beads round its star; the ones the step touches are lit. */
  function buildFunctionOrbit(v, worker, step, index) {
    var file = v.files[index];
    var states = v.cityState.files[index]?.floors || [];
    var standing = (file?.floors || []).map(function (floor, order) { return order; }).filter(function (order) { return !states[order] || states[order].visible !== false; });
    if (!standing.length) { return; }
    var T = three();
    var named = stepFloorsOf(step, index) || [];
    // All the touched ones, then the rest up to what fits.
    var shown = standing.filter(function (order) { return named.indexOf(order) >= 0; })
      .concat(standing.filter(function (order) { return named.indexOf(order) < 0; })).slice(0, ORBIT.cap).sort(function (a, b) { return a - b; });
    var group = new T.Group();
    var bead = sharedGeometry(v, 'star-bead', function () { return new T.IcosahedronGeometry(1, 1); });
    var idle = new T.MeshBasicMaterial({ color: '#94a3b8' });
    var bright = new T.MeshBasicMaterial({ color: mixHex(kindColor(step.kind, step.failed), '#ffffff', 0.35) });
    shown.forEach(function (order, at) {
      var on = named.indexOf(order) >= 0;
      var mesh = new T.Mesh(bead, on ? bright : idle);
      var angle = at / shown.length * Math.PI * 2;
      mesh.position.set(Math.cos(angle), 0, Math.sin(angle));
      mesh.userData.size = on ? ORBIT.lit : ORBIT.bead;
      group.add(mesh);
    });
    addProp(v, worker, group, function (prop) {
      if (!v.starSky) { group.visible = false; return; }
      var star = starNow(v, index);
      var reach = Math.max(star.r * 1.75, 0.03) + shown.length * 0.0006;
      var open = state.motion ? easeOutBack(Math.min(1, prop.age / 500)) : 1;
      group.position.set(star.x, star.y, star.z);
      group.rotation.set(0.32, state.motion ? prop.age / 2600 : 0, 0);
      group.scale.setScalar(Math.max(0.001, reach * open));
      group.children.forEach(function (mesh) { mesh.scale.setScalar(mesh.userData.size / Math.max(0.001, reach * open)); });
    });
  }

  // -- The names around the file being looked at ------------------------------------------

  var STAR_NAME = { perSide: 6, height: 0.034, wrap: 34 };

  /** The file whose surroundings are named: under the pointer, pinned, or the last agent's. */
  function namedFile(v, lit) {
    if (v.hoverFile >= 0) { return v.hoverFile; }
    if (v.pin && v.pin.file >= 0) { return v.pin.file; }
    var step = v.cityState.current;
    if (step?.target.type === 'file') { return step.target.primary; }
    var agents = Object.keys(lit);
    return agents.length ? Number(agents[0]) : -1;
  }

  /** The names to write: { file, color }, the biggest files of each side first. */
  function starNamesFor(v, sky, file) {
    if (file < 0) { return []; }
    var side = function (list, color) {
      return list.filter(function (index) { var f = v.cityState.files[index]; return f.visible && !f.deleted; })
        .sort(function (a, b) { return sky.graph.usedBy[b].length - sky.graph.usedBy[a].length || sky.places.r[b] - sky.places.r[a]; })
        .slice(0, STAR_NAME.perSide).map(function (index) { return { file: index, color: color }; });
    };
    var written = v.cityState.files[file].touches.writes > 0;
    var users = side(sky.graph.usedBy[file], DEPENDENCY_COLORS.usedBy);
    users.forEach(function (name) { if (written && !opened(v.cityState.files[name.file])) { name.color = DEPENDENCY_COLORS.unread; } });
    var seen = users.map(function (name) { return name.file; });
    return users.concat(side(sky.graph.uses[file], DEPENDENCY_COLORS.uses).filter(function (name) { return seen.indexOf(name.file) < 0; }));
  }

  function starNameSlot(v, slot) {
    v.starNames = v.starNames || [];
    if (!v.starNames[slot]) {
      var el = entity('a-entity', { visible: 'false', 'data-codexr-role': 'agent-flow star name' });
      var node = text('', '0 0 0.002', STAR_NAME.wrap * STAR_NAME.height * NAME_LETTER, '#ffffff', 'center', STAR_NAME.wrap);
      // A dark plate behind the letters: a name in front of a lit star would be lost otherwise.
      var plate = entity('a-entity', { material: 'shader: flat; color: #0b1220; opacity: 0.74; transparent: true; depthWrite: false' });
      el.appendChild(plate);
      el.appendChild(node);
      v.rootEl.appendChild(el);
      v.starNames[slot] = { el: el, text: node, plate: plate, file: -1 };
    }
    return v.starNames[slot];
  }

  function syncStarNames(v, sky, lit) {
    var names = starNamesFor(v, sky, namedFile(v, lit));
    names.forEach(function (name, slot) {
      var label = starNameSlot(v, slot);
      var value = compact(v.files[name.file].name, STAR_NAME.wrap - 2);
      setText(label.text, value, name.color);
      var width = Math.max(0.1, value.length * STAR_NAME.height * NAME_LETTER * 0.8);
      if (label.width !== width) {
        label.width = width;
        label.plate.setAttribute('geometry', 'primitive: plane; width: ' + round4(width + 0.02) + '; height: ' + round4(STAR_NAME.height * 1.25));
      }
      setNodeVisible(label.el, true);
      label.file = name.file;
      placeLabel(v, 'star-name:' + slot, label.el, {
        width: width + 0.02, height: STAR_NAME.height * 1.4, priority: LABEL_PRIORITY.starName
      }, { x: sky.places.x[name.file], y: sky.places.y[name.file] + sky.places.r[name.file] + 0.036, z: sky.places.z[name.file] });
    });
    (v.starNames || []).slice(names.length).forEach(function (label, i) { hideStarName(v, label, names.length + i); });
  }

  function hideStarName(v, label, slot) {
    if (label.file < 0) { return; }
    label.file = -1;
    setNodeVisible(label.el, false);
    forgetLabel(v, 'star-name:' + slot);
  }

  function hideStarNames(v) { (v.starNames || []).forEach(function (label, slot) { hideStarName(v, label, slot); }); }

  function removeStarNames(v) {
    hideStarNames(v);
    (v.starNames || []).forEach(function (label) { label.el.parentNode?.removeChild?.(label.el); });
    v.starNames = null;
  }

  function faceStarNames(v, camera) {
    (v.starNames || []).forEach(function (label) { if (label.file >= 0) { faceYaw(label.el, camera); } });
  }
