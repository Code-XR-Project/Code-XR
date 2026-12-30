// == drillDownRuntime.js | configAndState (assembled per manifest.json; see COMPONENTS.md) ==
// Drill-down (#333): select a building (file) or a district (folder) of the
// chart on the table, choose Analyze, and the table switches in place to the
// analysis of that target; a breadcrumb bar with Back, Forward and Home climbs
// back up. The server does the analysis (src/core/drilldown/, bridge
// drillDownBridge.ts) and publishes the `drill-down` entity; this runtime
// draws the drilled chart, the inspector card, the bar and the loading state.
// Entity contract: src/core/drilldown/drillDownModels.ts (DrillDownEntity).
(function registerCodeXRDrillDownRuntime(root) {
  'use strict';

  var MODE = 'drill-down';
  // The controller shows the analysis mapping view while drilled.
  var CONTROLLER_VIEW = 'single.mapping';
  var ENTITY_KIND = 'drill-down';
  var ENTITY_ID = 'main';
  var RAYCAST_CLASS = 'babiaxraycasterclass';
  var ACCENT = '#0ea5e9';
  // Every id the drilled view owns: removing the root removes them all,
  // producer included, so a chart left behind can never repaint itself.
  var ROOT_ID = 'codexrDrillDownRoot';
  var DATA_ID = 'codexrDrillDownData';
  var TREE_ID = 'codexrDrillDownTree';
  var CHART_ID = 'codexrDrillDownChart';
  // Looks for the list of the largest rows, one each 25 ms (10 s); a chart of every row after that.
  var LIST_ATTEMPTS = 400;
  // Boats ids its buildings and districts after the tree uids; the hidden
  // classic chart has the same paths, so the drilled tree is namespaced.
  var UID_NAMESPACE = 'drill-down';
  // The analyses whose table is drilled in place: the movie of the project
  // evolution and the comparison keep their timeline or their two cities, on
  // the file or folder opened (src/core/drilldown/historyDrillService.ts).
  // They draw their own charts; the bar, the cards and the loading state are
  // these. Each has an entity of its own, which a file analysis never gets.
  var HISTORY_CHARTS = {
    'project-evolution': [{ id: 'codexrProjectEvolutionChart', side: '' }],
    'historical-compare': [
      { id: 'codexrComparisonChartLeft', side: 'left' },
      { id: 'codexrComparisonChartRight', side: 'right' }
    ]
  };
  var HISTORY_MODES = Object.keys(HISTORY_CHARTS);
  // What the trees of those charts put before their uids, like UID_NAMESPACE.
  var UID_NAMESPACES = [UID_NAMESPACE, 'project-evolution', 'codexr-left', 'codexr-right'];
  // The charts a building can be picked from.
  var PICKABLE_CHART_IDS = ['chart', CHART_ID].concat(HISTORY_MODES.reduce(function (ids, mode) {
    return ids.concat(HISTORY_CHARTS[mode].map(function (chart) { return chart.id; }));
  }, []));
  // Modes the bar and the inspector live in, with those of HISTORY_CHARTS that have something on the table.
  var NAVIGABLE_MODES = ['single', MODE];
  // babia-boats' legend_scale in those modes: Babia's legends hidden behind the cards (inspectorCard).
  var MUTED_LEGEND_SCALE = 0;
  // The bar hangs just in front of the table's front edge (table depth 4.118
  // around z = -18), its top under the tabletop (y = 1) so it never hides the
  // chart from the rig (eye at y = 1.75, z = -10.75); it leans back a little
  // toward the viewer.
  // `padding`: inner margin at each end; `crumbsOffset`: where the crumbs
  // start, measured from the padded left edge (after Back, Forward and Home).
  var BAR = { x: 0, y: 0.62, z: -15.6, tilt: -20, width: 5.4, height: 0.72, padding: 0.1, crumbsOffset: 1.62 };
  // The movie and the comparison have the plate of their commit on that edge: the bar hangs under it.
  var BAR_UNDER_PLATE = 0.08;
  // `row`: height added per metric or note line; `buttonRow`: per extra row of
  // buttons (a card holds `buttonsPerRow` buttons a row, #591's Add note makes four).
  var CARD = { width: 2.2, height: 0.85, row: 0.17, lift: 0.55, previewPull: 0.35, buttonRow: 0.32, buttonsPerRow: 3 };
  // Glyph advance of a button label (metres).
  var LABEL_GLYPH = 0.068;
  // The loading card floats over the middle of the table.
  var LOADING = { x: 0, y: 2.05, z: -17.6, width: 3.4, height: 0.62 };
  var COLORS = {
    panel: '#0f172a',
    button: '#1e3a5f',
    buttonActive: '#0369a1',
    disabled: '#334155',
    home: '#0e7490',
    analyze: '#0369a1',
    editor: '#0f766e',
    note: '#3b5b7a',
    close: '#475569',
    text: '#e2e8f0',
    muted: '#94a3b8',
    current: '#f8fafc',
    error: '#fca5a5',
    loading: '#7dd3fc'
  };

  var state = {
    initialized: false,
    active: false,
    entity: null,
    // The entities of the analyses in HISTORY_CHARTS, by mode.
    historyEntities: {},
    viewKey: '',
    viewRevision: 0,
    buildGeneration: 0,
    lastError: '',
    errorAt: 0,
    loadingTimer: null,
    stateRequested: false,
    collaborationRegistered: false,
    unregisterLifecycle: null,
    disposables: [],
    sceneClickBound: false,
    mappingBound: false,
    // The mapping context of the schema the controller was switched to ('' = its own).
    schemaKey: '',
    // What the controller's scope plate shows, to skip unchanged updates.
    scopeKey: '',
    // A pointer resting on a building: its preview opens after HOVER_OPEN_MS.
    hoverTimer: null,
    hoverElement: null,
    // The chart's data changed under an open card: they are drawn again after CARD_REFRESH_MS.
    refreshTimer: null,
    // The pointer left the previewed building: the preview goes after HOVER_CLOSE_MS.
    closeTimer: null,
    // Waiting for the scene's `loaded` to draw (breadcrumbBar sceneReady).
    sceneLoadPending: false,
    // #591: a short confirmation in the bar (sceneNotes.js), shown for NOTICE_MS.
    notice: '',
    noticeAt: 0
  };
  // preview: the hover card ({ key, target, el, ... }) or null; pinned: the clicked cards, oldest first;
  // placer: the shared label placer the cards go through (inspectorCard, #1140), made on first use.
  var refs = { preview: null, pinned: [], placer: null };

  function doc() { return root.document || null; }
  function client() { return root.CodeXRCollaborationRuntime?.getClient?.(root) || null; }
  function sceneEl() { return doc()?.querySelector?.('a-scene') || null; }
  function now() { return Date.now(); }

  // Scene helpers shared by every analysis runtime: codexrCommonRuntime.js is
  // loaded before this runtime in every A-Frame scene (COMPONENTS.md, load order).
  function common() { return root.CodeXRCommonRuntime; }
  function entity(tag, attributes) { return common().createEntity(tag, attributes); }
  function setNodeVisible(node, visible) { common().setNodeVisible(node, visible); }

  var TEXT = { position: '0 0 0.02', width: 3, color: COLORS.text, align: 'center', wrapCount: 40 };
  function text(value, position, width, color, align, wrapCount) {
    return common().createText(TEXT, value, position, width, color, align, wrapCount);
  }

  function setText(node, value, color) {
    if (!node) { return; }
    if (value != null) { node.setAttribute('value', String(value)); }
    if (color) { node.setAttribute('color', color); }
  }

  function compact(value, max) {
    var textValue = String(value == null ? '' : value);
    return textValue.length > max ? textValue.slice(0, Math.max(1, max - 3)) + '...' : textValue;
  }

  /**
   * Like compact, but cuts the middle: names and paths differ at the end
   * (`..._12.spec.ts`, the file under a long folder), so the end is kept.
   * Cut at the end, two long file names read the same, and a long folder
   * hid the file name entirely.
   */
  function compactMiddle(value, max) {
    var textValue = String(value == null ? '' : value);
    if (textValue.length <= max) { return textValue; }
    var keep = Math.max(2, max - 3);
    var tail = Math.ceil(keep * 0.6);
    return textValue.slice(0, keep - tail) + '...' + textValue.slice(textValue.length - tail);
  }

  /**
   * A flat button: a plane carrying the raycaster class and a label. Disabled
   * buttons keep their place (the bar never reflows under the pointer) but
   * lose the class, so the laser and the mouse pass through them.
   */
  function button(label, position, width, onClick, color, options) {
    var settings = options || {};
    var height = settings.height || 0.3;
    var el = entity('a-plane', {
      position: position, width: width, height: height,
      material: 'color: ' + (color || COLORS.button) + '; opacity: 0.97; shader: flat'
    });
    // A-Frame text advances width / wrap-count per glyph: a fixed glyph size
    // (LABEL_GLYPH) keeps every label the same size whatever the plate width.
    var labelWidth = width * 0.92;
    var labelEl = text(label, '0 0 0.012', labelWidth, '#ffffff', 'center',
      Math.max(2, Math.round(labelWidth / (settings.glyph || LABEL_GLYPH))));
    el.appendChild(labelEl);
    var handle = { el: el, label: labelEl, enabled: true, color: color || COLORS.button };
    common().pressable(el, function (event) {
      if (handle.enabled) { onClick(event); }
    }, 'codexr-drill-down-button');
    return handle;
  }

  function setButtonEnabled(handle, enabled) {
    if (!handle) { return; }
    handle.enabled = !!enabled;
    handle.el.setAttribute('material', 'color', enabled ? handle.color : COLORS.disabled);
    if (enabled) {
      handle.el.classList?.add?.(RAYCAST_CLASS);
      handle.el.setAttribute('data-codexr-interactive', 'true');
    } else {
      handle.el.classList?.remove?.(RAYCAST_CLASS);
      handle.el.setAttribute('data-codexr-interactive', 'false');
    }
    setText(handle.label, null, enabled ? '#ffffff' : COLORS.muted);
  }

  function currentMode() {
    var modeState = root.CodeXRAnalysisModeRuntime?.getState?.();
    if (modeState?.transitioning && modeState.pendingTransitionMode) { return modeState.pendingTransitionMode; }
    return modeState?.mode || 'single';
  }

  function isHistoryMode(mode) { return HISTORY_MODES.indexOf(mode) !== -1; }

  function isNavigableMode() {
    var mode = currentMode();
    return NAVIGABLE_MODES.indexOf(mode) !== -1 || !!state.historyEntities[mode];
  }

  /** The drill-down of what is on the table: the movie's, the comparison's or the normal analysis'. */
  function tableEntity() {
    var mode = currentMode();
    return isHistoryMode(mode) ? state.historyEntities[mode] || null : state.entity;
  }

  /** The table follows the target of its entity; on the normal analysis it shows the session's own. */
  function followsTarget() { return currentMode() !== 'single'; }

  /** The charts on the table: { id, side }. */
  function tableCharts() {
    var mode = currentMode();
    return HISTORY_CHARTS[mode] || [{ id: mode === MODE ? CHART_ID : 'chart', side: '' }];
  }

  function sideOfChart(chart) {
    var found = tableCharts().find(function (candidate) { return candidate.id === chart?.id; });
    return found ? found.side : '';
  }

  function send(type, payload) {
    var connection = client();
    if (!connection?.sendMessage || connection.isOfflineExport?.()) {
      showError('Drill-down needs the live Code-XR session (this page is an exported copy).');
      return false;
    }
    var sent = connection.sendMessage(type, payload || {});
    if (sent === false) {
      showError('Not connected to the Code-XR server yet. Try again in a moment.');
      return false;
    }
    return true;
  }
