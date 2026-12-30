// == codexrCityRuntime.js | cityTransition (assembled per manifest.json; see COMPONENTS.md) ==
  // -- From one city to the next -------------------------------------------------
  // What a change looks like, whoever draws it: what goes sinks, then everything
  // slides to its place at once, then the heights settle. Pure: a moment is a
  // point between two plans, eased and never past them. Both plans are inside
  // the table, so is every moment of the way; and a folder and what stands on
  // it slide together, so nothing leaves its district.

  // Shares of the whole change (0 to 1): when each thing starts and ends.
  var TRANSITION = {
    pulse: [0, 0.4], leave: [0, 0.32], move: [0.14, 0.7], rise: [0.4, 0.95], grow: [0.55, 1], roof: [0.8, 1],
    // A building that goes further than its own size crosses others: half way it
    // has lost up to this share of its height.
    duck: 0.82
  };

  function clamp01(value) { return Math.max(0, Math.min(1, value)); }
  function lerp(from, to, t) { return from + (to - from) * t; }

  /** How far a phase of the change is at `t`: 0 before it, 1 after it, slow at both ends. */
  function phaseAt(phase, t) {
    var span = TRANSITION[phase];
    var k = clamp01((t - span[0]) / (span[1] - span[0]));
    return k * k * k * (k * (k * 6 - 15) + 10);
  }

  /** The share of its height a building loses half way, by how many times its own size it travels. */
  function duckOf(from, to) {
    var own = Math.max(from.w, from.d, to.w, to.d, 1e-6);
    return TRANSITION.duck * clamp01((Math.hypot(to.x - from.x, to.z - from.z) / own - 0.5) / 1.5);
  }

  /** What is new (`there` grows to 1) or goes away: buildings from the ground up, terraces from their middle. */
  function presentAt(plan, there, ground) {
    var side = ground ? there : 1;
    return { x: plan.x, z: plan.z, w: plan.w * side, d: plan.d * side, y: plan.y, h: plan.h * there };
  }

  /**
   * Where something is at `t` (0 to 1) of a change. `from` and `to` are
   * { x, z, w, d, y, h } in metres: without `from` it is new, without `to` it
   * goes away. A change can start from any moment of another. `ground`: it is a
   * terrace, which makes way before the buildings rise and never goes low.
   */
  function transitionAt(from, to, t, ground) {
    var move = phaseAt('move', t);
    if (!from) { return presentAt(to, ground ? move : phaseAt('grow', t), ground); }
    if (!to) { return presentAt(from, 1 - (ground ? move : phaseAt('leave', t)), ground); }
    var low = ground ? 0 : duckOf(from, to) * Math.sin(Math.PI * move);
    return {
      x: lerp(from.x, to.x, move), z: lerp(from.z, to.z, move), w: lerp(from.w, to.w, move), d: lerp(from.d, to.d, move),
      y: lerp(from.y, to.y, move), h: lerp(from.h, to.h, ground ? move : phaseAt('rise', t)) * (1 - low)
    };
  }

  function samePlace(a, b) {
    return ['x', 'z', 'w', 'd', 'y', 'h'].every(function (key) { return Math.abs(a[key] - b[key]) <= 1e-5; });
  }
