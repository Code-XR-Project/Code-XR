// == codexrVoiceRuntime.js | agentSpeech (assembled per manifest.json; see COMPONENTS.md) ==
  // #1159: the chat's answer, read aloud. Only the prose the agent wrote to the
  // person is spoken (and shown): code blocks, diffs, tables, commands and
  // links are left in the chat. `speakableText` is pure.
  //
  // #1164 (Adrián, 22-dic): read with Code-XR's own voice, the same in every
  // browser and in the IDE, never a voice of the operating system or the
  // browser. The scene's server synthesizes each sentence on this computer
  // (core/voice/localVoice.ts, Supertonic 2, downloaded once after the
  // person's consent) and sends the audio back over the room (`voice-tts`,
  // core/voice/voiceOutputProtocol.ts); it is played here with Web Audio, one
  // sentence after another, and nothing else is ever played. On by default,
  // because the person spoke; the HUD's speaker chip turns it off
  // (localStorage `codexr:voice:read-aloud`). A test or an embedder may set
  // window.CodeXRVoiceOutputHost = { status(), download(onStatus), speak({ text, lang }) }.

  var READ_ALOUD_KEY = 'codexr:voice:read-aloud';
  var SPOKEN_MAX_CHARS = 1500;
  var INLINE_CODE_KEPT = 40;

  /**
   * The prose of a Markdown answer: { text, cut } where `cut` says something
   * was left out (code, a table, the rest of a long answer).
   */
  function speakableText(markdown, maxChars) {
    var limit = maxChars || SPOKEN_MAX_CHARS;
    var cut = false;
    var source = String(markdown || '').replace(/\r\n?/g, '\n');
    // Fenced blocks (``` or ~~~), whatever is inside: code, diffs, terminal output.
    source = source.replace(/(^|\n)[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, function () { cut = true; return '\n'; });
    var kept = [];
    source.split('\n').forEach(function (line) {
      var trimmed = line.trim();
      // Tables, rules, indented code, prompts and diff lines are not prose.
      if (/^\|/.test(trimmed) || /^([-*_])\1{2,}$/.test(trimmed) || /^( {4}|\t)\S/.test(line) || /^(\$|>>>|PS>|[+-]{1}\s*[{}();=]|@@)/.test(trimmed)) {
        if (trimmed) { cut = true; }
        return;
      }
      kept.push(trimmed
        .replace(/^#{1,6}\s+/, '')
        .replace(/^>\s?/, '')
        .replace(/^([-*+]|\d+[.)])\s+/, ''));
    });
    var text = kept.join('\n')
      // Links keep their words; bare addresses go.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\bhttps?:\/\/\S+/g, function () { cut = true; return ''; })
      // Short inline code (a file or function name) is read as a word; longer is code.
      .replace(/`([^`\n]+)`/g, function (match, inner) {
        if (inner.length <= INLINE_CODE_KEPT) { return inner; }
        cut = true;
        return '';
      })
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
      .replace(/\n{2,}/g, '\n')
      .replace(/([^.!?:;,\n])\n/g, '$1. ')
      .replace(/\n/g, ' ')
      .replace(/\s+([.,;:!?])/g, '$1')
      .replace(/\.(\s*\.)+/g, '.')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (text.length > limit) {
      cut = true;
      var clipped = text.slice(0, limit);
      var end = Math.max(clipped.lastIndexOf('. '), clipped.lastIndexOf('? '), clipped.lastIndexOf('! '));
      text = end > limit * 0.5 ? clipped.slice(0, end + 1) : clipped.replace(/\s+\S*$/, '') + '\u2026';
    }
    return { text: text, cut: cut };
  }

  /**
   * #1168: `setting` is the host's `voice.readAloud` ('all' | 'answer' | 'off').
   * The speaker chip's choice (`on` / `off`, with the setting it was made
   * under unless that was 'all') wins until the setting changes.
   */
  function readAloudOn(scope, setting) {
    var stored = '';
    try { stored = String(scope.localStorage?.getItem(READ_ALOUD_KEY) || ''); } catch (error) { /* private mode */ }
    var choice = stored.split(':');
    if ((choice[1] || 'all') === setting && (choice[0] === 'on' || choice[0] === 'off')) { return choice[0] === 'on'; }
    return setting !== 'off';
  }

  var SPANISH_HINTS = /[ñ¿¡áéíóú]|\b(el|la|los|las|que|de|del|en|un|una|es|por|para|con|ya|he|está|también|archivo|porque|tiene|hay|pero|más|como|este|esta|son|lo|se|no)\b/gi;
  var ENGLISH_HINTS = /\b(the|and|is|are|of|to|in|it|this|that|with|for|have|has|i've|file|done)\b/gi;

  /** 'es' or 'en': the language the answer is written in, by its common words (the chat may answer in either). */
  function answerLanguage(text, fallback) {
    var source = String(text || '');
    var spanish = (source.match(SPANISH_HINTS) || []).length;
    var english = (source.match(ENGLISH_HINTS) || []).length;
    if (spanish === english) { return fallback === 'es' ? 'es' : 'en'; }
    return spanish > english ? 'es' : 'en';
  }

  /** Sentences grouped up to ~200 characters: long utterances are cut short by some engines. */
  function speechChunks(text, size) {
    var limit = size || 200;
    var parts = String(text || '').match(/[^.!?…]+[.!?…]*\s*/g) || [];
    var chunks = [];
    var current = '';
    parts.forEach(function (part) {
      if (current && (current + part).length > limit) { chunks.push(current.trim()); current = ''; }
      current += part;
    });
    if (current.trim()) { chunks.push(current.trim()); }
    return chunks;
  }

  var VOICE_STATUS_TIMEOUT_MS = 8000;
  var VOICE_SPEAK_TIMEOUT_MS = 60000;
  var voiceSequence = 0;
  function voiceRequestId() { return 'vt-' + (++voiceSequence) + '-' + Date.now().toString(36); }

  function voicePayload(message) {
    return message?.payload && typeof message.payload === 'object' ? message.payload : (message || {});
  }

  /** { status(), download(onStatus), speak({ text, lang }) → { ok, sampleRate, pcm } } over the test hook or the room, or null. */
  function voiceTransport(scope) {
    var hook = scope.CodeXRVoiceOutputHost;
    if (hook && typeof hook.status === 'function' && typeof hook.speak === 'function') {
      return {
        status: function () { return Promise.resolve(hook.status()); },
        download: function (onStatus) { return Promise.resolve(hook.download(onStatus)); },
        speak: function (request) { return Promise.resolve(hook.speak(request)); }
      };
    }
    var client = scope.CodeXRCollaborationRuntime?.getClient?.(scope);
    if (typeof client?.sendMessage !== 'function' || typeof client?.onMessage !== 'function') { return null; }

    function statusRequest(action, onStatus, timeoutMs) {
      return new Promise(function (resolve) {
        var requestId = voiceRequestId();
        var timer = null;
        var off = client.onMessage('voice-tts-status', function (message) {
          var payload = voicePayload(message);
          if (payload.requestId !== requestId) { return; }
          if (payload.state === 'downloading' && action === 'download') { onStatus?.(payload); return; }
          off();
          if (timer) { scope.clearTimeout(timer); }
          resolve(payload);
        });
        if (timeoutMs) { timer = scope.setTimeout(function () { off(); resolve({ state: 'no-connection' }); }, timeoutMs); }
        if (client.sendMessage('voice-tts', { requestId: requestId, action: action }) === false) { off(); resolve({ state: 'no-connection' }); }
      });
    }

    return {
      status: function () { return statusRequest('status', null, VOICE_STATUS_TIMEOUT_MS); },
      download: function (onStatus) { return statusRequest('download', onStatus, 0); },
      speak: function (request) {
        return new Promise(function (resolve) {
          var requestId = voiceRequestId();
          var pieces = [];
          var off = client.onMessage('voice-tts-audio', function (message) {
            var payload = voicePayload(message);
            if (payload.requestId !== requestId) { return; }
            if (!payload.ok) { finish(payload); return; }
            pieces[payload.index] = String(payload.pcm || '');
            var complete = pieces.length === payload.total && pieces.every(function (piece) { return typeof piece === 'string'; });
            if (complete) { finish({ ok: true, sampleRate: payload.sampleRate, pcm: pieces }); }
          });
          var timer = scope.setTimeout(function () { finish({ ok: false, reason: 'timeout' }); }, VOICE_SPEAK_TIMEOUT_MS);
          function finish(result) { off(); scope.clearTimeout(timer); resolve(result); }
          if (client.sendMessage('voice-tts', { requestId: requestId, action: 'speak', text: request.text, lang: request.lang }) === false) { finish({ ok: false, reason: 'no-connection' }); }
        });
      }
    };
  }

  /** 16-bit little-endian PCM (base64, one string or several pieces) as float samples. */
  function decodeVoicePcm(scope, pcm) {
    var pieces = Array.isArray(pcm) ? pcm : [pcm];
    var bytes = [];
    var length = 0;
    pieces.forEach(function (piece) {
      var binary = scope.atob ? scope.atob(String(piece || '')) : '';
      var view = new Uint8Array(binary.length);
      for (var index = 0; index < binary.length; index++) { view[index] = binary.charCodeAt(index); }
      bytes.push(view);
      length += view.length;
    });
    var samples = new Float32Array(Math.floor(length / 2));
    var at = 0;
    var carry = null;
    bytes.forEach(function (view) {
      for (var index = 0; index < view.length; index++) {
        if (carry === null) { carry = view[index]; continue; }
        var value = carry | (view[index] << 8);
        samples[at++] = (value >= 0x8000 ? value - 0x10000 : value) / 32768;
        carry = null;
      }
    });
    return samples;
  }

  /**
   * { speak(text, lang, options) → Promise<{ spoken, reason?, lang }>, stop(),
   * prime(), enabled(), setEnabled(on), status() → Promise<status>,
   * download(onStatus) → Promise<status>, ready() }. `reason`: off | empty |
   * no-voice (Code-XR's voice is not downloaded) | no-connection | no-audio.
   * `handlers.onError(code)` hears a sentence that could not be said once
   * reading had started.
   */
  function createAgentSpeaker(scope, handlers) {
    function setting() { return handlers?.setting?.() || 'all'; }
    // firstStart: when the first queued sentence starts sounding (getPresence's 'speaking' begins there, not at the request).
    var state = { voice: null, context: null, analyser: null, samples: null, playhead: 0, firstStart: 0, wallEnd: 0, sources: [], generation: 0, chain: Promise.resolve() };

    function audioContext() {
      if (state.context) { return state.context; }
      var Context = scope.AudioContext || scope.webkitAudioContext;
      if (!Context) { return null; }
      try { state.context = new Context(); } catch (error) { state.context = null; }
      // The loudness of what is sounding, for an avatar's mouth (getPresence); without it the sources go straight out.
      if (state.context && typeof state.context.createAnalyser === 'function') {
        try {
          state.analyser = state.context.createAnalyser();
          state.analyser.fftSize = 512;
          state.analyser.connect(state.context.destination);
          state.samples = new Float32Array(state.analyser.fftSize);
        } catch (error) { state.analyser = null; }
      }
      return state.context;
    }

    /** True while a sentence is really sounding (from the first start to the last end). */
    function sounding() {
      var context = state.context;
      if (!context || !state.sources.length) { return false; }
      var now = context.currentTime;
      return now >= state.firstStart && now < state.playhead;
    }

    /** 0..1, the RMS of what is sounding now (scaled so speech reaches the top); 0 when silent. Allocates nothing. */
    function level() {
      if (!state.analyser || !sounding()) { return 0; }
      var data = state.samples;
      state.analyser.getFloatTimeDomainData(data);
      var sum = 0;
      for (var index = 0; index < data.length; index++) { sum += data[index] * data[index]; }
      var rms = Math.sqrt(sum / data.length);
      return rms * 4 > 1 ? 1 : rms * 4;
    }

    function play(samples, sampleRate) {
      var context = audioContext();
      if (!context || !samples.length) { return false; }
      if (context.state === 'suspended' && typeof context.resume === 'function') { context.resume().catch(function () { /* no gesture yet */ }); }
      var buffer = context.createBuffer(1, samples.length, sampleRate);
      buffer.getChannelData(0).set(samples);
      var source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(state.analyser || context.destination);
      var startAt = Math.max(context.currentTime + 0.05, state.playhead);
      source.start(startAt);
      if (!state.sources.length) { state.firstStart = startAt; }
      state.playhead = startAt + buffer.duration;
      // The same end by the wall clock: an audio clock that stops (a suspended or interrupted context, a tab put away) must not hold reading forever.
      state.wallEnd = Date.now() + (state.playhead - context.currentTime) * 1000;
      state.sources.push(source);
      source.onended = function () { state.sources = state.sources.filter(function (entry) { return entry !== source; }); };
      return true;
    }

    /**
     * Calls `then` once what is scheduled has played, or at once when reading was stopped since `generation`.
     * #1178: by the audio clock, or by the wall clock with a margin when the audio clock does not move.
     */
    var SILENT_MARGIN_MS = 1500;
    function untilSilent(generation, then) {
      var context = state.context;
      var playing = context && context.state !== 'closed' && context.currentTime < state.playhead;
      if (generation !== state.generation || !playing || Date.now() > state.wallEnd + SILENT_MARGIN_MS) { then(); return; }
      var wait = Math.min(250, Math.max(20, (state.playhead - context.currentTime) * 1000));
      scope.setTimeout(function () { untilSilent(generation, then); }, wait);
    }

    function status() {
      var transport = voiceTransport(scope);
      if (!transport) { state.voice = { state: 'no-connection' }; return Promise.resolve(state.voice); }
      return transport.status().then(function (result) { state.voice = result || { state: 'failed' }; return state.voice; }, function () { state.voice = { state: 'failed' }; return state.voice; });
    }

    return {
      enabled: function () { return readAloudOn(scope, setting()); },
      setEnabled: function (on) {
        try { scope.localStorage?.setItem(READ_ALOUD_KEY, (on ? 'on' : 'off') + (setting() === 'all' ? '' : ':' + setting())); } catch (error) { /* private mode: this page only */ }
        if (!on) { this.stop(); }
      },
      status: status,
      /** The last status the server gave for Code-XR's voice (null before the first). */
      voice: function () { return state.voice; },
      ready: function () { return state.voice?.state === 'ready'; },
      download: function (onStatus) {
        var transport = voiceTransport(scope);
        if (!transport) { return Promise.resolve({ state: 'no-connection' }); }
        return transport.download(onStatus).then(function (result) { state.voice = result || { state: 'failed' }; return state.voice; });
      },
      /** Called from a click or a key press: lets the page play sound later (browsers start audio suspended). */
      prime: function () {
        var context = audioContext();
        if (context && context.state === 'suspended' && typeof context.resume === 'function') { context.resume().catch(function () { /* still no gesture */ }); }
      },
      speak: function (text, lang, options) {
        var language = answerLanguage(text, lang);
        // #1175 follow-up: `options.onDone()` once the whole text has been heard (or reading stopped or failed).
        var doneCalled = false;
        function done() { if (!doneCalled) { doneCalled = true; options?.onDone?.(); } }
        function refuse(reason) { done(); return Promise.resolve({ spoken: false, reason: reason, lang: language }); }
        if (!readAloudOn(scope, setting())) { return refuse('off'); }
        if (!text) { return refuse('empty'); }
        var transport = voiceTransport(scope);
        if (!transport) { return refuse('no-connection'); }
        if (!options?.queue) { this.stop(); }
        var generation = state.generation;
        var chunks = speechChunks(text);
        var reported = false;
        function fail(code) {
          if (reported || generation !== state.generation) { return; }
          reported = true;
          handlers?.onError?.(code);
        }
        // Each sentence is asked for after the one before, so they play in order with no gap to wait for the next.
        var first = null;
        chunks.forEach(function (chunk, position) {
          var said = state.chain.then(function () {
            if (generation !== state.generation) { return null; }
            return transport.speak({ text: chunk, lang: language }).then(function (result) {
              if (generation !== state.generation) { return null; }
              if (!result?.ok) {
                if (result?.reason === 'model-missing') { state.voice = { state: 'absent' }; }
                var failure = { spoken: false, reason: result?.reason === 'model-missing' ? 'no-voice' : (result?.reason || 'failed') };
                if (typeof result?.detail === 'string' && result.detail) { failure.detail = result.detail.slice(0, 200); }
                return failure;
              }
              return play(decodeVoicePcm(scope, result.pcm), Number(result.sampleRate) || 22050) ? { spoken: true } : { spoken: false, reason: 'no-audio' };
            }, function () { return { spoken: false, reason: 'failed' }; });
          });
          // The first sentence's outcome is the call's result; a later one that fails is reported on its own.
          state.chain = said.then(function (outcome) { if (position > 0 && outcome && !outcome.spoken) { fail(outcome.reason); } }, function () { /* next sentence */ });
          if (!first) { first = said; }
        });
        // Done when the last sentence has been asked for and the audio scheduled so far has played.
        state.chain.then(function () { untilSilent(generation, done); });
        return (first || Promise.resolve(null)).then(function (outcome) {
          if (!outcome) { return { spoken: false, reason: 'off', lang: language }; }
          return Object.assign({ lang: language }, outcome);
        });
      },
      stop: function () {
        state.generation += 1;
        state.chain = Promise.resolve();
        state.sources.forEach(function (source) { try { source.stop(); } catch (error) { /* already ended */ } });
        state.sources = [];
        state.playhead = 0;
        state.wallEnd = 0;
      },
      sounding: sounding,
      level: level
    };
  }
