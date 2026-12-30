// == agentFlowRuntime.js | datasetAndProtocol (assembled per manifest.json; see COMPONENTS.md) ==
  // Room protocol and the shared 'agent-flow' entity.
  //   client -> server: agent-flow-sources-request {}, agent-flow-open { sourceId },
  //                     agent-flow-close {}, agent-flow-delete { sourceId } (#1139)
  //   server -> client: agent-flow-sources { sources, activeSourceId },
  //                     agent-flow-error { message }, agent-flow-deleted { sourceId }
  //   entity (agent-flow/main): { status, revision, datasetUrl, sourceId, live, message?, sourcesRevision? }
  // Passive mode-entity contract (COMPONENTS.md): the entity carries data,
  // never intent. It renders only while this mode is active or activating and
  // never changes the mode.

  function isAgentFlowActiveOrActivating() {
    var modeState = root.CodeXRAnalysisModeRuntime?.getState?.();
    if (modeState?.transitioning) { return modeState.pendingTransitionMode === MODE; }
    return modeState?.mode === MODE;
  }

  function unwrapPayload(message) {
    return message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
  }

  function requestSources() {
    var connection = client();
    state.sourcesRequested = true;
    if (connection?.isOfflineExport?.()) {
      setStatus('This exported copy replays the session it was exported with.', false);
      renderPanel();
      return false;
    }
    if (!connection?.sendMessage) {
      setStatus('Agent sessions are unavailable: no collaboration channel.', true);
      renderPanel();
      return false;
    }
    connection.sendMessage('agent-flow-sources-request', {});
    setStatus('Looking for agent sessions...', false);
    renderPanel();
    return true;
  }

  function openSource(sourceId) {
    if (!sourceId) { return false; }
    var connection = client();
    if (!connection?.sendMessage || connection.isOfflineExport?.()) {
      setStatus('Opening another session needs the live Code-XR session.', true);
      return false;
    }
    // #1128: a replay file opened on this screen gives way to the chosen session.
    leaveLocalReplay();
    connection.sendMessage('agent-flow-open', { sourceId: String(sourceId) });
    state.activeSourceId = String(sourceId);
    setStatus('Opening the agent session...', false);
    renderPanel();
    return true;
  }

  /** True when a session row may offer Delete (#1139): a Claude Code chat that has ended, on this machine's own page. */
  function canDeleteSource(source) {
    return !!source && source.kind === 'claude-code' && !source.live && isLocalViewer();
  }

  /** First click on a row's Delete: the row asks for confirmation. */
  function askDeleteSourceAt(rowIndex) {
    var source = refs.pageSources?.[rowIndex];
    if (!canDeleteSource(source)) { return false; }
    state.confirmDeleteId = source.id;
    renderPanel();
    return true;
  }

  function cancelDeleteSource() {
    state.confirmDeleteId = null;
    renderPanel();
  }

  /** "Yes" on the confirmation: the host deletes the chat's files and sends the fresh list. */
  function deleteSource(sourceId) {
    state.confirmDeleteId = null;
    var connection = client();
    if (!sourceId || !connection?.sendMessage || connection.isOfflineExport?.()) {
      setStatus('Deleting a chat needs the live Code-XR session.', true);
      renderPanel();
      return false;
    }
    connection.sendMessage('agent-flow-delete', { sourceId: String(sourceId) });
    setStatus('Deleting the chat...', false);
    renderPanel();
    return true;
  }

  function handleDeleted(message) {
    var sourceId = unwrapPayload(message).sourceId;
    state.sources = state.sources.filter(function (source) { return source.id !== sourceId; });
    if (state.activeSourceId === sourceId) { state.activeSourceId = null; }
    setStatus('Chat deleted.', false);
    renderPanel();
  }

  function openSourceAt(rowIndex) {
    var source = refs.pageSources?.[rowIndex];
    return source ? openSource(source.id) : false;
  }

  /** The shared session is closed on the computer that runs Code-XR; a replay file, on the page that opened it. */
  function canCloseSession() {
    return !!state.localReplay || (isLocalViewer() && (!!state.entity?.sourceId || !!state.dataset));
  }

  var CLOSING_TEXT = 'Closing the session...';

  function closeSession() {
    state.playback?.pause();
    // #1128: Close on a replay file opened here goes back to the shared session.
    if (leaveLocalReplay()) { renderPanel(); return; }
    var connection = client();
    if (connection?.sendMessage && !connection.isOfflineExport?.()) {
      connection.sendMessage('agent-flow-close', {});
      setStatus(CLOSING_TEXT, false);
    }
    renderPanel();
  }

  /** With a session on the table, an empty list is one that is not shown here (a guest's), not a folder without sessions (#1479). */
  function noSessionsText() {
    return state.dataset || state.entity?.sourceId ? '' : 'No agent sessions found for this folder yet.';
  }

  function handleSources(message) {
    var payload = unwrapPayload(message);
    state.sources = Array.isArray(payload.sources) ? payload.sources.filter(function (source) { return source && source.id; }) : [];
    if (payload.activeSourceId !== undefined) { state.activeSourceId = payload.activeSourceId || null; }
    state.sourcesRequested = true;
    if (state.confirmDeleteId && !state.sources.some(function (source) { return source.id === state.confirmDeleteId && canDeleteSource(source); })) { state.confirmDeleteId = null; }
    // A refreshed list keeps the "Chat deleted." note; any other status is cleared.
    if (state.status !== 'Chat deleted.' || !state.sources.length) { setStatus(state.sources.length ? '' : noSessionsText(), false); }
    if (!state.dataset && state.active) { showIdleHint(); }
    renderPanel();
  }

  function handleError(message) {
    state.confirmDeleteId = null;
    var failure = unwrapPayload(message).message || 'The agent session could not be opened.';
    // A session that was refused is not the one on the table.
    state.activeSourceId = state.entity?.sourceId || null;
    setStatus(failure, true);
    failMetricsWait(failure);
    if (!state.dataset && state.active) { showHint('Agent flow', failure, true); }
    renderPanel();
  }

  function normalizeEntity(payload) {
    var source = payload?.state && typeof payload.state === 'object' ? payload.state : payload;
    if (!source || typeof source !== 'object') { return null; }
    return {
      status: ['idle', 'loading', 'ready', 'error'].indexOf(source.status) >= 0 ? source.status : 'idle',
      revision: Number(source.revision) || 0,
      datasetUrl: source.datasetUrl ? String(source.datasetUrl) : null,
      sourceId: source.sourceId ? String(source.sourceId) : null,
      live: source.live === true,
      waiting: ['permission', 'answer', 'person'].indexOf(source.waiting) >= 0 ? source.waiting : '',
      message: source.message ? String(source.message) : '',
      sourcesRevision: Number(source.sourcesRevision) || 0,
      replay: normalizeReplay(source.replay)
    };
  }

  /** #1148: a replay the host asked for: { turns, at (epoch ms) }, or null. */
  function normalizeReplay(value) {
    var turns = Math.floor(Number(value?.turns));
    var at = Number(value?.at);
    return turns >= 1 && at > 0 ? { turns: turns, at: at } : null;
  }

  function showIdleHint() {
    var detail = state.sources.length
      ? state.sources.length + ' session' + (state.sources.length === 1 ? '' : 's') + ' found. Choose one in the Agent flow panel.'
      : 'Sessions from Claude Code, Codex or the Code-XR IDE on this folder are listed there.';
    showHint('Pick an agent session in the controller', detail, false);
  }

  function showIdle() {
    disposeCurrentView();
    // A download on its way is of the session that was just closed.
    state.loadGeneration += 1;
    state.activeSourceId = null;
    if (state.status === CLOSING_TEXT) { setStatus('', false); }
    state.dataset = null;
    state.loadedUrl = null;
    state.playback?.reset(-1);
    showIdleHint();
    renderPanel();
  }

  /** Applies the room entity; a no-op on the table unless the mode is showing. */
  function applySharedState(payload, options) {
    var previous = state.entity;
    state.entity = normalizeEntity(payload);
    // A chat was started or deleted: a list already shown is asked for again, quietly.
    if (previous && state.entity && previous.sourcesRevision !== state.entity.sourcesRevision && state.sourcesRequested) {
      var connection = client();
      if (connection?.sendMessage && !connection.isOfflineExport?.()) { connection.sendMessage('agent-flow-sources-request', {}); }
    }
    if (state.entity?.sourceId) { state.activeSourceId = state.entity.sourceId; }
    renderTableAlert(view);
    if (!isAgentFlowActiveOrActivating() || !state.active) {
      renderPanel();
      return Promise.resolve(false);
    }
    return syncEntity(options);
  }

  function syncEntity(options) {
    return syncDataset(options).then(function (drawn) {
      startAskedReplay();
      return drawn;
    });
  }

  // A page opened by the request itself takes some seconds to join; one that
  // joins later (a reload, a guest's) must not replay an old request.
  var REPLAY_REQUEST_MS = 60000;
  var ASKED_REPLAY_MAX_GAP_MS = 2500;

  /** The step the last `turns` turns with steps start at; -1 without any. */
  function replayStart(timeline, turns) {
    var starts = (timeline?.turnStarts || []).slice().sort(function (a, b) { return a - b; });
    return starts.length ? starts[Math.max(0, starts.length - turns)] : -1;
  }

  /**
   * #1148 (`/code-xr replay [n]`): plays the last turns once per request, on
   * the pages of this computer. It travels in the entity, so a page still
   * loading finds it when its city is drawn.
   */
  function startAskedReplay() {
    var request = state.entity?.replay;
    // A replay file opened on this screen (#1128) is what is shown: an asked replay would play it instead.
    // Nor in the middle of a recording, which would have the jump in it (#1479).
    if (state.localReplay || isRecording()) { return false; }
    if (!request || request.at === state.replayedAt) { return false; }
    if (!common()?.isHostComputerPage?.() || Date.now() - request.at > REPLAY_REQUEST_MS) {
      state.replayedAt = request.at;
      return false;
    }
    // Not this session's city yet: the next dataset asks again.
    if (!view || state.entity.status !== 'ready') { return false; }
    var start = replayStart(view.timeline, request.turns);
    if (start < 0) { return false; }
    state.replayedAt = request.at;
    state.playback.seek(start - 1);
    // Claude can think for a minute between two steps: at the real pace the
    // replay looks stuck on its first step (#1150). Everyone watches it (#1177).
    return playbackByPerson('play', ASKED_REPLAY_MAX_GAP_MS);
  }

  function syncDataset(options) {
    // #1128: a replay file opened on this screen stays until it is closed.
    if (state.localReplay) {
      ensureView();
      renderPanel();
      return Promise.resolve(true);
    }
    var shared = state.entity;
    if (!shared || shared.status === 'idle') {
      showIdle();
      return Promise.resolve(false);
    }
    if (shared.status === 'error') {
      setStatus(shared.message || 'The agent session could not be read.', true);
      if (!view) { showHint('The agent session could not be read', shared.message, true); }
      renderPanel();
      return Promise.resolve(false);
    }
    if (shared.status === 'loading' || !shared.datasetUrl) {
      // A session is being opened. A guest cannot tell it from the one before: both have the same id there.
      state.loadGeneration += 1;
      setStatus(shared.message || 'Reading the agent session...', false);
      if (!view) { showHint('Reading the agent session...', shared.message, false); }
      renderPanel();
      return Promise.resolve(false);
    }
    if (state.dataset && state.loadedUrl === shared.datasetUrl && state.dataset.revision === shared.revision) {
      ensureView();
      return Promise.resolve(true);
    }
    return loadDataset(shared, options);
  }

  // A download that takes longer hangs: the next revision does not wait for it.
  var DOWNLOAD_LIMIT_MS = 120000;

  /**
   * One download per session at a time: a live session can publish faster
   * than a slow link downloads, and dropping each download for the next one
   * showed nothing until the agent stopped. The one on its way is drawn, and
   * then the newest revision is asked for.
   */
  function loadDataset(shared, options) {
    var running = state.download;
    if (running && !options?.signal && running.sourceId === shared.sourceId && running.generation === state.loadGeneration
      && Date.now() - running.since < DOWNLOAD_LIMIT_MS) {
      running.next = running.next || running.done.then(function () {
        return state.active && running.generation === state.loadGeneration ? syncEntity() : false;
      });
      return running.next;
    }
    var download = { sourceId: shared.sourceId, since: Date.now(), next: null };
    download.done = fetchDataset(shared, options);
    download.generation = state.loadGeneration;
    // An activation that is given up takes its download with it.
    state.download = options?.signal ? null : download;
    var over = function () { if (state.download === download) { state.download = null; } };
    download.done.then(over, over);
    return download.done;
  }

  function fetchDataset(shared, options) {
    return common().loadModeDataset(state, shared, options, {
      normalize: normalizeDataset,
      wanted: function () { return state.active; },
      httpError: 'The agent session could not be loaded',
      invalid: 'The agent session data is not a valid Agent Flow dataset.',
      apply: function (dataset, raw) {
        state.loadedUrl = shared.datasetUrl;
        state.loadError = null;
        // #1128: kept as the server wrote it, for Export replay.
        state.rawDataset = raw;
        applyDataset(dataset);
      },
      fail: function (message) {
        state.loadError = message;
        setStatus(message, true);
        if (!view) { showHint('The agent session could not be loaded', message, true); }
        renderPanel();
      }
    });
  }

  /**
   * Draws a dataset: a first one, a newer revision of the same session (live
   * append), or another session. Rebuilds the city only when the layout
   * changed; follows live steps when the playhead was at the end.
   */
  function applyDataset(input) {
    var dataset = input?.normalized ? input : normalizeDataset(input);
    if (!dataset) { return false; }
    dataset = withCityVariables(dataset, state.city);
    finishCityChange(view);
    var playback = state.playback;
    var before = playback.getState();
    var previous = view && state.dataset && state.dataset.session?.id === dataset.session?.id ? state.dataset : null;
    var plan = planLiveUpdate(previous, dataset, before.index, { followLive: before.followLive });
    state.dataset = dataset;
    playback.setLive(!!dataset.session.live);
    if (!state.active || !ensureRoot()) { return true; }
    var crewKept = false;
    var reading = -1;
    if (plan.rebuild || !view) {
      var carried = view?.refactor?.carry;
      var putBack = carried ? view.files[carried.file].floors[carried.floor].name : '';
      reading = turnBeingRead(view);
      disposeCurrentView();
      view = createView(refs.root, dataset);
    } else {
      crewKept = refreshViewDataset(dataset);
    }
    // Whatever was wrong before (a rebuild that failed) is over: this data is good.
    setStatus(dataset.warnings.length ? compact(dataset.warnings[0], 90) : '', false);
    if (putBack) { setStatus(putBack + '() was put back: the city was built again with new files. Nothing was sent.'); }
    showHint(dataset.steps.length ? '' : 'Waiting for the agent', dataset.steps.length ? '' : 'The session has no steps yet: they appear here as the agent works.', false);
    if (!plan.rebuild && before.playing && plan.animateFrom === null) {
      // A replay in progress (or a live session waiting at its end) keeps
      // playing; only the timeline grew or the data got fresher.
      if (!crewKept || !view.cityState || plan.index !== before.index) {
        // Rebuilt workers must be placed again, or every UFO stays gone and a
        // hop that died with its worker holds the transport forever (#465).
        playback.renumber(plan.index);
        renderAt(plan.index, { animate: false });
        return true;
      }
      if (!state.playback.getState().hopBusy) {
        // Nothing in flight: the fresher data (heights after a re-analysis,
        // overlays, pinned cards) is drawn now, not at the agent's next step (#465).
        applyHeights(view, view.cityState, false);
        updateOverlays(view, view.cityState);
        syncSite(view, view.cityState, view.workerInfo || workersAt(view.timeline, view.cityState.stepIndex));
        updateFloatingLabel(view, view.cityState);
        refreshLegends(view);
        // The run under the playhead may have ended: the tower shows how.
        updatePillarIdle(view, view.cityState.stepIndex);
      }
      updateTimelineLectern(view, view.cityState);
      renderPanel();
      return true;
    }
    playback.reset(plan.index);
    renderAt(plan.index, { animate: false });
    if (reading >= 0 && plan.index === before.index) { showTurnSummary(view, reading, 'manual'); }
    if (plan.animateFrom !== null) {
      playback.datasetGrew(plan.animateFrom, !dataset.session.live);
    } else if (before.catchingUp && playback.datasetGrew(plan.index + 1, !dataset.session.live)) {
      // On its way to the present when a new file moved the city: it keeps the hurry.
    } else if (before.playing && plan.index < dataset.steps.length - 1) {
      // The city was rebuilt (a file came or went) in the middle of a replay: it goes on (#1150).
      playback.play(before.maxGapMs, before.nextInMs ?? undefined);
    }
    renderPanel();
    if (plan.rebuild || !previous) { reopenSharedCards(); }
    return true;
  }

  /** Rebuilds the scene from the kept dataset (re-entry into the mode). */
  function ensureView() {
    if (!state.dataset || !state.active || !ensureRoot()) { return; }
    if (view) { return; }
    view = createView(refs.root, state.dataset);
    showHint(state.dataset.steps.length ? '' : 'Waiting for the agent', '', false);
    var index = Math.min(state.playback.getState().index, view.timeline.count - 1);
    state.playback.reset(index);
    renderAt(index, { animate: false });
    reopenSharedCards();
  }
