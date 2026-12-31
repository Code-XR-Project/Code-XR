// The video call with the AI (#1165): in Agent Flow, while a chat is on the
// table and nobody shares on the main virtual screen, the screen shows the
// AI's face. It is the avatar of the shared sessions (Robot Expressive, CC0) in
// its own colours, so it is never taken for a participant, who is always tinted,
// unless the person picks another (#1168: `agentFlow.aiFace` and `aiRobot` of the
// host's preferences, followed while the scene is open).
//
// It speaks while Code-XR's voice sounds (the mouth follows its loudness), is
// quiet and still while the person talks, and looks up while the chat works.
// It calls from the cockpit of its UFO. While sub-agents are out the panel
// splits: each has its own tile, tinted (character and cockpit lights) in the
// colour it has in the scene, saying what it is doing.
//
// Whoever starts or joins the session is greeted by name (#1200): their page asks
// the server once (`agent-greet-me`), and everybody gets the words, shown over the
// face, and their sound (core/voice/agentGreeting.ts).
//
// Otherwise it reads, never drives: CodeXRAgentFlowRuntime.representedChat() (who is on the
// table), CodeXRVoiceRuntime.getPresence() (what the voice is doing) and
// CodeXRAvatarRuntime (the model). The panel itself, and who owns it, belongs to
// the virtual screen (setIdleContent). The face is drawn by its own small camera
// into a texture, so the panel crops it like a real call. Local to each viewer.
(function registerCodeXRAgentCallRuntime(root) {
  'use strict';

  let COMPONENT = 'codexr-agent-call';
  let POLL_MS = 250;
  // A model that did not download is asked for again after this.
  let FACE_RETRY_MS = 20000;
  // Pixels of a tile's picture per metre of screen: 960x540 for the whole panel.
  let PIXELS_PER_METRE = 200;
  let GAP = 0.06;
  // The main agent and five sub-agents; further ones are counted on the last tile.
  let MAX_TILES = 6;
  // A sub-agent that comes back says so before its tile closes. It also covers
  // the gap between two steps of a live one, so tiles do not come and go.
  let FAREWELL_MS = 4000;
  // What the Share button takes of the bottom right corner (metres).
  let SHARE_CORNER = 0.7;
  let FRAME_MS = 33;
  // Calm phases need fewer frames; a settled listener needs none at all.
  let CALM_FRAME_MS = 66;
  let SETTLE_MS = 900;
  // How much of an agent's own colour, or of the picked one, its skin takes.
  let TINT = 0.75;
  // How long the words of a greeting stay, at least (they stay while it sounds).
  let GREETING_MS = 6000;
  let TAB_KEY = 'codexr:agent-call:tab';
  let MET_KEY = 'codexr:agent-call:met';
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
    en: { call: 'Say "Code XR" to talk', talk: 'Hold V to talk', talkVr: 'Hold Y, B or the mic to talk', offline: 'Not connected', choose: 'Choose a chat to talk', muted: 'Muted for you' },
    es: { call: 'Di "Code XR" para hablar', talk: 'Mantén V para hablar', talkVr: 'Mantén Y, B o el micro para hablar', offline: 'Sin conexión', choose: 'Elige un chat para hablar', muted: 'Silenciado para ti' }
  };
  // What a sub-agent is doing, by the kind of its step.
  let ACTIONS = {
    read: { en: 'Reading', es: 'Leyendo' },
    search: { en: 'Searching', es: 'Buscando' },
    write: { en: 'Editing', es: 'Editando' },
    execute: { en: 'Running a command', es: 'Ejecutando' },
    mcp: { en: 'Using a tool', es: 'Usando una herramienta' },
    delegate: { en: 'Delegating', es: 'Delegando' },
    wait: { en: 'Waiting for you', es: 'Esperándote' }
  };
  let CREW = {
    docked: { en: 'Getting ready', es: 'Preparándose' },
    done: { en: 'Done', es: 'Terminado' }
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
    chats: 0,
    hears: false,
    muted: false,
    active: false,
    timer: null,
    // Characters, made once and reused: faces[0] is the main agent's, the rest go to whichever sub-agent needs one.
    faces: [],
    faceFailed: false,
    faceRetryAt: 0,
    loading: false,
    // On the panel now: { key, name, caption, phase, color, face }.
    tiles: [],
    crew: [],
    slots: null,
    // #1200: this page has asked to be greeted; the greeting on the panel, { text, until }, and what shows it.
    asked: false,
    client: null,
    stopGreetings: null,
    greeting: null,
    banner: null,
    design: null,
    wanted: true,
    robot: 'original'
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
    // #1191: it goes on talking for the others.
    if (phase === 'speaking' && options.muted) { return HINTS[lang].muted; }
    if (phase !== 'idle') { return PHASES[phase][lang]; }
    if (options.voiceOff) { return ''; }
    // A guest cannot talk to it, only hear it.
    if (!options.agent && options.hears) { return options.muted ? HINTS[lang].muted : ''; }
    // Several chats and none chosen (#1169): the voice's chip asks which one.
    if (!options.agent) { return options.chats ? HINTS[lang].choose : HINTS[lang].offline; }
    if (options.callable) { return HINTS[lang].call; }
    return options.immersive ? HINTS[lang].talkVr : HINTS[lang].talk;
  }

  function crewPhase(member) {
    if (member.leftAt || member.docked) { return 'idle'; }
    return ACTIONS[member.kind] ? 'working' : 'thinking';
  }

  function crewCaption(member, lang) {
    if (member.leftAt) { return CREW.done[lang]; }
    if (member.docked) { return CREW.docked[lang]; }
    let action = ACTIONS[member.kind];
    if (!action) { return PHASES.thinking[lang]; }
    let named = member.file && (member.kind === 'read' || member.kind === 'write');
    return action[lang] + (named ? ' ' + member.file : '');
  }

  /**
   * The sub-agents with a tile: those out now, in their order, and those that
   * came back less than FAREWELL_MS ago.
   */
  function crewNow(before, out, now) {
    let here = new Set(out.map(function (member) { return member.id; }));
    let leaving = before.filter(function (member) { return !here.has(member.id) && now - (member.leftAt || now) < FAREWELL_MS; })
      .map(function (member) { return Object.assign({}, member, { leftAt: member.leftAt || now }); });
    return out.concat(leaving).sort(function (a, b) { return a.actor - b.actor; });
  }

  /** The panel split in `count` tiles: { x, y, width, height } in metres, centred on the panel. */
  function layoutTiles(count, width, height) {
    let rows = { 1: [1], 2: [2], 4: [2, 2], 5: [3, 2], 6: [3, 3] }[count];
    let halfW = (width - GAP) / 2;
    let halfH = (height - GAP) / 2;
    if (count === 3) {
      // The main agent keeps the whole height; its two sub-agents share the other half.
      let side = (halfW + GAP) / 2;
      let up = (halfH + GAP) / 2;
      return [
        { x: -side, y: 0, width: halfW, height: height },
        { x: side, y: up, width: halfW, height: halfH }, { x: side, y: -up, width: halfW, height: halfH }
      ];
    }
    let cellW = (width - (GAP * (rows[0] - 1))) / rows[0];
    let cellH = (height - (GAP * (rows.length - 1))) / rows.length;
    let tiles = [];
    rows.forEach(function (columns, row) {
      for (let column = 0; column < columns; column += 1) {
        tiles.push({
          x: (column - ((columns - 1) / 2)) * (cellW + GAP), y: (((rows.length - 1) / 2) - row) * (cellH + GAP),
          width: cellW, height: cellH
        });
      }
    });
    return tiles;
  }

  // ---- The face -----------------------------------------------------------------

  /** What the window shows: space, the same every time (no Math.random). */
  function spaceTexture(T) {
    let canvas = root.document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    let ctx = canvas.getContext('2d');
    let sky = ctx.createLinearGradient(0, 0, 512, 256);
    sky.addColorStop(0, '#0b1030');
    sky.addColorStop(0.55, '#1b2350');
    sky.addColorStop(1, '#0a0f26');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 512, 256);
    let seed = 7;
    let next = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let star = 0; star < 170; star += 1) {
      ctx.globalAlpha = 0.35 + (next() * 0.65);
      ctx.fillStyle = star % 7 ? '#ffffff' : '#bfdbfe';
      let size = next() > 0.9 ? 1.7 : 0.8;
      ctx.beginPath();
      ctx.arc(next() * 512, next() * 256, size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    let planet = ctx.createRadialGradient(338, 82, 4, 352, 96, 34);
    planet.addColorStop(0, '#e2e8f0');
    planet.addColorStop(1, '#475569');
    ctx.fillStyle = planet;
    ctx.beginPath();
    ctx.arc(352, 96, 26, 0, Math.PI * 2);
    ctx.fill();
    let texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    return texture;
  }

  /**
   * The cabin of the UFO behind the character, in units of its head (`u`):
   * a wall with a wide window onto space, its frame, the rim lamps of the
   * saucer, two consoles and the seat. paint(colour) tints it as its UFO is.
   */
  function buildCockpit(T, centre, u) {
    let cabin = new T.Group();
    cabin.position.copy(centre);
    cabin.scale.setScalar(u);
    let wall = new T.MeshStandardMaterial({ roughness: 0.75, metalness: 0.2, flatShading: true });
    let frame = new T.MeshStandardMaterial({ roughness: 0.4, metalness: 0.35 });
    let seat = new T.MeshStandardMaterial({ color: '#1e293b', roughness: 0.9 });
    let lamps = [new T.MeshBasicMaterial(), new T.MeshBasicMaterial()];
    let display = new T.MeshBasicMaterial();
    let add = function (geometry, material, x, y, z) {
      let mesh = new T.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      cabin.add(mesh);
      return mesh;
    };

    add(new T.PlaneGeometry(18, 9), new T.MeshBasicMaterial({ map: spaceTexture(T) }), 0, 0.6, -9);

    let opening = new T.Path();
    opening.absellipse(0, 0, 2.35, 1.12, 0, Math.PI * 2, false, 0);
    let panel = new T.Shape();
    panel.moveTo(-8, -6).lineTo(8, -6).lineTo(8, 6).lineTo(-8, 6).closePath();
    panel.holes.push(opening);
    add(new T.ShapeGeometry(panel, 40), wall, 0, 0.3, -3);
    let rim = add(new T.TorusGeometry(1, 0.045, 8, 56), frame, 0, 0.3, -2.97);
    rim.scale.set(2.35, 1.12, 1);
    [-1, 1].forEach(function (side) {
      // The ribs of the glass dome.
      let rib = add(new T.CylinderGeometry(0.035, 0.05, 2.2, 6), frame, side * 1.12, 0.3, -2.98);
      rib.rotation.z = side * 0.2;
      let desk = new T.Group();
      desk.position.set(side * 1.95, -0.95, -1.9);
      desk.rotation.y = -side * 0.5;
      cabin.add(desk);
      let body = new T.Mesh(new T.BoxGeometry(1.25, 0.75, 0.5), frame);
      let glass = new T.Mesh(new T.PlaneGeometry(0.62, 0.3), display);
      glass.position.set(-0.18, 0.1, 0.256);
      desk.add(body, glass);
      for (let key = 0; key < 4; key += 1) {
        let button = new T.Mesh(new T.CircleGeometry(0.045, 12), lamps[key % 2]);
        button.position.set(0.3 + ((key % 2) * 0.16), 0.18 - (Math.floor(key / 2) * 0.16), 0.256);
        desk.add(button);
      }
    });
    for (let lamp = 0; lamp < 17; lamp += 1) {
      let angle = Math.PI * (1.06 + ((lamp / 16) * 0.88));
      add(new T.SphereGeometry(0.05, 8, 6), lamps[lamp % 2], Math.cos(angle) * 2.66, 0.3 + (Math.sin(angle) * 1.4), -2.9);
    }
    add(new T.BoxGeometry(1.35, 1.5, 0.25), seat, 0, -0.95, -0.95);

    let glow = new T.PointLight('#ffffff', 3 * u * u, 0, 2);
    glow.position.set(0, 0.9, -1.3);
    cabin.add(glow);

    let tint = new T.Color();
    return {
      group: cabin,
      paint: function (color) {
        tint.set(color);
        wall.color.set('#263244').lerp(tint, 0.16);
        frame.color.set('#94a3b8').lerp(tint, 0.4);
        display.color.set('#0f172a').lerp(tint, 0.55);
        glow.color.copy(tint);
        this.tint = tint;
        this.blink(0);
      },
      /** The rim lamps, one in two, as the saucer's run around it. */
      blink: function (clock) {
        let beat = 0.5 + (Math.sin(clock * 2.4) * 0.5);
        lamps[0].color.set('#ffffff').lerp(tint, 0.35 + (beat * 0.45));
        lamps[1].color.set('#ffffff').lerp(tint, 0.8 - (beat * 0.45));
      }
    };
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
    set.background = new T.Color('#0a0f26');
    set.add(new T.HemisphereLight('#ffffff', '#475569', 2.1));
    let key = new T.DirectionalLight('#ffffff', 2.2);
    key.position.set(2, 4, 6);
    set.add(key);
    let model = gltf.scene;
    set.add(model);
    model.updateMatrixWorld(true);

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

    let cockpit = buildCockpit(T, centre, size.y);
    set.add(cockpit.group);
    let camera = new T.PerspectiveCamera(28, 16 / 9, 0.01, size.y * 40);

    // The painted part of the skin (the grey and black parts are the same on
    // everyone): a sub-agent's is tinted, the main agent keeps its own.
    let skin = [];
    let hsl = {};
    model.traverse(function (node) {
      [].concat(node.material || []).forEach(function (material) {
        if (!material.isMeshBasicMaterial && material.color?.getHSL(hsl).s > 0.25 && !skin.some(function (entry) { return entry.material === material; })) {
          skin.push({ material: material, color: material.color.clone() });
        }
      });
    });

    let mixer = new T.AnimationMixer(model);
    let clip = function (name) { return gltf.animations.find(function (entry) { return entry.name === name; }); };
    let action = function (found) { return found ? mixer.clipAction(found) : null; };
    let idle = action(clip(IDLE_CLIP));
    idle?.play();
    // The avatars' own goodbye, so that everybody waves alike (#1563).
    let waves = { hello: action(clip(WAVE_CLIP)), goodbye: action(root.CodeXRAvatarRuntime?.goodbyeClip?.(gltf.animations)) };
    [waves.hello, waves.goodbye].forEach(function (wave) { wave?.setLoop(T.LoopOnce, 1); });
    mixer.addEventListener('finished', function (event) { event.action.fadeOut(0.35); idle?.reset().fadeIn(0.35).play(); });

    // Linear half floats: an 8-bit linear target would band the dark backdrop.
    let target = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4 });
    return {
      scene: set, camera: camera, target: target, mixer: mixer, idle: idle, waves: waves, wave: null, gesture: 'hello',
      head: head, restHead: head.getWorldQuaternion(new T.Quaternion()), neck: new T.Quaternion(), brows: brows, mouth: mouth,
      mouthWidth: mouth.scale.x * size.x * 0.115,
      eased: { pitch: 0, yaw: 0, roll: 0, surprised: 0, sway: 0, mouth: 0 },
      euler: new T.Euler(), turn: new T.Quaternion(), clock: 0, greeted: false,
      cockpit: cockpit, skin: skin, centre: centre, unit: size.y, owner: ''
    };
  }

  /** #1168: the skin the person picked for the AI's robot, or null for its own colours. */
  function pickedSkin() {
    return (root.CodeXRAvatarRuntime?.SKINS || []).find(function (entry) { return entry.label.toLowerCase() === state.robot; })?.color || null;
  }

  /** The host's preferences; the next refresh shows them. */
  function applyPreferences(payload) {
    let given = payload?.agentFlow || {};
    state.wanted = given.aiFace !== false;
    state.robot = typeof given.aiRobot === 'string' ? given.aiRobot : 'original';
  }

  /** Gives a character to an agent: the colour of its cabin, and of its skin when it has one. */
  function dressFace(face, owner, color, skin) {
    let key = [owner, color, skin].join('|');
    if (face.owner === key) { return; }
    face.owner = key;
    face.cockpit.paint(color);
    face.skin.forEach(function (entry) {
      entry.material.color.copy(entry.color);
      if (skin) { entry.material.color.lerp(new (three().Color)(skin), TINT); }
    });
    // A new caller waves.
    face.greeted = false;
    face.gesture = 'hello';
    face.dirty = true;
  }

  /** Fits the picture to its tile; a narrow one is taken from further back, so the head is never cut. */
  function frameFace(face, width, height) {
    let aspect = width / height;
    let pixels = [Math.round(width * PIXELS_PER_METRE), Math.round(height * PIXELS_PER_METRE)];
    if (face.target.width === pixels[0] && face.target.height === pixels[1]) { return; }
    face.target.setSize(pixels[0], pixels[1]);
    let u = face.unit;
    face.camera.aspect = aspect;
    face.camera.position.set(face.centre.x, face.centre.y + (u * 0.02), face.centre.z + (u * 3.6 * Math.max(1, 1.25 / aspect)));
    face.camera.lookAt(face.centre.x, face.centre.y - (u * 0.16), face.centre.z);
    face.camera.updateProjectionMatrix();
    face.dirty = true;
  }

  function disposeFace(face) {
    face.target.dispose();
    face.scene.traverse(function (node) {
      node.geometry?.dispose?.();
      [].concat(node.material || []).forEach(function (material) { material.map?.dispose?.(); material.dispose?.(); });
    });
  }

  /** Makes characters, one at a time, until there are `wanted`. */
  function loadFaces(wanted) {
    let T = three();
    let assets = root.CodeXRAvatarRuntime?.getAssetManager?.();
    if (state.faces.length >= wanted || state.loading || Date.now() < state.faceRetryAt || !T?.GLTFLoader || !assets?.getState().available) { return; }
    state.loading = true;
    assets.load().then(function (url) {
      if (!url) { return null; }
      // A copy of its own: the avatars' models are tinted and posed by their owners.
      return new Promise(function (resolve, reject) { new T.GLTFLoader().load(url, resolve, undefined, reject); });
    }).then(function (gltf) {
      state.loading = false;
      if (!gltf) { return; }
      let face = buildFace(T, gltf);
      state.faceFailed = false;
      if (!state.timer) { disposeFace(face); return; }
      // Out of step with the others.
      face.clock = state.faces.length * 1.7;
      face.mixer.update(face.clock);
      state.faces.push(face);
      refresh();
    }).catch(function (error) {
      // No face: the screen keeps its own "Share a screen" panel.
      state.loading = false;
      state.faceFailed = true;
      // The network may come back: refresh() asks again after a while.
      state.faceRetryAt = Date.now() + FACE_RETRY_MS;
      root.console?.warn?.('[CodeXR][AgentCall] The avatar could not be shown:', error?.message || error);
    });
  }

  function greet(face) {
    face.greeted = true;
    face.wave = face.waves[face.gesture] || face.waves.hello;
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
    face.cockpit?.blink(face.clock);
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
        let back = new T.Mesh(new T.PlaneGeometry(this.data.width, this.data.height), new T.MeshBasicMaterial({ color: '#0b1220' }));
        this.mesh = new T.Group();
        this.mesh.add(back);
        this.back = back;
        this.pictures = [];
        for (let index = 0; index < MAX_TILES; index += 1) {
          let picture = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ color: '#141e2e', toneMapped: false }));
          picture.position.z = 0.004;
          picture.visible = false;
          picture.userData = { since: index * 11, still: 0, phase: '' };
          this.pictures.push(picture);
          this.mesh.add(picture);
        }
        this.el.setObject3D('mesh', this.mesh);
        this.frustum = new T.Frustum();
        this.matrix = new T.Matrix4();
      },
      remove: function () {
        this.el.removeObject3D('mesh');
        [this.back].concat(this.pictures).forEach(function (mesh) { mesh.geometry.dispose(); mesh.material.dispose(); });
      },
      onScreen: function () {
        for (let node = this.el.object3D; node; node = node.parent) { if (!node.visible) { return false; } }
        let camera = this.el.sceneEl.camera;
        // A headset has a wider view than the scene camera's: there, always drawn.
        if (!camera || this.el.sceneEl.renderer.xr.isPresenting) { return true; }
        this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        return this.frustum.intersectsObject(this.back);
      },
      tick: function (_time, delta) {
        if (!state.active) { return; }
        let presence = readPresence();
        state.level = Number(presence?.level) || 0;
        let phase = phaseOf(presence, state.chat);
        if (phase !== state.phase) { state.phase = phase; arrange(); }
        let elapsed = Math.min(delta || 0, 250);
        let onScreen = null;
        let boxes = layoutTiles(Math.max(1, state.tiles.length), this.data.width, this.data.height);
        for (let index = 0; index < MAX_TILES; index += 1) {
          let picture = this.pictures[index];
          let tile = state.tiles[index];
          picture.visible = !!tile;
          if (!tile) { continue; }
          let box = boxes[index];
          picture.position.x = box.x;
          picture.position.y = box.y;
          picture.scale.set(box.width, box.height, 1);
          let clock = picture.userData;
          clock.since += elapsed;
          let calm = index > 0 || tile.phase === 'idle' || tile.phase === 'working';
          if (clock.since < (calm ? CALM_FRAME_MS : FRAME_MS)) { continue; }
          if (onScreen === null) { onScreen = this.onScreen(); }
          if (onScreen && tile.face) { this.draw(picture, tile, box, index ? 0 : state.level); }
          clock.since = 0;
        }
      },
      /** One new picture of one tile, unless it has settled. */
      draw: function (picture, tile, box, level) {
        let face = tile.face;
        let clock = picture.userData;
        frameFace(face, box.width, box.height);
        if (picture.material.map !== face.target.texture) {
          picture.material.map = face.target.texture;
          picture.material.color.set('#ffffff');
          picture.material.needsUpdate = true;
          face.dirty = true;
        }
        if (!face.greeted) { greet(face); }
        let moving = animateFace(face, tile.phase, level, clock.since / 1000, common().prefersReducedMotion());
        clock.still = moving || face.dirty || tile.phase !== clock.phase ? 0 : clock.still + clock.since;
        clock.phase = tile.phase;
        face.dirty = false;
        // Settled (someone is talking to it): the last picture stands, at no cost.
        if (clock.still > SETTLE_MS) { return; }
        drawFace(this.el.sceneEl.renderer, face);
      }
    });
  }

  /** Name and state of a tile, bottom left as in any call. */
  function buildBar(container) {
    let entity = common().createEntity;
    let bar = entity('a-entity', { visible: 'false' });
    let plate = entity('a-plane', { width: 2.7, height: 0.46, position: '1.35 0 0', material: 'color: #0b1220; opacity: 0.78; transparent: true; shader: flat' });
    let dot = entity('a-circle', { radius: 0.06, position: '0.17 -0.1 0.004', material: 'color: #94a3b8; shader: flat' });
    let name = entity('a-text', { value: '', color: '#f8fafc', width: 2.9, 'wrap-count': 34, position: '0.11 0.09 0.004', align: 'left', baseline: 'center' });
    let caption = entity('a-text', { value: '', color: '#cbd5e1', width: 2.9, 'wrap-count': 40, position: '0.3 -0.1 0.004', align: 'left', baseline: 'center' });
    [plate, dot, name, caption].forEach(function (node) { bar.appendChild(node); });
    container.appendChild(bar);
    return { bar: bar, plate: plate, dot: dot, name: name, caption: caption, key: '' };
  }

  function buildPanel(container, design) {
    let pictures = common().createEntity('a-entity', {});
    pictures.setAttribute(COMPONENT, { width: design.width, height: design.height });
    container.appendChild(pictures);
    state.design = { width: design.width, height: design.height };
    state.slots = [];
    state.banner = buildBanner(container, design);
    renderGreeting();
    for (let index = 0; index < MAX_TILES; index += 1) { state.slots.push(buildBar(container)); }
    renderTexts();
  }

  /** Where a tile's bar goes and how much it can say: { x, y, scale, width, letters }. */
  function barOf(box, design) {
    let scale = box.width > 4 ? 1 : (box.height > 2 ? 0.7 : 0.66);
    let margin = 0.16 * scale;
    let corner = box.x + (box.width / 2) > (design.width / 2) - SHARE_CORNER && box.y - (box.height / 2) < 0.01 - (design.height / 2);
    let width = Math.min(2.7, (box.width - (2 * margin) - (corner ? SHARE_CORNER : 0)) / scale);
    return {
      x: box.x - (box.width / 2) + margin, y: box.y - (box.height / 2) + (0.36 * scale), scale: scale,
      width: width, letters: Math.floor((width - 0.2) / 0.082)
    };
  }

  function renderTexts() {
    if (!state.slots) { return; }
    let boxes = layoutTiles(Math.max(1, state.tiles.length), state.design.width, state.design.height);
    state.slots.forEach(function (slot, index) {
      let tile = state.tiles[index];
      let key = tile ? [state.tiles.length, tile.name, tile.caption, tile.phase].join('|') : '';
      if (key === slot.key) { return; }
      slot.key = key;
      slot.bar.setAttribute('visible', String(!!tile));
      if (!tile) { return; }
      let bar = barOf(boxes[index], state.design);
      slot.bar.setAttribute('position', bar.x + ' ' + bar.y + ' 0.012');
      slot.bar.setAttribute('scale', bar.scale + ' ' + bar.scale + ' 1');
      slot.plate.setAttribute('width', String(bar.width));
      slot.plate.setAttribute('position', (bar.width / 2) + ' 0 0');
      slot.name.setAttribute('value', common().sceneText(common().truncateText(tile.name, bar.letters)));
      slot.caption.setAttribute('value', common().sceneText(common().truncateText(tile.caption, bar.letters - 1)));
      slot.dot.setAttribute('material', 'color', tile.dot);
      slot.dot.setAttribute('visible', String(!!tile.caption));
    });
  }

  /** The tiles, from the chat, its crew and the voice: the main agent first. */
  function arrange() {
    let scene = root.document.querySelector('a-scene');
    let immersive = !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
    let chat = state.chat || {};
    let tiles = [{
      key: 'main', name: state.agent?.label || chat.agent || 'AI', phase: state.phase, dot: PHASES[state.phase].color,
      caption: captionOf(state.phase, { lang: state.lang, agent: state.agent, chats: state.chats, callable: state.callable, immersive: immersive, voiceOff: state.voiceOff, hears: state.hears, muted: state.muted })
    }];
    let shown = state.crew.slice(0, MAX_TILES - 1);
    let more = state.crew.length - shown.length;
    shown.forEach(function (member, index) {
      tiles.push({
        key: member.id, phase: crewPhase(member), caption: crewCaption(member, state.lang), dot: member.color, color: member.color,
        name: (more > 0 && index === shown.length - 1 ? '+' + more + ' ' : '') + member.label
      });
    });
    // A character stays with its agent when another tile opens or closes.
    let free = state.faces.slice(1);
    tiles.forEach(function (tile, index) {
      let at = index ? free.findIndex(function (face) { return face.tile === tile.key; }) : -1;
      tile.face = index ? (at < 0 ? null : free.splice(at, 1)[0]) : state.faces[0];
    });
    tiles.forEach(function (tile, index) {
      if (!tile.face) { tile.face = free.shift() || null; }
      if (!tile.face) { return; }
      tile.face.tile = tile.key;
      dressFace(tile.face, (chat.id || '') + '/' + tile.key, tile.color || chat.color || PHASES.speaking.color, index ? tile.color : pickedSkin());
    });
    state.tiles = tiles;
    renderTexts();
  }

  // ---- The greeting (#1200) ---------------------------------------------------------

  /** Kept by the browser under `key`: what is there, and `value` from now on when given. */
  function kept(storage, key, value) {
    try {
      let before = root[storage].getItem(key);
      if (value) { root[storage].setItem(key, value); }
      return before;
    } catch (error) { return null; /* private mode */ }
  }

  /** Follows the room's greetings, and asks for this person's once they are looking and can hear it: with their first click if the browser wants one. */
  function meet() {
    let client = root.CodeXRCollaborationRuntime?.getClient?.(root);
    if (typeof client?.onMessage !== 'function') { return; }
    if (state.client !== client) {
      state.stopGreetings?.();
      state.client = client;
      let stops = [
        client.onMessage('agent-greeting', function (message) { showGreeting(message?.payload); }),
        client.onMessage('avatar-wave', waveBack)
      ];
      state.stopGreetings = function () { stops.forEach(function (stop) { stop(); }); };
    }
    if (state.asked || root.document?.visibilityState === 'hidden' || !client.getState?.().peerId || root.CodeXRVoiceRuntime?.canSound?.() === false) { return; }
    // The tab keeps its own id: a reload is not a new arrival.
    let tab = kept('sessionStorage', TAB_KEY) || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    // Back under the name they had: a random one changes each time, and "welcome back" to a new name is nobody's.
    // Not counting the number that tells two of the same name apart.
    let name = String(client.getParticipant?.(client.getState().peerId)?.displayName || '').replace(/ \d+$/, '');
    let sent = client.sendMessage('agent-greet-me', { lang: state.lang, tab: tab, back: !!name && kept('localStorage', MET_KEY) === name });
    if (sent === false) { return; }
    state.asked = true;
    kept('sessionStorage', TAB_KEY, tab);
    kept('localStorage', MET_KEY, name);
  }

  function showGreeting(payload) {
    let text = String(payload?.text || '').slice(0, 120);
    if (!text || !state.active) { return; }
    state.greeting = { text: text, until: Date.now() + GREETING_MS };
    if (state.faces[0]) { askToWave(state.faces[0], 'hello'); }
    renderGreeting();
  }

  function askToWave(face, gesture) {
    face.gesture = gesture;
    face.greeted = false;
    face.dirty = true;
  }

  /** #1563: somebody in the room waves: the AI, and whoever is out working for it, wave back. */
  function waveBack() {
    if (!state.active) { return; }
    state.tiles.forEach(function (tile) {
      if (tile.face && !tile.face.wave?.isRunning()) { askToWave(tile.face, 'goodbye'); }
    });
  }

  /** The words over the face, along the top of the panel, until they have been said and read. */
  function renderGreeting() {
    if (state.greeting && Date.now() > state.greeting.until && state.phase !== 'speaking') { state.greeting = null; }
    if (!state.banner) { return; }
    let text = state.greeting ? state.greeting.text : '';
    if (state.banner.text === text) { return; }
    state.banner.text = text;
    state.banner.bar.setAttribute('visible', String(!!text));
    if (!text) { return; }
    let width = Math.min(state.design.width - 0.3, (text.length * 0.088) + 0.4);
    state.banner.plate.setAttribute('width', String(width));
    state.banner.words.setAttribute('value', common().sceneText(text));
  }

  function buildBanner(container, design) {
    let entity = common().createEntity;
    let bar = entity('a-entity', { visible: 'false', position: '0 ' + ((design.height / 2) - 0.32) + ' 0.014' });
    let plate = entity('a-plane', { width: 1, height: 0.36, material: 'color: #0b1220; opacity: 0.82; transparent: true; shader: flat' });
    let words = entity('a-text', { value: '', color: '#f8fafc', width: 4.4, 'wrap-count': 52, position: '0 0 0.004', align: 'center', baseline: 'center' });
    bar.appendChild(plate);
    bar.appendChild(words);
    container.appendChild(bar);
    return { bar: bar, plate: plate, words: words, text: '' };
  }

  /** Who is on the table and with whom one can talk; decides whether the call is on. */
  function refresh() {
    let chat = root.CodeXRAgentFlowRuntime?.representedChat?.() || null;
    let before = chat && chat.id === state.chat?.id ? state.crew : [];
    state.chat = chat;
    state.crew = chat ? crewNow(before, chat.crew || [], Date.now()) : [];
    if (chat && state.wanted) {
      loadFaces(Math.min(MAX_TILES, 1 + state.crew.length));
      let voice = root.CodeXRVoiceRuntime;
      state.agent = readPresence()?.agent || null;
      let seen = voice?.getState?.();
      state.chats = seen?.agents?.length || 0;
      state.voiceOff = !!seen?.disabledByHost;
      state.hears = !!seen?.hears;
      state.muted = seen?.readAloud === false;
      state.callable = !!seen?.callable;
      state.lang = seen?.lang === 'es' ? 'es' : 'en';
    }
    let active = !!chat && !!state.faces[0] && state.wanted;
    if (active) { arrange(); }
    if (active !== state.active) {
      state.active = active;
      screen()?.setIdleContentActive?.(active);
    }
    if (active) { meet(); renderGreeting(); }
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
    state.stopGreetings?.();
    state.stopGreetings = null;
    state.client = null;
    state.active = false;
    screen()?.setIdleContent?.(null);
    screen()?.setIdleContentActive?.(false);
    state.slots = null;
    state.banner = null;
    state.greeting = null;
    state.tiles = [];
    state.crew = [];
    state.faces.forEach(disposeFace);
    state.faces = [];
  }

  root.CodeXRAgentCallRuntime = {
    mount: mount,
    destroy: destroy,
    getState: function () {
      return {
        mounted: !!state.timer,
        active: state.active,
        shown: state.active && !!screen()?.isIdleContentShown?.(),
        faceReady: !!state.faces[0],
        faceFailed: state.faceFailed,
        phase: state.phase,
        level: state.level,
        mouth: state.faces[0] ? state.faces[0].eased.mouth : 0,
        caption: state.tiles[0] ? state.tiles[0].name + '|' + state.tiles[0].caption : '',
        tiles: state.tiles.map(function (tile) { return { key: tile.key, name: tile.name, caption: tile.caption, phase: tile.phase, color: tile.color || state.chat?.color || '', ready: !!tile.face }; }),
        greeting: state.greeting ? state.greeting.text : '',
        chat: state.chat,
        robot: state.robot
      };
    },
    __testing: { crewNow: crewNow, crewPhase: crewPhase, crewCaption: crewCaption, layoutTiles: layoutTiles, barOf: barOf, MAX_TILES: MAX_TILES, FAREWELL_MS: FAREWELL_MS, phaseOf: phaseOf, captionOf: captionOf, readPresence: readPresence, loadFaces: loadFaces, FACE_RETRY_MS: FACE_RETRY_MS, animateFace: animateFace, POSES: POSES, state: state, refresh: refresh, applyPreferences: applyPreferences, meet: meet, waveBack: waveBack, showGreeting: showGreeting }
  };

  if (root.document) {
    if (root.document.readyState === 'loading') { root.document.addEventListener('DOMContentLoaded', mount, { once: true }); }
    else { mount(); }
  }
})(typeof window !== 'undefined' ? window : this);
