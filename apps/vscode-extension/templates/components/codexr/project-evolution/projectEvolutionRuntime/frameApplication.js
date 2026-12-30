// == projectEvolutionRuntime.js | frameApplication (assembled per manifest.json; see COMPONENTS.md) ==
  function handleFrameApplied(message) {
    var payload = unwrapPayload(message);
    if (
      !payload
      || !state.result
      || Number(payload.revision) !== Number(state.result.revision)
    ) {
      return;
    }
    var frames = state.result.frames || [];
    var frameIndex = Math.max(0, Math.min(frames.length - 1, Number(payload.frameIndex) || 0));
    var pending = state.pendingFrameApply;
    if (payload.requestId && state.supersededFrameApplyIds[payload.requestId]) {
      delete state.supersededFrameApplyIds[payload.requestId];
      return;
    }
    // Only an older request of OUR OWN is stale. A frame another participant
    // asked for while ours was in flight used to be dropped, so people who
    // seeked at the same time ended up on different frames (COLLAB-SYNC-2).
    var ownRequest = typeof payload.requestId === 'string' && payload.requestId.indexOf(state.frameApplyTag + '-') === 0;
    if (
      pending
      && ownRequest
      && pending.requestId
      && payload.requestId !== pending.requestId
    ) {
      return;
    }
    if (
      pending
      && Number(pending.revision) === Number(payload.revision)
      && Number(pending.frameIndex) === frameIndex
    ) {
      state.pendingFrameApply = null;
      // Another person's frame may have come in between: the server's last one stays.
      state.frameIndex = frameIndex;
      pending.resolve(payload);
      return;
    }
    state.frameIndex = frameIndex;
    var viewGeneration = state.viewGeneration;
    if (!isEvolutionViewCurrent(viewGeneration)) {
      return;
    }
    if (frameIndex !== state.appliedFrameIndex) {
      clearAnomalyHighlight();
    }
    void applyBridgeFrameToChart(frames[state.frameIndex], payload.frameUrl || payload.bridgeUrl, viewGeneration).then(function (applied) {
      if (!applied || !isEvolutionViewCurrent(viewGeneration)) {
        return;
      }
      showFrame(frames[frameIndex]);
    });
  }

  function isEvolutionModeActiveOrActivating() {
    var modeState = root.CodeXRAnalysisModeRuntime?.getState?.();
    if (modeState?.transitioning) {
      return modeState?.pendingTransitionMode === MODE;
    }
    return modeState?.mode === MODE;
  }

  // Mode-data entities are PASSIVE: receiving a movie result must never steal
  // the table from whatever mode the participant is in. Only the authoritative
  // `analysis-view` entity (or an explicit user action) changes the active
  // mode — the server publishes it when a generation completes, and the mode
  // lifecycle's activate() renders from the result stored here. Same contract
  // as the historical and dependency runtimes; new modes must follow it too
  // (see COMPONENTS.md). The unconditional transition that used to live here
  // hijacked the scene on room-snapshot replays and in exported copies.
  function applySharedState(shared) {
    if (!shared || shared.entityKind !== ENTITY_KIND || !shared.result) {
      return;
    }
    var previousRevision = Number(state.result?.revision || 0);
    var sameMovie = previousRevision > 0 && movieRevisionOf(state.result) === movieRevisionOf(shared.result);
    var sameFrames = previousRevision === Number(shared.result.revision || 0);
    state.result = shared.result;
    state.jobRunning = false;
    state.generating = false;
    renderGenerationProgress({ state: 'idle' });
    // A replay of the same movie (a reconnect, a room snapshot) keeps the
    // frame on screen instead of jumping back to frame 1 (EVO-15).
    if (!sameMovie) {
      state.frameIndex = 0;
    }
    if (previousRevision && !sameFrames) {
      releaseEvolutionVisualization();
    }
    if (!isEvolutionModeActiveOrActivating()) {
      return;
    }
    if (sameMovie && !sameFrames) {
      void redrawMovieTarget();
      return;
    }
    syncDrillSchema(true);
    setStatus('Project evolution ready.', 'info');
    // Already in (or entering) evolution: reroute from the selection panel to
    // the movie view and land on the first frame. resolveControllerView picks
    // the view, so the local transition and the server echo cannot disagree.
    var transition = changeToEvolutionAnalysis({ reason: 'project-evolution-ready' });
    void Promise.resolve(transition).then(function () {
      return seek(state.frameIndex);
    });
  }

  // Safe to call cold (no movie built yet) and repeatedly: this runs from the
  // mode's activate() on every entry without a result, so anything that throws
  // here aborts the transition and bounces the user back to the analysis
  // selector. The refs start out undefined (`var refs = {}`), so each node is
  // detached only if it is actually mounted.
  function detachEvolutionNode(node) {
    node?.parentNode?.removeChild?.(node);
  }

  function releaseEvolutionVisualization() {
    clearAnomalyHighlight();
    state.dataRefreshGeneration += 1;
    cancelEvolutionDataTransition('project-evolution-visualization-released');
    releaseEvolutionChart();
    root.CodeXRMappingUiRuntime?.releaseChartEntity?.(refs.evolutionTreeBuilder);
    detachEvolutionNode(refs.frameNameplate);
    detachEvolutionNode(refs.evolutionDataSource);
    detachEvolutionNode(refs.evolutionRoot);
    refs.frameNameplate = null;
    refs.missingTarget = null;
    refs.evolutionRoot = null;
    refs.evolutionDataSource = null;
    refs.evolutionTreeBuilder = null;
    state.appliedFrameIndex = -1;
    state.appliedResultRevision = 0;
  }

  // Table-edge plate naming the commit on screen — the same shared plate the
  // historical comparison uses for its two sides, so both Git analyses label
  // the table identically. Created once, updated by attribute.
  function updateFrameNameplate(frame) {
    var picker = root.CodeXRGitRefPickerRuntime;
    var source = frame?.source || frame;
    if (!picker?.createSourceNameplate || !source) { return; }
    if (!refs.frameNameplate) {
      var zone = root.CodeXRAnalysisTableRuntime?.getAnalysisTableZones?.('project-evolution')?.[0]
        || { anchorX: 0, anchorZ: -18, depth: 3.2 };
      refs.frameNameplate = picker.createSourceNameplate(source, zone, '#f59e0b');
      refs.frameNameplate.setAttribute?.('id', 'codexrProjectEvolutionFrameNameplate');
      refs.frameNameplate.setAttribute?.(
        'data-codexr-role',
        'project-evolution auxiliary'
      );
      doc().querySelector?.('a-scene')?.appendChild?.(refs.frameNameplate);
      return;
    }
    picker.setSourceNameplate?.(refs.frameNameplate, source, '#f59e0b');
    setNodeVisible(refs.frameNameplate, true);
  }

  function clearChartVisualization() {
    var ownedPrimaryAnalysis = isEvolutionModeActiveOrActivating();
    releaseEvolutionVisualization();
    if (state.pendingFrameApply?.requestId) {
      state.supersededFrameApplyIds[state.pendingFrameApply?.requestId] = true;
    }
    state.pendingFrameApply?.reject?.(Object.assign(new Error('Project evolution movie cleared.'), {
      code: 'project-evolution-cleared'
    }));
    state.pendingFrameApply = null;
    if (ownedPrimaryAnalysis) {
      root.CodeXRMappingUiRuntime?.setChartEntityIds?.([], { renormalize: false });
    }
  }

  function applyClearedState(message) {
    invalidateEvolutionView('project-evolution-cleared');
    state.jobRunning = false;
    state.generating = false;
    renderGenerationProgress({ state: 'idle' });
    stop();
    syncDrillSchema(false);
    state.result = null;
    state.frameIndex = 0;
    state.playbackMappingSnapshot = null;
    clearChartVisualization();
    hidePlaybackOverlay();
    updateNowShowing(null, 0);
    setStatus(message || 'Project evolution movie cleared.', 'info');
    render();
  }

  function getChartEntities() {
    return refs.evolutionChart?.isConnected === false || !refs.evolutionChart
      ? []
      : [refs.evolutionChart];
  }

  function getDefaultChartId() {
    // The city is the mode's identity chart. config().chartId is the chart the
    // NORMAL analysis scene was created with: another city than ours is kept,
    // but preferring it always opened the movie as a pie when the scene was a
    // pie. Any chart will do only when the scene has no city template.
    var toolingConfig = config();
    if (isHierarchicalBoatsChart(toolingConfig.chartId)) { return toolingConfig.chartId; }
    var hasCity = Array.isArray(toolingConfig.availableCharts)
      && toolingConfig.availableCharts.some(function (chart) { return chart && chart.id === 'city'; });
    return hasCity ? 'city' : (toolingConfig.chartId || 'city');
  }

  function getActiveChartId() {
    return state.activeChartId || getDefaultChartId();
  }

  function getDefaultMappingForChart(chartId) {
    var defaults = config().defaultMappingsByChart || {};
    return Object.assign({}, defaults[chartId] || {});
  }

  function getActiveMappingForChart(chartId) {
    var mappingState = root.CodeXRMappingUiRuntime?.getState?.() || {};
    var defaultMapping = getDefaultMappingForChart(chartId);
    var liveMapping = mappingState.mappingContextId === evolutionMappingContext() && mappingState.chartId === chartId
      ? (mappingState.lastKnownGoodMapping || mappingState.selectedByDimension || {})
      : {};
    var mapping = Object.assign({}, defaultMapping, liveMapping);
    // BabiaXR keeps the first field of these two as the name of their axis: with
    // another one chosen, the axis still said 'fileName'.
    if (chartId === 'bars' || chartId === 'cyls') { mapping.index = mapping.x_axis; }
    return mapping;
  }

  function syncActiveChartFromMapping() {
    var mappingState = root.CodeXRMappingUiRuntime?.getState?.() || {};
    if (mappingState.mappingContextId !== evolutionMappingContext() || !mappingState.chartId) {
      return false;
    }
    if (mappingState.chartId === state.activeChartId) {
      return false;
    }
    state.activeChartId = mappingState.chartId;
    return true;
  }

  // A confirmed chart/axis change reconfigures only the persistent chart.
  // The datasource URL, bridge payload and frame index stay untouched.
  function onMappingConfirmed() {
    if (state.playing) {
      if (state.playbackMappingSnapshot) {
        root.CodeXRMappingUiRuntime?.restoreState?.(
          state.playbackMappingSnapshot,
          { applyToEntities: false, forceWhenLocked: true }
        );
      }
      setStatus('Playback running - pause to change chart or axes.', 'info');
      render();
      return;
    }
    if (!(state.result?.frames || []).length) {
      syncActiveChartFromMapping();
      return;
    }
    if (state.applyingMapping) {
      // A second change made while the first applies is queued, not dropped
      // (CHARTS-17): it runs once the current one settles, reading whatever
      // the mapping is by then, so the latest request wins.
      state.mappingChangeQueued = true;
      return;
    }
    state.mappingChangeQueued = false;
    stop();
    setMappingApplying(true);
    var chartChanged = syncActiveChartFromMapping();
    Promise.resolve(applyEvolutionChartSelection(chartChanged, state.viewGeneration))
      .catch(function () { /* seek reports its own failure through the status */ })
      .then(function (applied) {
        if (applied) {
          state.playbackMappingSnapshot = root.CodeXRMappingUiRuntime?.getState?.() || null;
          // A new chart (or a re-mapped one) redrew the buildings (#622).
          refreshAnomalyHighlight();
        }
        setMappingApplying(false);
        if (state.redrawQueued) {
          state.redrawQueued = false;
          state.mappingChangeQueued = false;
          void redrawMovieTarget();
          return;
        }
        if (state.mappingChangeQueued) {
          state.mappingChangeQueued = false;
          onMappingConfirmed();
        }
      });
  }

  // Single source of truth for the "chart change in flight" lock.
  function setMappingApplying(applying) {
    state.applyingMapping = !!applying;
    setStatus(applying ? 'Applying chart change...' : '', applying ? 'info' : 'info');
    render();
    if (!state.applyingMapping) {
      // The lock that may have deferred a leave/return resume is gone.
      tryResumePlayback();
    }
  }

  // The chart/axis controls are only safe to use while the movie is stopped.
  function syncMappingControlsLock() {
    var locked = state.playing;
    root.CodeXRMappingUiRuntime?.setMappingControlsEnabled?.(
      !locked,
      locked ? 'Playback running - pause to change chart or axes.' : ''
    );
  }

  function isHierarchicalBoatsChart(chartId, componentName) {
    return chartId === 'boats' || chartId === 'city'
      || componentName === COMPONENT_BY_CHART.boats || componentName === COMPONENT_BY_CHART.city;
  }
