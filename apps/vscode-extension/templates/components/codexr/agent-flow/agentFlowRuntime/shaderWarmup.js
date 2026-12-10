// == agentFlowRuntime.js | shaderWarmup (assembled per manifest.json; see COMPONENTS.md) ==
  // Compiles every shader program Agent Flow can show when a session opens
  // (#474). Without it, three links a program the first frame a new kind of
  // object is drawn (a UFO accessory, an arrival effect, a radio link): a
  // stall of tens of milliseconds in a headset, mid-replay. Short-lived
  // effects make it worse: disposing the last material of a program releases
  // the program, so the next effect of that kind compiles it again.
  //
  // The warm-up keeps, for the view's whole life, one hidden object per
  // material configuration that is created on demand, and compiles them with
  // everything already built (hidden parts included) against the real scene,
  // whose lights are part of a lit program's key. Hidden objects cost nothing
  // per frame: three skips an invisible subtree.

  var OUTFIT_KINDS = ['read', 'search', 'write', 'execute', 'think', 'wait', 'delegate', 'control'];

  /** One prototype per material configuration the runtime creates on demand. */
  function warmupPalette(v, T) {
    var group = new T.Group();
    group.name = 'agentFlowShaderWarmup';
    var box = track(v, new T.BoxGeometry(0.001, 0.001, 0.001));
    var plane = track(v, new T.PlaneGeometry(0.001, 0.001));
    var colored = track(v, new T.BufferGeometry());
    colored.setAttribute('position', new T.Float32BufferAttribute([0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], 3));
    colored.setAttribute('color', new T.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
    var meshes = [
      [box, { transparent: true, opacity: 0.5 }],
      [box, { transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true, blending: T.AdditiveBlending }],
      [plane, { transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true }],
      [plane, { map: glowTexture(v), transparent: true, side: T.DoubleSide, forceSinglePass: true }],
      [colored, { vertexColors: true, transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true }],
      [colored, { vertexColors: true }]
    ];
    meshes.forEach(function (entry) {
      group.add(new T.Mesh(entry[0], track(v, new T.MeshBasicMaterial(entry[1]))));
    });
    group.add(new T.Mesh(box, track(v, new T.MeshStandardMaterial({ transparent: true, opacity: 0.8, emissive: '#ffffff', emissiveIntensity: 0.3 }))));
    group.add(new T.Mesh(box, track(v, new T.MeshStandardMaterial({ roughness: 0.5, metalness: 0.2 }))));
    [
      { map: glowTexture(v), transparent: true, depthWrite: false, blending: T.AdditiveBlending },
      { map: badgeTexture(v, 'check'), transparent: true, depthWrite: false }
    ].forEach(function (options) { group.add(new T.Sprite(track(v, new T.SpriteMaterial(options)))); });
    group.add(new T.Line(colored, track(v, new T.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }))));
    group.add(new T.Line(colored, track(v, new T.LineBasicMaterial({ transparent: true, depthWrite: false }))));
    var dashed = new T.Line(colored, track(v, new T.LineDashedMaterial({ dashSize: 0.03, gapSize: 0.02, transparent: true, depthWrite: false })));
    dashed.computeLineDistances();
    group.add(dashed);
    // Every accessory once: same materials as a worker's, so the same programs.
    OUTFIT_KINDS.forEach(function (kind) {
      try { group.add(buildOutfit(v, kind).group); } catch (error) { /* a kind that fails to build is compiled on first use instead */ }
    });
    return group;
  }

  /**
   * Compiles the view's programs now. Returns the number of programs the
   * renderer holds afterwards, or -1 when there is no renderer yet (the first
   * frames compile instead, as before).
   */
  function prewarmShaders(v) {
    var T = three();
    var sceneEl = v?.rootEl?.sceneEl;
    var renderer = sceneEl?.renderer;
    var camera = sceneEl?.camera;
    if (!T || !renderer?.compile || !camera || !v.group) { return -1; }
    if (!v.shaderWarmup) {
      v.shaderWarmup = warmupPalette(v, T);
      v.shaderWarmup.visible = false;
      v.group.add(v.shaderWarmup);
    }
    // compile() only walks visible objects: show the hidden parts for the
    // call (nothing renders in between), then put every flag back.
    var hidden = [];
    var target = v.rootEl.object3D || v.group;
    target.traverse(function (object) {
      if (!object.visible) { hidden.push(object); object.visible = true; }
    });
    try {
      renderer.compile(target, camera, sceneEl.object3D);
    } catch (error) {
      // A program that fails here fails the same way when drawn; never block the view.
    } finally {
      hidden.forEach(function (object) { object.visible = false; });
    }
    return renderer.info?.programs?.length ?? 0;
  }
