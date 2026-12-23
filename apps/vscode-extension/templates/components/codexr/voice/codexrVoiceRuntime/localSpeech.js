// == codexrVoiceRuntime.js | localSpeech (assembled per manifest.json; see COMPONENTS.md) ==
  // #687, rewritten for #1175: push-to-talk, the same in every browser. The
  // scene records the microphone itself (getUserMedia, resampled to 16 kHz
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
    var resampler = createResampler(inputRate);
    return resampler.push(samples, true);
  }

  /**
   * #1175: the same filter, fed piece by piece: each push returns the 16 kHz
   * samples whose filter window is complete, keeping the raw tail the next ones
   * need; `last` flushes the end. Pushed in any split, the output is the very
   * samples downsampleTo16k gives for the whole clip, so cutting the audio into
   * pieces adds no click at the seams.
   */
  function createResampler(inputRate) {
    var passthrough = !(inputRate > LOCAL_SAMPLE_RATE);
    var ratio = inputRate / LOCAL_SAMPLE_RATE;
    var cutoff = 0.45 / ratio;
    var half = Math.ceil(6 * ratio);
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

  function canCaptureAudio(scope) {
    return typeof scope.navigator?.mediaDevices?.getUserMedia === 'function' && !!(scope.AudioContext || scope.webkitAudioContext);
  }

  /**
   * Microphone capture. start() resolves once recording; every LOCAL_PIECE_SECONDS
   * of audio goes to onPiece(samples16k); stop() returns the rest ({ tail, rate,
   * seconds, blocks, peak, contextState }).
   */
  function createAudioCapture(scope, onLimit, onPiece) {
    var stream = null;
    var context = null;
    var source = null;
    var processor = null;
    var resampler = null;
    var pending = [];
    var pendingLength = 0;
    var rawLength = 0;
    var limitTimer = null;
    // #1164: what the press actually received, to tell a blocked or silent microphone from a quiet speaker.
    var blocks = 0;
    var peak = 0;

    function drain(last) {
      var raw = new Float32Array(pendingLength);
      var offset = 0;
      pending.forEach(function (frame) { raw.set(frame, offset); offset += frame.length; });
      pending = [];
      pendingLength = 0;
      return resampler ? resampler.push(raw, last) : new Float32Array(0);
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
        pending = [];
        pendingLength = 0;
        rawLength = 0;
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
          resampler = createResampler(rate);
          processor.onaudioprocess = function (event) {
            // A block can still arrive after release (the context is closing): it is not part of the press.
            if (!context) { return; }
            var input = event.inputBuffer.getChannelData(0);
            blocks += 1;
            for (var index = 0; index < input.length; index++) {
              var level = input[index] < 0 ? -input[index] : input[index];
              if (level > peak) { peak = level; }
            }
            pending.push(new Float32Array(input));
            pendingLength += input.length;
            rawLength += input.length;
            if (pendingLength >= LOCAL_PIECE_SECONDS * rate) {
              var piece = drain(false);
              try { if (piece.length) { onPiece(piece); } } catch (error) { /* the next piece carries on */ }
            }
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
        var tail = drain(true);
        var result = { tail: tail, rate: rate, seconds: rawLength / rate, blocks: blocks, peak: peak, contextState: contextState };
        release();
        resampler = null;
        return result;
      },
      abort: function () {
        pending = []; pendingLength = 0; resampler = null;
        if (!stream && context) { try { context.close?.(); } catch (error) { /* closed */ } context = null; }
        release();
      }
    };
  }

  /**
   * handlers: see the top of this file. getTransport() is asked on every press
   * (the room client connects after mount).
   */
  function createLocalSpeechListener(scope, handlers, getTransport) {
    var state = 'idle';
    var capture = null;
    var lastCapture = null;
    var stopWanted = false;
    var modelReady = false;
    var lang = 'en';
    // The press being recorded: { requestId, seq, off, sent, heard, transport }.
    var press = null;

    function end(delivered) {
      if (press?.off) { try { press.off(); } catch (error) { /* gone */ } }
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

    /** One piece to the host (split when longer than three seconds); false when the socket refused it. */
    function sendPieces(current, samples, last) {
      var pieces = samples.length ? pcmPieces(samples) : [];
      if (last && !pieces.length) { pieces.push(''); }
      for (var index = 0; index < pieces.length; index++) {
        var piece = { requestId: current.requestId, lang: lang, seq: current.seq++, pcm: pieces[index] };
        if (last && index === pieces.length - 1) { piece.end = true; }
        current.sent += 1;
        if (current.transport.stream(piece) === false) { return false; }
      }
      return true;
    }

    function onText(current, payload) {
      if (press !== current) { return; }
      var text = typeof payload.text === 'string' ? payload.text.trim() : '';
      if (payload.final !== true) {
        current.heard += 1;
        if (state === 'recording' && text) { handlers.onPartial?.(text); }
        return;
      }
      current.settle?.(payload);
    }

    function record(transport) {
      var current = { requestId: speechRequestId('vp'), seq: 0, off: null, sent: 0, heard: 0, transport: transport, settle: null };
      press = current;
      current.off = transport.onText(current.requestId, function (payload) { onText(current, payload); });
      capture = createAudioCapture(scope, function () { if (state === 'recording') { finish(); } }, function (samples) {
        if (press === current && state === 'recording') { sendPieces(current, samples, false); }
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
        var name = String(error?.name || '');
        fail(name === 'NotAllowedError' || name === 'SecurityError' ? 'not-allowed' : name === 'NotFoundError' ? 'audio-capture' : 'local-capture', String(error?.message || name));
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
      if (problem) {
        // The host still closes the press (its answer is ignored).
        sendPieces(current, recorded.tail, true);
        fail(problem[0], problem[1]);
        return;
      }
      state = 'transcribing';
      handlers.onTranscribing?.();
      var releasedAt = Date.now();
      var closesAtSend = current.transport.connection?.()?.closes;
      var timer = scope.setTimeout(function () { settle({ final: true, ok: false, reason: 'timeout' }); }, LOCAL_FINAL_TIMEOUT_MS);
      function settle(answer) {
        if (current.settle !== settle || press !== current) { return; }
        current.settle = null;
        scope.clearTimeout(timer);
        // #1164: no answer and the room socket dropped meanwhile: the answer was lost with it, say so.
        var link = current.transport.connection?.();
        var dropped = link && typeof closesAtSend === 'number' && link.closes > closesAtSend;
        if (link) { lastCapture.socketCloses = dropped ? link.closes - closesAtSend : 0; lastCapture.lastCloseCode = link.lastCloseCode; }
        if (answer?.reason === 'timeout' && dropped) { answer = { ok: false, reason: 'disconnected', detail: 'code ' + link.lastCloseCode }; }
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
      }
      // Before the last piece goes: a host may answer at once.
      current.settle = settle;
      if (!sendPieces(current, recorded.tail, true)) { settle({ final: true, ok: false, reason: 'no-connection' }); }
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
      setModelReady: function (ready) { modelReady = !!ready; }
    };
  }
