// == xrChartMappingUiRuntime.js | panelUi (assembled per manifest.json; see COMPONENTS.md) ==
  /**
   * Run `callback` as soon as the controller panel exists — immediately when
   * it is already built, otherwise queued until buildUi() completes. This is
   * the supported way for feature runtimes to time their registerPanelView
   * call: polling with capped retries silently loses views on slow scenes.
   */
  function whenPanelReady(callback) {
    if (typeof callback !== 'function') {
      return false;
    }
    if (refs.panel && refs.panelContent) {
      callback();
      return true;
    }
    PANEL_READY_CALLBACKS.push(callback);
    return true;
  }

  function flushPanelReadyCallbacks() {
    while (PANEL_READY_CALLBACKS.length) {
      var callback = PANEL_READY_CALLBACKS.shift();
      try {
        callback();
      } catch (error) {
        console.warn('[CodeXR][MappingUI] panel-ready callback failed:', error);
      }
    }
  }

  function registerPanelView(options) {
    if (!refs.panel || !refs.panelContent) {
      return null;
    }
    if (!options || !options.id || !options.content) {
      return function () {};
    }
    var viewId = String(options.id);
    var existing = state.panelViews[viewId];
    if (existing) {
      state.panelViewObservers[viewId]?.disconnect?.();
      delete state.panelViewObservers[viewId];
      existing.button?.remove();
      existing.content?.remove();
    }

    var content = options.content;
    content.setAttribute('visible', false);
    setEntityInteractionEnabled(content, false);
    refs.panelContent.appendChild(content);
    var observer = null;
    if (typeof root.MutationObserver === 'function') {
      observer = new root.MutationObserver(function () {
        syncPanelViewInteraction(viewId);
      });
      observer.observe(content, { childList: true, subtree: true });
      state.panelViewObservers[viewId] = observer;
    }
    // A header button used to be a single uppercase letter on a square plate,
    // which said nothing about where it led. A view can now ask for a wider
    // plate and carry a real word; the square stays the default so nothing
    // else has to change.
    var buttonWidth = Math.max(HEADER_BUTTON_MIN_WIDTH, Number(options.buttonWidth) || HEADER_BUTTON_MIN_WIDTH);
    var button = null;
    if (options.headerButton === true) {
      button = createEntity('a-plane', {
        id: 'codexrMappingUiView-' + viewId,
        class: 'babiaxraycasterclass codexr-mapping-ui-view-toggle',
        'data-codexr-interactive': 'true',
        width: buttonWidth,
        height: HEADER_BUTTON_HEIGHT
      });
      refs.panel.appendChild(button);
    }

    state.panelViews[viewId] = {
      id: viewId,
      title: String(options.title || viewId),
      buttonLabel: String(options.buttonLabel || options.title || viewId).slice(0, HEADER_BUTTON_MAX_LABEL),
      buttonWidth: buttonWidth,
      // Declared colour wins over the active/idle default, so a view can make
      // its button mean something (the analysis selector paints it with the
      // colour of the analysis you are in).
      buttonColor: options.buttonColor ? String(options.buttonColor) : '',
      panelHeight: Math.max(2.45, Number(options.panelHeight) || 2.45),
      content: content,
      button: button,
      onShow: typeof options.onShow === 'function' ? options.onShow : null,
      onHide: typeof options.onHide === 'function' ? options.onHide : null,
      onToggleActive: typeof options.onToggleActive === 'function'
        ? options.onToggleActive
        : null
    };
    button?.addEventListener('click', function () {
      root.console?.log?.('[CodeXR.Debug]: Mapping panel header button clicked', {
        viewId: viewId,
        activePanelView: state.activePanelView
      });
      if (state.activePanelView === viewId && state.panelViews[viewId]?.onToggleActive) {
        state.panelViews[viewId].onToggleActive();
        return;
      }
      showPanelView(viewId);
    });
    applyPanelHeight(state.activePanelView === 'mapping'
      ? state.mappingPanelHeight
      : state.panelViews[state.activePanelView]?.panelHeight);
    syncPanelViewButtons();

    return function () {
      var view = state.panelViews[viewId];
      if (!view) {
        return;
      }
      if (state.activePanelView === viewId) {
        showPanelView('mapping');
      }
      state.panelViewObservers[viewId]?.disconnect?.();
      delete state.panelViewObservers[viewId];
      view.button?.remove();
      view.content?.remove();
      delete state.panelViews[viewId];
      applyPanelHeight(state.mappingPanelHeight);
    };
  }

  function setPanelViewTitle(viewId, title) {
    var view = state.panelViews[String(viewId || '')];
    if (!view) {
      return false;
    }
    view.title = String(title || view.title);
    if (state.activePanelView === view.id && refs.panelTitle) {
      setPanelTitleText(view.title);
    }
    return true;
  }

  function setPanelViewHeight(viewId, panelHeight) {
    var view = state.panelViews[String(viewId || '')];
    if (!view) {
      return false;
    }
    view.panelHeight = Math.max(2.45, Number(panelHeight) || view.panelHeight);
    if (state.activePanelView === view.id) {
      applyPanelHeight(view.panelHeight);
    }
    return true;
  }

  // What each kind of dimension accepts: numbers, whole counts (boats
  // windows: one window per unit) or values from 0 to 1 (boats glow).
  var DIMENSION_TYPE_SUFFIX = { numeric: ' [N]', count: ' [count]', ratio: ' [0-1]' };

  /** One tab per thing the person can choose: the chart, then each dimension the chart draws. */
  function getMappingTabs(config) {
    var tabs = [];
    var charts = Array.isArray(config.availableCharts) ? config.availableCharts : [];
    if (charts.length) {
      var activeChartId = getActiveChartId(config);
      var activeChart = charts.find(function (chart) { return chart.id === activeChartId; });
      tabs.push({
        id: CHART_TAB,
        label: 'Chart',
        value: activeChart ? compactLabel(activeChart.name || activeChart.id) : '',
        options: charts.map(function (chart) { return chart.id; })
      });
    }
    (Array.isArray(config.dimensions) ? config.dimensions : []).forEach(function (dimension) {
      if (!dimension || dimension.hidden || !Array.isArray(dimension.fields) || !dimension.fields.length) {
        return;
      }
      tabs.push({
        id: dimension.id,
        label: dimension.label || dimension.id,
        heading: (dimension.label || dimension.id) + (DIMENSION_TYPE_SUFFIX[dimension.dataType] || ''),
        value: compactLabel(state.selectedByDimension[dimension.id]),
        options: dimension.fields
      });
    });
    return tabs;
  }

  function getOpenMappingTab(tabs) {
    return tabs.find(function (tab) { return tab.id === state.mappingTab; })
      || tabs.find(function (tab) { return tab.id !== CHART_TAB; })
      || tabs[0]
      || null;
  }

  /** Opens a tab of the mapping view on this page: what is chosen is shared, where somebody looks is not. */
  function openMappingTab(tabId) {
    var config = getConfig();
    if (!config || !getMappingTabs(config).some(function (tab) { return tab.id === tabId; })) {
      return false;
    }
    state.mappingTab = tabId;
    renderRows(config);
    return true;
  }

  function buildPlate(attributes, label, onClick) {
    var plate = createEntity('a-plane', Object.assign({ 'data-codexr-interactive': 'true' }, attributes));
    plate.appendChild(createEntity('a-text', {
      value: label.value,
      align: 'center',
      color: label.color || '#ffffff',
      width: attributes.width * OPTION_LABEL_TEXT_RATIO,
      'wrap-count': getOptionLabelWrapCount(attributes.width),
      position: '0 0 0.01'
    }));
    plate.addEventListener('click', onClick);
    return plate;
  }

  function renderTabs(tabs, open) {
    clearEntity(refs.tabsRoot);
    var cols = PANEL_LAYOUT.tabColumns;
    var width = getGridButtonWidth(cols);
    tabs.forEach(function (tab, index) {
      var isOpen = tab === open;
      var plate = createEntity('a-plane', {
        class: 'babiaxraycasterclass codexr-mapping-ui-tab',
        'data-codexr-interactive': 'true',
        'data-codexr-mapping-tab': tab.id,
        color: isOpen ? '#0e7490' : '#16233b',
        width: width,
        height: PANEL_LAYOUT.tabHeight,
        opacity: 0.98,
        position: getGridButtonX(index % cols, width) + ' ' + (-Math.floor(index / cols) * PANEL_LAYOUT.tabGap) + ' 0.01'
      });
      [
        { value: tab.label, align: 'left', color: isOpen ? '#ffffff' : '#8fb8d8', x: 0.1 - width * 0.5 },
        { value: tab.value, align: 'right', color: '#ffffff', x: width * 0.5 - 0.1 }
      ].forEach(function (part) {
        plate.appendChild(createEntity('a-text', {
          value: part.value,
          align: part.align,
          color: part.color,
          width: 3,
          'wrap-count': 38,
          position: part.x + ' 0 0.01'
        }));
      });
      plate.addEventListener('click', function () {
        openMappingTab(tab.id);
      });
      refs.tabsRoot.appendChild(plate);
    });
  }

  function buildChartOption(config, chart, plate) {
    var active = chart.id === getActiveChartId(config);
    return buildPlate(Object.assign(plate, {
      class: 'babiaxraycasterclass codexr-mapping-ui-chart-option',
      'data-codexr-chart-id': chart.id,
      color: active ? '#be123c' : '#0f3a5f',
      opacity: active ? 0.98 : 0.9
    }), { value: compactLabel(chart.name || chart.id) }, function () {
      selectChartByPerson(chart.id);
    });
  }

  function buildFieldOption(config, dimensionId, fieldName, plate) {
    var isActive = state.selectedByDimension[dimensionId] === fieldName;
    var invalidReason = getInvalidOptionReason(dimensionId, fieldName);
    var isDisabled = !!invalidReason && !isActive;
    return buildPlate(Object.assign(plate, {
      class: 'babiaxraycasterclass codexr-mapping-ui-option',
      'data-codexr-field': fieldName,
      color: isActive ? '#be123c' : (isDisabled ? '#334155' : '#1e3a5f'),
      opacity: isActive ? 0.98 : (isDisabled ? 0.55 : 0.92)
    }), { value: compactLabel(fieldName), color: isDisabled ? '#cbd5e1' : '#ffffff' }, function () {
      if (isDisabled) {
        setStatusMessage(invalidReason, 'error', 4000);
        return;
      }
      if (selectFieldByPerson(config, dimensionId, fieldName)) {
        renderRows(config);
      }
    });
  }

  function getOptionRows(tab) {
    return Math.ceil(tab.options.length / pickColumns(tab.options.length));
  }

  /**
   * The mapping view: a tab for the chart and for each dimension, always with
   * its current value, and the options of the open one. Every dimension used
   * to list its fields under the previous one, up to 2.3 m for the city. The
   * height is that of the longest tab, so it does not change between tabs.
   */
  function renderRows(config) {
    if (!refs.rowsRoot || !refs.tabsRoot) {
      return;
    }

    var tabs = getMappingTabs(config);
    var open = getOpenMappingTab(tabs);
    renderTabs(tabs, open);
    clearEntity(refs.rowsRoot);
    var optionRows = Math.max.apply(null, [1].concat(tabs.map(getOptionRows)));

    if (open) {
      refs.rowsRoot.appendChild(createEntity('a-text', {
        value: open.heading || open.label,
        align: 'left',
        color: '#cde7ff',
        width: PANEL_LAYOUT.labelWidth,
        position: PANEL_LAYOUT.left + ' -0.05 0.02'
      }));
      var cols = pickColumns(open.options.length);
      var buttonWidth = getGridButtonWidth(cols);
      // A short list spreads over the room the longest one needs: bigger targets.
      var rowGap = Math.min(PANEL_LAYOUT.maxRowGap, optionRows * PANEL_LAYOUT.rowGap / getOptionRows(open));
      open.options.forEach(function (option, index) {
        var y = -PANEL_LAYOUT.labelToButtonsGap - rowGap * (0.18 + Math.floor(index / cols));
        var plate = {
          width: buttonWidth,
          height: rowGap - 0.05,
          position: getGridButtonX(index % cols, buttonWidth) + ' ' + y + ' 0.01'
        };
        refs.rowsRoot.appendChild(open.id === CHART_TAB
          ? buildChartOption(config, config.availableCharts[index], plate)
          : buildFieldOption(config, open.id, option, plate));
      });
    }

    state.mappingTabRows = Math.max(1, Math.ceil(tabs.length / PANEL_LAYOUT.tabColumns));
    state.mappingPanelHeight = getOptionsTop()
      + PANEL_LAYOUT.labelToButtonsGap + optionRows * PANEL_LAYOUT.rowGap + PANEL_LAYOUT.statusHeight;
    syncMappingInteraction();
    if (state.activePanelView === 'mapping') {
      syncMappingCompanion();
    }
    if (refs.statusText) {
      updateStatusText();
    }
  }

  /** From the top edge of the panel to the heading of the open tab. */
  function getOptionsTop() {
    return PANEL_LAYOUT.tabsTop + state.mappingTabRows * PANEL_LAYOUT.tabGap + PANEL_LAYOUT.tabsToOptionsGap;
  }

  // `options.applyToEntities: false` switches the SELECTOR only (profile,
  // dimensions, rows) without converting any chart entity: modes whose chart
  // pipeline owns its own entities (project evolution) route the panel here
  // while the resolved entity ids may still point at ANOTHER mode's parked
  // chart — a full switch converted the normal analysis' chart in place.
  // `options.fromRoom`: another person's switch, which their page checks.
  function selectChart(chartId, options) {
    if (state.mappingControlsLocked && !(options && options.forceWhenLocked === true)) {
      setStatusMessage('Playback running - pause to change chart or axes.', 'info', 0);
      return false;
    }
    var requestedEntityApply = !options || options.applyToEntities !== false;
    // Project Evolution owns the identity of its chart. The selector updates
    // its profile and emits the normal confirmation event; the mode runtime
    // then replaces exactly one chart node without temporarily converting the
    // old one in place.
    var delegatedEntityApply = requestedEntityApply && isDelegatedEntityApply();
    var applyToEntities = requestedEntityApply && !delegatedEntityApply;
    var config = getConfig();
    if (!config || !chartId || chartId === getActiveChartId(config)) {
      return false;
    }
    var chart = (config.availableCharts || []).find(function (candidate) {
      return candidate && candidate.id === chartId;
    });
    if (!chart || !COMPONENT_BY_CHART[chartId]) {
      setStatusMessage('This chart is not available in the current XR scene.', 'error', 4200);
      return false;
    }

    saveActiveMappingProfile();
    var previousChartId = getActiveChartId(config);
    var previousDimensions = config.dimensions;
    var nextDimensions = getDimensionsForChart(config, chartId);
    var profileKey = getMappingProfileKey(state.activeMappingContextId, chartId);
    var nextSnapshot = state.mappingProfiles[profileKey] || {
      visible: state.visible,
      selectedByDimension: getDefaultMappingForChart(config, chartId),
      lastKnownGoodMapping: getDefaultMappingForChart(config, chartId),
      invalidOptionsByDimension: {}
    };

    if (!nextDimensions.length) {
      setStatusMessage('This chart has no compatible fields for the current analysis data.', 'error', 4200);
      return false;
    }

    if (applyToEntities) {
      var wanted = nextSnapshot.lastKnownGoodMapping || nextSnapshot.selectedByDimension;
      var drawable = getDrawableMapping(config, chartId, wanted);
      if (!drawable) {
        setStatusMessage('Nothing here has a value above zero to size "' + (chart.name || chartId) + '": the chart would be empty.', 'info', 4800);
        return false;
      }
      if (drawable !== wanted) {
        nextSnapshot = Object.assign({}, nextSnapshot, {
          selectedByDimension: drawable,
          lastKnownGoodMapping: cloneMapping(drawable)
        });
      }
    }

    if (applyToEntities && !applyChartTypeToEntities(config, chartId, nextSnapshot.lastKnownGoodMapping || nextSnapshot.selectedByDimension)) {
      config.dimensions = previousDimensions;
      state.activeChartId = previousChartId;
      setStatusMessage('Code-XR could not switch chart; the previous chart was kept.', 'error', 4800);
      return false;
    }

    state.activeChartId = chartId;
    config.chartId = chartId;
    config.dimensions = nextDimensions;
    applyMappingRuntimeState(config, nextSnapshot, 'mapping-ui-chart-switch-' + chartId, { applyToEntities: applyToEntities });
    renderRows(config);
    if (requestedEntityApply) {
      if (applyToEntities) {
        requestChartContainmentRenormalize('mapping-ui-chart-switch');
        scheduleContainmentValidationBursts('mapping-ui-chart-switch');
      }
      setStatusMessage('Chart changed to ' + (chart.name || chartId) + '.', 'info', 2600);
      notifyMappingConfirmed(state.lastKnownGoodMapping);
      // Reverts by itself if the new chart turns out geometrically invalid,
      // instead of leaving a broken chart under a success message.
      if (applyToEntities && !options?.fromRoom) {
        scheduleChartSwitchValidation(config, chartId, previousChartId);
      }
    }
    return true;
  }

  /** The person picked another chart: everyone's changes. */
  function selectChartByPerson(chartId) {
    var changed = selectChart(chartId);
    if (changed) {
      shareChart();
    }
    return changed;
  }

  function buildUi(config) {
    var scene = getDoc().querySelector(config.sceneSelector || '#scene');
    if (!scene) {
      return;
    }

    var existingPanel = getDoc().getElementById(config.panelId || 'codexrMappingUiPanel');
    var existingToggle = getDoc().getElementById(config.toggleId || 'codexrMappingUiToggle');
    if (existingPanel) {
      existingPanel.remove();
    }
    if (existingToggle) {
      existingToggle.remove();
    }

    refs.panel = createEntity('a-entity', {
      id: config.panelId || 'codexrMappingUiPanel',
      position: config.panelPosition || '8 2 -8',
      rotation: config.panelRotation || '0 -70 0',
      scale: (config.panelScale || 0.2) + ' ' + (config.panelScale || 0.2) + ' ' + (config.panelScale || 0.2),
      class: 'codexr-mapping-ui-panel',
      visible: true
    });

    if (config.hideOnEnterAr === true) {
      refs.panel.setAttribute('hide-on-enter-ar', '');
    } else {
      refs.panel.removeAttribute('hide-on-enter-ar');
    }

    refs.panelContent = createEntity('a-entity', {
      position: '0 0 0',
      visible: state.visible !== false
    });

    refs.panelBackground = createEntity('a-plane', {
      color: '#0A1628',
      width: 6.2,
      height: 2.2,
      position: '0 0 0'
    });

    refs.panelBorder = createEntity('a-box', {
      color: '#22d3ee',
      opacity: 0.5,
      width: 6.25,
      height: 2.25,
      depth: 0.01,
      position: '0 0 -0.01'
    });

    refs.panelTitleBackdrop = createEntity('a-plane', {
      color: '#0b4f6c',
      opacity: 0.96,
      width: 2.7,
      height: 0.34,
      position: '0 1.32 0.02'
    });

    refs.panelTitle = createEntity('a-text', {
      value: 'Code-XR Field Mapping',
      align: 'center',
      color: '#eaf4ff',
      width: TITLE_TEXT_WIDTH,
      'wrap-count': TITLE_WRAP_COUNT,
      position: '0 1.32 0.03'
    });
    // The font arrives after the panel is built: measure the title again
    // with its real glyphs.
    refs.panelTitle.addEventListener?.('textfontset', fitPanelTitle);

    refs.rowsRoot = createEntity('a-entity', {
      position: '-0.05 -0.18 0.02'
    });

    refs.tabsRoot = createEntity('a-entity', {
      position: '-0.05 0.9 0.02'
    });

    refs.statusText = createEntity('a-text', {
      value: '',
      align: 'left',
      color: '#fde68a',
      width: 5.6,
      position: '-2.85 -0.86 0.03',
      visible: false,
      'wrap-count': 64,
      baseline: 'top'
    });

    refs.panelContent.appendChild(refs.panelBackground);
    refs.panelContent.appendChild(refs.panelBorder);
    refs.panelContent.appendChild(refs.panelTitleBackdrop);
    refs.panelContent.appendChild(refs.panelTitle);
    refs.panelContent.appendChild(refs.tabsRoot);
    refs.panelContent.appendChild(refs.rowsRoot);
    refs.panelContent.appendChild(refs.statusText);
    refs.panelContent.appendChild(buildScopeBadge());
    refs.panel.appendChild(refs.panelContent);

    refs.toggle = createEntity('a-plane', {
      id: config.toggleId || 'codexrMappingUiToggle',
      class: 'babiaxraycasterclass codexr-mapping-ui-toggle',
      width: 0.34,
      height: 0.34,
      position: '2.95 1.26 0.04'
    });

    refs.toggle.addEventListener('click', function () {
      setVisible(config, !state.visible);
    });

    refs.panel.appendChild(refs.toggle);
    scene.appendChild(refs.panel);
    state.activeCornerId = null;
    applyPanelDockScale();
    syncToggleLabel(config);
    setVisible(config, state.visible);
    updateStatusText();
    renderRows(config);

    if (config.adaptiveCorner) {
      applyAdaptivePlacement(config);
      ensureAdaptivePlacementLoop();
    }

    // The panel is now usable: let every queued feature runtime register its
    // view (analysis selector, dependencies, historical, evolution, ...).
    flushPanelReadyCallbacks();
  }
