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

  // Events that count as "this hand is the one being used right now".
  // Sticks are deliberately absent: they drive locomotion (see the header).
  const ACTIVITY_EVENTS = ['triggerdown', 'buttondown', 'gripdown'];

  function registerComponent(AFRAME) {
    if (!AFRAME || AFRAME.components['codexr-pointer-policy']) {
      return;
    }

    AFRAME.registerComponent('codexr-pointer-policy', {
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
        this.listenToController('left');
        this.listenToController('right');

        this.inVR = typeof sceneEl.is === 'function'
          ? !!(sceneEl.is('vr-mode') || sceneEl.is('ar-mode'))
          : false;
        this.applyPolicy();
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
        this.scheduleApply();
      },

      onExitVR: function () {
        this.inVR = false;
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

      activePointerName: function () {
        if (!this.inVR) {
          return 'mouse';
        }
        // The hand you used last wins; the other one only steps in when the
        // preferred hand is not connected.
        const other = this.lastUsed === 'right' ? 'left' : 'right';
        if (this.connected[this.lastUsed]) {
          return this.lastUsed;
        }
        if (this.connected[other]) {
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
        // laser-controls owns the cursor config on the active laser; make
        // sure one exists even if injection was skipped (e.g. unknown
        // controller name), so hover events reach babia. Creating a cursor
        // runs resetRaycaster (see header): snapshot the pointing ray first
        // and put it back, so even this fallback cannot re-aim the laser.
        if (typeof el.getAttribute === 'function' && !el.getAttribute('cursor')) {
          const ray = el.getAttribute('raycaster') || {};
          const origin = ray.origin;
          const direction = ray.direction;
          el.setAttribute('cursor', 'rayOrigin: entity; fuse: false');
          if (origin && direction) {
            el.setAttribute('raycaster', 'origin', origin);
            el.setAttribute('raycaster', 'direction', direction);
          }
        }
      },
    });
  }

  // ---- Raycast budget (#621) ----------------------------------------------
  //
  // A-Frame's raycaster (under every cursor: mouse, gaze, both lasers) tests
  // its objects on EVERY frame when `interval` is 0, which is what all our
  // scenes declare, even when neither the pointer nor the scene moved. And its
  // auto-refresh observes every attribute of every entity in the scene, so any
  // setAttribute anywhere (a label, a colour, a position) queues a mutation
  // record and re-runs the selector query on the next check.
  //
  // This patches the raycaster component once, for every scene that loads
  // this runtime, with two rules that change WHEN a check runs, never what it
  // finds:
  //   - a ray that moved is re-tested at most every `movingIntervalMs` (about
  //     every other frame at 60-90 Hz: hover follows the hand or the mouse);
  //   - a ray that did not move is re-tested every `idleIntervalMs`, which
  //     still catches content moving under a still pointer;
  //   - a press (mouse, touch, trigger, grip, select) first brings every
  //     pointer that skipped the last frame up to that frame (its ray as it
  //     was then), so a click lands on what A-Frame's every-frame check
  //     would have reported: the same target, never a newer one.
  // An author who sets `interval` explicitly keeps A-Frame's own behaviour.
  // The auto-refresh observer only watches the attributes the `objects`
  // selector can depend on (class, id and any [attribute] it names) plus
  // children added and removed; a selector we cannot read stays on the
  // original observe-everything behaviour.
  const RAYCAST_BUDGET = {
    movingIntervalMs: 20,
    idleIntervalMs: 100,
    epsilon: 1e-5,
  };
  const PRESS_EVENTS = ['mousedown', 'touchstart', 'triggerdown', 'gripdown', 'selectstart'];

  /** The attributes a raycaster `objects` selector can depend on, or null when it is not a plain one. */
  function observedAttributes(selector) {
    const text = String(selector || '').trim();
    if (!text || /[:\\]/.test(text)) {
      return null;
    }
    const names = ['class', 'id'];
    const pattern = /\[\s*([\w-]+)/g;
    let match = pattern.exec(text);
    while (match) {
      if (names.indexOf(match[1]) < 0) {
        names.push(match[1]);
      }
      match = pattern.exec(text);
    }
    return names;
  }

  function createRaycastGate() {
    return {
      checkedAt: -Infinity,
      moved: false,
      ox: NaN, oy: NaN, oz: NaN,
      dx: NaN, dy: NaN, dz: NaN,
      checks: 0,
      skips: 0,
      skippedTock: false,
      tockAt: 0,
    };
  }

  /** Records the ray's pose; true when it differs from the last one seen. No allocation. */
  function sampleRay(gate, ray, epsilon) {
    const o = ray.origin;
    const d = ray.direction;
    const eps = epsilon === undefined ? RAYCAST_BUDGET.epsilon : epsilon;
    const changed = !(Math.abs(o.x - gate.ox) <= eps && Math.abs(o.y - gate.oy) <= eps && Math.abs(o.z - gate.oz) <= eps
      && Math.abs(d.x - gate.dx) <= eps && Math.abs(d.y - gate.dy) <= eps && Math.abs(d.z - gate.dz) <= eps);
    if (changed) {
      gate.ox = o.x; gate.oy = o.y; gate.oz = o.z;
      gate.dx = d.x; gate.dy = d.y; gate.dz = d.z;
      gate.moved = true;
    }
    return changed;
  }

  /** Whether the raycaster should test its objects at `now` (pure, see the rules above). */
  function shouldCheck(gate, now, dirty, budget) {
    const settings = budget || RAYCAST_BUDGET;
    const elapsed = now - gate.checkedAt;
    if (!(elapsed >= 0)) {
      // First check, or a clock that went backwards (a new session's timeline).
      return true;
    }
    if (gate.moved || dirty) {
      return elapsed >= settings.movingIntervalMs;
    }
    return elapsed >= settings.idleIntervalMs;
  }

  // Instanced meshes: three tests EVERY instance (a matrix product and a full
  // Mesh.raycast each) as soon as the ray crosses the bounding sphere of the
  // whole set, which over a city means every frame. Agent Flow's floors alone
  // are ~2,800 instances. The replacement below keeps three's code path for
  // the instances that matter and skips the others with a sphere test done in
  // plain arithmetic, against a sphere that CONTAINS the one three would test
  // (same centre, radius scaled by the Frobenius norm of the world matrix,
  // which bounds any column of the product): a skipped instance is one three
  // would have rejected at its own bounding-sphere test. Same hits, same order.
  const INSTANCED_FILTER_MIN = 16;

  /**
   * True when the ray (origin o, direction d) passes farther than `radius`
   * from the centre c: three's Ray.distanceSqToPoint, without allocating.
   */
  function raySphereMiss(ox, oy, oz, dx, dy, dz, cx, cy, cz, radius) {
    const vx = cx - ox;
    const vy = cy - oy;
    const vz = cz - oz;
    const dd = dx * dx + dy * dy + dz * dz;
    const along = dd > 0 ? (vx * dx + vy * dy + vz * dz) / dd : 0;
    let distSq = vx * vx + vy * vy + vz * vz;
    if (along > 0) {
      distSq -= along * along * dd;
    }
    const reach = radius * 1.0001 + 1e-6;
    return distSq > reach * reach;
  }

  function installInstancedRaycast(THREE) {
    const proto = THREE && THREE.InstancedMesh && THREE.InstancedMesh.prototype;
    if (!proto || proto.codexrRaycastFilter || typeof proto.raycast !== 'function' || !THREE.Mesh || !THREE.Matrix4 || !THREE.Sphere) {
      return false;
    }
    const originalRaycast = proto.raycast;
    const scratchMesh = new THREE.Mesh();
    const instanceLocal = new THREE.Matrix4();
    const instanceWorld = new THREE.Matrix4();
    const setSphere = new THREE.Sphere();
    const found = [];
    proto.codexrRaycastFilter = true;
    if (root.CodeXRRaycastBudget) {
      // For the harness check that the filter returns three's own hits.
      root.CodeXRRaycastBudget.originalInstancedRaycast = originalRaycast;
    }
    proto.raycast = function (raycaster, intersects) {
      const geometry = this.geometry;
      const material = this.material;
      const count = this.count;
      const array = this.instanceMatrix && this.instanceMatrix.array;
      if (count < INSTANCED_FILTER_MIN || !array || !geometry || !raycaster || !raycaster.ray) {
        originalRaycast.call(this, raycaster, intersects);
        return;
      }
      if (material === undefined) {
        return;
      }
      // three's own first gate, unchanged: the set's (cached) bounding sphere.
      if (this.boundingSphere === null) {
        this.computeBoundingSphere();
      }
      const matrixWorld = this.matrixWorld;
      setSphere.copy(this.boundingSphere).applyMatrix4(matrixWorld);
      if (raycaster.ray.intersectsSphere(setSphere) === false) {
        return;
      }
      if (geometry.boundingSphere === null) {
        geometry.computeBoundingSphere();
      }
      const gs = geometry.boundingSphere;
      const gx = gs.center.x;
      const gy = gs.center.y;
      const gz = gs.center.z;
      const m = matrixWorld.elements;
      const worldNorm = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]
        + m[4] * m[4] + m[5] * m[5] + m[6] * m[6]
        + m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);
      const origin = raycaster.ray.origin;
      const direction = raycaster.ray.direction;
      scratchMesh.geometry = geometry;
      scratchMesh.material = material;
      for (let index = 0; index < count; index += 1) {
        const o = index * 16;
        const e0 = array[o]; const e1 = array[o + 1]; const e2 = array[o + 2];
        const e4 = array[o + 4]; const e5 = array[o + 5]; const e6 = array[o + 6];
        const e8 = array[o + 8]; const e9 = array[o + 9]; const e10 = array[o + 10];
        // Instance-local, then world, centre of the geometry's sphere.
        const lx = e0 * gx + e4 * gy + e8 * gz + array[o + 12];
        const ly = e1 * gx + e5 * gy + e9 * gz + array[o + 13];
        const lz = e2 * gx + e6 * gy + e10 * gz + array[o + 14];
        const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
        const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
        const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
        const scale = Math.sqrt(Math.max(e0 * e0 + e1 * e1 + e2 * e2, e4 * e4 + e5 * e5 + e6 * e6, e8 * e8 + e9 * e9 + e10 * e10));
        if (raySphereMiss(origin.x, origin.y, origin.z, direction.x, direction.y, direction.z, wx, wy, wz, gs.radius * scale * worldNorm)) {
          continue;
        }
        instanceLocal.fromArray(array, o);
        instanceWorld.multiplyMatrices(matrixWorld, instanceLocal);
        scratchMesh.matrixWorld = instanceWorld;
        scratchMesh.raycast(raycaster, found);
        for (let k = 0; k < found.length; k += 1) {
          const hit = found[k];
          hit.instanceId = index;
          hit.object = this;
          intersects.push(hit);
        }
        found.length = 0;
      }
    };
    return true;
  }

  function installRaycastBudget(AFRAME) {
    installInstancedRaycast(AFRAME && AFRAME.THREE);
    const component = AFRAME && AFRAME.components && AFRAME.components.raycaster;
    const proto = component && component.Component && component.Component.prototype;
    if (!proto || proto.codexrRaycastBudget || typeof proto.tock !== 'function'
      || typeof proto.checkIntersections !== 'function' || typeof proto.updateOriginDirection !== 'function') {
      return false;
    }
    const originalTock = proto.tock;
    const originalUpdate = proto.update;
    const originalAddEventListeners = proto.addEventListeners;
    const originalRemove = proto.remove;
    const live = new Set();

    proto.codexrRaycastBudget = true;

    proto.tock = function (time) {
      const data = this.data;
      if (!data || !data.enabled) {
        return;
      }
      if (data.interval > 0) {
        originalTock.call(this, time);
        return;
      }
      let gate = this.codexrRaycastGate;
      if (!gate) {
        gate = this.codexrRaycastGate = createRaycastGate();
        live.add(this);
      }
      // Cheap (one matrix update, two vector writes) next to the intersection
      // test it may save; checkIntersections repeats it, as it always did.
      this.updateOriginDirection();
      sampleRay(gate, this.raycaster.ray);
      if (!shouldCheck(gate, time, this.dirty)) {
        gate.skips += 1;
        gate.skippedTock = true;
        gate.tockAt = time;
        return;
      }
      runCheck(this, gate, time);
    };

    function runCheck(raycaster, gate, time) {
      gate.skippedTock = false;
      gate.checkedAt = time;
      gate.moved = false;
      gate.checks += 1;
      raycaster.prevCheckTime = time;
      raycaster.checkIntersections();
    }

    proto.addEventListeners = function () {
      const attributes = observedAttributes(this.data && this.data.objects);
      if (!this.data || !this.data.autoRefresh || !attributes || !this.observer || !this.el || !this.el.sceneEl) {
        originalAddEventListeners.call(this);
        return;
      }
      this.observer.observe(this.el.sceneEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: attributes,
      });
      this.el.sceneEl.addEventListener('object3dset', this.setDirty);
      this.el.sceneEl.addEventListener('object3dremove', this.setDirty);
    };

    proto.update = function (oldData) {
      originalUpdate.call(this, oldData);
      // The observer's attribute filter follows the selector it serves.
      if (oldData && this.data.objects !== oldData.objects && this.data.autoRefresh && this.el && this.el.isPlaying) {
        this.removeEventListeners();
        this.addEventListeners();
      }
    };

    proto.remove = function () {
      live.delete(this);
      originalRemove.call(this);
    };

    // A press re-tests every live pointer before the cursor reads its target
    // (capture phase on the window runs ahead of the canvas and the entity).
    const keepRay = function () {};
    const onPress = function () {
      live.forEach(function (raycaster) {
        const gate = raycaster.codexrRaycastGate;
        if (!gate || !gate.skippedTock || !raycaster.data || !raycaster.data.enabled || raycaster.data.interval > 0) {
          return;
        }
        // Exactly what A-Frame would hold at this press: the check of the
        // last frame, with the ray as it was on that frame (a mousemove that
        // arrived since then is picked up on the next frame, as before).
        const ray = raycaster.raycaster.ray;
        ray.origin.set(gate.ox, gate.oy, gate.oz);
        ray.direction.set(gate.dx, gate.dy, gate.dz);
        raycaster.updateOriginDirection = keepRay;
        try {
          runCheck(raycaster, gate, gate.tockAt);
        } finally {
          delete raycaster.updateOriginDirection;
        }
      });
    };
    if (typeof root.addEventListener === 'function') {
      PRESS_EVENTS.forEach(function (name) {
        root.addEventListener(name, onPress, true);
      });
    }

    // Raycasters that already started observe everything: re-attach them.
    try {
      const doc = root.document;
      const els = doc && typeof doc.querySelectorAll === 'function' ? doc.querySelectorAll('[raycaster]') : [];
      Array.prototype.forEach.call(els, function (el) {
        const raycaster = el.components && el.components.raycaster;
        if (raycaster && el.isPlaying && raycaster.data && raycaster.data.autoRefresh) {
          raycaster.removeEventListeners();
          raycaster.addEventListeners();
        }
      });
    } catch {
      // A scene still parsing has nothing to re-attach.
    }
    return true;
  }

  root.CodeXRRaycastBudget = {
    settings: RAYCAST_BUDGET,
    observedAttributes: observedAttributes,
    createGate: createRaycastGate,
    sampleRay: sampleRay,
    shouldCheck: shouldCheck,
    install: installRaycastBudget,
    installInstancedRaycast: installInstancedRaycast,
    raySphereMiss: raySphereMiss,
    /** Checks run and skipped by each live pointer, for the harnesses. */
    stats: function () {
      const out = [];
      const doc = root.document;
      const els = doc && typeof doc.querySelectorAll === 'function' ? doc.querySelectorAll('[raycaster]') : [];
      Array.prototype.forEach.call(els, function (el) {
        const gate = el.components && el.components.raycaster && el.components.raycaster.codexrRaycastGate;
        if (gate) {
          out.push({ id: el.id || '', checks: gate.checks, skips: gate.skips });
        }
      });
      return out;
    },
  };

  function registerAll(AFRAME) {
    registerComponent(AFRAME);
    installRaycastBudget(AFRAME);
  }

  if (root.AFRAME) {
    registerAll(root.AFRAME);
  } else {
    root.addEventListener('load', function () {
      registerAll(root.AFRAME);
    });
  }
});
