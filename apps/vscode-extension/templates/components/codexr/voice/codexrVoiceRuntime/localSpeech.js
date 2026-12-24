// == codexrVoiceRuntime.js | localSpeech (assembled per manifest.json; see COMPONENTS.md) ==
  // #687, rewritten for #1175: push-to-talk, the same in every browser. The
  // scene records the microphone itself (microphone.js, resampled to 16 kHz
  // mono 16-bit PCM) and streams it, a piece every quarter of a second, to its
  // own host, the analysis server on this machine, which transcribes it there
  // with one local model (src/core/voice/localSpeech.ts, liveTranscript.ts) and
  // answers the text so far after each piece: the caption shows the words
  // while they are said. Releasing the key sends the last piece; the final
  // text comes back within about a second and goes to the open chat. No
  // browser's own recognizer is used, so Chrome, Edge, Brave, Firefox and the
  // IDE behave alike. The audio stays in memory and goes nowhere else.
  //
  // Handlers: onStart(), onPartial(text), onTranscribing(), onFinal([text]),
  // onError(code, detail), onEnd(delivered), and onModel(status) when the model
  // is not ready (absent: registration shows the download consent card).
  // Protocol: src/core/voice/speechProtocol.ts (the two must match).

  var LOCAL_SAMPLE_RATE = 16000;
  // #1175: the text is built while speaking, so a press may be long.
  var LOCAL_MAX_SECONDS = 120;
  var LOCAL_MIN_SECONDS = 0.3;
  // #1164: below this the recording is silence (a working microphone's noise floor is far above it).
  var LOCAL_SILENT_PEAK = 0.0005;
  // A piece of audio goes to the host this often while the key is held, at most three seconds each.
  var LOCAL_PIECE_SECONDS = 0.25;
  var LOCAL_PIECE_MAX_SAMPLES = LOCAL_SAMPLE_RATE * 3;
  // After the release only the last segment is left to transcribe: a second or two. Thirty is a lost answer.
  var LOCAL_FINAL_TIMEOUT_MS = 30000;
  var LOCAL_STATUS_TIMEOUT_MS = 8000;

  /**
   * Windowed-sinc low-pass (7.2 kHz) and resampling to 16 kHz (#692: a box
   * filter let the 8-24 kHz band fold over the speech band), over the whole
   * clip. Mirrors downsampleTo16k in speechProtocol.ts operation for operation.
   */
  function downsampleTo16k(samples, inputRate) {
    return createResampler(inputRate, LOCAL_SAMPLE_RATE).push(samples, true);
  }

  /**
   * #1175: the same filter, fed piece by piece: each push returns the
   * samples whose filter window is complete, keeping the raw tail the next ones
   * need; `last` flushes the end. Pushed in any split, the output is the very
   * samples downsampleTo16k gives for the whole clip, so cutting the audio into
   * pieces adds no click at the seams.
   */
  function createResampler(inputRate, outputRate) {
    var passthrough = inputRate === outputRate;
    var ratio = inputRate / outputRate;
    // Going up (a headset that records at 16 kHz, for the room's 24) there is nothing to filter: the samples between are interpolated.
    var cutoff = 0.45 / Math.max(1, ratio);
    var half = Math.ceil(6 * Math.max(1, ratio));
    var buffer = new Float32Array(0);
    var bufferStart = 0;
    var next = 0;
    return {
      push: function (samples, last) {
        if (passthrough) { return samples.slice(); }
        var joined = new Float32Array(buffer.length + samples.length);
        joined.set(buffer, 0);
        joined.set(samples, buffer.length);
        buffer = joined;
        var total = bufferStart + buffer.length;
        var end = Math.floor(total / ratio);
        var out = [];
        for (; next < end; next++) {
          var center = next * ratio;
          var lastAt = Math.floor(center) + half;
          if (!last && lastAt > total - 1) { break; }
          var first = Math.max(0, Math.floor(center) - half + 1);
          lastAt = Math.min(total - 1, lastAt);
          var sum = 0;
          var weights = 0;
          for (var at = first; at <= lastAt; at++) {
            var x = at - center;
            var sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
            var weight = sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (half + 1)));
            sum += (buffer[at - bufferStart] || 0) * weight;
            weights += weight;
          }
          out.push(weights !== 0 ? sum / weights : 0);
        }
        var keepFrom = Math.max(bufferStart, Math.floor(next * ratio) - half + 1);
        buffer = buffer.slice(keepFrom - bufferStart);
        bufferStart = keepFrom;
        return Float32Array.from(out);
      }
    };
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

  /** 16 kHz samples as the base64 PCM of one or more pieces (at most three seconds each). */
  function pcmPieces(samples) {
    var pieces = [];
    for (var index = 0; index < samples.length; index += LOCAL_PIECE_MAX_SAMPLES) {
      pieces.push(bytesToBase64(encodePcm16(samples.subarray(index, index + LOCAL_PIECE_MAX_SAMPLES))));
    }
    return pieces;
  }

  function payloadOf(message) {
    return message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
  }

  var speechSequence = 0;
  function speechRequestId(prefix) { return prefix + '-' + (++speechSequence) + '-' + Date.now().toString(36); }

  /**
   * The host: a test or embedder hook (window.CodeXRVoiceSpeechHost with
   * status(), download(onStatus) and stream(piece, answer), where answer(payload)
   * delivers a voice-stream-text payload) first, else the collaboration room to
   * the analysis server. Null when neither is there.
   */
  function speechTransport(scope) {
    var hook = scope.CodeXRVoiceSpeechHost;
    if (typeof hook?.stream === 'function' && typeof hook?.status === 'function') {
      var hookListeners = {};
      return {
        status: function () { return Promise.resolve(hook.status()); },
        download: function (onStatus) { return Promise.resolve(hook.download(onStatus)); },
        stream: function (piece) {
          hook.stream(piece, function (payload) { hookListeners[piece.requestId]?.(payload || {}); });
          return true;
        },
        onText: function (requestId, listener) {
          hookListeners[requestId] = listener;
          return function () { delete hookListeners[requestId]; };
        }
      };
    }
    var client = scope.CodeXRCollaborationRuntime?.getClient?.(scope);
    if (typeof client?.sendMessage !== 'function' || typeof client?.onMessage !== 'function') { return null; }

    function speechRequest(action, onStatus, timeoutMs) {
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
        if (client.sendMessage('voice-speech', { requestId: requestId, action: action }) === false) { off(); resolve({ state: 'no-connection' }); }
      });
    }

    return {
      // #1164: { open, closes, lastCloseCode } of the room socket, or null on an older client.
      connection: function () { return typeof client.connection === 'function' ? client.connection() : null; },
      status: function () { return speechRequest('status', null, LOCAL_STATUS_TIMEOUT_MS); },
      download: function (onStatus) { return speechRequest('download', onStatus, 0); },
      /** One piece of the press; false when the socket is closed. */
      stream: function (piece) { return client.sendMessage('voice-stream', piece) !== false; },
      /** Every text answered for this press (partial and final); returns the unsubscribe function. */
      onText: function (requestId, listener) {
        return client.onMessage('voice-stream-text', function (message) {
          var payload = payloadOf(message);
          if (payload.requestId === requestId) { listener(payload); }
        });
      }
    };
  }

  /**
   * One stretch of speech on its way to the host, piece by piece: send(samples)
   * at 16 kHz (false when the socket refused it), finish(tail) → a promise of the
   * final answer ({ ok, text } or { ok: false, reason, detail }), drop().
   */
  function createSpeechStream(scope, transport, lang, onPartial) {
    var requestId = speechRequestId('vp');
    var seq = 0;
    var settle = null;
    var stream = { sent: 0, heard: 0, send: function (samples) { return send(samples, false); }, finish: finish, drop: close };
    var off = transport.onText(requestId, function (payload) {
      if (payload.final === true) { settle?.(payload); return; }
      stream.heard += 1;
      var text = typeof payload.text === 'string' ? payload.text.trim() : '';
      if (text) { onPartial?.(text); }
    });

    function close() {
      settle = null;
      off?.();
      off = null;
    }

    function send(samples, last) {
      var pieces = samples.length ? pcmPieces(samples) : [];
      if (last && !pieces.length) { pieces.push(''); }
      return pieces.every(function (pcm, index) {
        var piece = { requestId: requestId, lang: lang, seq: seq++, pcm: pcm };
        if (last && index === pieces.length - 1) { piece.end = true; }
        stream.sent += 1;
        return transport.stream(piece) !== false;
      });
    }

    function finish(tail) {
      return new Promise(function (resolve) {
        var closesAtSend = transport.connection?.()?.closes;
        var timer = scope.setTimeout(function () { settle?.({ ok: false, reason: 'timeout' }); }, LOCAL_FINAL_TIMEOUT_MS);
        // Before the last piece goes: a host may answer at once.
        settle = function (answer) {
          close();
          scope.clearTimeout(timer);
          // #1164: no answer and the room socket dropped meanwhile: the answer was lost with it, say so.
          var link = transport.connection?.();
          var dropped = link && typeof closesAtSend === 'number' && link.closes > closesAtSend;
          resolve(answer?.reason === 'timeout' && dropped ? { ok: false, reason: 'disconnected', detail: 'code ' + link.lastCloseCode } : answer);
        };
        if (!send(tail, true)) { settle?.({ ok: false, reason: 'no-connection' }); }
      });
    }

    return stream;
  }

  /**
   * One press on the microphone. start() resolves once recording; every LOCAL_PIECE_SECONDS
   * of audio goes to onPiece(samples16k); stop() returns the rest ({ tail, rate,
   * seconds, blocks, peak, contextState }).
   */
  function createAudioCapture(scope, microphone, handlers) {
    var rate = 0;
    var resampler = null;
    var pending = [];
    var rawLength = 0;
    var limitTimer = null;
    // #1164: what the press actually received, to tell a blocked or silent microphone from a quiet speaker.
    var blocks = 0;
    var peak = 0;

    var listener = {
      onBlock: function (samples) {
        if (!resampler) { return; }
        blocks += 1;
        for (var index = 0; index < samples.length; index++) { peak = Math.max(peak, Math.abs(samples[index])); }
        pending.push(samples);
        rawLength += samples.length;
        if (pending.length * samples.length >= LOCAL_PIECE_SECONDS * rate) {
          var piece = drain(false);
          if (piece.length) { handlers.onPiece(piece); }
        }
      },
      onLost: function () { handlers.onLimit(); }
    };

    function drain(last) {
      var raw = joinSamples(pending);
      pending = [];
      return resampler ? resampler.push(raw, last) : raw;
    }

    function release() {
      if (limitTimer) { scope.clearTimeout(limitTimer); limitTimer = null; }
      resampler = null;
      pending = [];
      microphone.leave(listener);
    }

    return {
      start: function () {
        // #1164: called inside the key press (a user gesture), so the browser lets the audio run.
        return microphone.join(listener).then(function (sampleRate) {
          rate = sampleRate;
          resampler = createResampler(rate, LOCAL_SAMPLE_RATE);
          limitTimer = scope.setTimeout(handlers.onLimit, LOCAL_MAX_SECONDS * 1000);
        });
      },
      stop: function () {
        var result = { tail: drain(true), rate: rate, seconds: rate ? rawLength / rate : 0, blocks: blocks, peak: peak, contextState: microphone.contextState() };
        release();
        return result;
      },
      abort: release
    };
  }

  function joinSamples(blocks) {
    var joined = new Float32Array(blocks.reduce(function (length, block) { return length + block.length; }, 0));
    var at = 0;
    blocks.forEach(function (block) { joined.set(block, at); at += block.length; });
    return joined;
  }

  /**
   * handlers: see the top of this file. getTransport() is asked on every press
   * (the room client connects after mount).
   */
  function createLocalSpeechListener(scope, microphone, handlers, getTransport) {
    var state = 'idle';
    var capture = null;
    var lastCapture = null;
    var stopWanted = false;
    var modelReady = false;
    var lang = 'en';
    // The press being recorded (createSpeechStream).
    var press = null;

    function end(delivered) {
      press?.drop();
      press = null;
      state = 'idle';
      handlers.onEnd?.(delivered);
    }

    function fail(code, detail) {
      handlers.onError?.(code, detail);
      end(false);
    }

    function checkModel(transport) {
      if (modelReady) { return Promise.resolve(true); }
      return transport.status().then(function (status) {
        if (status?.state === 'ready') { modelReady = true; return true; }
        if (status?.state === 'unavailable' || status?.state === 'refused' || status?.state === 'no-connection') {
          fail('local-' + status.state, status.detail);
          return false;
        }
        state = 'idle';
        handlers.onModel?.(status || { state: 'absent' });
        return false;
      });
    }

    function record(transport) {
      var current = createSpeechStream(scope, transport, lang, function (text) {
        if (press === current && state === 'recording') { handlers.onPartial?.(text); }
      });
      press = current;
      capture = createAudioCapture(scope, microphone, {
        onLimit: function () { if (press === current && state === 'recording') { finish(); } },
        onPiece: function (samples) { if (press === current && state === 'recording') { current.send(samples); } }
      });
      return capture.start().then(function () {
        if (state !== 'starting') { capture?.abort(); return; }
        state = 'recording';
        handlers.onStart?.();
        if (stopWanted) { finish(); }
      }, function (error) {
        capture = null;
        // Released while the microphone prompt was open: the press is already over.
        if (state !== 'starting') { return; }
        fail(microphoneFailure(error), String(error?.message || error?.name || ''));
      });
    }

    /** The key is released: the rest of the audio and the end of the press go to the host; the final text comes back. */
    function finish() {
      var current = press;
      var recorded = capture.stop();
      capture = null;
      var brave = typeof scope.navigator?.brave?.isBrave === 'function';
      lastCapture = { seconds: Math.round(recorded.seconds * 100) / 100, rate: recorded.rate, blocks: recorded.blocks, peak: Math.round(recorded.peak * 10000) / 10000, contextState: recorded.contextState, brave: brave, live: { sent: current.sent, heard: current.heard } };
      // #1164: say which part failed. No audio block at all: the browser never ran the audio (autoplay blocked, a
      // suspended context). Blocks of pure silence: the microphone or the browser gave zeros. Only then is it the speaker.
      var problem = recorded.blocks === 0 ? [brave ? 'local-no-audio-brave' : 'local-no-audio', 'audio context ' + recorded.contextState]
        : recorded.peak < LOCAL_SILENT_PEAK ? [brave ? 'local-silent-brave' : 'local-silent', 'peak ' + recorded.peak]
          : recorded.seconds < LOCAL_MIN_SECONDS ? ['no-speech'] : null;
      var releasedAt = Date.now();
      // Even then the host closes the press (its answer is ignored).
      var answered = current.finish(recorded.tail);
      if (problem) { fail(problem[0], problem[1]); return; }
      state = 'transcribing';
      handlers.onTranscribing?.();
      answered.then(function (answer) {
        if (press !== current) { return; }
        // #1175: how long the final text took after the release (only the last segment is left by then).
        lastCapture.finalMs = Date.now() - releasedAt;
        lastCapture.result = answer?.ok ? 'ok' : String(answer?.reason || 'failed');
        var text = typeof answer?.text === 'string' ? answer.text.trim() : '';
        if (answer?.ok === true && text) {
          handlers.onFinal?.([text]);
          end(true);
          return;
        }
        if (answer?.reason === 'model-missing') { modelReady = false; }
        fail(answer?.reason === 'empty' ? 'no-speech' : 'local-' + (answer?.reason || 'failed'), answer?.detail);
      });
    }

    return {
      supported: microphone.supported,
      local: true,
      start: function (nextLang) {
        if (state !== 'idle' || !microphone.supported) { return false; }
        var transport = getTransport();
        if (!transport) { handlers.onError?.('local-no-connection'); return false; }
        lang = nextLang === 'es' ? 'es' : 'en';
        stopWanted = false;
        state = 'starting';
        checkModel(transport).then(function (ready) {
          if (ready && state === 'starting') { return record(transport); }
          return null;
        }, function (error) { fail('local-failed', String(error?.message || error)); });
        return true;
      },
      // Push-to-talk release: the final text comes back.
      stop: function () {
        if (state === 'recording') { finish(); return; }
        if (state === 'starting') { stopWanted = true; }
      },
      abort: function () {
        if (capture) { capture.abort(); capture = null; }
        if (state === 'starting' || state === 'recording' || state === 'transcribing') { end(false); }
      },
      isListening: function () { return state === 'starting' || state === 'recording'; },
      isBusy: function () { return state === 'transcribing'; },
      /** #1164: what the last press received ({ seconds, rate, blocks, peak, contextState, brave, live, finalMs, result }). */
      lastCapture: function () { return lastCapture; },
      /** The model became ready (downloaded, or found ready when a chat appeared): the next press records at once. */
      setModelReady: function (ready) { modelReady = !!ready; },
      modelReady: function () { return modelReady; }
    };
  }
