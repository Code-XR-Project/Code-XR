// == agentFlowRuntime.js | cityPanel (assembled per manifest.json; see COMPONENTS.md) ==
  // The panel "City data" (#1573), attached to the controller on the side away
  // from the table: what the area, the height and the colour of the city are,
  // and what else they can be. One dimension is open at a time, so the panel
  // keeps one size. It opens and closes for each person; what is chosen in it
  // is everybody's.

  var CITY_PANEL = { width: 4.3, height: 5.35, gap: 0.12, rowGap: 0.44, optionGap: 0.42, optionRows: 3 };
  // What the city says of the session whatever is chosen: words for the panel.
  var CITY_FIXED = [
    ['Floors', 'one per function'],
    ['Lit windows', 'where the AI has been'],
    ['Roof edge', 'read, written or created']
  ];
  var cityPanel = { open: false, tab: 'color', outward: 1, drawn: '' };

  function cityPanelText(value, x, y, color, align) { return text(value, x + ' ' + y + ' 0.02', 3.2, color, align || 'left', 40); }

  function buildCityTabs(panel, selection, y) {
    var half = CITY_PANEL.width / 2;
    CITY_DIMENSIONS.forEach(function (dimension, order) {
      var open = dimension.id === cityPanel.tab;
      var rowY = y - order * CITY_PANEL.rowGap;
      var row = panelButton('', 0, rowY, CITY_PANEL.width - 0.3, function () { cityPanel.tab = dimension.id; renderCityPanel(); }, open ? '#0e7490' : '#1e293b');
      row.el.setAttribute('data-codexr-city-dimension', dimension.id);
      panel.appendChild(row.el);
      row.el.appendChild(cityPanelText(dimension.label, 0.3 - half, 0, open ? '#ffffff' : '#94a3b8'));
      row.el.appendChild(cityPanelText(CITY_VARIABLE_LABELS[selection[dimension.id]], half - 0.3, 0, '#ffffff', 'right'));
    });
  }

  function buildCityOptions(panel, selection, y) {
    var dimension = cityDimension(cityPanel.tab);
    var width = (CITY_PANEL.width - 0.3 - 0.08) / 2;
    dimension.options.forEach(function (variable, order) {
      var chosen = selection[dimension.id] === variable;
      var usable = !cityVariableUnavailable(state.dataset, variable);
      var x = (order % 2 ? 0.5 : -0.5) * (width + 0.08);
      var button = panelButton(CITY_VARIABLE_LABELS[variable], x, y - Math.floor(order / 2) * CITY_PANEL.optionGap, width, function () {
        setCityVariableByPerson(dimension.id, variable);
      }, chosen ? BUTTON_ACTIVE : usable ? BUTTON_IDLE : BUTTON_DISABLED);
      button.el.setAttribute('data-codexr-city-variable', variable);
      panel.appendChild(button.el);
    });
  }

  function shortNumber(value) { return value >= 10000 ? Math.round(value / 1000) + 'k' : String(Math.round(value * 10) / 10); }

  /** What the colours on the table mean now: a ramp with its two ends, a colour per language, or the actions of the AI. */
  function buildCityColorKey(panel, y) {
    var half = CITY_PANEL.width / 2 - 0.15;
    var swatch = function (x, width, color) {
      panel.appendChild(entity('a-plane', { position: x + ' ' + y + ' 0.02', width: width, height: 0.16, material: 'color: ' + color + '; shader: flat' }));
    };
    var names = function (items, width) {
      items.forEach(function (item, order) {
        swatch(order * width - half + 0.08, 0.16, item.color);
        panel.appendChild(cityPanelText(compact(item.name, Math.floor((width - 0.24) / 0.085)), order * width - half + 0.22, y, '#cbd5e1'));
      });
    };
    var scale = state.toggles.heat ? null : cityColorScale(state.dataset);
    if (scale?.stops) {
      var step = 2.2 / scale.stops.length;
      scale.stops.forEach(function (color, order) { swatch(order * step - 1.1 + step / 2, step, color); });
      panel.appendChild(cityPanelText(shortNumber(scale.from), -1.2, y, '#cbd5e1', 'right'));
      panel.appendChild(cityPanelText(shortNumber(scale.to) + ' +', 1.2, y, '#cbd5e1'));
      return;
    }
    if (scale?.categories) { names(scale.categories.slice(0, 3), (half * 2) / 3); return; }
    names([{ name: 'read', color: COLORS.read }, { name: 'written', color: COLORS.write }, { name: 'created', color: COLORS.created }], (half * 2) / 3);
  }

  function buildCityPanel() {
    var selection = citySelection(state.dataset, state.city);
    var top = CITY_PANEL.height / 2;
    var panel = entity('a-entity', { 'codexr-text-batch': '', 'data-codexr-role': 'agent-flow city data' });
    panel.appendChild(entity('a-plane', { position: '0 0 -0.01', width: CITY_PANEL.width + 0.05, height: CITY_PANEL.height + 0.05, material: 'color: #22d3ee; opacity: 0.5; transparent: true; shader: flat' }));
    panel.appendChild(entity('a-plane', { width: CITY_PANEL.width, height: CITY_PANEL.height, material: 'color: #0a1628; shader: flat' }));
    var line = top - 0.32;
    panel.appendChild(cityPanelText('City data', 0.15 - CITY_PANEL.width / 2, line, '#a7f3d0'));
    panel.appendChild(panelButton('Reset', 0.72, line, 0.8, resetCityVariablesByPerson).el);
    panel.appendChild(panelButton('Close', 1.6, line, 0.8, toggleCityPanel, '#7f1d1d').el);
    line -= 0.5;
    buildCityTabs(panel, selection, line);
    line -= CITY_DIMENSIONS.length * CITY_PANEL.rowGap + 0.1;
    buildCityOptions(panel, selection, line);
    line -= CITY_PANEL.optionRows * CITY_PANEL.optionGap + 0.08;
    panel.appendChild(cityPanelText('Colors now', 0.15 - CITY_PANEL.width / 2, line, '#94a3b8'));
    line -= 0.28;
    buildCityColorKey(panel, line);
    line -= 0.34;
    CITY_FIXED.forEach(function (words, order) {
      panel.appendChild(cityPanelText(words[0], 0.15 - CITY_PANEL.width / 2, line - order * 0.27, '#94a3b8'));
      panel.appendChild(cityPanelText(words[1], CITY_PANEL.width / 2 - 0.15, line - order * 0.27, '#cbd5e1', 'right'));
    });
    return panel;
  }

  /** Beside the controller, its top at the controller's top. */
  function placeCityPanel() {
    refs.cityPanel?.setAttribute('position', cityPanel.outward * (6.25 / 2 + CITY_PANEL.gap + CITY_PANEL.width / 2)
      + ' ' + (PANEL.height - CITY_PANEL.height) / 2 + ' 0.02');
  }

  /**
   * Built again only when something in it changed, and out of the scene while
   * closed: the pointer finds hidden planes too.
   */
  function renderCityPanel() {
    if (!refs.panelRoot) { return; }
    paintButton(refs.cityButton, cityPanel.open ? BUTTON_ACTIVE : BUTTON_IDLE);
    var dataset = state.dataset;
    var key = cityPanel.open ? JSON.stringify([
      cityPanel.tab, citySelection(dataset, state.city), state.toggles.heat, cityColorScale(dataset),
      cityDimension(cityPanel.tab).options.map(function (variable) { return !cityVariableUnavailable(dataset, variable); })
    ]) : '';
    if (key === cityPanel.drawn) { return; }
    cityPanel.drawn = key;
    refs.cityPanel?.remove();
    refs.cityPanel = null;
    if (!cityPanel.open) { return; }
    refs.cityPanel = buildCityPanel();
    placeCityPanel();
    refs.panelRoot.appendChild(refs.cityPanel);
  }

  function toggleCityPanel() {
    cityPanel.open = !cityPanel.open;
    renderCityPanel();
  }

  var CITY_PANEL_SIDE_MS = 250;

  /** On the edge of the controller away from the table, whichever corner it stands at and whoever it faces. */
  function tickCityPanel(v, now) {
    if (!cityPanel.open || now - (v.cityPanelAt || 0) < CITY_PANEL_SIDE_MS) { return; }
    v.cityPanelAt = now;
    var panel = refs.panelRoot?.object3D;
    if (!panel) { return; }
    var T = three();
    var right = new T.Vector3().setFromMatrixColumn(panel.matrixWorld, 0);
    var away = new T.Vector3().setFromMatrixPosition(panel.matrixWorld).sub(new T.Vector3(ROOT_POSITION.x, 0, ROOT_POSITION.z));
    var outward = right.x * away.x < 0 ? -1 : 1;
    if (outward !== cityPanel.outward) {
      cityPanel.outward = outward;
      placeCityPanel();
    }
  }

  function buildCityPanelButton(panel) {
    refs.cityButton = panelButton('City data', 2.2, PANEL.viewY, 1.3, toggleCityPanel);
    panel.appendChild(refs.cityButton.el);
  }
