// == codexrCommonRuntime.js | cameraFlightMaths (assembled per manifest.json; see COMPONENTS.md) ==
  // ---- Camera flight (#635, docs/xr/fly-to.md) ----------------------------
  // One desktop camera mover shared by every "take me there" in Code-XR: the
  // Agent Flow Director (#620) drives it every frame, and flyCameraTo() uses
  // it for the one-shot "fly to" of voice "focus on", the architecture-smells
  // list, the forecast top 10 and the evolution anomaly list. The flight is
  // an eased arc; the orientation is written into look-controls' pitch/yaw
  // objects so the viewer's next drag continues from the new view without a
  // jump. Any input of the viewer's own (a movement key, the wheel, a drag,
  // or anything else that moved the rig) hands the camera back at once. Never
  // in an immersive session (the headset owns the head pose there), and a cut
  // instead of a flight under reduced motion. Nothing allocates per frame.

  const FLIGHT_EPSILON = 1e-4;
  const FLIGHT_FOLLOW_MS = 420;
  // What counts as the viewer taking the camera (watchViewerTakeover).
  const VIEWER_DRAG_PX = 4;
  const VIEWER_MOVE_KEYS = { w: 1, a: 1, s: 1, d: 1, q: 1, e: 1, arrowup: 1, arrowdown: 1, arrowleft: 1, arrowright: 1, pageup: 1, pagedown: 1 };

  function flightThree() { return root.AFRAME?.THREE || root.THREE || null; }
  function flightNow() { return root.performance?.now ? root.performance.now() : Date.now(); }

  /** Smooth start and stop, 0..1 -> 0..1 (cubic in-out). */
  function cameraFlightEase(t) {
    const x = Math.max(0, Math.min(1, Number(t) || 0));
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  /** How long a flight of `distance` metres takes (ms): longer for farther, 900..2400. */
  function cameraFlightMs(distance) {
    return Math.max(900, Math.min(2400, 700 + Math.max(0, Number(distance) || 0) * 450));
  }

  function newPose() { return { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 }; }

  function copyFlightPose(to, from) {
    to.px = from.px; to.py = from.py; to.pz = from.pz;
    to.tx = from.tx; to.ty = from.ty; to.tz = from.tz;
    return to;
  }

  /**
   * Pure framing maths: where a camera should stand to frame an axis-aligned
   * box, written into `out` ({ px, py, pz, tx, ty, tz }, the same space as
   * the box). It aims at the box's centre from `elevation` radians above the
   * horizon, keeping the viewer's current heading (it comes in from the side
   * the viewer is already on instead of swinging round the target), at the
   * distance where the box's bounding sphere fills `1 / margin` of the
   * narrower field of view, clamped to [minDistance, maxDistance].
   * Options: fov (vertical degrees, 80), aspect (16/9), margin (2),
   * elevation (0.6), minDistance (1.2), maxDistance (14), minRadius (0.12),
   * minY (none: lowest camera height).
   */
  function frameBoundsPose(bounds, eye, options, out) {
    const o = options || {};
    const target = out || newPose();
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const sx = Math.max(0, bounds.maxX - bounds.minX);
    const sy = Math.max(0, bounds.maxY - bounds.minY);
    const sz = Math.max(0, bounds.maxZ - bounds.minZ);
    const radius = Math.max(Number.isFinite(o.minRadius) ? o.minRadius : 0.12, 0.5 * Math.sqrt(sx * sx + sy * sy + sz * sz));
    const halfV = ((Number(o.fov) > 0 ? Number(o.fov) : 80) * Math.PI) / 360;
    const aspect = Number(o.aspect) > 0 ? Number(o.aspect) : 16 / 9;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    const half = Math.min(halfV, halfH);
    const margin = Number(o.margin) > 0 ? Number(o.margin) : 2;
    const minDistance = Number.isFinite(o.minDistance) ? o.minDistance : 1.2;
    const maxDistance = Number.isFinite(o.maxDistance) ? o.maxDistance : 14;
    const distance = Math.max(minDistance, Math.min(maxDistance, (radius * margin) / Math.sin(half)));
    const elevation = Math.max(0, Math.min(1.4, Number.isFinite(o.elevation) ? o.elevation : 0.6));
    let hx = eye ? eye.x - cx : 0;
    let hz = eye ? eye.z - cz : 1;
    let length = Math.sqrt(hx * hx + hz * hz);
    if (length < 1e-6) { hx = 0; hz = 1; length = 1; }
    const flat = Math.cos(elevation) * distance;
    target.tx = cx; target.ty = cy; target.tz = cz;
    target.px = cx + (hx / length) * flat;
    target.py = cy + Math.sin(elevation) * distance;
    target.pz = cz + (hz / length) * flat;
    if (Number.isFinite(o.minY) && target.py < o.minY) { target.py = o.minY; }
    return target;
  }

  /** A THREE.Box3 (or any { min, max }) as plain bounds, or null when empty. */
  function boundsFromBox(box) {
    if (!box?.min || !box?.max || box.isEmpty?.() || !(box.max.x >= box.min.x)) { return null; }
    return { minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z };
  }

  /** World bounds of several Object3Ds (or entities) together, or null. */
  function worldBoundsOf(objects) {
    const T = flightThree();
    if (!T?.Box3) { return null; }
    const box = new T.Box3();
    (objects || []).forEach(function (item) {
      const object = item?.object3D || item;
      if (object?.isObject3D) {
        object.updateMatrixWorld?.(true);
        box.expandByObject(object);
      }
    });
    return boundsFromBox(box);
  }
