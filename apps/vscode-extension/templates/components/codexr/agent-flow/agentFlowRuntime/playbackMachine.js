// == agentFlowRuntime.js | playbackMachine (assembled per manifest.json; see COMPONENTS.md) ==
  // The transport as a small state machine with an injected clock, so tests
  // drive it with a fake scheduler. It never touches the scene: it reports a
  // new playhead through onPosition(index, { animate, reason }) and the view
  // decides how to draw it. Play advances one step every BASE_STEP_MS / speed
  // and never outruns the hop animation (hopStarted / hopFinished). With
  // realTime on (the default) the wait before a step is the real gap between
  // its timestamp and the previous step's, read through getStepTiming(index)
  // -> { at, turn }, divided by the speed multiplier; a step without a usable
  // timestamp takes BASE_STEP_MS / speed.

  // Each step counts from when the previous one was DUE, not from when it was
  // drawn: a timer that fires late (heavy frames) would otherwise push every
  // later step back and the replay would fall behind the session. A delay over
  // PLAYBACK_MAX_LATE_MS (a sleeping tab) is not made up, and a wait is never
  // cut below half, so catching up is not seen as a rush.
  var PLAYBACK_MAX_LATE_MS = 1000;

  function createPlayback(options) {
    var o = options || {};
    var schedule = o.schedule || function (fn, ms) { return root.setTimeout(fn, ms); };
    var cancel = o.cancel || function (handle) { root.clearTimeout(handle); };
    // A test with its own scheduler and no clock keeps the plain waits.
    var now = o.now || (o.schedule ? function () { return 0; } : function () { return root.performance?.now?.() ?? Date.now(); });
    var p = {
      dueAt: 0,
      index: -1, playing: false, speed: 1, realTime: true, followLive: true, live: false,
      hopBusy: false, waitingForHop: false, timer: null, generation: 0, catchingUp: false,
      maxGapMs: null // The longest real wait of a replay asked from outside (play(maxGapMs)); null: none.
    };

    function count() { return Math.max(0, Math.floor(Number(o.getCount?.()) || 0)); }
    function changed() { o.onChange?.(snapshot()); }
    function timing(index) {
      var t = o.getStepTiming?.(index);
      var at = Number(t?.at);
      return Number.isFinite(at) && at > 0 ? { at: at, turn: t.turn } : null;
    }
    /** The real wait before step `index` is shown, in ms at 1x. */
    function realGap(index) {
      if (index <= 0) { return BASE_STEP_MS; }
      var current = timing(index);
      var previous = timing(index - 1);
      if (!current || !previous || current.at < previous.at) { return BASE_STEP_MS; }
      var gap = current.at - previous.at;
      if (p.maxGapMs !== null) { gap = Math.min(gap, p.maxGapMs); }
      return current.turn !== previous.turn ? Math.min(gap, REAL_TURN_GAP_MS) : gap;
    }
    /** The wait before step `index` (default: the next one) at the current timing and speed. */
    function interval(index) {
      if (!p.realTime) { return BASE_STEP_MS / p.speed; }
      var gap = realGap(index === undefined ? p.index + 1 : index);
      // Live steps already happened in real time: catching up on them at
      // their real pace would only leave the playhead further behind.
      return (p.catchingUp ? Math.min(gap, BASE_STEP_MS) : gap) / p.speed;
    }
    /** How long the hop to step `index` may take without falling behind the next step. */
    function hopMs(index) {
      var full = BASE_HOP_MS / p.speed;
      if (!p.realTime || index + 1 >= count()) { return full; }
      return Math.max(Math.min(REAL_MIN_HOP_MS, full), Math.min(full, interval(index + 1) * 0.85));
    }
    function emit(index, animate, reason) {
      p.index = index;
      o.onPosition?.(index, { animate: !!animate, reason: reason });
    }
    function clearTimer() {
      if (p.timer !== null) { cancel(p.timer); p.timer = null; }
    }
    function scheduleNext(delay) {
      clearTimer();
      var generation = p.generation;
      var wait = delay === undefined ? interval() : delay;
      p.dueAt = now() + wait;
      p.timer = schedule(function () {
        p.timer = null;
        if (generation !== p.generation || !p.playing) { return; }
        advance();
      }, wait);
    }
    function advance() {
      if (p.hopBusy) {
        p.waitingForHop = true;
        return;
      }
      if (p.index >= count() - 1) {
        // A live session keeps "playing" at the end, waiting for the agent;
        // a finished replay stops.
        if (!(p.followLive && p.live)) { p.playing = false; }
        p.catchingUp = false;
        p.maxGapMs = null;
        changed();
        return;
      }
      var shownAt = now();
      var late = Math.max(0, Math.min(PLAYBACK_MAX_LATE_MS, shownAt - p.dueAt));
      emit(p.index + 1, true, 'play');
      var full = interval();
      scheduleNext(Math.max(full / 2, full - late - (now() - shownAt)));
      changed();
    }
    /**
     * `maxGapMs` caps the real waits until this replay ends or the person moves the playhead.
     * `waitMs`: what is left of the wait for the next step, when it plays elsewhere already (#1469); else it comes at once.
     */
    function play(maxGapMs, waitMs) {
      var total = count();
      if (!total) { return false; }
      if (maxGapMs > 0) { p.maxGapMs = maxGapMs; }
      p.playing = true;
      p.generation += 1;
      p.catchingUp = false;
      // Play on the last step of a finished replay starts it over.
      if (p.index >= total - 1 && !(p.followLive && p.live)) { emit(-1, false, 'restart'); }
      scheduleNext(Math.min(Number.isFinite(waitMs) ? Math.max(0, waitMs) : 260, interval()));
      changed();
      return true;
    }
    function pause() {
      p.playing = false;
      p.catchingUp = false;
      p.generation += 1;
      p.waitingForHop = false;
      clearTimer();
      changed();
    }
    function clampIndex(index) {
      return Math.max(-1, Math.min(count() - 1, Math.floor(Number(index))));
    }
    function seek(index) {
      if (!Number.isFinite(Number(index))) { return p.index; }
      pause();
      p.maxGapMs = null;
      emit(clampIndex(index), false, 'seek');
      changed();
      return p.index;
    }
    function stepForward() {
      pause();
      if (p.index < count() - 1) { emit(p.index + 1, true, 'step'); changed(); }
      return p.index;
    }
    function stepBack() {
      pause();
      if (p.index > -1) { emit(p.index - 1, false, 'step'); changed(); }
      return p.index;
    }
    function turnStarts() { return (o.getTurnStarts?.() || []).slice().sort(function (a, b) { return a - b; }); }
    function nextTurn() {
      var target = turnStarts().find(function (start) { return start > p.index; });
      return seek(target === undefined ? count() - 1 : target);
    }
    function previousTurn() {
      var earlier = turnStarts().filter(function (start) { return start < p.index; });
      return seek(earlier.length ? earlier[earlier.length - 1] : -1);
    }
    /** The part of the wait for the next step still to go (1: all of it), or null while none runs. */
    function waitLeft() {
      return p.playing && p.timer !== null ? Math.max(0, Math.min(1, (p.dueAt - now()) / Math.max(1, interval()))) : null;
    }
    function setSpeed(speed) {
      var left = waitLeft();
      var value = Number(speed);
      p.speed = Number.isFinite(value) && value > 0 ? Math.max(0.25, Math.min(8, value)) : 1;
      // What was already waited counts: a long pause does not start again.
      if (left !== null) { scheduleNext(interval() * left); }
      changed();
      return p.speed;
    }
    /** Real time on: steps keep the session's own gaps; off: a fixed step. */
    function setRealTime(enabled) {
      var left = waitLeft();
      p.realTime = enabled !== false;
      p.maxGapMs = null;
      if (left !== null) { scheduleNext(interval() * left); }
      changed();
      return p.realTime;
    }
    /** Playing on the last step with nothing pending: only a live session followed waits there. */
    function waitsAtEnd() { return p.playing && p.index >= count() - 1 && p.timer === null && !p.hopBusy; }
    function setFollowLive(enabled) {
      var turnedOn = !!enabled && !p.followLive;
      p.followLive = !!enabled;
      if (!p.followLive && waitsAtEnd()) { p.playing = false; }
      // The agent went on meanwhile: from here to the present, then with it.
      if (turnedOn && p.live && !p.playing && p.index < count() - 1 && datasetGrew(p.index + 1)) { return; }
      changed();
    }
    function setLive(live) {
      p.live = !!live;
      if (!p.live && waitsAtEnd()) { p.playing = false; }
    }
    function hopStarted() { p.hopBusy = true; }
    function hopFinished() {
      p.hopBusy = false;
      if (p.waitingForHop && p.playing) {
        p.waitingForHop = false;
        advance();
      }
    }
    /** A live dataset grew: animate the new steps from the current playhead. `ended`: they are the session's last. */
    function datasetGrew(animateFrom, ended) {
      if (animateFrom === null || animateFrom === undefined) { return false; }
      if (!(p.followLive && (p.live || ended))) { return false; }
      p.index = clampIndex(animateFrom - 1);
      p.playing = true;
      p.generation += 1;
      p.catchingUp = true;
      scheduleNext(Math.min(200, interval()));
      changed();
      return true;
    }
    /** The limit of the real waits (null: none), as the room has it: moving the playhead clears it (#1474). */
    function setMaxGap(maxGapMs) { p.maxGapMs = maxGapMs > 0 ? maxGapMs : null; }
    /** Place the playhead without animating or notifying (a new dataset). */
    function reset(index) {
      p.playing = false;
      p.generation += 1;
      p.waitingForHop = false;
      p.hopBusy = false;
      p.catchingUp = false;
      p.maxGapMs = null;
      clearTimer();
      p.index = clampIndex(index === undefined ? -1 : index);
    }
    /** The same step has another number now (older steps arrived late): the playhead stays on it. */
    function renumber(index) { p.index = clampIndex(index); }
    function snapshot() {
      return {
        index: p.index, playing: p.playing, speed: p.speed, realTime: p.realTime, followLive: p.followLive,
        live: p.live, hopBusy: p.hopBusy, count: count(), maxGapMs: p.maxGapMs, catchingUp: p.catchingUp,
        nextInMs: p.playing && p.timer !== null ? Math.max(0, Math.round(p.dueAt - now())) : null
      };
    }
    function dispose() { reset(-1); }
    return {
      play: play, pause: pause,
      toggle: function () { return p.playing ? (pause(), false) : play(); },
      seek: seek, stepForward: stepForward, stepBack: stepBack,
      nextTurn: nextTurn, previousTurn: previousTurn,
      setMaxGap: setMaxGap, setSpeed: setSpeed, setRealTime: setRealTime, interval: interval, hopMs: hopMs, setFollowLive: setFollowLive, setLive: setLive,
      hopStarted: hopStarted, hopFinished: hopFinished,
      datasetGrew: datasetGrew, renumber: renumber, reset: reset, dispose: dispose,
      getState: snapshot
    };
  }
