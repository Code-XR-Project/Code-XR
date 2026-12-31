// == codexrImmersiveRigRuntime.js | headsetSticks (assembled per manifest.json; see COMPONENTS.md) ==
  // Per-hand locomotion gate. While a controller is doing something that
  // OWNS its thumbstick (today: dragging a virtual screen, where the stick
  // pushes and pulls the grabbed screen), that hand's stick must not also
  // walk or turn the user. aframe-extras polls the gamepads directly every
  // tick — events cannot intercept it — so the claim is honoured inside the
  // getJoystick patch below. The other hand keeps its role: aframe-extras'
  // fixed scheme reads MOVEMENT from the LEFT gamepad and ROTATION from the
  // RIGHT one, so a claim only silences its own hand's function.
  function ensureStickGate(root) {
    if (!root.CodeXRStickGateRuntime) {
      const claims = { left: false, right: false };
      root.CodeXRStickGateRuntime = {
        claim: function (hand) {
          if (hand === 'left' || hand === 'right') { claims[hand] = true; }
        },
        release: function (hand) {
          if (hand === 'left' || hand === 'right') { claims[hand] = false; }
        },
        claimed: function (hand) {
          return claims[hand] === true;
        },
      };
    }
    return root.CodeXRStickGateRuntime;
  }

  function gamepadControlsPrototype(AFRAME) {
    const record = AFRAME.components && AFRAME.components['gamepad-controls'];
    return record
      ? (record.Component ? record.Component.prototype : record.prototype)
      : null;
  }

  function patchGamepadControlsJoystick(AFRAME, gate) {
    const proto = gamepadControlsPrototype(AFRAME);
    if (!proto || typeof proto.getJoystick !== 'function'
      || proto.__codexrStickGateApplied) {
      return;
    }
    proto.__codexrStickGateApplied = true;
    const original = proto.getJoystick;
    // aframe-extras' fixed joystick roles: 1 = MOVEMENT (left gamepad),
    // 2 = ROTATION (right gamepad). Everything that moves the rig funnels
    // through getJoystick, so zeroing here covers isVelocityActive,
    // isRotationActive and getVelocityDelta at once.
    proto.getJoystick = function (index, target) {
      if ((index === 1 && gate.claimed('left'))
        || (index === 2 && gate.claimed('right'))) {
        return target.set(0, 0);
      }
      return readStick(this, index, target, gate) || original.call(this, index, target);
    };
  }

  /** Where the stick is, or the thumb on a pressed pad (a controller with no stick). */
  function stickOf(gamepad) {
    const axes = gamepad.axes || [];
    const pad = axes.length < 4;
    const held = !pad || !!gamepad.buttons?.[2]?.pressed;
    return { x: held ? axes[pad ? 0 : 2] || 0 : 0, y: held ? axes[pad ? 1 : 3] || 0 : 0 };
  }

  /**
   * The same two roles with any controller. aframe-extras reads axes 2 and 3,
   * where a stick is: a controller with only a pad (Vive wands, Vive Focus,
   * Magic Leap, Go) has none there, and walks with its pad pressed. One
   * controller alone has both roles: forward and back walk, the sides turn.
   * Null when the session does not list this gamepad (a gamepad of the desk).
   */
  function readStick(controls, index, target, gate) {
    const wanted = index === 1 ? 'left' : 'right';
    const gamepad = typeof controls.getGamepad === 'function' ? controls.getGamepad(wanted) : null;
    const sources = Array.prototype.slice.call(controls.system?.controllers || []);
    const source = gamepad ? sources.find(function (one) { return one?.gamepad === gamepad; }) : null;
    if (!source || gamepad.mapping !== 'xr-standard') {
      return null;
    }
    if (source.hand || gate.claimed(source.handedness)) {
      return target.set(0, 0);
    }
    const { x, y } = stickOf(gamepad);
    const alone = sources.filter(function (one) { return !!one?.gamepad && !one.hand; }).length === 1;
    if (index === 1) {
      return alone ? target.set(0, Math.abs(y) >= Math.abs(x) ? y : 0) : target.set(x, y);
    }
    // Up and down on it is something else: walking, or going up (headsetHeight.js).
    return target.set(Math.abs(x) > Math.abs(y) ? x : 0, 0);
  }

  // The stick turns the rig about its own origin, and inside a headset the
  // person stands beside it, as far as they have walked in their real room:
  // each turn threw them along an arc. Their head stays where it is.
  function patchGamepadControlsTurn(AFRAME) {
    const proto = gamepadControlsPrototype(AFRAME);
    if (!proto || typeof proto.updateRotation !== 'function' || proto.__codexrTurnsAboutTheHead) {
      return;
    }
    proto.__codexrTurnsAboutTheHead = true;
    const original = proto.updateRotation;
    proto.updateRotation = function (dt) {
      const before = this.el.object3D.rotation.y;
      original.call(this, dt);
      const rig = this.el.components?.['codexr-immersive-rig'];
      if (rig?.stance && this.el.object3D.rotation.y !== before) {
        keepHeadThroughTurn(rig, before);
      }
    };
  }

  // aframe-extras' gamepad-controls (the stick path of movement-controls)
  // gates ALL stick input on `gamepad.connected`. Per the WebXR Gamepads
  // Module, the gamepad of an input source the session lists is connected by
  // definition — but Meta's Immersive Web Emulator (IWER) initialises its
  // Gamepad with `connected: false` and only syncs the flag inside the
  // XRTrackedInput `connected` SETTER, which nothing invokes on session
  // start. Result: trigger and laser work (A-Frame's tracked-controls never
  // reads the flag) while both sticks are silently dead in the emulator.
  // Trusting the session's input list — exactly what the spec promises —
  // makes the same build work on the emulator and on real headsets alike.
  function patchGamepadControlsConnected(AFRAME) {
    const proto = gamepadControlsPrototype(AFRAME);
    if (!proto || typeof proto.isConnected !== 'function'
      || proto.__codexrTrustsSessionInputs) {
      return;
    }
    proto.__codexrTrustsSessionInputs = true;
    const original = proto.isConnected;
    proto.isConnected = function () {
      if (original.call(this)) {
        return true;
      }
      const controllers = (this.system && this.system.controllers) || [];
      for (let i = 0; i < controllers.length; i++) {
        if (controllers[i] && controllers[i].gamepad) {
          return true;
        }
      }
      return false;
    };
  }

  if (root.AFRAME) {
    registerComponent(root.AFRAME);
  } else {
    root.addEventListener('load', function () {
      registerComponent(root.AFRAME);
    });
  }
});
