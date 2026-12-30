// == projectEvolutionRuntime.js | transportAndRegistration (assembled per manifest.json; see COMPONENTS.md) ==
  function play() {
    if (!isEvolutionViewCurrent(state.viewGeneration)) {
      return false;
    }
    if (!state.result?.frames?.length) {
      setStatus('Generate a project evolution movie first.', 'error');
      return false;
    }
    // Safety: never start a movie while a chart/axis change is still landing.
    if (state.applyingMapping) {
      setStatus('Applying chart change - playback starts when it settles.', 'info');
      return false;
    }
    state.playbackMappingSnapshot = root.CodeXRMappingUiRuntime?.getState?.() || null;
    state.playing = true;
    state.playbackGeneration += 1;
    render();
    // Play on the last frame starts the movie over; it used to end at once
    // with "finished" (EVO-15).
    if (state.frameIndex >= state.result.frames.length - 1) {
      var generation = state.playbackGeneration;
      void seek(0).then(function () {
        if (state.playing && generation === state.playbackGeneration) {
          updatePlaybackOverlay(state.result.frames[state.frameIndex], state.result.frames.length, true);
          void scheduleNext(generation);
        }
      });
      return true;
    }
    updatePlaybackOverlay(state.result.frames[state.frameIndex], state.result.frames.length, true);
    void scheduleNext(state.playbackGeneration);
    return true;
  }

  // The status lines only a running playback writes (framePlaybackEngine).
  var PLAYBACK_PROGRESS_STATUS = /^(Next frame in \d+s\.\.\.|Waiting for chart animation to settle\.\.\.)$/;

  function clearCountdownStatus() {
    if (PLAYBACK_PROGRESS_STATUS.test(state.status || '')) { setStatus('', 'info'); }
  }

  function stop() {
    state.playing = false;
    state.follows = false;
    state.playbackGeneration += 1;
    clearTimeout(state.timer);
    state.timer = null;
    // Otherwise the last "Next frame in Ns" stays frozen on the companion.
    state.nextFrameSeconds = 0;
    // ...and on the status line: it kept saying "Next frame in 1s..." after
    // a pause or after leaving the mode, for a frame that would never come.
    clearCountdownStatus();
    hidePlaybackOverlay();
    render();
  }

  function togglePlay() {
    if (state.playing) {
      // A deliberate pause also cancels any pending auto-resume, so playback
      // never restarts behind the user's back once a lock releases.
      state.resumePlayback = false;
      stop();
    } else {
      play();
    }
  }

  function togglePlayByPerson() { return movieByPerson(togglePlay); }
  function nextFrameByPerson() { return movieByPerson(nextFrame); }
  function previousFrameByPerson() { return movieByPerson(previousFrame); }

  // Resume playback saved by releaseEvolutionOnLeave — but only when nothing
  // holds the safety lock. Re-entering the mode re-applies the chart mapping,
  // which raises `applyingMapping`; a one-shot play() here was silently
  // rejected by that lock, so the flag stays set and setMappingApplying(false)
  // retries once the change settles.
  function tryResumePlayback() {
    if (!state.resumePlayback) { return; }
    if (state.applyingMapping || state.playing || !(state.result?.frames || []).length) { return; }
    state.resumePlayback = false;
    play();
  }

  function nextFrame() {
    if (state.applyingMapping || !isEvolutionViewCurrent(state.viewGeneration)) { return false; }
    stop();
    return seek(state.frameIndex + 1);
  }

  function previousFrame() {
    if (state.applyingMapping || !isEvolutionViewCurrent(state.viewGeneration)) { return false; }
    stop();
    return seek(state.frameIndex - 1);
  }

  function setSpeed(speed) {
    state.speed = Number(speed) || 1;
    setStatus('Playback speed: ' + state.speed + 'x', 'info');
    // Repaints both speed rows (panel + companion) so they show which speed
    // the movie is actually running at.
    render();
    // Only a countdown is restarted at the new speed. During a seek the
    // chain re-arms itself once the frame lands, and restarting it here
    // raced the seek and could skip a frame (EVO-15).
    if (state.playing && !state.seekInFlight) {
      state.playbackGeneration += 1;
      void scheduleNext(state.playbackGeneration);
    }
  }

  function isEvolutionViewCurrent(viewGeneration) {
    if (Number(viewGeneration) !== Number(state.viewGeneration)) {
      return false;
    }
    var modeState = root.CodeXRAnalysisModeRuntime?.getState?.() || {};
    if (modeState.transitioning) {
      return modeState.pendingTransitionMode === MODE;
    }
    return modeState.mode === MODE;
  }

  function invalidateEvolutionView(reason) {
    state.viewGeneration += 1;
    state.dataRefreshGeneration += 1;
    cancelEvolutionDataTransition(reason || 'project-evolution-view-released');
    if (state.pendingFrameApply?.requestId) {
      state.supersededFrameApplyIds[state.pendingFrameApply.requestId] = true;
    }
    state.pendingFrameApply?.reject?.(Object.assign(
      new Error(reason || 'project-evolution-view-released'),
      { code: reason || 'project-evolution-view-released' }
    ));
    state.pendingFrameApply = null;
    return state.viewGeneration;
  }

  function captureEvolutionState() {
    return {
      resultRevision: movieRevisionOf(state.result),
      frameIndex: state.frameIndex,
      resumePlayback: state.resumePlayback || (state.playing && !state.follows),
      speed: state.speed,
      activeChartId: wholeMovieChartId(),
      timelineMode: state.timelineMode,
      rangeSide: state.rangeSide,
      startSourceId: state.startSourceId,
      endSourceId: state.endSourceId,
      manualSourceIds: state.manualSourceIds.slice()
    };
  }

  function restoreEvolutionState(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') {
      return;
    }
    state.speed = Number(snapshot.speed) || state.speed;
    state.activeChartId = snapshot.activeChartId || state.activeChartId;
    state.timelineMode = snapshot.timelineMode || state.timelineMode;
    state.rangeSide = snapshot.rangeSide === 'end' ? 'end' : 'start';
    state.startSourceId = String(snapshot.startSourceId || '');
    state.endSourceId = String(snapshot.endSourceId || '');
    state.manualSourceIds = Array.isArray(snapshot.manualSourceIds)
      ? snapshot.manualSourceIds.slice()
      : [];
    if (
      state.result
      && movieRevisionOf(state.result) === Number(snapshot.resultRevision || 0)
    ) {
      state.frameIndex = Math.max(
        0,
        Math.min((state.result.frames || []).length - 1, Number(snapshot.frameIndex) || 0)
      );
      state.resumePlayback = !!snapshot.resumePlayback;
    }
  }

  // Leaving the mode never changes the server's state (EVO-2): a generation
  // in flight keeps running for the room (only Cancel stops it) and its movie
  // arrives as the shared entity; a generated movie is paused, remembering
  // whether it was playing so re-entry resumes it.
  function releaseEvolutionOnLeave() {
    invalidateEvolutionView('project-evolution-view-released');
    if (!state.generating) {
      // The page that drives the movie resumes it; the others follow it again.
      state.resumePlayback = state.resumePlayback || (state.playing && !state.follows);
    }
    stop();
    root.CodeXRAnalysisSurfaceRuntime?.preserveModeRoots?.(MODE);
    setNodeVisible(refs.frameNameplate, false);
    syncDrillSchema(false);
    root.CodeXRMappingUiRuntime?.setMappingControlsEnabled?.(true, '');
    hidePlaybackOverlay();
    // Hand the chart entity targeting back to the scene: while a movie is
    // loaded the override points at the evolution chart, and leaving it in
    // place made the NORMAL analysis' chart switches and mapping applies land
    // on the parked movie chart. Re-entry re-claims it on the next frame
    // apply.
    root.CodeXRMappingUiRuntime?.setChartEntityIds?.([], { renormalize: false });
  }

  function registerCollaboration() {
    var runtimeClient = client();
    if (!runtimeClient) { return; }
    state.disposables.push(runtimeClient?.onMessage?.('project-evolution-references', handleReferences));
    state.disposables.push(runtimeClient?.onMessage?.('project-evolution-progress', handleProgress));
    state.disposables.push(runtimeClient?.onMessage?.('project-evolution-error', handleError));
    state.disposables.push(runtimeClient?.onMessage?.('project-evolution-cancelled', handleCancelled));
    state.disposables.push(runtimeClient?.onRefused?.(['project-evolution-cancel', 'project-evolution-clear'], function (reason) {
      setStatus(reason, 'error');
    }));
    state.disposables.push(runtimeClient?.onMessage?.('project-evolution-frame-applied', handleFrameApplied));
    state.disposables.push(runtimeClient?.onMessage?.('project-evolution-cleared', function (message) {
      applyClearedState(unwrapPayload(message).message || 'Project evolution movie cleared.');
    }));
    registerSharedMovie(runtimeClient);
    runtimeClient?.registerEntityRuntime?.({
      entityKind: ENTITY_KIND,
      entityId: ENTITY_ID,
      applySharedState: applySharedState,
      publishInitialSharedState: function () {},
      handleCollaborationMessage: function (message) {
        if (message.type === 'entity-removed') {
          applyClearedState('Project evolution movie cleared.');
        }
      }
    });
  }

  function autoInit() {
    if (state.initialized || !doc()) { return; }
    state.initialized = true;
    state.unregisterLifecycle = root.CodeXRAnalysisModeRuntime?.register?.(MODE, {
      mappingContextId: MODE,
      // A frame can legitimately take a while (component waits, the frame
      // apply and the containment settle are each bounded); past this the
      // switcher reports the mode as failed instead of waiting forever.
      activateTimeoutMs: 90000,
      captureState: captureEvolutionState,
      restoreState: function (activation) {
        if (activation?.token?.isCurrent && !activation.token.isCurrent()) {
          return;
        }
        restoreEvolutionState(activation?.savedState);
      },
      activate: function (activation) {
        if (activation?.token?.isCurrent && !activation.token.isCurrent()) {
          return false;
        }
        state.viewGeneration += 1;
        var viewGeneration = state.viewGeneration;
        root.CodeXRAnalysisSurfaceRuntime?.activateMode?.(MODE);
        state.activeChartId = state.activeChartId || getDefaultChartId();
        var mappingState = root.CodeXRMappingUiRuntime?.getState?.() || {};
        if (mappingState.chartId !== state.activeChartId && root.CodeXRMappingUiRuntime?.selectChart) {
          // UI-only: the movie pipeline applies the chart to ITS entity when
          // a frame lands. A full switch here ran while the resolved chart
          // ids still pointed at the parked NORMAL chart and converted it.
          root.CodeXRMappingUiRuntime?.selectChart(state.activeChartId, { applyToEntities: false });
        }
        // Same route the resolver below picks: with a movie, land on the
        // Field Mapping view (chart/axes left, movie companion right) —
        // without one, on the timeline selection panel.
        var activateView = state.result ? 'project-evolution.mapping' : 'project-evolution';
        root.CodeXRAnalysisControllerRuntime?.showView?.(activateView, {
          mode: MODE,
          reason: 'project-evolution-activate',
          mappingContextId: MODE
        }) || root.CodeXRMappingUiRuntime?.showPanelView?.(state.result ? 'mapping' : MODE);
        syncDrillSchema(true);
        if (!state.references) {
          client()?.sendMessage?.('project-evolution-references-request', {});
        }
        if (!state.result) {
          clearChartVisualization();
          buildPanel();
          render();
          return true;
        }
        // Reclaim the preserved surface immediately. The bridge refresh below
        // may take several seconds, but the already-rendered frame is valid
        // saved state and must be visible as soon as the mode owns the table.
        var currentFrame = state.result.frames?.[state.frameIndex];
        // A pipeline that failed half-way leaves the root without a chart;
        // that is no preserved frame, and seek() below rebuilds it. Before,
        // this threw and every later entry bounced to the selector
        // (LIFECYCLE-4).
        if (currentFrame && refs.evolutionRoot && refs.evolutionChart) {
          ensureEvolutionRoot(currentFrame);
          refs.evolutionChart.setAttribute?.('visible', true);
          root.CodeXRMappingUiRuntime?.setChartEntityIds?.(
            getChartEntities().map(function (chart) { return chart.id; }).filter(Boolean),
            { renormalize: false }
          );
          updateFrameNameplate(currentFrame);
          updatePlaybackOverlay(currentFrame, state.result.frames.length, false);
        }
        // A preserved pipeline already represents this exact frame. Re-entry
        // remounts it without a server request or datasource refresh.
        var hasPreservedFrame = !!(
          refs.evolutionRoot
          && refs.evolutionDataSource
          && refs.evolutionTreeBuilder
          && refs.evolutionChart
          && !state.frameLanding
          && Number(state.appliedResultRevision) === Number(state.result.revision)
          && Number(state.appliedFrameIndex) === Number(state.frameIndex)
        );
        var activation = hasPreservedFrame
          ? Promise.resolve(waitForEvolutionContainmentStable(viewGeneration))
          : Promise.resolve(seek(state.frameIndex, viewGeneration, true));
        return activation.then(function (applied) {
          if (!isEvolutionViewCurrent(viewGeneration)) {
            return false;
          }
          if (applied) {
            tryResumePlayback();
          } else {
            state.resumePlayback = false;
          }
          sharedMovie?.retry();
          return applied;
        });
      },
      deactivate: function () {
        releaseEvolutionOnLeave();
      },
      // With a generated movie the mode lives on the Field Mapping view
      // (mapping controls + movie companion); otherwise on its selection
      // panel. getDefaultControllerViewForMode and the authoritative server
      // echo both consult this, so local and echoed routing cannot disagree
      // — same contract as historical-compare.
      resolveControllerView: function () {
        return state.result ? 'project-evolution.mapping' : 'project-evolution';
      }
    }) || null;
    registerModeOption();
    buildPanel();
    void configureAvailability();
    registerCollaboration();
    doc().addEventListener?.('codexr-mapping-confirmed', onMappingConfirmed);
  }

  var runtime = {
    autoInit: autoInit,
    openSelection: openSelection,
    start: startSelectedTimeline,
    clear: clearMovie,
    play: function () { return movieByPerson(play); },
    pause: function () { return movieByPerson(stop); },
    seek: function (index) { return movieByPerson(seek, index); },
    // The panel's own transport, for voice commands (#619): the same calls its buttons make.
    togglePlay: togglePlayByPerson,
    nextFrame: nextFrameByPerson,
    previousFrame: previousFrameByPerson,
    setSpeed: function (speed) { return movieByPerson(setSpeed, speed); },
    __testing: {
      // The movie of one file or folder (drilledMovie.js).
      drilled: { state: state, refs: refs, syncDrillSchema: syncDrillSchema, wholeMovieChartId: wholeMovieChartId, showMissingTarget: showMissingTarget },
      // Health strip (#654).
      healthHudModel: healthHudModel,
      healthOfDataset: healthOfDataset,
      frameTimeMs: frameTimeMs,
      healthDatasetUrl: healthDatasetUrl,
      requestHealth: requestHealth,
      overlayBackgroundLayout: overlayBackgroundLayout,
      timelineTickFrames: timelineTickFrames,
      stop: stop,
      setStatus: setStatus,
      getStatus: function () { return state.status; },
      isHierarchicalBoatsChart: isHierarchicalBoatsChart,
      frameUrlWithCache: frameUrlWithCache,
      // Timeline strip click -> frame (null = ignore the click).
      timelineClickFrame: timelineClickFrame,
      bridgeUrl: bridgeUrl,
      projectEvolutionContainmentProfile: projectEvolutionContainmentProfile,
      getActiveMappingForChart: getActiveMappingForChart,
      getSuggestedAutoOrderById: getSuggestedAutoOrderById,
      // Declarative chart construction is exercised directly so the movie
      // cannot regress to cloning the parked Single chart.
      buildEvolutionChart: buildEvolutionChart,
      namespaceEvolutionTreeNodes: namespaceEvolutionTreeNodes,
      getDefaultChartId: getDefaultChartId,
      getActiveChartId: getActiveChartId,
      releaseEvolutionVisualization: releaseEvolutionVisualization,
      // The passive-entity contract (a movie snapshot must never steal the
      // table from another mode) is asserted by CALLING this, not by reading
      // its source.
      applySharedState: applySharedState,
      // Offline movie generation from exported git payloads: asserted by
      // building frames for each timeline mode, not by reading source.
      buildOfflineFrames: buildOfflineFrames,
      synthesizeOfflineEvolutionReferences: synthesizeOfflineEvolutionReferences
    },
    getState: function () {
      return {
        availability: state.availability,
        status: state.status,
        result: state.result,
        frameIndex: state.frameIndex,
        playing: state.playing,
        follows: state.follows,
        speed: state.speed,
        // Interlock observability: which safety state is holding playback.
        generating: state.generating,
        applyingMapping: state.applyingMapping,
        resumePlayback: state.resumePlayback,
        appliedFrameIndex: state.appliedFrameIndex,
        appliedResultRevision: state.appliedResultRevision
      };
    },
    // Anomaly markers (#622): detected on the host, shipped in result.anomalies.
    nextAnomaly: nextAnomaly,
    previousAnomaly: previousAnomaly,
    jumpToAnomalyFrame: jumpToAnomalyFrame,
    getAnomalyState: getAnomalyState,
    // Fly to (#635): voice "focus on" and the anomaly list.
    flyToFiles: flyToEvolutionFiles,
    focusAnomaly: focusAnomaly,
    listFiles: evolutionFileNames,
    destroy: function () {
      stop();
      releaseEvolutionVisualization();
      state.disposables.forEach(function (dispose) { dispose?.(); });
      state.disposables = [];
      doc().removeEventListener?.('codexr-mapping-confirmed', onMappingConfirmed);
      state.unregisterModeOption?.();
      state.unregisterLifecycle?.();
      state.unregisterPanelView?.();
      state.unregisterMappingCompanion?.();
      state.unregisterMappingCompanion = null;
      refs.companionRoot = null;
      // The overlay only exists once playback has run at least once.
      refs.playbackOverlay?.parentNode?.removeChild?.(refs.playbackOverlay);
      refs.playbackOverlay = null;
      state.initialized = false;
    }
  };

  if (doc()) {
    if (doc().readyState === 'loading') {
      doc().addEventListener('DOMContentLoaded', autoInit, { once: true });
    } else {
      autoInit();
    }
  }
  root.CodeXRProjectEvolutionRuntime = runtime;
})(typeof window !== 'undefined' ? window : this);
