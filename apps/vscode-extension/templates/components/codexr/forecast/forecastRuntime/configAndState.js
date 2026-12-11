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
    focusPath: null,
    flyOnOpen: false,
    // The Knowledge layer (#640): which layer, names or initials, the highlighted author.
    layer: 'weather',
    showNames: false,
    focusAuthor: null,
    // The Briefing tour (#646): the briefing the server attached, and a tour asked for before the city was up.
    briefing: null,
    briefingKey: '',
    briefingGeneration: 0,
    tourPending: false,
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

  function entity(tag, attributes) {
    var el = doc().createElement(tag);
    Object.keys(attributes || {}).forEach(function (key) { el.setAttribute(key, attributes[key]); });
    return el;
  }

  function text(value, position, width, color, align, wrapCount) {
    return entity('a-text', {
      value: value || '', position: position || '0 0 0.02', width: width || 5,
      color: color || '#ffffff', align: align || 'center', baseline: 'center',
      'wrap-count': wrapCount || 42
    });
  }

  function setNodeVisible(node, visible) {
    if (!node) { return; }
    if (node.object3D) { node.object3D.visible = !!visible; }
    node.setAttribute?.('visible', visible ? 'true' : 'false');
  }

  /**
   * Text for the 3D labels (#664): the scene's text font (CodeXRTextFont,
   * codexr/text-font) prints Latin-1 and Latin Extended-A, so accented names
   * and Spanish stay as written and only characters outside it are folded or
   * replaced. Without that runtime (an older scene, a bare harness) the
   * A-Frame default is ASCII only: fold accents and typographic marks.
   */
  function sceneText(value) {
    var font = root.CodeXRTextFont;
    if (font && typeof font.displayText === 'function' && (!font.isInstalled || font.isInstalled())) { return font.displayText(value); }
    var text = String(value == null ? '' : value);
    if (text.normalize) { text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
    return text.replace(/[\u00bf\u00a1]/g, '').replace(/[\u00ab\u00bb\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x09\x0a\x20-\x7e]/g, '?');
  }

  function setText(node, value, color) {
    if (!node) { return; }
    node.setAttribute('value', value == null ? '' : String(value));
    if (color) { node.setAttribute('color', color); }
  }

  function compact(value, max) {
    var textValue = String(value == null ? '' : value);
    return textValue.length > max ? textValue.slice(0, Math.max(0, max - 3)) + '...' : textValue;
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

  function prefersReducedMotion() {
    try { return root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true; } catch (error) { return false; }
  }
