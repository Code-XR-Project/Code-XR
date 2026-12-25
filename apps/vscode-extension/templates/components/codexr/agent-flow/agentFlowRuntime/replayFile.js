// == agentFlowRuntime.js | replayFile (assembled per manifest.json; see COMPONENTS.md) ==
  // The replay file: what an export holds, and what makes a file openable.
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

  var REPLAY_ABSOLUTE_PATH = /(^|[\s"'`“”‘«(\[{<>=,;:&|]|(?<!#)[^\w\s./\\#*$%)}\]~-](?=(?:file:\/\/)?(?:\\\\|~[\\/]|[A-Za-z]:[\\/]|\/(?:home|Users|root|tmp|var|private|opt|usr|etc|mnt|media|srv|Volumes|workspaces?)\/))|(?<=^|[\s"'`(\[{=,])-[A-Za-z]+(?=(?:file:\/\/)?(?:\\\\|~[\\/]|[A-Za-z]:[\\/]|\/(?:home|Users|root|tmp|var|private|opt|usr|etc|mnt|media|srv|Volumes|workspaces?)\/)))((?:file:\/\/)?(?:\\\\(?=[^\\/\s])|(?:~|[A-Za-z]:)?[\\/](?![\\/\s]))[^\s"'`“”«»<>|]*)/g;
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
