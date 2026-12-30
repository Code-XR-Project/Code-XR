// == projectEvolutionRuntime.js | framePlaybackEngine (assembled per manifest.json) ==
  function bridgeUrl() {
    return String(state.result?.bridgeUrl || (state.result?.revision
      ? '/evolution/revision-' + state.result.revision + '/data.json'
      : ''));
  }

  // Every frame is loaded by its own immutable URL, online as offline
  // (EVO-5). The shared data.json "bridge" the server used to copy each frame
  // into raced between players; it stays only as the fallback for a movie
  // whose frames carry no url (1.2.0 exports, harness fixtures).
  function frameUrlWithCache(frame, rawUrl) {
    var raw = client()?.isOfflineExport?.()
      ? String(frame.url || '')
      : String(frame.url || rawUrl || bridgeUrl() || '');
    if (!raw) { return ''; }
    var separator = raw.indexOf('?') === -1 ? '?' : '&';
    return raw + separator
      + 'revision=' + encodeURIComponent(String(state.result?.revision || ''))
      + '&frame=' + encodeURIComponent(String((frame.index || 0) + 1))
      + '&t=' + Date.now();
  }

  async function applyEvolutionChartSelection(chartChanged, viewGeneration) {
    if (!isEvolutionViewCurrent(viewGeneration) || state.playing) {
      return false;
    }
    if (chartChanged) {
      releaseEvolutionChart();
    }
    var frame = state.result?.frames?.[state.frameIndex];
    var currentUrl = refs.evolutionDataSource?.getAttribute?.(
      'data-codexr-evolution-url'
    ) || frameUrlWithCache(frame || {}, '');
    var pipeline = await ensureDeclarativeEvolutionPipeline(
      frame,
      currentUrl,
      viewGeneration
    );
    if (!pipeline || !isEvolutionViewCurrent(viewGeneration)) {
      return false;
    }
    beginEvolutionDataTransition('project-evolution-chart-selection');
    // EVO-16: a throw between begin and finish (Babia, the mapping step, the
    // containment) must not leave the chart hidden and uncontained.
    var transitionSettled = false;
    try {
      if (!chartChanged && !configureEvolutionChart(pipeline.chart, pipeline.chartId)) {
        transitionSettled = true;
        cancelEvolutionDataTransition('project-evolution-chart-selection-cancelled');
        return false;
      }
      await nextRenderFrame();
      await waitForEvolutionChartAnimation(
        pipeline.chart,
        pipeline.componentName,
        state.dataRefreshGeneration,
        viewGeneration
      );
      if (!isEvolutionViewCurrent(viewGeneration)) {
        transitionSettled = true;
        cancelEvolutionDataTransition('project-evolution-chart-selection-cancelled');
        return false;
      }
      transitionSettled = true;
      finishEvolutionDataTransition('project-evolution-chart-selection');
    } finally {
      if (!transitionSettled) {
        cancelEvolutionDataTransition('project-evolution-chart-selection-failed');
      }
    }
    await waitForEvolutionContainmentStable(viewGeneration);
    return isEvolutionViewCurrent(viewGeneration);
  }

  async function applyBridgeFrameToChart(frame, appliedBridgeUrl) {
    var requestedViewGeneration = arguments.length > 2
      ? arguments[2]
      : state.viewGeneration;
    var viewGeneration = Number.isFinite(Number(requestedViewGeneration))
      ? Number(requestedViewGeneration)
      : state.viewGeneration;
    if (!isEvolutionViewCurrent(viewGeneration)) {
      return false;
    }
    var frameUrl = frameUrlWithCache(frame, appliedBridgeUrl);
    if (!frameUrl) {
      setStatus('This evolution movie has no bridge data URL.', 'error');
      return false;
    }
    var previousData = getEvolutionDataBuffer()?.data;
    var pipeline = await ensureDeclarativeEvolutionPipeline(
      frame,
      frameUrl,
      viewGeneration
    );
    if (!pipeline || !isEvolutionViewCurrent(viewGeneration)) {
      return false;
    }
    var previousTransition = pipeline.dataSourceCreated
      ? null
      : captureEvolutionChartTransition(
        pipeline.chart,
        pipeline.componentName
      );
    beginEvolutionDataTransition('project-evolution-frame');
    var transitionSettled = false;
    var cancelTransition = function (reason) {
      transitionSettled = true;
      cancelEvolutionDataTransition(reason);
    };
    // Another frame was asked for meanwhile (somebody else's, or this
    // person's next one): that one owns the chart and its transition now.
    var superseded = function () { return !!refreshGeneration && refreshGeneration !== state.dataRefreshGeneration; };
    try {
      state.frameLanding = true;
      var refreshGeneration = pipeline.dataSourceCreated
        ? beginInitialEvolutionDataLoad(frameUrl)
        : refreshEvolutionDataSource(frameUrl);
      if (!refreshGeneration) {
        cancelTransition('project-evolution-frame-cancelled');
        return false;
      }
      var refreshed = await waitForEvolutionDataRefresh(
        refreshGeneration,
        previousData,
        viewGeneration,
        8000,
        pipeline.dataSourceCreated
      );
      if (superseded()) { return false; }
      if (!refreshed || !isEvolutionViewCurrent(viewGeneration)) {
        cancelTransition('project-evolution-frame-refresh-failed');
        if (isEvolutionViewCurrent(viewGeneration)) {
          setStatus('Project evolution data could not be refreshed.', 'error');
          if (refreshGeneration === state.dataRefreshGeneration) { landLateFrame(frame, refreshGeneration, previousData, viewGeneration); }
        }
        return false;
      }
      var animated = await waitForEvolutionChartAnimation(
        pipeline.chart,
        pipeline.componentName,
        refreshGeneration,
        viewGeneration,
        previousTransition
      );
      if (superseded()) { return false; }
      if (!animated || !isEvolutionViewCurrent(viewGeneration)) {
        cancelTransition('project-evolution-frame-animation-cancelled');
        if (isEvolutionViewCurrent(viewGeneration)) {
          setStatus('Project evolution chart did not consume the new frame.', 'error');
        }
        return false;
      }
      transitionSettled = true;
      finishEvolutionDataTransition('project-evolution-frame');
    } finally {
      // EVO-16: same guarantee as the chart selection above.
      if (!transitionSettled && !superseded()) {
        cancelEvolutionDataTransition('project-evolution-frame-failed');
      }
    }
    await waitForEvolutionContainmentStable(viewGeneration);
    if (superseded() || !isEvolutionViewCurrent(viewGeneration)) {
      return false;
    }
    frameLanded(frame);
    return true;
  }

  function frameLanded(frame) {
    state.frameLanding = false;
    state.appliedFrameIndex = Number(frame.index) || 0;
    state.appliedResultRevision = Number(state.result?.revision) || 0;
  }

  /** The chart draws the rows whenever they arrive: the frame is titled then (#1475), unless another one was asked for. */
  function landLateFrame(frame, generation, previousData, viewGeneration) {
    void waitForEvolutionDataRefresh(generation, previousData, viewGeneration, LATE_FRAME_MS).then(function (arrived) {
      if (!arrived) { return; }
      frameLanded(frame);
      setStatus('', 'info');
      showFrame(frame);
    });
  }

  /** Everything around the chart that says which commit it is. */
  function showFrame(frame) {
    render();
    refreshAnomalyHighlight();
    updateFrameNameplate(frame);
    showMissingTarget(frame);
    updatePlaybackOverlay(frame, state.result.frames.length, state.playing);
  }

  function requestBridgeFrame(frameIndex) {
    var revision = state.result.revision;
    if (!revision) {
      return Promise.reject(new Error('project-evolution-missing-revision'));
    }
    if (state.pendingFrameApply?.reject) {
      if (state.pendingFrameApply?.requestId) {
        state.supersededFrameApplyIds[state.pendingFrameApply.requestId] = true;
      }
      state.pendingFrameApply.reject(Object.assign(
        new Error('project-evolution-frame-apply-superseded'),
        { code: 'project-evolution-frame-apply-superseded' }
      ));
    }
    var runtimeClient = client();
    if (runtimeClient?.isOfflineExport?.()) {
      return Promise.resolve({
        revision: revision,
        frameIndex: frameIndex,
        bridgeUrl: ''
      });
    }
    if (!runtimeClient?.sendMessage) {
      return Promise.resolve({
        revision: revision,
        frameIndex: frameIndex,
        bridgeUrl: bridgeUrl()
      });
    }
    return new Promise(function (resolve, reject) {
      var requestId = state.frameApplyTag + '-' + (++state.frameApplyRequestId) + '-' + Date.now();
      var timeoutId = root.setTimeout(function () {
        if (
          state.pendingFrameApply?.frameIndex === frameIndex
          && state.pendingFrameApply?.revision === revision
          && state.pendingFrameApply?.requestId === requestId
        ) {
          state.pendingFrameApply = null;
          reject(Object.assign(
            new Error('project-evolution-frame-apply-timeout'),
            { code: 'project-evolution-frame-apply-timeout' }
          ));
        }
      }, 8000);
      state.pendingFrameApply = {
        revision: revision,
        frameIndex: frameIndex,
        requestId: requestId,
        resolve: function (payload) {
          root.clearTimeout?.(timeoutId);
          resolve(payload);
        },
        reject: function (error) {
          root.clearTimeout?.(timeoutId);
          reject(error);
        }
      };
      var sent = runtimeClient?.sendMessage('project-evolution-apply-frame', {
        revision: revision,
        frameIndex: frameIndex,
        requestId: requestId
      });
      if (sent === false) {
        state.pendingFrameApply = null;
        root.clearTimeout?.(timeoutId);
        reject(Object.assign(
          new Error('project-evolution-frame-apply-unavailable'),
          { code: 'project-evolution-frame-apply-unavailable' }
        ));
      }
    });
  }

  function waitForFrameStable(generation) {
    var ids = getEvolutionContainmentIds();
    var wait = root.CodeXRAnalysisTableRuntime?.waitForChartsStable;
    var promise = typeof wait === 'function' && ids.length
      ? wait(ids, { timeoutMs: 12000, pollMs: 160, stablePasses: 2 })
      : Promise.resolve(true);
    return Promise.resolve(promise).catch(function () {
      if (state.playing && generation === state.playbackGeneration) {
        setStatus('Chart did not report stable in time; continuing playback.', 'info');
      }
    });
  }

  function waitOneSecond() {
    return new Promise(function (resolve) { root.setTimeout(resolve, 1000); });
  }

  async function waitBeforeNextFrame(generation) {
    if (state.frameIndex >= (state.result.frames || []).length - 1) {
      return;
    }
    setCountdownSeconds(0);
    setStatus('Waiting for chart animation to settle...', 'info');
    await waitForFrameStable(generation);
    var seconds = Math.max(
      1,
      Math.round((state.settleDelayMs || 2200) / 1000 / Math.max(0.25, state.speed))
    );
    while (
      seconds > 0
      && state.playing
      && generation === state.playbackGeneration
    ) {
      setCountdownSeconds(seconds);
      setStatus('Next frame in ' + seconds + 's...', 'info');
      await waitOneSecond();
      seconds -= 1;
    }
    setCountdownSeconds(0);
  }

  function setCountdownSeconds(seconds) {
    state.nextFrameSeconds = Math.max(0, Number(seconds) || 0);
    renderMovieCompanion();
  }

  /** `quiet`: this page alone catches up (it has just opened the movie); nobody else moves. */
  async function seek(index, requestedViewGeneration, quiet) {
    var viewGeneration = Number.isFinite(Number(requestedViewGeneration))
      ? Number(requestedViewGeneration)
      : state.viewGeneration;
    var frames = state.result?.frames || [];
    if (
      state.applyingMapping
      || !frames.length
      || !isEvolutionViewCurrent(viewGeneration)
    ) {
      return false;
    }
    state.frameIndex = Math.max(0, Math.min(frames.length - 1, Number(index) || 0));
    if (state.frameIndex !== state.appliedFrameIndex) {
      // The previous frame's anomaly highlight never outlives it (#622).
      clearAnomalyHighlight();
    }
    releaseAnomalyStatus(state.frameIndex);
    var requestedFrameIndex = state.frameIndex;
    state.seekInFlight += 1;
    try {
      return await seekFrame(requestedFrameIndex, viewGeneration, frames, quiet);
    } finally {
      state.seekInFlight = Math.max(0, state.seekInFlight - 1);
    }
  }

  async function seekFrame(requestedFrameIndex, viewGeneration, frames, quiet) {
    var applied = null;
    try {
      applied = quiet && frames[requestedFrameIndex]?.url
        ? { frameUrl: '' }
        : await requestBridgeFrame(requestedFrameIndex);
    } catch (error) {
      if (
        error.code === 'project-evolution-frame-apply-superseded'
        || error.message === 'project-evolution-frame-apply-superseded'
        || error.code === 'project-evolution-view-released'
        || error.message === 'project-evolution-view-released'
      ) {
        return false;
      }
      setStatus(
        error instanceof Error
          ? error.message
          : 'Project evolution frame could not be applied.',
        'error'
      );
      return false;
    }
    if (
      requestedFrameIndex !== state.frameIndex
      || !isEvolutionViewCurrent(viewGeneration)
    ) {
      return false;
    }
    var appliedToChart = await applyBridgeFrameToChart(
      frames[requestedFrameIndex],
      applied.frameUrl || applied.bridgeUrl,
      viewGeneration
    );
    if (!appliedToChart || !isEvolutionViewCurrent(viewGeneration)) {
      return false;
    }
    showFrame(frames[requestedFrameIndex]);
    return isEvolutionViewCurrent(viewGeneration);
  }

  async function scheduleNext(generation) {
    clearTimeout(state.timer);
    await waitBeforeNextFrame(generation);
    if (!state.playing || generation !== state.playbackGeneration) { return; }
    if (state.frameIndex >= (state.result.frames || []).length - 1) {
      state.playing = false;
      state.playbackGeneration += 1;
      clearTimeout(state.timer);
      state.timer = null;
      hidePlaybackOverlay();
      setStatus('Project evolution finished.', 'info');
      render();
      sharedMovie?.beat();
      return;
    }
    void seek(state.frameIndex + 1).then(function () {
      if (state.playing && generation === state.playbackGeneration) {
        void scheduleNext(generation);
      }
    });
  }
