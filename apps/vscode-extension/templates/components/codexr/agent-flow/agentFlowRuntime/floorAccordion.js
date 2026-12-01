// == agentFlowRuntime.js | floorAccordion (assembled per manifest.json; see COMPONENTS.md) ==
  // The accordion: while the agent works on a building that has function
  // floors, the building is pulled out of the city. Its floors lift above the
  // neighbours' roof line and spread apart, each with the function's name, and
  // the worker stands beside the floor it reads or writes. When the agent
  // moves on, the stack folds back into the building.
  //
  // Exploration and verdict: docs/agent-flow/accordion.md. Floors themselves
  // (data, colours, growth) belong to the floors parts; this part only asks
  // the city for floor rectangles and hands it per-floor Y offsets:
  //   city.getFloorRects(i) -> [{ floor, y0, y1 }]   city.setFloorOffsets(i, offsets|null)
  // Without those two (no floor data) the accordion never opens.
  //
  // Everything the scene places is deterministic from the playhead
  // (accordionTargetAt + accordionLayout); only the open/fold tween is timed.

  var ACCORDION = {
    // Gap between floors as a share of a floor's own height...
    gapRatio: 1.35,
    // ...but never below what keeps two labels apart, nor a span past this.
    minGap: 0.032,
    maxSpan: 0.85,
    // Clearance over the neighbours' roof line, and how far round to look.
    clearance: 0.06,
    radius: 0.6,
    maxLift: 0.6,
    // Labels: every floor when the pitch is roomy, else the worked ones
    // and their neighbours.
    labelPitch: 0.03,
    labelReach: 2,
    // When floors must share the span, gaps round the worked floors weigh this much more.
    focusWeight: 6,
    openMs: 650,
    foldMs: 450,
    // Floors below this count stay a plain building (nothing to unfold).
    minFloors: 2
  };

  var ACCORDION_KINDS = { read: true, write: true, search: true };

  function floorList(file) {
    return Array.isArray(file?.floors) ? file.floors : [];
  }

  /** The step's floors on `fileIndex` (indexes into files[fileIndex].floors). */
  function stepFloorsOn(step, fileIndex) {
    var entries = Array.isArray(step?.floors) ? step.floors : [];
    for (var i = 0; i < entries.length; i += 1) {
      if (entries[i] && Number(entries[i].file) === fileIndex) {
        return (entries[i].floors || []).map(Number).filter(function (n) { return Number.isInteger(n) && n >= 0; });
      }
    }
    return [];
  }

  /**
   * Which building is open at a step: the step's own file, when it is a
   * read/write/search on one file that has floors. Returns null otherwise
   * (commands, multi-file steps, thinking, files without function data).
   */
  function accordionTargetAt(files, step) {
    if (!step || !ACCORDION_KINDS[step.kind] || step.target?.type !== 'file') { return null; }
    var fileIndex = step.target.primary;
    var floors = floorList(files?.[fileIndex]);
    if (floors.length < ACCORDION.minFloors) { return null; }
    var active = stepFloorsOn(step, fileIndex).filter(function (n) { return n < floors.length; });
    return { file: fileIndex, active: active, count: floors.length };
  }

  /**
   * The opened layout of one building: offsets[k] is the extra Y of floor k
   * (lift plus k gaps), with the span capped so a 60-function file does not
   * become a 3 m mast. `height` is the building's current height, `base` its
   * foot, `skyline` the highest roof around it.
   */
  function accordionLayout(count, height, base, skyline, activeRanks) {
    var n = Math.max(0, Math.floor(count));
    var h = Math.max(0, Number(height) || 0);
    if (n < 1) { return { lift: 0, gap: 0, pitch: 0, top: base + h, offsets: [] }; }
    var floorH = h / n;
    var wanted = Math.max(ACCORDION.minGap, floorH * ACCORDION.gapRatio);
    var gaps = [];
    var j;
    for (j = 0; j < n - 1; j += 1) { gaps.push(wanted); }
    if (n > 1 && h + wanted * (n - 1) > ACCORDION.maxSpan) {
      // Too many floors for even gaps: share the span, the gaps round the
      // worked floors getting a bigger share so those floors still read.
      var budget = Math.max(0, ACCORDION.maxSpan - h);
      var active = activeRanks || [];
      var weights = gaps.map(function (unused, gapIndex) {
        var near = active.some(function (rank) { return gapIndex >= rank - ACCORDION.labelReach - 1 && gapIndex <= rank + ACCORDION.labelReach; });
        return near ? ACCORDION.focusWeight : 1;
      });
      var total = weights.reduce(function (sum, w) { return sum + w; }, 0);
      gaps = weights.map(function (w) { return budget * w / total; });
    }
    var roofLine = Number(skyline) || 0;
    var lift = roofLine > base ? Math.min(ACCORDION.maxLift, roofLine + ACCORDION.clearance - base) : 0;
    var offsets = [lift];
    for (j = 0; j < gaps.length; j += 1) { offsets.push(offsets[j] + gaps[j]); }
    var spread = gaps.reduce(function (sum, g) { return sum + g; }, 0);
    var minGap = gaps.length ? Math.min.apply(null, gaps) : 0;
    return { lift: lift, gap: minGap, spread: spread, pitch: floorH + minGap, top: base + h + lift + spread, offsets: offsets };
  }

  /** Floors that carry a name label: all of them if they fit, else the worked ones and their neighbours. */
  function accordionLabelSet(count, active, pitch) {
    var shown = [];
    for (var k = 0; k < count; k += 1) {
      if (pitch >= ACCORDION.labelPitch) { shown.push(k); continue; }
      var near = (active || []).some(function (a) { return Math.abs(a - k) <= ACCORDION.labelReach; });
      if (near) { shown.push(k); }
    }
    return shown;
  }

  /** The highest roof (table-local Y) within the accordion radius of `fileIndex`, itself excluded. */
  function skylineAround(v, fileIndex) {
    var file = v.files[fileIndex];
    var top = 0;
    if (!file) { return top; }
    v.files.forEach(function (other, index) {
      if (index === fileIndex || Math.hypot(other.x - file.x, other.z - file.z) > ACCORDION.radius) { return; }
      var height = Math.max(v.heights[index] || 0, v.heightAnims[index]?.to || 0);
      if (height > 0.0005) { top = Math.max(top, v.baseY[index] + height); }
    });
    return top;
  }

  function hasFloorApi(v) {
    return typeof v.city?.setFloorOffsets === 'function' && typeof v.city?.getFloorRects === 'function';
  }

  /**
   * The opened layout of the building the accordion targets, over the floors
   * visible now (city.getFloorRects, folded, bottom to top): offsets are
   * indexed by floor index, ranks by position in the stack.
   */
  function targetLayout(v, target) {
    var rects = (v.city.getFloorRects(target.file) || []).slice().sort(function (a, b) { return a.y0 - b.y0; });
    var height = Math.max(v.heights[target.file] || 0, v.heightAnims[target.file]?.to || 0);
    var activeRanks = [];
    rects.forEach(function (rect, order) { if ((target.active || []).indexOf(rect.floor) >= 0) { activeRanks.push(order); } });
    var layout = accordionLayout(rects.length, height, v.baseY[target.file], skylineAround(v, target.file), activeRanks);
    var byFloor = [];
    var rank = {};
    rects.forEach(function (rect, order) { byFloor[rect.floor] = layout.offsets[order]; rank[rect.floor] = order; });
    for (var k = 0; k < byFloor.length; k += 1) { if (byFloor[k] === undefined) { byFloor[k] = 0; } }
    layout.byFloor = byFloor;
    if (v.accordion && v.accordion.file === target.file) { v.accordion.standing = rects.map(function (rect) { return rect.floor; }).sort(function (a, b) { return a - b; }).join(','); }
    layout.rects = rects;
    layout.rank = rank;
    return layout;
  }

  /**
   * Where the worker stands for a step on an opened building: beside its
   * first worked floor, on the side facing the viewer. Null when the step
   * opens nothing (the caller keeps its own spot).
   */
  function accordionSpot(v, step) {
    if (!hasFloorApi(v)) { return null; }
    var target = accordionTargetAt(v.files, step);
    if (!target || !target.active.length) { return null; }
    var layout = targetLayout(v, target);
    if (!layout.rects.length) { return null; }
    var rect = layout.rects.find(function (r) { return target.active.indexOf(r.floor) >= 0; });
    var y;
    if (rect) {
      y = rect.y0 + layout.byFloor[rect.floor];
    } else {
      // A function this step creates is not standing yet: stand where it
      // will grow, on the floor just below it in source order.
      var below = layout.rects.filter(function (r) { return r.floor < target.active[0]; }).pop() || layout.rects[0];
      y = below.y1 + layout.byFloor[below.floor];
    }
    var file = v.files[target.file];
    var foot = v.city.getFootprint(target.file);
    return { x: file.x - foot.w / 2 - 0.035, y: y, z: file.z + foot.d / 2 };
  }

  /** True when the accordion opens `fileIndex` for this step (props drawn on the folded building skip it). */
  function accordionOwns(v, step, fileIndex) {
    if (!hasFloorApi(v)) { return false; }
    var target = accordionTargetAt(v.files, step);
    return !!target && target.file === fileIndex;
  }

  /** Top of the opened stack for anchors (the floating file label), or null. */
  function accordionTop(v, fileIndex) {
    var open = v.accordion;
    if (!open || open.file !== fileIndex || open.target <= 0 || !open.layout) { return null; }
    var file = v.files[fileIndex];
    return { x: file.x, y: open.layout.top, z: file.z };
  }

  // -- Scene side --------------------------------------------------------------

  function clearAccordionLabels(open) {
    (open?.labels || []).forEach(function (node) { node?.parentNode?.removeChild?.(node); });
    if (open) { open.labels = []; }
  }

  function buildAccordionLabels(v, open) {
    clearAccordionLabels(open);
    var floors = floorList(v.files[open.file]);
    var activeSet = {};
    open.active.forEach(function (k) { activeSet[k] = true; });
    var rects = open.layout.rects;
    var activeRanks = open.active.map(function (k) { return open.layout.rank[k]; }).filter(function (r) { return r !== undefined; });
    accordionLabelSet(rects.length, activeRanks, open.layout.pitch).forEach(function (order) {
      var k = rects[order].floor;
      var name = compact(String(floors[k]?.name || ''), 28);
      if (!name) { return; }
      var node = entity('a-text', {
        value: name + '()', width: 0.55, align: 'left', anchor: 'left', baseline: 'center',
        color: activeSet[k] ? '#fdba74' : COLORS.text, 'wrap-count': 40,
        'data-codexr-role': 'agent-flow floor label'
      });
      node.codexrFloor = k;
      (v.cityEl || v.rootEl).appendChild(node);
      open.labels.push(node);
    });
  }

  function placeAccordionLabels(v, open, camera) {
    if (!open.labels.length) { return; }
    var rects = {};
    (v.city.getFloorRects(open.file) || []).forEach(function (rect) { rects[rect.floor] = rect; });
    var file = v.files[open.file];
    var eased = easeInOutCubic(Math.max(0, Math.min(1, open.t)));
    var foot = v.city.getFootprint(open.file);
    var visible = open.t > 0.55;
    open.labels.forEach(function (node) {
      var rect = rects[node.codexrFloor];
      if (!rect) { setNodeVisible(node, false); return; }
      var y = (rect.y0 + rect.y1) / 2 + (open.layout.byFloor[node.codexrFloor] || 0) * eased;
      node.setAttribute('position', (file.x + foot.w / 2 + 0.03) + ' ' + y + ' ' + (file.z + foot.d / 2 + 0.01));
      setNodeVisible(node, visible);
      if (visible && camera) { faceYaw(node, camera); }
    });
  }

  /**
   * The bellows: four thin corner lines from the building's foot to the top
   * of the opened stack, so the lifted floors still read as one building
   * standing on its own plot.
   */
  function ensureSpine(v, open) {
    if (open.spine || !v.group) { return open.spine; }
    var T = three();
    var geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(new Array(24).fill(0), 3));
    open.spine = new T.LineSegments(geometry, new T.LineBasicMaterial({ color: COLORS.muted, transparent: true, opacity: 0.55, depthWrite: false }));
    open.spine.name = 'agentFlowAccordionSpine';
    v.group.add(open.spine);
    return open.spine;
  }

  function removeSpine(v, open) {
    if (!open?.spine) { return; }
    v.group?.remove(open.spine);
    open.spine.geometry.dispose?.();
    open.spine.material.dispose?.();
    open.spine = null;
  }

  function writeSpine(v, open, eased) {
    var spine = ensureSpine(v, open);
    if (!spine) { return; }
    var file = v.files[open.file];
    var foot = v.city.getFootprint(open.file);
    var base = v.baseY[open.file];
    var spread = open.layout.lift + open.layout.spread;
    var top = open.layout.top - spread * (1 - eased);
    var p = spine.geometry.attributes.position.array;
    var i = 0;
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (corner) {
      var x = file.x + corner[0] * (foot.w / 2 + 0.004);
      var z = file.z + corner[1] * (foot.d / 2 + 0.004);
      p[i++] = x; p[i++] = base; p[i++] = z; p[i++] = x; p[i++] = top; p[i++] = z;
    });
    spine.geometry.attributes.position.needsUpdate = true;
    spine.geometry.computeBoundingSphere?.();
    spine.visible = eased > 0.05;
  }

  function writeAccordionOffsets(v, open) {
    var eased = easeInOutCubic(Math.max(0, Math.min(1, open.t)));
    v.city.setFloorOffsets(open.file, eased > 0.0005 ? open.layout.byFloor.map(function (o) { return o * eased; }) : null);
    writeSpine(v, open, eased);
    // The scaffold wraps the folded building: hidden while the floors are out.
    v.city.setScaffoldVisible?.(open.file, eased < 0.05);
    v.city.setRoofVisible?.(open.file, eased < 0.05);
  }

  function closeAccordionNow(v) {
    var open = v.accordion;
    if (!open) { return; }
    if (hasFloorApi(v)) { v.city.setFloorOffsets(open.file, null); }
    v.city.setScaffoldVisible?.(open.file, true);
    v.city.setRoofVisible?.(open.file, true);
    clearAccordionLabels(open);
    removeSpine(v, open);
    v.accordion = null;
  }

  /**
   * Called on every render of the playhead. Opens the step's building (the
   * one already open just retargets), folds the previous one. `animate`
   * false (seek, static redraw, reduced motion) snaps.
   */
  function syncAccordion(v, cityState, animate) {
    if (!hasFloorApi(v)) { return; }
    var target = accordionTargetAt(v.files, cityState?.current);
    var open = v.accordion;
    var snap = !animate || !state.motion;
    if (open && (!target || target.file !== open.file)) {
      // Another building (or a seek) closes the old one at once; a step
      // that opens nothing folds it back gently.
      if (snap || target) { closeAccordionNow(v); } else { open.target = 0; }
      open = v.accordion;
    }
    // Thinking between two steps on the same building keeps it open.
    if (!target && open && cityState?.current?.target?.type === 'none') { return; }
    if (!target) { return; }
    if (!open) {
      open = v.accordion = { file: target.file, t: 0, target: 1, labels: [], active: [], layout: null };
    }
    open.target = 1;
    open.active = target.active;
    open.layout = targetLayout(v, target);
    if (snap) { open.t = 1; }
    buildAccordionLabels(v, open);
    writeAccordionOffsets(v, open);
  }

  /** Per-frame: the open/fold tween and the labels. Returns true while moving. */
  function tickAccordion(v, dt, camera) {
    var open = v.accordion;
    if (!open || !hasFloorApi(v)) { return false; }
    // A floor built (or removed) after the render, e.g. a new function
    // growing in when the hop lands: lay the stack out again.
    var standing = (v.city.getFloorRects(open.file) || []).map(function (rect) { return rect.floor; }).sort(function (a, b) { return a - b; }).join(',');
    if (open.target > 0 && open.layout && standing !== open.standing) {
      open.layout = targetLayout(v, { file: open.file, count: 0, active: open.active });
      buildAccordionLabels(v, open);
      writeAccordionOffsets(v, open);
    }
    var moving = open.t !== open.target;
    if (moving) {
      var span = open.target > open.t ? ACCORDION.openMs : ACCORDION.foldMs;
      var stepT = dt / span;
      open.t = open.target > open.t ? Math.min(open.target, open.t + stepT) : Math.max(open.target, open.t - stepT);
      writeAccordionOffsets(v, open);
      if (open.t <= 0 && open.target <= 0) { closeAccordionNow(v); return true; }
    }
    placeAccordionLabels(v, open, camera);
    return moving;
  }
