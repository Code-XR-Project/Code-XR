// == projectEvolutionRuntime.js | healthHud (assembled per manifest.json; see COMPONENTS.md) ==
  // The health strip in the playback HUD (#654): the Code Forecast's health
  // timeline (truck factor, orphaned files, storms per window, replayed on the
  // host by src/core/forecast/forecastHealth.ts) drawn under the frame line,
  // with the window that holds the current frame highlighted, so the playhead
  // and the project's health move together.
  //
  // It reads the forecast the host already wrote (`/forecast/forecast.json`,
  // the stable copy ForecastService keeps beside the revisioned one), once per
  // showing of the HUD; no forecast yet (or an offline export) leaves a hint.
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

  function requestHealth() {
    if (refs.healthRequested || typeof root.fetch !== 'function') { return; }
    refs.healthRequested = true;
    root.fetch(HEALTH_URL, { cache: 'no-store' })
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
    if (!health) { return { line: HEALTH_HINT, window: -1, visible: false }; }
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
    refs.healthLine.setAttribute('value', model.line);
    refs.healthLine.setAttribute('data-codexr-health-window', String(model.window));
    if (refs.healthStrip) {
      refs.healthStrip.el.setAttribute('visible', model.visible ? 'true' : 'false');
      if (model.visible) { refs.healthStrip.render(state.health, model.window); }
    }
  }
