// == forecastRuntime.js | controllerPanel (assembled per manifest.json; see COMPONENTS.md) ==
  // The controller view 'forecast': which question (bug fix / change), the
  // top-10 list with probabilities, the honest back-test of the model and
  // what it was trained on. Built once; renderPanel() rewrites labels only.

  var PANEL = {
    // 8.4 before the Health card (#654): the card adds 1.6 at the foot, so the content sits 0.8 higher.
    height: 10.0,
    contentY: 0.8,
    left: -2.85,
    layerY: 3.78,
    headerY: 3.3,
    subtitleY: 2.86,
    rowsTopY: 2.42,
    rowGap: 0.36,
    dividerY: -1.28,
    backtestY: -1.5,
    metricsTopY: -1.86,
    metricsGap: 0.3,
    modelY: -2.74,
    trainedY: -3.0,
    statusY: -3.48
  };
  var BUTTON_IDLE = '#334155';
  var BUTTON_ACTIVE = '#0369a1';
  var BAR = { x: 0.95, width: 1.42 };
  var FOOTNOTE_NARROW = { width: 4.45, wrapCount: 52 };

  function panelButton(label, x, y, width, onClick, color) {
    var el = entity('a-plane', {
      position: x + ' ' + y + ' 0.02', width: width, height: 0.34,
      material: 'color: ' + (color || BUTTON_IDLE) + '; opacity: 0.97; shader: flat',
      class: RAYCAST_CLASS + ' codexr-forecast-button', 'data-codexr-interactive': 'true'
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
    var row = panelButton('', 0, y, 5.9, function () {
      if (state.layer === 'knowledge') { focusAuthorRow(index); } else if (state.layer === 'climate') { focusDistrictRow(index); } else if (state.layer === 'team') { focusGhostRow(index); } else { focusRow(index); }
    }, '#111c2d');
    row.label.setAttribute('visible', 'false');
    row.rank = text('', (PANEL.left + 0.05) + ' 0 0.02', 0.8, '#94a3b8', 'left', 6);
    row.name = text('', (PANEL.left + 0.52) + ' 0 0.02', 3.4, '#f1f5f9', 'left', 40);
    row.track = entity('a-plane', { position: (BAR.x + BAR.width / 2) + ' 0 0.015', width: BAR.width, height: 0.1, material: 'color: #1e293b; shader: flat' });
    row.fill = entity('a-plane', { position: BAR.x + ' 0 0.02', width: 0.001, height: 0.1, material: 'color: ' + ACCENT + '; shader: flat' });
    row.value = text('', '2.88 0 0.02', 1, '#f8fafc', 'right', 8);
    row.weather = entity('a-circle', { position: (PANEL.left + 0.4) + ' 0 0.02', radius: 0.05, material: 'color: #fbbf24; shader: flat' });
    [row.rank, row.name, row.track, row.fill, row.value, row.weather].forEach(function (node) { row.el.appendChild(node); });
    panel.appendChild(row.el);
    return row;
  }

  function buildPanelContent() {
    var panel = entity('a-entity', { position: '0 ' + PANEL.contentY + ' 0.04' });
    panel.appendChild(text('Forecast', PANEL.left + ' ' + PANEL.headerY + ' 0.02', 2.2, '#bae6fd', 'left', 22));
    refs.tabFix = panelButton('Bug-fix risk', -0.55, PANEL.headerY, 1.5, function () { setTarget('fix'); });
    refs.tabChange = panelButton('Change risk', 1.0, PANEL.headerY, 1.5, function () { setTarget('change'); });
    refs.recompute = panelButton('Recompute', 2.4, PANEL.headerY, 1.1, function () { requestRun(true); });
    [refs.tabFix, refs.tabChange, refs.recompute].forEach(function (button) { panel.appendChild(button.el); });
    buildLayerControls(panel);
    buildTourControls(panel);
    refs.subtitle = text('', PANEL.left + ' ' + PANEL.subtitleY + ' 0.02', 5.7, '#94a3b8', 'left', 64);
    panel.appendChild(refs.subtitle);
    refs.rows = [];
    for (var i = 0; i < TOP_LIST; i += 1) { refs.rows.push(buildRow(panel, i)); }
    refs.empty = text('', '0 ' + (PANEL.rowsTopY - PANEL.rowGap * 2) + ' 0.02', 5.4, '#94a3b8', 'center', 56);
    panel.appendChild(refs.empty);
    panel.appendChild(entity('a-plane', {
      position: '0 ' + PANEL.dividerY + ' 0.015', width: 5.8, height: 0.012,
      material: 'color: ' + ACCENT + '; opacity: 0.6; transparent: true; shader: flat'
    }));
    refs.backtestTitle = text('', PANEL.left + ' ' + PANEL.backtestY + ' 0.02', 5.7, '#bae6fd', 'left', 60);
    panel.appendChild(refs.backtestTitle);
    refs.metricCells = [];
    for (var m = 0; m < 6; m += 1) {
      var column = m % 2;
      var x = column ? 0.15 : PANEL.left;
      var y = PANEL.metricsTopY - Math.floor(m / 2) * PANEL.metricsGap;
      var label = text('', x + ' ' + y + ' 0.02', 2.9, '#94a3b8', 'left', 32);
      var value = text('', (x + 2.75) + ' ' + y + ' 0.02', 1.6, '#f8fafc', 'right', 18);
      panel.appendChild(label);
      panel.appendChild(value);
      refs.metricCells.push({ label: label, value: value });
    }
    refs.modelLine = text('', PANEL.left + ' ' + PANEL.modelY + ' 0.02', 5.7, '#bae6fd', 'left', 66);
    panel.appendChild(refs.modelLine);
    // #1038: shown only when a fine-tuned failure predictor left predictions for this project.
    refs.sourceToggle = panelButton('Fine-tuned', 2.35, PANEL.modelY, 1.2, function () { setSource(state.source === 'learned' ? 'v2' : 'learned'); });
    panel.appendChild(refs.sourceToggle.el);
    refs.trained = text('', PANEL.left + ' ' + PANEL.trainedY + ' 0.02', 5.7, '#94a3b8', 'left', 66);
    panel.appendChild(refs.trained);
    refs.panelStatus = text('', PANEL.left + ' ' + PANEL.statusY + ' 0.02', 5.7, '#fde68a', 'left', 62);
    panel.appendChild(refs.panelStatus);
    buildHealthCard(panel);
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
      title: 'Code forecast',
      headerButton: false,
      panelHeight: PANEL.height,
      content: refs.panel,
      onShow: function () { renderPanel(); }
    }) || null;
    renderPanel();
    return true;
  }

  /** The panel's numbers for the selected target (pure: tests read it). */
  function panelModel(dataset, target) {
    if (!dataset || dataset.status !== 'ready' || !dataset.models) {
      return { rows: [], metrics: [], backtestTitle: '', modelLine: '', trained: '', subtitle: dataset?.message || '' };
    }
    var key = target === 'change' ? 'rankChange' : 'rankFix';
    var prob = target === 'change' ? 'pChange' : 'pFix';
    var rows = dataset.files.slice().sort(function (a, b) { return a[key] - b[key]; }).slice(0, TOP_LIST).map(function (file) {
      return { path: file.path, name: shortPath(file.path, 38), p: file[prob], weather: file.weather };
    });
    var model = dataset.models[target];
    var bt = model?.backtest;
    var history = dataset.history || {};
    var lift = bt && bt.baseRate > 0 ? bt.precisionAt10 / bt.baseRate : null;
    var metrics = bt ? [
      { label: 'Precision@10', value: fixed(bt.precisionAt10, 2) + '  (naive ' + fixed(bt.baseline.precisionAt10, 2) + ')' },
      { label: 'AUC', value: fixed(bt.auc, 2) + '  (naive ' + fixed(bt.baseline.auc, 2) + ')' },
      { label: 'Recall@10', value: fixed(bt.recallAt10, 3) },
      { label: 'Base rate', value: percent(bt.baseRate) },
      { label: 'Lift at 10', value: lift === null ? '-' : fixed(lift, 1) + 'x' },
      { label: 'Scored', value: bt.samples + ' file-windows' }
    ] : [];
    return {
      rows: rows,
      metrics: metrics,
      backtestTitle: bt
        ? 'Back-test: last ' + bt.folds + ' windows held out, ' + bt.positives + ' real ' + (target === 'change' ? 'changes' : 'fixes')
        : 'Back-test: not enough history to check the model.',
      modelLine: modelLine(model),
      trained: 'Trained on ' + (history.commits || 0) + ' commits (' + (history.windows || 0) + ' windows of ' + (history.windowSize || 0)
        + '), ' + (history.fixCommits || 0) + ' bug-fix commits, ' + (history.authors || 0) + ' authors.',
      subtitle: (target === 'change' ? 'Most likely to change' : 'Most likely to need a bug fix') + ' in the next ~' + (history.windowSize || 0) + ' commits'
    };
  }

  /**
   * Which model the probabilities come from, and the runner-up's back-test
   * AUC beside it (#626). A dataset from before #626 has no `model`: v1.
   */
  function modelLine(model) {
    if (!model) { return ''; }
    var label = model.modelLabel || 'logistic regression (v1)';
    var candidates = Array.isArray(model.candidates) ? model.candidates : [];
    var chosen = candidates.find(function (candidate) { return candidate.id === model.model; });
    var other = candidates.find(function (candidate) { return candidate.id !== model.model; });
    if (!chosen || !other) { return 'Model: ' + label; }
    var shortName = { 'logistic-v1': 'v1', 'blend-v2': 'v2' }[other.id] || other.id;
    return 'Model: ' + label + '. AUC ' + fixed(chosen.auc, 2) + ', ' + shortName + ' ' + fixed(other.auc, 2);
  }

  /**
   * The same panel, listing the fine-tuned failure predictor (#1038): its
   * top 10, its back-test on the project's last windows beside the naive
   * baseline, and what it is. Falls back to the forecast's panel when the
   * dataset carries no learned predictions.
   */
  function learnedPanelModel(dataset, target) {
    var learned = dataset && dataset.learned;
    if (!learned) { return panelModel(dataset, target); }
    var key = target === 'change' ? 'pChange' : 'pFix';
    var rankKey = target === 'change' ? 'rankChange' : 'rankFix';
    var rows = dataset.files.filter(function (file) { return file.learned; })
      .sort(function (a, b) { return a.learned[rankKey] - b.learned[rankKey]; }).slice(0, TOP_LIST)
      .map(function (file) { return { path: file.path, name: shortPath(file.path, 38), p: file.learned[key], weather: file.weather }; });
    var bt = learned.backtest;
    var own = bt ? bt[target] : null;
    var naive = bt ? bt.naive[target] : null;
    var v2 = dataset.models?.[target]?.backtest;
    var metrics = own ? [
      { label: 'Precision@10', value: fixed(own.precisionAt10, 2) + '  (naive ' + fixed(naive.precisionAt10, 2) + ')' },
      { label: 'AUC', value: fixed(own.auc, 2) + '  (naive ' + fixed(naive.auc, 2) + ')' },
      { label: 'Recall@10', value: fixed(own.recallAt10, 2) + '  (naive ' + fixed(naive.recallAt10, 2) + ')' },
      { label: 'Avg precision', value: fixed(own.averagePrecision, 2) + '  (naive ' + fixed(naive.averagePrecision, 2) + ')' },
      { label: 'v2 AUC', value: v2 ? fixed(v2.auc, 2) + '  (own windows)' : '-' },
      { label: 'Files scored', value: String(learned.files) }
    ] : [];
    var since = learned.commitsSince === null ? '' : (learned.commitsSince === 0 ? ' at the current commit'
      : ', ' + learned.commitsSince + (learned.commitsSince === 1 ? ' commit ago' : ' commits ago'));
    // Honest by default: when its own back-test ranks worse than the naive baseline, say so.
    var weaker = own && naive && own.averagePrecision !== null && naive.averagePrecision !== null && own.averagePrecision < naive.averagePrecision;
    return {
      rows: rows,
      metrics: metrics,
      backtestTitle: bt ? 'Back-test of the fine-tuned model: last ' + bt.folds + ' windows of the project held out'
        : 'Back-test: skipped when it was trained (Train only).',
      modelLine: 'Model: ' + (learned.base ? learned.base + (learned.kind === 'hybrid' ? ' + LoRA + process features' : ' + LoRA') : learned.label),
      trained: 'Fine-tuned on ' + learned.examples + ' file-windows' + since + '.'
        + (weaker ? ' Ranks below the naive baseline here: prefer Forecast v2.' : ' Retrain with the command.'),
      subtitle: (target === 'change' ? 'Most likely to change' : 'Most likely to need a bug fix') + ' in the next ~'
        + (learned.windowSize || (dataset.history || {}).windowSize || 0) + ' commits (fine-tuned)'
    };
  }

  function setSource(source) {
    state.source = source === 'learned' ? 'learned' : 'v2';
    renderPanel();
  }

  function renderPanel() {
    if (!refs.panel) { return; }
    var knowledgeLayer = state.layer === 'knowledge';
    var climateLayer = state.layer === 'climate';
    // #1038: the fine-tuned predictor is a second opinion on the weather layer's ranking only.
    var forecastLayer = !knowledgeLayer && !climateLayer && state.layer !== 'team';
    var useLearned = forecastLayer && state.source === 'learned' && !!state.dataset?.learned;
    var model = knowledgeLayer ? knowledgePanelModel(state.dataset, state.showNames, state.focusAuthor)
      : (climateLayer ? climatePanelModel(state.dataset, view?.climateCells || climateCells(null, null), state.focusDistrict)
        : (state.layer === 'team' ? teamPanelModel()
          : (useLearned ? learnedPanelModel(state.dataset, state.target) : panelModel(state.dataset, state.target))));
    if (refs.sourceToggle) {
      var toggleShown = forecastLayer && !!state.dataset?.learned;
      setNodeVisible(refs.sourceToggle.el, toggleShown);
      // The two footnote lines stop short of the button instead of running under it (same letter size).
      [refs.modelLine, refs.trained].forEach(function (node) {
        node.setAttribute('width', toggleShown ? FOOTNOTE_NARROW.width : 5.7);
        node.setAttribute('wrap-count', toggleShown ? FOOTNOTE_NARROW.wrapCount : 66);
      });
      setText(refs.sourceToggle.label, useLearned ? 'Forecast v2' : 'Fine-tuned');
      refs.sourceToggle.el.setAttribute('material', 'color', useLearned ? BUTTON_ACTIVE : BUTTON_IDLE);
    }
    renderLayerControls();
    renderTourControls();
    refs.tabFix.el.setAttribute('material', 'color', state.target === 'fix' ? BUTTON_ACTIVE : BUTTON_IDLE);
    refs.tabChange.el.setAttribute('material', 'color', state.target === 'change' ? BUTTON_ACTIVE : BUTTON_IDLE);
    setText(refs.subtitle, model.subtitle);
    refs.pageRows = model.rows;
    refs.rows.forEach(function (row, index) {
      var entry = model.rows[index];
      setNodeVisible(row.el, !!entry);
      if (!entry) { return; }
      setText(row.rank, String(index + 1));
      var focused = knowledgeLayer || climateLayer ? entry.focused : entry.path === state.focusPath;
      setText(row.name, entry.name, focused ? '#fde68a' : '#f1f5f9');
      // A climate word is wider than a percentage: the bar leaves it room.
      var width = Math.max(0.001, BAR.width * (climateLayer ? 0.68 : 1) * Math.max(0, Math.min(1, entry.p)));
      row.fill.setAttribute('width', width);
      row.fill.setAttribute('position', (BAR.x + width / 2) + ' 0 0.02');
      row.fill.setAttribute('material', 'color', entry.color || riskColor(1 - index / (TOP_LIST * 2)));
      row.weather.setAttribute('material', 'color', entry.color || WEATHER_COLOR[entry.weather] || '#fbbf24');
      // Climate rows carry a word ("Storm in fog"), not a percentage: a smaller face keeps it on one line.
      row.value.setAttribute('wrap-count', climateLayer ? 13 : 8);
      setText(row.value, entry.value || percent(entry.p));
      row.el.setAttribute('material', 'color', focused ? '#1e3a5f' : '#111c2d');
    });
    var loading = state.entity?.status === 'loading';
    setText(refs.empty, model.rows.length ? '' : (loading ? 'Reading the Git history and training the model...' : ((knowledgeLayer || climateLayer) && state.dataset ? model.subtitle : state.dataset?.message || 'No forecast yet: press Recompute.')));
    setText(refs.backtestTitle, model.backtestTitle);
    refs.metricCells.forEach(function (cell, index) {
      setText(cell.label, model.metrics[index]?.label || '');
      setText(cell.value, model.metrics[index]?.value || '');
    });
    setText(refs.modelLine, model.modelLine);
    setText(refs.trained, model.trained);
    setStatus(state.status, state.statusError);
    renderHealthCard();
  }

  function focusRow(index) {
    var entry = refs.pageRows?.[index];
    if (!entry) { return; }
    state.focusPath = state.focusPath === entry.path ? null : entry.path;
    if (view) {
      paintCity(view);
      var focus = state.focusPath ? view.files.findIndex(function (file) { return file.path === state.focusPath; }) : -1;
      showTooltip(view, view.hoverIndex >= 0 ? view.hoverIndex : focus);
      // #635: picking a row of the top 10 also flies there (desktop only).
      if (focus >= 0) { flyToBuilding(view, focus); }
    }
    renderPanel();
  }

  function setTarget(target) {
    if (target !== 'fix' && target !== 'change') { return; }
    state.target = target;
    if (view) {
      paintCity(view);
      renderOverlays(view);
      if (view.hoverIndex >= 0) { showTooltip(view, view.hoverIndex); }
    }
    renderPanel();
  }
