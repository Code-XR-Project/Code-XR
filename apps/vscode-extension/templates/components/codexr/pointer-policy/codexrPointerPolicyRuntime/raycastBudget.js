// == codexrPointerPolicyRuntime.js | raycastBudget (assembled per manifest.json; see COMPONENTS.md) ==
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
  // finds (what it finds changes only in skipHiddenControls, below):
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

  /** Tests a ray that has just been set, and the press on its way does not go back to the ray of the last frame. */
  function checkNow(raycaster) {
    if (!raycaster) { return; }
    if (raycaster.codexrRaycastGate) { raycaster.codexrRaycastGate.skippedTock = false; }
    raycaster.checkIntersections();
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

  /** A control that is not drawn, itself or the panel it is in. */
  function isHiddenControl(el) {
    if (!el?.hasAttribute?.('data-codexr-interactive')) { return false; }
    for (let object = el.object3D; object; object = object.parent) {
      if (!object.visible) { return true; }
    }
    return false;
  }

  /**
   * three and A-Frame also hit what is not drawn, so a folded row lying where
   * a button is could take its press. Only controls: some hit areas are hidden
   * on purpose.
   */
  function skipHiddenControls(raycaster) {
    if (!raycaster || raycaster.codexrSkipsHidden) { return; }
    raycaster.codexrSkipsHidden = true;
    const intersectObjects = raycaster.intersectObjects;
    raycaster.intersectObjects = function () {
      const hits = intersectObjects.apply(this, arguments);
      let kept = 0;
      for (let index = 0; index < hits.length; index += 1) {
        if (!isHiddenControl(hits[index].object.el)) { hits[kept] = hits[index]; kept += 1; }
      }
      hits.length = kept;
      return hits;
    };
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
    const originalCheck = proto.checkIntersections;
    const live = new Set();

    proto.codexrRaycastBudget = true;

    proto.checkIntersections = function () {
      skipHiddenControls(this.raycaster);
      originalCheck.call(this);
    };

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
    skipHiddenControls: skipHiddenControls,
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
