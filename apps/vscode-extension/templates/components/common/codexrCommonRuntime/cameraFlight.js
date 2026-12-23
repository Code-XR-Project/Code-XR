// == codexrCommonRuntime.js | cameraFlight (assembled per manifest.json; see COMPONENTS.md) ==
  // ---- One-shot "fly to" ---------------------------------------------------

  const fly = {
    mover: null,
    active: false,
    raf: 0,
    last: 0,
    rig: null,
    reason: 'idle',
    label: '',
    flights: 0,
    handBacks: 0,
    target: { x: 0, y: 0, z: 0 },
    listening: false,
    watcher: null,
    onEnd: null
  };

  /**
   * A boats tree re-rooted at the analysed folder. Folder rows split their
   * full `filePath` (`/home/ana/proj/src/a.ts`, the shared tree contract,
   * chartPresentation.ts), so the tree starts at `home` and every folder above
   * the project became an empty terrace around the city. When every row's
   * split field ends with its own `relativePath` and all agree on the prefix
   * (the analysed folder), the single-child chain down to that folder is
   * dropped and the folder is the one top district. Nodes are returned as
   * they are (uid, name, data): only the levels above the folder go. Any row
   * that does not fit (no relativePath, another prefix, a file analysis'
   * `treePath`) leaves the tree unchanged.
   */
  function rerootBoatsTree(tree, rows, field) {
    if (!Array.isArray(tree) || tree.length !== 1 || !Array.isArray(rows) || !rows.length || !field) { return tree; }
    let rootParts = null;
    for (const row of rows) {
      const relative = String(row?.relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
      const parts = String(row?.[field] || '').split('/').filter(Boolean);
      if (!relative.length || parts.length <= relative.length) { return tree; }
      const offset = parts.length - relative.length;
      for (let index = 0; index < relative.length; index++) {
        if (parts[offset + index] !== relative[index]) { return tree; }
      }
      const prefix = parts.slice(0, offset);
      if (!rootParts) { rootParts = prefix; } else if (prefix.join('/') !== rootParts.join('/')) { return tree; }
    }
    if (!rootParts || rootParts.length < 2) { return tree; }
    let node = tree[0];
    for (let depth = 0; depth < rootParts.length; depth++) {
      if (!node || String(node.name) !== rootParts[depth] || !Array.isArray(node.children)) { return tree; }
      if (depth < rootParts.length - 1) {
        if (node.children.length !== 1) { return tree; }
        node = node.children[0];
      }
    }
    return [node];
  }

  /** True when a key event's target is a text field (input, textarea, select, contenteditable): page shortcuts must leave it alone. */
  function isEditableTarget(target) {
    const tag = String(target?.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!target?.isContentEditable;
  }

  /**
   * watchViewerTakeover(scene, { active(), onTakeover(reason), acceptKey(event) }) (#925)
   *   -> { unbind(), resetDrag() }
   * The one "the viewer took the camera" detector of every automatic camera
   * (this flight, the forecast briefing tour, the Agent Flow Director).
   * While active() is true it calls onTakeover('manual') on a movement key
   * (WASD/QE, arrows, Page Up/Down; no Ctrl/Meta/Alt, not typed in a text
   * field, and acceptKey(event) when given), the wheel, a touch move or a
   * drag of more than VIEWER_DRAG_PX, and onTakeover('immersive') on
   * enter-vr. Listens on the scene element (the canvas is its child, so its
   * events bubble there), the document (keys) and the window (pointer moves
   * and releases outside the canvas).
   */
  function watchViewerTakeover(scene, options) {
    const o = options || {};
    if (!doc()?.addEventListener || !scene?.addEventListener) { return null; }
    const active = function () { return typeof o.active === 'function' && !!o.active(); };
    let drag = null;
    const takeover = function (reason) {
      drag = null;
      if (typeof o.onTakeover === 'function') { o.onTakeover(reason); }
    };
    const onKey = function (event) {
      if (!active() || event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) { return; }
      if (typeof o.acceptKey === 'function' && !o.acceptKey(event)) { return; }
      if (VIEWER_MOVE_KEYS[String(event.key || '').toLowerCase()]) { takeover('manual'); }
    };
    const onWheel = function () { if (active()) { takeover('manual'); } };
    const onPointerDown = function (event) {
      drag = active() ? { x: Number(event.clientX) || 0, y: Number(event.clientY) || 0 } : null;
    };
    const onPointerMove = function (event) {
      if (!drag || !active()) { return; }
      if (Math.abs((Number(event.clientX) || 0) - drag.x) + Math.abs((Number(event.clientY) || 0) - drag.y) > VIEWER_DRAG_PX) {
        takeover('manual');
      }
    };
    const onPointerUp = function () { drag = null; };
    const onEnterImmersive = function () { if (active()) { takeover('immersive'); } };
    const target = doc();
    target.addEventListener('keydown', onKey);
    scene.addEventListener('enter-vr', onEnterImmersive);
    scene.addEventListener('wheel', onWheel, { passive: true });
    scene.addEventListener('pointerdown', onPointerDown);
    scene.addEventListener('touchmove', onWheel, { passive: true });
    root.addEventListener?.('pointermove', onPointerMove);
    root.addEventListener?.('pointerup', onPointerUp);
    return {
      unbind: function () {
        drag = null;
        target.removeEventListener?.('keydown', onKey);
        scene.removeEventListener?.('enter-vr', onEnterImmersive);
        scene.removeEventListener?.('wheel', onWheel);
        scene.removeEventListener?.('pointerdown', onPointerDown);
        scene.removeEventListener?.('touchmove', onWheel);
        root.removeEventListener?.('pointermove', onPointerMove);
        root.removeEventListener?.('pointerup', onPointerUp);
      },
      resetDrag: function () { drag = null; },
    };
  }

  // #352: another local view handed this one its camera (collaboration runtime, selfView.js).
  function onFlightFollowed() { if (fly.active) { endCameraFlight('followed'); } }

  function bindFlightInput(scene) {
    if (fly.listening) { return; }
    fly.watcher = watchViewerTakeover(scene, {
      active: function () { return fly.active; },
      onTakeover: function (reason) { endCameraFlight(reason); },
    });
    if (!fly.watcher) { return; }
    fly.listening = true;
    root.addEventListener?.('codexr-self-view-applied', onFlightFollowed);
  }

  /** Stops the current flight; `reason` is 'landed', 'manual', 'immersive', 'replaced', 'cancelled' or 'followed'. */
  function endCameraFlight(reason) {
    if (!fly.active) { return false; }
    fly.active = false;
    if (fly.raf) { root.cancelAnimationFrame?.(fly.raf); }
    fly.raf = 0;
    fly.watcher?.resetDrag();
    fly.reason = reason || 'cancelled';
    if (fly.reason === 'manual') { fly.handBacks += 1; }
    // The camera stays where the flight left it; the viewer has it now.
    fly.mover?.invalidate();
    const onEnd = fly.onEnd;
    fly.onEnd = null;
    if (typeof onEnd === 'function') {
      try { onEnd(fly.reason); } catch { /* a caller's callback never breaks the camera */ }
    }
    return true;
  }

  function flightFrame(time) {
    fly.raf = 0;
    if (!fly.active) { return; }
    const scene = sceneElement();
    if (isImmersiveScene(scene)) { endCameraFlight('immersive'); return; }
    const rig = fly.rig;
    if (fly.mover.movedByViewer(rig)) { endCameraFlight('manual'); return; }
    const clock = Number.isFinite(time) ? time : flightNow();
    const dt = Math.max(0, Math.min(100, clock - (fly.last || clock)));
    fly.last = clock;
    fly.mover.advance(dt);
    fly.mover.apply(rig, null);
    if (fly.mover.flight.t >= 1) { endCameraFlight('landed'); return; }
    fly.raf = root.requestAnimationFrame?.(flightFrame) || 0;
  }

  /**
   * Flies the desktop camera to frame `bounds` (world-space { minX.. maxZ }).
   * Returns { flown, reason }: flown false with 'immersive' in a headset
   * (callers keep their marker there), 'no-camera' / 'no-target' when there
   * is nothing to move or nothing to frame. Options: the framing options of
   * frameBoundsPose, reduced (default: the prefers-reduced-motion query),
   * ms, arcMax, label, onEnd(reason).
   */
  function flyCameraTo(bounds, options) {
    const o = options || {};
    const scene = sceneElement();
    const valid = bounds && ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'].every(function (key) { return Number.isFinite(bounds[key]); });
    if (!valid || !scene) { return { flown: false, reason: 'no-target' }; }
    if (isImmersiveScene(scene)) { return { flown: false, reason: 'immersive' }; }
    const rig = cameraRig(scene);
    fly.mover = fly.mover || createCameraMover();
    if (!rig || !fly.mover.read(rig, null)) { return { flown: false, reason: 'no-camera' }; }
    endCameraFlight('replaced');
    const camera = rig.head.components?.camera;
    const cur = fly.mover.cur;
    frameBoundsPose(bounds, { x: cur.px, y: cur.py, z: cur.pz }, Object.assign({
      fov: camera?.data?.fov,
      aspect: scene.camera?.aspect,
      minY: Math.max(0.3, bounds.minY + 0.15)
    }, o), fly.mover.goal);
    fly.target.x = (bounds.minX + bounds.maxX) / 2;
    fly.target.y = (bounds.minY + bounds.maxY) / 2;
    fly.target.z = (bounds.minZ + bounds.maxZ) / 2;
    return launchCameraFlight(scene, rig, o);
  }

  /** Starts the flight already set up in fly.mover (cur read, goal set): shared tail of flyCameraTo / flyCameraToPose. */
  function launchCameraFlight(scene, rig, o) {
    fly.label = String(o.label || '');
    fly.rig = rig;
    fly.flights += 1;
    const reduced = typeof o.reduced === 'boolean' ? o.reduced : prefersReducedMotion();
    fly.mover.start(reduced, { ms: o.ms, arcMax: Number.isFinite(o.arcMax) ? o.arcMax : 0.8 });
    if (reduced || typeof root.requestAnimationFrame !== 'function') {
      fly.mover.start(true);
      fly.mover.apply(rig, null);
      fly.mover.invalidate();
      fly.reason = 'cut';
      if (typeof o.onEnd === 'function') { o.onEnd('cut'); }
      return { flown: true, reason: 'cut' };
    }
    bindFlightInput(scene);
    fly.active = true;
    fly.reason = 'flying';
    fly.onEnd = typeof o.onEnd === 'function' ? o.onEnd : null;
    fly.last = 0;
    fly.raf = root.requestAnimationFrame(flightFrame) || 0;
    return { flown: true, reason: 'flying' };
  }

  const POSE_KEYS = ['px', 'py', 'pz', 'tx', 'ty', 'tz'];

  /**
   * The desktop camera's current world pose { px, py, pz (the eye), tx, ty,
   * tz (a point two metres ahead) }, or null without a camera. Pair it with
   * flyCameraToPose to come back later (#679: the Director's way home).
   */
  function readCameraPose() {
    const rig = cameraRig(sceneElement());
    const mover = createCameraMover();
    if (!rig || !mover.read(rig, null)) { return null; }
    return copyFlightPose(newPose(), mover.cur);
  }

  /**
   * Flies the desktop camera back to a pose from readCameraPose (world
   * space). Same contract, options and hand-back as flyCameraTo: returns
   * { flown, reason } ('immersive', 'no-camera', 'no-target', 'flying', 'cut').
   */
  function flyCameraToPose(pose, options) {
    const o = options || {};
    const scene = sceneElement();
    const valid = !!pose && POSE_KEYS.every(function (key) { return Number.isFinite(pose[key]); });
    if (!valid || !scene) { return { flown: false, reason: 'no-target' }; }
    if (isImmersiveScene(scene)) { return { flown: false, reason: 'immersive' }; }
    const rig = cameraRig(scene);
    fly.mover = fly.mover || createCameraMover();
    if (!rig || !fly.mover.read(rig, null)) { return { flown: false, reason: 'no-camera' }; }
    endCameraFlight('replaced');
    copyFlightPose(fly.mover.goal, pose);
    fly.target.x = pose.tx;
    fly.target.y = pose.ty;
    fly.target.z = pose.tz;
    return launchCameraFlight(scene, rig, Object.assign({ arcMax: 0.3 }, o));
  }

  /**
   * The rig's own pose (its position and rotation, plus the look-controls
   * pitch / yaw when they drive the view), to put it back exactly with
   * restoreRigPose; null without a camera. Unlike readCameraPose it does not
   * depend on where the head sits inside the rig, so it survives entering a
   * headset session, where the device pose owns the head.
   */
  function readRigPose() {
    const rig = cameraRig(sceneElement());
    const body = rig?.body?.object3D;
    if (!body) { return null; }
    return {
      x: body.position.x, y: body.position.y, z: body.position.z,
      rx: body.rotation.x, ry: body.rotation.y, rz: body.rotation.z,
      pitch: rig.look ? rig.look.pitchObject.rotation.x : null,
      yaw: rig.look ? rig.look.yawObject.rotation.y : null
    };
  }

  /**
   * Puts the rig back at a readRigPose snapshot at once. Used when an
   * immersive session takes the camera from a desktop camera move (the
   * Director, the Briefing tour): the session must start where the viewer
   * was before the move, never at the last shot, which can sit over or inside
   * the table. Inside a session the codexr-immersive-rig re-takes the
   * restored pose as the one to return to on exit (adoptEntryPose), whichever
   * enter-vr handler ran first. Returns false when there was nothing to do.
   */
  function restoreRigPose(pose) {
    const keys = ['x', 'y', 'z', 'rx', 'ry', 'rz'];
    if (!pose || !keys.every(function (key) { return Number.isFinite(pose[key]); })) { return false; }
    const scene = sceneElement();
    const rig = cameraRig(scene);
    const body = rig?.body?.object3D;
    if (!body) { return false; }
    body.position.set(pose.x, pose.y, pose.z);
    body.rotation.set(pose.rx, pose.ry, pose.rz);
    if (rig.look && Number.isFinite(pose.pitch) && Number.isFinite(pose.yaw)) {
      rig.look.pitchObject.rotation.x = pose.pitch;
      rig.look.yawObject.rotation.y = pose.yaw;
    }
    if (isImmersiveScene(scene)) {
      rig.body.components?.['codexr-immersive-rig']?.adoptEntryPose?.();
    }
    return true;
  }
