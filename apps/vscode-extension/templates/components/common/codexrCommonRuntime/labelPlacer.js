// == codexrCommonRuntime.js | labelPlacer (assembled per manifest.json; see COMPONENTS.md) ==
  /**
   * createLabelPlacer(options) -> placer
   * options.camera(): the camera (default: the scene's), options.occluders():
   *   the Object3D roots whose meshes can cover a label, options.intervalMs,
   *   options.maxRays (per check, default 320), options.easeMs, options.budgetMs
   *   (per frame, default 2; Infinity checks in one go), options.now (the clock, ms).
   * A check is time-sliced (#675): it runs at most budgetMs per tick and
   *   resumes on the next one; its result is applied when it ends, the same
   *   placement a one-go check gives. Labels added or removed mid-check
   *   restart it; a home, size or refresh() change starts the next one.
   * placer.add(id, { el (an a-entity) or object3D, width, height (in the parent's units), pivot,
   *   priority, allowBelow, candidates ([[dx, dy]...] in label sizes, or 'near'
   *   to stay beside what it names), gap, facing ('viewer', the default, for a
   *   label that turns to the eye; 'fixed' for a plane that keeps its own
   *   orientation, measured from its world matrix), overScene (a card drawn over
   *   the scene, drawOverScene: no rays, it moves only off another label), onPlace(localPosition) })
   * Each check passes the camera's viewport to the solver, so labels that only
   *   meet off screen do not move.
   * placer.setHome(id, {x, y, z}) in the label's parent coordinates: the label
   *   is drawn at home plus the offset the engine chose (call it instead of
   *   setting the position yourself); placer.positionOf(id) -> where it is drawn;
   * placer.setSize(id, width, height);
   * placer.remove(id); placer.tick(timeMs, dtMs) every frame (cheap: eases;
   *   a check every intervalMs); placer.refresh() checks on the next tick;
   * placer.settle() runs a whole check now (harnesses); placer.stats();
   * placer.snapshot() -> [{ id, dx, dy, clear, blocked, overlaps }];
   * placer.labelOnRay(origin, direction, ids) -> { id, distance } of the
   *   nearest shown label (among `ids` when given) whose drawn rectangle a
   *   world-space ray crosses, or null: a pointer on a card (#1140).
   */
  function createLabelPlacer(options) {
    const opts = options || {};
    const T = root.THREE || root.AFRAME?.THREE;
    const entries = new Map();
    const labelRoots = new Set();
    const interval = Number.isFinite(opts.intervalMs) ? opts.intervalMs : LABEL_PLACEMENT.intervalMs;
    const easeMs = Number.isFinite(opts.easeMs) ? opts.easeMs : LABEL_PLACEMENT.easeMs;
    let lastCheck = -Infinity;
    let dirty = true;
    let raycaster = null;
    let hits = [];
    let scratch = null;
    // Time slicing (#675): the pass in flight, if any, and how many passes in a row were dropped.
    const budgetMs = Number.isFinite(opts.budgetMs) || opts.budgetMs === Infinity ? opts.budgetMs : LABEL_PLACEMENT.budgetMs;
    const clock = typeof opts.now === 'function' ? opts.now
      : (root.performance && typeof root.performance.now === 'function' ? function () { return root.performance.now(); } : Date.now);
    let pass = null;
    let restarts = 0;
    const stats = { passes: 0, restarts: 0, lastSlices: 0 };

    function camera() {
      return typeof opts.camera === 'function' ? opts.camera() : doc()?.querySelector?.('a-scene')?.camera;
    }

    function occluderRoots() {
      const list = typeof opts.occluders === 'function' ? opts.occluders() : opts.occluders;
      return (Array.isArray(list) ? list : [list]).filter(Boolean);
    }

    /**
     * The meshes that can cover a label, gathered once per check: what
     * ignoredOccluder would discard for every hit (hidden subtrees, the labels
     * themselves, lines, glows, see-through materials) is never ray-tested.
     * Visibility and materials do not change while a check runs, so a ray
     * finds the same blocker it found when every object was tested (#621).
     */
    function collectOccluders(roots) {
      const list = [];
      function hiddenAbove(node) {
        for (let up = node.parent; up; up = up.parent) {
          if (up.visible === false || labelRoots.has(up) || up.userData?.codexrLabelIgnore) {
            return true;
          }
        }
        return false;
      }
      function visit(node) {
        if (node.visible === false || labelRoots.has(node) || node.userData?.codexrLabelIgnore) {
          return;
        }
        if (typeof node.raycast === 'function' && !ignoredOccluder(node, labelRoots)) {
          list.push(node);
        }
        const children = node.children || [];
        for (let i = 0; i < children.length; i += 1) {
          visit(children[i]);
        }
      }
      roots.forEach(function (rootObject) {
        if (rootObject && !hiddenAbove(rootObject)) {
          visit(rootObject);
        }
      });
      return list;
    }

    /**
     * World bounding sphere of a plain mesh, as Mesh.raycast computes it, or
     * null when three's own test should run (instanced, skinned, batched or
     * custom raycast objects).
     */
    function meshWorldSphere(object, reuse) {
      if (!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh || object.isBatchedMesh
        || object.raycast !== T.Mesh?.prototype?.raycast || !object.geometry || !T.Sphere) {
        return null;
      }
      // A sphere three has not computed yet is left to three: computing it
      // here would touch geometries the renderer never bounds (and log
      // three's NaN warning for scratch buffers).
      const geometry = object.geometry;
      if (!geometry.boundingSphere || !Number.isFinite(geometry.boundingSphere.radius)) {
        return null;
      }
      return (reuse || new T.Sphere()).copy(geometry.boundingSphere).applyMatrix4(object.matrixWorld);
    }

    /**
     * True when the segment from `origin` along the unit `direction` up to
     * `far` cannot touch the sphere: Mesh.raycast would return at its own
     * sphere test (it uses the same sphere and a shorter ray).
     */
    function sphereOffRay(origin, direction, far, sphere) {
      const c = sphere.center;
      const vx = c.x - origin.x;
      const vy = c.y - origin.y;
      const vz = c.z - origin.z;
      const reach = sphere.radius * 1.0001 + 1e-6;
      const toCentreSq = vx * vx + vy * vy + vz * vz;
      if (toCentreSq <= reach * reach) {
        return false;
      }
      if (Math.sqrt(toCentreSq) - reach > far) {
        return true;
      }
      const along = vx * direction.x + vy * direction.y + vz * direction.z;
      return along <= 0 || toCentreSq - along * along > reach * reach;
    }

    /**
     * The ray test of one pass. The meshes that can cover a label are
     * gathered once per pass; their world spheres are refreshed once per
     * slice (`newSlice()`), so a mesh that moved between two slices of the
     * same pass is culled where it is now, as Mesh.raycast itself sees it.
     */
    function blockedBy(roots) {
      let occluders = null;
      // One sphere per mesh, refreshed in place the first time a slice tests
      // that mesh (lazily, so a slice that stops early on its budget, or a ray
      // blocked by the first mesh, never pays for the rest), and allocated
      // once per pass instead of once per mesh per slice.
      const spheres = [];
      const pool = [];
      const freshIn = [];
      let slice = 0;
      const test = function (eye, point) {
        const dx = point.x - eye.x; const dy = point.y - eye.y; const dz = point.z - eye.z;
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (distance < 1e-4) {
          return false;
        }
        raycaster.ray.origin.set(eye.x, eye.y, eye.z);
        raycaster.ray.direction.set(dx / distance, dy / distance, dz / distance);
        raycaster.near = 0;
        raycaster.far = distance - 0.005;
        if (!occluders) {
          occluders = collectOccluders(roots);
        }
        const origin = raycaster.ray.origin;
        const direction = raycaster.ray.direction;
        for (let r = 0; r < occluders.length; r += 1) {
          const object = occluders[r];
          // Raycaster.intersectObject's own layer test, kept.
          if (object.layers && !object.layers.test(raycaster.layers)) {
            continue;
          }
          if (freshIn[r] !== slice) {
            // Same sphere as before for the whole slice: matrices do not move within one tick.
            freshIn[r] = slice;
            spheres[r] = meshWorldSphere(object, pool[r]);
            if (spheres[r]) { pool[r] = spheres[r]; }
          }
          if (spheres[r] && sphereOffRay(origin, direction, raycaster.far, spheres[r])) {
            continue;
          }
          hits.length = 0;
          object.raycast(raycaster, hits);
          for (let i = 0; i < hits.length; i += 1) {
            if (!ignoredOccluder(hits[i].object, labelRoots)) {
              return true;
            }
          }
        }
        return false;
      };
      test.newSlice = function () { slice += 1; };
      return test;
    }

    function parentOf(entry) {
      return entry.object3D?.parent || null;
    }

    function worldScale(entry) {
      const parent = parentOf(entry);
      if (!parent?.getWorldScale) {
        return 1;
      }
      const s = parent.getWorldScale(scratch.scale);
      return (Math.abs(s.x) + Math.abs(s.y)) / 2 || 1;
    }

    /** A 'fixed' label's own right axis, flat, from its world matrix; null for a label that faces the viewer. */
    function fixedRightOf(entry) {
      if (entry.facing !== 'fixed' || !entry.object3D?.matrixWorld) {
        return null;
      }
      entry.object3D.updateWorldMatrix?.(true, false);
      const axis = new T.Vector3().setFromMatrixColumn(entry.object3D.matrixWorld, 0);
      const flat = Math.hypot(axis.x, axis.z);
      return flat > 1e-6 ? { x: axis.x / flat, y: 0, z: axis.z / flat } : null;
    }

    function apply(entry) {
      if (!entry.home || !entry.object3D) {
        return;
      }
      const x = entry.home.x + entry.offset.x;
      const y = entry.home.y + entry.offset.y;
      const z = entry.home.z + entry.offset.z;
      const last = entry.applied;
      if (last && Math.abs(last.x - x) + Math.abs(last.y - y) + Math.abs(last.z - z) < 1e-6) {
        return;
      }
      entry.applied = { x: x, y: y, z: z };
      // Through the entity when there is one, so its position component agrees.
      if (entry.el?.setAttribute) {
        entry.el.setAttribute('position', { x: x, y: y, z: z });
      } else {
        entry.object3D.position.set(x, y, z);
      }
      if (typeof entry.onPlace === 'function') {
        entry.onPlace({ x: x, y: y, z: z });
      }
    }

    /**
     * Starts a pass (#675): the camera, the viewport and every label's home
     * and size are read now, once; the solve then runs in slices over the
     * next ticks against that snapshot. Null when no label is shown.
     */
    function beginPass(cam) {
      const parentItems = [];
      cam.updateMatrixWorld?.();
      const eye = cam.getWorldPosition(new T.Vector3());
      const forward = cam.getWorldDirection(new T.Vector3());
      entries.forEach(function (entry, id) {
        const parent = parentOf(entry);
        if (!entry.home || !parent || !isShownInScene(entry.object3D)) {
          return;
        }
        parent.updateWorldMatrix?.(true, false);
        const home = parent.localToWorld(new T.Vector3(entry.home.x, entry.home.y, entry.home.z));
        const scale = worldScale(entry);
        const current = entry.placed || { dx: 0, dy: 0 };
        const right = fixedRightOf(entry);
        parentItems.push({
          id: id, home: home, width: entry.width * scale, height: entry.height * scale, pivot: entry.pivot, right: right,
          priority: entry.priority, allowBelow: entry.allowBelow, candidates: entry.candidates, overScene: entry.overScene,
          gap: (Number.isFinite(entry.gap) ? entry.gap : 0.02) * scale, current: current,
        });
      });
      if (!parentItems.length) {
        return null;
      }
      const roots = occluderRoots();
      // The viewport in tan units: labels that only meet off screen do not clash.
      // In a headset the camera's fov/aspect describe the desktop canvas, not
      // the eyes: read the projection three.js copied from the XR camera.
      const presenting = sceneElement()?.renderer?.xr?.isPresenting === true;
      const xrView = presenting ? labelViewFromProjection(cam.projectionMatrix?.elements) : null;
      const tanY = Number.isFinite(cam.fov) ? Math.tan(cam.fov * Math.PI / 360) / (cam.zoom || 1) : null;
      const view = xrView || (tanY && Number.isFinite(cam.aspect) ? { x: tanY * cam.aspect, y: tanY } : null);
      const isBlocked = roots.length ? blockedBy(roots) : null;
      const homes = new Map();
      parentItems.forEach(function (item) { homes.set(item.id, item.home); });
      return {
        homes: homes, isBlocked: isBlocked, slices: 0,
        solve: createLabelSolve(parentItems, {
          eye: eye, forward: forward, view: view, maxRays: Number.isFinite(opts.maxRays) ? opts.maxRays : 320, isBlocked: isBlocked,
        }),
      };
    }

    /**
     * Applies a finished pass. The offset is taken between the spot and the
     * home as both were in world space when the pass began, then turned into
     * the parent's frame as it is now: a label whose parent travelled while
     * the pass ran (a UFO's name tag) keeps the offset, not the old place.
     */
    function finishPass(done) {
      done.solve.results.forEach(function (result) {
        const entry = entries.get(result.id);
        const parent = entry && parentOf(entry);
        if (!parent || !entry.home) {
          return;
        }
        const home = done.homes.get(result.id);
        const local = parent.worldToLocal(new T.Vector3(result.x, result.y, result.z));
        const localHome = parent.worldToLocal(new T.Vector3(home.x, home.y, home.z));
        entry.placed = { dx: result.dx, dy: result.dy };
        entry.status = result;
        entry.target = { x: local.x - localHome.x, y: local.y - localHome.y, z: local.z - localHome.z };
      });
      stats.passes += 1;
      stats.lastSlices = done.slices;
    }

    /** Runs the pass for at most `budget` ms (Infinity: to its end); true once it is finished and applied. */
    function runPass(budget) {
      const started = clock();
      pass.slices += 1;
      pass.isBlocked?.newSlice?.();
      const finished = pass.solve.step(Number.isFinite(budget) ? function () { return clock() - started >= budget; } : null);
      if (finished) {
        const done = pass;
        pass = null;
        restarts = 0;
        finishPass(done);
      }
      return finished;
    }

    /** Labels came or went: the pass in flight is dropped and the next tick starts a fresh one. */
    function invalidate() {
      dirty = true;
      if (pass && restarts < LABEL_PLACEMENT.maxRestarts) {
        pass = null;
        restarts += 1;
        stats.restarts += 1;
      }
    }

    /** Begins a pass from the scene's camera; false when there is no camera yet. */
    function startPass() {
      const cam = camera();
      if (!cam?.getWorldPosition) {
        return false;
      }
      raycaster = raycaster || new T.Raycaster();
      raycaster.camera = cam;
      scratch = scratch || { scale: new T.Vector3() };
      dirty = false;
      pass = beginPass(cam);
      return true;
    }

    function ease(entry, dt) {
      const target = entry.target || { x: 0, y: 0, z: 0 };
      const o = entry.offset;
      const dx = target.x - o.x; const dy = target.y - o.y; const dz = target.z - o.z;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-5) {
        return false;
      }
      const k = easeMs > 0 && Number.isFinite(dt) ? Math.min(1, dt / easeMs * 2.2) : 1;
      if (k >= 1 || Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-3) {
        o.x = target.x; o.y = target.y; o.z = target.z;
      } else {
        o.x += dx * k; o.y += dy * k; o.z += dz * k;
      }
      return true;
    }

    const placer = {
      add(id, spec) {
        const s = spec || {};
        const object3D = s.object3D || s.el?.object3D || null;
        const el = s.el || null;
        const previous = entries.get(id);
        if (previous?.object3D) {
          labelRoots.delete(previous.object3D);
        }
        const entry = {
          object3D: object3D, el: el, width: Number(s.width) || 0.1, height: Number(s.height) || 0.05,
          pivot: s.pivot || { x: 0.5, y: 0.5 }, priority: Number(s.priority) || 0, allowBelow: !!s.allowBelow,
          candidates: s.candidates || null, gap: s.gap, onPlace: s.onPlace || null, facing: s.facing === 'fixed' ? 'fixed' : 'viewer',
          overScene: !!s.overScene,
          home: previous?.home || null, offset: previous?.offset || { x: 0, y: 0, z: 0 },
          target: previous?.target || null, placed: previous?.placed || null, status: previous?.status || null,
        };
        entries.set(id, entry);
        if (object3D) {
          labelRoots.add(object3D);
        }
        invalidate();
        return placer;
      },
      has(id) { return entries.has(id); },
      /** The candidates a label was added with (null: the default ring). */
      candidatesOf(id) { return entries.get(id)?.candidates || null; },
      remove(id) {
        const entry = entries.get(id);
        if (entry?.object3D) {
          labelRoots.delete(entry.object3D);
        }
        if (entries.delete(id)) {
          invalidate();
        }
      },
      setHome(id, home) {
        const entry = entries.get(id);
        if (!entry || !home) {
          return;
        }
        const moved = !entry.home || Math.abs(entry.home.x - home.x) + Math.abs(entry.home.y - home.y) + Math.abs(entry.home.z - home.z) > 0.05;
        entry.home = { x: Number(home.x) || 0, y: Number(home.y) || 0, z: Number(home.z) || 0 };
        // A jump (a legend moving to another building) is checked on the next
        // tick; a label that drifts with what it follows waits for the interval.
        if (moved) {
          dirty = true;
        }
        apply(entry);
      },
      setSize(id, width, height) {
        const entry = entries.get(id);
        if (!entry) {
          return;
        }
        if (Math.abs(entry.width - width) > 1e-4 || Math.abs(entry.height - height) > 1e-4) {
          dirty = true;
        }
        entry.width = Number(width) || entry.width;
        entry.height = Number(height) || entry.height;
      },
      refresh() { dirty = true; },
      /**
       * Runs a whole check now, in one go, from the current state (a pass in
       * flight is dropped): for harnesses and one-off jumps that must read
       * the result at once. tick() then eases toward it as usual.
       */
      settle() {
        pass = null;
        if (T?.Vector3 && entries.size && startPass()) {
          runPass(Infinity);
        }
      },
      /** Slicing counters: passes finished, passes dropped, slices of the last pass, and whether one is in flight. */
      stats() { return { passes: stats.passes, restarts: stats.restarts, lastSlices: stats.lastSlices, running: !!pass }; },
      positionOf(id) {
        const applied = entries.get(id)?.applied;
        return applied ? { x: applied.x, y: applied.y, z: applied.z } : null;
      },
      tick(timeMs, dtMs) {
        if (!T?.Vector3 || !entries.size) {
          pass = null;
          return;
        }
        const now = Number(timeMs) || 0;
        // A change (dirty) while a pass runs waits for that pass: it starts
        // the next one as soon as this one ends. Only labels coming or going
        // drop the pass in flight (invalidate).
        if (!pass && (dirty || now - lastCheck >= interval || now < lastCheck)) {
          if (startPass()) {
            lastCheck = now;
          }
        }
        if (pass) {
          runPass(budgetMs);
        }
        const dt = Number.isFinite(dtMs) ? dtMs : 16;
        entries.forEach(function (entry) {
          ease(entry, dt);
          apply(entry);
        });
      },
      labelOnRay(origin, direction, ids) {
        if (!T?.Vector3 || !origin || !direction) {
          return null;
        }
        scratch = scratch || { scale: new T.Vector3() };
        // Labels turn to the camera: their rectangles are measured from it (the ray may leave a hand).
        const cam = camera();
        const eye = cam?.getWorldPosition ? cam.getWorldPosition(new T.Vector3()) : origin;
        let best = null;
        entries.forEach(function (entry, id) {
          const parent = parentOf(entry);
          if ((ids && ids.indexOf(id) === -1) || !entry.applied || !parent || !isShownInScene(entry.object3D)) {
            return;
          }
          parent.updateWorldMatrix?.(true, false);
          const at = parent.localToWorld(new T.Vector3(entry.applied.x, entry.applied.y, entry.applied.z));
          const scale = worldScale(entry);
          const rect = labelWorldRect(eye, at, entry.width * scale, entry.height * scale, entry.pivot, fixedRightOf(entry));
          const t = labelRayHit(origin, direction, rect, entry.width * scale, entry.height * scale);
          if (t !== null && (!best || t < best.distance)) {
            best = { id: id, distance: t };
          }
        });
        return best;
      },
      snapshot() {
        const out = [];
        entries.forEach(function (entry, id) {
          const status = entry.status || {};
          out.push({ id: id, dx: entry.placed?.dx || 0, dy: entry.placed?.dy || 0, clear: status.clear !== false, blocked: status.blocked || 0, overlaps: status.overlaps || 0 });
        });
        return out;
      },
      dispose() {
        pass = null;
        entries.clear();
        labelRoots.clear();
        hits = [];
      },
    };
    return placer;
  }
