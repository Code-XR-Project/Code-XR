// == projectEvolutionRuntime.js | sharedMovie (assembled per manifest.json; see COMPONENTS.md) ==
  // The movie is watched together (#1177, COLLAB-SYNC-2): play, pause, speed
  // and the frame are the room's. Only one page drives it, the one whose
  // person used the transport last: it runs the timer and asks the server for
  // each frame, which reaches everyone (project-evolution-frame-applied). The
  // others show it playing (`state.follows`) and any of them can pause it or
  // move it, and then drives. A driver that goes silent is replaced.
  var sharedMovie = null;

  function readSharedMovie() {
    if (!state.result || !isEvolutionViewCurrent(state.viewGeneration)) { return null; }
    return {
      playing: state.playing,
      speed: state.speed,
      frameIndex: state.frameIndex,
      // A frame on its way is not where the others should be yet.
      settled: state.seekInFlight === 0
    };
  }

  function followMovie() {
    state.follows = true;
    if (state.playing) {
      // Someone else drives now: this page's own countdown ends.
      state.playbackGeneration += 1;
      setCountdownSeconds(0);
      clearCountdownStatus();
      return;
    }
    state.playbackMappingSnapshot = root.CodeXRMappingUiRuntime?.getState?.() || null;
    state.playing = true;
    state.playbackGeneration += 1;
    var frames = state.result.frames || [];
    render();
    updatePlaybackOverlay(frames[state.frameIndex], frames.length, true);
  }

  function applySharedMovie(entry, meta) {
    var there = entry.value || {};
    var frames = state.result?.frames || [];
    var index = Math.max(0, Math.min(frames.length - 1, Math.floor(Number(there.frameIndex)) || 0));
    if (!isEvolutionViewCurrent(state.viewGeneration) || state.appliedFrameIndex < 0) {
      // Not on the table yet: it opens on the frame the others are watching.
      if (frames.length && !state.seekInFlight) { state.frameIndex = index; }
      return false;
    }
    if (state.applyingMapping) { return false; }
    if (Number(there.speed) > 0 && there.speed !== state.speed) { state.speed = there.speed; render(); }
    if (!there.playing) {
      if (state.playing) { stop(); }
    } else if (!state.playing || !state.follows) {
      followMovie();
    }
    // The frames themselves come from the server; this only mends a page that
    // missed one, or that has just arrived (nobody may move the movie again,
    // so it does not wait for the frame to be `settled`).
    if (index !== state.frameIndex && (meta.late || (meta.tick && there.settled))) {
      if (state.seekInFlight) { return false; }
      handleFrameApplied({ payload: { revision: state.result.revision, frameIndex: index } });
    }
    return true;
  }

  /** Stopped at another frame than the room. */
  function sharedMovieStrayed(entry) {
    var there = entry.value || {};
    return !there.playing && !state.playing && !state.seekInFlight && !state.applyingMapping && state.appliedFrameIndex >= 0
      && isEvolutionViewCurrent(state.viewGeneration) && there.settled === true && there.frameIndex !== state.frameIndex;
  }

  /** The driver is gone (its page was closed): the movie goes on from here. */
  function takeOverMovie() {
    if (!state.playing || !state.follows) { return; }
    state.follows = false;
    state.playbackGeneration += 1;
    void scheduleNext(state.playbackGeneration);
    sharedMovie?.acted();
  }

  /** The person used the transport: this page does it and drives from now on. */
  function movieByPerson(action, value) {
    var followed = state.playing && state.follows;
    state.follows = false;
    var result = action(value);
    if (followed && state.playing) {
      // Refused (a chart change is landing): it goes on being someone else's.
      if (result === false) { state.follows = true; return result; }
      // A new speed or another frame, still playing: the timer runs here now,
      // once that frame is on the table.
      var generation = state.playbackGeneration;
      void Promise.resolve(result).then(function () {
        if (!state.playing || state.follows || generation !== state.playbackGeneration) { return; }
        state.playbackGeneration += 1;
        void scheduleNext(state.playbackGeneration);
      });
    }
    sharedMovie?.acted();
    return result;
  }

  function registerSharedMovie(runtimeClient) {
    if (!runtimeClient.createSharedPlayback || sharedMovie) { return; }
    sharedMovie = runtimeClient.createSharedPlayback({
      facet: 'project-evolution:playback',
      context: function () { return state.result ? 'movie@' + movieRevisionOf(state.result) : null; },
      read: readSharedMovie,
      apply: applySharedMovie,
      strayed: sharedMovieStrayed,
      everyMs: 3000,
      silenceMs: 12000,
      onSilence: takeOverMovie,
      describe: function (entry) { return entry.value?.playing ? 'plays the movie' : 'stopped or moved the movie'; }
    });
    state.disposables.push(function () { sharedMovie?.dispose(); sharedMovie = null; });
  }
