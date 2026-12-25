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
  // because the person spoke; the button under the shared screen turns it off
  // (localStorage `codexr:voice:read-aloud`). A test or an embedder may set
  // window.CodeXRVoiceOutputHost = { status(), download(onStatus), speak({ text, lang }) }.
  //
  // #1191 (Adrián, 23-dic): everybody in the room hears it. Each sentence
  // carries a `stream`, and the server sends its audio to the others too (`agent-voice-heard`), played by `hear` below. That button
  // is then each person's own ear: it turns the volume down on that page and
  // stops nothing for the others. A reading cut short is cut for everybody
  // (`hush`).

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
    // Inside a list four spaces are a point of a point, and only more than that is code (#1400).
    var inList = false;
    source.split('\n').forEach(function (line) {
      var trimmed = line.trim();
      if (/^ {0,3}\S/.test(line)) { inList = /^([-*+]|\d+[.)])\s/.test(trimmed); }
      var isIndentedCode = inList ? /^( {8}|\t\t)(?!\s*([-*+]|\d+[.)])\s)\s*\S/.test(line) : /^( {4}|\t)\S/.test(line);
      // Tables, rules, indented code, prompts and diff lines are not prose.
      if (/^\|/.test(trimmed) || /^([-*_])\1{2,}$/.test(trimmed) || isIndentedCode || /^(\$|>>>|PS>|[+-]{1}\s*[{}();=]|@@)/.test(trimmed)) {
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
   * The sound button's choice (`on` / `off`, with the setting it was made
   * under unless that was 'all') wins until the setting changes. A guest chose
   * no setting: theirs always counts (#1471).
   */
  function readAloudOn(scope, setting, guest) {
    var stored = '';
    try { stored = String(scope.localStorage?.getItem(READ_ALOUD_KEY) || ''); } catch (error) { /* private mode */ }
    var choice = stored.split(':');
    if (guest) { return setting !== 'off' && choice[0] !== 'off'; }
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

  /** A sentence that is too long, at its last comma, colon or space before the limit. */
  function sentencePieces(sentence, limit) {
    var pieces = [];
    var rest = sentence;
    while (rest.trim().length > limit) {
      var head = rest.slice(0, limit);
      var at = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(': ')) + 1 || head.lastIndexOf(' ') || limit;
      if (at < 0) { at = limit; }
      pieces.push(rest.slice(0, at));
      rest = rest.slice(at);
    }
    return pieces.concat(rest);
  }

  /** Sentences grouped up to ~200 characters: long utterances are cut short by some engines. A dot inside a name ends none. */
  function speechChunks(text, size) {
    var limit = size || 200;
    var sentences = String(text || '').match(/\S[\s\S]*?(?:[.!?…]+["'»”)\]]*(?=\s|$)|$)\s*/g) || [];
    var parts = sentences.flatMap(function (sentence) { return sentencePieces(sentence, limit); });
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
  // Which page of this browser is reading aloud: its other tabs, on the same loudspeakers, stay silent.
  var READING_HERE_KEY = 'codexr:voice:reading-here';
  var voicePage = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  // How long a page may take to be allowed sound before a sentence of the room is given up.
  var UNLOCK_MS = 600;
  // #1200: which page of this browser plays a greeting, that comes from the server and not from one of them.
  var GREETING_HERE_KEY = 'codexr:voice:greeting-here';
  var HUSHED_KEPT = 50;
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
        speak: function (request) { return Promise.resolve(hook.speak(request)); },
        hush: function (stream) { hook.hush?.(stream); }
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
          var body = { requestId: requestId, action: 'speak', text: request.text, lang: request.lang, stream: request.stream };
          if (client.sendMessage('voice-tts', body) === false) { finish({ ok: false, reason: 'no-connection' }); }
        });
      },
      hush: function (stream) { client.sendMessage('voice-tts', { requestId: voiceRequestId(), action: 'hush', stream: stream }); }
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
   * reading had started. #1191: `handlers.others()` says whether anybody else
   * is in the room, `handlers.onBlocked(blocked)` that the browser gives this
   * page no sound yet; `reads()` is whether a sentence is worth saying (for
   * this person or for the others), `hear(payload)` and `hushed(stream)` take
   * what the room sends.
   */
  function createAgentSpeaker(scope, handlers) {
    function setting() { return handlers?.setting?.() || 'all'; }
    // firstStart: when the first queued sentence starts sounding (getPresence's 'speaking' begins there, not at the request).
    var state = { voice: null, context: null, analyser: null, samples: null, playhead: 0, firstStart: 0, wallEnd: 0, sources: [], generation: 0, chain: Promise.resolve(),
      // #1191: the volume of this page; the stream being read to the room; and what arrives from another page.
      volume: null, stream: null, unfinished: false, pieces: [], heardChain: Promise.resolve(), hushed: [], echo: false, blocked: false,
      // #1200: the last greeting ({ stream, here }), and whether this page has something to say as soon as it has sound.
      greeting: null, asked: false };

    function audioContext() {
      if (state.context) { return state.context; }
      var Context = scope.AudioContext || scope.webkitAudioContext;
      if (!Context) { return null; }
      try { state.context = new Context(); } catch (error) { state.context = null; }
      // #1191: muting is this page's volume, so the mouth still moves and unmuting is heard at once.
      if (state.context && typeof state.context.createGain === 'function') {
        state.volume = state.context.createGain();
        state.volume.connect(state.context.destination);
        applyVolume();
      }
      // The loudness of what is sounding, for an avatar's mouth (getPresence); without it the sources go straight out.
      if (state.context && typeof state.context.createAnalyser === 'function') {
        try {
          state.analyser = state.context.createAnalyser();
          state.analyser.fftSize = 512;
          state.analyser.connect(state.volume || state.context.destination);
          state.samples = new Float32Array(state.analyser.fftSize);
        } catch (error) { state.analyser = null; }
      }
      return state.context;
    }

    /** Others are here and the host lets the chat be read: a sentence is said for them even when this person muted it. */
    function shares() { return setting() !== 'off' && !!handlers?.others?.(); }
    function hearsIt() { return readAloudOn(scope, setting(), !!handlers?.guest?.()); }
    function reads() { return hearsIt() || shares(); }

    function applyVolume() {
      if (state.volume) { state.volume.gain.value = hearsIt() && !state.echo ? 1 : 0; }
    }

    /** The page's sound is on: true, or false when the browser still wants a click first. */
    function unlocked() {
      var context = audioContext();
      if (!context) { return Promise.resolve(false); }
      if (!soundTaken(context)) { return Promise.resolve(true); }
      return new Promise(function (resolve) {
        var timer = scope.setTimeout(function () { resolve(!soundTaken(context)); }, UNLOCK_MS);
        // Some browsers settle this only once there is a click.
        context.resume().then(function () { scope.clearTimeout(timer); setBlocked(false); resolve(true); }, function () { /* the timer answers */ });
      });
    }

    function setBlocked(blocked) {
      if (state.blocked === blocked) { return; }
      state.blocked = blocked;
      handlers?.onBlocked?.(blocked);
    }

    /** The stream of this reading, for whoever else is in the room: this page and its turn. */
    function openStream() {
      state.stream = voicePage + '-' + state.generation;
      try { scope.localStorage?.setItem(READING_HERE_KEY, state.stream); } catch (error) { /* private mode */ }
      return state.stream;
    }

    function readByThisBrowser(stream) {
      try { return scope.localStorage?.getItem(READING_HERE_KEY) === stream; } catch (error) { return false; }
    }

    /**
     * #1200: whether a greeting sounds on this page. Not while its microphone is open (it would be taken down as the
     * person's words), nor twice in one browser: the first of its tabs to get it plays it.
     */
    function greetsHere(stream) {
      if (state.greeting?.stream === stream) { return state.greeting.here; }
      var here = !handlers?.listening?.() && !(state.echo && state.sources.length);
      if (here) {
        try {
          here = scope.localStorage?.getItem(GREETING_HERE_KEY) !== stream;
          scope.localStorage?.setItem(GREETING_HERE_KEY, stream);
        } catch (error) { /* private mode */ }
      }
      state.greeting = { stream: stream, here: here };
      return here;
    }

    /**
     * #1200: whether something said now would be heard, or is not going to be anyway (muted, no voice on this computer).
     * A browser that keeps a new page silent gives sound with the person's first click, key or touch, whatever it is for:
     * until then this is false, and nothing asks for it on the screen.
     */
    function canSound() {
      if (!hearsIt() || (state.voice && state.voice.state !== 'ready' && state.voice.state !== 'no-connection')) { return true; }
      var context = audioContext();
      if (!soundTaken(context)) { return true; }
      if (!state.asked) { state.asked = true; unlocked(); }
      return false;
    }

    /** #1191: one piece of a sentence that another page has read to the room; played after what is already sounding. */
    function hear(payload) {
      var stream = String(payload?.stream || '');
      if (!stream || state.hushed.includes(stream)) { return; }
      var pcm = String(payload.pcm || '');
      var rate = Number(payload.sampleRate) || 22050;
      state.heardChain = state.heardChain.then(unlocked).then(function (sound) {
        var greeting = stream.startsWith('greeting-');
        // #1200: a greeting to somebody else is not worth asking for a click.
        if (sound || !greeting) { setBlocked(!sound); }
        if (!sound || state.hushed.includes(stream)) { return; }
        if (greeting && !greetsHere(stream)) { return; }
        state.echo = readByThisBrowser(stream);
        applyVolume();
        play(decodeVoicePcm(scope, pcm), rate, stream);
      }).catch(function () { /* the next piece */ });
    }

    /** The reading of `stream` was cut short: silent here too. */
    function hushed(stream) {
      state.hushed.push(stream);
      if (state.hushed.length > HUSHED_KEPT) { state.hushed.shift(); }
      var cut = state.sources.filter(function (source) { return source.codexrStream === stream; });
      cut.forEach(silence);
      if (cut.length) {
        state.sources = state.sources.filter(function (source) { return !cut.includes(source); });
        if (!state.sources.length) { state.playhead = 0; state.wallEnd = 0; }
      }
    }

    function silence(source) { try { source.stop(); } catch (error) { /* already ended */ } }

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

    function play(samples, sampleRate, stream) {
      var context = audioContext();
      if (!context || !samples.length) { return false; }
      if (soundTaken(context)) { context.resume().catch(function () { /* no gesture yet */ }); }
      var buffer = context.createBuffer(1, samples.length, sampleRate);
      buffer.getChannelData(0).set(samples);
      var source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(state.analyser || state.volume || context.destination);
      source.codexrStream = stream || '';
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
      enabled: hearsIt,
      reads: reads,
      hear: hear,
      hushed: hushed,
      canSound: canSound,
      blocked: function () { return state.blocked; },
      /** Something is waiting for this page's sound: the next click, key or touch gives it. */
      waiting: function () { return state.blocked || state.asked; },
      setEnabled: function (on) {
        try { scope.localStorage?.setItem(READ_ALOUD_KEY, (on ? 'on' : 'off') + (setting() === 'all' ? '' : ':' + setting())); } catch (error) { /* private mode: this page only */ }
        applyVolume();
        // Alone, there is nobody left to read to.
        if (!on && !shares() && state.unfinished) { this.stop(); }
      },
      /** The host's setting is another one: just chosen, it is what sounds on the host's own page. */
      settingChanged: function () {
        if (handlers?.guest?.()) { applyVolume(); } else { this.setEnabled(setting() !== 'off'); }
      },
      refresh: applyVolume,
      status: status,
      /** The last status the server gave for Code-XR's voice (null before the first). */
      voice: function () { return state.voice; },
      ready: function () { return state.voice?.state === 'ready'; },
      download: function (onStatus) {
        var transport = voiceTransport(scope);
        if (!transport) { return Promise.resolve({ state: 'no-connection' }); }
        return transport.download(onStatus).then(function (result) { state.voice = result || { state: 'failed' }; return state.voice; });
      },
      /** The page is shown again after something else took its sound; one that never sounded opens nothing. */
      back: function () { if (state.context) { this.prime(); } },
      /** Called from a click or a key press: lets the page play sound later (browsers start audio suspended). */
      prime: function () {
        var context = audioContext();
        if (soundTaken(context)) { context.resume().then(function () { setBlocked(false); }, function () { /* still no gesture */ }); }
      },
      speak: function (text, lang, options) {
        var language = answerLanguage(text, lang);
        // #1175 follow-up: `options.onDone()` once the whole text has been heard (or reading stopped or failed).
        var doneCalled = false;
        function done() {
          if (doneCalled) { return; }
          doneCalled = true;
          if (generation === state.generation) { state.unfinished = false; }
          options?.onDone?.();
        }
        function refuse(reason) { done(); return Promise.resolve({ spoken: false, reason: reason, lang: language }); }
        var generation = -1;
        if (!reads()) { return refuse('off'); }
        if (!text) { return refuse('empty'); }
        var transport = voiceTransport(scope);
        if (!transport) { return refuse('no-connection'); }
        if (!options?.queue) { this.stop(); }
        generation = state.generation;
        state.unfinished = true;
        state.echo = false;
        applyVolume();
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
            return transport.speak({ text: chunk, lang: language, stream: openStream() }).then(function (result) {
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
        // Cut short (not a reading that had ended): the others stop hearing it too.
        if (state.unfinished && state.stream) { voiceTransport(scope)?.hush?.(state.stream); }
        state.unfinished = false;
        state.stream = null;
        state.generation += 1;
        state.chain = Promise.resolve();
        state.sources.forEach(silence);
        state.sources = [];
        state.playhead = 0;
        state.wallEnd = 0;
      },
      sounding: sounding,
      level: level
    };
  }
