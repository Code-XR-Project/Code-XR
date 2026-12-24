// == agentFlowRuntime.js | replayRecorder (assembled per manifest.json; see COMPONENTS.md) ==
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
