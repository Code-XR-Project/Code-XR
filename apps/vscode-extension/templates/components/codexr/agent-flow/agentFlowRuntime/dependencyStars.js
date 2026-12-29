// == agentFlowRuntime.js | dependencyStars (assembled per manifest.json; see COMPONENTS.md) ==
  // The meshes of the dependencies view (#1548): one star per file, one spike
  // per dependency (wide at the file that uses, thin at the one used: which
  // way it goes is read without an arrow), the lots left on the ground where
  // the buildings were, and the rings that mark a file. All instanced: the
  // number of draw calls does not grow with the project.
  //
  // What is drawn eases toward what the playhead says (setStarTarget,
  // setLinkTarget); nothing is written once everything has arrived.

  var STAR_SKY = {
    morphMs: 1300,
    easeMs: 260,
    // More dependencies than this are not drawn: the busiest files keep theirs.
    linkCap: 12000,
    linkWidth: 0.0021,
    ringCap: 96,
    lotHeight: 0.0022
  };

  /** Additive light that fades toward the rim, so that a star glows without a texture. */
  function patchStarMaterial(material) {
    material.onBeforeCompile = function (shader) {
      shader.vertexShader = 'attribute float codexrGlow;\nvarying float vCxGlow;\n'
        + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vCxGlow = codexrGlow;');
      shader.fragmentShader = 'varying float vCxGlow;\n'
        + shader.fragmentShader.replace('#include <emissivemap_fragment>', [
          '#include <emissivemap_fragment>',
          '  float cxRim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 2.0);',
          '  totalEmissiveRadiance += diffuseColor.rgb * (0.12 + 0.55 * vCxGlow) + vec3(0.4 * cxRim * vCxGlow);'
        ].join('\n'));
    };
    material.customProgramCacheKey = function () { return 'codexr-star'; };
    return material;
  }

  /** The halo round a star: bright at its edge, nothing outside. */
  function patchHaloMaterial(material) {
    material.onBeforeCompile = function (shader) {
      shader.vertexShader = 'varying vec3 vCxNormal;\nvarying vec3 vCxView;\n'
        + shader.vertexShader.replace('#include <project_vertex>', [
          '#include <project_vertex>',
          '  vCxNormal = normalize(normalMatrix * mat3(instanceMatrix) * normal);',
          '  vCxView = normalize(-mvPosition.xyz);'
        ].join('\n'));
      shader.fragmentShader = 'varying vec3 vCxNormal;\nvarying vec3 vCxView;\n'
        + shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb *= 0.5 * pow(max(0.0, dot(normalize(vCxNormal), normalize(vCxView))), 3.0);');
    };
    material.customProgramCacheKey = function () { return 'codexr-star-halo'; };
    return material;
  }

  /** Light running along a dependency that is telling something: codexrFlow is its speed and direction, 0 for none. */
  function patchLinkMaterial(material, clock) {
    material.onBeforeCompile = function (shader) {
      shader.uniforms.codexrTime = clock;
      shader.vertexShader = 'attribute float codexrFlow;\nvarying float vCxFlow;\nvarying vec2 vCxAlong;\n'
        + shader.vertexShader.replace('#include <begin_vertex>', [
          '#include <begin_vertex>',
          '  vCxFlow = codexrFlow;',
          '  vCxAlong = vec2(position.y, length(instanceMatrix[1].xyz));'
        ].join('\n'));
      shader.fragmentShader = 'uniform float codexrTime;\nvarying float vCxFlow;\nvarying vec2 vCxAlong;\n'
        + shader.fragmentShader.replace('#include <color_fragment>', [
          '#include <color_fragment>',
          '  if (abs(vCxFlow) > 0.01) {',
          // One packet every 34 cm whatever the length, with a tail behind it.
          '    float cxPhase = fract(vCxAlong.x * vCxAlong.y / 0.34 * sign(vCxFlow) - codexrTime * 0.9);',
          '    diffuseColor.rgb *= 0.6 + abs(vCxFlow) * 1.2 * pow(cxPhase, 6.0);',
          '  }'
        ].join('\n'));
    };
    material.customProgramCacheKey = function () { return 'codexr-star-link'; };
    return material;
  }

  function additive(options) {
    return Object.assign({ color: '#ffffff', transparent: true, depthWrite: false, blending: three().AdditiveBlending }, options);
  }

  /** One attribute per instance, on a geometry of its own. */
  function instanceFloats(T, geometry, name, count) {
    var attribute = new T.InstancedBufferAttribute(new Float32Array(count), 1);
    attribute.setUsage?.(T.DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
    return attribute;
  }

  function instancedOf(sky, name, geometry, material, count) {
    var T = three();
    var mesh = new T.InstancedMesh(track(sky, geometry), track(sky, material), Math.max(1, count));
    mesh.name = name;
    mesh.instanceMatrix.setUsage?.(T.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.userData.codexrLabelIgnore = true;
    for (var i = 0; i < Math.max(1, count); i += 1) { mesh.setMatrixAt(i, sky.nowhere); mesh.setColorAt(i, sky.color.set('#000000')); }
    // Nothing but the stars answers to the pointer.
    mesh.raycast = function () {};
    return mesh;
  }

  /** The dependencies that are drawn: all, or the ones of the most used files when there are too many. */
  function drawnPairs(graph) {
    if (graph.pairs.length <= STAR_SKY.linkCap) { return graph.pairs; }
    return graph.pairs.slice().sort(function (a, b) { return graph.usedBy[b[1]].length - graph.usedBy[a[1]].length; }).slice(0, STAR_SKY.linkCap);
  }

  /** Muted colour of a file's branch of the tree, as its district has; its lot is the same hue, darker. */
  function branchColours(files, tree) {
    return files.map(function (file) {
      var home = null;
      (tree || []).forEach(function (node) {
        if ((file.dir === node.path || inFolder(file.dir || '', node.path)) && (!home || node.path.length > home.path.length)) { home = node; }
      });
      return home
        ? { star: oklchHex(0.62, 0.075, home.hue), lot: oklchHex(0.42, 0.05, home.hue) }
        : { star: '#8a97ab', lot: '#475569' };
    });
  }

  function linkGeometry(T) {
    // Along +y from the file that uses (0) to the used one (1); three sides are enough for a hair.
    var geometry = new T.CylinderGeometry(0.28, 1, 1, 5, 1, true);
    geometry.translate(0, 0.5, 0);
    return geometry;
  }

  function buildStarSky(v, graph) {
    var T = three();
    var count = v.files.length;
    var pairs = drawnPairs(graph);
    graph.pairs = pairs;
    var sky = {
      graph: graph, places: starPlaces(v.files, graph, v.baseY), colours: branchColours(v.files, v.city.state.districtTree),
      disposables: [], group: new T.Group(), matrix: new T.Matrix4(), color: new T.Color(), nowhere: new T.Matrix4().makeScale(0.00001, 0.00001, 0.00001),
      quaternion: new T.Quaternion(), up: new T.Vector3(0, 1, 0), direction: new T.Vector3(), position: new T.Vector3(), scale: new T.Vector3(),
      clock: { value: 0 }, mix: 0, mixTo: 1, settled: false,
      // By file: where it is drawn now, and what it eases to.
      drawn: { x: new Float32Array(count), y: new Float32Array(count), z: new Float32Array(count) },
      radius: easedFloats(count, 1), glow: easedFloats(count, 1), tint: easedFloats(count, 3), lotTint: easedFloats(count, 3),
      linkTint: easedFloats(pairs.length, 3), linkWidth: easedFloats(pairs.length, 1), flows: new Float32Array(pairs.length),
      rings: [], keys: ''
    };
    sky.group.name = 'agentFlowStarSky';
    var detail = count > 900 ? 1 : (count > 300 ? 2 : 3);
    var starGeometry = new T.IcosahedronGeometry(1, detail);
    sky.glowAttribute = instanceFloats(T, starGeometry, 'codexrGlow', Math.max(1, count));
    sky.stars = instancedOf(sky, 'agentFlowStarBodies', starGeometry, patchStarMaterial(new T.MeshStandardMaterial({ color: '#ffffff', roughness: 0.45, metalness: 0.1 })), count);
    sky.halos = instancedOf(sky, 'agentFlowStarHalos', new T.IcosahedronGeometry(1, 2), patchHaloMaterial(new T.MeshBasicMaterial(additive())), count);
    sky.lots = instancedOf(sky, 'agentFlowLots', new T.BoxGeometry(1, 1, 1), new T.MeshBasicMaterial({ color: '#ffffff' }), count);
    var links = linkGeometry(T);
    sky.flowAttribute = instanceFloats(T, links, 'codexrFlow', Math.max(1, pairs.length));
    sky.links = instancedOf(sky, 'agentFlowLinks', links, patchLinkMaterial(new T.MeshBasicMaterial(additive({ side: T.DoubleSide, forceSinglePass: true })), sky.clock), pairs.length);
    sky.links.count = pairs.length;
    var ring = new T.TorusGeometry(1, 0.055, 6, 40);
    ring.rotateX(Math.PI / 2);
    sky.ringMesh = instancedOf(sky, 'agentFlowStarRings', ring, new T.MeshBasicMaterial({ color: '#ffffff' }), STAR_SKY.ringCap);
    sky.ringMesh.count = 0;
    sky.group.add(sky.lots, sky.links, sky.halos, sky.stars, sky.ringMesh);
    v.group.add(sky.group);
    buildStarTargets(v, sky);
    return sky;
  }

  /** What the pointer meets: a ball a little wider than the star, since a small one is hard to hold a ray on. */
  function buildStarTargets(v, sky) {
    var T = three();
    var hits = new T.InstancedMesh(track(sky, new T.IcosahedronGeometry(1, 1)), track(sky, new T.MeshBasicMaterial({ visible: false })), Math.max(1, v.files.length));
    hits.name = 'agentFlowStars';
    hits.userData.codexrLabelIgnore = true;
    for (var i = 0; i < v.files.length; i += 1) { hits.setMatrixAt(i, sky.nowhere); }
    sky.hits = hits;
    v.buildingsEl.setObject3D('stars', hits);
  }

  function disposeStarSky(v, sky) {
    v.group.remove(sky.group);
    v.buildingsEl?.removeObject3D?.('stars');
    [sky.stars, sky.halos, sky.lots, sky.links, sky.ringMesh, sky.hits].forEach(function (mesh) { mesh.dispose?.(); });
    disposeTracked(sky);
  }

  // -- Values that ease ------------------------------------------------------------

  function easedFloats(count, size) {
    return { now: new Float32Array(count * size), to: new Float32Array(count * size), moving: false, size: size };
  }

  function setEased(values, at, value) {
    if (Math.abs(values.to[at] - value) < 1e-6) { return; }
    values.to[at] = value;
    values.moving = true;
  }

  function setEasedColour(sky, values, index, hex, strength) {
    sky.color.set(hex);
    setEased(values, index * 3, sky.color.r * strength);
    setEased(values, index * 3 + 1, sky.color.g * strength);
    setEased(values, index * 3 + 2, sky.color.b * strength);
  }

  /** Moves every value part of its way; true while (or just as) something changed. */
  function stepEased(values, share) {
    if (!values.moving) { return false; }
    var left = false;
    for (var i = 0; i < values.now.length; i += 1) {
      var gap = values.to[i] - values.now[i];
      if (gap === 0) { continue; }
      if (share >= 1 || Math.abs(gap) < 0.0004) { values.now[i] = values.to[i]; } else { values.now[i] += gap * share; left = true; }
    }
    values.moving = left;
    return true;
  }

  // -- Writing the instances -------------------------------------------------------

  /** Lower stars leave first, so the picture is built from what the rest stands on. */
  function riseOf(sky, index) {
    var level = sky.graph.level[index];
    var share = level < 0 || !sky.graph.top ? 0 : level / sky.graph.top;
    return easeInOutCubic(Math.max(0, Math.min(1, sky.mix * 1.5 - 0.5 * share)));
  }

  function writeStarPositions(v, sky) {
    var places = sky.places;
    v.files.forEach(function (file, index) {
      var rise = riseOf(sky, index);
      var from = v.baseY[index] + (v.heights[index] || 0);
      sky.drawn.x[index] = places.x[index];
      sky.drawn.y[index] = from + (places.y[index] - from) * rise;
      sky.drawn.z[index] = places.z[index];
    });
  }

  function writeStars(v, sky) {
    var grown = Math.min(1, sky.mix * 3);
    v.files.forEach(function (file, index) {
      var radius = Math.max(0.00001, sky.radius.now[index] * grown);
      var glow = sky.glow.now[index];
      var x = sky.drawn.x[index];
      var y = sky.drawn.y[index];
      var z = sky.drawn.z[index];
      sky.matrix.makeScale(radius, radius, radius).setPosition(x, y, z);
      sky.stars.setMatrixAt(index, sky.matrix);
      var reach = Math.max(radius * 1.45, STAR.minRadius * 1.6);
      if (radius < 0.0005) { reach = radius; }
      sky.matrix.makeScale(reach, reach, reach).setPosition(x, y, z);
      sky.hits.setMatrixAt(index, sky.matrix);
      var halo = glow > 0.05 && radius > 0.0005 ? radius * (1.35 + glow * 0.95) + 0.006 : 0.00001;
      sky.matrix.makeScale(halo, halo, halo).setPosition(x, y, z);
      sky.halos.setMatrixAt(index, sky.matrix);
      var r = sky.tint.now[index * 3];
      var g = sky.tint.now[index * 3 + 1];
      var b = sky.tint.now[index * 3 + 2];
      sky.stars.setColorAt(index, sky.color.setRGB(r, g, b));
      sky.halos.setColorAt(index, sky.color.setRGB(r * glow, g * glow, b * glow));
      sky.glowAttribute.array[index] = glow;
    });
    sky.glowAttribute.needsUpdate = true;
    [sky.stars, sky.halos, sky.hits].forEach(touched);
    sky.hits.boundingSphere = null;
    sky.hits.boundingBox = null;
  }

  function writeLots(v, sky) {
    v.files.forEach(function (file, index) {
      var there = v.cityState ? v.cityState.files[index].visible : true;
      var size = there ? FOOTPRINT_FILL : 0.00001;
      sky.matrix.makeScale(file.w * size, STAR_SKY.lotHeight, file.d * size).setPosition(file.x, v.baseY[index] + STAR_SKY.lotHeight / 2, file.z);
      sky.lots.setMatrixAt(index, sky.matrix);
      sky.lots.setColorAt(index, sky.color.setRGB(sky.lotTint.now[index * 3], sky.lotTint.now[index * 3 + 1], sky.lotTint.now[index * 3 + 2]));
    });
    touched(sky.lots);
  }

  /** From the skin of the star that uses to the skin of the used one. */
  function writeLinks(sky) {
    var at = sky.drawn;
    var shown = sky.mix * sky.mix;
    sky.graph.pairs.forEach(function (pair, index) {
      var width = sky.linkWidth.now[index] * STAR_SKY.linkWidth;
      sky.direction.set(at.x[pair[1]] - at.x[pair[0]], at.y[pair[1]] - at.y[pair[0]], at.z[pair[1]] - at.z[pair[0]]);
      var full = sky.direction.length();
      var start = sky.radius.now[pair[0]];
      var length = full - start - sky.radius.now[pair[1]];
      if (width < 0.00002 || length <= 0.0005) {
        sky.links.setMatrixAt(index, sky.nowhere);
      } else {
        sky.direction.divideScalar(full);
        sky.quaternion.setFromUnitVectors(sky.up, sky.direction);
        sky.position.set(at.x[pair[0]] + sky.direction.x * start, at.y[pair[0]] + sky.direction.y * start, at.z[pair[0]] + sky.direction.z * start);
        sky.links.setMatrixAt(index, sky.matrix.compose(sky.position, sky.quaternion, sky.scale.set(width, length, width)));
      }
      sky.links.setColorAt(index, sky.color.setRGB(sky.linkTint.now[index * 3] * shown, sky.linkTint.now[index * 3 + 1] * shown, sky.linkTint.now[index * 3 + 2] * shown));
      sky.flowAttribute.array[index] = sky.flows[index];
    });
    sky.flowAttribute.needsUpdate = true;
    touched(sky.links);
  }

  function touched(mesh) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) { mesh.instanceColor.needsUpdate = true; }
  }

  /** The rings round marked files: { file, color, size, tilt }, turning slowly. */
  function writeRings(sky, timeMs) {
    var turn = state.motion ? timeMs / 1400 : 0.6;
    var used = 0;
    sky.rings.forEach(function (ring) {
      var radius = sky.radius.now[ring.file];
      if (used >= STAR_SKY.ringCap || radius < 0.0005) { return; }
      var beat = state.motion && ring.beat ? 1 + 0.08 * Math.sin(timeMs / 240 + ring.file) : 1;
      var size = (radius * ring.size + 0.008) * beat;
      sky.quaternion.set(Math.sin(ring.tilt / 2) * Math.cos(turn), 0, Math.sin(ring.tilt / 2) * Math.sin(turn), Math.cos(ring.tilt / 2));
      sky.position.set(sky.drawn.x[ring.file], sky.drawn.y[ring.file], sky.drawn.z[ring.file]);
      sky.ringMesh.setMatrixAt(used, sky.matrix.compose(sky.position, sky.quaternion, sky.scale.set(size, size, size)));
      sky.ringMesh.setColorAt(used, sky.color.set(ring.color));
      used += 1;
    });
    sky.ringMesh.count = used;
    touched(sky.ringMesh);
  }

  /** One frame of the sky. Returns true while the files are changing place. */
  function tickStarSky(v, sky, dt, timeMs) {
    var share = state.motion ? 1 - Math.exp(-dt / STAR_SKY.easeMs * 2.4) : 1;
    var morphing = sky.mix !== sky.mixTo;
    if (morphing) {
      var step = state.motion ? dt / STAR_SKY.morphMs : 1;
      sky.mix = sky.mix < sky.mixTo ? Math.min(sky.mixTo, sky.mix + step) : Math.max(sky.mixTo, sky.mix - step);
    }
    var first = !sky.settled;
    var sized = stepEased(sky.radius, share);
    var painted = [stepEased(sky.glow, share), stepEased(sky.tint, share)].some(Boolean);
    var linked = [stepEased(sky.linkTint, share), stepEased(sky.linkWidth, share)].some(Boolean) || sky.flowsDirty;
    var lots = stepEased(sky.lotTint, share);
    if (morphing || first) { writeStarPositions(v, sky); }
    if (morphing || first || sized || painted) { writeStars(v, sky); }
    if (morphing || first || sized || linked) { writeLinks(sky); sky.flowsDirty = false; }
    if (first || lots) { writeLots(v, sky); }
    if (sky.rings.length || sky.ringMesh.count) { writeRings(sky, timeMs); }
    sky.settled = true;
    if (state.motion) { sky.clock.value = (sky.clock.value + dt / 1000) % 1000; }
    return morphing;
  }
