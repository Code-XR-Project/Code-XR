// == forecastRuntime.js | healthCard (assembled per manifest.json; see COMPONENTS.md) ==
  // The Health card (#654) at the foot of the forecast panel, in both layers:
  // how the truck factor, the orphaned files and the storm count moved over
  // the forecast's windows (dataset.health, replayed on the host by
  // src/core/forecast/forecastHealth.ts), as the shared health strip of
  // CodeXRCommonRuntime with the last window highlighted, and the headline
  // trend. A dataset from before #654 has no `health`: the card says so.
  // Self-contained: controllerPanel only calls buildHealthCard/renderHealthCard.

  var HEALTH_CARD = { dividerY: -3.78, titleY: -4.0, trendY: -4.27, stripY: -4.82 };

  /** The health block of a dataset, or null (older datasets, a malformed block). */
  function normalizeHealth(raw) {
    if (!raw || !Array.isArray(raw.windows)) { return null; }
    var count = function (value) { return Number.isFinite(Number(value)) && value !== null ? Math.max(0, Number(value)) : null; };
    var windows = raw.windows.filter(function (point) { return point && Number.isInteger(point.window); }).map(function (point) {
      return {
        window: point.window,
        startAt: count(point.startAt),
        endAt: count(point.endAt),
        files: count(point.files) || 0,
        truckFactor: count(point.truckFactor),
        truckFactorClassic: count(point.truckFactorClassic),
        orphaned: count(point.orphaned),
        singleOwner: count(point.singleOwner),
        storms: count(point.storms)
      };
    });
    return windows.length ? { windows: windows, trend: typeof raw.trend === 'string' ? raw.trend : '' } : null;
  }

  /** The card's words (pure: tests read it). */
  function healthCardModel(dataset) {
    var health = dataset?.status === 'ready' ? dataset.health : null;
    var windows = Array.isArray(health?.windows) ? health.windows : [];
    if (!windows.length) {
      return {
        title: 'Health over time',
        trend: dataset?.status === 'ready' ? 'Recompute to see how the project\'s health moved.' : '',
        current: -1,
        health: null
      };
    }
    var size = dataset.history?.windowSize || 0;
    return {
      title: 'Health over ' + windows.length + ' windows' + (size ? ' of ' + size + ' commits' : ''),
      trend: health.trend || '',
      current: windows[windows.length - 1].window,
      health: health
    };
  }

  function buildHealthCard(panel) {
    panel.appendChild(entity('a-plane', {
      position: '0 ' + HEALTH_CARD.dividerY + ' 0.015', width: 5.8, height: 0.012,
      material: 'color: ' + ACCENT + '; opacity: 0.6; transparent: true; shader: flat'
    }));
    refs.healthTitle = text('', PANEL.left + ' ' + HEALTH_CARD.titleY + ' 0.02', 5.7, '#bae6fd', 'left', 60);
    refs.healthTrend = text('', PANEL.left + ' ' + HEALTH_CARD.trendY + ' 0.02', 5.7, '#e2e8f0', 'left', 66);
    refs.healthTrend.setAttribute('data-codexr-role', 'forecast health-trend');
    panel.appendChild(refs.healthTitle);
    panel.appendChild(refs.healthTrend);
    refs.healthStrip = root.CodeXRCommonRuntime?.createHealthStrip?.({ width: 5.7, rowHeight: 0.17 }) || null;
    if (refs.healthStrip) {
      refs.healthStrip.el.setAttribute('position', '0 ' + HEALTH_CARD.stripY + ' 0.02');
      refs.healthStrip.el.setAttribute('data-codexr-role', 'forecast health-strip');
      panel.appendChild(refs.healthStrip.el);
    }
  }

  function renderHealthCard() {
    if (!refs.healthTitle) { return; }
    var model = healthCardModel(state.dataset);
    setText(refs.healthTitle, model.title);
    var worse = /\(worse\)$/.test(model.trend);
    var better = /\(better\)$/.test(model.trend);
    setText(refs.healthTrend, model.trend, worse ? '#fca5a5' : better ? '#86efac' : '#e2e8f0');
    if (refs.healthStrip) {
      setNodeVisible(refs.healthStrip.el, !!model.health);
      if (model.health) { refs.healthStrip.render(model.health, model.current); }
    }
  }
