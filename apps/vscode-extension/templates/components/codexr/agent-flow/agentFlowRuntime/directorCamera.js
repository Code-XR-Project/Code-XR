// == agentFlowRuntime.js | directorCamera (assembled per manifest.json; see COMPONENTS.md) ==
  // The Director camera (#620, docs/agent-flow/director.md): on a desktop
  // screen it flies the viewer's camera to wherever the action is while a
  // session replays or runs live. The planner (directorPlanner.js) picks the
  // shot; this part finds the subject in the scene, eases the camera there
  // (a flight with a gentle arc on a cut, then a soft follow) and writes the
  // pose onto the rig. Off by default: the controller's Director button or
  // the C key turn it on. Any camera input of the viewer's own (a drag, the
  // wheel, a movement key, anything that moved the rig) hands the camera
  // back at once, and it is never on inside an immersive session. Reduced
  // motion cuts instead of flying. Nothing here allocates per frame.

  var DIRECTOR_MOVE_KEYS = { w: 1, a: 1, s: 1, d: 1, q: 1, e: 1, arrowup: 1, arrowdown: 1, arrowleft: 1, arrowright: 1, pageup: 1, pagedown: 1 };
  var DIRECTOR_FOLLOW_MS = 420;
  var DIRECTOR_DRAG_PX = 4;
  var DIRECTOR_NOTICE_MS = 2600;
  var DIRECTOR_EPSILON = 1e-4;

  var director = {
    enabled: false,
    planner: null,
    view: null,
    seenIndex: null,
    shot: null,
    reason: '',
    // Table-local poses: where the camera is (cur), where the flight left
    // (from) and where the shot wants it (goal).
    cur: { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 },
    from: { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 },
    goal: { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 },
    subject: { x: 0, y: 0, z: 0 },
    flight: { t: 1, ms: 0, lift: 0, arc: 0 },
    placed: false,
    // What the director last wrote, to tell its own moves from the viewer's.
    written: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, valid: false },
    vecA: null,
    vecB: null,
    drag: null,
    badge: null,
    badgeLabel: null,
    badgeText: '',
    noticeUntil: 0,
    listening: false,
    moves: 0
  };

  function directorVectors() {
    var T = three();
    if (!director.vecA && T) {
      director.vecA = new T.Vector3();
      director.vecB = new T.Vector3();
    }
    return !!director.vecA;
  }

  function isImmersiveScene() {
    var scene = sceneEl();
    return scene?.is?.('vr-mode') === true || scene?.is?.('ar-mode') === true || scene?.renderer?.xr?.isPresenting === true;
  }

  function directorReducedMotion() {
    return !state.motion || prefersReducedMotion();
  }

  /** The camera entity, the entity the director moves (its rig, or itself) and its look-controls when they drive it. */
  function directorRig() {
    var scene = sceneEl();
    var head = scene?.camera?.el || doc()?.querySelector?.('[camera]') || null;
    if (!head?.object3D) { return null; }
    var parent = head.parentEl && head.parentEl !== scene && head.parentEl.object3D ? head.parentEl : null;
    var look = head.components?.['look-controls'];
    var lookOn = !!(look?.pitchObject && look?.yawObject && look.data?.enabled !== false);
    return { head: head, body: parent || head, look: lookOn ? look : null };
  }

  // ---- badge --------------------------------------------------------------

  var SVG_NS = 'http://www.w3.org/2000/svg';

  /** A small clapperboard, drawn (the plugin's text sources carry no emoji). */
  function clapperIcon() {
    var svg = doc().createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'flex:none;display:block';
    [['path', { d: 'M1.5 6.5h13v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z', fill: '#10b981' }],
      ['path', { d: 'M1.2 3.4 13.6 1l.5 2.6L1.7 6z', fill: '#e2e8f0' }],
      ['path', { d: 'm3.6 2.9 1.9 2.4M7.2 2.2l1.9 2.4M10.8 1.5l1.9 2.4', stroke: '#0b1220', 'stroke-width': '1.2', fill: 'none' }]
    ].forEach(function (def) {
      var node = doc().createElementNS(SVG_NS, def[0]);
      Object.keys(def[1]).forEach(function (key) { node.setAttribute(key, def[1][key]); });
      svg.appendChild(node);
    });
    return svg;
  }

  function ensureBadge() {
    if (director.badge || !doc()?.body) { return director.badge; }
    var badge = doc().createElement('div');
    badge.setAttribute('data-testid', 'agent-flow-director-badge');
    badge.setAttribute('role', 'status');
    badge.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:30;pointer-events:none;'
      + 'max-width:min(92vw,720px);padding:7px 14px;border-radius:999px;background:rgba(8,15,30,.82);color:#e2e8f0;'
      + 'border:1px solid rgba(16,185,129,.7);font:600 13px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;'
      + 'align-items:center;gap:8px;white-space:nowrap;display:none';
    badge.appendChild(clapperIcon());
    var label = doc().createElement('span');
    label.style.cssText = 'overflow:hidden;text-overflow:ellipsis';
    badge.appendChild(label);
    doc().body.appendChild(badge);
    director.badge = badge;
    director.badgeLabel = label;
    return badge;
  }

  function setBadge(textValue) {
    var badge = ensureBadge();
    if (!badge) { return; }
    if (textValue === director.badgeText) { return; }
    director.badgeText = textValue;
    director.badgeLabel.textContent = textValue;
    badge.style.display = textValue ? 'flex' : 'none';
  }

  function refreshBadge(time) {
    if (director.enabled) {
      setBadge('Director \u00b7 ' + (director.shot?.label || 'waiting for a session'));
    } else if (time < director.noticeUntil) {
      setBadge('Director off \u00b7 ' + (director.reason === 'immersive' ? 'not available in VR / AR' : 'you have the camera (C to resume)'));
    } else {
      setBadge('');
    }
  }

  // ---- on / off -----------------------------------------------------------

  function resetDirectorShots() {
    director.planner = createDirectorPlanner();
    director.seenIndex = null;
    director.shot = null;
    director.placed = false;
    director.written.valid = false;
    director.flight.t = 1;
  }

  /** Turns the director on or off; `reason` says why it went off ('user', 'manual', 'immersive', 'closed'). */
  function setDirector(enabled, reason) {
    var want = !!enabled;
    if (want && isImmersiveScene()) {
      director.reason = 'immersive';
      director.noticeUntil = now() + DIRECTOR_NOTICE_MS;
      setStatus('The Director camera is for desktop screens: not available in VR / AR.');
      refreshBadge(now());
      renderPanel();
      return false;
    }
    if (want === director.enabled) { return want; }
    director.enabled = want;
    director.reason = want ? '' : (reason || 'user');
    if (want) {
      resetDirectorShots();
    } else {
      handBackLook();
      director.noticeUntil = director.reason === 'user' || director.reason === 'closed' ? 0 : now() + DIRECTOR_NOTICE_MS;
    }
    refreshBadge(now());
    renderPanel();
    return want;
  }

  function toggleDirector() { return setDirector(!director.enabled, 'user'); }

  /** The rig keeps where the director left it; nothing to undo but the bookkeeping. */
  function handBackLook() {
    director.written.valid = false;
    director.drag = null;
  }

  function editableTarget(target) {
    var tag = String(target?.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!target?.isContentEditable;
  }

  function onDirectorKey(event) {
    if (!state.active || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || editableTarget(event.target)) { return; }
    var key = String(event.key || '').toLowerCase();
    if (key === 'c' && !event.repeat) {
      toggleDirector();
      return;
    }
    if (director.enabled && DIRECTOR_MOVE_KEYS[key]) { setDirector(false, 'manual'); }
  }

  function onDirectorWheel() {
    if (director.enabled) { setDirector(false, 'manual'); }
  }

  function onDirectorPointerDown(event) {
    director.drag = director.enabled ? { x: Number(event.clientX) || 0, y: Number(event.clientY) || 0 } : null;
  }

  function onDirectorPointerMove(event) {
    var drag = director.drag;
    if (!drag || !director.enabled) { return; }
    if (Math.abs((Number(event.clientX) || 0) - drag.x) + Math.abs((Number(event.clientY) || 0) - drag.y) > DIRECTOR_DRAG_PX) {
      setDirector(false, 'manual');
    }
  }

  function onDirectorPointerUp() { director.drag = null; }

  function onDirectorEnterImmersive() {
    if (director.enabled) { setDirector(false, 'immersive'); }
  }

  /** Installed once, from autoInit. */
  function bindDirectorInput() {
    if (director.listening || !doc()?.addEventListener) { return; }
    director.listening = true;
    doc().addEventListener('keydown', onDirectorKey);
    // On the scene element: the canvas is its child, so its events bubble
    // here whether or not the canvas exists yet.
    var bindScene = function () {
      var scene = sceneEl();
      if (!scene?.addEventListener) { return; }
      scene.addEventListener('enter-vr', onDirectorEnterImmersive);
      scene.addEventListener('wheel', onDirectorWheel, { passive: true });
      scene.addEventListener('pointerdown', onDirectorPointerDown);
      scene.addEventListener('touchmove', onDirectorWheel, { passive: true });
      root.addEventListener?.('pointermove', onDirectorPointerMove);
      root.addEventListener?.('pointerup', onDirectorPointerUp);
    };
    if (sceneEl()) { bindScene(); } else { doc().addEventListener('DOMContentLoaded', bindScene, { once: true }); }
    state.disposables.push(function () {
      doc()?.removeEventListener?.('keydown', onDirectorKey);
      var scene = sceneEl();
      scene?.removeEventListener?.('enter-vr', onDirectorEnterImmersive);
      scene?.removeEventListener?.('wheel', onDirectorWheel);
      scene?.removeEventListener?.('pointerdown', onDirectorPointerDown);
      scene?.removeEventListener?.('touchmove', onDirectorWheel);
      root.removeEventListener?.('pointermove', onDirectorPointerMove);
      root.removeEventListener?.('pointerup', onDirectorPointerUp);
      director.badge?.parentNode?.removeChild?.(director.badge);
      director.badge = null;
      director.badgeLabel = null;
      director.badgeText = '';
      director.listening = false;
    });
  }

  // ---- subjects and poses -------------------------------------------------

  /** Table-local point of the shot's subject into director.subject; false when it cannot be found. */
  function resolveDirectorSubject(v, shotValue) {
    var out = director.subject;
    var subject = shotValue?.subject;
    if (!subject || subject.type === 'city') { out.x = 0; out.y = skylineY(v) * 0.5; out.z = 0.1; return true; }
    if (subject.type === 'worker') {
      var worker = v.workers?.[subject.index];
      if (!worker?.group?.visible) { return false; }
      out.x = worker.group.position.x; out.y = worker.group.position.y; out.z = worker.group.position.z;
      return true;
    }
    if (subject.type === 'building') {
      var c = v.city?.state;
      var file = c?.files?.[subject.index];
      if (!file) { return false; }
      out.x = file.x; out.z = file.z;
      out.y = (c.baseY[subject.index] || 0) + Math.max(c.heights[subject.index] || 0, c.heightAnims[subject.index]?.to || 0, CITY.minHeight);
      // Its floors pulled out above the city (floorAccordion.js): frame the middle of the stack.
      var open = v.accordion;
      if (open && open.file === subject.index && open.layout && open.t > 0.05) {
        out.y = Math.max(out.y, ((c.baseY[subject.index] || 0) + open.layout.top) * 0.5);
      }
      return true;
    }
    if (subject.type === 'planet') {
      var planet = v.mcpSky?.planets?.[subject.index];
      if (!planet?.spot) { return false; }
      out.x = planet.spot.x; out.y = planet.spot.y; out.z = planet.spot.z;
      return true;
    }
    if (subject.type === 'pad' && subject.index > 0) {
      var pad = padSpot(v, subject.index);
      out.x = pad.x; out.y = pad.y + 0.05; out.z = pad.z;
      return true;
    }
    if (subject.type === 'pad' || subject.type === 'hangar') {
      var shape = hangarShape(v);
      out.x = shape.x + shape.length * 0.3; out.y = shape.height * 0.6; out.z = shape.z;
      return true;
    }
    if (subject.type === 'tower') {
      out.x = CONSOLE_PILLAR.x; out.y = CONSOLE_PILLAR.height; out.z = CONSOLE_PILLAR.z;
      return true;
    }
    return false;
  }

  function copyPose(to, from) {
    to.px = from.px; to.py = from.py; to.pz = from.pz;
    to.tx = from.tx; to.ty = from.ty; to.tz = from.tz;
  }

  /** Reads the camera's current world pose into director.cur (table-local), so the first flight leaves from where the viewer is. */
  function readCameraPose(v, rig) {
    var a = director.vecA;
    var b = director.vecB;
    var camera = rig.head.object3D;
    camera.updateMatrixWorld?.(true);
    camera.getWorldPosition(a);
    camera.getWorldDirection(b);
    // getWorldDirection is the camera's +z; it looks down -z.
    b.multiplyScalar(-2).add(a);
    v.group.worldToLocal(a);
    v.group.worldToLocal(b);
    var cur = director.cur;
    cur.px = a.x; cur.py = a.y; cur.pz = a.z;
    cur.tx = b.x; cur.ty = b.y; cur.tz = b.z;
  }

  /** Writes director.cur onto the rig (position) and the look-controls or the rig (orientation). */
  function applyDirectorPose(v, rig) {
    var a = director.vecA;
    var b = director.vecB;
    var cur = director.cur;
    v.group.updateMatrixWorld?.(true);
    a.set(cur.px, cur.py + director.flight.lift, cur.pz);
    b.set(cur.tx, cur.ty, cur.tz);
    v.group.localToWorld(a);
    v.group.localToWorld(b);
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    var dz = b.z - a.z;
    var yaw = Math.atan2(-dx, -dz);
    var pitch = Math.max(-1.45, Math.min(1.45, Math.atan2(dy, Math.sqrt(dx * dx + dz * dz))));
    var body = rig.body.object3D;
    var head = rig.head.object3D;
    if (rig.look) {
      // The rig keeps its own (yaw-only) turn; look-controls carry the rest,
      // so handing back is seamless: the viewer's next drag starts here.
      var lookYaw = yaw - (rig.body === rig.head ? 0 : body.rotation.y);
      rig.look.pitchObject.rotation.x = pitch;
      rig.look.yawObject.rotation.y = lookYaw;
      head.rotation.x = pitch;
      head.rotation.y = lookYaw;
      director.written.pitch = pitch;
      director.written.yaw = lookYaw;
    } else {
      body.rotation.order = 'YXZ';
      body.rotation.set(pitch, yaw, 0);
      if (rig.body !== rig.head) { head.rotation.set(0, 0, 0); }
      director.written.pitch = pitch;
      director.written.yaw = yaw;
    }
    // The camera stands at the eye: the rig sits that far below/behind it.
    if (rig.body !== rig.head) {
      body.updateMatrix?.();
      director.vecB.copy(head.position).applyEuler(body.rotation);
      a.sub(director.vecB);
    }
    if (body.parent && body.parent !== body.el?.sceneEl?.object3D) { body.parent.worldToLocal(a); }
    body.position.set(a.x, a.y, a.z);
    director.written.x = a.x; director.written.y = a.y; director.written.z = a.z;
    director.written.valid = true;
    director.moves += 1;
  }

  /** True when something other than the director moved the camera since its last write. */
  function cameraMovedByViewer(rig) {
    var w = director.written;
    if (!w.valid) { return false; }
    var p = rig.body.object3D.position;
    if (Math.abs(p.x - w.x) > DIRECTOR_EPSILON || Math.abs(p.y - w.y) > DIRECTOR_EPSILON || Math.abs(p.z - w.z) > DIRECTOR_EPSILON) { return true; }
    if (rig.look) {
      return Math.abs(rig.look.pitchObject.rotation.x - w.pitch) > DIRECTOR_EPSILON || Math.abs(rig.look.yawObject.rotation.y - w.yaw) > DIRECTOR_EPSILON;
    }
    var r = rig.body.object3D.rotation;
    return Math.abs(r.x - w.pitch) > DIRECTOR_EPSILON || Math.abs(r.y - w.yaw) > DIRECTOR_EPSILON;
  }

  function startFlight(reduced) {
    var cur = director.cur;
    var goal = director.goal;
    if (reduced) {
      copyPose(cur, goal);
      director.flight.t = 1;
      director.flight.lift = 0;
      return;
    }
    copyPose(director.from, cur);
    var dx = goal.px - cur.px;
    var dy = goal.py - cur.py;
    var dz = goal.pz - cur.pz;
    var distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    director.flight.t = 0;
    director.flight.ms = directorFlightMs(distance);
    director.flight.arc = Math.min(0.6, distance * 0.18);
  }

  function advanceFlight(dt) {
    var flight = director.flight;
    var cur = director.cur;
    var goal = director.goal;
    if (flight.t < 1) {
      flight.t = Math.min(1, flight.t + dt / flight.ms);
      var e = directorEase(flight.t);
      var from = director.from;
      // Towards the LIVE goal: a UFO that moves on during the flight is still met.
      cur.px = from.px + (goal.px - from.px) * e;
      cur.py = from.py + (goal.py - from.py) * e;
      cur.pz = from.pz + (goal.pz - from.pz) * e;
      cur.tx = from.tx + (goal.tx - from.tx) * e;
      cur.ty = from.ty + (goal.ty - from.ty) * e;
      cur.tz = from.tz + (goal.tz - from.tz) * e;
      flight.lift = Math.sin(Math.PI * flight.t) * (flight.arc || 0);
      return;
    }
    flight.lift = 0;
    var k = 1 - Math.exp(-dt / DIRECTOR_FOLLOW_MS);
    cur.px += (goal.px - cur.px) * k;
    cur.py += (goal.py - cur.py) * k;
    cur.pz += (goal.pz - cur.pz) * k;
    cur.tx += (goal.tx - cur.tx) * k;
    cur.ty += (goal.ty - cur.ty) * k;
    cur.tz += (goal.tz - cur.tz) * k;
  }

  /** One frame of the director (from tickView). */
  function tickDirector(v, dt, time) {
    if (!director.enabled) {
      if (director.badgeText) { refreshBadge(now()); }
      return;
    }
    if (isImmersiveScene()) { setDirector(false, 'immersive'); return; }
    var rig = directorRig();
    if (!rig || !directorVectors()) { return; }
    if (cameraMovedByViewer(rig)) { setDirector(false, 'manual'); return; }
    var clock = now();
    if (director.view !== v || !director.planner) {
      director.view = v;
      resetDirectorShots();
    }
    var index = v.cityState ? v.cityState.stepIndex : -1;
    if (index !== director.seenIndex) {
      var first = director.seenIndex === null;
      director.seenIndex = index;
      // The opening wide shot stays: the playhead the session opened on is not news.
      if (!first) { director.planner.observe(clock, directorShotForStep(v.timeline, index, v.files, v.dataset?.mcpServers, forecastStorms(v.forecastWeather?.forecast))); }
    }
    var decision = director.planner.update(clock);
    director.shot = decision.shot;
    var reduced = directorReducedMotion();
    if (!resolveDirectorSubject(v, decision.shot)) { resolveDirectorSubject(v, null); }
    var drift = reduced || decision.shot.kind !== 'establishing' ? 0 : Math.sin((time || clock) * 0.00011) * 0.3;
    directorPose(decision.shot.kind, director.subject.x, director.subject.y, director.subject.z, drift, director.goal);
    if (!director.placed) {
      readCameraPose(v, rig);
      director.placed = true;
      startFlight(reduced);
    } else if (decision.changed) {
      startFlight(reduced);
    }
    // Reduced motion: the camera only moves on a cut, and then it jumps.
    if (!reduced) { advanceFlight(dt); }
    applyDirectorPose(v, rig);
    refreshBadge(clock);
  }

  function directorSnapshot() {
    return {
      enabled: director.enabled,
      reason: director.reason,
      shot: director.shot ? { key: director.shot.key, kind: director.shot.kind, label: director.shot.label } : null,
      cuts: director.planner ? director.planner.snapshot().cuts : 0,
      flying: director.flight.t < 1,
      moves: director.moves,
      badge: director.badgeText,
      // Table-local metres: where the camera is and where the shot wants it.
      cur: Object.assign({}, director.cur),
      goal: Object.assign({}, director.goal),
      subject: Object.assign({}, director.subject)
    };
  }
