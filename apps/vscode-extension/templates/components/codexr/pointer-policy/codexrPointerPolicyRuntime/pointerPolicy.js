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

  // Single-active-pointer policy for CodeXR scenes.
  //
  // Babia legends are driven by raycaster hover events, and pie/donut/bubbles
  // share one implicit global legend reference — two live pointers corrupt the
  // legend show/hide cycle (orphan legends, NotFoundError). This component
  // guarantees exactly ONE pointer raycaster is enabled at a time:
  //   - desktop (not in VR): the mouse cursor;
  //   - a REAL immersive session without controllers (mobile AR, sleeping
  //     controllers): the gaze cursor on the camera — it has no reticle
  //     geometry, hover feedback comes from the content itself;
  //   - simulated immersive entries (CodeXRDebug / emulator states with no
  //     xrSession): the mouse keeps the pointer — the user is still at a
  //     desk, and a gaze cursor there is dead weight;
  //   - VR/AR with controllers: whichever controller you used last.
  //
  // That last rule is what makes both hands equal without breaking the
  // invariant. A press on a controller — trigger, grip or any button — hands
  // it the pointer. The thumbsticks do NOT: aframe-extras' movement-controls
  // hard-wires the left stick to walking and the right one to turning, so a
  // stick push is locomotion, and counting it moved the laser to whichever
  // hand walked (RIG-1). The right hand is only the initial default, not a
  // privilege.
  //
  // Pulling the trigger on the idle controller must both promote it AND click
  // with it. A-Frame's cursor records the element under its ray on
  // `triggerdown` (cursorDownEl) and only clicks on `triggerup` when the same
  // element is still under it, so the promotion is applied SYNCHRONOUSLY on
  // the press and the newly enabled raycaster tests its objects right away —
  // a deferred handover left the idle hand's raycaster disabled while the
  // cursor read it, cursorDownEl stayed null and that first pull clicked
  // nothing. See promoteNow().
  //
  // The raycaster is never REPLACED here, only toggled property by property:
  // laser-controls owns its origin and direction, and those matter — a Touch
  // controller is held at an angle to the direction it points, so a raycaster
  // written from scratch fires the ray well above the visible aim.
  //
  // The `cursor` component is just as load-bearing: creating one with
  // rayOrigin: entity runs A-Frame's cursor.resetRaycaster(), which OVERWRITES
  // the raycaster's origin and direction with the bare entity axis (0,0,-1).
  // laser-controls only installs the model-specific pointing direction once,
  // from the controllermodelready event — so removing a controller's cursor
  // and re-adding it on the next handover silently re-aims the laser ~40°
  // above where a Touch controller points (found live in the WebXR emulator:
  // every hand switch wiped the compensation). Inactive controllers therefore
  // KEEP their cursor; with the raycaster disabled it can neither hover nor
  // click, which is all the invariant needs.
  //
  // laser-controls re-injects `cursor` + an UNFILTERED raycaster (objects: '')
  // on every controllerconnected/controllermodelready, and its
  // controllerdisconnected handler instantiates a default raycaster even on
  // desktop — so inactive controllers are re-neutralized after every injection
  // rather than configured once. Disabling a raycaster fires its pending
  // intersection-cleared/mouseleave events (A-Frame clears intersections on
  // enabled → false), so open legends close on pointer handover.
  //
  // Where each laser points, and every headset laser-controls does not cover
  // (bare hands, look and pinch, controllers it does not name), is the next
  // part: headsetInput.js.

  // Events that count as "this hand is the one being used right now".
  // Sticks are deliberately absent: they drive locomotion (see the header).
  const ACTIVITY_EVENTS = ['triggerdown', 'buttondown', 'gripdown'];

  function registerComponent(AFRAME) {
    if (!AFRAME || AFRAME.components['codexr-pointer-policy']) {
      return;
    }

    keepSelectsApart(AFRAME);

    AFRAME.registerComponent('codexr-pointer-policy', {
      // The laser is aimed once A-Frame has moved the controller of this frame.
      after: ['tracked-controls'],

      schema: {
        mouseSelector: { type: 'string', default: '#mouseCursor' },
        gazeSelector: { type: 'string', default: '#gazeCursor' },
        leftSelector: { type: 'string', default: '#leftController' },
        rightSelector: { type: 'string', default: '#rightController' },
        raycastSelector: { type: 'string', default: '.babiaxraycasterclass' },
      },

      init: function () {
        this.connected = { left: false, right: false };
        // The hand that acted most recently owns the pointer; 'right' is only
        // the starting default.
        this.lastUsed = 'right';
        this.inVR = false;
        this.pointerEls = { mouse: null, gaze: null, left: null, right: null };
        this.applyTimer = null;
        this.boundHandlers = [];
        this.input = createHeadsetInput(this);

        const sceneEl = this.el.sceneEl || this.el;
        const setup = this.setup.bind(this);
        if (sceneEl.hasLoaded) {
          setup();
        } else {
          sceneEl.addEventListener('loaded', setup, { once: true });
        }
      },

      remove: function () {
        if (this.applyTimer !== null) {
          clearTimeout(this.applyTimer);
          this.applyTimer = null;
        }
        this.input.detach();
        this.boundHandlers.forEach(function (entry) {
          entry.target.removeEventListener(entry.eventName, entry.handler);
        });
        this.boundHandlers = [];
      },

      setup: function () {
        const sceneEl = this.el.sceneEl || this.el;
        const data = this.data;
        this.pointerEls = {
          mouse: sceneEl.querySelector(data.mouseSelector),
          gaze: sceneEl.querySelector(data.gazeSelector),
          left: sceneEl.querySelector(data.leftSelector),
          right: sceneEl.querySelector(data.rightSelector),
        };

        this.listen(sceneEl, 'enter-vr', this.onEnterVR.bind(this));
        this.listen(sceneEl, 'exit-vr', this.onExitVR.bind(this));
        this.listen(sceneEl, 'controllersupdated', this.input.sourcesChanged);
        this.listenToController('left');
        this.listenToController('right');

        this.inVR = typeof sceneEl.is === 'function'
          ? !!(sceneEl.is('vr-mode') || sceneEl.is('ar-mode'))
          : false;
        if (this.inVR) { this.input.attach(sceneEl.xrSession); }
        this.applyPolicy();
      },

      tick: function () {
        this.input.tick();
      },

      listen: function (target, eventName, handler) {
        if (!target) {
          return;
        }
        target.addEventListener(eventName, handler);
        this.boundHandlers.push({ target: target, eventName: eventName, handler: handler });
      },

      listenToController: function (side) {
        const el = this.pointerEls[side];
        if (!el) {
          return;
        }
        const self = this;
        this.listen(el, 'controllerconnected', function () {
          self.connected[side] = true;
          self.scheduleApply();
        });
        this.listen(el, 'controllerdisconnected', function () {
          self.connected[side] = false;
          self.scheduleApply();
        });
        // Any deliberate use of this controller hands it the pointer, so the
        // user never has to think about which hand is "the" pointer.
        ACTIVITY_EVENTS.forEach(function (eventName) {
          self.listen(el, eventName, function () {
            self.markUsed(side);
          });
        });
        // laser-controls re-injects cursor + raycaster when the model loads,
        // after controllerconnected already ran — re-neutralize then too.
        this.listen(el, 'controllermodelready', function () {
          self.scheduleApply();
        });
        unifyControllerEvents(this.listen.bind(this), el, side);
      },

      markUsed: function (side) {
        if (this.lastUsed === side) {
          return;
        }
        // An active controller drag OWNS the pointer: while a screen is
        // grabbed (virtual-screen sets this scene state), no activity on the
        // other hand may steal the laser — disabling the dragging hand's
        // raycaster mid-grab freezes the drag (its pointer ray goes null).
        // Walking with the other stick during a grab is expressly supported.
        const sceneEl = this.el.sceneEl || this.el;
        if (typeof sceneEl.is === 'function' && sceneEl.is('codexr-screen-drag')) {
          return;
        }
        this.lastUsed = side;
        this.promoteNow(side);
      },

      // A press hands over NOW, not on the deferred timer: the cursor reads
      // its intersected element on this same triggerdown (see the header).
      // Activity events carry no laser-controls injection, so there is
      // nothing to wait for.
      promoteNow: function (side) {
        this.applyPolicy();
        if (this.activePointerName() !== side) {
          return;
        }
        const el = this.pointerEls[side];
        const components = el && el.components;
        const raycaster = components && components.raycaster;
        if (!raycaster || !raycaster.data || !raycaster.data.enabled
          || typeof raycaster.checkIntersections !== 'function') {
          return;
        }
        // Test the objects now (a dirty selector is refreshed inside) so the
        // raycaster-intersection event reaches the cursor before it reads
        // intersectedEl for this press.
        raycaster.checkIntersections();
        // Listener order is not ours to rely on: if the cursor already
        // handled this press (cursorDownEl captured as null), record the
        // element it now points at, or its triggerup clicks nothing.
        const cursor = components.cursor;
        if (cursor && cursor.isCursorDown && !cursor.cursorDownEl && cursor.intersectedEl) {
          cursor.cursorDownEl = cursor.intersectedEl;
        }
      },

      onEnterVR: function () {
        this.inVR = true;
        this.input.attach((this.el.sceneEl || this.el).xrSession);
        this.scheduleApply();
      },

      onExitVR: function () {
        this.inVR = false;
        this.input.detach();
        this.scheduleApply();
      },

      // Deferred so the policy runs AFTER laser-controls' own listener has
      // (re-)injected cursor/raycaster during the same event dispatch.
      scheduleApply: function () {
        if (this.applyTimer !== null) {
          return;
        }
        const self = this;
        this.applyTimer = setTimeout(function () {
          self.applyTimer = null;
          self.applyPolicy();
        }, 0);
      },

      hasLaser: function (side) {
        return this.connected[side] || this.input.points(side);
      },

      /** Whether what the person holds can walk them; without it the floor is where they go (codexr-immersive-rig). */
      canWalk: function () {
        return this.input.canWalk();
      },

      activePointerName: function () {
        if (!this.inVR) {
          return 'mouse';
        }
        // A look and a pinch, or a finger on the phone, is one press long.
        if (this.input.touching()) {
          return 'gaze';
        }
        // The hand you used last wins; the other one only steps in when the
        // preferred hand is not connected.
        const other = this.lastUsed === 'right' ? 'left' : 'right';
        if (this.hasLaser(this.lastUsed)) {
          return this.lastUsed;
        }
        if (this.hasLaser(other)) {
          return other;
        }
        // No controllers. Gaze is only a real pointer when an actual WebXR
        // session drives the head (mobile AR, a headset with sleeping
        // controllers) — A-Frame sets sceneEl.xrSession before enter-vr, and
        // the simulated entries (CodeXRDebug / emulator states without a
        // session) never do. There, the user is still at a desk with a mouse,
        // so the mouse keeps the pointer instead of a dead gaze cursor.
        const sceneEl = this.el.sceneEl || this.el;
        if (sceneEl.xrSession) {
          return 'gaze';
        }
        return 'mouse';
      },

      applyPolicy: function () {
        const active = this.activePointerName();
        this.applyMousePointer(this.pointerEls.mouse, active === 'mouse');
        this.applyGazePointer(this.pointerEls.gaze, active === 'gaze');
        this.applyControllerPointer(this.pointerEls.left, active === 'left');
        this.applyControllerPointer(this.pointerEls.right, active === 'right');
        SIDES.forEach((side) => {
          if (this.pointerEls[side] && this.input.points(side)) { this.ensureCursor(this.pointerEls[side]); }
        });
      },

      applyMousePointer: function (el, active) {
        if (!el) {
          return;
        }
        el.setAttribute('raycaster', 'enabled', active);
      },

      applyGazePointer: function (el, active) {
        if (!el) {
          return;
        }
        el.setAttribute('raycaster', 'enabled', active);
        // The reticle ring only shows while gaze is the active pointer.
        el.setAttribute('visible', active);
      },

      applyControllerPointer: function (el, active) {
        if (!el) {
          return;
        }
        el.setAttribute('raycaster', 'enabled', active);
        el.setAttribute('raycaster', 'showLine', active);
        if (!active) {
          // A disabled raycaster neither hovers nor clicks; the cursor stays
          // put on purpose — recreating it later would run A-Frame's cursor
          // resetRaycaster() and wipe the pointing direction laser-controls
          // installed from the controller model (see the header).
          //
          // The line needs one extra sweep: A-Frame's raycaster queues its
          // updateLine with setTimeout on EVERY intersecting tick, and that
          // callback redraws the line WITHOUT re-checking showLine — so a
          // redraw queued just before this demotion resurrects the line right
          // after it, and with the raycaster now disabled nothing ever clears
          // it again. That ghost is the steady "two lasers" state the WebXR
          // emulator showed. Sweeping one macrotask later runs after any
          // already-queued redraw; the guard keeps a re-promoted laser safe.
          setTimeout(function () {
            if (typeof el.getAttribute !== 'function' || typeof el.removeAttribute !== 'function') {
              return;
            }
            const ray = el.getAttribute('raycaster');
            if (ray && ray.showLine !== true && el.getAttribute('line')) {
              el.removeAttribute('line');
            }
          }, 0);
          return;
        }
        // laser-controls injects raycasters with objects: '' (the whole
        // scene) — the active laser must stay filtered to babia targets.
        el.setAttribute('raycaster', 'objects', this.data.raycastSelector);
        this.ensureCursor(el);
      },

      // laser-controls owns the cursor of the controllers it knows. A bare
      // hand, or a controller it does not name, has none: it gets one as soon
      // as it can point, not when it first presses, which would be too late
      // for that press. Creating a cursor runs resetRaycaster (see header):
      // snapshot the pointing ray first and put it back.
      ensureCursor: function (el) {
        if (typeof el.getAttribute !== 'function' || el.getAttribute('cursor')) {
          return;
        }
        const ray = el.getAttribute('raycaster') || {};
        const origin = ray.origin;
        const direction = ray.direction;
        el.setAttribute('cursor', 'rayOrigin: entity; fuse: false; downEvents: triggerdown; upEvents: triggerup');
        if (origin && direction) {
          el.setAttribute('raycaster', 'origin', origin);
          el.setAttribute('raycaster', 'direction', direction);
        }
      },
    });
  }
