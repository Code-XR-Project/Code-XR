// == codexrVoiceRuntime.js | localSpeech (assembled per manifest.json; see COMPONENTS.md) ==
  // #687: push-to-talk without the browser's recognizer. Where Web Speech is
  // missing (WebKitGTK, Firefox) or has no service behind it (the Code-XR
  // IDE's WebView2 answers every attempt with `network`), the scene records
  // the audio itself (getUserMedia, downsampled to 16 kHz mono 16-bit PCM)
  // and sends it to its own host, the analysis server on this machine, which
  // transcribes it with Whisper (src/core/voice/localSpeech.ts) and returns the
  // text to the same pipeline as a browser transcript. The audio stays in
  // memory and goes nowhere else; it is never stored.
  //
  // The listener has the browser listener's shape ({ supported, start, stop,
  // abort, isListening }), so registration.js swaps one for the other. Its
  // extra handlers: onModel(status) when the model is not ready (absent:
  // registration shows the download consent card) and onTranscribing().
  // Protocol: src/core/voice/speechProtocol.ts (the two must match).

  var LOCAL_SAMPLE_RATE = 16000;
  var LOCAL_MAX_SECONDS = 30;
  var LOCAL_MIN_SECONDS = 0.3;
  // #1164: below this the recording is silence (a working microphone's noise floor is far above it).
  var LOCAL_SILENT_PEAK = 0.0005;
  var LOCAL_CHUNK_BYTES = LOCAL_SAMPLE_RATE * 2 * 3;
  var LOCAL_RESULT_TIMEOUT_MS = 45000;
  // #1164: the accurate model (large-v3-turbo) takes several times the sentence's length on a CPU.
  var LOCAL_ACCURATE_RESULT_TIMEOUT_MS = 180000;
  var LOCAL_STATUS_TIMEOUT_MS = 8000;
  // #697: while the key is held, the new audio goes to the host this often for a live transcript.
  var LOCAL_PIECE_SECONDS = 0.8;

  /**
   * Windowed-sinc low-pass (7.2 kHz) and resampling to 16 kHz (#692: the first
   * box filter let the 8-24 kHz band fold over the speech band). Mirrors
   * downsampleTo16k in speechProtocol.ts operation for operation.
   */
  function downsampleTo16k(samples, inputRate) {
    if (!(inputRate > LOCAL_SAMPLE_RATE)) { return samples.slice(); }
    var ratio = inputRate / LOCAL_SAMPLE_RATE;
    var length = Math.floor(samples.length / ratio);
    var output = new Float32Array(length);
    var cutoff = 0.45 / ratio;
    var half = Math.ceil(6 * ratio);
    for (var index = 0; index < length; index++) {
      var center = index * ratio;
      var first = Math.max(0, Math.floor(center) - half + 1);
      var last = Math.min(samples.length - 1, Math.floor(center) + half);
      var sum = 0;
      var weights = 0;
      for (var at = first; at <= last; at++) {
        var x = at - center;
        var sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
        var weight = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1)));
        sum += (samples[at] || 0) * weight;
        weights += weight;
      }
      output[index] = weights !== 0 ? sum / weights : 0;
    }
    return output;
  }

  /** Samples in [-1, 1] to 16-bit little-endian PCM bytes. */
  function encodePcm16(samples) {
    var bytes = new Uint8Array(samples.length * 2);
    var view = new DataView(bytes.buffer);
    for (var index = 0; index < samples.length; index++) {
      var value = Math.max(-1, Math.min(1, samples[index] || 0));
      view.setInt16(index * 2, value < 0 ? Math.round(value * 32768) : Math.round(value * 32767), true);
    }
    return bytes;
  }

  function bytesToBase64(bytes) {
    var binary = '';
    for (var index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    }
    return root.btoa(binary);
  }

  /** The PCM bytes as base64 chunks of at most three seconds (one room message each). */
  function chunkPcm(bytes) {
    var chunks = [];
    for (var index = 0; index < bytes.length; index += LOCAL_CHUNK_BYTES) {
      chunks.push(bytesToBase64(bytes.subarray(index, index + LOCAL_CHUNK_BYTES)));
    }
    return chunks;
  }

  function payloadOf(message) {
    return message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
  }

  var speechSequence = 0;
  function speechRequestId(prefix) { return prefix + '-' + (++speechSequence) + '-' + Date.now().toString(36); }

  /**
   * The host: a test or embedder hook (window.CodeXRVoiceSpeechHost with
   * status(model), download(onStatus, model), transcribe(request)) first, else the
   * collaboration room to the analysis server. Null when neither is there.
   */
  function speechTransport(scope) {
    var hook = scope.CodeXRVoiceSpeechHost;
    if (typeof hook?.transcribe === 'function' && typeof hook?.status === 'function') {
      return {
        status: function (model) { return Promise.resolve(hook.status(model)); },
        download: function (onStatus, model) { return Promise.resolve(hook.download(onStatus, model)); },
        transcribe: function (request) { return Promise.resolve(hook.transcribe(request)); },
        partial: function (piece, onText) {
          if (typeof hook.partial !== 'function') { return null; }
          Promise.resolve(hook.partial(piece)).then(function (text) { if (typeof text === 'string' && text) { onText(text); } }, function () { /* live text is best effort */ });
          return null;
        }
      };
    }
    var client = scope.CodeXRCollaborationRuntime?.getClient?.(scope);
    if (typeof client?.sendMessage !== 'function' || typeof client?.onMessage !== 'function') { return null; }

    // #1164: `model` is 'accurate' or 'fast' (speechProtocol.ts SPEECH_MODELS); every request names it.
    function speechRequest(action, onStatus, timeoutMs, model) {
      return new Promise(function (resolve) {
        var requestId = speechRequestId('vs');
        var timer = null;
        var off = client.onMessage('voice-speech-status', function (message) {
          var payload = payloadOf(message);
          if (payload.requestId !== requestId) { return; }
          if (payload.state === 'downloading' && action === 'download') { onStatus?.(payload); return; }
          off();
          if (timer) { scope.clearTimeout(timer); }
          resolve(payload);
        });
        if (timeoutMs) { timer = scope.setTimeout(function () { off(); resolve({ state: 'no-connection' }); }, timeoutMs); }
        if (client.sendMessage('voice-speech', { requestId: requestId, action: action, model: model === 'accurate' ? 'accurate' : 'fast' }) === false) { off(); resolve({ state: 'no-connection' }); }
      });
    }

    return {
      // #1164: { open, closes, lastCloseCode } of the room socket, or null on an older client.
      connection: function () { return typeof client.connection === 'function' ? client.connection() : null; },
      status: function (model) { return speechRequest('status', null, LOCAL_STATUS_TIMEOUT_MS, model); },
      download: function (onStatus, model) { return speechRequest('download', onStatus, 0, model); },
      transcribe: function (request) {
        return new Promise(function (resolve) {
          var off = client.onMessage('voice-transcribe-result', function (message) {
            var payload = payloadOf(message);
            if (payload.requestId !== request.requestId) { return; }
            off();
            resolve(payload);
          });
          for (var index = 0; index < request.chunks.length; index++) {
            var sent = client.sendMessage('voice-transcribe', { requestId: request.requestId, model: request.model, lang: request.lang, index: index, total: request.chunks.length, pcm: request.chunks[index] });
            if (sent === false) { off(); resolve({ ok: false, reason: 'no-connection' }); return; }
          }
        });
      },
      // #697: one piece of the audio being recorded; the first one of a press subscribes to its live
      // results and returns the unsubscribe function.
      partial: function (piece, onText) {
        var off = null;
        if (piece.seq === 0) {
          off = client.onMessage('voice-transcribe-partial-result', function (message) {
            var payload = payloadOf(message);
            if (payload.requestId === piece.requestId && typeof payload.text === 'string' && payload.text) { onText(payload.text); }
          });
        }
        client.sendMessage('voice-transcribe-partial', piece);
        return off;
      }
    };
  }

  function canCaptureAudio(scope) {
    return typeof scope.navigator?.mediaDevices?.getUserMedia === 'function' && !!(scope.AudioContext || scope.webkitAudioContext);
  }

  /** Microphone capture: start() resolves once recording; stop() resolves with { samples, rate } (the raw device rate). */
  function createAudioCapture(scope, onLimit, onPiece) {
    var stream = null;
    var context = null;
    var source = null;
    var processor = null;
    var frames = [];
    var length = 0;
    var limitTimer = null;
    var sentFrames = 0;
    var unsentLength = 0;
    // #1164: what the press actually received, to tell a blocked or silent microphone from a quiet speaker.
    var blocks = 0;
    var peak = 0;

    /** #697: the audio recorded since the last piece, at 16 kHz, to onPiece. */
    function flushPiece(rate) {
      var pending = frames.slice(sentFrames);
      sentFrames = frames.length;
      unsentLength = 0;
      var raw = new Float32Array(pending.reduce(function (sum, frame) { return sum + frame.length; }, 0));
      var offset = 0;
      pending.forEach(function (frame) { raw.set(frame, offset); offset += frame.length; });
      try { onPiece(downsampleTo16k(raw, rate)); } catch (error) { /* live text is best effort */ }
    }

    function release() {
      if (limitTimer) { scope.clearTimeout(limitTimer); limitTimer = null; }
      try { processor?.disconnect(); } catch (error) { /* gone */ }
      try { source?.disconnect(); } catch (error) { /* gone */ }
      stream?.getTracks?.().forEach(function (track) { try { track.stop(); } catch (error) { /* stopped */ } });
      var closing = context;
      context = null;
      try { closing?.close?.(); } catch (error) { /* closed */ }
      stream = null;
      source = null;
      processor = null;
    }

    return {
      start: function () {
        frames = [];
        length = 0;
        sentFrames = 0;
        unsentLength = 0;
        blocks = 0;
        peak = 0;
        // #1164: the context is made and resumed inside the key press (a user gesture): created after the
        // microphone prompt, a browser that blocks autoplay (Brave) can keep it suspended, and nothing is recorded.
        var Context = scope.AudioContext || scope.webkitAudioContext;
        context = new Context();
        try { context.resume?.(); } catch (error) { /* resumed below */ }
        var opened = context;
        return scope.navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (media) {
          stream = media;
          if (context !== opened) { media.getTracks?.().forEach(function (track) { track.stop(); }); throw new Error('aborted'); }
          source = context.createMediaStreamSource(media);
          // ScriptProcessor rather than an AudioWorklet: a worklet module is a script the scene's CSP would have to allow.
          processor = context.createScriptProcessor(4096, 1, 1);
          var rate = context.sampleRate;
          processor.onaudioprocess = function (event) {
            // A block can still arrive after release (the context is closing): it is not part of the press.
            if (!context) { return; }
            var input = event.inputBuffer.getChannelData(0);
            blocks += 1;
            for (var index = 0; index < input.length; index++) {
              var level = input[index] < 0 ? -input[index] : input[index];
              if (level > peak) { peak = level; }
            }
            frames.push(new Float32Array(input));
            length += input.length;
            unsentLength += input.length;
            if (onPiece && unsentLength >= LOCAL_PIECE_SECONDS * rate) { flushPiece(rate); }
          };
          source.connect(processor);
          processor.connect(context.destination);
          context.resume?.();
          limitTimer = scope.setTimeout(function () { onLimit?.(); }, LOCAL_MAX_SECONDS * 1000);
        });
      },
      stop: function () {
        var rate = context?.sampleRate || 48000;
        var contextState = context?.state || 'closed';
        var samples = new Float32Array(length);
        var offset = 0;
        frames.forEach(function (frame) { samples.set(frame, offset); offset += frame.length; });
        frames = [];
        length = 0;
        release();
        return { samples: samples, rate: rate, blocks: blocks, peak: peak, contextState: contextState };
      },
      abort: function () {
        frames = []; length = 0;
        if (!stream && context) { try { context.close?.(); } catch (error) { /* closed */ } context = null; }
        release();
      }
    };
  }

  /**
   * handlers: onStart(), onFinal(alternatives), onError(code, detail), onEnd(delivered),
   * onModel(status) when the model is not ready (or none was chosen yet), onTranscribing().
   * #1164: handlers.model() names the chosen Whisper ('accurate' | 'fast'), handlers.modelChosen() says
   * whether the person chose one (if not, the choice card shows even when a model is already there).
   * getTransport() is asked on every press (the room client connects after mount).
   */
  function createLocalSpeechListener(scope, handlers, getTransport) {
    var state = 'idle';
    var capture = null;
    var lastCapture = null;
    var stopWanted = false;
    var modelReady = false;
    var lang = 'en';
    // #697: the live transcript of the press being recorded.
    var live = null;

    function modelKey() { return handlers.model?.() === 'accurate' ? 'accurate' : 'fast'; }

    function stopLive() {
      if (live?.off) { try { live.off(); } catch (error) { /* gone */ } }
      live = null;
    }

    /** One piece of the audio being recorded, to the host; its text comes back through handlers.onPartial. */
    function sendPiece(samples) {
      var transport = live && state === 'recording' ? getTransport() : null;
      // #1164: no live transcript with the accurate model: it could not keep up.
      if (!transport || typeof transport.partial !== 'function' || !samples.length || modelKey() === 'accurate') { return; }
      var current = live;
      current.sent += 1;
      var off = transport.partial({ requestId: current.requestId, model: 'fast', lang: lang, seq: current.seq++, pcm: bytesToBase64(encodePcm16(samples)) }, function (text) {
        current.heard += 1;
        if (live === current && state === 'recording') { handlers.onPartial?.(text); }
      });
      if (typeof off === 'function') { current.off = off; }
    }

    function end(delivered) {
      stopLive();
      state = 'idle';
      handlers.onEnd?.(delivered);
    }

    function fail(code, detail) {
      handlers.onError?.(code, detail);
      end(false);
    }

    function checkModel(transport) {
      if (modelReady) { return Promise.resolve(true); }
      var chosen = handlers.modelChosen ? handlers.modelChosen() : true;
      return transport.status(modelKey()).then(function (status) {
        if (status?.state === 'ready' && chosen) { modelReady = true; return true; }
        if (status?.state === 'unavailable' || status?.state === 'refused' || status?.state === 'no-connection') {
          fail('local-' + status.state, status.detail);
          return false;
        }
        state = 'idle';
        handlers.onModel?.(status && status.state === 'ready' ? Object.assign({}, status, { state: 'unchosen' }) : status || { state: 'absent' });
        return false;
      });
    }

    function record() {
      live = { requestId: speechRequestId('vp'), seq: 0, off: null, sent: 0, heard: 0 };
      capture = createAudioCapture(scope, function () { if (state === 'recording') { finish(); } }, handlers.onPartial ? sendPiece : null);
      return capture.start().then(function () {
        if (state !== 'starting') { capture.abort(); return; }
        state = 'recording';
        handlers.onStart?.();
        if (stopWanted) { finish(); }
      }, function (error) {
        capture = null;
        // Released while the microphone prompt was open: the press is already over.
        if (state !== 'starting') { return; }
        var name = String(error?.name || '');
        fail(name === 'NotAllowedError' || name === 'SecurityError' ? 'not-allowed' : name === 'NotFoundError' ? 'audio-capture' : 'local-capture', String(error?.message || name));
      });
    }

    function finish() {
      var liveCounts = live ? { sent: live.sent, heard: live.heard } : null;
      stopLive();
      var recorded = capture.stop();
      capture = null;
      var samples = downsampleTo16k(recorded.samples, recorded.rate);
      var brave = typeof scope.navigator?.brave?.isBrave === 'function';
      lastCapture = { seconds: Math.round((recorded.samples.length / recorded.rate) * 100) / 100, rate: recorded.rate, blocks: recorded.blocks, peak: Math.round(recorded.peak * 10000) / 10000, contextState: recorded.contextState, brave: brave, live: liveCounts, model: modelKey() };
      // #1164: say which part failed. No audio block at all: the browser never ran the audio (autoplay blocked, a
      // suspended context). Blocks of pure silence: the microphone or the browser gave zeros. Only then is it the speaker.
      if (recorded.blocks === 0) { fail(brave ? 'local-no-audio-brave' : 'local-no-audio', 'audio context ' + recorded.contextState); return; }
      if (recorded.peak < LOCAL_SILENT_PEAK) { fail(brave ? 'local-silent-brave' : 'local-silent', 'peak ' + recorded.peak); return; }
      if (samples.length < LOCAL_MIN_SECONDS * LOCAL_SAMPLE_RATE) { fail('no-speech'); return; }
      var transport = getTransport();
      if (!transport) { fail('local-no-connection'); return; }
      state = 'transcribing';
      handlers.onTranscribing?.();
      var requestId = speechRequestId('vt');
      var settled = false;
      var model = modelKey();
      var timer = scope.setTimeout(function () { settle({ ok: false, reason: 'timeout' }); }, model === 'accurate' ? LOCAL_ACCURATE_RESULT_TIMEOUT_MS : LOCAL_RESULT_TIMEOUT_MS);
      var sentAt = Date.now();
      var closesAtSend = transport.connection?.()?.closes;
      function settle(answer) {
        if (settled) { return; }
        settled = true;
        // #1164: no answer and the room socket dropped meanwhile: the answer was lost with it, say so.
        var link = transport.connection?.();
        var dropped = link && typeof closesAtSend === 'number' && link.closes > closesAtSend;
        if (lastCapture && link) { lastCapture.socketCloses = dropped ? link.closes - closesAtSend : 0; lastCapture.lastCloseCode = link.lastCloseCode; }
        if (answer?.reason === 'timeout' && dropped) { answer = { ok: false, reason: 'disconnected', detail: 'code ' + link.lastCloseCode }; }
        // #1164: how long the host took, for getState() (a slow host vs a lost connection).
        if (lastCapture) { lastCapture.transcribeMs = Date.now() - sentAt; lastCapture.result = answer?.ok ? 'ok' : String(answer?.reason || 'failed'); }
        scope.clearTimeout(timer);
        if (answer?.ok === true && typeof answer.text === 'string' && answer.text.trim()) {
          handlers.onFinal?.([answer.text.trim()]);
          end(true);
          return;
        }
        if (answer?.reason === 'model-missing') { modelReady = false; }
        fail(answer?.reason === 'empty' ? 'no-speech' : 'local-' + (answer?.reason || 'failed'), answer?.detail);
      }
      try {
        transport.transcribe({ requestId: requestId, model: model, lang: lang, chunks: chunkPcm(encodePcm16(samples)) })
          .then(settle, function (error) { settle({ ok: false, reason: 'failed', detail: String(error?.message || error) }); });
      } catch (error) {
        settle({ ok: false, reason: 'failed', detail: String(error?.message || error) });
      }
    }

    return {
      supported: canCaptureAudio(scope),
      local: true,
      start: function (nextLang) {
        if (state !== 'idle' || !canCaptureAudio(scope)) { return false; }
        var transport = getTransport();
        if (!transport) { handlers.onError?.('local-no-connection'); return false; }
        lang = nextLang === 'es' ? 'es' : 'en';
        stopWanted = false;
        state = 'starting';
        checkModel(transport).then(function (ready) {
          if (ready && state === 'starting') { return record(); }
          return null;
        }, function (error) { fail('local-failed', String(error?.message || error)); });
        return true;
      },
      // Push-to-talk release: what was recorded is transcribed.
      stop: function () {
        if (state === 'recording') { finish(); return; }
        if (state === 'starting') { stopWanted = true; }
      },
      abort: function () {
        if (capture) { capture.abort(); capture = null; }
        if (state === 'starting' || state === 'recording') { end(false); }
      },
      isListening: function () { return state === 'starting' || state === 'recording'; },
      isBusy: function () { return state === 'transcribing'; },
      /** #1164: what the last press received ({ seconds, rate, blocks, peak, contextState, brave }), for getState(). */
      lastCapture: function () { return lastCapture; },
      /** The model became ready (downloaded): the next press records at once. */
      setModelReady: function (ready) { modelReady = !!ready; }
    };
  }
