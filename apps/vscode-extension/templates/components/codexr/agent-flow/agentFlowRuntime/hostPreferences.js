// == agentFlowRuntime.js | hostPreferences (assembled per manifest.json; see COMPONENTS.md) ==
  // #1154: how the person's settings say Agent Flow starts (`agentFlow` in
  // #codexr-scene-preferences, packages/user-preferences), and a change of
  // them while the scene is open (the room's `scene-preferences`). Only a
  // value that changed is applied, so what the viewer set in the panel stays.

  var SCENE_PREFERENCES_ID = 'codexr-scene-preferences';
  var SCENE_PREFERENCES_MESSAGE = 'scene-preferences';
  var HOST_DEFAULTS = { realTime: true, speed: 1, director: false, seeThrough: true, heat: false };
  var hostPreferences = Object.assign({}, HOST_DEFAULTS);
  /** The Director the settings ask for waits for the mode, and starts once: turned off by hand, it stays off. */
  var directorPending = false;

  /** Every value valid, the default for anything missing or malformed. */
  function normalizeHostPreferences(payload) {
    var given = payload && typeof payload === 'object' && payload.agentFlow;
    var result = Object.assign({}, HOST_DEFAULTS);
    if (!given || typeof given !== 'object') { return result; }
    Object.keys(result).forEach(function (key) {
      if (typeof given[key] === typeof result[key] && (key !== 'speed' || given.speed > 0)) { result[key] = given[key]; }
    });
    return result;
  }

  /** `live`: the person changed a setting with the scene open; at the start, what the room already shows wins. */
  function applyHostPreferences(payload, live) {
    var pace = live ? playbackByPerson : function (action, value) { state.playback?.[action](value); };
    var toggle = live ? setToggleByPerson : setToggle;
    var next = normalizeHostPreferences(payload);
    var before = hostPreferences;
    hostPreferences = next;
    if (next.realTime !== before.realTime) { pace('setRealTime', next.realTime); }
    if (next.speed !== before.speed) { pace('setSpeed', next.speed); }
    ['seeThrough', 'heat'].forEach(function (key) {
      if (next[key] !== before[key]) { toggle(key, next[key]); }
    });
    // The camera of a guest is theirs (#1446).
    if (next.director !== before.director) {
      directorPending = next.director;
      if (!next.director && isLocalViewer()) { setDirector(false, 'user'); }
      startPendingDirector();
    }
  }

  function startPendingDirector() {
    if (!directorPending || !state.active) { return; }
    directorPending = false;
    if (!isImmersiveScene() && isLocalViewer()) { setDirector(true, 'host'); }
  }

  function readHostPreferences() {
    try {
      applyHostPreferences(JSON.parse(doc()?.getElementById?.(SCENE_PREFERENCES_ID)?.textContent || '{}'));
    } catch {
      // Not the JSON the core writes: Agent Flow starts with its defaults.
    }
  }

