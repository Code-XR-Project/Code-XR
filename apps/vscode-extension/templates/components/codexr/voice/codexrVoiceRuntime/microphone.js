// == codexrVoiceRuntime.js | microphone (assembled per manifest.json; see COMPONENTS.md) ==
  // The microphone of this page, one for everything that listens to it: talking
  // to the room (roomVoice.js, #367), holding V to talk to the AI
  // (localSpeech.js) and saying "Code XR" (spokenPrompt.js, #1227). It opens
  // with the first that joins and closes, light and all, with the last that
  // leaves. The audio arrives in blocks of about 20 ms from an AudioWorklet,
  // which runs apart from the page: a scene that takes long to draw a frame
  // delays the voice for a moment but loses none of it.
  //
  // Each block comes with what all of them need to know: how loud it is,
  // whether somebody speaks, and whether what it hears is this page's own
  // loudspeakers.

  var MIC_BLOCK_SAMPLES = 1024;
  var MIC_PROCESSOR = 'codexr-microphone';
  var MIC_WORKLET = 'registerProcessor("' + MIC_PROCESSOR + '",class extends AudioWorkletProcessor{'
    + 'constructor(){super();this.block=new Float32Array(' + MIC_BLOCK_SAMPLES + ');this.filled=0}'
    + 'process(inputs){const input=inputs[0]&&inputs[0][0];if(!input){return true}'
    + 'this.block.set(input,this.filled);this.filled+=input.length;'
    + 'if(this.filled>=this.block.length){this.port.postMessage(this.block,[this.block.buffer]);this.block=new Float32Array(' + MIC_BLOCK_SAMPLES + ');this.filled=0}'
    + 'return true}});';

  /** A quiet room is never speech, however quiet: about -48 dB. */
  var VOICED_MIN_LEVEL = 0.004;
  var VOICED_OVER_NOISE = 2.5;

  function rmsOf(samples) {
    var sum = 0;
    for (var at = 0; at < samples.length; at++) { sum += samples[at] * samples[at]; }
    return samples.length ? Math.sqrt(sum / samples.length) : 0;
  }

  /** Whether a block holds speech: louder than the noise of the room, which it learns from the quietest moments. */
  function createVoiceDetector() {
    var noise = 0.002;
    return function (level) {
      // Down at once with any quiet block, up slowly (doubling in some three seconds): speech is full of quiet moments, a fan has none.
      noise = level < noise ? noise * 0.7 + level * 0.3 : Math.min(noise * 1.005, 0.03);
      return level > Math.max(VOICED_MIN_LEVEL, noise * VOICED_OVER_NOISE);
    };
  }

  // Two seconds of blocks, compared at any delay up to 0.6 s (what the sound takes to leave a loudspeaker and come back).
  var ECHO_BLOCKS = 94;
  var ECHO_DELAYS = 28;
  var ECHO_EVERY = 10;
  // Measured with recordings of 40 people through simulated rooms: the echo of a voice stays above 0.85 and another person's voice, at once or alone, below 0.66 (98 of 100).
  var ECHO_LIKENESS = 0.75;
  var ECHO_PLAYED_LEVEL = 0.004;

  /**
   * #1227: whether the microphone is hearing this page's own loudspeakers.
   * Browsers take the echo out of the microphone, but not all of them take out
   * what a page plays with Web Audio, so a guest's voice could come back as if
   * the host had said it. Here the loudness of what was played is laid over the
   * loudness of what is heard: an echo rises and falls with it, a person does
   * not. push(heard, played) → true while it is an echo.
   */
  function createEchoGuard() {
    var heard = [];
    var played = [];
    var count = 0;
    var echo = false;

    function likeness(delay) {
      var from = heard.length - ECHO_BLOCKS;
      var meanHeard = 0;
      var meanPlayed = 0;
      var at;
      for (at = 0; at < ECHO_BLOCKS; at++) { meanHeard += heard[from + at]; meanPlayed += played[from + at - delay]; }
      meanHeard /= ECHO_BLOCKS;
      meanPlayed /= ECHO_BLOCKS;
      var both = 0;
      var ofHeard = 0;
      var ofPlayed = 0;
      for (at = 0; at < ECHO_BLOCKS; at++) {
        var h = heard[from + at] - meanHeard;
        var p = played[from + at - delay] - meanPlayed;
        both += h * p;
        ofHeard += h * h;
        ofPlayed += p * p;
      }
      return ofHeard && ofPlayed ? both / Math.sqrt(ofHeard * ofPlayed) : 0;
    }

    var playedAgo = Infinity;

    return function (heardLevel, playedLevel) {
      heard.push(heardLevel);
      played.push(playedLevel);
      playedAgo = playedLevel > ECHO_PLAYED_LEVEL ? 0 : playedAgo + 1;
      // Nothing has sounded for as long as an echo takes: whoever speaks now is a person, answering at once.
      return check() && playedAgo <= ECHO_DELAYS;
    };

    function check() {
      if (heard.length > ECHO_BLOCKS + ECHO_DELAYS) { heard.shift(); played.shift(); }
      if (heard.length < ECHO_BLOCKS + ECHO_DELAYS || ++count % ECHO_EVERY) { return echo; }
      echo = false;
      if (Math.max.apply(null, played) > ECHO_PLAYED_LEVEL) {
        for (var delay = 0; delay <= ECHO_DELAYS && !echo; delay++) { echo = likeness(delay) > ECHO_LIKENESS; }
      }
      return echo;
    }
  }

  function canCaptureAudio(scope) {
    var Context = scope.AudioContext || scope.webkitAudioContext;
    return typeof scope.navigator?.mediaDevices?.getUserMedia === 'function' && !!Context && !!scope.AudioWorkletNode;
  }

  /** Why a microphone did not open, as the codes of ERROR_MESSAGES. */
  function microphoneFailure(error) {
    var name = String(error?.name || '');
    if (name === 'NotAllowedError' || name === 'SecurityError') { return 'not-allowed'; }
    return name === 'NotFoundError' ? 'audio-capture' : 'local-capture';
  }

  /** #1300: the browser took the sound of the page: `suspended`, or `interrupted` in Safari (a call, Siri, another app). */
  function soundTaken(context) {
    return !!context && context.state !== 'running' && context.state !== 'closed' && typeof context.resume === 'function';
  }

  /**
   * `playedLevel()` is how loud this page is sounding (0..1).
   * join(listener) → a promise of the sample rate, once it records; the listener is
   * { onBlock(samples, { level, voiced, echo }), onLost() }. Call it from a
   * click or a key: browsers keep an AudioContext made elsewhere suspended.
   */
  function createMicrophone(scope, playedLevel) {
    var listeners = [];
    var live = null;

    function close() {
      var closing = live;
      live = null;
      if (!closing) { return; }
      closing.stream?.getTracks?.().forEach(function (track) { track.stop(); });
      try { closing.context.close?.(); } catch (error) { /* closed */ }
    }

    function onBlock(opened, samples) {
      // A block can still arrive after the microphone closed.
      if (live !== opened) { return; }
      var level = rmsOf(samples);
      var info = { level: level, voiced: opened.detect(level), echo: opened.echoes(level, playedLevel()) };
      listeners.slice().forEach(function (listener) { listener.onBlock(samples, info); });
    }

    function record(opened, stream) {
      opened.stream = stream;
      if (live !== opened) {
        stream.getTracks?.().forEach(function (track) { track.stop(); });
        throw new Error('aborted');
      }
      stream.getTracks?.().forEach(function (track) {
        track.addEventListener?.('ended', function () {
          if (live !== opened) { return; }
          close();
          listeners.splice(0).forEach(function (listener) { listener.onLost?.(); });
        });
      });
      var source = opened.context.createMediaStreamSource(stream);
      var node = new scope.AudioWorkletNode(opened.context, MIC_PROCESSOR, { channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = function (event) { onBlock(opened, event.data); };
      source.connect(node);
      // Its output is silence: browsers run only what leads to the loudspeakers.
      node.connect(opened.context.destination);
      opened.node = node;
      opened.context.resume?.();
      return opened.context.sampleRate;
    }

    function open() {
      var Context = scope.AudioContext || scope.webkitAudioContext;
      var opened = { context: new Context(), stream: null, node: null, detect: createVoiceDetector(), echoes: createEchoGuard(), ready: null };
      live = opened;
      opened.context.resume?.();
      var script = scope.URL.createObjectURL(new scope.Blob([MIC_WORKLET], { type: 'text/javascript' }));
      var module = opened.context.audioWorklet.addModule(script);
      var stream = scope.navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      opened.ready = module.then(function () { return stream; }).then(function (media) { return record(opened, media); });
      opened.ready.catch(function () {
        stream.then(function (media) { media.getTracks?.().forEach(function (track) { track.stop(); }); }, function () { /* never opened */ });
        if (live === opened) { close(); listeners = []; }
      }).then(function () { scope.URL.revokeObjectURL(script); });
      return opened;
    }

    return {
      supported: canCaptureAudio(scope),
      join: function (listener) {
        if (!listeners.includes(listener)) { listeners.push(listener); }
        return (live || open()).ready;
      },
      leave: function (listener) {
        listeners = listeners.filter(function (entry) { return entry !== listener; });
        if (!listeners.length) { close(); }
      },
      /** An open microphone the browser stopped records again. */
      wake: function () { if (soundTaken(live?.context)) { Promise.resolve(live.context.resume()).catch(function () { /* the next click */ }); } },
      contextState: function () { return live?.context.state || 'closed'; }
    };
  }
