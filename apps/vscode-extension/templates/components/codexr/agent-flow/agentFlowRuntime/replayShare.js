// == agentFlowRuntime.js | replayShare (assembled per manifest.json; see COMPONENTS.md) ==
  // Record and share a replay (#1128, docs/agent-flow/record-and-share.md).
  //
  // One place at the top right of a desktop screen, while Agent Flow is
  // showing: the primary action, Record video (it turns into REC m:ss and
  // Stop), and a Share menu with the rest:
  //
  //   Video          the scene's canvas (canvas.captureStream + MediaRecorder,
  //                  WebM VP9, else VP8, else what the browser records), from
  //                  the first step with the Director camera on by default;
  //                  stops after the last step or on Stop, then saves
  //                  agent-flow-<root>-<date>.webm with its duration written in.
  //   Export replay  the session as one .codexr-replay.json (privacy on by
  //                  default: no prompts, no absolute paths).
  //   Open replay    such a file, drawn on this screen only (this machine's
  //                  own page or the IDE's scene view; never offered to a
  //                  guest). It never reaches the room or the server.
  //   Export metrics the process metrics ZIP (#1129, metricsExport.js).
  //
  // A status line under it says what happened (saved, with the file name, or
  // what failed). Nothing leaves the computer: a browser saves through its
  // own download, the Code-XR IDE's scene view through
  // CodeXRHostBridge.saveFile (a save dialog), because its webview has no
  // download manager. The group is DOM outside the scene, so it is never in
  // the video, and it is hidden in VR/AR.

  // ---- scene glue ------------------------------------------------------------
  //
  // One place on a desktop screen, at the top right: the primary action
  // (Record video, which turns into REC m:ss + Stop), and a Share menu with
  // the rest: the video's two options, Export replay (with the privacy
  // switch), Open replay, and Export metrics (#1129, the same request as the
  // controller's button). Under it, one status line (role=status) says what
  // happened: recording, saving, saved with the file name, or what failed.
  // A replay file opened here shows a chip with Close replay.

  var SHARE_NOTICE_MS = 12000;
  var SHARE_STYLE_ID = 'codexr-agent-flow-share-style';
  var SHARE_MENU_ID = 'codexr-agent-flow-share-menu';
  var SHARE_GAP_PX = 12;

  var share = {
    root: null,
    els: null,
    recorder: null,
    options: { fromStart: true, director: true, privacy: true },
    ticker: null,
    leadIn: null,
    sawPlaying: false,
    endSince: 0,
    signature: '',
    sceneBound: false,
    lastSaved: '',
    saving: false,
    // The recording under way: whether it turned the Director on, the session it films.
    take: null,
    menuOpen: false,
    notice: null,
    noticeVersion: 0,
    noticeTimer: null,
    // The room's playback moved while this screen was being filmed.
    roomMoved: false,
    // The tab is hidden while it records: { play, maxGapMs }, the replay to go on with.
    held: null,
    placedTop: SHARE_GAP_PX,
    unbind: []
  };

  /** This machine's own page (loopback) or the IDE's scene view: may open a replay file. */
  function isLocalViewer() {
    if (root.CodeXRHostBridge && typeof root.CodeXRHostBridge === 'object') { return true; }
    return !!common()?.isHostComputerPage?.();
  }

  function sceneCanvas() { return sceneEl()?.canvas || null; }

  function shareRecorder() {
    if (!share.recorder) {
      share.recorder = createReplayRecorder({
        MediaRecorder: root.MediaRecorder,
        Blob: root.Blob,
        onChange: function (snapshot) {
          if (snapshot.status === 'idle') { endTake(snapshot.reason); }
          renderShareControls(true);
        },
        onFile: function (video) { void saveRecording(video); },
        onError: function (message) { shareNotice('error', message); }
      });
    }
    return share.recorder;
  }

  function canRecord() {
    return typeof root.MediaRecorder === 'function' && shareRecorder().supported(sceneCanvas());
  }

  function isRecording() { return !!share.recorder && share.recorder.getState().status !== 'idle'; }

  function clearShareTimers() {
    if (share.ticker !== null) { root.clearInterval?.(share.ticker); share.ticker = null; }
    if (share.leadIn !== null) { root.clearTimeout?.(share.leadIn); share.leadIn = null; }
  }

  /** What the recording films: the session picked (and its id), or the replay file opened here. */
  function filmedSession() {
    return [state.activeSourceId || '', state.dataset?.session?.id || '', state.localReplay ? state.localReplay.name : ''].join('|');
  }

  function startRecording() {
    if (isRecording() || share.saving || !view || isImmersiveScene()) { return false; }
    setShareMenu(false);
    var playback = state.playback;
    var directorWasOn = !!director.enabled;
    if (share.options.fromStart) { playback?.seek(-1); }
    if (share.options.director && !director.enabled) { setDirector(true, 'user'); }
    if (!shareRecorder().start(sceneCanvas())) {
      if (!directorWasOn && director.enabled) { setDirector(false, 'user'); }
      return false;
    }
    var before = playback?.getState();
    // Without steps there is no last one to stop after.
    var empty = !before?.count;
    share.roomMoved = false;
    share.held = null;
    share.take = {
      directorOn: !directorWasOn && !!director.enabled,
      session: filmedSession(),
      // A live session recorded from where it is: the agent at work, until Stop.
      untilStop: empty || (before.live && !share.options.fromStart)
    };
    share.sawPlaying = !!playback?.getState().playing;
    share.endSince = 0;
    if (share.options.fromStart) {
      share.leadIn = root.setTimeout(function () {
        share.leadIn = null;
        if (share.held) { share.held.play = true; } else if (isRecording()) { state.playback?.play(); }
      }, REPLAY.leadInMs);
    }
    share.ticker = root.setInterval(shareTick, REPLAY.tickMs);
    shareNotice('info', !share.take.untilStop ? 'Recording: it stops after the last step.' : 'Recording ' + (before?.live ? 'the live session ' : '') + 'until you press Stop.');
    return true;
  }

  function stopRecording(reason) {
    clearShareTimers();
    return !!share.recorder && share.recorder.stop(reason || 'user');
  }

  /** The recorder went idle: hand the camera back if the recording took it. */
  function endTake(reason) {
    var take = share.take;
    share.take = null;
    releaseReplay();
    clearShareTimers();
    if (!take) { return; }
    // What the others did while this screen was being filmed (#1177).
    rejoinSharedPlayback();
    if (take.directorOn && director.enabled && reason !== 'immersive' && reason !== 'closed') { setDirector(false, 'user'); }
  }

  /**
   * A hidden tab draws nothing: its video waits instead of filming a still
   * picture, and so does the replay, or the steps in between would be missing.
   */
  function holdRecording(hidden) {
    if (!share.recorder?.hold(hidden)) { return; }
    if (!hidden) { releaseReplay(); return; }
    var playback = state.playback?.getState();
    share.held = { play: !!playback?.playing, maxGapMs: playback?.maxGapMs };
    if (share.held.play) { state.playback.pause(); }
  }

  function releaseReplay() {
    var held = share.held;
    share.held = null;
    if (held?.play && state.active) { state.playback?.play(held.maxGapMs || undefined); }
  }

  /** While recording: the REC time, and the stop at the end of a replay that played. */
  function shareTick() {
    if (!isRecording()) { clearShareTimers(); return; }
    if (!state.active) { stopRecording('closed'); return; }
    if (isImmersiveScene()) { stopRecording('immersive'); return; }
    // Another session (or a replay file) took the table: the video ends with the old one.
    if (share.take && filmedSession() !== share.take.session) { stopRecording('session'); return; }
    if (share.held) { return; }
    var playback = state.playback?.getState();
    if (playback?.playing) { share.sawPlaying = true; }
    var resting = !!playback && (!playback.playing || (playback.live && playback.followLive));
    var atEnd = !!playback && playback.count > 0 && resting && playback.index >= playback.count - 1;
    if (share.sawPlaying && atEnd && !share.take?.untilStop && share.leadIn === null) {
      if (!share.endSince) { share.endSince = now(); }
      else if (now() - share.endSince >= REPLAY.tailMs) { stopRecording('end'); return; }
    } else {
      share.endSince = 0;
    }
    renderShareControls(false);
  }

  function arrayBufferToBase64(buffer) {
    var bytes = new Uint8Array(buffer);
    var parts = [];
    for (var i = 0; i < bytes.length; i += 0x8000) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
    }
    return root.btoa(parts.join(''));
  }

  /** A finished recording: its duration written in, then saved. */
  async function saveRecording(video) {
    share.saving = true;
    shareNotice('progress', 'Saving the video...');
    var blob = video.blob;
    try {
      if (video.extension === 'webm' && typeof blob?.arrayBuffer === 'function') {
        var bytes = new Uint8Array(await blob.arrayBuffer());
        var fixed = withWebmDuration(bytes, video.durationMs);
        if (fixed !== bytes) { blob = new root.Blob([fixed], { type: blob.type || 'video/webm' }); }
      }
    } catch (error) {
      root.console?.warn?.('[CodeXR][AgentFlow] The video keeps no duration:', error);
    }
    var name = replayFileStem(state.dataset?.rootName, new Date()) + '.' + video.extension;
    var detail = formatElapsed(video.durationMs) + ', ' + formatBytes(blob.size);
    try {
      return await saveShareFile(blob, name, video.mimeType.split(';')[0], 'Video', detail);
    } finally {
      share.saving = false;
      renderShareControls(true);
    }
  }

  /** Saves a file on this computer: the IDE's save dialog, or the browser's download. */
  function saveShareFile(blob, name, mimeType, what, detail) {
    var bridge = root.CodeXRHostBridge;
    var extra = detail ? ' (' + detail + ')' : '';
    if (typeof bridge?.saveFile === 'function') {
      if (blob.size > REPLAY.bridgeMaxBytes) {
        shareNotice('error', what + ' too large to save through Code-XR IDE (256 MB at most): record a shorter part.');
        return Promise.resolve(false);
      }
      return blob.arrayBuffer().then(function (buffer) {
        bridge.saveFile({ name: name, mimeType: mimeType, data: arrayBufferToBase64(buffer) });
        share.lastSaved = name;
        shareNotice('success', what + ' ready' + extra + ': choose where to save ' + name + '.', name);
        return true;
      }).catch(function (error) {
        shareNotice('error', what + ' could not be saved: ' + (error && error.message ? error.message : String(error)));
        return false;
      });
    }
    var url = root.URL?.createObjectURL?.(blob);
    if (!url || !doc()?.body) {
      shareNotice('error', what + ' could not be saved: this page cannot download files. Open the scene in a browser.');
      return Promise.resolve(false);
    }
    var link = doc().createElement('a');
    link.href = url;
    link.download = name;
    link.style.display = 'none';
    doc().body.appendChild(link);
    link.click();
    link.parentNode?.removeChild?.(link);
    root.setTimeout(function () { root.URL.revokeObjectURL?.(url); }, 60000);
    share.lastSaved = name;
    shareNotice('success', what + ' saved to your downloads' + extra + ': ' + name, name);
    return Promise.resolve(true);
  }

  /** The dataset as the server wrote it (what a replay file carries), else the drawn one. */
  function exportableDataset() {
    var drawn = state.dataset;
    if (!drawn) { return null; }
    var raw = state.rawDataset;
    var same = raw && String(raw.session?.id || '') === String(drawn.session?.id || '') && Number(raw.revision || 0) === Number(drawn.revision || 0);
    // Never the one the city is drawn from: it carries the other inside (cityVariables.js).
    return same ? raw : drawn.plain || drawn;
  }

  async function exportReplay() {
    var dataset = exportableDataset();
    if (!dataset) {
      shareNotice('error', 'Open an agent session first: there is nothing to export.');
      return false;
    }
    setShareMenu(false);
    var info = null;
    try { info = await client()?.getSessionInfoAsync?.(); } catch { info = null; }
    var file = buildReplayFile(dataset, {
      privacy: share.options.privacy,
      appName: typeof info?.appName === 'string' ? info.appName : 'Code-XR',
      appVersion: typeof info?.appVersion === 'string' ? info.appVersion : null
    });
    var name = replayFileStem(dataset.rootName, new Date()) + REPLAY.extension;
    var steps = Array.isArray(file.dataset.steps) ? file.dataset.steps.length : 0;
    var detail = steps + ' step' + (steps === 1 ? '' : 's') + (share.options.privacy ? ', no prompts or paths' : ', with prompts and paths');
    return saveShareFile(new root.Blob([JSON.stringify(file)], { type: 'application/json' }), name, 'application/json', 'Replay', detail);
  }

  var METRICS_WAIT_TEXT = 'Preparing the metrics export...';

  /** Export metrics (#1129) from the Share menu: the controller button's request. */
  function exportMetricsFromShare() {
    setShareMenu(false);
    var asked = requestMetricsExport();
    if (asked) { shareNotice('progress', METRICS_WAIT_TEXT); } else { shareNotice('error', state.status); }
    return asked;
  }

  /** The host refused something: an export the Share line was waiting for ends there too. */
  function failMetricsWait(message) {
    if (share.notice?.text === METRICS_WAIT_TEXT) { shareNotice('error', message); }
  }

  /** The metrics archive came back (metricsExport.js, either button): the same line says so. */
  function shareMetricsResult(saved, message) {
    shareNotice(saved ? 'success' : 'error', message);
  }

  function canExportMetrics() {
    var connection = client();
    return !!state.dataset && !state.localReplay && isLocalViewer() && !!connection?.sendMessage && !connection.isOfflineExport?.();
  }

  function openReplayPicker() {
    if (!isLocalViewer() || !doc()?.body) { return false; }
    var input = share.els?.fileInput;
    if (!input) { return false; }
    setShareMenu(false);
    input.value = '';
    input.click();
    return true;
  }

  /** Reads a picked file, checks it, and draws it on this screen only. */
  function openReplayFile(file) {
    if (!file) { return Promise.resolve(false); }
    if (!isLocalViewer()) {
      shareNotice('error', 'Replay files can only be opened on the computer that runs Code-XR.');
      return Promise.resolve(false);
    }
    if (Number(file.size) > REPLAY.maxBytes) {
      shareNotice('error', REPLAY_REJECTIONS['too-large']);
      return Promise.resolve(false);
    }
    return Promise.resolve(file.text()).then(function (textValue) {
      var verdict = parseReplayText(textValue);
      if (!verdict.ok) {
        shareNotice('error', compact(String(file.name || 'The file'), 48) + ': ' + verdict.message);
        return false;
      }
      return loadLocalReplay(verdict.replay, String(file.name || 'replay'));
    }).catch(function (error) {
      shareNotice('error', 'The replay could not be read: ' + (error && error.message ? error.message : String(error)));
      return false;
    });
  }

  /** Draws a checked replay here, without the room: the shared session waits behind it. */
  function loadLocalReplay(replay, name) {
    if (isRecording()) { stopRecording('session'); }
    var dataset = JSON.parse(JSON.stringify(replay.dataset));
    dataset.session = Object.assign({ id: 'replay', agent: 'Agent', label: 'Replay' }, dataset.session || {}, { live: false });
    state.loadGeneration += 1;
    state.playback?.pause();
    state.localReplay = { name: name, redacted: !!replay.privacy?.redacted };
    state.loadedUrl = null;
    state.rawDataset = dataset;
    if (!applyDataset(dataset)) {
      state.localReplay = null;
      shareNotice('error', 'The replay could not be drawn.');
      return false;
    }
    var steps = Array.isArray(dataset.steps) ? dataset.steps.length : 0;
    var turns = Array.isArray(dataset.turns) ? dataset.turns.length : 0;
    shareNotice('success', 'Replay opened on this screen only: ' + steps + ' steps, ' + turns + ' turns. Close replay returns to the live session.');
    return true;
  }

  /** Leaves an opened replay file for the shared session; false when none was open. */
  function leaveLocalReplay() {
    if (!state.localReplay) { return false; }
    state.localReplay = null;
    state.loadedUrl = null;
    state.rawDataset = null;
    setStatus('', false);
    clearShareNotice();
    if (!state.active) { return true; }
    if (state.entity && state.entity.status !== 'idle') { void syncEntity(); }
    else { showIdle(); }
    return true;
  }

  // ---- the status line ------------------------------------------------------

  /** One line under the bar (and the controller's status): `kind` is info, progress, success or error. */
  function shareNotice(kind, text, file) {
    var message = String(text || '');
    if (share.noticeTimer !== null) { root.clearTimeout?.(share.noticeTimer); share.noticeTimer = null; }
    share.notice = message ? { kind: kind, text: message, file: file || '' } : null;
    share.noticeVersion += 1;
    setStatus(message, kind === 'error');
    if (kind === 'success' && message) {
      var version = share.noticeVersion;
      share.noticeTimer = root.setTimeout(function () {
        share.noticeTimer = null;
        if (share.noticeVersion === version) { clearShareNotice(); }
      }, SHARE_NOTICE_MS);
    }
    renderPanel();
    renderShareControls(true);
  }

  function clearShareNotice() {
    if (share.noticeTimer !== null) { root.clearTimeout?.(share.noticeTimer); share.noticeTimer = null; }
    if (!share.notice) { return; }
    share.notice = null;
    share.noticeVersion += 1;
    renderShareControls(true);
  }
