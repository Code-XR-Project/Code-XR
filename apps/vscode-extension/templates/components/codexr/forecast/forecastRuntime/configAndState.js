// == forecastRuntime.js | configAndState (assembled per manifest.json; see COMPONENTS.md) ==
// Code Forecast (#618): the sixth analysis type. The analysed folder as a
// city of files under a weather layer: storm clouds with lightning over the
// files most likely to need a bug fix, rain over the files most likely to
// change, clear sky over the stable rest. The model is trained on the
// project's own Git history (src/core/forecast/, docs/forecast/README.md);
// the dataset contract is ForecastDataset / ForecastEntity in
// src/core/forecast/forecastModels.ts.
(function registerCodeXRForecastRuntime(root) {
  'use strict';

  var MODE = 'forecast';
  var ENTITY_KIND = 'forecast';
  var ENTITY_ID = 'main';
  var COMPONENT = 'codexr-forecast';
  var RAYCAST_CLASS = 'babiaxraycasterclass';
  var ACCENT = '#38bdf8';
  var ROOT_ID = 'codexrForecastRoot';
  // The tabletop (same anchor as Agent Flow: the slab ends at y = 0.92).
  var ROOT_POSITION = { x: 0, y: 0.935, z: -18 };
  // The city box on the 6.514 x 4.118 table, and the sky above it. maxHeight
  // keeps the skyline low enough that the clouds float at a standing
  // viewer's eye line instead of over their head.
  var CITY = { width: 5.3, depth: 3.05, maxHeight: 0.46, minHeight: 0.025, z: -0.12 };
  var SKY = { stormY: 0.74, rainY: 0.8, cloudY: 0.86, puffs: 5, minRadius: 0.06, maxRadius: 0.15 };
  var RAIN = { dropsPerCell: 40, stormDrops: 56, length: 0.05, speed: 1.15, maxCells: 18 };
  var LIGHTNING = { minGapMs: 1600, maxGapMs: 5200, flashMs: 220 };
  var TOP_LIST = 10;
  var LABELS = 6;

  // Night-slate city; warm only where the forecast is. One ramp (by the
  // percentile of the selected risk), so the warmest roofs are always the
  // top of the panel's list.
  var RISK_RAMP = [
    [0, '#26344a'],
    [0.5, '#2f4a66'],
    [0.78, '#3f7fa8'],
    [0.9, '#f59e0b'],
    [0.97, '#f97316'],
    [1, '#ef4444']
  ];
  var COLORS = {
    plate: ['#1f2a3a', '#1b2534', '#18212e', '#151d29', '#121a24'],
    stormCloud: '#2b303b',
    stormFlash: '#e0e7ff',
    rainCloud: '#7c8798',
    overcast: '#a5b0bf',
    rain: '#93c5fd',
    bolt: '#fef3c7',
    glint: '#fde68a',
    sun: '#fbbf24',
    hover: '#ffffff',
    text: '#e2e8f0',
    muted: '#94a3b8'
  };
  var WEATHER_COLOR = { storm: '#a78bfa', rain: '#60a5fa', cloud: '#cbd5e1', clear: '#fbbf24' };
  var WEATHER_LABEL = { storm: 'Storm: likely bug fix', rain: 'Rain: likely to change', cloud: 'Overcast: above average', clear: 'Clear: stable' };

  var state = {
    initialized: false,
    active: false,
    availability: 'loading',
    unavailableReason: '',
    entity: null,
    dataset: null,
    loadGeneration: 0,
    target: 'fix',
    // #1038: whose ranking the panel lists, the forecast's ('v2') or the fine-tuned model's ('learned').
    source: 'v2',
    focusPath: null,
    flyOnOpen: false,
    // The Knowledge layer (#640): which layer, names or initials, the highlighted author.
    layer: 'weather',
    showNames: false,
    focusAuthor: null,
    // The Climate layer (#988): the district highlighted from the panel.
    focusDistrict: null,
    // The Briefing tour (#646): the briefing the server attached, and a tour asked for before the city was up.
    briefing: null,
    briefingKey: '',
    briefingGeneration: 0,
    tourPending: false,
    // The requests a deactivate kept for an immediate re-activation (modeLifecycle.js).
    bounce: null,
    touring: false,
    motion: true,
    status: '',
    statusError: false,
    runRequested: false,
    disposables: [],
    unregisterMode: null,
    unregisterLifecycle: null,
    unregisterPanel: null,
    unsubscribeBudget: null,
    collaborationRegistered: false
  };
  var refs = {};
  var view = null;

  function doc() { return root.document || null; }
  function three() { return root.AFRAME?.THREE || root.THREE || null; }
  function client() { return root.CodeXRCollaborationRuntime?.getClient?.(root) || null; }
  function sceneEl() { return doc()?.querySelector?.('a-scene') || null; }

  // Scene helpers shared by every analysis runtime: codexrCommonRuntime.js is
  // loaded before this runtime in every A-Frame scene (COMPONENTS.md, load order).
  function common() { return root.CodeXRCommonRuntime; }
  function entity(tag, attributes) { return common().createEntity(tag, attributes); }
  /** Text for the 3D labels, folded to what the scene font prints (#664). */
  function sceneText(value) { return common().sceneText(value); }
  function setNodeVisible(node, visible) { common().setNodeVisible(node, visible); }
  function compact(value, max) { return common().truncateText(value, max); }

  function text(value, position, width, color, align, wrapCount) {
    return entity('a-text', {
      value: value || '', position: position || '0 0 0.02', width: width || 5,
      color: color || '#ffffff', align: align || 'center', baseline: 'center',
      'wrap-count': wrapCount || 42
    });
  }

  function setText(node, value, color) {
    if (!node) { return; }
    node.setAttribute('value', value == null ? '' : String(value));
    if (color) { node.setAttribute('color', color); }
  }

  /** A file name that fits: the base name, with its folder when there is room. */
  function shortPath(path, max) {
    var parts = String(path || '').split('/');
    var name = parts.pop() || '';
    var folder = parts.pop();
    var both = folder ? folder + '/' + name : name;
    return compact(both.length <= max ? both : name, max);
  }

  function percent(value) {
    return Number.isFinite(value) ? Math.round(value * 100) + '%' : '-';
  }

  function fixed(value, digits) {
    return Number.isFinite(value) ? value.toFixed(digits) : '-';
  }

  function hexToRgb(hex) {
    var value = parseInt(String(hex).replace('#', ''), 16);
    return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
  }

  function rgbToHex(rgb) {
    return '#' + rgb.map(function (channel) {
      var byte = Math.max(0, Math.min(255, Math.round(channel * 255)));
      return (byte < 16 ? '0' : '') + byte.toString(16);
    }).join('');
  }

  function mixHex(a, b, t) {
    var x = hexToRgb(a);
    var y = hexToRgb(b);
    return rgbToHex(x.map(function (channel, i) { return channel + (y[i] - channel) * t; }));
  }

  /** The ramp colour of a percentile in [0, 1]. */
  function riskColor(percentile) {
    var p = Math.max(0, Math.min(1, Number(percentile) || 0));
    for (var i = 1; i < RISK_RAMP.length; i += 1) {
      if (p <= RISK_RAMP[i][0]) {
        var low = RISK_RAMP[i - 1];
        var high = RISK_RAMP[i];
        return mixHex(low[1], high[1], (p - low[0]) / Math.max(1e-9, high[0] - low[0]));
      }
    }
    return RISK_RAMP[RISK_RAMP.length - 1][1];
  }

  /** Deterministic pseudo-random numbers (mulberry32): the same dataset always draws the same sky. */
  function seededRandom(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(value) {
    var hash = 2166136261;
    var input = String(value || '');
    for (var i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function setStatus(message, isError) {
    state.status = message || '';
    state.statusError = !!isError;
    if (refs.panelStatus) {
      setText(refs.panelStatus, state.status, isError ? '#fca5a5' : '#fde68a');
    }
  }

  function prefersReducedMotion() { return common().prefersReducedMotion(); }
