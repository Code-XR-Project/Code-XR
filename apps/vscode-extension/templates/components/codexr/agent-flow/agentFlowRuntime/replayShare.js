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
        r.error = 'Nothing was recorded: it was stopped before the first frame.';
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

  // ---- pure: a WebM's duration ----------------------------------------------
  //
  // MediaRecorder writes a live WebM: its Segment Info has no Duration, so a
  // player shows no length and some cannot seek. withWebmDuration() adds the
  // Duration element the recorder could not know (the bytes are otherwise
  // untouched); anything it does not recognise comes back unchanged.

  var EBML = { header: 0x1A45DFA3, segment: 0x18538067, info: 0x1549A966, cluster: 0x1F43B675, timecodeScale: 0x2AD7B1, duration: 0x4489 };

  function ebmlElement(bytes, pos) {
    var first = bytes[pos];
    var idLength = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : first >= 0x10 ? 4 : 0;
    if (!idLength || pos + idLength >= bytes.length) { return null; }
    var id = 0;
    for (var i = 0; i < idLength; i += 1) { id = id * 256 + bytes[pos + i]; }
    var at = pos + idLength;
    var lead = bytes[at];
    if (!lead) { return null; }
    var sizeLength = 1;
    var mask = 0x80;
    while (!(lead & mask)) { sizeLength += 1; mask >>= 1; }
    if (at + sizeLength > bytes.length) { return null; }
    var size = lead & (mask - 1);
    var unknown = size === mask - 1;
    for (var k = 1; k < sizeLength; k += 1) {
      size = size * 256 + bytes[at + k];
      if (bytes[at + k] !== 0xff) { unknown = false; }
    }
    var dataStart = at + sizeLength;
    return { id: id, start: pos, idLength: idLength, sizeLength: sizeLength, dataStart: dataStart, size: size, unknown: unknown, end: dataStart + size };
  }

  /** `value` as an EBML size of `length` bytes, null when it does not fit. */
  function ebmlSizeBytes(value, length) {
    if (value >= Math.pow(2, 7 * length) - 1) { return null; }
    var out = new Uint8Array(length);
    var rest = value;
    for (var i = length - 1; i >= 0; i -= 1) { out[i] = rest % 256; rest = Math.floor(rest / 256); }
    out[0] |= 0x80 >> (length - 1);
    return out;
  }

  function webmInfoWithDuration(bytes, segment, info, durationMs) {
    var scale = 1000000;
    var existing = null;
    for (var pos = info.dataStart; pos < info.end;) {
      var child = ebmlElement(bytes, pos);
      if (!child || child.unknown || child.end > info.end) { return bytes; }
      if (child.id === EBML.timecodeScale && child.size > 0 && child.size <= 6) {
        var value = 0;
        for (var i = 0; i < child.size; i += 1) { value = value * 256 + bytes[child.dataStart + i]; }
        if (value > 0) { scale = value; }
      }
      if (child.id === EBML.duration) { existing = child; }
      pos = child.end;
    }
    var duration = durationMs * 1e6 / scale;
    var out;
    if (existing) {
      if (existing.size !== 8 && existing.size !== 4) { return bytes; }
      out = bytes.slice();
      var view = new DataView(out.buffer, out.byteOffset, out.byteLength);
      if (existing.size === 8) { view.setFloat64(existing.dataStart, duration); } else { view.setFloat32(existing.dataStart, duration); }
      return out;
    }
    // Duration (0x4489), 8 bytes, a float64: 11 bytes at the end of Info.
    var element = new Uint8Array(11);
    element[0] = 0x44; element[1] = 0x89; element[2] = 0x88;
    new DataView(element.buffer).setFloat64(3, duration);
    var infoSize = ebmlSizeBytes(info.size + element.length, info.sizeLength);
    var segmentSize = segment.unknown ? null : ebmlSizeBytes(segment.size + element.length, segment.sizeLength);
    if (!infoSize || (!segment.unknown && !segmentSize)) { return bytes; }
    out = new Uint8Array(bytes.length + element.length);
    out.set(bytes.subarray(0, info.end), 0);
    out.set(infoSize, info.start + info.idLength);
    if (segmentSize) { out.set(segmentSize, segment.start + segment.idLength); }
    out.set(element, info.end);
    out.set(bytes.subarray(info.end), info.end + element.length);
    return out;
  }

  /** The WebM `bytes` (a Uint8Array) with its Duration set to `durationMs`; unchanged when it cannot tell. */
  function withWebmDuration(bytes, durationMs) {
    if (!bytes || typeof bytes.length !== 'number' || !(Number(durationMs) > 0)) { return bytes; }
    var header = ebmlElement(bytes, 0);
    if (!header || header.id !== EBML.header || header.unknown) { return bytes; }
    var segment = ebmlElement(bytes, header.end);
    if (!segment || segment.id !== EBML.segment) { return bytes; }
    var end = segment.unknown ? bytes.length : Math.min(bytes.length, segment.end);
    for (var pos = segment.dataStart; pos < end;) {
      var child = ebmlElement(bytes, pos);
      if (!child || child.unknown || child.id === EBML.cluster) { return bytes; }
      if (child.id === EBML.info) { return child.end <= bytes.length ? webmInfoWithDuration(bytes, segment, child, Number(durationMs)) : bytes; }
      pos = child.end;
    }
    return bytes;
  }

  /** "12.3 MB", "820 KB": the size in the saved notice. */
  function formatBytes(bytes) {
    var value = Math.max(0, Number(bytes) || 0);
    if (value >= 1024 * 1024) { return (value / (1024 * 1024)).toFixed(value >= 100 * 1024 * 1024 ? 0 : 1) + ' MB'; }
    return Math.max(1, Math.round(value / 1024)) + ' KB';
  }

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
    placedTop: SHARE_GAP_PX,
    unbind: []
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
    var live = !!playback?.getState().live;
    share.take = {
      directorOn: !directorWasOn && !!director.enabled,
      session: filmedSession(),
      // A live session recorded from where it is: the agent at work, until Stop.
      untilStop: live && !share.options.fromStart
    };
    share.sawPlaying = !!playback?.getState().playing;
    share.endSince = 0;
    if (share.options.fromStart) {
      share.leadIn = root.setTimeout(function () {
        share.leadIn = null;
        if (isRecording()) { state.playback?.play(); }
      }, REPLAY.leadInMs);
    }
    share.ticker = root.setInterval(shareTick, REPLAY.tickMs);
    shareNotice('info', share.take.untilStop ? 'Recording the live session until you press Stop.' : 'Recording: it stops after the last step.');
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
    clearShareTimers();
    if (!take) { return; }
    // What the others did while this screen was being filmed (#1177).
    shared.playback?.retry();
    if (take.directorOn && director.enabled && reason !== 'immersive' && reason !== 'closed') { setDirector(false, 'user'); }
  }

  /** While recording: the REC time, and the stop at the end of a replay that played. */
  function shareTick() {
    if (!isRecording()) { clearShareTimers(); return; }
    if (!state.active) { stopRecording('closed'); return; }
    if (isImmersiveScene()) { stopRecording('immersive'); return; }
    // Another session (or a replay file) took the table: the video ends with the old one.
    if (share.take && filmedSession() !== share.take.session) { stopRecording('session'); return; }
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
    return same ? raw : drawn;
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

  /** Export metrics (#1129) from the Share menu: the controller button's request. */
  function exportMetricsFromShare() {
    setShareMenu(false);
    var asked = requestMetricsExport();
    if (asked) { shareNotice('progress', 'Preparing the metrics export...'); } else { shareNotice('error', state.status); }
    return asked;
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

  // ---- the DOM ------------------------------------------------------------------

  // Director HUD tokens (directorControls.js): the same panel, buttons and greens.
  var SHARE_CSS = [
    '.cxaf-share{position:fixed;right:' + SHARE_GAP_PX + 'px;top:' + SHARE_GAP_PX + 'px;z-index:30;display:none;flex-direction:column;align-items:flex-end;gap:6px;',
    'max-width:calc(100vw - ' + (2 * SHARE_GAP_PX) + 'px);font:600 12px/1.25 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e2e8f0;pointer-events:none}',
    '.cxaf-share>*{pointer-events:auto}',
    '.cxaf-share [hidden]{display:none!important}',
    '.cxaf-bar{display:flex;align-items:center;gap:4px;padding:6px;border-radius:12px;background:rgba(8,15,30,.86);border:1px solid rgba(148,163,184,.35)}',
    '.cxaf-btn{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:4px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.35);',
    'background:#334155;color:#f8fafc;font:inherit;cursor:pointer;white-space:nowrap}',
    '.cxaf-btn:hover:not(:disabled){background:#475569}',
    '.cxaf-btn:focus-visible,.cxaf-check input:focus-visible{outline:2px solid #6ee7b7;outline-offset:2px}',
    '.cxaf-btn:disabled{opacity:.6;cursor:default}',
    '.cxaf-primary{background:#047857;border-color:rgba(110,231,183,.45)}',
    '.cxaf-primary:hover:not(:disabled){background:#059669}',
    '.cxaf-stop{background:#b91c1c;border-color:rgba(252,165,165,.5)}',
    '.cxaf-stop:hover:not(:disabled){background:#dc2626}',
    '.cxaf-dot{width:9px;height:9px;border-radius:50%;background:#f87171;flex:none}',
    '.cxaf-square{width:9px;height:9px;border-radius:2px;background:#fef2f2;flex:none}',
    '.cxaf-rec{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:8px;background:#450a0a;color:#fecaca;font-variant-numeric:tabular-nums}',
    '.cxaf-rec .cxaf-dot{background:#ef4444}',
    '.cxaf-chevron{width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid currentColor;transition:transform .15s}',
    '.cxaf-btn[aria-expanded="true"] .cxaf-chevron{transform:rotate(180deg)}',
    '.cxaf-menu{width:min(300px,calc(100vw - ' + (2 * SHARE_GAP_PX) + 'px));box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:10px;',
    'border-radius:12px;background:rgba(8,15,30,.94);border:1px solid rgba(148,163,184,.35);max-height:calc(100vh - 80px);overflow:auto}',
    '.cxaf-section{margin:4px 0 0;color:#a7f3d0;font-size:11px;letter-spacing:.04em;text-transform:uppercase}',
    '.cxaf-section:first-child{margin-top:0}',
    '.cxaf-menu .cxaf-btn{justify-content:flex-start;width:100%}',
    '.cxaf-hint{color:#94a3b8;font-weight:500;font-size:11px}',
    '.cxaf-check{display:flex;align-items:center;gap:8px;min-height:28px;color:#cbd5e1;font-weight:500;cursor:pointer}',
    '.cxaf-check input{width:16px;height:16px;margin:0;accent-color:#10b981;cursor:pointer}',
    '.cxaf-chip,.cxaf-status{display:flex;align-items:center;gap:8px;max-width:min(420px,100%);box-sizing:border-box;',
    'padding:6px 6px 6px 10px;border-radius:10px;background:rgba(8,15,30,.9);border:1px solid rgba(148,163,184,.35);font-weight:500}',
    '.cxaf-chip span,.cxaf-status span{overflow-wrap:anywhere}',
    '.cxaf-status[data-kind="success"]{border-color:rgba(16,185,129,.7);color:#d1fae5}',
    '.cxaf-status[data-kind="error"]{border-color:rgba(248,113,113,.75);color:#fecaca}',
    '.cxaf-status[data-kind="progress"]{color:#fde68a}',
    '.cxaf-x{min-height:28px;min-width:28px;padding:0 8px;justify-content:center;background:transparent}',
    '.cxaf-chip .cxaf-btn{min-height:28px}'
  ].join('');

  function shareEl(tag, className, textValue) {
    var node = doc().createElement(tag);
    if (className) { node.className = className; }
    if (textValue) { node.textContent = textValue; }
    return node;
  }

  function shareButton(label, className, onClick, testId) {
    var button = shareEl('button', 'cxaf-btn' + (className ? ' ' + className : ''));
    button.type = 'button';
    var labelEl = shareEl('span', '', label);
    button.appendChild(labelEl);
    button.labelEl = labelEl;
    if (testId) { button.setAttribute('data-testid', testId); }
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      onClick(event);
    });
    return button;
  }

  function shareOption(key, label, hint) {
    var wrap = shareEl('label', 'cxaf-check');
    var box = shareEl('input');
    box.type = 'checkbox';
    box.checked = !!share.options[key];
    box.dataset.option = key;
    box.addEventListener('change', function () { share.options[key] = !!box.checked; });
    wrap.appendChild(box);
    var caption = shareEl('span', '', label);
    if (hint) { wrap.title = hint; }
    wrap.appendChild(caption);
    return wrap;
  }

  function ensureShareStyle() {
    if (doc().getElementById?.(SHARE_STYLE_ID)) { return; }
    var style = shareEl('style');
    style.id = SHARE_STYLE_ID;
    style.textContent = SHARE_CSS;
    (doc().head || doc().body).appendChild(style);
  }

  function ensureShareGroup() {
    if (share.root || !doc()?.body) { return share.root; }
    ensureShareStyle();
    var group = shareEl('div', 'cxaf-share');
    group.setAttribute('data-testid', 'agent-flow-share');
    group.setAttribute('role', 'region');
    group.setAttribute('aria-label', 'Record and share this session');

    var bar = shareEl('div', 'cxaf-bar');
    var rec = shareEl('span', 'cxaf-rec');
    rec.setAttribute('data-testid', 'agent-flow-recording');
    rec.hidden = true;
    rec.appendChild(shareEl('span', 'cxaf-dot'));
    var recText = shareEl('span', '', 'REC 0:00');
    rec.appendChild(recText);
    var record = shareButton('Record video', 'cxaf-primary', function () {
      if (isRecording()) { stopRecording('user'); } else { startRecording(); }
      renderShareControls(true);
    }, 'agent-flow-record');
    var recordIcon = shareEl('span', 'cxaf-dot');
    recordIcon.setAttribute('aria-hidden', 'true');
    record.insertBefore(recordIcon, record.firstChild);
    var menuButton = shareButton('Share', '', function () { setShareMenu(!share.menuOpen, true); }, 'agent-flow-share-menu-button');
    menuButton.setAttribute('aria-haspopup', 'true');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-controls', SHARE_MENU_ID);
    var chevron = shareEl('span', 'cxaf-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    menuButton.appendChild(chevron);
    [rec, record, menuButton].forEach(function (node) { bar.appendChild(node); });

    var menu = shareEl('div', 'cxaf-menu');
    menu.id = SHARE_MENU_ID;
    menu.setAttribute('data-testid', 'agent-flow-share-menu');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Share options');
    menu.hidden = true;
    var videoSection = shareEl('div', 'cxaf-section', 'Video');
    var replaySection = shareEl('div', 'cxaf-section', 'Replay file');
    var exportReplayButton = shareButton('Export replay', '', function () { void exportReplay(); }, 'agent-flow-export-replay');
    var openReplayButton = shareButton('Open replay...', '', openReplayPicker, 'agent-flow-open-replay');
    var metricsSection = shareEl('div', 'cxaf-section', 'Process metrics');
    var metricsButton = shareButton('Export metrics (.zip)', '', exportMetricsFromShare, 'agent-flow-share-export-metrics');
    var openHint = shareEl('div', 'cxaf-hint', 'Opens on this screen only; the shared session is untouched.');
    var fromStartOption = shareOption('fromStart', 'Start from the first step', 'Rewind, then play the whole session while recording');
    var directorOption = shareOption('director', 'Film with the Director camera', 'The Director picks the shots; your camera comes back after');
    var privacyOption = shareOption('privacy', 'Hide prompts and paths', 'Leave out your prompts, the session title and absolute paths');
    [videoSection, fromStartOption, directorOption, replaySection, exportReplayButton, privacyOption,
      openReplayButton, openHint, metricsSection, metricsButton
    ].forEach(function (node) { menu.appendChild(node); });

    var chip = shareEl('div', 'cxaf-chip');
    chip.setAttribute('data-testid', 'agent-flow-replay-chip');
    chip.hidden = true;
    var chipText = shareEl('span');
    var closeReplay = shareButton('Close replay', '', function () { closeSession(); }, 'agent-flow-close-replay');
    chip.appendChild(chipText);
    chip.appendChild(closeReplay);

    var status = shareEl('div', 'cxaf-status');
    status.setAttribute('data-testid', 'agent-flow-share-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    var statusText = shareEl('span');
    var dismiss = shareButton('', 'cxaf-x', function () { clearShareNotice(); }, 'agent-flow-share-dismiss');
    dismiss.labelEl.textContent = '\u00d7';
    dismiss.setAttribute('aria-label', 'Dismiss');
    status.appendChild(statusText);
    status.appendChild(dismiss);

    var fileInput = shareEl('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    fileInput.setAttribute('data-testid', 'agent-flow-replay-file');
    fileInput.addEventListener('change', function () { void openReplayFile(fileInput.files && fileInput.files[0]); });

    [bar, menu, chip, status, fileInput].forEach(function (node) { group.appendChild(node); });
    doc().body.appendChild(group);
    share.root = group;
    share.els = {
      bar: bar, rec: rec, recText: recText, record: record, recordIcon: recordIcon, menuButton: menuButton, menu: menu,
      videoSection: videoSection, fromStartOption: fromStartOption, directorOption: directorOption, replaySection: replaySection,
      privacyOption: privacyOption, exportReplay: exportReplayButton, openReplay: openReplayButton, openHint: openHint,
      metricsSection: metricsSection, exportMetrics: metricsButton, chip: chip, chipText: chipText, closeReplay: closeReplay,
      status: status, statusText: statusText, dismiss: dismiss, fileInput: fileInput
    };
    bindShareDocument();
    state.disposables.push(disposeShare);
    return group;
  }

  /** Escape closes the menu (focus back on its button), a click elsewhere too; the window size moves the group. */
  function bindShareDocument() {
    var page = doc();
    var onKey = function (event) {
      if (share.menuOpen && event.key === 'Escape') {
        event.stopPropagation();
        setShareMenu(false);
        share.els?.menuButton.focus?.();
      }
    };
    var onPointer = function (event) {
      if (share.menuOpen && share.root && !share.root.contains(event.target)) { setShareMenu(false); }
    };
    var onResize = function () { placeShareGroup(); };
    page.addEventListener?.('keydown', onKey, true);
    page.addEventListener?.('pointerdown', onPointer, true);
    root.addEventListener?.('resize', onResize);
    share.unbind = [function () {
      page.removeEventListener?.('keydown', onKey, true);
      page.removeEventListener?.('pointerdown', onPointer, true);
      root.removeEventListener?.('resize', onResize);
    }];
  }

  function setShareMenu(open, focusFirst) {
    var want = !!open && !!share.els && !isRecording();
    if (share.menuOpen === want) { return; }
    share.menuOpen = want;
    if (!share.els) { return; }
    share.els.menu.hidden = !want;
    share.els.menuButton.setAttribute('aria-expanded', want ? 'true' : 'false');
    if (want) {
      renderShareControls(true);
      if (focusFirst) { firstShareControl()?.focus?.(); }
    }
  }

  /** The menu's first control that is showing (keyboard focus lands there when it opens). */
  function firstShareControl() {
    var controls = share.els?.menu.querySelectorAll?.('input,button') || [];
    for (var i = 0; i < controls.length; i += 1) {
      var node = controls[i];
      var hidden = false;
      for (var up = node; up && up !== share.els.menu; up = up.parentNode) { if (up.hidden) { hidden = true; } }
      if (!hidden) { return node; }
    }
    return null;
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

  /**
   * Beside the Director's HUD while the bar (and an open menu) fit between it
   * and the window's edge, the status line wrapping to that room; below the
   * HUD when they do not (a narrow window). Without the HUD: the top right.
   */
  function placeShareGroup() {
    var group = share.root;
    if (!group || group.style.display === 'none' || typeof group.getBoundingClientRect !== 'function') { return; }
    var top = SHARE_GAP_PX;
    var maxWidth = '';
    var hud = directorHud.root;
    var hudBox = hud && typeof hud.getBoundingClientRect === 'function' ? hud.getBoundingClientRect() : null;
    if (hudBox && hudBox.height > 0 && hudBox.width > 0) {
      var right = (root.innerWidth || doc().documentElement?.clientWidth || 0) - SHARE_GAP_PX;
      var room = right - (hudBox.right + 8);
      var needed = Math.max(share.els.bar.getBoundingClientRect().width, share.menuOpen ? share.els.menu.getBoundingClientRect().width : 0);
      if (needed > room) { top = Math.round(hudBox.bottom + 8); } else { maxWidth = Math.floor(room) + 'px'; }
    }
    if (top !== share.placedTop) {
      share.placedTop = top;
      group.style.top = top + 'px';
    }
    if (group.style.maxWidth !== maxWidth) { group.style.maxWidth = maxWidth; }
  }

  function setShown(node, shown) {
    if (node && node.hidden === !!shown) { node.hidden = !shown; }
  }

  /** Repaints the group; `force` skips the unchanged-state shortcut. Called from renderPanel. */
  function renderShareControls(force) {
    var recording = isRecording();
    var visible = state.active && !isImmersiveScene() && !!doc()?.body;
    if (!visible && recording) { stopRecording(state.active ? 'immersive' : 'closed'); recording = false; }
    if (!visible) {
      if (share.root && share.root.style.display !== 'none') { share.root.style.display = 'none'; }
      setShareMenu(false);
      share.signature = '';
      return;
    }
    if (!ensureShareGroup()) { return; }
    bindShareScene();
    var recordable = !!view && canRecord();
    var stateNow = recording ? share.recorder.getState() : null;
    var stopping = !!stateNow && stateNow.status === 'stopping';
    var exportable = !!exportableDataset();
    var local = isLocalViewer();
    var metrics = canExportMetrics();
    var signature = [recordable, recording, stopping, stateNow ? formatElapsed(stateNow.elapsedMs) : '', share.saving, exportable, local, metrics,
      share.menuOpen, share.noticeVersion, state.localReplay ? state.localReplay.name : ''].join('|');
    if (!force && signature === share.signature) { placeShareGroup(); return; }
    share.signature = signature;
    var els = share.els;
    if (share.root.style.display !== 'flex') { share.root.style.display = 'flex'; }
    if (recording) { setShareMenu(false); }
    // The primary action: Record video, or Stop while recording, or Saving... after.
    setShown(els.record, recordable || recording || share.saving);
    var busy = stopping || share.saving;
    els.record.disabled = busy;
    els.record.labelEl.textContent = busy ? 'Saving...' : (recording ? 'Stop' : 'Record video');
    els.record.className = 'cxaf-btn ' + (recording && !busy ? 'cxaf-stop' : 'cxaf-primary');
    els.recordIcon.className = recording && !busy ? 'cxaf-square' : 'cxaf-dot';
    els.recordIcon.hidden = busy;
    els.record.setAttribute('aria-label', busy ? 'Saving the video' : (recording ? 'Stop recording and save the video' : 'Record the scene as a video'));
    els.record.title = recording ? 'Stop and save the video now' : 'Record the scene as a video file on this computer';
    setShown(els.rec, recording && !stopping);
    els.recText.textContent = recording ? 'REC ' + formatElapsed(stateNow.elapsedMs) : '';
    // The menu: hidden while recording or saving, its items only when they can work.
    setShown(els.menuButton, !recording && !share.saving && (exportable || local || metrics || recordable));
    [els.videoSection, els.fromStartOption, els.directorOption].forEach(function (node) { setShown(node, recordable); });
    setShown(els.replaySection, exportable || local);
    setShown(els.exportReplay, exportable);
    setShown(els.privacyOption, exportable);
    setShown(els.openReplay, local);
    setShown(els.openHint, local);
    setShown(els.metricsSection, metrics);
    setShown(els.exportMetrics, metrics);
    // A replay file opened here.
    setShown(els.chip, !!state.localReplay);
    if (state.localReplay) {
      els.chipText.textContent = 'Replay: ' + compact(state.localReplay.name, 40) + ' (this screen only)';
    }
    // The status line.
    var notice = share.notice;
    setShown(els.status, !!notice);
    if (notice) {
      els.status.setAttribute('data-kind', notice.kind);
      if (els.statusText.textContent !== notice.text) { els.statusText.textContent = notice.text; }
    }
    placeShareGroup();
  }

  function disposeShare() {
    if (isRecording()) { stopRecording('closed'); }
    clearShareTimers();
    if (share.noticeTimer !== null) { root.clearTimeout?.(share.noticeTimer); share.noticeTimer = null; }
    share.unbind.forEach(function (off) { off(); });
    share.unbind = [];
    share.root?.parentNode?.removeChild?.(share.root);
    share.root = null;
    share.els = null;
    share.menuOpen = false;
    share.notice = null;
    share.signature = '';
    share.placedTop = SHARE_GAP_PX;
  }

  function shareSnapshot() {
    var els = share.els;
    return {
      visible: !!share.root && share.root.style.display !== 'none',
      recording: share.recorder ? share.recorder.getState() : { status: 'idle', elapsedMs: 0 },
      saving: share.saving,
      localReplay: state.localReplay ? Object.assign({}, state.localReplay) : null,
      options: Object.assign({}, share.options),
      lastSaved: share.lastSaved,
      menuOpen: share.menuOpen,
      notice: share.notice ? Object.assign({}, share.notice) : null,
      top: share.placedTop,
      buttons: els ? {
        record: els.record.hidden ? '' : els.record.labelEl.textContent,
        menu: !els.menuButton.hidden,
        exportReplay: !els.exportReplay.hidden,
        openReplay: !els.openReplay.hidden,
        exportMetrics: !els.exportMetrics.hidden,
        rec: els.rec.hidden ? '' : els.recText.textContent
      } : null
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
    formatBytes: formatBytes,
    withWebmDuration: withWebmDuration,
    isLocalViewer: isLocalViewer,
    startRecording: startRecording,
    stopRecording: stopRecording,
    exportReplay: exportReplay,
    exportMetrics: exportMetricsFromShare,
    openReplayFile: openReplayFile,
    loadLocalReplay: loadLocalReplay,
    leaveLocalReplay: leaveLocalReplay,
    setMenu: setShareMenu,
    notice: shareNotice,
    snapshot: shareSnapshot,
    options: share.options
  };
