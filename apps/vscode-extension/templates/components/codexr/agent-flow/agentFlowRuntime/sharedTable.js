// == agentFlowRuntime.js | sharedTable (assembled per manifest.json; see COMPONENTS.md) ==
  // Agent Flow for several people (#1177): what one of them does on purpose is
  // seen by everyone in the room, through the shared interactions of the
  // collaboration runtime. Shared: the transport (timeline, turns, play, pace),
  // the clicked legend, a turn card opened by hand, the view switches and the
  // function somebody carries in their hands.
  // Private: hovering, the camera and the Director, and a replay file opened
  // on this screen. The scene's own code calls the plain functions; whatever a
  // person presses goes through the *ByPerson ones here.

  // While both play, this many steps apart is the network, not a drift.
  var SHARED_DRIFT_STEPS = 3;
  // A carried function: how often its page says where it is while it moves and
  // while it does not, and the silence after which its page is gone.
  var CARRY = { movingMs: 100, stillMs: 1500, silenceMs: 5000, follow: 0.25 };
  var shared = { playback: null, pin: null, toggles: null, carry: null };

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
      maxGapMs: p.maxGapMs, catchingUp: p.catchingUp, nextInMs: p.nextInMs, asked: state.replayedAt || 0, card: readTurnCard(view)
    } : null;
  }

  /** The turn card belongs to the step it stands at, so both travel together: { turn, auto } or null. */
  function readTurnCard(v) {
    var card = v.turnSummary;
    return card?.turn >= 0 ? { turn: card.turn, auto: card.how === 'auto' } : null;
  }

  function applySharedPlayback(entry, meta) {
    // A recording films this screen: the room waits until it ends.
    if (isRecording()) { share.roomMoved = true; return false; }
    if (!sharedReady()) { return false; }
    var there = entry.value || {};
    moveSharedPlayback(there, meta);
    // While it plays, every page opens the cards of the turns that end by itself.
    if (!meta?.tick || !there.playing) { applySharedTurnCard(there.card); }
    return true;
  }

  /** Stopped at another step than the room: this page drew the session again on its own. */
  function sharedPlaybackStrayed(entry) {
    var there = entry.value || {};
    var here = readSharedPlayback();
    if (!here || isRecording() || there.playing || here.playing || (there.followLive && state.playback.getState().live)) { return false; }
    return Math.min(state.playback.getState().count - 1, there.index) !== here.index;
  }

  /**
   * A hidden tab draws no frame, so no worker arrives and its replay falls
   * behind; a recording films a replay of its own. Neither leads.
   */
  function mayLeadPlayback() {
    return !isRecording() && !(doc()?.hidden && !isImmersiveScene());
  }

  function aloneInRoom() {
    return client()?.getState?.().participants?.length === 1;
  }

  /**
   * The recording ended. Alone, the room is where this page is now. With
   * others, back to where they are; a replay that goes on there without a
   * word yet comes with its next beat (they lead before this page does).
   */
  function rejoinSharedPlayback() {
    var there = shared.playback?.current?.()?.value;
    var moved = share.roomMoved;
    share.roomMoved = false;
    if (!there) { return; }
    if (aloneInRoom()) { shared.playback.acted(); } else if (moved || !there.playing) { shared.playback.reapply(); }
  }

  function moveSharedPlayback(there, meta) {
    // A replay asked from the chat, already started by another page: not again here.
    if (there.asked > state.replayedAt) { state.replayedAt = there.asked; }
    followPlayback(state.playback, there, meta);
  }

  /** This page's transport goes where the room says it is. */
  function followPlayback(playback, there, meta) {
    var here = playback.getState();
    if (there.speed !== here.speed) { playback.setSpeed(there.speed); }
    if (there.realTime !== here.realTime) { playback.setRealTime(there.realTime); }
    if (there.followLive !== here.followLive) { playback.setFollowLive(there.followLive); }
    var index = Math.max(-1, Math.min(here.count - 1, Math.floor(Number(there.index))));
    if (!Number.isFinite(index)) { return; }
    var apart = Math.abs(index - here.index);
    if (meta?.tick && here.playing && apart <= SHARED_DRIFT_STEPS) { return; }
    if (!there.playing) {
      if (!here.playing && index === here.index + 1) { playback.stepForward(); }
      else if (here.playing || apart) { playback.seek(index); }
      playback.setMaxGap(there.maxGapMs);
      return;
    }
    if (apart) { playback.seek(index); }
    playback.setMaxGap(there.maxGapMs);
    // Somebody is on the way to the present: at the same pace here.
    if (there.catchingUp && index < here.count - 1 && playback.datasetGrew(index + 1)) { return; }
    // Playing at the last step of a finished session is having finished.
    if (index >= here.count - 1 && !(here.live && there.followLive)) { return; }
    var wait = Number.isFinite(there.nextInMs) ? there.nextInMs : undefined;
    // Playing there already, with nothing to say of the wait: Play would take the next step at once (#1469).
    if (wait === undefined && here.playing && !apart) { return; }
    playback.play(there.maxGapMs || undefined, wait);
  }

  function applySharedTurnCard(card) {
    if (!(card?.turn >= 0)) { hideTurnSummary(view); return; }
    var here = readTurnCard(view);
    if (here?.turn !== card.turn || here.auto !== !!card.auto) { showTurnSummary(view, card.turn, card.auto ? 'auto' : 'manual'); }
  }

  /** The person pressed something of the transport: this screen does it, and the room follows. */
  function playbackByPerson(action, value) {
    var playback = state.playback;
    if (!playback) { return undefined; }
    var result = playback[action](value);
    if (!isRecording()) { shared.playback?.acted(); }
    return result;
  }

  // -- Clicked legend ----------------------------------------------------------

  /** A pin as the room knows it: by path, since another revision may number the files differently. */
  function sharedPinOf(v) {
    var pin = v?.pin;
    if (!pin) { return null; }
    if (pin.station) { return { station: pin.station }; }
    var file = v.files[pin.file];
    return file ? sharedFloorOf(v, pin.file, pin.floor) : null;
  }

  /**
   * A file's name in the room. One the analysis does not know may be a piece of
   * a command: a guest without the chat has it as `file-3`, its place in the
   * dataset (agentFlowGuestView.ts), and must not read more here (#1452).
   */
  function hiddenFromGuests(file) { return !file.language && !(file.loc > 0); }

  function sharedPathOf(file, index) { return hiddenFromGuests(file) ? 'file-' + index : file.path; }

  function fileOfSharedPath(files, path) {
    var place = /^file-(\d+)$/.exec(path);
    if (place && files[place[1]] && hiddenFromGuests(files[place[1]])) { return Number(place[1]); }
    return pointerFileIndex(files, path);
  }

  /** A floor by the name of its function and its place among those of that name: its number changes as functions come and go. */
  function sharedFloorOf(v, index, floor) {
    var file = v.files[index];
    var name = file.floors?.[floor]?.name || '';
    return { path: sharedPathOf(file, index), floor: floor, name: name, rank: name ? floorRank(file, floor) : 0 };
  }

  /** The same floor in this page's dataset, or null when its file is not there. */
  function floorHere(wanted, files) {
    var file = fileOfSharedPath(files, wanted.path);
    if (file < 0) { return null; }
    var floors = files[file].floors || [];
    var floor = Number.isInteger(wanted.floor) ? wanted.floor : -1;
    // A page of an older version says no rank: its number, when the name is right there.
    if (floor >= 0 && (Number.isInteger(wanted.rank) || floors[floor]?.name !== wanted.name)) {
      floor = floorOfRank(files[file], wanted.name, wanted.rank || 0);
    }
    return { file: file, floor: floor };
  }

  function applySharedPin(entry) {
    if (!sharedReady()) { return false; }
    var wanted = entry.value;
    if (!wanted) { setPin(view, null); return true; }
    if (wanted.station) { setPin(view, { file: -1, floor: -1, station: String(wanted.station) }); return true; }
    setPin(view, floorHere(wanted, view.files));
    return true;
  }

  /** The person clicked a building, a floor or a station: its card stays, for everyone. */
  function togglePinByPerson(v, fileIndex, floorIndex, station) {
    var pin = togglePin(v, fileIndex, floorIndex, station);
    shared.pin?.share(sharedPinOf(v));
    reportPinnedSelection(v, pin);
    return pin;
  }

  /** #1215: a building or floor the person pinned is what "this one" means to their AI chat (never Claude's own pointing). */
  function reportPinnedSelection(v, pin) {
    var file = pin && pin.file >= 0 ? v.files[pin.file] : null;
    if (!file?.path || file.deleted) { return; }
    var floor = pin.floor >= 0 ? file.floors?.[pin.floor] : null;
    var alive = floor && floor.diedStep < 0;
    root.CodeXRCommonRuntime?.reportSceneSelection?.({
      path: file.path,
      view: 'agent-flow',
      line: alive && floor.lineStart > 0 ? floor.lineStart : undefined,
      function: alive ? floor.name : undefined
    });
  }

  // -- Turn card ---------------------------------------------------------------

  function shareTurnCard() {
    if (!isRecording()) { shared.playback?.acted({ did: 'card' }); }
  }

  function toggleTurnSummaryByPerson(v, turnIndex) {
    var model = toggleTurnSummary(v, turnIndex);
    shareTurnCard();
    return model;
  }

  function hideTurnSummaryByPerson(v) {
    hideTurnSummary(v);
    shareTurnCard();
  }

  // -- View switches -----------------------------------------------------------

  function applySharedToggles(entry) {
    var items = entry.items || {};
    if (items.sceneView) { setSceneView(String(items.sceneView)); }
    if (items.city) { setCityVariables(items.city); }
    Object.keys(items).forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(state.toggles, key) && state.toggles[key] !== !!items[key]) { setToggle(key, !!items[key]); }
    });
    return true;
  }

  function setToggleByPerson(key, enabled) {
    setToggle(key, enabled);
    if (Object.prototype.hasOwnProperty.call(state.toggles, key)) { shared.toggles?.shareItem(key, state.toggles[key]); }
  }

  // -- A function in somebody's hands (handsRefactor.js) -------------------------

  /** What this person carries: which floor, over which building, and where on the table. */
  function readCarry(v) {
    var carry = v.refactor.carry;
    var over = v.files[carry.target];
    return Object.assign(sharedFloorOf(v, carry.file, carry.floor), {
      over: over ? sharedPathOf(over, carry.target) : null,
      at: carry.at ? [carry.at.x, carry.at.y, carry.at.z].map(function (n) { return Math.round(n * 1000) / 1000; }) : null
    });
  }

  function shareCarry(v) { shared.carry?.share(readCarry(v)); }

  function shareCarryEnd() { shared.carry?.share(null); }

  /** While it is carried: the others see it move. */
  function tellCarry(v) {
    var value = readCarry(v);
    var said = JSON.stringify(value);
    var carry = v.refactor.carry;
    var since = Date.now() - (carry.toldAt || 0);
    if (since < CARRY.movingMs || (said === carry.told && since < CARRY.stillMs)) { return; }
    // Not taken while the pick-up itself is on its way: said again on the next frame.
    if (!shared.carry?.tick(value)) { return; }
    carry.toldAt = Date.now();
    carry.told = said;
  }

  function applySharedCarry(entry) {
    if (!sharedReady() || !view.refactor) { return false; }
    // This person's own hands are full.
    if (view.refactor.carry) { return true; }
    var pick = entry.value ? floorHere(entry.value, view.files) : null;
    if (!pick || pick.floor < 0) { endSeenCarry(view); return true; }
    var seen = view.refactor.seen;
    if (seen?.file !== pick.file || seen?.floor !== pick.floor) {
      seen = view.refactor.seen = createCarry(view, pick);
    }
    seen.over = entry.value.over ? fileOfSharedPath(view.files, entry.value.over) : -1;
    seen.to = entry.value.at;
    seen.heardAt = Date.now();
    return true;
  }

  function endSeenCarry(v) {
    if (v.refactor?.seen) {
      v.refactor.seen = null;
      hideCarry(v);
    }
  }

  /** Per frame: what somebody else carries goes smoothly to where they last said. */
  function drawSeenCarry(v) {
    var seen = v.refactor?.seen;
    if (!seen) { return; }
    if (Date.now() - seen.heardAt > CARRY.silenceMs) { endSeenCarry(v); return; }
    if (v.refactor.carry || !seen.to) { return; }
    var from = seen.at || { x: seen.to[0], y: seen.to[1], z: seen.to[2] };
    updateCarry(v, seen, {
      x: from.x + (seen.to[0] - from.x) * CARRY.follow,
      y: from.y + (seen.to[1] - from.y) * CARRY.follow,
      z: from.z + (seen.to[2] - from.z) * CARRY.follow
    }, seen.over);
  }

  // -- The room ----------------------------------------------------------------

  function describePlayback(entry) {
    var there = entry.value || {};
    if (there.did === 'card') { return there.card ? 'opened a turn card' : ''; }
    return there.playing ? 'plays the session' : 'moved the session';
  }

  function registerSharedTable(connection) {
    if (!connection.createSharedPlayback || shared.playback) { return; }
    shared.playback = connection.createSharedPlayback({
      facet: 'agent-flow:playback',
      context: sharedContext,
      read: readSharedPlayback,
      apply: applySharedPlayback,
      strayed: sharedPlaybackStrayed,
      mayLead: mayLeadPlayback,
      describe: describePlayback
    });
    shared.pin = connection.createSharedInteraction({
      facet: 'agent-flow:pin',
      context: sharedContext,
      apply: applySharedPin,
      describe: function (entry) { return entry.value ? 'opened a card' : 'closed a card'; }
    });
    shared.toggles = connection.createSharedInteraction({
      facet: 'agent-flow:view',
      context: function () { return 'view'; },
      items: function () { return Object.assign({ sceneView: state.sceneView, city: Object.assign({}, state.city) }, state.toggles); },
      apply: applySharedToggles,
      describe: function () { return 'changed the view'; }
    });
    shared.carry = connection.createSharedInteraction({
      facet: 'agent-flow:carry',
      context: sharedContext,
      apply: applySharedCarry,
      describe: function (entry) { return entry.value ? 'picked up ' + entry.value.name + '()' : ''; }
    });
    state.disposables.push(function () {
      Object.keys(shared).forEach(function (name) { shared[name]?.dispose(); shared[name] = null; });
    });
  }

  /** The city was built again: the card everyone keeps open is opened on it. */
  function reopenSharedCards() {
    shared.playback?.retry();
    shared.pin?.reapply();
  }

  /** The mode is being left, by everyone: who led the replay leaves it paused for whoever joins later. */
  function leaveSharedPlayback() {
    if (shared.playback?.leads() && state.playback?.getState().playing) {
      state.playback.pause();
      shared.playback.acted();
    }
  }
