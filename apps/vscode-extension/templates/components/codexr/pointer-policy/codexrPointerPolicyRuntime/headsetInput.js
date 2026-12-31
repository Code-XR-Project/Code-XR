// == codexrPointerPolicyRuntime.js | headsetInput (assembled per manifest.json; see COMPONENTS.md) ==
  // ---- What a headset points with -------------------------------------------
  //
  // laser-controls knows the controllers A-Frame names, and learns where each
  // one points from a model it downloads. This part covers the rest, straight
  // from the WebXR session, so that any headset has a pointer that points
  // where the person points and a press that presses there:
  //   - the ray of a controller is its `targetRaySpace`, on every frame. It is
  //     the headset's own answer, so it needs no model (a computer without
  //     cdn.aframe.io) and no table of angles per controller;
  //   - a controller A-Frame has no component for connects through its generic
  //     one also after the scene has started (generic-tracked-controller-controls
  //     only looks for controllers while the scene opens);
  //   - a bare hand, and a controller with no known hand or no gamepad, gets
  //     the laser of its side: this part places it and turns the session's
  //     select (a pinch, a trigger) into the trigger of that laser;
  //   - looking and pinching (Apple Vision Pro, `transient-pointer`) and
  //     touching the screen of a phone in AR (`screen`) give a ray only while
  //     the press lasts: it goes through the gaze pointer, which presses where
  //     the person looked or touched and not at the centre of their view.
  // One session press belongs to one source. A-Frame's cursors listen to the
  // select of every source, so the other hand's trigger would press with this
  // hand's laser: that listener is off in scenes with this policy.
  const SIDES = ['left', 'right'];
  const RAY_EPSILON = 1e-3;
  const FORWARD = { x: 0, y: 0, z: -1 };
  const HERE = { x: 0, y: 0, z: 0 };
  // 'htc-vive-focus-3' is also an 'htc-vive', and HP's falls back on 'oculus-touch'.
  const WIDE_CLAIMS = ['meta-touch-controls', 'vive-controls'];

  function sourceKind(source) {
    const mode = source.targetRayMode;
    if (mode === 'transient-pointer' || mode === 'screen') {
      return 'touch';
    }
    if (mode === 'gaze') {
      return 'gaze';
    }
    return source.hand ? 'hand' : 'controller';
  }

  /** Whether a tracked hand can press: the hands of visionOS only say where they are. */
  function handCanPress(source) {
    return !!source.gamepad || Array.prototype.some.call(source.profiles || [], function (profile) {
      return /select|trigger/.test(profile);
    });
  }

  /** Which source each side's laser follows. Controllers go before hands; one with no hand takes the free side. */
  function assignSides(sources, options) {
    const found = { left: null, right: null };
    const list = Array.prototype.slice.call(sources || []);
    const controllers = list.filter(function (source) { return sourceKind(source) === 'controller'; });
    const sided = function (source) { return source.handedness === 'left' || source.handedness === 'right'; };
    controllers.filter(sided).forEach(function (source) { found[source.handedness] = found[source.handedness] || source; });
    controllers.filter(function (source) { return !sided(source); }).forEach(function (source) {
      const free = !found.right ? 'right' : !found.left ? 'left' : null;
      if (free) { found[free] = source; }
    });
    if (!options?.pressesWithGaze) {
      list.forEach(function (source) {
        if (sourceKind(source) === 'hand' && sided(source) && !found[source.handedness]
          && (handCanPress(source) || options?.pressed?.has(source))) {
          found[source.handedness] = source;
        }
      });
    }
    return found;
  }

  /** A stick under the thumb, or a pad: what aframe-extras can walk with. */
  function canWalkWith(source) {
    return !!source?.gamepad && !source.hand && (source.gamepad.axes || []).length >= 2;
  }

  function far(a, b) {
    return !a || Math.abs(a.x - b.x) > RAY_EPSILON || Math.abs(a.y - b.y) > RAY_EPSILON || Math.abs(a.z - b.z) > RAY_EPSILON;
  }

  function createHeadsetInput(policy) {
    const THREE = root.AFRAME?.THREE || root.THREE;
    let session = null;
    let sides = { left: null, right: null };
    const pressed = new Set();
    let pressesWithGaze = false;
    let touching = null;
    let generic = null;
    const matrix = THREE ? new THREE.Matrix4() : null;
    const inverse = THREE ? new THREE.Matrix4() : null;
    const origin = THREE ? new THREE.Vector3() : null;
    const direction = THREE ? new THREE.Vector3() : null;

    function scene() { return policy.el.sceneEl || policy.el; }
    function space() {
      return scene().systems?.['tracked-controls']?.referenceSpace || scene().renderer?.xr?.getReferenceSpace?.() || null;
    }

    /** A-Frame moves this side's entity and tells its buttons; otherwise it is done here. */
    function drivenByAFrame(side) {
      const source = sides[side];
      const el = policy.pointerEls[side];
      return !!source && !!source.gamepad && !source.hand && el?.components?.['tracked-controls']?.controller === source;
    }

    function readSides() {
      const next = assignSides(session?.inputSources, { pressesWithGaze: pressesWithGaze, pressed: pressed });
      const changed = SIDES.some(function (side) { return next[side] !== sides[side]; });
      SIDES.forEach(function (side) {
        if (next[side] !== sides[side] && sides[side]) { showModel(side, true); }
      });
      sides = next;
      if (changed) { policy.scheduleApply(); }
    }

    /** A hand has its own drawing: what a controller left under this entity is not in it. */
    function showModel(side, shown) {
      const object3D = policy.pointerEls[side]?.object3D;
      const line = policy.pointerEls[side]?.getObject3D?.('line');
      (object3D?.children || []).forEach(function (child) {
        if (child !== line) { child.visible = shown; }
      });
    }

    function aim(el, from, to) {
      const ray = el.components?.raycaster?.data;
      if (!ray || (!far(ray.origin, from) && !far(ray.direction, to))) {
        return;
      }
      el.setAttribute('raycaster', { origin: { x: from.x, y: from.y, z: from.z }, direction: { x: to.x, y: to.y, z: to.z } });
    }

    /** Puts one side's laser on its source's ray, as it is on this frame. */
    function follow(side, frame) {
      const el = policy.pointerEls[side];
      const source = sides[side];
      const at = space();
      if (!el?.object3D || !source?.targetRaySpace || !at) {
        return;
      }
      const pose = frame.getPose(source.targetRaySpace, at);
      const object3D = el.object3D;
      if (drivenByAFrame(side)) {
        if (!pose) { return; }
        // In the entity's own axes: A-Frame has just put it on the grip.
        object3D.updateMatrix();
        matrix.fromArray(pose.transform.matrix).premultiply(inverse.copy(object3D.matrix).invert());
        aim(el, origin.setFromMatrixPosition(matrix), direction.set(0, 0, -1).transformDirection(matrix));
        return;
      }
      object3D.visible = !!pose;
      if (!pose) { return; }
      matrix.fromArray(pose.transform.matrix).decompose(object3D.position, object3D.quaternion, object3D.scale);
      object3D.updateMatrixWorld(true);
      if (source.hand) { showModel(side, false); }
      aim(el, HERE, FORWARD);
    }

    /** The gaze pointer on a ray that is not the head's, in world axes. */
    function aimTouch(source, frame) {
      const gaze = policy.pointerEls.gaze;
      const body = scene().camera?.el?.object3D?.parent;
      const at = space();
      const pose = at && source.targetRaySpace ? frame?.getPose?.(source.targetRaySpace, at) : null;
      if (!gaze || !body || !pose) {
        return false;
      }
      body.updateWorldMatrix(true, false);
      matrix.fromArray(pose.transform.matrix).premultiply(body.matrixWorld);
      gaze.setAttribute('raycaster', {
        useWorldCoordinates: true,
        origin: new THREE.Vector3().setFromMatrixPosition(matrix),
        direction: new THREE.Vector3(0, 0, -1).transformDirection(matrix),
      });
      return true;
    }

    function gazeCursor() { return policy.pointerEls.gaze?.components?.cursor || null; }

    function touchStart(event) {
      if (touching || scene().is?.('codexr-screen-drag')) {
        return;
      }
      touching = event.inputSource;
      if (!pressesWithGaze) {
        pressesWithGaze = true;
        readSides();
      }
      policy.applyPolicy();
      if (!aimTouch(touching, event.frame)) {
        touchOver();
        return;
      }
      checkNow(policy.pointerEls.gaze.components.raycaster);
      gazeCursor()?.onCursorDown(event);
    }

    function touchEnd(event) {
      if (event.inputSource !== touching) {
        return;
      }
      if (aimTouch(touching, event.frame)) {
        checkNow(policy.pointerEls.gaze.components.raycaster);
      }
      gazeCursor()?.onCursorUp(event);
      touchOver();
    }

    /** The gaze pointer goes back to the head. */
    function touchOver() {
      touching = null;
      policy.pointerEls.gaze?.setAttribute('raycaster', { useWorldCoordinates: false, origin: Object.assign({}, HERE), direction: Object.assign({}, FORWARD) });
      policy.applyPolicy();
    }

    function onSelect(event, down) {
      const source = event?.inputSource;
      if (!source) {
        return;
      }
      const kind = sourceKind(source);
      if (kind === 'touch') {
        if (down) { touchStart(event); } else { touchEnd(event); }
        return;
      }
      if (kind === 'gaze') {
        if (policy.activePointerName() === 'gaze' && !touching) {
          if (down) { gazeCursor()?.onCursorDown(event); } else { gazeCursor()?.onCursorUp(event); }
        }
        return;
      }
      if (down && kind === 'hand' && !pressed.has(source)) {
        // It said nothing of pressing, and it presses.
        pressed.add(source);
        readSides();
      }
      const side = SIDES.find(function (name) { return sides[name] === source; });
      if (!side || drivenByAFrame(side)) {
        return;
      }
      if (event.frame) { follow(side, event.frame); }
      policy.pointerEls[side].emit(down ? 'triggerdown' : 'triggerup');
    }

    const onSelectStart = function (event) { onSelect(event, true); };
    const onSelectEnd = function (event) { onSelect(event, false); };

    /** A-Frame has told its components of the new sources; what none of them took is the generic one's. */
    function connectGeneric() {
      generic = null;
      SIDES.forEach(function (side) {
        const el = policy.pointerEls[side];
        const fallback = el?.components?.['generic-tracked-controller-controls'];
        if (!fallback) {
          return;
        }
        const named = Object.keys(el.components).map(function (name) { return el.components[name]; })
          .filter(function (one) { return one !== fallback && one.controllerPresent === true && typeof one.injectTrackedControls === 'function'; });
        // Two components on one controller tell every press twice: the wider claim is silent.
        WIDE_CLAIMS.forEach(function (name) {
          const talking = named.filter(function (one) { return one.controllerEventsActive !== false; });
          const wide = talking.find(function (one) { return one.name === name; });
          if (wide && talking.length > 1) { wide.removeEventListeners(); }
        });
        const source = sides[side];
        const takes = !named.length && !!source && sourceKind(source) === 'controller' && !!source.gamepad && source.handedness === side;
        if (takes && !fallback.controllerPresent) {
          fallback.checkIfControllerPresent();
        } else if (!takes && fallback.controllerPresent) {
          fallback.controllerPresent = false;
          fallback.removeEventListeners();
          if (!named.length) { el.emit('controllerdisconnected', { name: fallback.name, component: fallback }); }
        }
        if (takes && fallback.controllerPresent) {
          // This one and no other: 'generic' also begins the profile of a hand.
          el.setAttribute('tracked-controls', { id: source.profiles?.[0] || '', hand: side, iterateControllerProfiles: true });
        }
      });
    }

    function onSources() {
      readSides();
      if (generic === null) { generic = root.setTimeout(connectGeneric, 0); }
    }

    return {
      attach: function (xrSession) {
        if (!THREE || !xrSession?.addEventListener || session === xrSession) {
          return;
        }
        this.detach();
        session = xrSession;
        session.addEventListener('selectstart', onSelectStart);
        session.addEventListener('selectend', onSelectEnd);
        onSources();
      },
      detach: function () {
        if (!session) {
          return;
        }
        session.removeEventListener('selectstart', onSelectStart);
        session.removeEventListener('selectend', onSelectEnd);
        session = null;
        pressed.clear();
        pressesWithGaze = false;
        if (touching) { touchOver(); }
        onSources();
      },
      sourcesChanged: onSources,
      tick: function () {
        const frame = scene().frame;
        if (!session || !frame) {
          return;
        }
        readSides();
        SIDES.forEach(function (side) {
          if (sides[side]) { follow(side, frame); }
        });
        if (touching) { aimTouch(touching, frame); }
      },
      /** This side has a laser that A-Frame does not know of. */
      points: function (side) { return !!sides[side] && !drivenByAFrame(side); },
      touching: function () { return !!touching; },
      /** Nothing is under the pointer between one press and the next (looking and pinching, a finger on the screen). */
      hovers: function () { return !pressesWithGaze; },
      /** What the person holds can walk: false with bare hands or looking and pinching. */
      canWalk: function () { return SIDES.some(function (side) { return canWalkWith(sides[side]); }); },
    };
  }

  /** What the A-Frame component in charge of `el` calls the button or the stick of this controller. */
  function mappingOf(el, side) {
    const components = el.components || {};
    const inCharge = Object.keys(components).map(function (name) { return components[name]; })
      .find(function (one) { return one.controllerPresent === true && one.controllerEventsActive !== false && one.mapping; });
    return inCharge ? inCharge.mapping[side] || inCharge.mapping : {};
  }

  /**
   * The scene listens to `gripdown`, `gripup` and `thumbstickmoved`, the names
   * of a Touch controller. Other components call the same places `squeeze`,
   * `touchpad` or nothing at all: button 1 and the stick (axes 2 and 3, or 0
   * and 1 on a controller with a pad and no stick) are where WebXR puts them.
   */
  function unifyControllerEvents(listen, el, side) {
    [['buttondown', 'gripdown'], ['buttonup', 'gripup']].forEach(function (names) {
      listen(el, names[0], function (event) {
        if (event.detail?.id === 1 && mappingOf(el, side).buttons?.[1] !== 'grip') { el.emit(names[1]); }
      });
    });
    listen(el, 'axismove', function (event) {
      const axis = event.detail?.axis || [];
      const first = axis.length >= 4 ? 2 : 0;
      const changed = event.detail?.changed || [];
      if ((changed[first] || changed[first + 1]) && mappingOf(el, side).axes?.thumbstick?.[0] !== first) {
        el.emit('thumbstickmoved', { x: axis[first], y: axis[first + 1] });
      }
    });
  }

  /** The press of a session's source is handed to one pointer (onSelect above), not to every cursor. */
  function keepSelectsApart(AFRAME) {
    const proto = AFRAME?.components?.cursor?.Component?.prototype;
    if (!proto || proto.codexrOneSelect || typeof proto.addWebXREventListeners !== 'function') {
      return;
    }
    proto.codexrOneSelect = true;
    const original = proto.addWebXREventListeners;
    proto.addWebXREventListeners = function () {
      if (this.data.rayOrigin === 'entity' && this.el.sceneEl?.components?.['codexr-pointer-policy']) {
        return;
      }
      original.call(this);
    };
  }

