// == agentFlowRuntime.js | tableTimeline (assembled per manifest.json; see COMPONENTS.md) ==
  // The timeline lectern along the table's front edge: turn segments, one
  // tick per step coloured by kind, red marks on failures, a stacked bar per
  // turn (reads / searches / writes / commands, small multiples) and the
  // playhead. Clicking the strip seeks (the only raycastable part of it);
  // clicking a turn's label under it opens that turn's summary (#1127).

  var STRIP_Y = -0.065;
  var STRIP_H = 0.06;
  var BARS_BASE_Y = -0.02;
  var BARS_MAX_H = 0.085;
  var BAR_KINDS = ['read', 'search', 'write', 'execute'];
  // The click plane: the strip and, under it, the row of turn labels (T1, T2...).
  var CLICK_Y = STRIP_Y - 0.005;
  var CLICK_H = 0.2;
  var LABEL_ROW_TOP = STRIP_Y - STRIP_H / 2;
  // The turn labels are drawn as chips (#1127): a button look, a hover state
  // and the open card's turn shown as selected, so they read as clickable.
  var TURN_CHIP = {
    y: -0.132, height: 0.052, maxWidth: 0.16, border: 0.006, charWidth: 0.037,
    fill: { idle: '#1e293b', hover: '#334155', selected: '#064e3b' },
    edge: { idle: '#64748b', hover: '#e2e8f0', selected: ACCENT },
    // One text colour: recolouring a label inside the lectern's text batch
    // dropped it from the batch (it vanished); the chip carries the state.
    text: '#f1f5f9'
  };
  var TURN_HINT_TEXT = 'Click a turn (T1, T2...) to see its summary';
  var TURN_HINT_KEY = 'codexr:agentFlow:turnHintSeen';

  function buildTimelineLectern(v) {
    var T = three();
    var W = TIMELINE.width;
    var lectern = entity('a-entity', {
      position: TIMELINE.x + ' ' + TIMELINE.y + ' ' + TIMELINE.z,
      rotation: TIMELINE.tilt + ' 0 0',
      'data-codexr-role': 'agent-flow timeline',
      // Header, counter, legend and turn labels in one draw call (#473).
      'codexr-text-batch': ''
    });
    lectern.appendChild(entity('a-plane', {
      position: '0 0 -0.004', width: W + 0.24, height: TIMELINE.height,
      material: 'color: #0b1220; opacity: 0.92; transparent: true; shader: flat'
    }));
    lectern.appendChild(entity('a-plane', {
      position: '0 ' + (TIMELINE.height / 2 - 0.004) + ' -0.002', width: W + 0.24, height: 0.008,
      material: 'color: ' + ACCENT + '; opacity: 0.85; transparent: true; shader: flat'
    }));
    var header = text('', (-W / 2) + ' 0.205 0.001', 2.6, '#94a3b8', 'left', 84);
    var counter = text('', (W / 2) + ' 0.205 0.001', 1.4, '#94a3b8', 'right', 44);
    var stepLineText = text('', (-W / 2) + ' 0.135 0.001', 3.6, '#f1f5f9', 'left', 70);
    var badge = entity('a-entity', { position: (W / 2 - 0.06) + ' 0.135 0.001', visible: 'false' });
    badge.appendChild(entity('a-plane', { width: 0.16, height: 0.055, material: 'color: #be123c; shader: flat' }));
    badge.appendChild(text('LIVE', '0 0 0.001', 0.5, '#ffffff', 'center', 12));
    [header, counter, stepLineText, badge].forEach(function (node) { lectern.appendChild(node); });
    // One swatch + label per verb, each label anchored at its own swatch.
    var legendItems = [
      ['read', COLORS.read], ['search', COLORS.search], ['write', COLORS.write],
      ['run', COLORS.executeOk], ['wait', COLORS.unread], ['delegate', COLORS.think], ['mcp', COLORS.mcp], ['failed', COLORS.failed]
    ];
    legendItems.forEach(function (item, order) {
      var x = -W / 2 + 0.03 + order * 0.3;
      lectern.appendChild(entity('a-plane', {
        position: x + ' -0.205 0.001', width: 0.03, height: 0.03,
        material: 'color: ' + item[1] + '; shader: flat'
      }));
      lectern.appendChild(text(item[0], (x + 0.03) + ' -0.205 0.001', 0.5, '#94a3b8', 'left', 16));
    });
    var strip = entity('a-plane', {
      position: '0 ' + CLICK_Y + ' 0.004', width: W, height: CLICK_H,
      material: 'color: #000000; opacity: 0.001; transparent: true; shader: flat; depthWrite: false',
      class: RAYCAST_CLASS + ' codexr-agent-flow-timeline',
      'data-codexr-interactive': 'true'
    });
    strip.addEventListener('click', function (event) {
      var count = v.timeline.count;
      if (!count || !state.playback) { return; }
      var point = event?.detail?.intersection?.point;
      if (!point || !strip.object3D) { return; }
      var local = strip.object3D.worldToLocal(point.clone());
      var ratio = Math.min(0.9999, Math.max(0, (local.x + W / 2) / W));
      var index = Math.floor(ratio * count);
      // The label row under the strip: the turn's summary, without moving the playhead.
      var turn = local.y + CLICK_Y < LABEL_ROW_TOP ? turnAtStep(v.timeline, index) : null;
      if (turn) { dismissTurnHint(v); toggleTurnSummaryByPerson(v, turn.index); paintTurnChips(v); return; }
      playbackByPerson('seek', index);
    });
    lectern.appendChild(strip);
    var group = new T.Group();
    lectern.setObject3D('agentFlowTimeline', group);
    v.rootEl.appendChild(lectern);
    // The first time, a line beside the legend says the turn labels open a summary.
    var turnHint = text(TURN_HINT_TEXT, (W / 2) + ' -0.205 0.001', 1.7, '#e2e8f0', 'right', 46);
    turnHint.setAttribute('data-codexr-role', 'agent-flow turn hint');
    setNodeVisible(turnHint, false);
    lectern.appendChild(turnHint);
    v.lectern = {
      el: lectern, group: group, header: header, counter: counter, stepLine: stepLineText,
      badge: badge, strip: strip, labels: [], meshes: [], chips: [], hoverTurn: -1, turnHint: turnHint,
      turnHintSeen: turnHintSeen()
    };
  }

  function turnHintSeen() {
    try { return root.localStorage?.getItem(TURN_HINT_KEY) === '1'; } catch { return false; }
  }

  /** The first click on a turn retires the hint, for good on this computer. */
  function dismissTurnHint(v) {
    var lectern = v?.lectern;
    if (!lectern || lectern.turnHintSeen) { return; }
    lectern.turnHintSeen = true;
    try { root.localStorage?.setItem(TURN_HINT_KEY, '1'); } catch { /* storage off: the hint just comes back next time */ }
    setNodeVisible(lectern.turnHint, false);
  }

  /** The turn chip under a point in the strip's local frame (x along it, y from the strip's centre), or -1. */
  function turnChipAt(chips, x, y) {
    var row = y + CLICK_Y;
    if (row > TURN_CHIP.y + TURN_CHIP.height / 2 + 0.02 || row < TURN_CHIP.y - TURN_CHIP.height / 2 - 0.02) { return -1; }
    for (var i = 0; i < (chips || []).length; i += 1) {
      if (x >= chips[i].x0 && x <= chips[i].x1) { return chips[i].turn; }
    }
    return -1;
  }

  /** Each chip's look: selected (its card is open), hovered, or idle. Only a changed chip is repainted. */
  function paintTurnChips(v) {
    // Allocates nothing: it runs from the 90 ms hover poll.
    var lectern = v?.lectern;
    if (!lectern?.chipFill || !lectern.chips.length) { return; }
    var open = v.turnSummary && v.turnSummary.turn >= 0 ? v.turnSummary.turn : -1;
    var changed = false;
    for (var i = 0; i < lectern.chips.length; i += 1) {
      var chip = lectern.chips[i];
      var look = chip.turn === open ? 'selected' : (chip.turn === lectern.hoverTurn ? 'hover' : 'idle');
      if (chip.look === look) { continue; }
      chip.look = look;
      lectern.chipFill.setColorAt(i, v.color.set(TURN_CHIP.fill[look]));
      lectern.chipEdge.setColorAt(i, v.color.set(TURN_CHIP.edge[look]));
      changed = true;
    }
    if (changed) {
      lectern.chipFill.instanceColor.needsUpdate = true;
      lectern.chipEdge.instanceColor.needsUpdate = true;
    }
  }

  /**
   * The pointer over the label row (pollHover, every 90 ms): highlights the
   * chip under it and, on a desktop, shows the hand cursor. `turn` -1: none.
   */
  function setTurnChipHover(v, turn) {
    var lectern = v?.lectern;
    if (!lectern || lectern.hoverTurn === turn) { return; }
    lectern.hoverTurn = turn;
    paintTurnChips(v);
    var canvas = v.rootEl?.sceneEl?.canvas;
    if (canvas?.style) {
      if (turn >= 0) { canvas.style.cursor = 'pointer'; lectern.cursorSet = true; } else if (lectern.cursorSet) { canvas.style.cursor = ''; lectern.cursorSet = false; }
    }
  }

  /** The turn chip a raycaster points at, or -1 (no raycaster, no hit, or the strip above the row). */
  function turnChipUnder(v, raycaster) {
    var strip = v?.lectern?.strip;
    if (!strip?.object3D || !v.lectern.chips.length) { return -1; }
    var hit = raycaster?.getIntersection?.(strip);
    if (!hit?.point) { return -1; }
    var local = strip.object3D.worldToLocal(turnChipScratch(hit.point));
    return turnChipAt(v.lectern.chips, local.x, local.y);
  }

  var turnChipPoint = null;
  function turnChipScratch(point) {
    turnChipPoint = turnChipPoint || new (three().Vector3)();
    return turnChipPoint.copy(point);
  }

  function instancedPlanes(v, count, opacity) {
    var T = three();
    var geometry = track(v, new T.PlaneGeometry(1, 1));
    var material = track(v, new T.MeshBasicMaterial({ color: '#ffffff', transparent: opacity < 1, opacity: opacity }));
    var mesh = new T.InstancedMesh(geometry, material, Math.max(1, count));
    mesh.count = 0;
    return mesh;
  }

  function placePlane(v, mesh, slot, rect, color) {
    v.matrix.makeScale(Math.max(0.0005, rect.w), Math.max(0.0005, rect.h), 1);
    v.matrix.setPosition(rect.x, rect.y, rect.z || 0);
    mesh.setMatrixAt(slot, v.matrix);
    mesh.setColorAt(slot, v.color.set(color));
  }

  function clearTimelineGraphics(v) {
    var lectern = v.lectern;
    // The chip under the pointer goes: so does its hand cursor.
    setTurnChipHover(v, -1);
    // The playhead is rebuilt with the rest: left behind, every refresh stacked one more (#465).
    lectern.meshes.concat(lectern.playhead ? [lectern.playhead] : []).forEach(function (mesh) {
      lectern.group.remove(mesh);
      releaseObject(v, mesh);
    });
    lectern.meshes = [];
    lectern.playhead = null;
    lectern.labels.forEach(function (label) { label.parentNode?.removeChild(label); });
    lectern.labels = [];
    lectern.chips = [];
    lectern.chipFill = null;
    lectern.chipEdge = null;
  }

  /** The turn a step belongs to on the timeline (its segment), or null. */
  function turnAtStep(timeline, index) {
    return (timeline?.turns || []).find(function (turn) { return turn.start >= 0 && index >= turn.start && index <= turn.end; }) || null;
  }

  function stepX(count, index) {
    return -TIMELINE.width / 2 + ((index + 0.5) / Math.max(1, count)) * TIMELINE.width;
  }

  /** Which turns have room for their name (T1, T2...) under the strip without running into the one before. */
  function turnsWithName(turns, count) {
    var end = -Infinity;
    return turns.map(function (turn) {
      var centre = -TIMELINE.width / 2 + ((turn.start + turn.end + 1) / 2 / count) * TIMELINE.width;
      var half = turn.label.length * TURN_CHIP.charWidth / 2;
      if (centre - half < end) { return false; }
      end = centre + half + TURN_CHIP.charWidth / 2;
      return true;
    });
  }

  function buildTurnSegments(v, count) {
    var W = TIMELINE.width;
    var turns = v.timeline.turns.filter(function (turn) { return turn.start >= 0; });
    var segments = instancedPlanes(v, turns.length, 1);
    var bars = instancedPlanes(v, turns.length * BAR_KINDS.length, 1);
    var maxTotal = turns.reduce(function (max, turn) {
      return Math.max(max, BAR_KINDS.reduce(function (sum, kind) { return sum + turn.counts[kind]; }, 0));
    }, 1);
    var chipFill = instancedPlanes(v, turns.length, 1);
    var chipEdge = instancedPlanes(v, turns.length, 1);
    var named = turnsWithName(turns, count);
    var barSlot = 0;
    turns.forEach(function (turn, order) {
      var x0 = -W / 2 + (turn.start / count) * W;
      var x1 = -W / 2 + ((turn.end + 1) / count) * W;
      placePlane(v, segments, order, { x: (x0 + x1) / 2, y: STRIP_Y, w: Math.max(0.004, x1 - x0 - 0.006), h: STRIP_H }, order % 2 ? '#1e293b' : '#263449');
      var barWidth = Math.min(0.09, Math.max(0.012, (x1 - x0) * 0.32));
      var y = BARS_BASE_Y;
      BAR_KINDS.forEach(function (kind) {
        var height = (turn.counts[kind] / maxTotal) * BARS_MAX_H;
        if (height > 0) {
          placePlane(v, bars, barSlot, { x: (x0 + x1) / 2, y: y + height / 2, w: barWidth, h: height }, kindColor(kind, false));
          barSlot += 1;
          y += height;
        }
      });
      // Every turn has its chip; only the names that fit are written, or with many turns they ran into each other.
      var cx = (x0 + x1) / 2;
      var label = null;
      if (named[order]) {
        label = text(turn.label, cx + ' ' + TURN_CHIP.y + ' 0.003', 0.8, TURN_CHIP.text, 'center', 22);
        v.lectern.el.appendChild(label);
        v.lectern.labels.push(label);
      }
      var chipW = Math.min(TURN_CHIP.maxWidth, Math.max((x1 - x0) * 0.7, x1 - x0 - 0.012));
      var b = Math.min(TURN_CHIP.border, chipW * 0.15);
      placePlane(v, chipEdge, order, { x: cx, y: TURN_CHIP.y, w: chipW, h: TURN_CHIP.height, z: 0.001 }, TURN_CHIP.edge.idle);
      placePlane(v, chipFill, order, { x: cx, y: TURN_CHIP.y, w: chipW - b * 2, h: TURN_CHIP.height - b * 2, z: 0.002 }, TURN_CHIP.fill.idle);
      // The whole turn's width answers, not only the chip: a narrow chip stays easy to hit.
      v.lectern.chips.push({ turn: turn.index, x0: x0, x1: x1, label: label, look: 'idle' });
    });
    segments.count = turns.length;
    bars.count = barSlot;
    chipFill.count = turns.length;
    chipEdge.count = turns.length;
    v.lectern.chipFill = chipFill;
    v.lectern.chipEdge = chipEdge;
    return [segments, bars, chipEdge, chipFill];
  }

  function buildTicks(v, count) {
    var ticks = instancedPlanes(v, count, 1);
    var failures = instancedPlanes(v, count, 1);
    var tickWidth = Math.max(0.0025, Math.min(0.03, (TIMELINE.width / count) * 0.55));
    var failSlot = 0;
    v.timeline.steps.forEach(function (step, index) {
      var x = stepX(count, index);
      placePlane(v, ticks, index, { x: x, y: STRIP_Y, w: tickWidth, h: STRIP_H * 0.62, z: 0.001 }, kindColor(step.kind, false));
      if (step.failed) {
        placePlane(v, failures, failSlot, { x: x, y: STRIP_Y + STRIP_H * 0.5 + 0.012, w: Math.max(tickWidth, 0.014), h: 0.014, z: 0.001 }, COLORS.failed);
        failSlot += 1;
      }
    });
    ticks.count = count;
    failures.count = failSlot;
    return [ticks, failures];
  }

  /** Rebuilds segments, ticks and bars for the current timeline (also after a live append). */
  function buildTimelineGraphics(v) {
    var T = three();
    clearTimelineGraphics(v);
    var count = v.timeline.count;
    var progress = instancedPlanes(v, 1, 0.75);
    var playhead = new T.Mesh(track(v, new T.PlaneGeometry(0.012, STRIP_H + 0.05)), track(v, new T.MeshBasicMaterial({ color: COLORS.playhead })));
    playhead.position.set(-TIMELINE.width / 2, STRIP_Y, 0.002);
    var meshes = [progress];
    if (count) {
      meshes = meshes.concat(buildTurnSegments(v, count), buildTicks(v, count));
    }
    meshes.forEach(function (mesh) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) { mesh.instanceColor.needsUpdate = true; }
      v.lectern.group.add(mesh);
    });
    v.lectern.group.add(playhead);
    v.lectern.meshes = meshes;
    v.lectern.progress = progress;
    v.lectern.playhead = playhead;
    paintTurnChips(v);
    setNodeVisible(v.lectern.turnHint, !v.lectern.turnHintSeen && v.lectern.chips.length > 0);
  }

  function updateTimelineLectern(v, cityState) {
    var lectern = v.lectern;
    var count = v.timeline.count;
    var index = cityState.stepIndex;
    var session = v.dataset.session || {};
    setText(lectern.header, compact((session.agent || 'Agent') + '  -  ' + (session.label || session.id || '') + (v.dataset.rootName ? '  -  ' + v.dataset.rootName : ''), 84));
    setText(lectern.counter, count ? 'Step ' + (index + 1) + ' / ' + count : 'No steps yet');
    setText(lectern.stepLine, count ? stepLine(v.timeline, index) : 'The agent has not touched any file yet.', cityState.current?.failed ? '#fda4af' : '#f1f5f9');
    setNodeVisible(lectern.badge, !!session.live);
    var x = index < 0 ? -TIMELINE.width / 2 : stepX(count, index);
    lectern.playhead.position.x = x;
    lectern.playhead.visible = count > 0;
    var fillWidth = x + TIMELINE.width / 2;
    v.matrix.makeScale(Math.max(0.0005, fillWidth), 0.008, 1);
    v.matrix.setPosition(-TIMELINE.width / 2 + fillWidth / 2, STRIP_Y - STRIP_H / 2 - 0.008, 0.001);
    lectern.progress.setMatrixAt(0, v.matrix);
    lectern.progress.setColorAt(0, v.color.set(ACCENT));
    lectern.progress.count = count ? 1 : 0;
    lectern.progress.instanceMatrix.needsUpdate = true;
    lectern.progress.boundingSphere = null;
    lectern.progress.boundingBox = null;
    if (lectern.progress.instanceColor) { lectern.progress.instanceColor.needsUpdate = true; }
  }

  // -- Table hint (idle, loading, error, empty) ---------------------------------

  function buildHint(rootEl) {
    return common().buildTableHint(rootEl, { position: '0 0.42 0', 'data-codexr-role': 'agent-flow hint' },
      null,
      text('Pick an agent session in the controller', '0 0.06 0', 3.4, '#e2e8f0', 'center', 40),
      text('', '0 -0.12 0', 3.0, '#94a3b8', 'center', 56));
  }

  function showHint(title, detail, isError) {
    if (!refs.hint) { return; }
    // Over the buildings when there are some: among them it could not be read.
    if (refs.hint.el.object3D?.position) { refs.hint.el.object3D.position.y = view ? CITY.maxHeight + 0.4 : 0.42; }
    setText(refs.hint.title, title, isError ? '#fca5a5' : '#e2e8f0');
    setText(refs.hint.detail, detail || '');
    setNodeVisible(refs.hint.el, !!title);
  }
