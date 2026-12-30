// == agentFlowRuntime.js | configAndState (assembled per manifest.json; see COMPONENTS.md) ==
// Agent Flow: the fifth analysis type. Replays (or tails) an AI coding agent
// session on the analysis table: the analysed folder drawn as a city of files,
// a probe that hops to every file the agent reads, searches, edits or runs,
// and a timeline along the table's front edge. The dataset contract is
// src/core/agent-flow/agentFlowModels.ts (AgentFlowDataset / AgentFlowEntity).
(function registerCodeXRAgentFlowRuntime(root) {
  'use strict';

  var MODE = 'agent-flow';
  var ENTITY_KIND = 'agent-flow';
  var ENTITY_ID = 'main';
  var COMPONENT = 'codexr-agent-flow';
  var RAYCAST_CLASS = 'babiaxraycasterclass';
  // The buttons of Agent Flow's panels and cards.
  var BUTTON_CLASS = 'codexr-agent-flow-button';
  var ACCENT = '#10b981';
  // Same anchor as the dependency graph root ('0 1.02 -18'), lowered onto the
  // tabletop: the table's top slab ends at y = 0.92 and its glass sits about
  // 1.5 cm above it, so the city stands ON the table instead of floating.
  var ROOT_ID = 'codexrAgentFlowRoot';
  var ROOT_POSITION = { x: 0, y: 0.935, z: -18 };
  // Where the scene opens in Agent Flow (#1556): from the room's own start, 7 m
  // from the table, neither the timeline nor the panel can be read.
  var ARRIVAL_Z = -13.1;
  // The panel for the settings, beside the table instead of at its corner:
  // metres from that corner outwards, up and towards the table's middle.
  var PANEL_DOCK = { out: 0.8, up: 0.36, back: 1.55, scale: 1 };
  // The city box (AGENT_FLOW_TABLE in agentFlowModels.ts) and the visible table.
  // maxHeight keeps the skyline under a standing viewer's eye line (the table
  // top is 0.935 m up), so the UFO lane above it is at eye height.
  var CITY = { width: 4.7, depth: 2.35, maxHeight: 0.55, minHeight: 0.04 };
  // The timeline is a lectern along the front edge (the side facing the
  // viewer, +z), tilted toward the user: flat on the table it would be read at
  // a grazing angle from where people stand.
  var TIMELINE = { width: 4.4, height: 0.5, x: 0, y: 0.165, z: 1.66, tilt: -58 };
  // Front-left corner: commands are about the whole project, not one file.
  var CONSOLE_PILLAR = { x: -2.78, z: 1.2, height: 0.36, radius: 0.07 };
  // The sub-agents' hangar, beside the tower (the tower doubles as the control
  // tower the main agent coordinates them from): a vaulted shed along x with
  // its mouth to the city (+x) and launch pads on the apron in front. Its
  // width grows with the bays (one per sub-agent out at the same time, 1-4);
  // its front edge (+z) stays clear of the tower.
  var HANGAR = { x: -2.86, frontZ: 0.98, length: 0.4, height: 0.15, bayWidth: 0.13, margin: 0.06, apron: 0.28, maxBays: 4 };
  var TRAIL_HOPS = 24;
  var HOP_SAMPLES = 10;
  var BASE_STEP_MS = 900;
  var BASE_HOP_MS = 400;
  // Playback pace = timing x multiplier. With "Real time" on (the default) a
  // step waits the real gap since the previous one (playbackMachine); off,
  // every step takes BASE_STEP_MS. The multiplier (1x by default) divides
  // either, so 2x is twice as fast as the session ran live.
  var SPEED_PRESETS = [0.5, 1, 2, 4];
  var REAL_TURN_GAP_MS = 2500;
  // The shortest hop a real-time burst may squeeze the animation into.
  var REAL_MIN_HOP_MS = 120;
  var SOURCE_PAGE_SIZE = 4;

  // Visual verbs (docs/agent-flow/research.md section 3.1): cool observation,
  // warm mutation, low saliency for steps without a code location.
  var COLORS = {
    read: '#22d3ee',
    search: '#a78bfa',
    write: '#fb923c',
    created: '#4ade80',
    executeOk: '#34d399',
    executeFailed: '#f43f5e',
    failed: '#f43f5e',
    unread: '#f59e0b',
    probe: '#e0f2fe',
    think: '#cbd5e1',
    // An MCP call: the telecommunication link to a server's planet (mcpSky.js).
    mcp: '#e879f9',
    base: '#526177',
    baseDark: '#3b4759',
    parapet: root.CodeXRCityRuntime.PARAPET.color,
    outside: '#5f5b7a',
    deltaUp: '#f87171',
    deltaDown: '#60a5fa',
    heatRead: '#3b82f6',
    heatSearch: '#8b5cf6',
    playhead: '#f8fafc',
    text: '#e2e8f0',
    muted: '#94a3b8',
    panel: '#0f172a'
  };
  // Workers: the main agent is emerald (ACCENT); subagents cycle these.
  var ACTOR_PALETTE = ['#38bdf8', '#f472b6', '#facc15', '#a78bfa', '#fb923c'];
  // Live construction effects at once (scaffolds, cones, beacons, signs).
  var EFFECT_CAP = 40;
  var WORKER_CAP = 12;
  // Turn rings: a sequential sky -> emerald -> amber ramp (first turn coolest).
  var TURN_RAMP = ['#38bdf8', '#10b981', '#facc15'];

  var state = {
    initialized: false,
    active: false,
    availability: 'loading',
    unavailableReason: '',
    entity: null,
    dataset: null,
    timeline: null,
    loadGeneration: 0,
    // The download on its way: { sourceId, generation, done, next } (datasetAndProtocol.js).
    download: null,
    viewGeneration: 0,
    loadError: null,
    sources: [],
    activeSourceId: null,
    sourcePage: 0,
    // #1139: the Claude Code chat whose row asks "Delete this chat? Yes / No".
    confirmDeleteId: null,
    sourcesRequested: false,
    toggles: { trail: true, wake: false, heat: false, blast: false, rings: false, seeThrough: true, forecast: true },
    // What the table shows (sceneViews.js): the city, or another view of the same session.
    sceneView: 'city',
    // What the area, the height and the colour of the city are (cityVariables.js).
    city: { area: 'lines', height: 'lines', color: 'activity' },
    motion: true,
    // Rooms and brick on the facades; off while the frame rate is at its lowest (cityFacades.js).
    facadeDetail: true,
    status: '',
    statusError: false,
    disposables: [],
    unregisterMode: null,
    unregisterLifecycle: null,
    unregisterPanel: null,
    unsubscribeBudget: null,
    originalRoots: [],
    playback: null,
    // #1141: what the chat's agent or the editor points at (pointer.js).
    pointer: null,
    // #1148: the last replay request this page answered (its time).
    replayedAt: 0
  };
  var refs = {};

  function doc() { return root.document || null; }
  function three() { return root.AFRAME?.THREE || root.THREE || null; }
  function client() { return root.CodeXRCollaborationRuntime?.getClient?.(root) || null; }
  function sceneEl() { return doc()?.querySelector?.('a-scene') || null; }
  function now() { return root.performance?.now ? root.performance.now() : Date.now(); }

  // Scene helpers shared by every analysis runtime: codexrCommonRuntime.js is
  // loaded before this runtime in every A-Frame scene (COMPONENTS.md, load order).
  function common() { return root.CodeXRCommonRuntime; }
  function entity(tag, attributes) { return common().createEntity(tag, attributes); }
  /** Text for the 3D labels, folded to what the scene font prints (#664). */
  function sceneText(value) { return common().sceneText(value); }
  function setNodeVisible(node, visible) { common().setNodeVisible(node, visible); }
  function compact(value, max) { return common().truncateText(value, max); }

  var TEXT = { position: '0 0 0.02', width: 5, color: '#ffffff', align: 'center', wrapCount: 42, fold: true };
  function text(value, position, width, color, align, wrapCount) {
    return common().createText(TEXT, value, position, width, color, align, wrapCount);
  }

  function setText(node, value, color) {
    if (!node) { return; }
    // The panel re-renders on every playback change: an unchanged label must
    // not go through A-Frame's attribute parsing again (#475).
    var next = value == null ? '' : String(value);
    if (node.codexrTextValue !== next) {
      node.codexrTextValue = next;
      node.setAttribute('value', sceneText(next));
    }
    if (color && node.codexrTextColor !== color) {
      node.codexrTextColor = color;
      node.setAttribute('color', color);
    }
  }

  function setStatus(message, isError) {
    state.status = message || '';
    state.statusError = !!isError;
    if (refs.panelStatus) {
      setText(refs.panelStatus, state.status, isError ? '#fca5a5' : '#fde68a');
    }
  }
