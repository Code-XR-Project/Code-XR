// The video call with the AI (#1165): in Agent Flow, while a chat is on the
// table and nobody shares on the main virtual screen, the screen shows the
// AI's face. It is the avatar of the shared sessions (Robot Expressive, CC0) in
// its own colours, so it is never taken for a participant, who is always tinted,
// unless the person picks another (#1168: `agentFlow.aiFace` and `aiRobot` of the
// host's preferences, followed while the scene is open).
//
// It speaks while Code-XR's voice sounds (the mouth follows its loudness), is
// quiet and still while the person talks, and looks up while the chat works.
//
// Reads, never drives: CodeXRAgentFlowRuntime.representedChat() (who is on the
// table), CodeXRVoiceRuntime.getPresence() (what the voice is doing) and
// CodeXRAvatarRuntime (the model). The panel itself, and who owns it, belongs to
// the virtual screen (setIdleContent). The face is drawn by its own small camera
// into a texture, so the panel crops it like a real call. Local to each viewer.
(function registerCodeXRAgentCallRuntime(root) {
  'use strict';

  let COMPONENT = 'codexr-agent-call';
  let POLL_MS = 250;
  let FACE_WIDTH = 960;
  let FACE_HEIGHT = 540;
  let FRAME_MS = 33;
  // Calm phases need fewer frames; a settled listener needs none at all.
  let CALM_FRAME_MS = 66;
  let SETTLE_MS = 900;
  // As much as a participant's (codexrAvatarRuntime.js).
  let TINT = 0.55;
  let WAVE_CLIP = 'Wave';
  let IDLE_CLIP = 'Idle';

  let PHASES = {
    speaking: { color: '#38bdf8', en: 'Speaking', es: 'Hablando' },
    listening: { color: '#22c55e', en: 'Listening', es: 'Escuchando' },
    thinking: { color: '#f59e0b', en: 'Thinking', es: 'Pensando' },
    working: { color: '#f59e0b', en: 'Working', es: 'Trabajando' },
    idle: { color: '#94a3b8', en: '', es: '' }
  };
  let HINTS = {
    en: { talk: 'Hold V to talk', talkVr: 'Hold Y or B to talk', offline: 'Not connected' },
    es: { talk: 'Mantén V para hablar', talkVr: 'Mantén Y o B para hablar', offline: 'Sin conexión' }
  };
  // Where the head goes in each phase (radians, added to a face-on pose) and
  // how the brows sit (the model's own morph targets).
  let POSES = {
    speaking: { pitch: 0.02, yaw: 0, roll: 0, surprised: 0.18, sway: 1 },
    listening: { pitch: 0.05, yaw: 0, roll: 0.07, surprised: 0.12, sway: 0 },
    thinking: { pitch: -0.16, yaw: 0.3, roll: -0.08, surprised: 0.3, sway: 0.5 },
    working: { pitch: 0.2, yaw: -0.16, roll: 0, surprised: 0, sway: 0.5 },
    idle: { pitch: 0, yaw: 0, roll: 0, surprised: 0, sway: 0.4 }
  };

  let state = {
    chat: null,
    phase: 'idle',
    level: 0,
    lang: 'en',
    agent: null,
    voiceReady: false,
    active: false,
    timer: null,
    face: null,
    faceFailed: false,
    loading: false,
    texts: null,
    caption: '',
    wanted: true,
    robot: 'original',
    repaint: false
  };

  function three() { return root.AFRAME?.THREE || root.THREE || null; }
  function common() { return root.CodeXRCommonRuntime; }
  function screen() { return root.CodeXRVirtualScreenRuntime || null; }

  /**
   * What the voice is doing, for the face: { phase, level, agent }. A voice
   * runtime without getPresence() still tells listening and thinking; it cannot
   * tell when it sounds, so the mouth stays shut rather than pretend.
   */
  function readPresence() {
    let voice = root.CodeXRVoiceRuntime;
    if (typeof voice?.getPresence === 'function') { return voice.getPresence(); }
    let seen = voice?.getState?.();
    if (!seen) { return { phase: 'idle', level: 0, agent: null }; }
    let busy = seen.transcribing || seen.sending || seen.waitingForReply;
    return { phase: seen.listening ? 'listening' : (busy ? 'thinking' : 'idle'), level: 0, agent: seen.agent };
  }

  /** The phase shown: the voice first; a live chat in the middle of a turn works. */
  function phaseOf(presence, chat) {
    let phase = PHASES[presence?.phase] ? presence.phase : 'idle';
    return phase === 'idle' && chat?.working ? 'working' : phase;
  }

  function captionOf(phase, options) {
    let lang = options.lang === 'es' ? 'es' : 'en';
    if (phase !== 'idle') { return PHASES[phase][lang]; }
    if (options.voiceOff) { return ''; }
    if (!options.agent) { return HINTS[lang].offline; }
    return options.immersive ? HINTS[lang].talkVr : HINTS[lang].talk;
  }

  // ---- The face -----------------------------------------------------------------

  function backdropTexture(T) {
    let canvas = root.document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    let ctx = canvas.getContext('2d');
    let glow = ctx.createRadialGradient(32, 15, 2, 32, 18, 38);
    glow.addColorStop(0, '#3b5573');
    glow.addColorStop(1, '#141e2e');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 64, 36);
    let texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    return texture;
  }

  function buildMouth(T) {
    let mouth = new T.Group();
    let lips = new T.Mesh(new T.CircleGeometry(1, 28), new T.MeshBasicMaterial({ color: '#1f2937' }));
    let tongue = new T.Mesh(new T.CircleGeometry(0.62, 20), new T.MeshBasicMaterial({ color: '#f87171' }));
    tongue.position.set(0, -0.5, 0.004);
    tongue.scale.set(1, 0.5, 1);
    mouth.add(lips, tongue);
    mouth.userData.tongue = tongue;
    return mouth;
  }

  /**
   * Turns the head to look straight at the camera: the model is authored
   * glancing aside. The line between its two eyes (with their brows, the
   * black parts of the head) gives the turn.
   */
  function faceTheCamera(T, head, eyes) {
    let sides = [new T.Vector3(), new T.Vector3()];
    let counts = [0, 0];
    let points = [];
    let middle = 0;
    for (let index = 0; index < eyes.geometry.attributes.position.count; index += 1) {
      let point = eyes.localToWorld(eyes.getVertexPosition(index, new T.Vector3()));
      points.push(point);
      middle += point.x;
    }
    middle /= points.length;
    points.forEach(function (point) {
      let side = point.x < middle ? 0 : 1;
      sides[side].add(point);
      counts[side] += 1;
    });
    if (!counts[0] || !counts[1]) { return; }
    let line = sides[1].divideScalar(counts[1]).sub(sides[0].divideScalar(counts[0])).normalize();
    let turn = new T.Quaternion().setFromUnitVectors(line, new T.Vector3(1, 0, 0));
    let world = turn.multiply(head.getWorldQuaternion(new T.Quaternion()));
    head.quaternion.copy(head.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(world));
    head.updateWorldMatrix(true, true);
  }

  /** The model on its own little set: scene, camera, target texture and the parts that move. */
  function buildFace(T, gltf) {
    let set = new T.Scene();
    set.background = backdropTexture(T);
    set.add(new T.HemisphereLight('#ffffff', '#475569', 2.1));
    let key = new T.DirectionalLight('#ffffff', 2.2);
    key.position.set(2, 4, 6);
    set.add(key);
    let model = gltf.scene;
    set.add(model);
    model.updateMatrixWorld(true);
    let paints = new Map();
    model.traverse(function (node) {
      // The eyes and brows stay black.
      [].concat(node.material || []).forEach(function (material) {
        if (material.color && material.name !== 'Black') { paints.set(material, material.color.clone()); }
      });
    });

    let head = model.getObjectByName('Head');
    let brows = [];
    model.traverse(function (node) {
      // The bust is always in frame, and skinned bounds are not worth recomputing.
      node.frustumCulled = false;
      if (node.morphTargetDictionary && node.morphTargetDictionary.Surprised !== undefined) { brows.push(node); }
    });
    if (!head) { throw new Error('the avatar model has no Head bone'); }

    let eyes = brows.find(function (node) { return node.material?.name === 'Black'; });
    if (eyes) { faceTheCamera(T, head, eyes); }

    let bounds = new T.Box3();
    brows.forEach(function (node) { bounds.expandByObject(node, true); });
    if (bounds.isEmpty()) { bounds.setFromObject(model, true); }
    let size = bounds.getSize(new T.Vector3());
    let centre = bounds.getCenter(new T.Vector3());

    // The model has eyes and brows but no mouth: one is set on the front of the
    // head, found by a ray, and rides on the head bone.
    let from = new T.Vector3(centre.x, bounds.min.y + (size.y * 0.37), bounds.max.z + size.z);
    let hit = new T.Raycaster(from, new T.Vector3(0, 0, -1)).intersectObject(model, true)[0];
    let mouth = buildMouth(T);
    mouth.position.set(from.x, from.y, (hit ? hit.point.z : bounds.max.z) + (size.z * 0.05));
    set.add(mouth);
    head.attach(mouth);

    let camera = new T.PerspectiveCamera(28, FACE_WIDTH / FACE_HEIGHT, 0.01, size.y * 40);
    let distance = size.y * 3.6;
    camera.position.set(centre.x, centre.y + (size.y * 0.02), centre.z + distance);
    camera.lookAt(centre.x, centre.y - (size.y * 0.16), centre.z);

    let mixer = new T.AnimationMixer(model);
    let clip = function (name) {
      let found = gltf.animations.find(function (entry) { return entry.name === name; });
      return found ? mixer.clipAction(found) : null;
    };
    let idle = clip(IDLE_CLIP);
    idle?.play();
    let wave = clip(WAVE_CLIP);
    if (wave) {
      wave.setLoop(T.LoopOnce, 1);
      mixer.addEventListener('finished', function (event) {
        if (event.action === wave) { wave.fadeOut(0.35); idle?.reset().fadeIn(0.35).play(); }
      });
    }

    // Linear half floats: an 8-bit linear target would band the dark backdrop.
    let target = new T.WebGLRenderTarget(FACE_WIDTH, FACE_HEIGHT, { type: T.HalfFloatType, samples: 4 });
    return {
      scene: set, camera: camera, target: target, mixer: mixer, idle: idle, wave: wave,
      paints: paints, head: head, restHead: head.getWorldQuaternion(new T.Quaternion()), neck: new T.Quaternion(), brows: brows, mouth: mouth,
      mouthWidth: mouth.scale.x * size.x * 0.115,
      eased: { pitch: 0, yaw: 0, roll: 0, surprised: 0, sway: 0, mouth: 0 },
      euler: new T.Euler(), turn: new T.Quaternion(), clock: 0, still: 0, greeted: false
    };
  }

  /** The robot in the color of the preference: `original`, or the name of a participant's color. */
  function paintFace(face) {
    let skin = (root.CodeXRAvatarRuntime?.SKINS || []).find(function (entry) { return entry.label.toLowerCase() === state.robot; });
    let tint = skin ? new (three().Color)(skin.color) : null;
    face.paints.forEach(function (own, material) {
      material.color.copy(own);
      if (tint) { material.color.lerp(tint, TINT); }
    });
    // A settled listener is not redrawn by itself.
    state.repaint = true;
  }

  function applyPreferences(payload) {
    let given = payload?.agentFlow || {};
    let robot = typeof given.aiRobot === 'string' ? given.aiRobot : 'original';
    state.wanted = given.aiFace !== false;
    if (robot !== state.robot) {
      state.robot = robot;
      if (state.face) { paintFace(state.face); }
    }
  }

  function disposeFace(face) {
    face.target.dispose();
    face.scene.background?.dispose?.();
    face.scene.traverse(function (node) {
      node.geometry?.dispose?.();
      [].concat(node.material || []).forEach(function (material) { material.dispose?.(); });
    });
  }

  function loadFace() {
    let T = three();
    let assets = root.CodeXRAvatarRuntime?.getAssetManager?.();
    if (state.face || state.loading || state.faceFailed || !T?.GLTFLoader || !assets?.getState().available) { return; }
    state.loading = true;
    assets.load().then(function (url) {
      if (!url) { return null; }
      // A copy of its own: the avatars' models are tinted and posed by their owners.
      return new Promise(function (resolve, reject) { new T.GLTFLoader().load(url, resolve, undefined, reject); });
    }).then(function (gltf) {
      state.loading = false;
      if (gltf) { state.face = buildFace(T, gltf); paintFace(state.face); refresh(); }
    }).catch(function (error) {
      // No face: the screen keeps its own "Share a screen" panel.
      state.loading = false;
      state.faceFailed = true;
      root.console?.warn?.('[CodeXR][AgentCall] The avatar could not be shown:', error?.message || error);
    });
  }

  function greet(face) {
    face.greeted = true;
    if (!face.wave || common().prefersReducedMotion()) { return; }
    face.idle?.fadeOut(0.2);
    face.wave.reset().fadeIn(0.2).play();
  }

  /** Moves the face `seconds` on, toward `phase`; returns whether anything still moves. */
  function animateFace(face, phase, level, seconds, calm) {
    let pose = POSES[phase] || POSES.idle;
    let eased = face.eased;
    let k = 1 - Math.exp(-7 * seconds);
    eased.pitch += (pose.pitch - eased.pitch) * k;
    eased.yaw += (pose.yaw - eased.yaw) * k;
    eased.roll += (pose.roll - eased.roll) * k;
    eased.surprised += (pose.surprised - eased.surprised) * k;
    eased.sway += ((calm ? 0 : pose.sway) - eased.sway) * k;
    // A mouth opens faster than it closes, and shuts at once when it is the person's turn.
    let open = phase === 'speaking' ? Math.min(1, Math.max(0, level)) : 0;
    eased.mouth += (open - eased.mouth) * (1 - Math.exp(-(open > eased.mouth ? 34 : 16) * seconds));

    // The sway carries the body too: the model's own idle, slowed to a stop for a listener.
    face.clock += seconds * eased.sway;
    face.mixer.update(seconds * (face.wave?.isRunning() ? 1 : eased.sway));

    let talk = phase === 'speaking' && !calm ? eased.mouth : 0;
    let t = face.clock;
    face.euler.set(
      eased.pitch + (Math.sin(t * 2.3) * 0.035 * eased.sway) + (talk * 0.07),
      eased.yaw + (Math.sin(t * 0.9) * 0.1 * eased.sway),
      eased.roll + (Math.sin(t * 1.4) * 0.035 * eased.sway)
    );
    // Face-on whatever the body clip does: people look at the camera in a call.
    face.head.parent.updateWorldMatrix(true, false);
    face.head.parent.getWorldQuaternion(face.neck).invert();
    face.head.quaternion.copy(face.neck).multiply(face.turn.setFromEuler(face.euler)).multiply(face.restHead);

    let width = face.mouthWidth * (1 - (eased.mouth * 0.18));
    face.mouth.scale.set(width, face.mouthWidth * (0.09 + (eased.mouth * 0.55)), face.mouthWidth);
    face.mouth.userData.tongue.visible = eased.mouth > 0.25;
    face.brows.forEach(function (node) {
      node.morphTargetInfluences[node.morphTargetDictionary.Surprised] = eased.surprised + (talk * 0.25);
    });
    let settling = Math.abs(pose.pitch - eased.pitch) + Math.abs(pose.yaw - eased.yaw)
      + Math.abs(pose.roll - eased.roll) + Math.abs(open - eased.mouth) + Math.abs((calm ? 0 : pose.sway) - eased.sway) > 0.01;
    return settling || eased.sway > 0.01 || eased.mouth > 0.01 || !!face.wave?.isRunning();
  }

  /** Draws the face into its texture without disturbing the frame around it, headset included. */
  function drawFace(renderer, face) {
    let before = renderer.getRenderTarget();
    let xr = renderer.xr.enabled;
    let shadows = renderer.shadowMap.autoUpdate;
    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(face.target);
    renderer.clear();
    renderer.render(face.scene, face.camera);
    renderer.setRenderTarget(before);
    renderer.xr.enabled = xr;
    renderer.shadowMap.autoUpdate = shadows;
  }

  // ---- The panel ------------------------------------------------------------------

  function registerComponent() {
    let AFRAME = root.AFRAME;
    if (!AFRAME || AFRAME.components[COMPONENT]) { return; }
    AFRAME.registerComponent(COMPONENT, {
      schema: { width: { type: 'number', default: 4.8 }, height: { type: 'number', default: 2.7 } },
      init: function () {
        let T = three();
        this.material = new T.MeshBasicMaterial({ color: '#141e2e', toneMapped: false });
        this.mesh = new T.Mesh(new T.PlaneGeometry(this.data.width, this.data.height), this.material);
        this.el.setObject3D('mesh', this.mesh);
        this.frustum = new T.Frustum();
        this.matrix = new T.Matrix4();
        this.since = 0;
        this.still = 0;
        this.drawnPhase = '';
      },
      remove: function () {
        this.el.removeObject3D('mesh');
        this.mesh.geometry.dispose();
        this.material.dispose();
      },
      onScreen: function () {
        for (let node = this.el.object3D; node; node = node.parent) { if (!node.visible) { return false; } }
        let camera = this.el.sceneEl.camera;
        // A headset has a wider view than the scene camera's: there, always drawn.
        if (!camera || this.el.sceneEl.renderer.xr.isPresenting) { return true; }
        this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        return this.frustum.intersectsObject(this.mesh);
      },
      tick: function (_time, delta) {
        let face = state.face;
        if (!state.active || !face) { return; }
        this.since += Math.min(delta || 0, 250);
        let presence = readPresence();
        state.level = Number(presence?.level) || 0;
        let phase = phaseOf(presence, state.chat);
        if (phase !== state.phase) { state.phase = phase; renderTexts(); }
        if (this.since < (phase === 'idle' || phase === 'working' ? CALM_FRAME_MS : FRAME_MS)) { return; }
        if (!this.onScreen()) { this.since = 0; return; }
        if (this.material.map !== face.target.texture) {
          this.material.map = face.target.texture;
          this.material.color.set('#ffffff');
          this.material.needsUpdate = true;
          this.still = 0;
        }
        if (!face.greeted) { greet(face); }
        let moving = animateFace(face, phase, state.level, this.since / 1000, common().prefersReducedMotion());
        this.still = moving || phase !== this.drawnPhase || state.repaint ? 0 : this.still + this.since;
        this.drawnPhase = phase;
        state.repaint = false;
        this.since = 0;
        // Settled (someone is talking to it): the last picture stands, at no cost.
        if (this.still > SETTLE_MS) { return; }
        drawFace(this.el.sceneEl.renderer, face);
      }
    });
  }

  function buildPanel(container, design) {
    let entity = common().createEntity;
    let face = entity('a-entity', {});
    face.setAttribute(COMPONENT, { width: design.width, height: design.height });
    container.appendChild(face);
    // Name and state, bottom left as in any call; the screen's Share button takes the right corner.
    let bar = entity('a-entity', { position: (-design.width / 2 + 0.16) + ' ' + (-design.height / 2 + 0.36) + ' 0.012' });
    let plate = entity('a-plane', {
      width: 2.7, height: 0.46, position: '1.35 0 0',
      material: 'color: #0b1220; opacity: 0.78; transparent: true; shader: flat'
    });
    let dot = entity('a-circle', { radius: 0.06, position: '0.17 -0.1 0.004', material: 'color: #94a3b8; shader: flat' });
    let name = entity('a-text', { value: '', color: '#f8fafc', width: 2.9, 'wrap-count': 34, position: '0.11 0.09 0.004', align: 'left', baseline: 'center' });
    let caption = entity('a-text', { value: '', color: '#cbd5e1', width: 2.9, 'wrap-count': 40, position: '0.3 -0.1 0.004', align: 'left', baseline: 'center' });
    [plate, dot, name, caption].forEach(function (node) { bar.appendChild(node); });
    container.appendChild(bar);
    state.texts = { dot: dot, name: name, caption: caption };
    state.caption = '';
    renderTexts();
  }

  function renderTexts() {
    if (!state.texts) { return; }
    let scene = root.document.querySelector('a-scene');
    let immersive = !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
    let caption = captionOf(state.phase, { lang: state.lang, agent: state.agent, immersive: immersive, voiceOff: state.voiceOff });
    let name = state.agent?.label || state.chat?.agent || 'AI';
    let key = [name, caption, state.phase].join('|');
    if (key === state.caption) { return; }
    state.caption = key;
    state.texts.name.setAttribute('value', common().sceneText(common().truncateText(name, 30)));
    state.texts.caption.setAttribute('value', common().sceneText(caption));
    state.texts.dot.setAttribute('material', 'color', PHASES[state.phase].color);
  }

  /** Who is on the table and with whom one can talk; decides whether the call is on. */
  function refresh() {
    let chat = root.CodeXRAgentFlowRuntime?.representedChat?.() || null;
    let changed = !!chat && chat.id !== state.chat?.id;
    state.chat = chat;
    if (chat && state.wanted) {
      loadFace();
      let voice = root.CodeXRVoiceRuntime?.getState?.();
      state.agent = readPresence()?.agent || null;
      state.lang = voice?.lang === 'es' ? 'es' : 'en';
      state.voiceOff = !!voice?.disabledByHost;
    }
    // A new caller waves.
    if (changed && state.face) { state.face.greeted = false; }
    let active = !!chat && !!state.face && state.wanted;
    if (active !== state.active) {
      state.active = active;
      screen()?.setIdleContentActive?.(active);
    }
    if (active) { renderTexts(); }
  }

  function mount() {
    if (state.timer || !root.document || !root.AFRAME || !screen()?.setIdleContent) { return false; }
    registerComponent();
    applyPreferences(common()?.embeddedScenePreferences?.());
    state.unsubscribe = common()?.onScenePreferencesChange?.(function (payload) { applyPreferences(payload); refresh(); });
    screen().setIdleContent(buildPanel);
    state.timer = root.setInterval(refresh, POLL_MS);
    refresh();
    return true;
  }

  function destroy() {
    root.clearInterval?.(state.timer);
    state.timer = null;
    state.unsubscribe?.();
    state.active = false;
    screen()?.setIdleContent?.(null);
    screen()?.setIdleContentActive?.(false);
    state.texts = null;
    if (state.face) { disposeFace(state.face); state.face = null; }
  }

  root.CodeXRAgentCallRuntime = {
    mount: mount,
    destroy: destroy,
    getState: function () {
      return {
        mounted: !!state.timer,
        active: state.active,
        shown: state.active && !!screen()?.isIdleContentShown?.(),
        faceReady: !!state.face,
        faceFailed: state.faceFailed,
        phase: state.phase,
        level: state.level,
        mouth: state.face ? state.face.eased.mouth : 0,
        caption: state.caption,
        chat: state.chat,
        robot: state.robot
      };
    },
    __testing: { phaseOf: phaseOf, captionOf: captionOf, readPresence: readPresence, animateFace: animateFace, POSES: POSES, state: state, refresh: refresh, applyPreferences: applyPreferences }
  };

  if (root.document) {
    if (root.document.readyState === 'loading') { root.document.addEventListener('DOMContentLoaded', mount, { once: true }); }
    else { mount(); }
  }
})(typeof window !== 'undefined' ? window : this);
