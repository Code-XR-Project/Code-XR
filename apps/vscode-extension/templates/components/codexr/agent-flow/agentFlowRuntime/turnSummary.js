// == agentFlowRuntime.js | turnSummary (assembled per manifest.json; see COMPONENTS.md) ==
  // #1127 (docs/agent-flow/turn-summary.md): when a turn of the agent ends,
  // a card over the table says what it left behind, the "git diff when the
  // turn closes" of #413: files created / edited / moved / deleted, the
  // functions (floors) it built, removed and rewrote, lines added and
  // removed, the tests it ran and their verdict, failures and duration.
  //
  // The numbers are the core's (`turn.summary`, agentFlowTurnSummary.ts):
  // this part only words and draws them. When it opens:
  // - replay: the playhead steps forward onto the last step of a closed turn
  //   (play or Next, never a seek);
  // - live: the turn under the playhead closes (turn-end, or the next prompt);
  // - on demand: a click on a turn ring or on a turn's label under the
  //   timeline strip.
  // It closes on the next step, after SUMMARY.autoHideMs when it opened by
  // itself, or with its X. Each file row flies the camera to its building and
  // pins its legend. The controller panel carries a two-line version for the
  // latest turn finished at the playhead.

  var SUMMARY = {
    width: 1.3,
    pad: 0.06,
    titleH: 0.11,
    subtitleH: 0.07,
    lineH: 0.068,
    rowH: 0.088,
    maxRows: 6,
    // The card is drawn at this scale: its text then reads like the timeline's from the table's front.
    scale: 1.3,
    // Characters a card line holds (wrap-count of a line).
    lineChars: 50,
    autoHideMs: 12000,
    // Panel block: at most this many characters per line.
    panelLine: 70
  };

  // -- Pure model (the tests and the harness read these) ------------------------

  /** 42 s, 1m 07s, 1h 02m. */
  function formatDuration(ms) {
    var seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (seconds < 60) { return seconds + 's'; }
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) { return minutes + 'm ' + String(seconds % 60).padStart(2, '0') + 's'; }
    return Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2, '0') + 'm';
  }

  function plural(count, one, many) { return count + ' ' + (count === 1 ? one : (many || one + 's')); }

  function joinParts(parts) { return parts.filter(Boolean).join(', '); }

  function summaryOf(dataset, turnIndex) {
    var turn = (dataset?.turns || []).find(function (candidate, order) { return Number(candidate?.index ?? order) === turnIndex; });
    var summary = turn?.summary;
    return summary && typeof summary === 'object' && Array.isArray(summary.files) ? { turn: turn, summary: summary } : null;
  }

  function filesText(summary) {
    if (!summary.files.length) { return 'No files changed'; }
    return plural(summary.files.length, 'file') + ': ' + joinParts([
      summary.created.length && summary.created.length + ' created',
      summary.moved.length && summary.moved.length + ' moved',
      summary.edited.length && summary.edited.length + ' edited',
      summary.deleted.length && summary.deleted.length + ' deleted'
    ]);
  }

  function floorsText(floors) {
    var parts = joinParts([
      floors.added && floors.added + ' added',
      floors.removed && floors.removed + ' removed',
      floors.changed && floors.changed + ' changed'
    ]);
    return 'Functions: ' + (parts || 'none changed');
  }

  function testsColor(result) {
    if (result === 'pass') { return COLORS.executeOk; }
    if (result === 'fail') { return COLORS.executeFailed; }
    return COLORS.muted;
  }

  function testsVerdict(summary) {
    if (!summary.testRuns) { return 'none run'; }
    if (summary.testResult === 'pass') { return 'passed'; }
    if (summary.testResult === 'fail') { return 'failed'; }
    return summary.testResult === 'unknown' ? 'result unknown' : 'running';
  }

  function testsText(summary) {
    var verdict = testsVerdict(summary);
    return 'Tests: ' + verdict + (summary.testRuns ? ' (' + plural(summary.testRuns, 'run') + ')' : '');
  }

  function metaText(summary) {
    return (summary.failures ? plural(summary.failures, 'failed step') : 'no failed steps') + '  -  ' + formatDuration(summary.durationMs);
  }

  var ROW_BADGE = { created: 'new', edited: 'edit', moved: 'move', deleted: 'del' };

  function rowColor(change) {
    if (change === 'created') { return COLORS.created; }
    if (change === 'deleted') { return COLORS.deltaUp; }
    return COLORS.write;
  }

  /** "+14 -3  +1 fn  ~1 fn", "from old.js", "-1 fn". */
  function rowDetail(dataset, row) {
    var parts = [];
    if (row.change === 'moved' && dataset.files[row.from]) { parts.push('from ' + dataset.files[row.from].name); }
    if (Number.isFinite(row.added) || Number.isFinite(row.removed)) { parts.push('+' + (row.added || 0) + ' -' + (row.removed || 0)); }
    var counts = row.floors?.counts;
    if (counts) {
      if (counts.added) { parts.push('+' + counts.added + ' fn'); }
      if (counts.changed) { parts.push('~' + counts.changed + ' fn'); }
      if (counts.removed) { parts.push('-' + counts.removed + ' fn'); }
    }
    return parts.join('  ');
  }

  /**
   * The card of turn `turnIndex`: { turn, title, subtitle, accent, lines:
   * [{ key, text, color }], rows: [{ file, name, path, badge, color, detail,
   * change }], more }; null when the dataset has no summary for it (a
   * dataset from before #1127).
   */
  function turnSummaryModel(dataset, timeline, turnIndex) {
    var found = summaryOf(dataset, turnIndex);
    if (!found) { return null; }
    var summary = found.summary;
    var lines = [{ key: 'files', text: filesText(summary), color: COLORS.text }];
    if (summary.linesAdded !== null && summary.linesAdded !== undefined) {
      lines.push({ key: 'lines', text: '+' + summary.linesAdded + ' / -' + (summary.linesRemoved || 0) + ' lines', color: COLORS.text });
    }
    if (summary.floors) { lines.push({ key: 'floors', text: floorsText(summary.floors), color: COLORS.text }); }
    lines.push({ key: 'tests', text: testsText(summary), color: testsColor(summary.testRuns ? summary.testResult : 'none') });
    var last = summary.tests[summary.tests.length - 1];
    if (last) { lines.push({ key: 'lastTest', text: compact('Last run: ' + last.command, SUMMARY.lineChars), color: COLORS.muted }); }
    lines.push({ key: 'meta', text: metaText(summary), color: summary.failures ? COLORS.executeFailed : COLORS.muted });
    var rows = summary.files.map(function (row) {
      var file = dataset.files[row.file] || { name: '?', path: '' };
      return {
        file: dataset.files[row.file] ? row.file : -1,
        name: file.name,
        path: file.path,
        change: row.change,
        badge: ROW_BADGE[row.change] || row.change,
        color: rowColor(row.change),
        detail: rowDetail(dataset, row)
      };
    });
    return {
      turn: turnIndex,
      title: 'Turn ' + (turnIndex + 1) + ' summary',
      subtitle: compact(found.turn.prompt || '', 52),
      accent: ACCENT,
      lines: lines,
      rows: rows.slice(0, SUMMARY.maxRows),
      more: Math.max(0, rows.length - SUMMARY.maxRows)
    };
  }

  /** The timeline turn whose last step is `index`, when that turn is closed. */
  function closedTurnEndingAt(timeline, index) {
    return (timeline?.turns || []).find(function (turn) { return turn.end === index && turn.end >= 0 && turn.closed; }) || null;
  }

  /**
   * Which turn's card opens by itself when the playhead goes from `from` to
   * `to` (-1: none). `how`: 'play' / 'step' (a forward move: the card opens
   * when it lands on a closed turn's last step), 'closed' (a dataset refresh:
   * the turn under the playhead was open in `previous` and is closed now).
   * A seek lands somewhere, it passes nothing: no card.
   */
  function turnSummaryTrigger(timeline, from, to, how, previous) {
    if (how === 'play' || how === 'step') {
      if (to !== from + 1) { return -1; }
      var turn = closedTurnEndingAt(timeline, to);
      return turn ? turn.index : -1;
    }
    if (how === 'closed') {
      var now = closedTurnEndingAt(timeline, to);
      if (!now) { return -1; }
      var before = (previous?.turns || []).find(function (turn) { return turn.index === now.index; });
      return before && before.closed && before.end === now.end ? -1 : now.index;
    }
    return -1;
  }

  /**
   * The controller panel's block: the latest turn finished at or before the
   * playhead (the timeline is a time machine: never a turn still ahead).
   * { turn, head, tests, color } or null.
   */
  function turnSummaryPanelLines(dataset, timeline, index) {
    var done = (timeline?.turns || []).filter(function (turn) { return turn.end >= 0 && turn.end <= index && turn.closed; });
    var turn = done[done.length - 1];
    var found = turn ? summaryOf(dataset, turn.index) : null;
    if (!found) { return null; }
    var s = found.summary;
    var files = s.files.length
      ? plural(s.files.length, 'file') + ' (' + joinParts([
        s.created.length && s.created.length + ' new', s.moved.length && s.moved.length + ' moved',
        s.edited.length && s.edited.length + ' edited', s.deleted.length && s.deleted.length + ' deleted'
      ]) + ')'
      : 'no files changed';
    var floorParts = s.floors ? joinParts([
      s.floors.added && s.floors.added + ' added', s.floors.removed && s.floors.removed + ' removed', s.floors.changed && s.floors.changed + ' changed'
    ]) : '';
    var floors = floorParts ? 'fn: ' + floorParts : '';
    var head = turn.label + ': ' + joinParts([files, s.linesAdded !== null && s.linesAdded !== undefined && s.files.length ? '+' + s.linesAdded + ' / -' + (s.linesRemoved || 0) : '', floors]);
    var tests = 'Tests: ' + testsVerdict(s) + (s.testRuns ? ' (' + plural(s.testRuns, 'run') + ')' : '') + '  -  ' + metaText(s);
    return {
      turn: turn.index,
      head: compact(head, SUMMARY.panelLine),
      tests: compact(tests, SUMMARY.panelLine),
      color: testsColor(s.testRuns ? s.testResult : 'none')
    };
  }

  // -- The card in the scene -----------------------------------------------------

  function buildSummaryCard(v) {
    var W = SUMMARY.width;
    var left = -W / 2 + SUMMARY.pad + 0.03;
    var wrap = entity('a-entity', { visible: 'false', scale: SUMMARY.scale + ' ' + SUMMARY.scale + ' ' + SUMMARY.scale, 'data-codexr-role': 'agent-flow turn summary' });
    // The content hangs from the card's top edge; `inner` lifts it so the wrap's origin is the bottom middle.
    var inner = entity('a-entity', {});
    var backing = entity('a-plane', { width: W, height: 1, material: 'color: #0b1220; opacity: 0.93; transparent: true; shader: flat' });
    var frame = entity('a-plane', { position: '0 0 -0.002', width: W + 0.024, height: 1.024, material: 'color: ' + ACCENT + '; opacity: 0.5; transparent: true; shader: flat' });
    var bar = entity('a-plane', { width: 0.022, height: 1, material: 'color: ' + ACCENT + '; shader: flat' });
    var title = text('', left + ' 0 0.003', 1.0, '#f8fafc', 'left', 30);
    var subtitle = text('', left + ' 0 0.003', W - 0.16, '#94a3b8', 'left', 54);
    var divider = entity('a-plane', { width: W - 0.12, height: 0.004, material: 'color: ' + ACCENT + '; opacity: 0.45; transparent: true; shader: flat' });
    var close = entity('a-plane', { width: 0.11, height: 0.085, material: 'color: #334155; shader: flat' });
    close.appendChild(text('X', '0 0 0.002', 0.5, '#f8fafc', 'center', 8));
    common().pressable(close, function () { hideTurnSummaryByPerson(v); }, BUTTON_CLASS);
    [frame, backing, bar, title, subtitle, divider, close].forEach(function (node) { inner.appendChild(node); });
    var lines = [];
    for (var i = 0; i < 6; i += 1) {
      var line = text('', left + ' 0 0.003', W - 0.14, COLORS.text, 'left', 50);
      inner.appendChild(line);
      lines.push(line);
    }
    var rows = [];
    for (var r = 0; r < SUMMARY.maxRows; r += 1) {
      var plate = entity('a-plane', { width: W - 0.1, height: SUMMARY.rowH - 0.012, material: 'color: #16213a; shader: flat' });
      var badge = text('', (-W / 2 + 0.1) + ' 0 0.002', 0.3, COLORS.write, 'left', 12);
      var name = text('', (-W / 2 + 0.22) + ' 0 0.002', 0.62, '#f1f5f9', 'left', 26);
      var detail = text('', (W / 2 - 0.08) + ' 0 0.002', 0.5, '#cbd5e1', 'right', 21);
      plate.appendChild(badge);
      plate.appendChild(name);
      plate.appendChild(detail);
      inner.appendChild(plate);
      var row = { el: plate, badge: badge, name: name, detail: detail, file: -1 };
      (function (entry) { common().pressable(entry.el, function () { if (entry.file >= 0) { focusSummaryFile(v, entry.file); } }, BUTTON_CLASS); })(row);
      rows.push(row);
    }
    var more = text('', left + ' 0 0.003', W - 0.14, '#94a3b8', 'left', 50);
    var hint = text('Click a file to fly to it', left + ' 0 0.003', W - 0.14, '#64748b', 'left', 56);
    inner.appendChild(more);
    inner.appendChild(hint);
    wrap.appendChild(inner);
    v.rootEl.appendChild(wrap);
    return {
      el: wrap, inner: inner, backing: backing, frame: frame, bar: bar, title: title, subtitle: subtitle, divider: divider,
      close: close, lines: lines, rows: rows, more: more, hint: hint, height: 0
    };
  }

  function placeAt(node, x, y) { node.setAttribute('position', x + ' ' + y + ' ' + (node.codexrZ || 0.003)); }

  /** Writes the model into the card and stacks its parts from the top; returns the card height. */
  function fillSummaryCard(card, model) {
    var W = SUMMARY.width;
    var left = -W / 2 + SUMMARY.pad + 0.03;
    var y = -SUMMARY.pad - SUMMARY.titleH / 2;
    setText(card.title, model.title);
    placeAt(card.title, left, y);
    card.close.setAttribute('position', (W / 2 - SUMMARY.pad - 0.04) + ' ' + y + ' 0.004');
    y -= SUMMARY.titleH / 2;
    setText(card.subtitle, model.subtitle);
    setNodeVisible(card.subtitle, !!model.subtitle);
    if (model.subtitle) {
      y -= SUMMARY.subtitleH / 2;
      placeAt(card.subtitle, left, y);
      y -= SUMMARY.subtitleH / 2;
    }
    y -= 0.02;
    card.divider.setAttribute('position', '0 ' + y + ' 0.003');
    y -= 0.02;
    card.lines.forEach(function (node, index) {
      var line = model.lines[index];
      setNodeVisible(node, !!line);
      if (!line) { return; }
      setText(node, compact(line.text, SUMMARY.lineChars), line.color);
      y -= SUMMARY.lineH / 2;
      placeAt(node, left, y);
      y -= SUMMARY.lineH / 2;
    });
    if (model.rows.length) { y -= 0.02; }
    card.rows.forEach(function (row, index) {
      var entry = model.rows[index];
      setNodeVisible(row.el, !!entry);
      row.file = entry ? entry.file : -1;
      // A hidden row must not catch the pointer either.
      row.el.setAttribute('class', entry && entry.file >= 0 ? RAYCAST_CLASS + ' ' + BUTTON_CLASS : '');
      if (!entry) { return; }
      setText(row.badge, entry.badge, entry.color);
      setText(row.name, compact(entry.name, 20));
      setText(row.detail, compact(entry.detail, 20));
      y -= SUMMARY.rowH / 2;
      row.el.setAttribute('position', '0 ' + y + ' 0.002');
      y -= SUMMARY.rowH / 2;
    });
    setNodeVisible(card.more, model.more > 0);
    if (model.more > 0) {
      setText(card.more, '+' + plural(model.more, 'more file'));
      y -= SUMMARY.lineH / 2;
      placeAt(card.more, left, y);
      y -= SUMMARY.lineH / 2;
    }
    setNodeVisible(card.hint, model.rows.length > 0);
    if (model.rows.length) {
      y -= SUMMARY.lineH / 2;
      placeAt(card.hint, left, y);
      y -= SUMMARY.lineH / 2;
    }
    var height = -y + SUMMARY.pad;
    card.backing.setAttribute('height', height);
    card.backing.setAttribute('position', '0 ' + (-height / 2) + ' 0');
    card.frame.setAttribute('height', height + 0.024);
    card.frame.setAttribute('position', '0 ' + (-height / 2) + ' -0.002');
    card.bar.setAttribute('height', height);
    card.bar.setAttribute('position', (-W / 2 + 0.011) + ' ' + (-height / 2) + ' 0.001');
    card.inner.setAttribute('position', '0 ' + height + ' 0');
    card.height = height;
    return height;
  }

  /**
   * Where the card stands: on the back edge of the table, its bottom just
   * over the skyline, so from the front it rises behind the city and hides
   * none of it, and its top stays in view. The placer moves it when a planet
   * or a label covers it.
   */
  function summaryHome(v) {
    var home = shownSceneView(v).cardHome;
    if (home) { return home(v); }
    // The wake's lines cross that air: with it on, the card stands at their right.
    var x = wakeShown(v) ? CITY.width / 2 + SUMMARY.width / 2 + 0.2 : 0;
    return { x: x, y: skylineY(v) + 0.04, z: -CITY.depth / 2 - 0.05 };
  }

  /**
   * Opens turn `turnIndex`'s card. `how`: 'auto' (the turn just ended: it
   * hides by itself) or 'manual' (a ring or the timeline: stays until the
   * next step or its X). Returns the model shown, or null.
   */
  function showTurnSummary(v, turnIndex, how) {
    if (!v?.rootEl || (how === 'auto' && shownSceneView(v).cardHome)) { return null; }
    var model = turnSummaryModel(v.dataset, v.timeline, turnIndex);
    if (!model) { return null; }
    v.turnSummary = v.turnSummary || { card: null, turn: -1 };
    var ts = v.turnSummary;
    ts.card = ts.card || buildSummaryCard(v);
    var height = fillSummaryCard(ts.card, model);
    ts.turn = turnIndex;
    ts.model = model;
    ts.how = how || 'manual';
    ts.stepIndex = v.cityState ? v.cityState.stepIndex : -1;
    ts.openedAt = v.clockAt || 0;
    ts.hideAt = ts.how === 'auto' ? null : Infinity;
    setNodeVisible(ts.card.el, true);
    ts.card.close.setAttribute('class', RAYCAST_CLASS + ' ' + BUTTON_CLASS);
    placeLabel(v, 'turn-summary', ts.card.el, {
      width: SUMMARY.width * SUMMARY.scale, height: height * SUMMARY.scale, pivot: { x: 0.5, y: 0 }, priority: LABEL_PRIORITY.summary
    }, summaryHome(v));
    paintTurnChips(v);
    renderPanel();
    return model;
  }

  function hideTurnSummary(v) {
    var ts = v?.turnSummary;
    if (!ts || ts.turn < 0) { return; }
    ts.turn = -1;
    ts.model = null;
    if (ts.card) {
      setNodeVisible(ts.card.el, false);
      ts.card.close.setAttribute('class', '');
      ts.card.rows.forEach(function (row) { row.el.setAttribute('class', ''); });
    }
    forgetLabel(v, 'turn-summary');
    paintTurnChips(v);
    renderPanel();
  }

  /** A ring or the timeline asked for a turn: opens its card, or closes it when it is the one showing. */
  function toggleTurnSummary(v, turnIndex) {
    if (v?.turnSummary?.turn === turnIndex) { hideTurnSummary(v); return null; }
    return showTurnSummary(v, turnIndex, 'manual');
  }

  /** After every renderAt: a card from another step goes; a turn that just ended opens its own. */
  function syncTurnSummary(v, index, reason) {
    var previous = Number.isInteger(v.summaryIndex) ? v.summaryIndex : null;
    v.summaryIndex = index;
    var ts = v.turnSummary;
    if (ts && ts.turn >= 0 && ts.stepIndex !== index) { hideTurnSummary(v); }
    if (previous === null) { return; }
    var turn = turnSummaryTrigger(v.timeline, previous, index, reason);
    if (turn >= 0) { showTurnSummary(v, turn, 'auto'); }
  }

  /** A refresh: the card showing is filled again from the new data, its timer kept. */
  function refreshTurnSummary(v) {
    var ts = v?.turnSummary;
    if (!ts || ts.turn < 0) { return; }
    var hideAt = ts.hideAt;
    var stepIndex = ts.stepIndex;
    if (!showTurnSummary(v, ts.turn, ts.how)) { hideTurnSummary(v); return; }
    ts.hideAt = hideAt;
    ts.stepIndex = stepIndex;
  }

  /** The turn whose card the person opened, to open it again on a city built again; -1 without one. */
  function turnBeingRead(v) {
    return v?.turnSummary?.turn >= 0 && v.turnSummary.how === 'manual' ? v.turnSummary.turn : -1;
  }

  /** A refresh (live): the turn under the playhead may just have closed. */
  function syncTurnSummaryClosed(v, previousTimeline) {
    if (!v?.cityState) { return; }
    var index = v.cityState.stepIndex;
    var turn = turnSummaryTrigger(v.timeline, index, index, 'closed', previousTimeline);
    // A card that the person opened stays until the next step or its X.
    if (turn >= 0 && turnBeingRead(v) < 0 && v.turnSummary?.turn !== turn) { showTurnSummary(v, turn, 'auto'); }
  }

  /** Every frame while shown: face the viewer, and an auto card goes after its time. */
  function tickTurnSummary(v, now, camera) {
    var ts = v.turnSummary;
    if (!ts || ts.turn < 0 || !ts.card) { return; }
    if (ts.hideAt === null) { ts.hideAt = now + SUMMARY.autoHideMs; }
    if (now >= ts.hideAt) { hideTurnSummary(v); return; }
    faceYaw(ts.card.el, camera);
  }

  /**
   * A file row: the camera flies to the building (desktop; in a headset the
   * flight declines) and its legend is pinned, so it is marked either way.
   * Returns { file, flight }.
   */
  function focusSummaryFile(v, fileIndex) {
    if (!v?.files?.[fileIndex]) { return null; }
    showFilesOnTable();
    if (!(v.pin && !v.pin.station && v.pin.file === fileIndex)) { togglePinByPerson(v, fileIndex, -1); }
    var box = highlightBoxOf(v, fileIndex);
    var flyTo = root.CodeXRCommonRuntime?.flyCameraTo;
    var flight = { flown: false, reason: box ? 'no-runtime' : 'no-target' };
    if (box && typeof flyTo === 'function') {
      // The viewer chose where to look: the Director hands the camera over and stays where it is.
      if (director.enabled) { setDirector(false, 'manual'); }
      flight = flyTo({ minX: box.min.x, minY: box.min.y, minZ: box.min.z, maxX: box.max.x, maxY: box.max.y, maxZ: box.max.z }, {
        label: v.files[fileIndex].path, reduced: prefersReducedMotion()
      }) || flight;
    }
    v.lastSummaryFocus = { file: fileIndex, flight: flight };
    return v.lastSummaryFocus;
  }

  function summaryNodes(v) { return v?.turnSummary?.card ? [v.turnSummary.card.el] : []; }

  /** What the harness reads: the card as shown, or null. */
  function turnSummarySnapshot(v) {
    var ts = v?.turnSummary;
    if (!ts || ts.turn < 0 || !ts.model) { return null; }
    return {
      turn: ts.turn, how: ts.how, stepIndex: ts.stepIndex, height: ts.card ? ts.card.height : 0,
      title: ts.model.title, lines: ts.model.lines.map(function (line) { return line.text; }),
      rows: ts.model.rows.map(function (row) { return { file: row.file, badge: row.badge, name: row.name, detail: row.detail }; }),
      visible: !!ts.card?.el?.object3D?.visible,
      lastFocus: v.lastSummaryFocus || null
    };
  }
