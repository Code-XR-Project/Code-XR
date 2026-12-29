// == agentFlowRuntime.js | seeThrough (assembled per manifest.json; see COMPONENTS.md) ==
  // See-through: while an agent works on a building that other buildings hide
  // from the viewer, those buildings fade to ghosts so the work stays visible.
  //
  // Which buildings fade is a line-of-sight question, not a radius: a
  // building beside the focus but off the sight line keeps its colour, and a
  // tall one three streets away that stands in the way does fade. Sight lines
  // run from the viewer's eye (in city-local metres) to sample points on each
  // focus building (its axis at three heights, its four edges at two).
  // The look itself (alpha, outline) is the city's ghost layer (cityScene.js).

  var SEE_THROUGH = {
    // Re-test sight lines at most this often, or sooner when the eye moves.
    intervalMs: 120,
    eyeEpsilon: 0.02,
    // Footprints grow by this much in the test so a ray grazing an edge counts.
    margin: 0.006,
    // Focus buildings at once (a search hit list can name dozens of files).
    focusCap: 6,
    // A building only counts as hiding the focus while it is tall enough to.
    minHeight: 0.0006
  };

  /** Files an agent is working on right now: every active worker's step files. */
  function focusFilesOf(cityState, workers) {
    var seen = {};
    var result = [];
    function add(step) {
      if (!step || step.kind === 'execute' || step.kind === 'think') { return; }
      var files = step.files || [];
      // A broad search touches many files at once: no single building to reveal.
      if (step.kind === 'search' && files.length > 3) { return; }
      files.forEach(function (fileIndex) {
        if (!Number.isInteger(fileIndex) || seen[fileIndex] || result.length >= SEE_THROUGH.focusCap) { return; }
        if (cityState?.files?.[fileIndex] && cityState.files[fileIndex].deleted) { return; }
        seen[fileIndex] = true;
        result.push(fileIndex);
      });
    }
    (workers || []).forEach(function (worker) { if (worker?.active) { add(worker.step); } });
    if (!result.length && cityState?.current) { add(cityState.current); }
    return result;
  }

  /**
   * The buildings whose legend is open (pinned first, then the hovered one):
   * they stay in sight like the agent's work (docs/agent-flow/legends.md).
   */
  function legendFocusFiles(v) {
    var result = [];
    [v.pin ? v.pin.file : -1, v.hoverFile].forEach(function (fileIndex) {
      if (!Number.isInteger(fileIndex) || fileIndex < 0 || result.indexOf(fileIndex) >= 0) { return; }
      if (v.cityState?.files?.[fileIndex]?.deleted) { return; }
      result.push(fileIndex);
    });
    return result;
  }

  /** Legend buildings first, then the agent's, without repeats, within the cap. */
  function mergeFocus(first, rest) {
    var result = first.slice(0, SEE_THROUGH.focusCap);
    rest.forEach(function (fileIndex) {
      if (result.length < SEE_THROUGH.focusCap && result.indexOf(fileIndex) < 0) { result.push(fileIndex); }
    });
    return result;
  }

  /** Slab test: does the segment a -> b cross the axis-aligned box? */
  var BOX_AXES = ['x', 'y', 'z'];

  function segmentHitsBox(a, b, box) {
    var t0 = 0;
    var t1 = 1;
    for (var i = 0; i < 3; i += 1) {
      var axis = BOX_AXES[i];
      var d = b[axis] - a[axis];
      var min = box.min[axis];
      var max = box.max[axis];
      if (Math.abs(d) < 1e-9) {
        if (a[axis] < min || a[axis] > max) { return false; }
        continue;
      }
      var u0 = (min - a[axis]) / d;
      var u1 = (max - a[axis]) / d;
      if (u0 > u1) { var swap = u0; u0 = u1; u1 = swap; }
      t0 = Math.max(t0, u0);
      t1 = Math.min(t1, u1);
      if (t0 > t1) { return false; }
    }
    return true;
  }

  /**
   * Buildings standing between `eye` and any focus building. `buildings` is
   * one {x, z, w, d, y0, h} per file (w/d the drawn footprint). Pure: the
   * unit tests feed it plain objects.
   */
  function occludersOf(buildings, focus, eye, options) {
    var margin = options?.margin ?? SEE_THROUGH.margin;
    var minHeight = options?.minHeight ?? SEE_THROUGH.minHeight;
    var result = [];
    if (!eye || !focus.length) { return result; }
    var isFocus = {};
    focus.forEach(function (index) { isFocus[index] = true; });
    var targets = [];
    focus.forEach(function (index) {
      var b = buildings[index];
      if (!b) { return; }
      var h = Math.max(b.h, minHeight);
      [0.2, 0.55, 0.92].forEach(function (k) { targets.push({ x: b.x, y: b.y0 + h * k, z: b.z }); });
      var hw = b.w * 0.4;
      var hd = b.d * 0.4;
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (corner) {
        targets.push({ x: b.x + corner[0] * hw, y: b.y0 + h * 0.98, z: b.z + corner[1] * hd });
        targets.push({ x: b.x + corner[0] * hw, y: b.y0 + h * 0.4, z: b.z + corner[1] * hd });
      });
    });
    // One box, refilled per building: the test reads it and keeps nothing.
    var box = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
    buildings.forEach(function (b, index) {
      if (isFocus[index] || !b || !(b.h > minHeight)) { return; }
      box.min.x = b.x - b.w / 2 - margin; box.min.y = b.y0; box.min.z = b.z - b.d / 2 - margin;
      box.max.x = b.x + b.w / 2 + margin; box.max.y = b.y0 + b.h; box.max.z = b.z + b.d / 2 + margin;
      // The eye inside a building (walking through the city) does not fade it.
      if (eye.x > box.min.x && eye.x < box.max.x && eye.z > box.min.z && eye.z < box.max.z && eye.y < box.max.y) { return; }
      for (var i = 0; i < targets.length; i += 1) {
        if (segmentHitsBox(eye, targets[i], box)) { result.push(index); return; }
      }
    });
    return result;
  }

  /** The city as plain boxes for occludersOf, read from the live heights. */
  function cityBoxes(v) {
    return v.files.map(function (file, index) {
      var footprint = v.city.getFootprint(index);
      var height = Math.max(v.heights[index], v.heightAnims[index]?.to || 0);
      return { x: file.x, z: file.z, w: footprint.w, d: footprint.d, y0: v.baseY[index], h: height };
    });
  }

  /** The camera position in city-local metres, or null before the scene has one. */
  var eyeScratch = null;

  function eyeInCity(v, camera) {
    var T = three();
    var object = v.cityEl?.object3D;
    if (!T || !camera?.getWorldPosition || !object?.worldToLocal) { return null; }
    var eye = camera.getWorldPosition(eyeScratch || (eyeScratch = new T.Vector3()));
    // Its own and its parents' matrices only: updateMatrixWorld(true) walked the whole city every frame (#475).
    if (object.updateWorldMatrix) { object.updateWorldMatrix(true, false); } else { object.updateMatrixWorld?.(true); }
    object.worldToLocal(eye);
    return { x: eye.x, y: eye.y, z: eye.z };
  }

  function focusKey(focus) { return focus.join(','); }

  /** Per frame (throttled): fades the buildings that hide the focus, restores the rest. */
  function tickSeeThrough(v, timeMs, camera) {
    var st = v.seeThrough || (v.seeThrough = { at: -Infinity, eye: null, key: '', faded: {} });
    var enabled = !!state.toggles.seeThrough && !placesOf(v);
    // The focus only changes with the playhead, the crew or a legend: it was
    // rebuilt (arrays and a joined key) on every frame (#475).
    var pinFile = v.pin ? v.pin.file : -1;
    var inputs = st.inputs;
    if (!inputs || inputs.enabled !== enabled || inputs.cityState !== v.cityState || inputs.workers !== v.workerInfo
      || inputs.pin !== pinFile || inputs.hover !== v.hoverFile) {
      var computed = enabled && v.cityState ? mergeFocus(legendFocusFiles(v), focusFilesOf(v.cityState, v.workerInfo)) : [];
      st.inputs = { enabled: enabled, cityState: v.cityState, workers: v.workerInfo, pin: pinFile, hover: v.hoverFile, focus: computed, key: focusKey(computed) };
    }
    var focus = st.inputs.focus;
    var key = st.inputs.key;
    var eye = focus.length ? eyeInCity(v, camera) : null;
    var moved = !!eye && (!st.eye || Math.hypot(eye.x - st.eye.x, eye.y - st.eye.y, eye.z - st.eye.z) > SEE_THROUGH.eyeEpsilon);
    var due = timeMs - st.at >= SEE_THROUGH.intervalMs;
    var animating = v.city.isAnimating();
    // Heights that just stopped moving get one last pass, so what is faded
    // matches the final city and not a frame of its growth.
    var settled = !!st.animating && !animating;
    st.animating = animating;
    if (key === st.key && !settled && !(due && (moved || animating))) { return; }
    st.at = timeMs;
    st.key = key;
    st.eye = eye;
    var next = {};
    if (eye) {
      occludersOf(cityBoxes(v), focus, eye).forEach(function (index) { next[index] = true; });
    }
    Object.keys(st.faded).forEach(function (index) {
      if (!next[index]) { v.city.setFadeTarget(Number(index), 1); }
    });
    Object.keys(next).forEach(function (index) {
      if (!st.faded[index]) { v.city.setFadeTarget(Number(index), 0); }
    });
    st.faded = next;
    st.focus = focus;
  }
