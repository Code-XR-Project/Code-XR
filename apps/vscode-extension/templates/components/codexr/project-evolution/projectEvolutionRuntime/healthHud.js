// == projectEvolutionRuntime.js | healthHud (assembled per manifest.json; see COMPONENTS.md) ==
  // The health strip in the playback HUD (#654): the Code Forecast's health
  // timeline (truck factor, orphaned files, storms per window, replayed on the
  // host by src/core/forecast/forecastHealth.ts) drawn under the frame line,
  // with the window that holds the current frame highlighted, so the playhead
  // and the project's health move together.
  //
  // It reads the forecast the host already wrote, once per showing of the HUD.
  // The room's forecast entity says whether there is one and where: with no
  // forecast computed yet nothing is fetched at all (fetching the stable
  // `/forecast/forecast.json` blindly logged a 404 on every load) and the HUD
  // leaves a hint; the stable copy ForecastService keeps beside the
  // revisioned one is only read when no forecast runtime is loaded.
  // The numbers are the host's: nothing is computed here but the lookup of
  // the frame's window (CodeXRCommonRuntime.healthWindowAt).

  var HEALTH_URL = '/forecast/forecast.json';
  var HEALTH_HINT = 'Health: open the Code forecast once to see how the project\'s health moved.';

  function buildHealthHud(overlay) {
    refs.healthLine = smallText('', '-2.7 -0.08 0.02', 5.4, '#bae6fd', 'left', 72);
    refs.healthLine.setAttribute('data-codexr-role', 'project-evolution health-line');
    overlay.appendChild(refs.healthLine);
    refs.healthStrip = root.CodeXRCommonRuntime?.createHealthStrip?.({ width: 5.4, rowHeight: 0.15, labelWidth: 1.25, valueWidth: 0.95 }) || null;
    if (refs.healthStrip) {
      refs.healthStrip.el.setAttribute('position', '0 -0.52 0.02');
      refs.healthStrip.el.setAttribute('data-codexr-role', 'project-evolution health-strip');
      refs.healthStrip.el.setAttribute('visible', 'false');
      overlay.appendChild(refs.healthStrip.el);
    }
  }

  /** The health block of a forecast dataset, or null (none, an older forecast, a malformed file). */
  function healthOfDataset(dataset) {
    var health = dataset && dataset.status === 'ready' ? dataset.health : null;
    return health && Array.isArray(health.windows) && health.windows.length ? health : null;
  }

  /**
   * Where the forecast to read lives: the ready forecast entity's dataset,
   * null while the room has none (quietly: nothing to fetch), or the stable
   * file when no forecast runtime is loaded to say.
   */
  function healthDatasetUrl() {
    var forecast = root.CodeXRForecastRuntime;
    if (typeof forecast?.getState !== 'function') { return HEALTH_URL; }
    var entity = forecast.getState()?.entity;
    return entity && entity.status === 'ready' && entity.datasetUrl ? entity.datasetUrl : null;
  }

  function requestHealth() {
    if (refs.healthRequested || typeof root.fetch !== 'function') { return; }
    var url = healthDatasetUrl();
    if (!url) {
      // No forecast yet: the hint stays, and the next frame looks again.
      if (state.health) { state.health = null; renderHealthHud(); }
      return;
    }
    refs.healthRequested = true;
    root.fetch(url, { cache: 'no-store' })
      .then(function (response) { return response.ok ? response.json() : null; })
      .catch(function () { return null; })
      .then(function (dataset) {
        state.health = healthOfDataset(dataset);
        renderHealthHud();
      });
  }

  /** A frame's time (ms): its commit time when the source has it, else the end of its day (UTC). */
  function frameTimeMs(frame) {
    var seconds = Number(frame?.source?.timestamp);
    if (Number.isFinite(seconds) && seconds > 0) { return seconds * 1000; }
    var day = frame?.date ? Date.parse(String(frame.date).slice(0, 10) + 'T23:59:59Z') : NaN;
    return Number.isFinite(day) ? day : NaN;
  }

  /** What the HUD shows for a frame (pure: tests read it). */
  function healthHudModel(health, frame) {
    if (!health) {
      // While the forecast is paused (#1113) no menu offers it: nothing to ask for.
      var paused = root.CodeXRAnalysisModeRuntime?.isModePaused?.('forecast') === true;
      return { line: paused ? '' : HEALTH_HINT, window: -1, visible: false };
    }
    var windows = health.windows;
    var at = root.CodeXRCommonRuntime?.healthWindowAt?.(health, frameTimeMs(frame));
    var window = Number.isInteger(at) ? at : -1;
    var where = window >= 0 ? 'window ' + (window + 1) + ' of ' + windows.length : 'before the forecast\'s first window';
    return {
      line: compact('Health, ' + where + (health.trend ? '. ' + health.trend : ''), 96),
      window: window,
      visible: true
    };
  }

  function renderHealthHud() {
    if (!refs.healthLine) { return; }
    var frames = state.result?.frames || [];
    var model = healthHudModel(state.health || null, frames[state.frameIndex]);
    fitOverlayToHealth(model.visible);
    refs.healthLine.setAttribute('value', model.line);
    refs.healthLine.setAttribute('data-codexr-health-window', String(model.window));
    if (refs.healthStrip) {
      refs.healthStrip.el.setAttribute('visible', model.visible ? 'true' : 'false');
      if (model.visible) { refs.healthStrip.render(state.health, model.window); }
    }
  }
