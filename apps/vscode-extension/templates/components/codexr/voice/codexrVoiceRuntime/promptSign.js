// == codexrVoiceRuntime.js | promptSign (assembled per manifest.json; see COMPONENTS.md) ==
  // #1227: the sign that the AI is listening to the person, and not only the
  // room: a green light around them, the green of "Listening" on the AI's face.
  //
  // On a page it is the edge of the window, whatever they are looking at. In a
  // headset it is a thin ring of light in the world, at arm's length and below
  // the eyes: wherever they turn there is a piece of it, it never covers what
  // they look at, and because it stays still while the head moves it gives the
  // eyes a horizon instead of taking it away (what makes people dizzy is light
  // fixed to the glasses, flashes and things that move at the side of the
  // view). It fades in and out in a third of a second and breathes with the
  // voice, a little: never a flash. With reduced motion it is steady.

  var SIGN_COLOR = '#22c55e';
  var SIGN_FADE_MS = 300;
  var SIGN_CALM = 0.6;
  var SIGN_RING = { radius: 1.5, height: 0.09, below: 0.55, minHeight: 0.45, leave: 0.8 };

  /** How bright the sign is next, on its way to `target` (0 or 1) in SIGN_FADE_MS. */
  function nextSignLight(light, target, elapsedMs) {
    var step = Math.min(1, elapsedMs / SIGN_FADE_MS);
    return Math.abs(target - light) <= step ? target : light + Math.sign(target - light) * step;
  }

  /** deps.level() is how loud the person speaks now, 0..1. Returns { set(on), immersiveChanged() }. */
  function createPromptSign(scope, deps) {
    var doc = scope.document;
    var common = scope.CodeXRCommonRuntime;
    var on = false;
    var running = false;
    var light = 0;
    var voice = 0;
    var lastAt = 0;
    var ring = null;
    var edge = el(doc, 'div', 'cxv-edge', { 'aria-hidden': 'true', 'data-codexr-voice': 'prompt-sign' });
    doc.body.appendChild(edge);

    /** Two bands of light, soft towards the outside: one mesh, one material, nothing to download. */
    function buildRing(rig) {
      var T = scope.THREE;
      var geometry = new T.CylinderGeometry(SIGN_RING.radius, SIGN_RING.radius, SIGN_RING.height, 96, 4, true);
      var colors = [];
      var height = geometry.attributes.position;
      var tint = new T.Color(SIGN_COLOR);
      for (var at = 0; at < height.count; at++) {
        var strength = 1 - Math.pow(Math.abs(height.getY(at)) / (SIGN_RING.height / 2), 1.5);
        colors.push(tint.r, tint.g, tint.b, strength);
      }
      geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 4));
      var mesh = new T.Mesh(geometry, new T.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, side: T.DoubleSide, depthWrite: false, fog: false, toneMapped: false }));
      mesh.name = 'codexr-prompt-sign';
      // Nobody points at it.
      mesh.raycast = function () {};
      rig.body.object3D.add(mesh);
      return mesh;
    }

    /** Around where the person stands now. It goes with them when they travel, and stays when they only look around. */
    function placeRing() {
      var rig = common.cameraRig();
      if (!rig || rig.body === rig.head || !scope.THREE || !common.isImmersiveScene()) { return; }
      ring = ring || buildRing(rig);
      var head = rig.head.object3D.position;
      ring.position.set(head.x, Math.max(SIGN_RING.minHeight, head.y - SIGN_RING.below), head.z);
    }

    /** They walked out of it (a real step, not a look around): it goes out and comes back around them, it never slides. */
    function leftBehind() {
      var head = ring?.visible && common.cameraRig()?.head.object3D.position;
      return !!head && Math.hypot(head.x - ring.position.x, head.z - ring.position.z) > SIGN_RING.leave;
    }

    function draw() {
      var now = Date.now();
      var elapsed = now - lastAt;
      lastAt = now;
      var away = leftBehind();
      if (on && away && !light) { placeRing(); away = false; }
      light = nextSignLight(light, on && !away ? 1 : 0, elapsed);
      voice += (deps.level() - voice) * Math.min(1, elapsed / (SIGN_FADE_MS * 2));
      var strength = light * (common.prefersReducedMotion() ? 0.85 : SIGN_CALM + (1 - SIGN_CALM) * voice);
      edge.style.opacity = String(Math.round(strength * 1000) / 1000);
      if (ring) { ring.material.opacity = strength; ring.visible = on || light > 0; }
      if (!on && !light) { running = false; return; }
      common.requestSceneFrame(null, draw);
    }

    return {
      set: function (next) {
        if (next === on) { return; }
        on = next;
        if (on) { placeRing(); }
        if (!running) { running = true; lastAt = Date.now(); common.requestSceneFrame(null, draw); }
      },
      /** The headset was put on or taken off with the sign lit. */
      immersiveChanged: function () { if (on) { placeRing(); } }
    };
  }
