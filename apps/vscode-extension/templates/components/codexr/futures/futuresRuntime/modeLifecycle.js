// == futuresRuntime.js | modeLifecycle (assembled per manifest.json; see COMPONENTS.md) ==
  // The dataset protocol (room entity -> fetch -> view), registration with the
  // analysis-mode switcher, the controller and the room; the public API.

  var FUTURES_UNAVAILABLE_REASON = 'Alternative futures need a folder or project analysis.';
  var ENTITY_STATUSES = ['idle', 'loading', 'ready', 'none', 'error'];

  function normalizeEntity(payload) {
    if (!payload || typeof payload !== 'object') { return null; }
    return {
      status: ENTITY_STATUSES.indexOf(payload.status) >= 0 ? payload.status : 'idle',
      revision: Number.isFinite(Number(payload.revision)) ? Number(payload.revision) : 0,
      datasetUrl: typeof payload.datasetUrl === 'string' && payload.datasetUrl ? payload.datasetUrl : null,
      sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : null,
      message: typeof payload.message === 'string' ? payload.message : ''
    };
  }

  function normalizeBuilding(raw) {
    if (!raw || typeof raw !== 'object') { return null; }
    return {
      state: String(raw.state || 'unchanged'),
      tone: String(raw.tone || 'unchanged'),
      color: /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color : '#3e4a5c',
      height: Math.max(0, Math.min(1, Number(raw.height) || 0)),
      ghost: raw.ghost === true,
      before: raw.before && typeof raw.before === 'object' ? raw.before : null,
      after: raw.after && typeof raw.after === 'object' ? raw.after : null,
      additions: Number(raw.additions) || 0,
      deletions: Number(raw.deletions) || 0,
      oldPath: typeof raw.oldPath === 'string' ? raw.oldPath : null
    };
  }

  // Schema 2: a future's untouched ('unchanged') or not yet measured
  // ('pending') file is a shorthand string standing for the base building.
  var SHORTHAND_STATES = ['unchanged', 'pending'];
  var SHORTHAND_FALLBACK = { unchanged: '#3e4a5c', pending: '#2c3646' };

  function expandShorthand(state, base, colors) {
    if (!base) { return null; }
    var color = /^#[0-9a-fA-F]{6}$/.test(colors?.[state]) ? colors[state] : SHORTHAND_FALLBACK[state];
    return { state: state, tone: state, color: color, height: base.height, ghost: false, before: base.before, after: base.before, additions: 0, deletions: 0, oldPath: null };
  }

  function normalizeCityBuilding(raw, index, baseBuildings, colors) {
    if (typeof raw === 'string') {
      return SHORTHAND_STATES.indexOf(raw) >= 0 ? expandShorthand(raw, baseBuildings ? baseBuildings[index] : null, colors) : null;
    }
    return normalizeBuilding(raw);
  }

  function normalizeCity(raw, count, baseBuildings, colors) {
    var plaque = raw.plaque && typeof raw.plaque === 'object' ? raw.plaque : {};
    var buildings = Array.isArray(raw.buildings) ? raw.buildings.slice(0, count) : [];
    while (buildings.length < count) { buildings.push(null); }
    return {
      id: String(raw.id || ''),
      kind: raw.kind === 'base' ? 'base' : 'future',
      label: String(raw.label || ''),
      status: String(raw.status || 'pending'),
      measured: raw.measured === true,
      adoptable: raw.adoptable === true,
      suggested: raw.suggested === true,
      row: raw.row && typeof raw.row === 'object' ? raw.row : null,
      activity: typeof raw.activity === 'string' ? raw.activity : null,
      error: typeof raw.error === 'string' ? raw.error : null,
      plaque: {
        title: String(plaque.title || raw.label || raw.id || ''),
        status: String(plaque.status || ''),
        lines: Array.isArray(plaque.lines) ? plaque.lines.map(String) : [],
        tests: ['pass', 'fail'].indexOf(plaque.tests) >= 0 ? plaque.tests : 'none'
      },
      buildings: buildings.map(function (building, index) { return normalizeCityBuilding(building, index, baseBuildings, colors); })
    };
  }

  /** A FuturesSceneDataset made safe to draw, or null when it is not one. */
  function normalizeDataset(raw) {
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 2 || !Array.isArray(raw.paths) || !Array.isArray(raw.lots) || !Array.isArray(raw.cities)) { return null; }
    var count = raw.paths.length;
    var colors = raw.shorthandColors && typeof raw.shorthandColors === 'object' ? raw.shorthandColors : null;
    var listed = raw.cities.filter(function (city) { return city && typeof city === 'object'; }).slice(0, MAX_FUTURES + 1);
    // The base city first: the shorthand of every future resolves against it.
    var baseRaw = listed.find(function (city) { return city.kind === 'base'; });
    var base = baseRaw ? normalizeCity(baseRaw, count, null, colors) : null;
    var cities = listed.map(function (city) { return city === baseRaw ? base : normalizeCity(city, count, base ? base.buildings : null, colors); });
    if (!cities.length || raw.lots.length !== count) { return null; }
    return {
      status: raw.status === 'ready' ? 'ready' : 'none',
      message: typeof raw.message === 'string' ? raw.message : '',
      rootName: String(raw.rootName || ''),
      revision: Number(raw.revision) || 0,
      session: raw.session && typeof raw.session === 'object' ? raw.session : null,
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      paths: raw.paths.map(String),
      lots: raw.lots,
      districts: Array.isArray(raw.districts) ? raw.districts : [],
      cities: cities,
      criteria: Array.isArray(raw.criteria) ? raw.criteria : [],
      tradeoffs: Array.isArray(raw.tradeoffs) ? raw.tradeoffs : [],
      suggestion: raw.suggestion && typeof raw.suggestion === 'object' ? raw.suggestion : null,
      legend: Array.isArray(raw.legend) ? raw.legend : []
    };
  }

  // ---- The view ----------------------------------------------------------------

  function createView(rootEl, dataset) {
    var T = three();
    var v = { dataset: dataset, disposables: [], hover: null, group: new T.Group() };
    v.group.name = 'futuresCities';
    rootEl.setObject3D('futuresCities', v.group);
    v.buildingsEl = entity('a-entity', { class: RAYCAST_CLASS, 'data-codexr-interactive': 'true' });
    v.ghostsEl = entity('a-entity', { class: RAYCAST_CLASS, 'data-codexr-interactive': 'true' });
    rootEl.appendChild(v.buildingsEl);
    rootEl.appendChild(v.ghostsEl);
    buildCities(v);
    buildOverlays(v);
    return v;
  }

  function disposeCurrentView() {
    if (!view) { return; }
    (view.overlayEls || []).forEach(function (node) { node.parentNode?.removeChild?.(node); });
    [view.buildingsEl, view.ghostsEl].forEach(function (node) { node?.parentNode?.removeChild?.(node); });
    refs.root?.removeObject3D?.('futuresCities');
    disposeTracked(view);
    view = null;
  }

  function ensureView() {
    if (!state.dataset || !state.active || !ensureRoot()) { return; }
    if (view && view.dataset === state.dataset) { return; }
    disposeCurrentView();
    view = createView(refs.root, state.dataset);
    if (state.dataset.status === 'none') {
      showHint('No alternative futures yet', state.dataset.message || 'Start Alternative futures from the IDE or VS Code.');
    } else {
      showHint('', '');
    }
  }

  function tickView(timeMs) {
    if (!view || !state.active) { return; }
    pollHover(view, timeMs);
    if (state.confirm && state.confirm.until <= now()) {
      state.confirm = null;
      renderPanel();
    }
  }

  function registerComponent() {
    var aframe = root.AFRAME;
    if (!aframe?.registerComponent || aframe.components?.[COMPONENT]) { return; }
    aframe.registerComponent(COMPONENT, {
      tick: function (time) { tickView(time); }
    });
  }

  // ---- Protocol ----------------------------------------------------------------

  function sendAction(type, payload, pending) {
    var connection = client();
    if (!connection?.sendMessage || connection.isOfflineExport?.()) {
      setStatus('This scene is not connected to Code-XR: adopt and discard work in a live analysis only.', true);
      renderPanel();
      return false;
    }
    setStatus(pending || '', false);
    connection.sendMessage(type, payload || {});
    renderPanel();
    return true;
  }

  function requestState() {
    var connection = client();
    if (state.requested || !connection?.sendMessage || connection.isOfflineExport?.()) { return; }
    state.requested = true;
    connection.sendMessage('futures-state-request', {});
  }

  async function loadDataset(shared, options) {
    var generation = ++state.loadGeneration;
    var signal = options?.signal || null;
    try {
      var url = shared.datasetUrl + (shared.datasetUrl.indexOf('?') >= 0 ? '&' : '?') + 'revision=' + shared.revision;
      var response = await root.fetch(url, signal ? { cache: 'no-store', signal: signal } : { cache: 'no-store' });
      if (!response.ok) { throw new Error('The futures could not be loaded (HTTP ' + response.status + ').'); }
      var raw = await response.json();
      if (generation !== state.loadGeneration) { return false; }
      var dataset = normalizeDataset(raw);
      if (!dataset) { throw new Error('The futures data is not a valid Alternative futures dataset.'); }
      state.loadedKey = shared.datasetUrl + '#' + shared.revision;
      applyDataset(dataset);
      return true;
    } catch (error) {
      if (signal?.aborted) { return false; }
      var message = error && typeof error.message === 'string' ? error.message : String(error);
      setStatus(message, true);
      if (!view) { showHint('The futures could not be loaded', message); }
      renderPanel();
      if (options?.rethrow) { throw error; }
      return false;
    }
  }

  function applyDataset(dataset) {
    state.dataset = dataset;
    if (state.focusCity !== null && state.focusCity >= dataset.cities.length) { state.focusCity = null; }
    if (state.active) { ensureView(); }
    renderPanel();
  }

  function syncEntity(options) {
    var shared = state.entity;
    if (!shared || shared.status === 'idle' || shared.status === 'loading') {
      if (!view) { showHint('Alternative futures', 'Reading the futures of this repository...'); }
      requestState();
      renderPanel();
      return Promise.resolve(false);
    }
    if (shared.status === 'error' || !shared.datasetUrl) {
      if (!view) { showHint('No alternative futures', shared.message || 'The futures could not be read.'); }
      setStatus(shared.message || 'The futures could not be read.', shared.status === 'error');
      renderPanel();
      return Promise.resolve(false);
    }
    if (state.loadedKey !== shared.datasetUrl + '#' + shared.revision) {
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
    state.requested = false;
    setStatus(message?.payload?.message || 'The futures action failed.', true);
    renderPanel();
  }

  function handleAdopted(message) {
    var payload = message?.payload || {};
    setStatus('Adopted future ' + payload.futureId + (payload.into ? ' into ' + payload.into : '') + (payload.commit ? ' (' + String(payload.commit).slice(0, 10) + ')' : '') + '. Every worktree of the session was removed.', false);
    renderPanel();
  }

  function handleDiscarded() {
    setStatus('Every future of the session was discarded; nothing was merged.', false);
    renderPanel();
  }

  function handleState(message) {
    var shared = message?.payload?.entity;
    if (!state.statusError) { setStatus('', false); }
    if (shared) { void applySharedState(shared); }
  }

  // ---- Mounting ----------------------------------------------------------------

  function parkOriginal() {
    root.CodeXRAnalysisSurfaceRuntime?.setNormalVisible?.(false);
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

  function bindMotion() {
    state.motion = !prefersReducedMotion();
    if (state.unbindMotion || typeof common()?.onReducedMotionChange !== 'function') { return; }
    state.unbindMotion = common().onReducedMotionChange(function () { state.motion = !prefersReducedMotion(); }) || null;
  }

  function activate(activation) {
    if (activation?.token?.isCurrent && !activation.token.isCurrent()) { return false; }
    state.active = true;
    state.requested = false;
    parkOriginal();
    if (!ensureRoot()) { return false; }
    bindMotion();
    buildPanel();
    if (state.dataset) { ensureView(); }
    return syncEntity({ signal: activation?.signal, rethrow: true });
  }

  function deactivate() {
    state.active = false;
    state.loadGeneration += 1;
    state.confirm = null;
    removeRoot();
    restoreOriginal();
    renderPanel();
  }

  function selectMode() {
    if (state.availability !== 'enabled') {
      setStatus(state.unavailableReason || FUTURES_UNAVAILABLE_REASON, true);
      return;
    }
    if (!client()?.isOfflineExport?.()) {
      client()?.sendMessage?.('analysis-mode-activate', { mode: MODE });
    }
    void root.CodeXRAnalysisModeRuntime?.changeAnalysis?.(MODE, { reason: 'local-futures-mode-option', panelViewId: MODE });
  }

  function registerModeOption() {
    state.unregisterMode?.();
    state.unregisterMode = root.CodeXRAnalysisModeRuntime?.registerModeOption?.({
      id: MODE,
      label: 'Alternative futures',
      color: ACCENT,
      disabled: state.availability !== 'enabled',
      disabledReason: state.unavailableReason || FUTURES_UNAVAILABLE_REASON,
      onSelect: selectMode
    }) || null;
  }

  async function configureAvailability() {
    try {
      var info = await client()?.getSessionInfoAsync?.();
      state.availability = info?.capabilities?.futures === true ? 'enabled' : 'disabled';
      state.unavailableReason = info?.capabilities?.futuresReason || FUTURES_UNAVAILABLE_REASON;
    } catch {
      state.availability = 'disabled';
      state.unavailableReason = 'Alternative futures availability could not be checked.';
    }
    registerModeOption();
  }

  function registerLifecycle() {
    if (state.unregisterLifecycle || !root.CodeXRAnalysisModeRuntime?.register) { return !!state.unregisterLifecycle; }
    state.unregisterLifecycle = root.CodeXRAnalysisModeRuntime.register(MODE, {
      mappingContextId: null,
      activate: activate,
      deactivate: deactivate,
      captureState: function () { return { focusCity: state.focusCity }; },
      restoreState: function (activation) {
        var saved = activation?.savedState;
        if (saved && Number.isInteger(saved.focusCity)) { state.focusCity = saved.focusCity; }
      },
      resolveControllerView: function () { return MODE; }
    }) || null;
    return !!state.unregisterLifecycle;
  }

  function registerCollaboration() {
    var connection = client();
    if (!connection || state.collaborationRegistered) { return !!state.collaborationRegistered; }
    state.collaborationRegistered = true;
    state.disposables.push(connection.onMessage?.('futures-error', handleError));
    state.disposables.push(connection.onMessage?.('futures-state', handleState));
    state.disposables.push(connection.onMessage?.('futures-adopted', handleAdopted));
    state.disposables.push(connection.onMessage?.('futures-discarded', handleDiscarded));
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
      root.console?.warn?.('[CodeXR][Futures] Gave up mounting after 3 s: '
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
      status: state.status,
      statusError: state.statusError,
      motion: state.motion,
      focusCity: state.focusCity,
      confirm: state.confirm ? { action: state.confirm.action, id: state.confirm.id } : null,
      cities: view ? view.dataset.cities.map(function (city) { return city.id; }) : [],
      files: view ? view.dataset.paths.length : 0,
      buildings: view?.buildings ? view.buildings.count : 0,
      ghosts: view?.ghosts ? view.ghosts.count : 0,
      plates: view?.plates ? view.plates.count : 0,
      // Draw calls of the cities (text aside): constant whatever the files or futures.
      meshes: view ? [view.grounds, view.plates, view.buildings, view.ghosts].filter(Boolean).length : 0,
      hover: view?.hover ? { city: view.hover.city, file: view.hover.file } : null,
      plaques: view ? view.plaques.length : 0,
      hint: refs.hint?.el?.object3D?.visible ? refs.hint.title.getAttribute('value') : ''
    };
  }

  function indexOfCity(id) {
    return view ? view.dataset.cities.findIndex(function (city) { return city.id === id; }) : -1;
  }

  root.CodeXRFuturesRuntime = {
    autoInit: autoInit,
    applySharedState: applySharedState,
    applyDataset: applyDataset,
    /** Flies the desktop camera to a city ('base' or a letter); { shown, flight }. */
    focusCity: function (id) {
      var index = indexOfCity(id);
      if (index < 0) { return { shown: false, flight: null }; }
      state.focusCity = index;
      renderPanel();
      return { shown: true, flight: flyToCity(view, index) };
    },
    focusOverview: focusOverview,
    /** Hovers a file of a city as the pointer would, and holds it until hoverFile(null) (harness). */
    hoverFile: function (cityId, path) {
      if (!view) { return false; }
      var c = indexOfCity(cityId);
      var f = view.dataset.paths.indexOf(path);
      var ok = c >= 0 && f >= 0 && !!view.dataset.cities[c].buildings[f];
      view.hoverLocked = !!path;
      setHover(view, ok ? { city: c, file: f } : null);
      return ok;
    },
    adopt: function (id) { adoptRow(indexOfCity(id)); },
    discard: discardAll,
    getState: debugSnapshot,
    __testing: {
      MODE: MODE,
      ROW: ROW,
      HEIGHT: HEIGHT,
      ROOT_POSITION: ROOT_POSITION,
      CONFIRM_MS: CONFIRM_MS,
      state: state,
      normalizeDataset: normalizeDataset,
      normalizeEntity: normalizeEntity,
      slotLayout: slotLayout,
      placeLot: placeLot,
      buildingHeight: buildingHeight,
      plaqueModel: plaqueModel,
      tooltipModel: tooltipModel,
      panelModel: panelModel,
      activate: activate,
      deactivate: deactivate,
      selectMode: selectMode,
      adoptRow: adoptRow,
      discardAll: discardAll,
      stepSession: stepSession,
      getView: function () { return view; },
      cityWorldBounds: function (index) { return cityWorldBounds(view, index); },
      tick: tickView
    },
    destroy: function () {
      state.disposables.forEach(function (dispose) { if (typeof dispose === 'function') { dispose(); } });
      state.disposables = [];
      state.unbindMotion?.();
      state.unbindMotion = null;
      state.unregisterMode?.();
      state.unregisterPanel?.();
      state.unregisterLifecycle?.();
      state.unregisterMode = null;
      state.unregisterPanel = null;
      state.unregisterLifecycle = null;
      state.collaborationRegistered = false;
      removeRoot();
      refs.panel = null;
      state.initialized = false;
    }
  };

  if (doc()) {
    if (doc().readyState === 'loading') { doc().addEventListener('DOMContentLoaded', autoInit, { once: true }); }
    else { autoInit(); }
  }
})(typeof window !== 'undefined' ? window : this);
