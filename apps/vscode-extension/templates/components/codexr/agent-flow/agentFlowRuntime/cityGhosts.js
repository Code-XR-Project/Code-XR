// == agentFlowRuntime.js | cityGhosts (assembled per manifest.json; see COMPONENTS.md) ==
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
