// == codexrCommonRuntime.js | cameraMover (assembled per manifest.json; see COMPONENTS.md) ==
  /** The camera entity, the entity a mover moves (its rig, or itself) and its look-controls when they drive it. */
  function cameraRig(scene) {
    const el = scene || sceneElement();
    const head = el?.camera?.el || doc()?.querySelector?.('[camera]') || null;
    if (!head?.object3D) { return null; }
    const parent = head.parentEl && head.parentEl !== el && head.parentEl.object3D ? head.parentEl : null;
    const look = head.components?.['look-controls'];
    const lookOn = !!(look?.pitchObject && look?.yawObject && look.data?.enabled !== false);
    return { head: head, body: parent || head, look: lookOn ? look : null };
  }

  /**
   * A camera mover: current / departure / goal poses (in the space of an
   * optional Object3D, world space without one), an eased arc flight between
   * them, a soft follow of a goal that keeps moving, and the bookkeeping that
   * tells its own writes from the viewer's. Options: ease(t), flightMs(d),
   * followMs. Allocates its two scratch vectors once.
   */
  function createCameraMover(options) {
    const o = options || {};
    const ease = typeof o.ease === 'function' ? o.ease : cameraFlightEase;
    const flightMs = typeof o.flightMs === 'function' ? o.flightMs : cameraFlightMs;
    const followMs = Number(o.followMs) > 0 ? Number(o.followMs) : FLIGHT_FOLLOW_MS;
    let vecA = null;
    let vecB = null;
    const mover = {
      cur: newPose(),
      from: newPose(),
      goal: newPose(),
      flight: { t: 1, ms: 0, lift: 0, arc: 0 },
      // What the mover last wrote, to tell its own moves from the viewer's.
      written: { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, valid: false },
      moves: 0
    };

    function vectors() {
      const T = flightThree();
      if (!vecA && T?.Vector3) {
        vecA = new T.Vector3();
        vecB = new T.Vector3();
      }
      return !!vecA;
    }

    /** Reads the camera's current world pose into cur (in `space`), so a flight leaves from where the viewer is. */
    mover.read = function (rig, space) {
      if (!rig || !vectors()) { return false; }
      const camera = rig.head.object3D;
      camera.updateMatrixWorld?.(true);
      camera.getWorldPosition(vecA);
      camera.getWorldDirection(vecB);
      // getWorldDirection is the camera's +z; it looks down -z.
      vecB.multiplyScalar(-2).add(vecA);
      if (space) {
        space.updateMatrixWorld?.(true);
        space.worldToLocal(vecA);
        space.worldToLocal(vecB);
      }
      const cur = mover.cur;
      cur.px = vecA.x; cur.py = vecA.y; cur.pz = vecA.z;
      cur.tx = vecB.x; cur.ty = vecB.y; cur.tz = vecB.z;
      return true;
    };

    /** Writes cur onto the rig (position) and the look-controls or the rig (orientation). */
    mover.apply = function (rig, space) {
      if (!rig || !vectors()) { return false; }
      const a = vecA;
      const b = vecB;
      const cur = mover.cur;
      const written = mover.written;
      a.set(cur.px, cur.py + mover.flight.lift, cur.pz);
      b.set(cur.tx, cur.ty, cur.tz);
      if (space) {
        space.updateMatrixWorld?.(true);
        space.localToWorld(a);
        space.localToWorld(b);
      }
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.max(-1.45, Math.min(1.45, Math.atan2(dy, Math.sqrt(dx * dx + dz * dz))));
      const body = rig.body.object3D;
      const head = rig.head.object3D;
      if (rig.look) {
        // The rig keeps its own (yaw-only) turn; look-controls carry the rest,
        // so handing back is seamless: the viewer's next drag starts here.
        // A rig tilted by hand (rotation="-16 8 0") would tilt the whole
        // view: only its yaw stays, look-controls carry the pitch.
        if (rig.body !== rig.head && (body.rotation.x !== 0 || body.rotation.z !== 0)) {
          body.rotation.x = 0;
          body.rotation.z = 0;
        }
        const lookYaw = yaw - (rig.body === rig.head ? 0 : body.rotation.y);
        rig.look.pitchObject.rotation.x = pitch;
        rig.look.yawObject.rotation.y = lookYaw;
        head.rotation.x = pitch;
        head.rotation.y = lookYaw;
        written.pitch = pitch;
        written.yaw = lookYaw;
      } else {
        body.rotation.order = 'YXZ';
        body.rotation.set(pitch, yaw, 0);
        if (rig.body !== rig.head) { head.rotation.set(0, 0, 0); }
        written.pitch = pitch;
        written.yaw = yaw;
      }
      // The camera stands at the eye: the rig sits that far below/behind it.
      if (rig.body !== rig.head) {
        body.updateMatrix?.();
        b.copy(head.position).applyEuler(body.rotation);
        a.sub(b);
      }
      if (body.parent && body.parent !== body.el?.sceneEl?.object3D) { body.parent.worldToLocal(a); }
      body.position.set(a.x, a.y, a.z);
      written.x = a.x; written.y = a.y; written.z = a.z;
      written.valid = true;
      mover.moves += 1;
      return true;
    };

    /** True when something other than this mover moved the camera since its last write. */
    mover.movedByViewer = function (rig) {
      const w = mover.written;
      if (!w.valid || !rig) { return false; }
      const p = rig.body.object3D.position;
      if (Math.abs(p.x - w.x) > FLIGHT_EPSILON || Math.abs(p.y - w.y) > FLIGHT_EPSILON || Math.abs(p.z - w.z) > FLIGHT_EPSILON) { return true; }
      if (rig.look) {
        return Math.abs(rig.look.pitchObject.rotation.x - w.pitch) > FLIGHT_EPSILON || Math.abs(rig.look.yawObject.rotation.y - w.yaw) > FLIGHT_EPSILON;
      }
      const r = rig.body.object3D.rotation;
      return Math.abs(r.x - w.pitch) > FLIGHT_EPSILON || Math.abs(r.y - w.yaw) > FLIGHT_EPSILON;
    };

    /**
     * Starts a flight from cur to goal; `reduced` cuts straight to the goal.
     * Options: ms (the flight's length, else from the distance), arcMax
     * (the highest lift of the arc, 0.6).
     */
    mover.start = function (reduced, startOptions) {
      const cur = mover.cur;
      const goal = mover.goal;
      const flight = mover.flight;
      if (reduced) {
        copyFlightPose(cur, goal);
        flight.t = 1;
        flight.lift = 0;
        return;
      }
      copyFlightPose(mover.from, cur);
      const dx = goal.px - cur.px;
      const dy = goal.py - cur.py;
      const dz = goal.pz - cur.pz;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const arcMax = Number.isFinite(startOptions?.arcMax) ? startOptions.arcMax : 0.6;
      flight.t = 0;
      flight.ms = Number(startOptions?.ms) > 0 ? Number(startOptions.ms) : flightMs(distance);
      flight.arc = Math.min(arcMax, distance * 0.18);
    };

    /** One frame: along the flight (towards the LIVE goal), then a soft follow. */
    mover.advance = function (dt) {
      const flight = mover.flight;
      const cur = mover.cur;
      const goal = mover.goal;
      if (flight.t < 1) {
        flight.t = Math.min(1, flight.t + dt / flight.ms);
        const e = ease(flight.t);
        const from = mover.from;
        // Towards the LIVE goal: a subject that moves on during the flight is still met.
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
      const k = 1 - Math.exp(-dt / followMs);
      cur.px += (goal.px - cur.px) * k;
      cur.py += (goal.py - cur.py) * k;
      cur.pz += (goal.pz - cur.pz) * k;
      cur.tx += (goal.tx - cur.tx) * k;
      cur.ty += (goal.ty - cur.ty) * k;
      cur.tz += (goal.tz - cur.tz) * k;
    };

    /** Forgets the last write: the next movedByViewer() is false until apply() runs again. */
    mover.invalidate = function () { mover.written.valid = false; };

    return mover;
  }
