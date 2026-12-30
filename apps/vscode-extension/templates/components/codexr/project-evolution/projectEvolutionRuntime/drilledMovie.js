// == projectEvolutionRuntime.js | drilledMovie (assembled per manifest.json; see COMPONENTS.md) ==
  // The movie can be opened on one of its files or folders (drillDownRuntime.js
  // has the cards and the bar, historyDrillService.ts the data): the result of
  // the room is then the same movie, frame by frame, for that target. The
  // frame on screen, the playback and who drives it do not change.
  var DRILL_CONTEXT = MODE + ':file';

  /** What makes two results the same movie: the revision of the whole one. */
  function movieRevisionOf(result) {
    return Number(result?.drill?.baseRevision || result?.revision || 0);
  }

  /** The mapping context the movie's chart follows. */
  function evolutionMappingContext() { return state.schemaKey || MODE; }

  /**
   * The rows of a file are functions, with charts and fields of their own: the
   * controller has them while they are on the table and never after.
   */
  function syncDrillSchema(onTable) {
    var runtime = root.CodeXRMappingUiRuntime;
    var schema = onTable ? state.result?.drill?.controllerSchema || null : null;
    var key = schema ? DRILL_CONTEXT : '';
    if (key === state.schemaKey || typeof runtime?.setSchemaOverride !== 'function') { return; }
    if (runtime.setSchemaOverride(schema, { contextId: DRILL_CONTEXT }) === false) { return; }
    state.schemaKey = key;
    if (key) {
      state.wholeChartId = state.activeChartId;
      state.activeChartId = runtime.getState?.()?.chartId || state.activeChartId;
    } else {
      state.activeChartId = state.wholeChartId || state.activeChartId;
    }
  }

  /** The chart the whole movie is drawn with, whatever is on the table. */
  function wholeMovieChartId() { return state.schemaKey ? state.wholeChartId : state.activeChartId; }

  /** A frame request made for what was on the table before is no longer anybody's. */
  function dropPendingFrame() {
    var pending = state.pendingFrameApply;
    if (!pending) { return; }
    if (pending.requestId) { state.supersededFrameApplyIds[pending.requestId] = true; }
    state.pendingFrameApply = null;
    pending.reject?.(Object.assign(
      new Error('project-evolution-frame-apply-superseded'),
      { code: 'project-evolution-frame-apply-superseded' }
    ));
  }

  /** The same movie on another target: its frame is drawn again, and the page that was playing goes on. */
  function redrawMovieTarget() {
    var drives = state.playing && !state.follows;
    dropPendingFrame();
    if (state.playing) {
      state.playbackGeneration += 1;
      clearTimeout(state.timer);
    }
    syncDrillSchema(true);
    state.playbackMappingSnapshot = root.CodeXRMappingUiRuntime?.getState?.() || null;
    // A chart change is landing on the chart that has just gone: this waits for its end.
    if (state.applyingMapping) { state.redrawQueued = true; return Promise.resolve(false); }
    var generation = state.playbackGeneration;
    return Promise.resolve(seek(state.frameIndex, state.viewGeneration, true)).then(function (applied) {
      if (drives && state.playing && generation === state.playbackGeneration) { void scheduleNext(generation); }
      return applied;
    });
  }

  /** An empty table needs a reason: the file or folder is not in this version of the project. */
  function showMissingTarget(frame) {
    var drill = state.result?.drill;
    var missing = !!drill && frame?.missingTarget === true;
    refs.evolutionChart?.setAttribute?.('data-codexr-empty-explained', missing ? 'true' : 'false');
    if (!missing && !refs.missingTarget) { return; }
    if (!refs.missingTarget) {
      refs.missingTarget = entity('a-entity', { position: '0 1.75 -17.6', 'data-codexr-role': 'project-evolution auxiliary' });
      refs.missingTarget.appendChild(entity('a-plane', {
        width: 3.6, height: 0.5, material: 'color: #0f172a; opacity: 0.9; transparent: true; shader: flat'
      }));
      refs.missingLabel = text('', '0 0 0.01', 3.4, '#e2e8f0', 'center');
      refs.missingTarget.appendChild(refs.missingLabel);
    }
    if (refs.evolutionRoot && refs.missingTarget.parentNode !== refs.evolutionRoot) { refs.evolutionRoot.appendChild(refs.missingTarget); }
    if (missing) {
      var name = String(drill.relativePath || '');
      refs.missingLabel.setAttribute('value', name.slice(name.lastIndexOf('/') + 1) + ' is not in this version');
    }
    setNodeVisible(refs.missingTarget, missing);
  }
