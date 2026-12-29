(function (factory) {
  const root = typeof globalThis !== 'undefined'
    ? globalThis
    : typeof self !== 'undefined'
      ? self
      : typeof window !== 'undefined'
        ? window
        : this;

  factory(root);
})(function (root) {
  'use strict';

  // Immersive-entry adapter for CodeXR scenes: small, independent jobs
  // on the component, plus two page-level compatibility patches for
  // aframe-extras' gamepad locomotion (the IWER connected-flag shim and the
  // per-hand stick gate `CodeXRStickGateRuntime`, both below).
  //
  // 1. Fly automatically in VR and AR. Desktop stays ground-based (WASD via
  //    movement-controls' own keyboard behaviour); entering any immersive
  //    session turns `fly` on for movement-controls (native aframe-extras:
  //    left stick walks, right stick turns, both by quaternion), and exiting
  //    restores whatever `fly` was before.
  //
  // 2. Restore the desktop pose on exit — for EVERY immersive entry, VR and
  //    AR alike. Flying can leave the user mid-air or outside the room, and
  //    desktop mode (fly off, no way up or through walls) cannot recover from
  //    there; the tutorial's contract is "exit returns you to the desktop
  //    spot". The pose is saved once per entry (enter-vr re-fires on headset
  //    visibility blips; the saved pose must stay the PRE-entry one).
  //
  // 3. Recenter in AR only. The virtual room is far bigger than a physical
  //    one, and the desktop spawn point sits several metres from the
  //    pedestal — in AR that lands the table across, or through, a real
  //    wall. Entering AR moves the rig to (arX, arZ) facing it (`local-floor`
  //    orients -Z to wherever the user is looking when the session starts, so
  //    yaw 0 means "in front of me"); exiting restores the exact desktop
  //    pose via job 2. VR is untouched: the whole room is the point there.
  //
  // 4. Floor-align the rig — but ONLY for a real WebXR session. Eye height
  //    lives on the rig (desktop needs it there: the camera sits at the rig
  //    origin). In a real session, three.js writes the device's local-floor
  //    pose — which already contains the user's height above their physical
  //    floor — into the CAMERA entity, on top of whatever the rig has: leave
  //    the rig at 1.75 and the user enters at 1.75 + ~1.6 ≈ 3.35 m, floating
  //    over the room (first thing the WebXR emulator showed). So on a real
  //    session the rig's y drops to 0 and the pose supplies the height; on
  //    exit the desktop height comes back with the rest of the saved pose.
  //
  //    The reliable "is this real?" signal: A-Frame assigns
  //    `sceneEl.xrSession` BEFORE emitting enter-vr for a real session
  //    (a-scene.js: setSession -> self.xrSession = xrSession ->
  //    enterVRSuccess -> emit), and it stays undefined for the simulated
  //    entries (CodeXRDebug.simulateAR/VR just add states and emit). That is
  //    what keeps all three environments at the same standing height:
  //
  //      desktop            rig 1.75 + camera 0            = 1.75
  //      simulated enter    rig 1.75 + camera 0 (no pose)  = 1.75
  //      real session       rig 0    + device pose (~1.6)  = the user's own
  //
  //    Known edge (documented, not coded around): a device that only offers
  //    the `local` reference space would deliver a pose of y ≈ 0 and the user
  //    would enter at floor level. Quest and the WebXR emulator both provide
  //    `local-floor`, which A-Frame requests by default.
  //
  // 5. Vertical flight on a desktop screen (#679). movement-controls keeps
  //    the desktop rig on its own plane (fly: false), so anything that lifts
  //    it (a camera flight, the Agent Flow Director, a fly-to) used to leave
  //    the viewer up there for good. E / PageUp raise the rig and Q /
  //    PageDown lower it while held, at `verticalSpeed` m/s, never below
  //    `minY` (the floor plus a little) nor above `maxY`. Off inside an
  //    immersive session (the sticks fly there), while typing in a field and
  //    with a modifier held, so no browser or editor shortcut is taken.
  //
  // 6. Know whether the viewer still stands where the scene put them (#1556,
  //    #1557). The scene may choose another place while it opens (nearer the
  //    table in Agent Flow, beside who is already there for a guest):
  //    `placeArrival` moves the rig there, and never somebody who has walked.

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
      return original.call(this, index, target);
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

  // Both components below follow the scene's immersive session the same way:
  // bind onEnterVR/onExitVR to the component once, then (un)subscribe them to
  // the scene's enter-vr/exit-vr. An entity without a scene subscribes nothing.
  function bindImmersiveSessionLifecycle(component) {
    component.onEnterVR = component.onEnterVR.bind(component);
    component.onExitVR = component.onExitVR.bind(component);
    const sceneEl = component.el.sceneEl;
    if (!sceneEl) {
      return;
    }
    sceneEl.addEventListener('enter-vr', component.onEnterVR);
    sceneEl.addEventListener('exit-vr', component.onExitVR);
  }

  function unbindImmersiveSessionLifecycle(component) {
    const sceneEl = component.el.sceneEl;
    if (sceneEl) {
      sceneEl.removeEventListener('enter-vr', component.onEnterVR);
      sceneEl.removeEventListener('exit-vr', component.onExitVR);
    }
  }

  function isImmersive(sceneEl) {
    return !!sceneEl && typeof sceneEl.is === 'function' && (sceneEl.is('vr-mode') || sceneEl.is('ar-mode'));
  }

  const VERTICAL_UP_KEYS = { e: true, pageup: true };
  const VERTICAL_DOWN_KEYS = { q: true, pagedown: true };

  function isEditableTarget(target) {
    const tag = String((target && target.tagName) || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!(target && target.isContentEditable);
  }

  // Job 5: the keys only record what is held; tick() moves the rig.
  function bindVerticalKeys(component) {
    const doc = root.document;
    if (!doc || typeof doc.addEventListener !== 'function') {
      return;
    }
    component.onVerticalKeyDown = function (event) {
      if (!component.data.verticalKeys || event.ctrlKey || event.metaKey || event.altKey
        || isEditableTarget(event.target) || isImmersive(component.el.sceneEl)) {
        return;
      }
      const key = String(event.key || '').toLowerCase();
      if (VERTICAL_UP_KEYS[key]) {
        component.vertical.up = true;
      } else if (VERTICAL_DOWN_KEYS[key]) {
        component.vertical.down = true;
      } else {
        return;
      }
      // PageUp / PageDown would otherwise scroll the page hosting the scene.
      if (key.indexOf('page') === 0 && typeof event.preventDefault === 'function') {
        event.preventDefault();
      }
    };
    component.onVerticalKeyUp = function (event) {
      const key = String(event.key || '').toLowerCase();
      if (VERTICAL_UP_KEYS[key]) { component.vertical.up = false; }
      if (VERTICAL_DOWN_KEYS[key]) { component.vertical.down = false; }
    };
    component.onVerticalBlur = function () {
      component.vertical.up = false;
      component.vertical.down = false;
    };
    doc.addEventListener('keydown', component.onVerticalKeyDown);
    doc.addEventListener('keyup', component.onVerticalKeyUp);
    if (typeof root.addEventListener === 'function') {
      root.addEventListener('blur', component.onVerticalBlur);
    }
  }

  function unbindVerticalKeys(component) {
    const doc = root.document;
    if (!doc || !component.onVerticalKeyDown) {
      return;
    }
    doc.removeEventListener('keydown', component.onVerticalKeyDown);
    doc.removeEventListener('keyup', component.onVerticalKeyUp);
    if (typeof root.removeEventListener === 'function') {
      root.removeEventListener('blur', component.onVerticalBlur);
    }
  }

  // AR loses the environment's lights: aframe-environment-component parents
  // its hemisphere + directional lights under #env, #env carries
  // hide-on-enter-ar, and three.js does not descend into invisible nodes —
  // so in AR only the root ambient survives and every standard-material
  // object (charts, pedestal, logo) goes flat. This component sits on a
  // root-level directional light that idles at intensity 0 and only comes on
  // for AR sessions, restoring the directional modelling without touching
  // how desktop or VR look.
  // AR also inherits the environment's FOG: aframe-environment-component
  // writes it onto the scene itself (sceneEl.setAttribute('fog', ...), forest
  // preset ~84 m far), not under #env, so hiding #env leaves it on and every
  // object fades toward a coloured horizon over the passthrough. The fill
  // light owns the AR-only scene adjustments, so it also lifts the fog for
  // the session (attribute AND object3D.fog — the fog component's remove()
  // clears the latter, but a fog set without the component must go too) and
  // puts the exact same fog back on exit. VR keeps its fog untouched.
  function suspendSceneFog(component, sceneEl) {
    if (!sceneEl || component.suspendedFog) {
      return;
    }
    const attr = typeof sceneEl.getAttribute === 'function' ? sceneEl.getAttribute('fog') : null;
    const object3D = sceneEl.object3D || null;
    const fogObject = object3D ? object3D.fog || null : null;
    if (!attr && !fogObject) {
      return;
    }
    component.suspendedFog = {
      attr: attr && typeof attr === 'object' ? Object.assign({}, attr) : attr,
      object: fogObject,
    };
    if (attr && typeof sceneEl.removeAttribute === 'function') {
      sceneEl.removeAttribute('fog');
    }
    if (object3D) {
      object3D.fog = null;
    }
  }

  function restoreSceneFog(component, sceneEl) {
    const saved = component.suspendedFog;
    component.suspendedFog = null;
    if (!saved || !sceneEl) {
      return;
    }
    if (saved.attr && typeof sceneEl.setAttribute === 'function') {
      sceneEl.setAttribute('fog', saved.attr);
    }
    // The fog component rebuilds its own THREE.Fog from the attribute; only
    // a fog that lived on object3D alone needs the saved object put back.
    if (sceneEl.object3D && !sceneEl.object3D.fog) {
      sceneEl.object3D.fog = saved.object;
    }
  }

  function registerArFillLight(AFRAME) {
    if (!AFRAME || AFRAME.components['codexr-ar-fill-light']) {
      return;
    }

    AFRAME.registerComponent('codexr-ar-fill-light', {
      schema: {
        intensity: { type: 'number', default: 0.55 },
      },

      init: function () {
        this.suspendedFog = null;
        bindImmersiveSessionLifecycle(this);
      },

      remove: function () {
        unbindImmersiveSessionLifecycle(this);
        restoreSceneFog(this, this.el.sceneEl);
      },

      onEnterVR: function () {
        const sceneEl = this.el.sceneEl;
        const inAR = sceneEl && typeof sceneEl.is === 'function' && sceneEl.is('ar-mode');
        if (inAR) {
          this.el.setAttribute('light', 'intensity', this.data.intensity);
          suspendSceneFog(this, sceneEl);
        }
      },

      onExitVR: function () {
        this.el.setAttribute('light', 'intensity', 0);
        restoreSceneFog(this, this.el.sceneEl);
      },
    });
  }

  function registerComponent(AFRAME) {
    if (!AFRAME || AFRAME.components['codexr-immersive-rig']) {
      return;
    }

    patchGamepadControlsConnected(AFRAME);
    patchGamepadControlsJoystick(AFRAME, ensureStickGate(root));
    registerArFillLight(AFRAME);

    AFRAME.registerComponent('codexr-immersive-rig', {
      schema: {
        arX: { type: 'number', default: 0 },
        arZ: { type: 'number', default: 0 },
        arRecenter: { type: 'boolean', default: true },
        autoFly: { type: 'boolean', default: true },
        verticalKeys: { type: 'boolean', default: true },
        verticalSpeed: { type: 'number', default: 2.5 },
        minY: { type: 'number', default: 0.4 },
        maxY: { type: 'number', default: 40 },
      },

      init: function () {
        this.savedPose = null;
        this.savedFly = null;
        this.vertical = { up: false, down: false };
        const start = this.el.object3D?.position;
        this.arrival = { x: start?.x ?? 0, z: start?.z ?? 0 };
        bindImmersiveSessionLifecycle(this);
        bindVerticalKeys(this);
      },

      remove: function () {
        unbindImmersiveSessionLifecycle(this);
        unbindVerticalKeys(this);
      },

      tick: function (time, delta) {
        const vertical = this.vertical;
        if (!vertical || vertical.up === vertical.down) {
          return;
        }
        const sceneEl = this.el.sceneEl;
        const object3D = this.el.object3D;
        if (!object3D || isImmersive(sceneEl)) {
          return;
        }
        const step = this.data.verticalSpeed * Math.min(100, Math.max(0, Number(delta) || 0)) / 1000;
        const y = object3D.position.y + (vertical.up ? step : -step);
        object3D.position.y = Math.max(this.data.minY, Math.min(this.data.maxY, y));
      },

      onEnterVR: function () {
        const sceneEl = this.el.sceneEl;
        const object3D = this.el.object3D;
        if (!sceneEl || !object3D) {
          return;
        }
        const inAR = typeof sceneEl.is === 'function' && sceneEl.is('ar-mode');

        // Guard against a second enter-vr without an exit in between (headset
        // visibility blips re-fire it): saved state must stay whatever it was
        // BEFORE entering, never an already-adapted one.
        if (!this.savedPose) {
          this.savedPose = {
            position: object3D.position.clone(),
            rotation: object3D.rotation.clone(),
          };
        }

        if (this.data.autoFly && this.savedFly === null) {
          const movement = this.el.getAttribute('movement-controls') || {};
          this.savedFly = !!movement.fly;
          this.el.setAttribute('movement-controls', 'fly', true);
        }

        // Idempotent, so a re-fired enter-vr is harmless.
        if (inAR && this.data.arRecenter) {
          object3D.position.set(this.data.arX, object3D.position.y, this.data.arZ);
          object3D.rotation.set(0, 0, 0);
        }

        // Real WebXR session: the device pose supplies the eye height, so the
        // rig must stop supplying it too (see job 4 in the header). Simulated
        // entries have no sceneEl.xrSession and keep the desktop height.
        if (sceneEl.xrSession) {
          object3D.position.y = 0;
        }
      },

      /** Whether the viewer still stands where the scene put them, outside a headset. */
      atArrival: function () {
        const at = this.el.object3D?.position;
        return !!at && !isImmersive(this.el.sceneEl)
          && Math.hypot(at.x - this.arrival.x, at.z - this.arrival.z) < 0.01;
      },

      /** Opens the scene at another place ({ x, z }, either alone); false when the viewer has already walked. */
      placeArrival: function (spot) {
        if (!this.atArrival()) {
          return false;
        }
        const at = this.el.object3D.position;
        at.x = this.arrival.x = spot.x ?? this.arrival.x;
        at.z = this.arrival.z = spot.z ?? this.arrival.z;
        return true;
      },

      // A desktop camera move that owned the rig when the session started
      // (the Agent Flow Director, the Briefing tour) has just put the rig
      // back at the viewer's own pre-move pose: that, not the last shot, is
      // the pre-entry pose to keep and to restore on exit. Re-runs the entry
      // adaptation on it (AR recenter, floor alignment). Safe whichever
      // enter-vr handler ran first: if this one has not run yet, its own call
      // finds the pose saved and changes nothing.
      adoptEntryPose: function () {
        if (!isImmersive(this.el.sceneEl)) {
          return;
        }
        this.savedPose = null;
        this.onEnterVR();
      },

      onExitVR: function () {
        const object3D = this.el.object3D;

        if (this.savedFly !== null) {
          this.el.setAttribute('movement-controls', 'fly', this.savedFly);
          this.savedFly = null;
        }

        if (object3D && this.savedPose) {
          object3D.position.copy(this.savedPose.position);
          object3D.rotation.copy(this.savedPose.rotation);
          this.savedPose = null;
        }
      },
    });
  }

  if (root.AFRAME) {
    registerComponent(root.AFRAME);
  } else {
    root.addEventListener('load', function () {
      registerComponent(root.AFRAME);
    });
  }
});
