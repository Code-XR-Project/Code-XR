// == projectEvolutionRuntime.js | stateAndUiAtoms (assembled per manifest.json; see COMPONENTS.md) ==
(function registerCodeXRProjectEvolutionRuntime(root) {
  'use strict';

  var ENTITY_KIND = 'project-evolution';
  var ENTITY_ID = 'main';
  var MODE = 'project-evolution';
  // How long the rows of a frame that the page gave up on may still be titled when they come.
  var LATE_FRAME_MS = 120000;
  var COMPONENT_BY_CHART = {
    bars: 'babia-bars',
    barsmap: 'babia-barsmap',
    cyls: 'babia-cyls',
    cylsmap: 'babia-cylsmap',
    donut: 'babia-doughnut',
    pie: 'babia-pie',
    bubbles: 'babia-bubbles',
    boats: 'babia-boats',
    city: 'codexr-code-city'
  };
  // Derived from the map above rather than guessed from the attribute name:
  // `donut` maps to `babia-doughnut`, so stripping the `babia-` prefix and
  // looking the key up missed exactly that one and let a doughnut component
  // ride along onto the movie's chart entity.
  var CHART_COMPONENT_NAMES = Object.keys(COMPONENT_BY_CHART).map(function (chartId) {
    return COMPONENT_BY_CHART[chartId];
  });
  var state = {
    initialized: false,
    availability: 'loading',
    unavailableReason: 'Checking Git history availability...',
    references: null,
    result: null,
    frameIndex: 0,
    playing: false,
    // Playing, driven by another person's page (sharedMovie.js).
    follows: false,
    speed: 1,
    frameDurationMs: 5000,
    settleDelayMs: 5000,
    playbackGeneration: 0,
    viewGeneration: 0,
    frameApplyRequestId: 0,
    // Prefix of this page's own frame requests: a frame someone else asked
    // for is never mistaken for a stale one of ours (COLLAB-SYNC-2).
    frameApplyTag: 'frame-' + Math.random().toString(36).slice(2, 10),
    supersededFrameApplyIds: {},
    timelineMode: 'auto',
    // True while the server is building the movie: shows the progress bar and
    // makes the panel reserve room for it.
    generating: false,
    // Seeks still running (setSpeed must not restart playback under one).
    seekInFlight: 0,
    // Revisions the progress bar has shown as finished (it never goes back).
    generationCompleted: 0,
    // A generation job (any phase) is running for the room: the Clear button
    // then reads "Cancel" and stops the job instead of deleting the movie.
    jobRunning: false,
    // True while a confirmed chart/axis change is being applied to the current
    // frame: playback and seeking stay locked until it settles.
    applyingMapping: false,
    mappingChangeQueued: false,
    // The movie was opened on another target meanwhile (drilledMovie.js).
    redrawQueued: false,
    // Whether the movie was playing when the user left the mode, so re-entry
    // resumes playback and not just the frame position.
    resumePlayback: false,
    // Seconds left before the movie advances (0 while a frame is still
    // settling): the panel prints it on its status line, the companion on its
    // own countdown line.
    nextFrameSeconds: 0,
    unregisterMappingCompanion: null,
    rangeSide: 'start',
    startSourceId: '',
    endSourceId: '',
    manualSourceIds: [],
    pendingFrameApply: null,
    dataRefreshGeneration: 0,
    appliedFrameIndex: -1,
    appliedResultRevision: 0,
    // The chart was sent to another frame than the applied one and has not got
    // there: what it draws is of neither for sure.
    frameLanding: false,
    playbackMappingSnapshot: null,
    timer: null,
    status: '',
    statusLevel: 'info',
    // Null until the mode opens: getDefaultChartId says which one it opens with.
    activeChartId: null,
    // The controller's context while the movie shows the functions of a file
    // ('' otherwise), and the chart of the whole movie meanwhile (drilledMovie.js).
    schemaKey: '',
    wholeChartId: null,
    // Files whose buildings carry the anomaly highlight right now (#622).
    highlightedFiles: [],
    lastAnomalyFlight: null,
    // The status line an anomaly jump wrote, and its frame: cleared once the
    // movie moves to another frame, or it described a frame no longer shown.
    anomalyStatus: null,
    unregisterPanelView: null,
    unregisterModeOption: null,
    unregisterLifecycle: null,
    disposables: []
  };
  var refs = {};
  // Section heights, top to bottom. Positions are COMPUTED from these (see
  // layoutPanel) instead of being hand-tuned constants: the range row folds
  // away when it is not in use, and every section keeps a real gap, so nothing
  // overlaps and nothing drifts outside the panel margins.
  var PANEL_LAYOUT = {
    left: -2.85,
    right: 2.55,
    // The usable strip is not centred on 0, so full-width rows must be centred
    // here or they hang over the right edge.
    centerX: -0.15,
    contentWidth: 5.4,
    gap: 0.18,
    helpHeight: 0.3,
    infoHeight: 0.3,
    modeHeight: 0.36,
    rangeHeight: 0.36,
    tabsHeight: 0.3,
    referenceRows: 6,
    rowGap: 0.32,
    pagerHeight: 0.3,
    nowShowingHeight: 0.5,
    progressHeight: 0.26,
    actionsHeight: 0.4,
    transportHeight: 0.38,
    speedHeight: 0.32,
    timelineBarHeight: 0.3,
    sparklineHeight: 0.5,
    // Anomaly section (#622): header row with the jump buttons, then the list.
    anomalyHeaderHeight: 0.32,
    anomalyRowHeight: 0.28,
    anomalyRowGap: 0.32,
    statusHeight: 0.3,
    bottomPadding: 0.34
  };

  function doc() { return root.document; }
  function client() { return root.CodeXRCollaborationRuntime?.getClient?.(root) || null; }

  function changeToEvolutionAnalysis(context) {
    return root.CodeXRAnalysisModeRuntime?.changeAnalysis?.(MODE, context || {})
      || Promise.resolve(false);
  }

  /** The charts and fields of what is on the table: the scene's own, or those of a file the movie was opened on. */
  function config() {
    var script = doc().getElementById?.('codexr-tooling-config-xr-mapping-ui');
    try { return Object.assign(JSON.parse(script.textContent || '{}'), state.schemaKey ? state.result?.drill?.controllerSchema : null); } catch { return {}; }
  }

  // Scene helpers shared by every analysis runtime: codexrCommonRuntime.js is
  // loaded before this runtime in every A-Frame scene (COMPONENTS.md, load order).
  function common() { return root.CodeXRCommonRuntime; }
  function entity(tag, attrs) { return common().createEntity(tag, attrs); }
  function setNodeVisible(node, visible) { common().setNodeVisible(node, visible); }

  var TEXT = { position: '0 0 0', width: 5, color: '#ffffff', align: 'center', wrapCount: 42 };
  function text(value, position, width, color, align) {
    return common().createText(TEXT, value, position, width, color, align);
  }

  var SMALL_TEXT = { position: '0 0 0', width: 3, color: '#ffffff', align: 'left', wrapCount: 60 };
  function smallText(value, position, width, color, align, wrapCount) {
    return common().createText(SMALL_TEXT, value, position, width, color, align, wrapCount);
  }

  // Buttons come from the shared Git chrome so this panel and the historical
  // comparison look like the same product; only the marker class stays local.
  function button(label, position, width, onClick, color, options) {
    var config = options || {};
    return root.CodeXRGitRefPickerRuntime.buildButton(
      label,
      position,
      width || 1,
      config.height || 0.36,
      color || '#0f3a5f',
      onClick,
      config.textWidth || (width || 1) * 1.55,
      { className: 'codexr-project-evolution-button', wrapCount: config.wrapCount || 22 }
    );
  }

  function modeButton(label, position, onClick, color) {
    return button(label, position, 1.42, onClick, color, { height: 0.36, textWidth: 1.95, wrapCount: 18 });
  }

  function primaryActionButton(label, position, onClick) {
    return button(label, position, 3.15, onClick, '#be123c', { height: 0.4, textWidth: 3.9, wrapCount: 28 });
  }

  function transportButton(label, position, onClick) {
    return button(label, position, 1.32, onClick, label === 'Play' ? '#0e7490' : '#1e3a5f', {
      height: 0.38,
      textWidth: 1.75,
      wrapCount: 14
    });
  }

  // `width` narrows the same atom for the controller companion's column
  // (the panel keeps the default), so both places speak one vocabulary.
  function speedButton(label, position, speed, width) {
    var buttonWidth = Number(width) || 1.02;
    return button(label, position, buttonWidth, function () { movieByPerson(setSpeed, speed); }, '#334155', {
      height: 0.32,
      textWidth: buttonWidth * 1.32,
      wrapCount: 10
    });
  }

  function setStatus(message, level) {
    state.status = String(message || '');
    state.statusLevel = level || 'info';
    refs.status?.setAttribute('value', state.status);
    refs.status?.setAttribute('color', level === 'error' ? '#fecaca' : '#fde68a');
  }
