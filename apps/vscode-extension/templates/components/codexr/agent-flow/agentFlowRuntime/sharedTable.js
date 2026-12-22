// == agentFlowRuntime.js | sharedTable (assembled per manifest.json; see COMPONENTS.md) ==
  // Agent Flow for several people (#1177): what one of them does on purpose is
  // seen by everyone in the room, through the shared interactions of the
  // collaboration runtime. Shared: the transport (timeline, turns, play, pace),
  // the clicked legend, a turn card opened by hand and the view switches.
  // Private: hovering, the camera and the Director, and a replay file opened
  // on this screen. The scene's own code calls the plain functions; whatever a
  // person presses goes through the *ByPerson ones here.

  // While both play, this many steps apart is the network, not a drift.
  var SHARED_DRIFT_STEPS = 3;
  var shared = { playback: null, pin: null, turnCard: null, toggles: null };

  /** The session on the table, as a guest without the chat knows it too (its id is not the same for them). */
  function sharedContext() {
    var session = state.dataset?.session;
    if (!session || state.localReplay) { return null; }
    return (session.source || '') + '@' + (session.startedAt || '');
  }

  function sharedReady() { return !!(state.active && view?.cityState); }

  // -- Transport ---------------------------------------------------------------

  function readSharedPlayback() {
    var p = sharedReady() ? state.playback?.getState() : null;
    return p ? {
      index: p.index, playing: p.playing, speed: p.speed, realTime: p.realTime, followLive: p.followLive,
      maxGapMs: p.maxGapMs, asked: state.replayedAt || 0
    } : null;
  }

  function applySharedPlayback(entry, meta) {
    // A recording films this screen: the room waits until it ends.
    if (!sharedReady() || isRecording()) { return false; }
    var playback = state.playback;
    var there = entry.value || {};
    var here = playback.getState();
    if (there.speed !== here.speed) { playback.setSpeed(there.speed); }
    if (there.realTime !== here.realTime) { playback.setRealTime(there.realTime); }
    if (there.followLive !== here.followLive) { playback.setFollowLive(there.followLive); }
    // A replay asked from the chat, already started by another page: not again here.
    if (there.asked > state.replayedAt) { state.replayedAt = there.asked; }
    var index = Math.max(-1, Math.min(here.count - 1, Math.floor(Number(there.index))));
    if (!Number.isFinite(index)) { return true; }
    var apart = Math.abs(index - here.index);
    if (meta?.tick && here.playing && apart <= SHARED_DRIFT_STEPS) { return true; }
    if (!there.playing) {
      if (!here.playing && index === here.index + 1) { playback.stepForward(); }
      else if (here.playing || apart) { playback.seek(index); }
      return true;
    }
    if (apart) { playback.seek(index); }
    // Playing at the last step of a finished session is having finished.
    if (index < here.count - 1 || (here.live && there.followLive)) { playback.play(there.maxGapMs || undefined); }
    return true;
  }

  /** The person pressed something of the transport: this screen does it, and the room follows. */
  function playbackByPerson(action, value) {
    var playback = state.playback;
    if (!playback) { return undefined; }
    var result = playback[action](value);
    shared.playback?.acted();
    return result;
  }

  // -- Clicked legend ----------------------------------------------------------

  /** A pin as the room knows it: by path, since another revision may number the files differently. */
  function sharedPinOf(v) {
    var pin = v?.pin;
    if (!pin) { return null; }
    if (pin.station) { return { station: pin.station }; }
    var file = v.files[pin.file];
    return file ? { path: file.path, floor: pin.floor, name: file.floors?.[pin.floor]?.name || '' } : null;
  }

  function applySharedPin(entry) {
    if (!sharedReady()) { return false; }
    var wanted = entry.value;
    if (!wanted) { setPin(view, null); return true; }
    if (wanted.station) { setPin(view, { file: -1, floor: -1, station: String(wanted.station) }); return true; }
    var file = pointerFileIndex(view.files, wanted.path);
    if (file < 0) { setPin(view, null); return true; }
    var floors = view.files[file].floors || [];
    var floor = Number.isInteger(wanted.floor) ? wanted.floor : -1;
    if (floor >= 0 && floors[floor]?.name !== wanted.name) {
      floor = floors.findIndex(function (candidate) { return candidate?.name === wanted.name; });
    }
    setPin(view, { file: file, floor: floor });
    return true;
  }

  /** The person clicked a building, a floor or a station: its card stays, for everyone. */
  function togglePinByPerson(v, fileIndex, floorIndex, station) {
    var pin = togglePin(v, fileIndex, floorIndex, station);
    shared.pin?.share(sharedPinOf(v));
    return pin;
  }

  // -- Turn card ---------------------------------------------------------------

  function shareTurnCard(v) {
    var turn = v?.turnSummary?.turn;
    shared.turnCard?.share({ turn: Number.isInteger(turn) ? turn : -1, step: v?.cityState?.stepIndex ?? -1 });
  }

  function applySharedTurnCard(entry) {
    if (!sharedReady()) { return false; }
    var wanted = entry.value || {};
    if (!(wanted.turn >= 0)) { hideTurnSummary(view); return true; }
    // A card goes with the step it was opened at: past it, everyone's is closed.
    var here = state.playback.getState();
    if (wanted.step !== view.cityState.stepIndex && !here.playing) { return true; }
    if (view.turnSummary?.turn !== wanted.turn) { showTurnSummary(view, wanted.turn, 'manual'); }
    return true;
  }

  function toggleTurnSummaryByPerson(v, turnIndex) {
    var model = toggleTurnSummary(v, turnIndex);
    shareTurnCard(v);
    return model;
  }

  function hideTurnSummaryByPerson(v) {
    hideTurnSummary(v);
    shareTurnCard(v);
  }

  // -- View switches -----------------------------------------------------------

  function applySharedToggles(entry) {
    var items = entry.items || {};
    Object.keys(items).forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(state.toggles, key) && state.toggles[key] !== !!items[key]) { setToggle(key, !!items[key]); }
    });
    return true;
  }

  function setToggleByPerson(key, enabled) {
    setToggle(key, enabled);
    if (Object.prototype.hasOwnProperty.call(state.toggles, key)) { shared.toggles?.shareItem(key, state.toggles[key]); }
  }

  // -- The room ----------------------------------------------------------------

  function registerSharedTable(connection) {
    if (!connection.createSharedPlayback || shared.playback) { return; }
    shared.playback = connection.createSharedPlayback({
      facet: 'agent-flow:playback',
      context: sharedContext,
      read: readSharedPlayback,
      apply: applySharedPlayback,
      describe: function (entry) { return entry.value?.playing ? 'plays the session' : 'moved the session'; }
    });
    shared.pin = connection.createSharedInteraction({
      facet: 'agent-flow:pin',
      context: sharedContext,
      apply: applySharedPin,
      describe: function (entry) { return entry.value ? 'opened a card' : 'closed a card'; }
    });
    shared.turnCard = connection.createSharedInteraction({
      facet: 'agent-flow:turn-card',
      context: sharedContext,
      apply: applySharedTurnCard,
      describe: function (entry) { return entry.value?.turn >= 0 ? 'opened a turn card' : ''; }
    });
    shared.toggles = connection.createSharedInteraction({
      facet: 'agent-flow:view',
      context: function () { return 'view'; },
      items: function () { return Object.assign({}, state.toggles); },
      apply: applySharedToggles,
      describe: function () { return 'changed the view'; }
    });
    state.disposables.push(function () {
      Object.keys(shared).forEach(function (name) { shared[name]?.dispose(); shared[name] = null; });
    });
  }

  /** The city was built again: the card everyone keeps open is opened on it. */
  function reopenSharedCards() {
    shared.playback?.retry();
    shared.pin?.reapply();
    shared.turnCard?.retry();
  }

  /** The mode is being left, by everyone: who led the replay leaves it paused for whoever joins later. */
  function leaveSharedPlayback() {
    if (shared.playback?.leads() && state.playback?.getState().playing) {
      state.playback.pause();
      shared.playback.acted();
    }
  }
