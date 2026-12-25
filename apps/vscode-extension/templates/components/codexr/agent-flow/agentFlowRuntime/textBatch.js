// == agentFlowRuntime.js | textBatch (assembled per manifest.json; see COMPONENTS.md) ==
  // Draws every A-Frame text under a container as ONE mesh (#473).
  //
  // Each <a-text> is its own transparent mesh: one draw call and one entry in
  // the per-frame transparency sort apiece. The controller panel and the
  // timeline lectern alone carried ~75 of them. The `codexr-text-batch`
  // component leaves every text component in charge of its own layout (value,
  // width, wrap, align, font) and only takes over the drawing: it copies the
  // laid-out glyph quads of the visible texts, already placed in the
  // container's space, into one geometry with the colour and opacity of each
  // text per vertex, drawn with the same MSDF shader A-Frame uses. The
  // originals stay in the scene, hidden, so the batch is rebuilt from them
  // whenever one changes (checked a few times a second, without allocating).
  //
  // Texts with a different font texture, side or alpha test than the first
  // one are left to draw themselves: one batch shares one material.

  var TEXT_BATCH_COMPONENT = 'codexr-text-batch';
  var TEXT_BATCH_CHECK_MS = 100;

  var TEXT_BATCH_VERTEX = [
    '#include <common>',
    '#include <fog_pars_vertex>',
    '#include <logdepthbuf_pars_vertex>',
    'attribute vec4 textColor;',
    'out vec2 vUV;',
    'out vec4 vTextColor;',
    'void main(void) {',
    '  vUV = uv;',
    '  vTextColor = textColor;',
    '  #include <begin_vertex>',
    '  #include <project_vertex>',
    '  #include <logdepthbuf_vertex>',
    '  #include <fog_vertex>',
    '}'
  ].join('\n');

  // Fallback: A-Frame 1.7's msdf fragment shader, with the colour and opacity
  // per vertex. The batch normally derives its shader from the texts' own
  // (batchFragmentFor), because a page may register its own msdf shader:
  // BabiaXR does, with a sharper edge, and drawing its texts with A-Frame's
  // showed every glyph cell's outline.
  var TEXT_BATCH_FRAGMENT = [
    '#include <common>',
    '#include <fog_pars_fragment>',
    '#include <logdepthbuf_pars_fragment>',
    'uniform bool negate;',
    'uniform float alphaTest;',
    'uniform sampler2D map;',
    'in vec2 vUV;',
    'in vec4 vTextColor;',
    'float median(float r, float g, float b) {',
    '  return max(min(r, g), min(max(r, g), b));',
    '}',
    '#define BIG_ENOUGH 0.001',
    '#define MODIFIED_ALPHATEST (0.02 * isBigEnough / BIG_ENOUGH)',
    'void main() {',
    '  vec3 sampleColor = texture(map, vUV).rgb;',
    '  if (negate) { sampleColor = 1.0 - sampleColor; }',
    '  float sigDist = median(sampleColor.r, sampleColor.g, sampleColor.b) - 0.5;',
    '  float alpha = clamp(sigDist / fwidth(sigDist) + 0.5, 0.0, 1.0);',
    '  float dscale = 0.353505;',
    '  vec2 duv = dscale * (dFdx(vUV) + dFdy(vUV));',
    '  float isBigEnough = max(abs(duv.x), abs(duv.y));',
    '  if (isBigEnough > BIG_ENOUGH) {',
    '    float ratio = BIG_ENOUGH / isBigEnough;',
    '    alpha = ratio * alpha + (1.0 - ratio) * (sigDist + 0.5);',
    '  }',
    '  if (alpha < alphaTest * MODIFIED_ALPHATEST) { discard; return; }',
    '  gl_FragColor = vec4(vTextColor.rgb, alpha * vTextColor.a);',
    '  #include <logdepthbuf_fragment>',
    '  #include <tonemapping_fragment>',
    '  #include <colorspace_fragment>',
    '  #include <fog_fragment>',
    '}'
  ].join('\n');

  /**
   * The texts' own msdf fragment shader with the colour and opacity uniforms
   * read per vertex instead, so the batch draws exactly the edge they draw.
   * Null when the source does not have the shape this rewrite knows.
   */
  function batchFragmentFor(source) {
    if (typeof source !== 'string') { return null; }
    var colorUniform = /uniform\s+vec3\s+color\s*;/;
    var opacityUniform = /uniform\s+float\s+opacity\s*;/;
    if (!colorUniform.test(source) || !opacityUniform.test(source)) { return null; }
    var body = source.replace(colorUniform, 'in vec4 vTextColor;').replace(opacityUniform, '');
    // Every remaining use of the two names is the per-text tint.
    var rewritten = body
      .replace(/\bcolor\.(xyz|rgb)\b/g, 'vTextColor.rgb')
      .replace(/\bopacity\b/g, 'vTextColor.a')
      .replace(/\bcolor\b(?!\.)/g, 'vTextColor.rgb');
    return /\b(color|opacity)\b/.test(rewritten.replace(/vTextColor\.(rgb|a)/g, '')) ? null : rewritten;
  }

  /** An A-Frame MSDF text mesh (the only kind the batch can draw). */
  function isMsdfTextMesh(object) {
    var uniforms = object.material?.uniforms;
    return !!(object.isMesh && object.geometry && uniforms && uniforms.negate && uniforms.map?.value && uniforms.color?.value);
  }

  /** A colour uniform's channel: A-Frame stores it as a THREE.Color or a Vector3 (linear, as the shader reads it). */
  function colorPart(value, channel) {
    if (!value) { return 1; }
    if (channel === 0) { return value.r ?? value.x ?? 1; }
    if (channel === 1) { return value.g ?? value.y ?? 1; }
    return value.b ?? value.z ?? 1;
  }

  /** True when nothing between `object` (excluded) and `stop` (excluded) is hidden. */
  function shownUnder(object, stop) {
    for (var node = object.parent; node && node !== stop; node = node.parent) {
      if (!node.visible) { return false; }
    }
    return true;
  }

  function createTextBatchState(T) {
    var geometry = new T.BufferGeometry();
    var material = new T.ShaderMaterial({
      uniforms: T.UniformsUtils.merge([T.UniformsLib.fog, {
        map: { value: null }, negate: { value: true }, alphaTest: { value: 0.5 }
      }]),
      vertexShader: TEXT_BATCH_VERTEX,
      fragmentShader: TEXT_BATCH_FRAGMENT,
      transparent: true,
      fog: true
    });
    var mesh = new T.Mesh(geometry, material);
    mesh.name = 'agentFlowTextBatch';
    mesh.frustumCulled = false;
    // Labels are not pick targets; the hidden originals keep answering as before.
    mesh.raycast = function () {};
    // Placed by rebuildTextBatch (the first text's frame), not by position/rotation/scale.
    mesh.matrixAutoUpdate = false;
    // Drawn after the panel's own transparent plates, like the texts it replaces.
    mesh.renderOrder = 1;
    mesh.visible = false;
    return {
      mesh: mesh, geometry: geometry, material: material,
      sources: [], signature: [], capacity: 0, indexCapacity: 0,
      positions: null, uvs: null, colors: null, indices: null,
      inverse: new T.Matrix4(), relative: new T.Matrix4(), frame: new T.Matrix4(), frameInverse: new T.Matrix4(),
      vertex: new T.Vector3(), at: -Infinity
    };
  }

  /**
   * The texts the batch draws now, appended to `out`. Leaves alone (and
   * un-hides) a text it cannot share the material with.
   */
  function collectBatchTexts(batch, root3d, out) {
    var first = null;
    root3d.traverse(function (object) {
      if (object === batch.mesh || !isMsdfTextMesh(object)) { return; }
      var uniforms = object.material.uniforms;
      if (!first) { first = object; }
      var compatible = uniforms.map.value === first.material.uniforms.map.value
        && object.material.side === first.material.side
        && uniforms.alphaTest?.value === first.material.uniforms.alphaTest?.value
        && uniforms.negate.value === first.material.uniforms.negate.value;
      if (!compatible) {
        if (object.userData.codexrTextBatched) { object.userData.codexrTextBatched = false; object.visible = true; }
        return;
      }
      out.push(object);
    });
    return first;
  }

  /**
   * Writes what decides the batch's look into `batch.signature` and returns
   * true when it differs from last time. Numbers only: no allocation.
   */
  function textBatchChanged(batch, root3d, texts) {
    var sig = batch.signature;
    // Positions relative to the container: a panel that follows the viewer
    // moves as a whole and must not rebuild the batch every check.
    batch.inverse.copy(root3d.matrixWorld).invert();
    var n = 0;
    var changed = sig.length === 0;
    function put(value) {
      if (sig[n] !== value) { sig[n] = value; changed = true; }
      n += 1;
    }
    put(texts.length);
    for (var i = 0; i < texts.length; i += 1) {
      var object = texts[i];
      var uniforms = object.material.uniforms;
      var position = object.geometry.attributes.position;
      put(object.id);
      put(shownUnder(object, root3d.parent) ? 1 : 0);
      // A text that changes gets a new attribute, whose version is 0 again: the id tells it apart.
      put(position ? position.id : -1);
      put(position ? position.version : -1);
      put(position ? position.count : 0);
      put(object.geometry.index ? object.geometry.index.version : -1);
      put(object.geometry.id);
      var tint = uniforms.color.value;
      put(colorPart(tint, 0));
      put(colorPart(tint, 1));
      put(colorPart(tint, 2));
      put(uniforms.opacity ? uniforms.opacity.value : 1);
      var e = batch.relative.multiplyMatrices(batch.inverse, object.matrixWorld).elements;
      // Rounded: float noise from a moving parent is not a change of layout.
      for (var k = 0; k < 16; k += 1) { put(Math.round(e[k] * 1e5)); }
    }
    if (sig.length !== n) { sig.length = n; changed = true; }
    return changed;
  }

  function ensureBatchCapacity(batch, T, vertices, indices) {
    if (vertices > batch.capacity) {
      batch.capacity = Math.max(vertices, Math.ceil(batch.capacity * 1.5), 256);
      batch.positions = new T.BufferAttribute(new Float32Array(batch.capacity * 3), 3);
      batch.uvs = new T.BufferAttribute(new Float32Array(batch.capacity * 2), 2);
      batch.colors = new T.BufferAttribute(new Float32Array(batch.capacity * 4), 4);
      batch.geometry.setAttribute('position', batch.positions);
      batch.geometry.setAttribute('uv', batch.uvs);
      batch.geometry.setAttribute('textColor', batch.colors);
    }
    if (indices > batch.indexCapacity) {
      batch.indexCapacity = Math.max(indices, Math.ceil(batch.indexCapacity * 1.5), 384);
      batch.indices = new T.BufferAttribute(new Uint32Array(batch.indexCapacity), 1);
      batch.geometry.setIndex(batch.indices);
    }
  }

  /** Copies the visible texts' glyph quads, in the container's space, into the batch. */
  function rebuildTextBatch(batch, T, root3d, texts, first) {
    var vertices = 0;
    var indexCount = 0;
    for (var i = 0; i < texts.length; i += 1) {
      var geometry = texts[i].geometry;
      if (!shownUnder(texts[i], root3d.parent) || !geometry.attributes.position || !geometry.attributes.uv) { continue; }
      vertices += geometry.attributes.position.count;
      indexCount += geometry.index ? geometry.index.count : geometry.attributes.position.count;
    }
    ensureBatchCapacity(batch, T, vertices, indexCount);
    batch.inverse.copy(root3d.matrixWorld).invert();
    // The batch is drawn in the first text's frame (A-Frame's mirrored text
    // space, glyph units), so the GPU transforms the glyphs exactly as it
    // did for that text; baking everything into the container's space
    // instead showed the glyph cells' edges.
    var frameText = null;
    for (var f = 0; f < texts.length && !frameText; f += 1) {
      if (shownUnder(texts[f], root3d.parent) && texts[f].geometry.attributes.position) { frameText = texts[f]; }
    }
    if (frameText) {
      batch.frame.multiplyMatrices(batch.inverse, frameText.matrixWorld);
    } else {
      batch.frame.identity();
    }
    batch.frameInverse.copy(batch.frame).invert();
    batch.mesh.matrix.copy(batch.frame);
    batch.mesh.matrixWorldNeedsUpdate = true;
    var v = 0;
    var ix = 0;
    var positions = batch.positions;
    var uvs = batch.uvs;
    var colors = batch.colors;
    var indices = batch.indices;
    var point = batch.vertex;
    for (var t = 0; t < texts.length; t += 1) {
      var object = texts[t];
      // Hidden here, drawn by the batch; a text hidden by its own entity stays out of it.
      object.userData.codexrTextBatched = true;
      object.visible = false;
      var source = object.geometry;
      var sourcePosition = source.attributes.position;
      var sourceUv = source.attributes.uv;
      if (!shownUnder(object, root3d.parent) || !sourcePosition || !sourceUv) { continue; }
      batch.relative.multiplyMatrices(batch.inverse, object.matrixWorld).premultiply(batch.frameInverse);
      var uniforms = object.material.uniforms;
      var color = uniforms.color.value;
      var red = colorPart(color, 0);
      var green = colorPart(color, 1);
      var blue = colorPart(color, 2);
      var opacity = uniforms.opacity ? uniforms.opacity.value : 1;
      var base = v;
      var flat = sourcePosition.itemSize < 3;
      for (var k = 0; k < sourcePosition.count; k += 1) {
        // three-bmfont-text lays glyphs out in 2D (itemSize 2): z is 0, not the next vertex's x.
        point.set(sourcePosition.getX(k), sourcePosition.getY(k), flat ? 0 : sourcePosition.getZ(k)).applyMatrix4(batch.relative);
        positions.setXYZ(v, point.x, point.y, point.z);
        uvs.setXY(v, sourceUv.getX(k), sourceUv.getY(k));
        colors.setXYZW(v, red, green, blue, opacity);
        v += 1;
      }
      // A-Frame flips its text mesh (scale y < 0) to lay glyphs top-down: baked
      // through that mirror, the triangles must swap winding to stay front-facing.
      var mirrored = batch.relative.determinant() < 0;
      var total = source.index ? source.index.count : sourcePosition.count;
      // Only what the text itself draws: its buffers can be longer than its glyphs.
      total = Math.min(total, source.drawRange.start + source.drawRange.count) - source.drawRange.start;
      var first3 = source.drawRange.start;
      for (var q = first3; q + 2 < first3 + total; q += 3) {
        var a = source.index ? source.index.getX(q) : q;
        var b = source.index ? source.index.getX(q + 1) : q + 1;
        var c = source.index ? source.index.getX(q + 2) : q + 2;
        indices.setX(ix, base + a);
        indices.setX(ix + 1, base + (mirrored ? c : b));
        indices.setX(ix + 2, base + (mirrored ? b : c));
        ix += 3;
      }
    }
    if (positions) {
      positions.needsUpdate = true;
      uvs.needsUpdate = true;
      colors.needsUpdate = true;
      indices.needsUpdate = true;
    }
    batch.geometry.setDrawRange(0, ix);
    var firstUniforms = first ? first.material.uniforms : null;
    if (firstUniforms) {
      batch.material.uniforms.map.value = firstUniforms.map.value;
      batch.material.uniforms.negate.value = firstUniforms.negate.value;
      batch.material.uniforms.alphaTest.value = firstUniforms.alphaTest ? firstUniforms.alphaTest.value : 0.5;
      var fragment = batchFragmentFor(first.material.fragmentShader) || TEXT_BATCH_FRAGMENT;
      if (batch.material.fragmentShader !== fragment) {
        batch.material.fragmentShader = fragment;
        batch.material.needsUpdate = true;
      }
      if (batch.material.side !== first.material.side) {
        batch.material.side = first.material.side;
        batch.material.needsUpdate = true;
      }
    }
    batch.mesh.visible = ix > 0;
    batch.glyphVertices = v;
    batch.texts = texts.length;
  }

  function registerTextBatchComponent() {
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent || aframe.components?.[TEXT_BATCH_COMPONENT]) { return; }
    aframe.registerComponent(TEXT_BATCH_COMPONENT, {
      init: function () {
        var T = three();
        this.batch = createTextBatchState(T);
        this.texts = [];
        this.el.object3D.add(this.batch.mesh);
      },
      tick: function (time) {
        var batch = this.batch;
        if (!batch || time - batch.at < TEXT_BATCH_CHECK_MS) { return; }
        batch.at = time;
        var root3d = this.el.object3D;
        if (!root3d.visible) { return; }
        // Fresh matrices for the container and its texts: a check can run
        // before the frame that first places a new label.
        root3d.updateWorldMatrix(true, true);
        var texts = this.texts;
        texts.length = 0;
        var first = collectBatchTexts(batch, root3d, texts);
        // A text component shows its mesh again when its font arrives: keep the batched ones hidden.
        for (var i = 0; i < texts.length; i += 1) {
          if (texts[i].userData.codexrTextBatched && texts[i].visible) { texts[i].visible = false; }
        }
        if (!textBatchChanged(batch, root3d, texts)) { return; }
        rebuildTextBatch(batch, three(), root3d, texts, first);
      },
      remove: function () {
        var batch = this.batch;
        if (!batch) { return; }
        this.el.object3D.remove(batch.mesh);
        (this.texts || []).forEach(function (object) {
          if (object.userData.codexrTextBatched) { object.userData.codexrTextBatched = false; object.visible = true; }
        });
        batch.geometry.dispose();
        batch.material.dispose();
        this.batch = null;
      }
    });
  }
