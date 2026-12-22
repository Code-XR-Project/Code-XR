// == agentFlowRuntime.js | controllerPanel (assembled per manifest.json; see COMPONENTS.md) ==
  // The controller view 'agent-flow': session picker, transport, view toggles,
  // the session metrics, the current step and the last finished turn's
  // summary (#1127). Built once with a fixed layout;
  // renderPanel() only rewrites labels and colours.

  var PANEL = {
    // 1.0 taller than before #1127 for the turn block; the content rides
    // CONTENT_LIFT up so the top keeps its margin and the block fits below.
    height: 8.6,
    left: -2.85,
    sectionY: 3.18,
    rowsTopY: 2.72,
    rowGap: 0.44,
    pagerY: 0.98,
    stepY: 0.5,
    forecastY: 0.29,
    transportY: 0.02,
    speedY: -0.48,
    togglesY: -0.98,
    agentsY: -1.48,
    metricsTopY: -1.98,
    metricsGap: 0.3,
    summaryY: -3.62,
    summaryHeadY: -3.94,
    summaryTestsY: -4.22,
    statusY: -4.6
  };
  var CONTENT_LIFT = 0.5;
  var BUTTON_IDLE = '#334155';
  var BUTTON_ACTIVE = '#047857';
  var BUTTON_DISABLED = '#1e293b';
  var BUTTON_TEXT_WIDTH = 2.1;
  var BUTTON_WRAP = 26;

  function panelButton(label, x, y, width, onClick, color, textWidth) {
    var el = entity('a-plane', {
      position: x + ' ' + y + ' 0.02', width: width, height: 0.36,
      material: 'color: ' + (color || BUTTON_IDLE) + '; opacity: 0.97; shader: flat',
      class: RAYCAST_CLASS + ' codexr-agent-flow-button', 'data-codexr-interactive': 'true'
    });
    // One glyph size for every button: the wrap count scales with the text
    // box, so a wide row and a narrow button print letters of the same size.
    var boxWidth = textWidth || BUTTON_TEXT_WIDTH;
    var labelEl = text(label, '0 0 0.02', boxWidth, '#ffffff', 'center', Math.round(BUTTON_WRAP * boxWidth / BUTTON_TEXT_WIDTH));
    el.appendChild(labelEl);
    el.addEventListener('click', function (event) {
      event?.stopPropagation?.();
      onClick();
    });
    return { el: el, label: labelEl };
  }

  function paintButton(button, color) {
    button?.el?.setAttribute('material', 'color', color);
  }

  function buildSourceRow(index) {
    var y = PANEL.rowsTopY - index * PANEL.rowGap;
    var row = panelButton('', 0, y, 5.7, function () {
      // While the row asks "Delete this chat?", only Yes / No answer it.
      if (refs.pageSources?.[index]?.id === state.confirmDeleteId) { return; }
      openSourceAt(index);
    }, '#1e293b', 4.4);
    row.label.setAttribute('visible', 'false');
    row.title = text('', '-2.7 0 0.02', 4.2, '#f1f5f9', 'left', 52);
    row.time = text('', '2.7 0 0.02', 1.6, '#94a3b8', 'right', 20);
    row.badge = entity('a-entity', { position: '1.55 0 0.02', visible: 'false' });
    row.badge.appendChild(entity('a-plane', { width: 0.5, height: 0.2, material: 'color: #be123c; shader: flat' }));
    row.badge.appendChild(text('LIVE', '0 0 0.01', 1.2, '#ffffff', 'center', 12));
    row.el.appendChild(row.title);
    row.el.appendChild(row.time);
    row.el.appendChild(row.badge);
    // #1139: Delete on an ended Claude Code chat (same slot as LIVE, which never shows with it), then Yes / No.
    row.deleteButton = rowButton('Delete', 1.45, 0.78, function () { askDeleteSourceAt(index); }, '#7f1d1d');
    row.confirmYes = rowButton('Yes', 1.3, 0.62, function () {
      var source = refs.pageSources?.[index];
      if (source && source.id === state.confirmDeleteId) { deleteSource(source.id); }
    }, '#b91c1c');
    row.confirmNo = rowButton('No', 2.1, 0.62, cancelDeleteSource, BUTTON_IDLE);
    [row.deleteButton, row.confirmYes, row.confirmNo].forEach(function (button) {
      showRowButton(button, false);
      row.el.appendChild(button.el);
    });
    return row;
  }

  /** A button inside a session row: a little lower than the row, in front of it, same glyph size as every button. */
  function rowButton(label, x, width, onClick, color) {
    var button = panelButton(label, x, 0, width, onClick, color, width * 1.6);
    button.el.setAttribute('height', 0.3);
    button.el.setAttribute('position', x + ' 0 0.03');
    return button;
  }

  /**
   * Shows or hides a row button. A-Frame's pointer rays hit hidden entities
   * too, so a hidden one also leaves the raycaster's class: a click on the
   * row there opens the session, it never reaches a hidden Yes.
   */
  function showRowButton(button, shown) {
    setNodeVisible(button.el, shown);
    if (shown) { button.el.classList?.add(RAYCAST_CLASS); } else { button.el.classList?.remove(RAYCAST_CLASS); }
  }

  function buildMetricCells(panel) {
    refs.metricCells = [];
    for (var i = 0; i < 10; i += 1) {
      var column = i % 2;
      var x = column ? 0.15 : PANEL.left;
      var y = PANEL.metricsTopY - Math.floor(i / 2) * PANEL.metricsGap;
      var label = text('', x + ' ' + y + ' 0.02', 2.9, '#94a3b8', 'left', 44);
      var value = text('', (x + 2.75) + ' ' + y + ' 0.02', 1.4, '#f8fafc', 'right', 18);
      panel.appendChild(label);
      panel.appendChild(value);
      refs.metricCells.push({ label: label, value: value });
    }
  }

  function buildTransport(panel) {
    var y = PANEL.transportY;
    refs.transport = {
      prevTurn: panelButton('Prev turn', -2.32, y, 1.08, function () { playbackByPerson('previousTurn'); }),
      back: panelButton('Back', -1.16, y, 1.08, function () { playbackByPerson('stepBack'); }),
      play: panelButton('Play', 0, y, 1.08, function () { playbackByPerson('toggle'); }, BUTTON_ACTIVE),
      next: panelButton('Next', 1.16, y, 1.08, function () { playbackByPerson('stepForward'); }),
      nextTurn: panelButton('Next turn', 2.32, y, 1.08, function () { playbackByPerson('nextTurn'); })
    };
    Object.keys(refs.transport).forEach(function (key) { panel.appendChild(refs.transport[key].el); });
    panel.appendChild(text('Speed', PANEL.left + ' ' + PANEL.speedY + ' 0.02', 1.4, '#94a3b8', 'left', 16));
    // Pace = timing x multiplier: the Real time switch, then the multiplier.
    refs.realTime = panelButton('Real time', -1.76, PANEL.speedY, 0.86, function () {
      playbackByPerson('setRealTime', !state.playback.getState().realTime);
    });
    panel.appendChild(refs.realTime.el);
    refs.speeds = SPEED_PRESETS.map(function (speed, order) {
      var button = panelButton(speed + 'x', -0.95 + order * 0.64, PANEL.speedY, 0.58, function () { playbackByPerson('setSpeed', speed); });
      button.speed = speed;
      panel.appendChild(button.el);
      return button;
    });
    refs.follow = panelButton('Follow live', 2.12, PANEL.speedY, 1.6, function () {
      playbackByPerson('setFollowLive', !state.playback.getState().followLive);
    });
    panel.appendChild(refs.follow.el);
  }

  /** #1113: Code Forecast paused (analysis-mode runtime's switch): no forecast weather in Agent Flow. */
  function forecastPaused() {
    return root.CodeXRAnalysisModeRuntime?.isModePaused?.('forecast') === true;
  }

  function buildToggles(panel) {
    // Forecast (#633): Code Forecast's weather over the city, when the server has a forecast.
    // #1113: while Code Forecast is paused the switch is not offered at all.
    var defs = [['trail', 'Trail'], ['heat', 'Heat'], ['blast', 'Blast radius'], ['rings', 'Turn rings'], ['seeThrough', 'See-through'], ['forecast', 'Forecast']]
      .filter(function (def) { return def[0] !== 'forecast' || !forecastPaused(); });
    refs.toggleButtons = defs.map(function (def, order) {
      var button = panelButton(def[1], -2.4 + order * 0.96, PANEL.togglesY, 0.92, function () { setToggleByPerson(def[0], !state.toggles[def[0]]); });
      button.key = def[0];
      panel.appendChild(button.el);
      return button;
    });
  }

  var AGENT_CHIPS = 4;

  /** The Agents legend: one chip per worker, its colour and its step count. */
  function buildAgentChips(panel) {
    panel.appendChild(text('Agents', PANEL.left + ' ' + PANEL.agentsY + ' 0.02', 1.4, '#94a3b8', 'left', 16));
    refs.agentChips = [];
    for (var i = 0; i < AGENT_CHIPS; i += 1) {
      var x = -1.6 + i * 1.22;
      var chip = entity('a-entity', { position: x + ' ' + PANEL.agentsY + ' 0.02' });
      var swatch = entity('a-plane', { position: '-0.5 0 0', width: 0.14, height: 0.14, material: 'color: #334155; shader: flat' });
      var label = text('', '-0.4 0 0.001', 1.75, '#e2e8f0', 'left', 26);
      chip.appendChild(swatch);
      chip.appendChild(label);
      panel.appendChild(chip);
      refs.agentChips.push({ el: chip, swatch: swatch, label: label });
    }
    refs.agentsMore = text('', (-1.6 + AGENT_CHIPS * 1.22 - 0.5) + ' ' + PANEL.agentsY + ' 0.02', 1.2, '#94a3b8', 'left', 12);
    panel.appendChild(refs.agentsMore);
  }

  function agentChipModel() {
    if (!view) { return []; }
    var workers = view.workerInfo || [];
    return view.timeline.actors.map(function (lane) {
      return {
        color: lane.color,
        text: compact(lane.label, 13) + ' ' + lane.steps.length,
        active: !!workers[lane.index]?.active
      };
    });
  }

  function renderAgentChips() {
    var chips = agentChipModel();
    refs.agentChips.forEach(function (chip, index) {
      var model = chips[index];
      setNodeVisible(chip.el, !!model);
      if (!model) { return; }
      chip.swatch.setAttribute('material', 'color', model.color);
      setText(chip.label, model.text, model.active ? '#ffffff' : '#94a3b8');
    });
    setText(refs.agentsMore, chips.length > AGENT_CHIPS ? '+' + (chips.length - AGENT_CHIPS) : '');
  }

  function buildPanelContent() {
    // Every label of the panel in one draw call (#473).
    var panel = entity('a-entity', { position: '0 ' + CONTENT_LIFT + ' 0.04', 'codexr-text-batch': '' });
    panel.appendChild(text('Agent sessions', PANEL.left + ' ' + PANEL.sectionY + ' 0.02', 2.6, '#a7f3d0', 'left', 30));
    refs.refreshButton = panelButton('Refresh', 1.55, PANEL.sectionY, 1.2, requestSources);
    refs.closeButton = panelButton('Close', 2.5, PANEL.sectionY, 0.62, closeSession, '#7f1d1d');
    // The Director camera (#620): desktop only, also on the C key.
    refs.directorButton = panelButton('Director (C)', 0.2, PANEL.sectionY, 1.3, toggleDirector);
    panel.appendChild(refs.directorButton.el);
    panel.appendChild(refs.refreshButton.el);
    panel.appendChild(refs.closeButton.el);
    refs.sourceRows = [];
    for (var i = 0; i < SOURCE_PAGE_SIZE; i += 1) {
      refs.sourceRows.push(buildSourceRow(i));
      panel.appendChild(refs.sourceRows[i].el);
    }
    refs.sourcesEmpty = text('', '0 ' + (PANEL.rowsTopY - PANEL.rowGap) + ' 0.02', 5.4, '#94a3b8', 'center', 60);
    panel.appendChild(refs.sourcesEmpty);
    refs.pagePrev = panelButton('<', -0.75, PANEL.pagerY, 0.5, function () { state.sourcePage -= 1; renderPanel(); });
    refs.pageNext = panelButton('>', 0.75, PANEL.pagerY, 0.5, function () { state.sourcePage += 1; renderPanel(); });
    refs.pageText = text('', '0 ' + PANEL.pagerY + ' 0.02', 1.2, '#cbd5e1', 'center', 12);
    panel.appendChild(refs.pagePrev.el);
    panel.appendChild(refs.pageNext.el);
    panel.appendChild(refs.pageText);
    buildMetricsExportButton(panel); // #1129, metricsExport.js
    panel.appendChild(entity('a-plane', {
      position: '0 ' + (PANEL.stepY + 0.27) + ' 0.015', width: 5.8, height: 0.012,
      material: 'color: ' + ACCENT + '; opacity: 0.6; transparent: true; shader: flat'
    }));
    refs.panelStep = text('', PANEL.left + ' ' + PANEL.stepY + ' 0.02', 5.7, '#f8fafc', 'left', 50);
    panel.appendChild(refs.panelStep);
    refs.panelForecast = text('', PANEL.left + ' ' + PANEL.forecastY + ' 0.02', 5.7, '#cbd5e1', 'left', 68);
    panel.appendChild(refs.panelForecast);
    buildTransport(panel);
    buildToggles(panel);
    buildAgentChips(panel);
    buildMetricCells(panel);
    buildTurnBlock(panel);
    refs.panelStatus = text('', PANEL.left + ' ' + PANEL.statusY + ' 0.02', 5.7, '#fde68a', 'left', 58);
    panel.appendChild(refs.panelStatus);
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
      title: 'Agent flow',
      headerButton: false,
      panelHeight: PANEL.height,
      content: refs.panel,
      onShow: function () {
        if (!state.sources.length && !state.sourcesRequested) { requestSources(); }
        renderPanel();
      }
    }) || null;
    renderPanel();
    return true;
  }

  function sourceRowTitle(source) {
    // Shorter beside a Delete button, so the two never overlap.
    return compact((source.agent || 'Agent') + '  -  ' + (source.label || source.id), canDeleteSource(source) ? 42 : 48);
  }

  function renderSources() {
    var page = sourcesPage(state.sources, state.sourcePage, SOURCE_PAGE_SIZE);
    state.sourcePage = page.page;
    refs.pageSources = page.items;
    refs.sourceRows.forEach(function (row, index) {
      var source = page.items[index];
      setNodeVisible(row.el, !!source);
      if (!source) {
        [row.deleteButton, row.confirmYes, row.confirmNo].forEach(function (button) { showRowButton(button, false); });
        return;
      }
      var deletable = canDeleteSource(source);
      var confirming = deletable && source.id === state.confirmDeleteId;
      setText(row.title, confirming ? 'Delete this chat from disk?' : sourceRowTitle(source), confirming ? '#fecaca' : '#f1f5f9');
      setText(row.time, confirming ? '' : relativeTime(source.updatedAt, Date.now()));
      setNodeVisible(row.badge, !!source.live);
      showRowButton(row.deleteButton, deletable && !confirming);
      showRowButton(row.confirmYes, confirming);
      showRowButton(row.confirmNo, confirming);
      paintButton(row, confirming ? '#450a0a' : source.id === state.activeSourceId ? '#065f46' : '#1e293b');
    });
    setText(refs.sourcesEmpty, page.total ? '' : (state.sourcesRequested ? 'No agent sessions found for this folder yet.' : 'Press Refresh to list agent sessions.'));
    setText(refs.pageText, page.pages > 1 ? (page.page + 1) + ' / ' + page.pages : '');
    setNodeVisible(refs.pagePrev.el, page.pages > 1);
    setNodeVisible(refs.pageNext.el, page.pages > 1);
  }

  function renderTransport() {
    var playback = state.playback?.getState() || { playing: false, speed: 1, realTime: true, followLive: true, count: 0 };
    var enabled = !!view && playback.count > 0;
    setText(refs.transport.play.label, playback.playing ? 'Pause' : 'Play');
    Object.keys(refs.transport).forEach(function (key) {
      paintButton(refs.transport[key], !enabled ? BUTTON_DISABLED : (key === 'play' ? BUTTON_ACTIVE : BUTTON_IDLE));
    });
    refs.speeds.forEach(function (button) {
      paintButton(button, button.speed === playback.speed ? BUTTON_ACTIVE : BUTTON_IDLE);
    });
    paintButton(refs.realTime, playback.realTime ? BUTTON_ACTIVE : BUTTON_IDLE);
    paintButton(refs.follow, playback.followLive ? BUTTON_ACTIVE : BUTTON_IDLE);
    var forecastReady = view?.forecastWeather?.forecast?.status === 'ready';
    refs.toggleButtons.forEach(function (button) {
      // Without a forecast the switch has nothing to show: drawn disabled, it still remembers the choice.
      var idle = button.key === 'forecast' && !forecastReady ? BUTTON_DISABLED : BUTTON_IDLE;
      paintButton(button, state.toggles[button.key] && (button.key !== 'forecast' || forecastReady) ? BUTTON_ACTIVE : idle);
    });
    paintButton(refs.directorButton, director.enabled ? BUTTON_ACTIVE : BUTTON_IDLE);
  }

  /** The last finished turn, in two lines, and a button for its card (#1127). */
  function buildTurnBlock(panel) {
    panel.appendChild(entity('a-plane', {
      position: '0 ' + (PANEL.summaryY + 0.24) + ' 0.015', width: 5.8, height: 0.012,
      material: 'color: ' + ACCENT + '; opacity: 0.6; transparent: true; shader: flat'
    }));
    panel.appendChild(text('Last turn', PANEL.left + ' ' + PANEL.summaryY + ' 0.02', 1.6, '#94a3b8', 'left', 18));
    refs.turnCardButton = panelButton('Turn card', 2.2, PANEL.summaryY, 1.3, function () {
      if (view && refs.turnBlockTurn >= 0) { toggleTurnSummaryByPerson(view, refs.turnBlockTurn); }
    });
    panel.appendChild(refs.turnCardButton.el);
    refs.turnHead = text('', PANEL.left + ' ' + PANEL.summaryHeadY + ' 0.02', 5.7, '#f1f5f9', 'left', 70);
    refs.turnTests = text('', PANEL.left + ' ' + PANEL.summaryTestsY + ' 0.02', 5.7, '#cbd5e1', 'left', 70);
    panel.appendChild(refs.turnHead);
    panel.appendChild(refs.turnTests);
  }

  function renderTurnBlock() {
    if (!refs.turnHead) { return; }
    var block = view ? turnSummaryPanelLines(view.dataset, view.timeline, view.cityState ? view.cityState.stepIndex : -1) : null;
    refs.turnBlockTurn = block ? block.turn : -1;
    setText(refs.turnHead, block ? block.head : (view ? 'No turn finished at this step yet' : ''), block ? '#f1f5f9' : '#94a3b8');
    setText(refs.turnTests, block ? block.tests : '', block ? block.color : '#cbd5e1');
    setNodeVisible(refs.turnCardButton.el, !!block);
    paintButton(refs.turnCardButton, block && view?.turnSummary?.turn === block.turn ? BUTTON_ACTIVE : BUTTON_IDLE);
  }

  function renderPanel() {
    if (!refs.panel) { return; }
    renderSources();
    renderTransport();
    renderAgentChips();
    var metrics = state.dataset ? metricsModel(state.dataset) : [];
    refs.metricCells.forEach(function (cell, index) {
      setText(cell.label, metrics[index]?.label || '');
      setText(cell.value, metrics[index]?.value || '');
    });
    var stepText = view ? stepLine(view.timeline, view.cityState ? view.cityState.stepIndex : -1) : 'No session open';
    setText(refs.panelStep, stepText);
    renderForecastLine();
    renderTurnBlock();
    setNodeVisible(refs.closeButton.el, !!state.entity?.sourceId || !!state.dataset);
    setStatus(state.status, state.statusError);
    renderDirectorControls(true);
    // #1128: the Share group (record a video, export / open a replay), replayShare.js.
    renderShareControls(false);
  }

  /** The forecast line under the step (#633): amber once the turn wrote into a storm file. */
  function renderForecastLine() {
    if (!refs.panelForecast) { return; }
    var weather = view?.forecastWeather;
    var line = weather ? forecastPanelLine(weather.forecast, weather.summary) : '';
    setText(refs.panelForecast, compact(line, 68), weather?.summary?.written ? '#fcd34d' : '#cbd5e1');
  }

  function setToggle(key, enabled) {
    if (!Object.prototype.hasOwnProperty.call(state.toggles, key)) { return; }
    state.toggles[key] = !!enabled;
    refreshStatic();
    renderPanel();
  }
