// == futuresRuntime.js | controllerPanel (assembled per manifest.json; see COMPONENTS.md) ==
  // The controller view 'futures': the session (task, older / newer), one
  // row per city with its numbers, a Focus button (fly the camera there) and,
  // for a future, an Adopt button; the best future per criterion, the
  // balanced suggestion and Discard all. Adopt and Discard take two presses
  // (the second within CONFIRM_MS). Built once; renderPanel() rewrites labels.

  var PANEL = {
    height: 10.6,
    contentY: 0,
    left: -2.85,
    headerY: 4.75,
    sessionY: 4.3,
    taskY: 3.9,
    rowsTopY: 3.25,
    rowGap: 0.8,
    criteriaY: -0.95,
    criteriaGap: 0.3,
    suggestionY: -2.85,
    actionsY: -3.75,
    statusY: -4.3
  };
  var BUTTON_IDLE = '#334155';
  var BUTTON_DISABLED = '#1e2533';
  var BUTTON_CONFIRM = '#b45309';

  function panelButton(label, x, y, width, onClick, color) {
    var el = entity('a-plane', {
      position: x + ' ' + y + ' 0.02', width: width, height: 0.32,
      material: 'color: ' + (color || BUTTON_IDLE) + '; opacity: 0.97; shader: flat',
      class: RAYCAST_CLASS + ' codexr-futures-button', 'data-codexr-interactive': 'true'
    });
    var labelEl = text(label, '0 0 0.02', width * 1.6, '#ffffff', 'center', Math.max(8, Math.round(width * 15)));
    el.appendChild(labelEl);
    el.addEventListener('click', function (event) {
      event?.stopPropagation?.();
      onClick();
    });
    return { el: el, label: labelEl };
  }

  function buildRow(panel, index) {
    var y = PANEL.rowsTopY - index * PANEL.rowGap;
    var row = { el: entity('a-entity', { position: '0 ' + y + ' 0' }) };
    row.back = entity('a-plane', { position: '0 0 0.01', width: 5.9, height: 0.7, material: 'color: #111827; shader: flat' });
    row.title = text('', (PANEL.left + 0.1) + ' 0.16 0.02', 3.6, '#f1f5f9', 'left', 40);
    row.numbers = text('', (PANEL.left + 0.1) + ' -0.16 0.02', 3.9, '#cbd5e1', 'left', 52);
    row.focus = panelButton('Focus', 1.55, 0, 0.72, function () { focusRow(index); });
    row.adopt = panelButton('Adopt', 2.43, 0, 0.96, function () { adoptRow(index); });
    [row.back, row.title, row.numbers, row.focus.el, row.adopt.el].forEach(function (node) { row.el.appendChild(node); });
    panel.appendChild(row.el);
    return row;
  }

  function buildPanelContent() {
    var panel = entity('a-entity', { position: '0 ' + PANEL.contentY + ' 0.04' });
    panel.appendChild(text('Alternative futures', PANEL.left + ' ' + PANEL.headerY + ' 0.02', 2.6, '#f5d0fe', 'left', 22));
    refs.older = panelButton('Older', 1.5, PANEL.headerY, 0.8, function () { stepSession(1); });
    refs.newer = panelButton('Newer', 2.45, PANEL.headerY, 0.8, function () { stepSession(-1); });
    panel.appendChild(refs.older.el);
    panel.appendChild(refs.newer.el);
    refs.session = text('', PANEL.left + ' ' + PANEL.sessionY + ' 0.02', 5.7, '#94a3b8', 'left', 66);
    refs.task = text('', PANEL.left + ' ' + PANEL.taskY + ' 0.02', 5.7, '#e2e8f0', 'left', 70);
    panel.appendChild(refs.session);
    panel.appendChild(refs.task);
    refs.rows = [];
    for (var i = 0; i < MAX_FUTURES + 1; i += 1) { refs.rows.push(buildRow(panel, i)); }
    // Everything under the rows moves up when fewer than five rows are shown.
    refs.lower = entity('a-entity', { position: '0 0 0' });
    panel.appendChild(refs.lower);
    refs.criteriaTitle = text('Best per criterion', PANEL.left + ' ' + PANEL.criteriaY + ' 0.02', 5.7, '#f5d0fe', 'left', 66);
    refs.lower.appendChild(refs.criteriaTitle);
    refs.criteria = [];
    for (var c = 0; c < 5; c += 1) {
      var line = text('', PANEL.left + ' ' + (PANEL.criteriaY - (c + 1) * PANEL.criteriaGap) + ' 0.02', 5.7, '#cbd5e1', 'left', 66);
      refs.lower.appendChild(line);
      refs.criteria.push(line);
    }
    refs.suggestion = text('', PANEL.left + ' ' + PANEL.suggestionY + ' 0.02', 5.7, '#a7f3d0', 'left', 72);
    // Wrapped over several lines: it grows downwards from its first line.
    refs.suggestion.setAttribute('baseline', 'top');
    refs.lower.appendChild(refs.suggestion);
    refs.discard = panelButton('Discard all', -1.9, PANEL.actionsY, 1.6, function () { discardAll(); });
    refs.overview = panelButton('Overview', -0.1, PANEL.actionsY, 1.4, function () { focusOverview(); });
    refs.lower.appendChild(refs.discard.el);
    refs.lower.appendChild(refs.overview.el);
    refs.panelStatus = text('', PANEL.left + ' ' + PANEL.statusY + ' 0.02', 5.7, '#fde68a', 'left', 70);
    refs.lower.appendChild(refs.panelStatus);
    return panel;
  }

  function buildPanel() {
    var mapping = root.CodeXRMappingUiRuntime;
    if (refs.panel || !mapping?.registerPanelView) { return !!refs.panel; }
    if (mapping.isPanelReady && !mapping.isPanelReady()) {
      if (!refs.panelMountQueued) {
        refs.panelMountQueued = true;
        mapping.whenPanelReady?.(function () {
          refs.panelMountQueued = false;
          buildPanel();
        });
      }
      return false;
    }
    refs.panel = buildPanelContent();
    state.unregisterPanel = mapping.registerPanelView({
      id: MODE,
      title: 'Alternative futures',
      headerButton: false,
      panelHeight: PANEL.height,
      content: refs.panel,
      onShow: function () { renderPanel(); }
    }) || null;
    renderPanel();
    return true;
  }

  function rowNumbers(city) {
    var r = city.row;
    if (city.kind === 'base') { return city.plaque.lines.join('  ·  '); }
    if (!r || !r.measured) { return city.error ? 'Error: ' + city.error : (city.activity || 'not measured yet'); }
    var tests = r.tests === 'passed' ? 'tests pass' : r.tests === 'failed' ? 'tests FAIL' : 'no tests';
    return 'Complexity ' + signed(r.complexityDelta) + '  LOC ' + signed(r.codeLinesDelta) + '  ' + r.filesChanged + (r.filesChanged === 1 ? ' file  +' : ' files  +') + r.additions + '/-' + r.deletions + '  ' + tests;
  }

  function confirming(action, id) {
    var pending = state.confirm;
    return !!pending && pending.action === action && pending.id === id && pending.until > now();
  }

  /** The panel's rows and texts (pure: tests read it). */
  function panelModel(dataset, confirm) {
    if (!dataset) { return { rows: [], criteria: [], suggestion: '', session: '', task: '', canDiscard: false }; }
    var sessionIndex = dataset.session ? dataset.sessions.findIndex(function (entry) { return entry.id === dataset.session.id; }) : -1;
    var closed = !dataset.session || dataset.session.status === 'adopted' || dataset.session.status === 'discarded';
    var running = dataset.session?.status === 'running';
    var rows = dataset.cities.map(function (city) {
      var pending = !!confirm && confirm.action === 'adopt' && confirm.id === city.id && confirm.until > now();
      return {
        id: city.id,
        title: city.plaque.title + '   ' + city.plaque.status + (city.suggested ? '   * suggested' : ''),
        titleColor: city.suggested ? '#a7f3d0' : '#f1f5f9',
        numbers: rowNumbers(city),
        adoptable: city.kind === 'future' && city.adoptable && !closed && !running,
        adoptLabel: city.kind === 'base' ? '' : (pending ? 'Confirm ' + city.id + '?' : 'Adopt ' + city.id),
        confirming: pending
      };
    });
    return {
      rows: rows,
      criteria: (dataset.criteria || []).map(function (entry) { return entry.label + ': ' + (entry.winners.length ? entry.winners.join(', ') : '-'); }),
      suggestion: dataset.suggestion ? dataset.suggestion.reason : (dataset.session ? 'No suggestion until at least two futures are ready.' : ''),
      session: dataset.session
        ? 'Session ' + (sessionIndex + 1) + ' of ' + dataset.sessions.length + '  ·  ' + dataset.session.status + '  ·  base ' + String(dataset.session.baseCommit).slice(0, 10)
        : (dataset.message || 'No alternative futures yet.'),
      task: dataset.session ? compact(String(dataset.session.task).split(/\r?\n/)[0], 140) : '',
      canDiscard: !closed && !running,
      discardLabel: confirm && confirm.action === 'discard' && confirm.until > now() ? 'Confirm discard?' : 'Discard all'
    };
  }

  function renderPanel() {
    if (!refs.panel) { return; }
    var model = panelModel(state.dataset, state.confirm);
    setText(refs.session, model.session);
    setText(refs.task, model.task);
    refs.rows.forEach(function (row, index) {
      var entry = model.rows[index];
      setNodeVisible(row.el, !!entry);
      if (!entry) { return; }
      setText(row.title, compact(entry.title, 52), entry.titleColor);
      setText(row.numbers, compact(entry.numbers, 74));
      setNodeVisible(row.adopt.el, !!entry.adoptLabel);
      setText(row.adopt.label, entry.adoptLabel);
      row.adopt.el.setAttribute('material', 'color', entry.confirming ? BUTTON_CONFIRM : (entry.adoptable ? BUTTON_IDLE : BUTTON_DISABLED));
      row.back.setAttribute('material', 'color', state.focusCity === index ? '#2a1f3d' : '#111827');
    });
    refs.lower.setAttribute('position', '0 ' + ((MAX_FUTURES + 1 - Math.max(1, model.rows.length)) * PANEL.rowGap) + ' 0');
    refs.criteria.forEach(function (line, index) { setText(line, model.criteria[index] || ''); });
    setNodeVisible(refs.criteriaTitle, model.criteria.length > 0);
    setText(refs.suggestion, compact(model.suggestion, 320));
    setText(refs.discard.label, model.discardLabel);
    refs.discard.el.setAttribute('material', 'color', model.discardLabel !== 'Discard all' ? BUTTON_CONFIRM : (model.canDiscard ? BUTTON_IDLE : BUTTON_DISABLED));
    setStatus(state.status, state.statusError);
  }

  function focusRow(index) {
    state.focusCity = index;
    if (view) { flyToCity(view, index); }
    renderPanel();
  }

  function focusOverview() {
    state.focusCity = null;
    var flyTo = common()?.flyCameraTo;
    if (view && typeof flyTo === 'function' && refs.root?.object3D) {
      var first = cityWorldBounds(view, 0);
      var last = cityWorldBounds(view, view.dataset.cities.length - 1);
      if (first && last) {
        flyTo({ minX: Math.min(first.minX, last.minX), minY: 0, minZ: Math.min(first.minZ, last.minZ), maxX: Math.max(first.maxX, last.maxX), maxY: Math.max(first.maxY, last.maxY), maxZ: Math.max(first.maxZ, last.maxZ) },
          { label: 'All futures', elevation: 0.75, margin: 1.05, reduced: !state.motion ? true : undefined });
      }
    }
    renderPanel();
  }

  /** First press arms the action, the second (within CONFIRM_MS) sends it. */
  function armOrRun(action, id, send) {
    if (confirming(action, id)) {
      state.confirm = null;
      send();
    } else {
      state.confirm = { action: action, id: id, until: now() + CONFIRM_MS };
      setStatus(action === 'adopt' ? 'Press "Confirm ' + id + '?" to merge future ' + id + ' into your branch.' : 'Press "Confirm discard?" to remove every future of this session.', false);
    }
    renderPanel();
  }

  function adoptRow(index) {
    var row = panelModel(state.dataset, state.confirm).rows[index];
    if (!row || !row.adoptLabel) { return; }
    if (!row.adoptable) {
      setStatus('Future ' + row.id + ' cannot be adopted now (it must be ready, and every future finished).', true);
      renderPanel();
      return;
    }
    armOrRun('adopt', row.id, function () { sendAction('futures-adopt', { futureId: row.id }, 'Adopting future ' + row.id + '...'); });
  }

  function discardAll() {
    if (!panelModel(state.dataset, null).canDiscard) {
      setStatus('Nothing to discard: the session is closed or still running.', true);
      renderPanel();
      return;
    }
    armOrRun('discard', 'all', function () { sendAction('futures-discard', {}, 'Discarding every future...'); });
  }

  function stepSession(step) {
    var dataset = state.dataset;
    if (!dataset?.session || !dataset.sessions.length) { return; }
    var index = dataset.sessions.findIndex(function (entry) { return entry.id === dataset.session.id; });
    var next = dataset.sessions[index + step];
    if (!next) { return; }
    sendAction('futures-select', { sessionId: index + step === 0 ? null : next.id }, 'Opening the session...');
  }
