// == agentFlowRuntime.js | replayShare (assembled per manifest.json; see COMPONENTS.md) ==
  // Record and share a replay (#1128, docs/agent-flow/record-and-share.md).
  //
  // A small "Share" group at the top right of a desktop screen, while Agent
  // Flow is showing:
  //
  //   Record video   the scene's canvas (canvas.captureStream + MediaRecorder,
  //                  WebM VP9, else VP8, else what the browser records), from
  //                  the first step with the Director camera on by default;
  //                  stops at the end of the replay or on a click, then saves
  //                  agent-flow-<root>-<date>.webm. A red REC badge counts the time.
  //   Export replay  the session as one .codexr-replay.json (privacy on by
  //                  default: no prompts, no absolute paths).
  //   Open replay    such a file, drawn on this screen only (this machine's
  //                  own page or the IDE's scene view; never offered to a
  //                  guest). It never reaches the room or the server.
  //
  // Nothing leaves the computer: a browser saves through its own download, the
  // Code-XR IDE's scene view through CodeXRHostBridge.saveFile (a save
  // dialog), because its webview has no download manager. The group is DOM
  // outside the scene, so it is never in the video, and it is hidden in VR/AR.
  //
  // The pure half mirrors core/agent-flow/agentFlowReplay.ts (the canonical
  // definition); test/analysis/agentFlowReplay.test.cjs requires both to
  // answer the same.

  var REPLAY = {
    kind: 'codexr-agent-flow-replay',
    schemaVersion: 1,
    datasetSchemaVersion: 1,
    extension: '.codexr-replay.json',
    maxBytes: 50 * 1024 * 1024,
    limits: { files: 50000, steps: 200000, turns: 20000, actors: 500 },
    // The IDE's bridge carries the file as base64 in one message.
    bridgeMaxBytes: 256 * 1024 * 1024,
    fps: 30,
    videoBitsPerSecond: 8000000,
    // Time for the Director's opening shot before the replay starts.
    leadInMs: 1200,
    // Time after the last step before the recording stops, for its animation.
    tailMs: 1500,
    tickMs: 250
  };
  var REPLAY_REJECTIONS = {
    'too-large': 'The file is too large for a replay (50 MB at most).',
    'not-json': 'The file is not valid JSON.',
    'not-a-replay': 'The file is not a Code-XR Agent Flow replay (.codexr-replay.json).',
    'newer-version': 'The replay was written by a newer Code-XR: update Code-XR to open it.',
    'bad-dataset': 'The replay does not hold a valid Agent Flow session.',
    'too-big-dataset': 'The replay holds more files or steps than a scene can draw.',
    'absolute-path': 'The replay names a file by an absolute path: it was not written by Code-XR.'
  };
  var RECORDING_FORMATS = [
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
    { mimeType: 'video/mp4', extension: 'mp4' }
  ];

  // ---- pure: the replay file (mirror of agentFlowReplay.ts) ---------------

  var REPLAY_ABSOLUTE_PATH = /(^|[\s"'`(\[{<=,;:])((?:file:\/\/)?(?:\\\\(?=[^\\/\s])|(?:~|[A-Za-z]:)?[\\/](?![\\/\s]))[^\s"'`<>|]*)/g;
  var REPLAY_PATH_CONTINUATION = /^ [^\s"'`<>|\\/]+[\\/][^\s"'`<>|]*/;
  var REPLAY_TRAILING = /[.,;:)\]}]+$/;
  var REPLAY_FILE_NAME = /^[^.\s][^\s]*\.[A-Za-z0-9]{1,8}$/;

  function replayPathSegments(found) {
    var trailing = (REPLAY_TRAILING.exec(found) || [''])[0];
    return found.slice(0, found.length - trailing.length).replace(/^file:\/\//, '').replace(/^(?:~|[A-Za-z]:)/, '')
      .split(/[\\/]+/).filter(Boolean);
  }

  function redactAbsolutePaths(text) {
    if (typeof text !== 'string' || !text) { return typeof text === 'string' ? text : ''; }
    var pattern = new RegExp(REPLAY_ABSOLUTE_PATH.source, 'g');
    var out = '';
    var last = 0;
    for (var match = pattern.exec(text); match; match = pattern.exec(text)) {
      var start = match.index + match[1].length;
      var found = match[2];
      var segments = replayPathSegments(found);
      // A folder name with a space ("C:\Users\Ana Lopez\Desktop") carries on.
      while (!REPLAY_FILE_NAME.test(segments[segments.length - 1] || '')) {
        var more = REPLAY_PATH_CONTINUATION.exec(text.slice(start + found.length));
        if (!more) { break; }
        found += more[0];
        segments = replayPathSegments(found);
      }
      var end = start + found.length;
      pattern.lastIndex = end;
      if (segments.length < 2) { continue; }
      var trailing = (REPLAY_TRAILING.exec(found) || [''])[0];
      var base = segments[segments.length - 1];
      out += text.slice(last, start) + (REPLAY_FILE_NAME.test(base) ? '<path>/' + base : '<path>') + trailing;
      last = end;
    }
    return out + text.slice(last);
  }

  function isAbsolutePathLike(value) {
    return /^(?:~[\\/]|[\\/]|[A-Za-z]:[\\/]|file:)/.test(value);
  }

  function replayIdTag(value) {
    var hash = 0x811c9dc5;
    var textValue = String(value || '');
    for (var i = 0; i < textValue.length; i += 1) {
      hash ^= textValue.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    var hex = hash.toString(16);
    while (hex.length < 8) { hex = '0' + hex; }
    return hex;
  }

  /** Every string in `value`, at any depth, with its absolute paths taken out (in place). */
  function replayRedactDeep(value) {
    if (typeof value === 'string') { return redactAbsolutePaths(value); }
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i += 1) { value[i] = replayRedactDeep(value[i]); }
      return value;
    }
    if (value && typeof value === 'object') {
      Object.keys(value).forEach(function (key) { value[key] = replayRedactDeep(value[key]); });
    }
    return value;
  }

  function sanitizeReplayDataset(dataset) {
    var copy = JSON.parse(JSON.stringify(dataset));
    var session = copy.session && typeof copy.session === 'object' && !Array.isArray(copy.session) ? copy.session : null;
    if (session) {
      var agent = typeof session.agent === 'string' && session.agent ? session.agent : 'Agent';
      session.label = agent + ' session';
      session.id = 'replay-' + replayIdTag(String(session.id === undefined || session.id === null ? '' : session.id));
    }
    if (Array.isArray(copy.turns)) {
      copy.turns.forEach(function (turn) { if (turn && typeof turn === 'object' && !Array.isArray(turn)) { turn.prompt = ''; } });
    }
    replayRedactDeep(copy);
    return copy;
  }

  function buildReplayFile(dataset, options) {
    var o = options || {};
    var privacy = o.privacy !== false;
    return {
      kind: REPLAY.kind,
      schemaVersion: REPLAY.schemaVersion,
      exportedAt: (o.exportedAt || new Date()).toISOString(),
      app: { name: o.appName || 'Code-XR', version: o.appVersion || null },
      privacy: { redacted: privacy },
      dataset: privacy ? sanitizeReplayDataset(dataset) : JSON.parse(JSON.stringify(dataset))
    };
  }

  function isWholeNumber(value, min) {
    return typeof value === 'number' && Number.isInteger(value) && value >= min;
  }

  function replayRejection(reason) {
    return { ok: false, reason: reason, message: REPLAY_REJECTIONS[reason] };
  }

  function replayDatasetProblem(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { return 'bad-dataset'; }
    if (!isWholeNumber(value.schemaVersion, 1)) { return 'bad-dataset'; }
    if (value.schemaVersion > REPLAY.datasetSchemaVersion) { return 'newer-version'; }
    var files = value.files;
    var steps = value.steps;
    if (!Array.isArray(files) || !Array.isArray(steps)) { return 'bad-dataset'; }
    var optional = ['turns', 'actors', 'districts', 'transitions', 'blastRadius', 'mcpServers', 'warnings'];
    for (var k = 0; k < optional.length; k += 1) {
      if (value[optional[k]] !== undefined && !Array.isArray(value[optional[k]])) { return 'bad-dataset'; }
    }
    if (value.session !== undefined && (!value.session || typeof value.session !== 'object' || Array.isArray(value.session))) { return 'bad-dataset'; }
    var turns = value.turns || [];
    var actors = value.actors || [];
    var limits = REPLAY.limits;
    if (files.length > limits.files || steps.length > limits.steps || turns.length > limits.turns || actors.length > limits.actors) {
      return 'too-big-dataset';
    }
    for (var f = 0; f < files.length; f += 1) {
      var file = files[f];
      if (!file || typeof file !== 'object' || Array.isArray(file) || typeof file.path !== 'string') { return 'bad-dataset'; }
      if (isAbsolutePathLike(file.path)) { return 'absolute-path'; }
    }
    for (var s = 0; s < steps.length; s += 1) {
      var step = steps[s];
      if (!step || typeof step !== 'object' || Array.isArray(step)) { return 'bad-dataset'; }
      var named = step.files;
      if (named !== undefined && (!Array.isArray(named) || !named.every(function (index) { return isWholeNumber(index, 0) && index < files.length; }))) {
        return 'bad-dataset';
      }
    }
    return null;
  }

  function validateReplayFile(value, byteLength) {
    if (typeof byteLength === 'number' && byteLength > REPLAY.maxBytes) { return replayRejection('too-large'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { return replayRejection('not-a-replay'); }
    if (value.kind !== REPLAY.kind || !isWholeNumber(value.schemaVersion, 1)) { return replayRejection('not-a-replay'); }
    if (value.schemaVersion > REPLAY.schemaVersion) { return replayRejection('newer-version'); }
    var problem = replayDatasetProblem(value.dataset);
    if (problem) { return replayRejection(problem); }
    var app = value.app && typeof value.app === 'object' ? value.app : {};
    return {
      ok: true,
      replay: {
        kind: REPLAY.kind,
        schemaVersion: value.schemaVersion,
        exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : '',
        app: { name: typeof app.name === 'string' ? app.name : 'Code-XR', version: typeof app.version === 'string' ? app.version : null },
        privacy: { redacted: !!(value.privacy && typeof value.privacy === 'object' && value.privacy.redacted === true) },
        dataset: value.dataset
      }
    };
  }

  function utf8Length(textValue) {
    if (typeof root.TextEncoder === 'function') { return new root.TextEncoder().encode(textValue).length; }
    return encodeURIComponent(textValue).replace(/%[0-9A-F]{2}/g, 'x').length;
  }

  function parseReplayText(textValue) {
    var bytes = typeof textValue === 'string' ? utf8Length(textValue) : 0;
    if (bytes > REPLAY.maxBytes) { return replayRejection('too-large'); }
    var parsed;
    try {
      parsed = JSON.parse(textValue);
    } catch {
      return replayRejection('not-json');
    }
    return validateReplayFile(parsed, bytes);
  }

  function replayFileStem(rootName, date) {
    var slug = String(rootName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'session';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return 'agent-flow-' + slug + '-' + date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  /** The first recording format the browser offers (WebM VP9, VP8, WebM, MP4), or its own default. */
  function recordingFormat(isTypeSupported) {
    if (typeof isTypeSupported === 'function') {
      for (var i = 0; i < RECORDING_FORMATS.length; i += 1) {
        var supported = false;
        try { supported = !!isTypeSupported(RECORDING_FORMATS[i].mimeType); } catch { supported = false; }
        if (supported) { return { mimeType: RECORDING_FORMATS[i].mimeType, extension: RECORDING_FORMATS[i].extension }; }
      }
    }
    return { mimeType: '', extension: 'webm' };
  }

  // ---- pure-ish: the recorder state machine -------------------------------

  /**
   * idle -> recording -> stopping -> idle. `options.MediaRecorder` and
   * `options.Blob` are injected (tests pass mocks); `onFile({ blob, mimeType,
   * extension, durationMs, reason })` gets the video, `onError(message)` a failure.
   */
  function createReplayRecorder(options) {
    var o = options || {};
    var clock = o.now || now;
    var r = { status: 'idle', recorder: null, stream: null, chunks: [], startedAt: 0, stoppedAt: 0, reason: '', format: null, generation: 0, error: '' };

    function changed() { o.onChange?.(snapshot()); }
    function stopTracks(stream) {
      try { (stream?.getTracks?.() || []).forEach(function (track) { track.stop?.(); }); } catch { /* already gone */ }
    }
    function supported(canvas) {
      return typeof o.MediaRecorder === 'function' && !!canvas && typeof canvas.captureStream === 'function';
    }
    function finish(generation) {
      if (generation !== r.generation || r.status === 'idle') { return; }
      r.generation += 1;
      var chunks = r.chunks;
      var recorder = r.recorder;
      var format = r.format;
      var mimeType = (recorder && recorder.mimeType) || format.mimeType || 'video/webm';
      var extension = /mp4/i.test(mimeType) ? 'mp4' : 'webm';
      stopTracks(r.stream);
      r.stoppedAt = clock();
      var durationMs = Math.max(0, r.stoppedAt - r.startedAt);
      r.status = 'idle';
      r.recorder = null;
      r.stream = null;
      r.chunks = [];
      if (r.error) {
        o.onError?.(r.error);
      } else if (!chunks.length) {
        r.error = 'Nothing was recorded.';
        o.onError?.(r.error);
      } else {
        var BlobCtor = o.Blob || root.Blob;
        o.onFile?.({ blob: new BlobCtor(chunks, { type: mimeType.split(';')[0] }), mimeType: mimeType, extension: extension, durationMs: durationMs, reason: r.reason });
      }
      changed();
    }
    function start(canvas) {
      if (r.status !== 'idle') { return false; }
      r.error = '';
      if (!supported(canvas)) {
        r.error = 'This browser cannot record the scene.';
        o.onError?.(r.error);
        return false;
      }
      var format = recordingFormat(o.MediaRecorder.isTypeSupported?.bind(o.MediaRecorder));
      var stream = null;
      var recorder = null;
      try {
        stream = canvas.captureStream(o.fps || REPLAY.fps);
        var settings = { videoBitsPerSecond: o.videoBitsPerSecond || REPLAY.videoBitsPerSecond };
        if (format.mimeType) { settings.mimeType = format.mimeType; }
        recorder = new o.MediaRecorder(stream, settings);
      } catch (error) {
        stopTracks(stream);
        r.error = 'The recording could not start: ' + (error && error.message ? error.message : String(error));
        o.onError?.(r.error);
        return false;
      }
      var generation = r.generation;
      r.recorder = recorder;
      r.stream = stream;
      r.format = format;
      r.chunks = [];
      r.reason = '';
      recorder.ondataavailable = function (event) {
        if (generation === r.generation && event?.data && event.data.size > 0) { r.chunks.push(event.data); }
      };
      recorder.onstop = function () { finish(generation); };
      recorder.onerror = function (event) {
        if (generation !== r.generation) { return; }
        var failure = event?.error?.message || 'the recorder failed';
        r.error = 'The recording stopped: ' + failure;
        r.reason = 'error';
        if (r.status === 'recording') {
          r.status = 'stopping';
          try { recorder.stop(); } catch { finish(generation); }
        }
      };
      try {
        recorder.start(1000);
      } catch (error) {
        r.generation += 1;
        stopTracks(stream);
        r.recorder = null;
        r.stream = null;
        r.error = 'The recording could not start: ' + (error && error.message ? error.message : String(error));
        o.onError?.(r.error);
        return false;
      }
      r.status = 'recording';
      r.startedAt = clock();
      changed();
      return true;
    }
    function stop(reason) {
      if (r.status !== 'recording') { return false; }
      r.status = 'stopping';
      r.reason = reason || 'user';
      var generation = r.generation;
      try {
        r.recorder.stop();
      } catch {
        finish(generation);
      }
      changed();
      return true;
    }
    function snapshot() {
      return {
        status: r.status,
        mimeType: r.format ? r.format.mimeType : '',
        elapsedMs: r.status === 'idle' ? 0 : Math.max(0, clock() - r.startedAt),
        reason: r.reason,
        error: r.error
      };
    }
    return { supported: supported, start: start, stop: stop, getState: snapshot };
  }

  /** `m:ss` (or `h:mm:ss`) for the REC badge. */
  function formatElapsed(ms) {
    var total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    return hours ? hours + ':' + two(minutes) + ':' + two(seconds) : minutes + ':' + two(seconds);
  }

  // ---- scene glue ------------------------------------------------------------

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
    lastSaved: ''
  };

  /** This machine's own page (loopback) or the IDE's scene view: may open a replay file. */
  function isLocalViewer() {
    if (root.CodeXRHostBridge && typeof root.CodeXRHostBridge === 'object') { return true; }
    var host = String(root.location?.hostname || '');
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  }

  function sceneCanvas() { return sceneEl()?.canvas || null; }

  function shareRecorder() {
    if (!share.recorder) {
      share.recorder = createReplayRecorder({
        MediaRecorder: root.MediaRecorder,
        Blob: root.Blob,
        onChange: function () { renderShareControls(true); },
        onFile: function (video) {
          var name = replayFileStem(state.dataset?.rootName, new Date()) + '.' + video.extension;
          saveShareFile(video.blob, name, video.mimeType.split(';')[0], 'Video');
        },
        onError: function (message) {
          setStatus(message, true);
          renderShareControls(true);
        }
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

  function startRecording() {
    if (isRecording() || !view || isImmersiveScene()) { return false; }
    var playback = state.playback;
    if (share.options.fromStart) { playback?.seek(-1); }
    if (share.options.director && !director.enabled) { setDirector(true, 'user'); }
    if (!shareRecorder().start(sceneCanvas())) { return false; }
    share.sawPlaying = !!playback?.getState().playing;
    share.endSince = 0;
    if (share.options.fromStart) {
      share.leadIn = root.setTimeout(function () {
        share.leadIn = null;
        if (isRecording()) { state.playback?.play(); }
      }, REPLAY.leadInMs);
    }
    share.ticker = root.setInterval(shareTick, REPLAY.tickMs);
    setStatus('Recording the scene. It stops at the end of the replay, or press Stop.', false);
    renderShareControls(true);
    return true;
  }

  function stopRecording(reason) {
    clearShareTimers();
    return !!share.recorder && share.recorder.stop(reason || 'user');
  }

  /** While recording: the REC time, and the stop at the end of a replay that played. */
  function shareTick() {
    if (!isRecording()) { clearShareTimers(); return; }
    if (!state.active) { stopRecording('closed'); return; }
    if (isImmersiveScene()) { stopRecording('immersive'); return; }
    var playback = state.playback?.getState();
    if (playback?.playing) { share.sawPlaying = true; }
    var atEnd = !!playback && playback.count > 0 && !playback.playing && playback.index >= playback.count - 1;
    if (share.sawPlaying && atEnd) {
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

  /** Saves a file on this computer: the IDE's save dialog, or the browser's download. */
  function saveShareFile(blob, name, mimeType, what) {
    var bridge = root.CodeXRHostBridge;
    if (typeof bridge?.saveFile === 'function') {
      if (blob.size > REPLAY.bridgeMaxBytes) {
        setStatus(what + ' too large to save through Code-XR IDE (256 MB at most): record a shorter part.', true);
        renderPanel();
        return Promise.resolve(false);
      }
      return blob.arrayBuffer().then(function (buffer) {
        bridge.saveFile({ name: name, mimeType: mimeType, data: arrayBufferToBase64(buffer) });
        share.lastSaved = name;
        setStatus(what + ' ready: choose where to save ' + name + '.', false);
        renderPanel();
        return true;
      }).catch(function (error) {
        setStatus(what + ' could not be saved: ' + (error && error.message ? error.message : String(error)), true);
        renderPanel();
        return false;
      });
    }
    var url = root.URL?.createObjectURL?.(blob);
    if (!url || !doc()?.body) {
      setStatus(what + ' could not be saved: this page cannot download files.', true);
      renderPanel();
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
    setStatus(what + ' saved as ' + name + ' (your downloads folder).', false);
    renderPanel();
    return Promise.resolve(true);
  }

  /** The dataset as the server wrote it (what a replay file carries), else the drawn one. */
  function exportableDataset() {
    var drawn = state.dataset;
    if (!drawn) { return null; }
    var raw = state.rawDataset;
    var same = raw && String(raw.session?.id || '') === String(drawn.session?.id || '') && Number(raw.revision || 0) === Number(drawn.revision || 0);
    return same ? raw : drawn;
  }

  async function exportReplay() {
    var dataset = exportableDataset();
    if (!dataset) {
      setStatus('Open an agent session first: there is nothing to export.', true);
      renderPanel();
      return false;
    }
    var info = null;
    try { info = await client()?.getSessionInfoAsync?.(); } catch { info = null; }
    var file = buildReplayFile(dataset, {
      privacy: share.options.privacy,
      appName: typeof info?.appName === 'string' ? info.appName : 'Code-XR',
      appVersion: typeof info?.appVersion === 'string' ? info.appVersion : null
    });
    var name = replayFileStem(dataset.rootName, new Date()) + REPLAY.extension;
    return saveShareFile(new root.Blob([JSON.stringify(file)], { type: 'application/json' }), name, 'application/json', 'Replay');
  }

  function openReplayPicker() {
    if (!isLocalViewer() || !doc()?.body) { return false; }
    var input = share.els?.fileInput;
    if (!input) { return false; }
    input.value = '';
    input.click();
    return true;
  }

  /** Reads a picked file, checks it, and draws it on this screen only. */
  function openReplayFile(file) {
    if (!file) { return Promise.resolve(false); }
    if (!isLocalViewer()) {
      setStatus('Replay files can only be opened on the computer that runs Code-XR.', true);
      renderPanel();
      return Promise.resolve(false);
    }
    if (Number(file.size) > REPLAY.maxBytes) {
      setStatus(REPLAY_REJECTIONS['too-large'], true);
      renderPanel();
      return Promise.resolve(false);
    }
    return Promise.resolve(file.text()).then(function (textValue) {
      var verdict = parseReplayText(textValue);
      if (!verdict.ok) {
        setStatus(verdict.message, true);
        renderPanel();
        return false;
      }
      return loadLocalReplay(verdict.replay, String(file.name || 'replay'));
    }).catch(function (error) {
      setStatus('The replay could not be read: ' + (error && error.message ? error.message : String(error)), true);
      renderPanel();
      return false;
    });
  }

  /** Draws a checked replay here, without the room: the shared session waits behind it. */
  function loadLocalReplay(replay, name) {
    if (isRecording()) { stopRecording('closed'); }
    var dataset = JSON.parse(JSON.stringify(replay.dataset));
    dataset.session = Object.assign({ id: 'replay', agent: 'Agent', label: 'Replay' }, dataset.session || {}, { live: false });
    state.loadGeneration += 1;
    state.playback?.pause();
    state.localReplay = { name: name, redacted: !!replay.privacy?.redacted };
    state.loadedUrl = null;
    state.rawDataset = dataset;
    if (!applyDataset(dataset)) {
      state.localReplay = null;
      setStatus('The replay could not be drawn.', true);
      renderPanel();
      return false;
    }
    setStatus('Replay file ' + compact(name, 40) + ' (this screen only). Close returns to the live session.', false);
    renderPanel();
    return true;
  }

  /** Leaves an opened replay file for the shared session; false when none was open. */
  function leaveLocalReplay() {
    if (!state.localReplay) { return false; }
    state.localReplay = null;
    state.loadedUrl = null;
    state.rawDataset = null;
    setStatus('', false);
    if (!state.active) { return true; }
    if (state.entity && state.entity.status !== 'idle') { void syncEntity(); }
    else { showIdle(); }
    return true;
  }

  // ---- the DOM group ------------------------------------------------------

  function shareButton(label, title, onClick) {
    var button = doc().createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.style.cssText = 'min-height:32px;padding:4px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.35);'
      + 'background:#334155;color:#f8fafc;font:600 12px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer;white-space:nowrap';
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  function shareOption(key, label, title) {
    var wrap = doc().createElement('label');
    wrap.title = title;
    wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap';
    var box = doc().createElement('input');
    box.type = 'checkbox';
    box.checked = !!share.options[key];
    box.dataset.option = key;
    box.addEventListener('change', function () { share.options[key] = !!box.checked; });
    var caption = doc().createElement('span');
    caption.textContent = label;
    wrap.appendChild(box);
    wrap.appendChild(caption);
    return wrap;
  }

  function ensureShareGroup() {
    if (share.root || !doc()?.body) { return share.root; }
    var group = doc().createElement('div');
    group.setAttribute('data-testid', 'agent-flow-share');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Share this replay');
    group.style.cssText = 'position:fixed;right:12px;top:12px;z-index:30;display:none;flex-direction:column;align-items:flex-end;gap:6px;'
      + 'padding:6px 8px;border-radius:12px;background:rgba(8,15,30,.86);border:1px solid rgba(148,163,184,.35);'
      + 'color:#cbd5e1;font:500 11px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;max-width:min(96vw,460px)';
    var row = doc().createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:4px';
    var title = doc().createElement('span');
    title.textContent = 'Share';
    title.style.cssText = 'font-weight:700;color:#a7f3d0;margin-right:4px';
    var rec = doc().createElement('span');
    rec.setAttribute('data-testid', 'agent-flow-recording');
    rec.setAttribute('role', 'status');
    rec.style.cssText = 'display:none;align-items:center;gap:5px;padding:4px 8px;border-radius:8px;background:#450a0a;color:#fecaca;font-weight:700;font-variant-numeric:tabular-nums';
    var dot = doc().createElement('span');
    dot.setAttribute('aria-hidden', 'true');
    dot.style.cssText = 'width:9px;height:9px;border-radius:50%;background:#ef4444;display:inline-block';
    var recText = doc().createElement('span');
    rec.appendChild(dot);
    rec.appendChild(recText);
    var els = {
      record: shareButton('Record video', 'Record the scene as a video file on this computer', function () {
        if (isRecording()) { stopRecording('user'); } else { startRecording(); }
        renderShareControls(true);
      }),
      exportReplay: shareButton('Export replay', 'Save this session as a .codexr-replay.json file', function () { void exportReplay(); }),
      openReplay: shareButton('Open replay', 'Open a .codexr-replay.json file on this screen', openReplayPicker),
      rec: rec,
      recText: recText,
      options: doc().createElement('div'),
      fileInput: doc().createElement('input')
    };
    els.record.setAttribute('data-testid', 'agent-flow-record');
    els.exportReplay.setAttribute('data-testid', 'agent-flow-export-replay');
    els.openReplay.setAttribute('data-testid', 'agent-flow-open-replay');
    els.options.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px';
    els.options.appendChild(shareOption('fromStart', 'From the start', 'Start the recording at the first step and play the replay'));
    els.options.appendChild(shareOption('director', 'Director camera', 'Let the Director camera film the replay'));
    els.options.appendChild(shareOption('privacy', 'Hide prompts and paths', 'Export without your prompts, the session title or absolute paths'));
    els.fileInput.type = 'file';
    els.fileInput.accept = '.json,application/json';
    els.fileInput.style.display = 'none';
    els.fileInput.setAttribute('data-testid', 'agent-flow-replay-file');
    els.fileInput.addEventListener('change', function () { void openReplayFile(els.fileInput.files && els.fileInput.files[0]); });
    [title, rec, els.record, els.exportReplay, els.openReplay].forEach(function (node) { row.appendChild(node); });
    group.appendChild(row);
    group.appendChild(els.options);
    group.appendChild(els.fileInput);
    doc().body.appendChild(group);
    share.root = group;
    share.els = els;
    state.disposables.push(disposeShare);
    return group;
  }

  function bindShareScene() {
    var scene = sceneEl();
    if (share.sceneBound || !scene?.addEventListener) { return; }
    share.sceneBound = true;
    var refresh = function () {
      if (isImmersiveScene() && isRecording()) { stopRecording('immersive'); }
      renderShareControls(true);
    };
    scene.addEventListener('enter-vr', refresh);
    scene.addEventListener('exit-vr', refresh);
  }

  function setShown(node, shown, display) {
    var want = shown ? (display || 'inline-block') : 'none';
    if (node.style.display !== want) { node.style.display = want; }
  }

  /** Repaints the group; `force` skips the unchanged-state shortcut. Called from renderPanel. */
  function renderShareControls(force) {
    var recording = isRecording();
    var visible = state.active && !isImmersiveScene() && !!doc()?.body;
    if (!visible && recording) { stopRecording(state.active ? 'immersive' : 'closed'); recording = false; }
    if (!visible) {
      if (share.root && share.root.style.display !== 'none') { share.root.style.display = 'none'; }
      share.signature = '';
      return;
    }
    if (!ensureShareGroup()) { return; }
    bindShareScene();
    var recordable = !!view && canRecord();
    var stateNow = recording ? share.recorder.getState() : null;
    var signature = [recordable, recording, stateNow ? stateNow.status : '', stateNow ? formatElapsed(stateNow.elapsedMs) : '',
      !!exportableDataset(), isLocalViewer()].join('|');
    if (!force && signature === share.signature) { return; }
    share.signature = signature;
    var els = share.els;
    setShown(share.root, true, 'flex');
    setShown(els.record, recordable || recording);
    els.record.textContent = recording ? (stateNow.status === 'stopping' ? 'Saving...' : 'Stop') : 'Record video';
    els.record.style.background = recording ? '#b91c1c' : '#334155';
    els.record.setAttribute('aria-pressed', recording ? 'true' : 'false');
    setShown(els.rec, recording, 'inline-flex');
    els.recText.textContent = recording ? 'REC ' + formatElapsed(stateNow.elapsedMs) : '';
    setShown(els.exportReplay, !recording && !!exportableDataset());
    setShown(els.openReplay, !recording && isLocalViewer());
    setShown(els.options, !recording, 'flex');
  }

  function disposeShare() {
    if (isRecording()) { stopRecording('closed'); }
    clearShareTimers();
    share.root?.parentNode?.removeChild?.(share.root);
    share.root = null;
    share.els = null;
    share.signature = '';
  }

  function shareSnapshot() {
    return {
      visible: !!share.root && share.root.style.display !== 'none',
      recording: share.recorder ? share.recorder.getState() : { status: 'idle', elapsedMs: 0 },
      localReplay: state.localReplay ? Object.assign({}, state.localReplay) : null,
      options: Object.assign({}, share.options),
      lastSaved: share.lastSaved
    };
  }

  var shareApi = {
    REPLAY: REPLAY,
    redactAbsolutePaths: redactAbsolutePaths,
    isAbsolutePathLike: isAbsolutePathLike,
    replayIdTag: replayIdTag,
    sanitizeReplayDataset: sanitizeReplayDataset,
    buildReplayFile: buildReplayFile,
    validateReplayFile: validateReplayFile,
    parseReplayText: parseReplayText,
    replayFileStem: replayFileStem,
    recordingFormat: recordingFormat,
    createReplayRecorder: createReplayRecorder,
    formatElapsed: formatElapsed,
    isLocalViewer: isLocalViewer,
    startRecording: startRecording,
    stopRecording: stopRecording,
    exportReplay: exportReplay,
    openReplayFile: openReplayFile,
    loadLocalReplay: loadLocalReplay,
    leaveLocalReplay: leaveLocalReplay,
    snapshot: shareSnapshot,
    options: share.options
  };
