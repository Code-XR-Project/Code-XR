// == futuresRuntime.js | configAndState (assembled per manifest.json; see COMPONENTS.md) ==
// Alternative futures (#1006): the seventh analysis type. An agent built one
// change in several ways, each in its own git worktree; this mode sets the
// base city (the classic analysis of the folder) and one city per future
// side by side on the analysis table, on ONE shared ground plan, so a file
// stands on the same lot in every city. New files are bluish green, files
// that grew in complexity amber (vermillion for +5 or more), simpler ones sky
// blue, edited but unchanged ones light grey, deleted ones ghosts (Okabe-Ito,
// colour-blind safe). The dataset contract is FuturesSceneDataset in
// src/core/futures/futuresScene.ts; the protocol is in docs/futures/xr-mode.md.
(function registerCodeXRFuturesRuntime(root) {
  'use strict';

  var MODE = 'futures';
  var ENTITY_KIND = 'futures';
  var ENTITY_ID = 'main';
  var COMPONENT = 'codexr-futures';
  var RAYCAST_CLASS = 'babiaxraycasterclass';
  var ACCENT = '#e879f9';
  var ROOT_ID = 'codexrFuturesRoot';
  // The tabletop (same anchor as the forecast and Agent Flow: the slab ends at y = 0.92).
  var ROOT_POSITION = { x: 0, y: 0.935, z: -18 };
  // The row of cities on the 6.514 x 4.118 table: the usable width, the gap
  // between two cities, the deepest a city may be, and where the row sits
  // (a little towards the front: the plaques stand behind each city).
  var ROW = { width: 6.1, gap: 0.14, maxDepth: 2.5, z: 0.3 };
  // Building heights at the largest slot (2.5 m); smaller slots scale them down.
  var HEIGHT = { max: 0.5, min: 0.02, plate: 0.006, plateStep: 0.005 };
  var PLAQUE = { gap: 0.08, bottom: 0.06, lines: 5, maxWidth: 1.7 };
  var CONFIRM_MS = 4000;
  var MAX_FUTURES = 4;

  var COLORS = {
    ground: '#141826',
    plate: ['#262b3d', '#222739', '#1e2233', '#1a1e2d', '#171a28'],
    ghost: '#dbe4f0',
    hover: '#ffffff',
    text: '#e2e8f0',
    muted: '#94a3b8',
    plaque: '#0f1220',
    suggested: '#009E73',
    adopted: '#56B4E9',
    pass: '#009E73',
    fail: '#D55E00'
  };
  var STATUS_COLOR = {
    base: '#cbd5e1', pending: '#94a3b8', preparing: '#94a3b8', running: '#fde68a', measuring: '#fde68a',
    ready: '#a7f3d0', failed: '#fca5a5', cancelled: '#94a3b8', adopted: '#bae6fd', discarded: '#64748b'
  };

  var state = {
    initialized: false,
    active: false,
    availability: 'loading',
    unavailableReason: '',
    entity: null,
    dataset: null,
    loadedKey: '',
    loadGeneration: 0,
    requested: false,
    motion: true,
    status: '',
    statusError: false,
    // A pending two-step action: { action: 'adopt' | 'discard', id, until }.
    confirm: null,
    focusCity: null,
    disposables: [],
    unregisterMode: null,
    unregisterLifecycle: null,
    unregisterPanel: null,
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
  function sceneText(value) { return common().sceneText(value); }
  function setNodeVisible(node, visible) { common().setNodeVisible(node, visible); }
  function compact(value, max) { return common().truncateText(value, max); }
  function trackResource(owner, resource) { return common().trackResource(owner, resource); }
  function disposeTracked(owner) { common().disposeTracked(owner); }
  function prefersReducedMotion() { return common().prefersReducedMotion(); }
  function now() { return Date.now(); }

  function text(value, position, width, color, align, wrapCount) {
    return entity('a-text', {
      value: sceneText(value || ''), position: position || '0 0 0.002', width: width || 1,
      color: color || COLORS.text, align: align || 'left', baseline: 'center',
      'wrap-count': wrapCount || 40
    });
  }

  function setText(node, value, color) {
    if (!node) { return; }
    node.setAttribute('value', sceneText(value == null ? '' : String(value)));
    if (color) { node.setAttribute('color', color); }
  }

  function signed(value) {
    var number = Number(value) || 0;
    return number > 0 ? '+' + number : String(number);
  }

  function fileName(path) {
    return String(path || '').split('/').pop() || '';
  }

  function setStatus(message, isError) {
    state.status = message || '';
    state.statusError = !!isError;
    if (refs.panelStatus) {
      setText(refs.panelStatus, compact(state.status, 150), isError ? '#fca5a5' : '#fde68a');
    }
  }
