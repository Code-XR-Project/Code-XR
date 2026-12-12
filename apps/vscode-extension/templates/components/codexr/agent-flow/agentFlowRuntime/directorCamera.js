// == agentFlowRuntime.js | directorCamera (assembled per manifest.json; see COMPONENTS.md) ==
  // The Director camera (#620, docs/agent-flow/director.md): on a desktop
  // screen it flies the viewer's camera to wherever the action is while a
  // session replays or runs live. The planner (directorPlanner.js) picks the
  // shot; this part finds the subject in the scene, eases the camera there
  // (a flight with a gentle arc on a cut, then a soft follow) and writes the
  // pose onto the rig. Off by default: the controller's Director button or
  // the C key turn it on. Any camera input of the viewer's own (a drag, the
  // wheel, a movement key, anything that moved the rig) hands the camera
  // back at once, and it is never on inside an immersive session (entering
  // one puts the rig back where the Director found it). Reduced
  // motion cuts instead of flying. Nothing here allocates per frame.
  // The mover itself (reading the camera, the eased arc, the soft follow,
  // writing the pose into look-controls, telling its writes from the
  // viewer's) is the shared one of CodeXRCommonRuntime.createCameraMover
  // (#635, docs/xr/fly-to.md), the same one every "fly to" uses.

  var DIRECTOR_MOVE_KEYS = { w: 1, a: 1, s: 1, d: 1, q: 1, e: 1, arrowup: 1, arrowdown: 1, arrowleft: 1, arrowright: 1, pageup: 1, pagedown: 1 };
  var DIRECTOR_FOLLOW_MS = 420;
  var DIRECTOR_DRAG_PX = 4;
  var DIRECTOR_NOTICE_MS = 2600;

  var director = {
    enabled: false,
    planner: null,
    view: null,
    seenIndex: null,
    shot: null,
    reason: '',
    // Table-local poses: where the camera is (cur), where the shot wants it
    // (goal), and the flight between them. Once the shared mover exists
    // these are its own objects (directorMover()).
    cur: { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 },
    goal: { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 },
    subject: { x: 0, y: 0, z: 0 },
    flight: { t: 1, ms: 0, lift: 0, arc: 0 },
    placed: false,
    written: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, valid: false },
    mover: null,
    drag: null,
    badge: null,
    badgeLabel: null,
    badgeText: '',
    noticeUntil: 0,
    listening: false,
    // #679: the world pose the camera had when the Director took it, and how
    // the last turn-off went home ('flying', 'cut', 'kept', 'immersive' or a
    // refusal). homeRig is the rig's own pose at that moment: entering a
    // headset session puts the rig back there at once (#707).
    home: null,
    homeRig: null,
    homing: ''
  };

  /** The shared camera mover (CodeXRCommonRuntime), created on first use with the Director's own pacing; null without the common runtime. */
  function directorMover() {
    var common = root.CodeXRCommonRuntime;
    if (!director.mover && typeof common?.createCameraMover === 'function') {
      var mover = common.createCameraMover({ ease: directorEase, flightMs: directorFlightMs, followMs: DIRECTOR_FOLLOW_MS });
      director.mover = mover;
      director.cur = mover.cur;
      director.goal = mover.goal;
      director.flight = mover.flight;
      director.written = mover.written;
    }
    return director.mover;
  }

  function isImmersiveScene() {
    var common = root.CodeXRCommonRuntime;
    if (typeof common?.isImmersiveScene === 'function') { return common.isImmersiveScene(sceneEl()); }
    var scene = sceneEl();
    return scene?.is?.('vr-mode') === true || scene?.is?.('ar-mode') === true || scene?.renderer?.xr?.isPresenting === true;
  }

  function directorReducedMotion() {
    return !state.motion || prefersReducedMotion();
  }

  /** The camera entity, the entity the director moves (its rig, or itself) and its look-controls when they drive it. */
  function directorRig() {
    return root.CodeXRCommonRuntime?.cameraRig?.(sceneEl()) || null;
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
    // #681: at the top centre, over the Director's control bar (directorControls.js).
    var hudRoot = ensureDirectorHudRoot();
    if (!hudRoot) { return null; }
    var badge = doc().createElement('div');
    badge.setAttribute('data-testid', 'agent-flow-director-badge');
    badge.setAttribute('role', 'status');
    badge.style.cssText = 'pointer-events:none;'
      + 'max-width:min(92vw,720px);padding:7px 14px;border-radius:999px;background:rgba(8,15,30,.82);color:#e2e8f0;'
      + 'border:1px solid rgba(16,185,129,.7);font:600 13px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;'
      + 'align-items:center;gap:8px;white-space:nowrap;display:none';
    badge.appendChild(clapperIcon());
    var label = doc().createElement('span');
    label.style.cssText = 'overflow:hidden;text-overflow:ellipsis';
    badge.appendChild(label);
    hudRoot.insertBefore(badge, hudRoot.firstChild);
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
      setBadge('Director off \u00b7 ' + (director.reason === 'immersive' ? 'not available in VR / AR' : 'you have the camera (C to resume, Q / E to go down / up)'));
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
      // #679: remember where the viewer was, to take them back there.
      director.home = root.CodeXRCommonRuntime?.readCameraPose?.() || null;
      director.homeRig = root.CodeXRCommonRuntime?.readRigPose?.() || null;
      director.homing = '';
      resetDirectorShots();
    } else {
      handBackLook();
      restoreDirectorShot();
      returnDirectorHome();
      director.noticeUntil = director.reason === 'user' || director.reason === 'closed' ? 0 : now() + DIRECTOR_NOTICE_MS;
    }
    refreshBadge(now());
    renderDirectorControls(true);
    renderPanel();
    return want;
  }

  function toggleDirector() { return setDirector(!director.enabled, 'user'); }

  /**
   * #679: turned off on purpose (C, its button, a command, the session
   * closed), the camera flies back to where it was when the Director took
   * it: the desktop rig cannot fly, so a Director shot high above the city
   * used to leave the viewer stranded up there. Taken by hand (a drag, the
   * wheel, a movement key) it stays where the viewer grabbed it. Entering
   * a headset session puts the rig back at once where it stood before the
   * Director took it (#707): the last shot can hang over, or sit inside, the
   * table, and the immersive rig keeps whatever pose the session starts from
   * as the one to restore on exit. Reduced motion cuts.
   */
  function returnDirectorHome() {
    var home = director.home;
    var homeRig = director.homeRig;
    director.home = null;
    director.homeRig = null;
    if (director.reason === 'immersive' && homeRig) {
      director.homing = root.CodeXRCommonRuntime?.restoreRigPose?.(homeRig) ? 'immersive' : 'kept';
      return;
    }
    if (!home || (director.reason !== 'user' && director.reason !== 'closed')) {
      director.homing = home ? 'kept' : '';
      return;
    }
    var flyHome = root.CodeXRCommonRuntime?.flyCameraToPose;
    if (typeof flyHome !== 'function') { director.homing = 'no-runtime'; return; }
    var outcome = flyHome(home, { reduced: directorReducedMotion(), label: 'Director: back to your view' });
    director.homing = outcome?.reason || '';
  }

  /** The director's own bookkeeping; where the camera goes next is returnDirectorHome's call. */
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
      disposeDirectorHud();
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

  /** One frame of the director (from tickView). */
  function tickDirector(v, dt, time) {
    if (!director.enabled) {
      if (director.badgeText) { refreshBadge(now()); }
      return;
    }
    if (isImmersiveScene()) { setDirector(false, 'immersive'); return; }
    var rig = directorRig();
    var mover = directorMover();
    if (!rig || !mover) { return; }
    if (mover.movedByViewer(rig)) { setDirector(false, 'manual'); return; }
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
      mover.read(rig, v.group);
      director.placed = true;
      mover.start(reduced);
    } else if (decision.changed) {
      mover.start(reduced);
    }
    // Reduced motion: the camera only moves on a cut, and then it jumps.
    if (!reduced) { mover.advance(dt); }
    mover.apply(rig, v.group);
    clearDirectorShot(v);
    renderDirectorControls(false);
    refreshBadge(clock);
  }

  function directorSnapshot() {
    return {
      enabled: director.enabled,
      reason: director.reason,
      shot: director.shot ? { key: director.shot.key, kind: director.shot.kind, label: director.shot.label } : null,
      cuts: director.planner ? director.planner.snapshot().cuts : 0,
      flying: director.flight.t < 1,
      moves: director.mover ? director.mover.moves : 0,
      badge: director.badgeText,
      homing: director.homing,
      hud: directorHudSnapshot(),
      // Table-local metres: where the camera is and where the shot wants it.
      cur: Object.assign({}, director.cur),
      goal: Object.assign({}, director.goal),
      subject: Object.assign({}, director.subject)
    };
  }
