// == forecastRuntime.js | modeLifecycle (assembled per manifest.json; see COMPONENTS.md) ==
  // The dataset protocol (room entity -> fetch -> view), registration with the
  // analysis-mode switcher, the controller and the room; the public API.

  var FORECAST_UNAVAILABLE_REASON = 'Code forecast needs a folder or project analysis.';

  function finiteOr(value, fallback) {
    var number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function normalizeEntity(payload) {
    if (!payload || typeof payload !== 'object') { return null; }
    var status = ['idle', 'loading', 'ready', 'error'].indexOf(payload.status) >= 0 ? payload.status : 'idle';
    return {
      status: status,
      revision: finiteOr(payload.revision, 0),
      datasetUrl: typeof payload.datasetUrl === 'string' && payload.datasetUrl ? payload.datasetUrl : null,
      briefingUrl: typeof payload.briefingUrl === 'string' && payload.briefingUrl ? payload.briefingUrl : null,
      teamUrl: typeof payload.teamUrl === 'string' && payload.teamUrl ? payload.teamUrl : null,
      message: typeof payload.message === 'string' ? payload.message : ''
    };
  }

  /** A ForecastDataset made safe to draw, or null when it is not one. */
  function normalizeDataset(raw) {
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 1 || !Array.isArray(raw.files)) { return null; }
    var files = raw.files.filter(function (file) { return file && typeof file.path === 'string' && file.path; }).map(function (file, index, list) {
      return {
        path: file.path,
        loc: Math.max(0, finiteOr(file.loc, 0)),
        complexity: Number.isFinite(Number(file.complexity)) && file.complexity !== null ? Number(file.complexity) : null,
        pChange: Math.max(0, Math.min(1, finiteOr(file.pChange, 0))),
        pFix: Math.max(0, Math.min(1, finiteOr(file.pFix, 0))),
        rankChange: Math.max(1, finiteOr(file.rankChange, list.length)),
        rankFix: Math.max(1, finiteOr(file.rankFix, list.length)),
        weather: ['storm', 'rain', 'cloud', 'clear'].indexOf(file.weather) >= 0 ? file.weather : 'clear',
        recent: file.recent && typeof file.recent === 'object' ? file.recent : {},
        reasons: {
          change: Array.isArray(file.reasons?.change) ? file.reasons.change : [],
          fix: Array.isArray(file.reasons?.fix) ? file.reasons.fix : []
        },
        learned: normalizeLearnedFile(file.learned)
      };
    });
    var knowledge = normalizeKnowledge(raw.knowledge, raw.files, files);
    var climate = normalizeClimate(raw.climate, raw.files, files);
    return {
      knowledge: knowledge,
      climate: climate,
      status: raw.status === 'ready' ? 'ready' : 'insufficient-history',
      message: typeof raw.message === 'string' ? raw.message : '',
      rootName: String(raw.rootName || ''),
      revision: finiteOr(raw.revision, 0),
      history: raw.history && typeof raw.history === 'object' ? raw.history : {},
      models: raw.models && raw.models.change && raw.models.fix ? raw.models : null,
      metricsSource: raw.metricsSource === 'analysis' ? 'analysis' : 'git',
      health: normalizeHealth(raw.health),
      learned: normalizeLearned(raw.learned),
      files: files
    };
  }

  /** The fine-tuned failure predictor's view of one file (#1038), or null. */
  function normalizeLearnedFile(raw) {
    if (!raw || typeof raw !== 'object') { return null; }
    return {
      pFix: Math.max(0, Math.min(1, finiteOr(raw.pFix, 0))),
      pChange: Math.max(0, Math.min(1, finiteOr(raw.pChange, 0))),
      rankFix: Math.max(1, finiteOr(raw.rankFix, 1)),
      rankChange: Math.max(1, finiteOr(raw.rankChange, 1))
    };
  }

  /** The learned model attached to a forecast (#1038), or null; its back-test rows keep nulls as nulls. */
  function normalizeLearned(raw) {
    if (!raw || typeof raw !== 'object' || !raw.model || typeof raw.model !== 'object') { return null; }
    var scores = function (row) {
      row = row && typeof row === 'object' ? row : {};
      var num = function (value) { return Number.isFinite(Number(value)) && value !== null ? Number(value) : null; };
      return { precisionAt10: num(row.precisionAt10), recallAt10: num(row.recallAt10), auc: num(row.auc), averagePrecision: num(row.averagePrecision) };
    };
    var bt = raw.backtest && typeof raw.backtest === 'object' ? raw.backtest : null;
    return {
      label: String(raw.model.label || 'fine-tuned language model'),
      base: String(raw.model.base || ''),
      kind: raw.model.kind === 'lora' ? 'lora' : (raw.model.kind === 'hybrid' ? 'hybrid' : null),
      examples: finiteOr(raw.model.examples, 0),
      trainedAt: finiteOr(raw.model.trainedAt, 0),
      commitsSince: Number.isFinite(Number(raw.commitsSince)) && raw.commitsSince !== null ? Number(raw.commitsSince) : null,
      files: finiteOr(raw.files, 0),
      windowSize: Number(raw.windowSize) > 0 ? Number(raw.windowSize) : null,
      backtest: bt ? {
        folds: Array.isArray(bt.folds) ? bt.folds.length : 0,
        fix: scores(bt.fix), change: scores(bt.change),
        naive: { fix: scores(bt.naive?.fix), change: scores(bt.naive?.change) }
      } : null
    };
  }

  // ---- The view ----------------------------------------------------------------

  function createView(rootEl, dataset) {
    var T = three();
    var v = {
      dataset: dataset,
      files: dataset.files,
      disposables: [],
      hoverIndex: -1,
      group: new T.Group()
    };
    v.group.name = 'forecastCity';
    v.group.position.set(0, 0, CITY.z);
    rootEl.setObject3D('forecastCity', v.group);
    var buildingsEl = entity('a-entity', {
      class: RAYCAST_CLASS, 'data-codexr-interactive': 'true', position: '0 0 ' + CITY.z
    });
    rootEl.appendChild(buildingsEl);
    v.buildingsEl = buildingsEl;
    buildCity(v);
    buildWeather(v);
    buildOverlays(v);
    buildKnowledge(v);
    buildClimate(v);
    // #1010: the team history is bound to this city's files (a new forecast is a new city).
    rebindTeam(v);
    applyLayer(v);
    // Clicks pin a file (same as a row of the panel).
    var onClick = function (event) {
      var index = fileFromIntersection(event?.detail?.intersection);
      if (index < 0) { index = v.hoverIndex; }
      if (index < 0) { return; }
      event?.stopPropagation?.();
      state.focusPath = state.focusPath === v.files[index].path ? null : v.files[index].path;
      paintCity(v);
      showTooltip(v, index);
      renderPanel();
    };
    buildingsEl.addEventListener('click', onClick);
    v.unbind = function () { buildingsEl.removeEventListener('click', onClick); };
    if (!state.motion) { settleWeather(v); settleClimate(v); }
    return v;
  }

  function disposeCurrentView() {
    if (!view) { return; }
    stopTour('view');
    view.unbind?.();
    view.placer?.dispose();
    (view.overlayEls || []).forEach(function (node) { node.parentNode?.removeChild?.(node); });
    view.buildingsEl?.parentNode?.removeChild?.(view.buildingsEl);
    refs.root?.removeObject3D?.('forecastCity');
    disposeTracked(view);
    team.positioned = false;
    view = null;
  }

  function ensureView() {
    if (!state.dataset || !state.active || !ensureRoot()) { return; }
    if (view && view.dataset === state.dataset) { return; }
    disposeCurrentView();
    if (state.dataset.status !== 'ready' || !state.dataset.files.length) {
      showHint('No forecast for this folder', state.dataset.message || 'There is not enough Git history to learn from.');
      return;
    }
    showHint('', '');
    view = createView(refs.root, state.dataset);
    // #637: a file the editor asked to show before the city existed gets its tooltip now.
    if (state.focusPath) { showTooltip(view, view.files.findIndex(function (file) { return file.path === state.focusPath; })); }
    // #635: ...and the camera flies to it when the editor asked for a flight.
    if (state.flyOnOpen) {
      state.flyOnOpen = false;
      flyToFocusWhenSettled(view, 0, null, 0);
    }
    maybeShowPendingTeam();
    maybeStartPendingTour();
  }

  /**
   * #635: a city that has just been created is still being mounted on the
   * table (the entity loads, the analysis surface swaps the tables), so its
   * buildings' world bounds are not final yet. Fly once the focused
   * building's bounds have held still for a few frames (or after ~4 s).
   */
  function flyToFocusWhenSettled(v, attempt, previous, still) {
    if (v !== view || !state.active || !state.focusPath) { return; }
    var common = root.CodeXRCommonRuntime;
    // The flight is desktop-only: in a headset it is dropped (the tooltip and
    // the selection stay), never kept waiting to replay after exit-vr.
    if (common?.isImmersiveScene?.(sceneEl())) { return; }
    var index = v.files.findIndex(function (file) { return file.path === state.focusPath; });
    if (index < 0) { return; }
    var bounds = buildingWorldBounds(v, index);
    var steady = bounds && previous && ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'].every(function (key) { return Math.abs(bounds[key] - previous[key]) < 1e-3; });
    var count = steady && refs.root?.hasLoaded !== false ? still + 1 : 0;
    if (typeof common?.requestSceneFrame !== 'function' || count >= 5 || attempt >= 240) {
      flyToBuilding(v, index);
      return;
    }
    // A scene frame: window frames stop inside a headset, which used to park
    // this poll for the whole session and fly the camera after exit-vr.
    common.requestSceneFrame(sceneEl(), function () { flyToFocusWhenSettled(v, attempt + 1, bounds, count); });
  }

  function tickView(timeMs) {
    if (!view || !state.active) { return; }
    // The Knowledge and Team layers hide the weather: nothing to animate (#640).
    if (state.layer === 'weather') { tickWeather(view, timeMs); }
    if (state.layer === 'climate') { tickClimate(view, timeMs); }
    tickTeam(view, timeMs);
    pollHover(view, timeMs);
    tickOverlays(view, timeMs);
    tickTour(timeMs);
  }

  function registerComponent() {
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent || aframe.components?.[COMPONENT]) { return; }
    aframe.registerComponent(COMPONENT, {
      tick: function (time) { tickView(time); }
    });
  }

  // ---- Protocol ----------------------------------------------------------------

  function requestRun(force) {
    var connection = client();
    if (!connection?.sendMessage || connection.isOfflineExport?.()) { return; }
    state.runRequested = true;
    setStatus(force ? 'Recomputing the forecast...' : 'Reading the Git history...', false);
    connection.sendMessage('forecast-run', { force: !!force });
    renderPanel();
  }

  async function loadDataset(shared, options) {
    var generation = ++state.loadGeneration;
    var signal = options?.signal || null;
    try {
      var url = shared.datasetUrl + (shared.datasetUrl.indexOf('?') >= 0 ? '&' : '?') + 'revision=' + shared.revision;
      var response = await root.fetch(url, signal ? { cache: 'no-store', signal: signal } : { cache: 'no-store' });
      if (!response.ok) { throw new Error('The forecast could not be loaded (HTTP ' + response.status + ').'); }
      var raw = await response.json();
      if (generation !== state.loadGeneration) { return false; }
      var dataset = normalizeDataset(raw);
      if (!dataset) { throw new Error('The forecast data is not a valid Code Forecast dataset.'); }
      state.loadedKey = shared.datasetUrl + '#' + shared.revision;
      applyDataset(dataset);
      return true;
    } catch (error) {
      if (signal?.aborted) { return false; }
      var message = error && typeof error.message === 'string' ? error.message : String(error);
      setStatus(message, true);
      if (!view) { showHint('The forecast could not be loaded', message); }
      renderPanel();
      if (options?.rethrow) { throw error; }
      return false;
    }
  }

  function applyDataset(dataset) {
    state.dataset = dataset;
    setStatus(dataset.status === 'ready' ? '' : dataset.message, false);
    if (state.active) { ensureView(); }
    renderPanel();
  }

  function syncEntity(options) {
    var shared = state.entity;
    if (!shared || shared.status === 'idle') {
      if (!view) { showHint('Code forecast', 'Learning from the Git history of this folder...'); }
      if (!state.runRequested) { requestRun(false); }
      return Promise.resolve(false);
    }
    if (shared.status === 'loading') {
      setStatus(shared.message || 'Reading the Git history...', false);
      if (!view) { showHint('Forecasting...', 'Reading the Git history and training the model on it.'); }
      renderPanel();
      return Promise.resolve(false);
    }
    if (shared.status === 'error') {
      setStatus(shared.message || 'The forecast could not be computed.', true);
      if (!view) { showHint('No forecast', shared.message || 'The forecast could not be computed.'); }
      renderPanel();
      return Promise.resolve(false);
    }
    syncBriefing(shared);
    syncTeam(shared);
    if (shared.datasetUrl && state.loadedKey !== shared.datasetUrl + '#' + shared.revision) {
      return loadDataset(shared, options);
    }
    ensureView();
    renderPanel();
    return Promise.resolve(true);
  }

  function applySharedState(payload, options) {
    state.entity = normalizeEntity(payload);
    if (!state.active) {
      renderPanel();
      return Promise.resolve(false);
    }
    return syncEntity(options);
  }

  function handleError(message) {
    var text = message?.payload?.message || 'The forecast could not be computed.';
    state.runRequested = false;
    setStatus(text, true);
    if (!view && state.active) { showHint('No forecast', text); }
    renderPanel();
  }

  function handleState(message) {
    var entity = message?.payload?.entity;
    if (entity) { void applySharedState(entity); }
  }

  // ---- Mounting ----------------------------------------------------------------

  function parkOriginal() {
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    if (surface?.setNormalVisible) { surface.setNormalVisible(false); }
  }

  function restoreOriginal() {
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    if (surface?.setNormalVisible && root.CodeXRAnalysisModeRuntime?.getState?.().mode === 'single') {
      surface.setNormalVisible(true);
    }
  }

  function ensureRoot() {
    if (!doc()) { return null; }
    if (refs.root && refs.root.isConnected === false) {
      disposeCurrentView();
      refs.root = null;
      refs.hint = null;
    }
    if (!refs.root) {
      refs.root = entity('a-entity', {
        id: ROOT_ID,
        position: ROOT_POSITION.x + ' ' + ROOT_POSITION.y + ' ' + ROOT_POSITION.z,
        'data-codexr-analysis-root': 'true',
        'data-codexr-analysis-mode': MODE
      });
      refs.root.setAttribute(COMPONENT, '');
      refs.hint = buildHint(refs.root);
      setNodeVisible(refs.hint.el, false);
    }
    var surface = root.CodeXRAnalysisSurfaceRuntime;
    // Mount once per root: mountRoot shows the root's WHOLE tree (every
    // Object3D visible), so calling it again on each entity update re-showed
    // what the city hides on purpose: the weather in the Knowledge layer, the
    // unlit bolts, the hidden cards and plates.
    if (surface?.mountRoot) {
      if (!refs.root.parentNode) { surface.mountRoot(MODE, refs.root); }
    } else if (refs.root.parentNode !== sceneEl()) {
      sceneEl()?.appendChild(refs.root);
    }
    setNodeVisible(refs.root, true);
    return refs.root;
  }

  function removeRoot() {
    disposeCurrentView();
    refs.root?.parentNode?.removeChild?.(refs.root);
    refs.root = null;
    refs.hint = null;
  }

  function bindRenderBudget() {
    if (state.unsubscribeBudget) { return; }
    state.motion = !prefersReducedMotion();
    var budget = root.CodeXRRenderBudgetRuntime;
    if (!budget?.subscribe) { return; }
    // 'static' with reduced motion: rain stands still, clouds stop drifting,
    // the bolts stay lit (dim) instead of flashing. A slow frame alone keeps
    // the weather: it is a handful of draw calls.
    state.unsubscribeBudget = budget.subscribe(function (snapshot) {
      var motion = !(snapshot && snapshot.quality === 'static' && prefersReducedMotion());
      if (motion === state.motion) { return; }
      state.motion = motion;
      if (!motion) { settleWeather(view); settleClimate(view); }
    });
  }

  /** How soon a re-activation must follow a deactivate to count as the same visit. */
  var BOUNCE_MS = 4000;

  function activate(activation) {
    if (activation?.token?.isCurrent && !activation.token.isCurrent()) { return false; }
    state.active = true;
    // A bounce (see deactivate): the request made just before still stands.
    if (state.bounce && Date.now() - state.bounce.at < BOUNCE_MS) {
      team.pendingLayer = state.bounce.layer;
      team.pendingReplay = state.bounce.replay;
      state.tourPending = state.bounce.tour;
    }
    state.bounce = null;
    parkOriginal();
    if (!ensureRoot()) { return false; }
    bindRenderBudget();
    buildPanel();
    if (state.dataset) { ensureView(); }
    return syncEntity({ signal: activation?.signal, rethrow: true });
  }

  function deactivate(info) {
    // What the host asked for on the way in (the Team layer, its replay, a
    // tour), kept for a re-activation that follows at once (#1067): with two
    // local views (the IDE's pane and a browser tab) a late echo of the room
    // can bounce the mode forecast -> single -> forecast while it settles,
    // and that bounce is not the person leaving. A leave of this view's own
    // (the selector, a command) still cancels them.
    var echo = info?.reason === 'authoritative-analysis-view';
    state.bounce = echo && (team.pendingLayer || state.tourPending)
      ? { at: Date.now(), layer: team.pendingLayer, replay: team.pendingReplay, tour: state.tourPending }
      : null;
    state.active = false;
    state.loadGeneration += 1;
    // A tour or a flight asked for while the city was still loading belongs
    // to this visit: leaving first cancels it, or it fired on a later visit
    // nobody asked it for. (disposeCurrentView only ends a running tour.)
    stopTour('view');
    state.flyOnOpen = false;
    team.playing = false;
    team.pendingLayer = false;
    team.pendingReplay = false;
    removeRoot();
    restoreOriginal();
    renderTeamHud();
    renderPanel();
  }

  function selectMode() {
    if (state.availability !== 'enabled') {
      setStatus(state.unavailableReason || FORECAST_UNAVAILABLE_REASON, true);
      return;
    }
    if (!client()?.isOfflineExport?.()) {
      client()?.sendMessage?.('analysis-mode-activate', { mode: MODE });
    }
    void root.CodeXRAnalysisModeRuntime?.changeAnalysis?.(MODE, { reason: 'local-forecast-mode-option', panelViewId: MODE });
  }

  function registerModeOption() {
    state.unregisterMode?.();
    state.unregisterMode = root.CodeXRAnalysisModeRuntime?.registerModeOption?.({
      id: MODE,
      label: 'Code forecast',
      color: ACCENT,
      disabled: state.availability !== 'enabled',
      disabledReason: state.unavailableReason || FORECAST_UNAVAILABLE_REASON,
      onSelect: selectMode
    }) || null;
  }

  async function configureAvailability() {
    try {
      var info = await client()?.getSessionInfoAsync?.();
      state.availability = info?.capabilities?.forecast === true ? 'enabled' : 'disabled';
      state.unavailableReason = info?.capabilities?.forecastReason || FORECAST_UNAVAILABLE_REASON;
    } catch {
      state.availability = 'disabled';
      state.unavailableReason = 'Code forecast availability could not be checked.';
    }
    registerModeOption();
  }

  function registerLifecycle() {
    if (state.unregisterLifecycle || !root.CodeXRAnalysisModeRuntime?.register) { return !!state.unregisterLifecycle; }
    state.unregisterLifecycle = root.CodeXRAnalysisModeRuntime.register(MODE, {
      mappingContextId: null,
      // Reading a long history and fitting four models takes a while on a big repository.
      activateTimeoutMs: 120000,
      activate: activate,
      deactivate: deactivate,
      captureState: function () { return { target: state.target, focusPath: state.focusPath, layer: state.layer, showNames: state.showNames }; },
      restoreState: function (activation) {
        var saved = activation?.savedState;
        if (saved && (saved.target === 'fix' || saved.target === 'change')) { state.target = saved.target; }
        if (saved && LAYERS.indexOf(saved.layer) >= 0) { state.layer = saved.layer; }
        if (saved && typeof saved.showNames === 'boolean') { state.showNames = saved.showNames; }
      },
      resolveControllerView: function () { return MODE; }
    }) || null;
    return !!state.unregisterLifecycle;
  }

  function registerCollaboration() {
    var connection = client();
    if (!connection || state.collaborationRegistered) { return !!state.collaborationRegistered; }
    state.collaborationRegistered = true;
    state.disposables.push(connection.onMessage?.('forecast-error', handleError));
    state.disposables.push(connection.onMessage?.('forecast-state', handleState));
    connection.registerEntityRuntime?.({
      entityKind: ENTITY_KIND,
      entityId: ENTITY_ID,
      applySharedState: applySharedState,
      publishInitialSharedState: function () {},
      handleCollaborationMessage: function (message) {
        if (message?.type === 'entity-removed') { void applySharedState({ status: 'idle', revision: 0, datasetUrl: null }); }
      }
    });
    return true;
  }

  function mount(attempt) {
    var ready = [registerLifecycle(), buildPanel(), registerCollaboration()].every(Boolean);
    if (!state.unregisterMode && root.CodeXRAnalysisModeRuntime?.registerModeOption) { registerModeOption(); }
    if (ready && state.unregisterMode) { return; }
    if (attempt < 30) {
      root.setTimeout?.(function () { mount(attempt + 1); }, 100);
    } else {
      root.console?.warn?.('[CodeXR][Forecast] Gave up mounting after 3 s: '
        + [!state.unregisterLifecycle && 'mode lifecycle', !refs.panel && 'controller panel',
          !state.collaborationRegistered && 'collaboration client', !state.unregisterMode && 'mode option']
          .filter(Boolean).join(', ') + ' not available.');
    }
  }

  function autoInit() {
    if (state.initialized || !doc()) { return; }
    state.initialized = true;
    registerComponent();
    mount(0);
    void configureAvailability();
  }

  function debugSnapshot() {
    return {
      active: state.active,
      availability: state.availability,
      entity: state.entity ? Object.assign({}, state.entity) : null,
      target: state.target,
      focusPath: state.focusPath,
      motion: state.motion,
      status: state.status,
      files: view ? view.files.length : 0,
      buildings: view?.buildings ? view.buildings.count : 0,
      districts: view?.plates ? view.plates.count : 0,
      heightMetric: view ? view.heightMetric : null,
      hoverIndex: view ? view.hoverIndex : -1,
      weather: weatherSnapshot(view),
      layer: state.layer,
      showNames: state.showNames,
      focusAuthor: state.focusAuthor,
      knowledge: knowledgeSnapshot(view),
      climate: climateSnapshot(view),
      labels: view ? view.labels.filter(function (label) { return label.el.getAttribute('visible') !== 'false'; }).map(function (label) { return label.text.getAttribute('value'); }) : [],
      hint: refs.hint?.el?.object3D?.visible ? refs.hint.title.getAttribute('value') : '',
      tour: getTourState(),
      team: teamSnapshot(view)
    };
  }

  root.CodeXRForecastRuntime = {
    autoInit: autoInit,
    applySharedState: applySharedState,
    applyDataset: applyDataset,
    requestRun: requestRun,
    setTarget: setTarget,
    setLayer: setLayer,
    setShowNames: setShowNames,
    /** Highlights the files an author knows (index into dataset.knowledge.authors), or clears it with null. */
    focusAuthor: function (index) {
      state.focusAuthor = Number.isInteger(index) ? index : null;
      if (view) { paintCity(view); }
      renderPanel();
    },
    /** #988: highlights a district of the Climate layer and flies over it (null clears it). */
    focusDistrict: function (path) { return focusDistrict(path); },
    focusFile: function (path) {
      state.focusPath = path || null;
      if (view) {
        paintCity(view);
        var index = view.files.findIndex(function (file) { return file.path === path; });
        showTooltip(view, index);
      }
      renderPanel();
    },
    /** #635: pins a file and flies the desktop camera to its building (voice "fly to"); { shown, flight }. */
    flyToFile: function (path) {
      var index = view ? view.files.findIndex(function (file) { return file.path === path; }) : -1;
      if (index < 0) { return { shown: false, flight: null }; }
      root.CodeXRForecastRuntime.focusFile(path);
      return { shown: true, flight: flyToBuilding(view, index) };
    },
    /** Relative paths of the files the city draws (voice "focus on"). */
    listFiles: function () { return view ? view.files.map(function (file) { return file.path; }) : []; },
    /**
     * #637: the editor's risk lens, "Show in XR": focus the file's building,
     * switching the scene to the Code Forecast first when it shows another
     * mode (the city then opens with the file focused).
     */
    reveal: function (path, options) {
      // #635: `fly` (the Code-XR IDE's reveal) also flies the desktop camera to the building,
      // now or as soon as the city is drawn.
      var fly = options?.fly === true && !!path;
      state.focusPath = path || null;
      if (state.active) {
        if (fly && view) { return root.CodeXRForecastRuntime.flyToFile(path).shown; }
        state.flyOnOpen = fly;
        root.CodeXRForecastRuntime.focusFile(path);
        return true;
      }
      if (state.availability !== 'enabled') { return false; }
      state.flyOnOpen = fly;
      selectMode();
      return true;
    },
    /** Hovers a file as the pointer would, and holds it until hoverFile(null) (harness, reveal). */
    hoverFile: function (path) {
      if (!view) { return; }
      view.hoverLocked = !!path;
      setHover(view, path ? view.files.findIndex(function (file) { return file.path === path; }) : -1);
    },
    getState: debugSnapshot,
    /**
     * The Briefing tour (#646, docs/briefing/tour.md): walks the camera through
     * the Project briefing's top items. startTour() switches to this mode first
     * when another is on the table; { started, reason, stops }.
     */
    startTour: startTour,
    stopTour: function () { return stopTour('stopped'); },
    nextStop: nextStop,
    previousStop: previousStop,
    pauseTour: pauseTour,
    resumeTour: resumeTour,
    getTourState: getTourState,
    /** Reads each stop aloud with a local voice (persisted; ignored without one); returns whether it is on. */
    setNarration: setNarration,
    /**
     * Team ghosts (#1010, docs/team-ghosts/README.md): the Git history replayed
     * as the authors' ghosts in the Team layer. playTeam() switches to the
     * layer; seekTeam(ms) or seekTeam(0..1, true); followGhost(index | initials | null).
     */
    playTeam: playTeam,
    pauseTeam: pauseTeam,
    seekTeam: seekTeam,
    setTeamSpeed: setTeamSpeed,
    followGhost: followGhost,
    getTeamState: function () { return teamSnapshot(view); },
    /** The newcomer tour (#1011): the Briefing tour's engine over the team history's script; { started, reason, stops }. */
    startNewcomerTour: startNewcomerTour,
    showTeam: showTeam,
    __testing: {
      MODE: MODE,
      CITY: CITY,
      CARD: CARD,
      ROOT_POSITION: ROOT_POSITION,
      state: state,
      normalizeDataset: normalizeDataset,
      healthCardModel: healthCardModel,
      normalizeHealth: normalizeHealth,
      normalizeEntity: normalizeEntity,
      layoutCity: layoutCity,
      squarify: squarify,
      buildTree: buildTree,
      riskColor: riskColor,
      percentiles: percentiles,
      heightModel: heightModel,
      weatherCells: weatherCells,
      tooltipModel: tooltipModel,
      buildingWorldBounds: function (index) { return buildingWorldBounds(view, index); },
      panelModel: panelModel,
      learnedPanelModel: learnedPanelModel,
      normalizeLearned: normalizeLearned,
      normalizeKnowledge: normalizeKnowledge,
      knowledgePanelModel: knowledgePanelModel,
      knowledgeTooltipModel: knowledgeTooltipModel,
      knowledgeColor: knowledgeColor,
      normalizeClimate: normalizeClimate,
      climateCells: climateCells,
      cellOfPath: cellOfPath,
      climateColor: climateColor,
      climateTooltipModel: climateTooltipModel,
      climatePanelModel: climatePanelModel,
      climateFlashGap: climateFlashGap,
      notableCells: notableCells,
      CLIMATE: CLIMATE,
      /** Milliseconds of script per climate frame, over `frames` simulated frames of 16 ms (flashes included). */
      profileClimate: function (frames) { return profileClimate(view, frames); },
      truckFactorText: truckFactorText,
      ownerColor: ownerColor,
      OWNER_PALETTE: OWNER_PALETTE,
      describeReason: describeReason,
      normalizeBriefing: normalizeBriefing,
      normalizeTeam: normalizeTeam,
      sameHistory: sameHistory,
      stackGhostLabels: stackGhostLabels,
      teamTourStops: teamTourStops,
      teamTourCardModel: teamTourCardModel,
      teamNarrationText: teamNarrationText,
      teamPanelModel: teamPanelModel,
      teamColor: function (index) { return view ? teamColor(view, index) : null; },
      fillPeople: fillPeople,
      TEAM: TEAM,
      TEAM_TOUR_TEXT: TEAM_TOUR_TEXT,
      TEAM_TEXT_UI: TEAM_TEXT_UI,
      setTeamData: setTeamData,
      tourStops: tourStops,
      tourCardModel: tourCardModel,
      wrapText: wrapText,
      shortenPaths: shortenPaths,
      cityIndexOf: cityIndexOf,
      pickNarrationVoice: pickNarrationVoice,
      narrationText: narrationText,
      TOUR_TEXT: TOUR_TEXT,
      tourLocaleOf: tourLocaleOf,
      sceneText: sceneText,
      localizedBriefingUrl: localizedBriefingUrl,
      introCardModel: introCardModel,
      TOUR: TOUR,
      TOUR_CARD: TOUR_CARD,
      shortPath: shortPath,
      seededRandom: seededRandom,
      activate: activate,
      deactivate: deactivate,
      selectMode: selectMode,
      getView: function () { return view; },
      tick: tickView,
      /** #651: runs the overlay placer's check now and jumps to its result (harness). */
      settleOverlays: function () {
        if (!view?.placer) { return []; }
        // The check is time-sliced (#675): settle() runs a whole one now.
        if (typeof view.placer.settle === 'function') { view.placer.settle(); } else { view.placer.refresh(); }
        view.placer.tick(Date.now(), 1e6);
        return overlaySnapshot(view);
      },
      overlaySnapshot: function () { return overlaySnapshot(view); },
      setMotion: function (motion) { state.motion = !!motion; if (!state.motion) { settleWeather(view); settleClimate(view); } }
    },
    destroy: function () {
      state.disposables.forEach(function (dispose) { if (typeof dispose === 'function') { dispose(); } });
      state.disposables = [];
      state.unsubscribeBudget?.();
      state.unsubscribeBudget = null;
      state.unregisterMode?.();
      state.unregisterPanel?.();
      state.unregisterLifecycle?.();
      state.unregisterMode = null;
      state.unregisterPanel = null;
      state.unregisterLifecycle = null;
      state.collaborationRegistered = false;
      removeRoot();
      removeTourHud();
      removeTeamHud();
      refs.panel = null;
      state.initialized = false;
    }
  };

  if (doc()) {
    if (doc().readyState === 'loading') { doc().addEventListener('DOMContentLoaded', autoInit, { once: true }); }
    else { autoInit(); }
  }
})(typeof window !== 'undefined' ? window : this);
