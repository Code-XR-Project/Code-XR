// == codexrVoiceRuntime.js | spokenPrompt (assembled per manifest.json; see COMPONENTS.md) ==
  // #1227: talking to the AI with no hands. While the microphone of whoever has
  // the AI's chat is open, what they say is written on their own computer, with
  // the same model as push-to-talk, only to look for "Code XR"
  // (wakePhrase.js); without it the words are forgotten. With it, what follows is
  // the prompt, until they are silent for a moment, and goes to the chat.
  //
  // Only this computer's person can call it: the host refuses to transcribe for
  // anybody else, the voices of the others never get here, and what comes back
  // through the loudspeakers is told apart from a person (createEchoGuard).
  //
  // Speech is cut at its pauses into stretches, each one transcribed by itself;
  // a prompt is one or more of them.

  /** How long a pause ends the prompt: enough to breathe or think of a word. */
  var PROMPT_SILENCE_SECONDS = 2;
  /** "Code XR" and nothing else: how long it waits for the words. */
  var PROMPT_WAIT_SECONDS = 8;
  /** The prompt never ends before its sign has been seen, even when the words were slow to be recognised. */
  var PROMPT_SEEN_SECONDS = 1;
  var STRETCH_PAUSE_SECONDS = 0.7;
  /** The host takes two minutes at most in one recording. */
  var STRETCH_MAX_SECONDS = 100;
  /** What was heard just before the voice is taken for one: the first consonant is quiet. */
  var STRETCH_LEAD_BLOCKS = 15;
  var STRETCH_START_BLOCKS = 3;
  /** Looking for the name, the text is asked for once a second, not four times: it is all the work an open microphone costs. */
  var SEARCH_PIECE_SECONDS = 1;

  /**
   * deps: microphone, transport(), lang(), ready() (there is a chat, the model is
   * here and nobody holds V), onPrompt() when "Code XR" is heard, onText(text) as the prompt
   * grows, onDone(text) ('' when nothing followed), onCancel().
   */
  function createSpokenPrompt(scope, deps) {
    var clock = 0;
    var rate = 0;
    var lead = [];
    var voicedBlocks = 0;
    var lastVoice = 0;
    // Stretches still being written, or part of the prompt, oldest first.
    var stretches = [];
    var open = null;
    var prompt = null;

    var listener = { onBlock: onBlock, onLost: stop };

    function onBlock(samples, info) {
      clock += samples.length / rate;
      // What the loudspeakers play is not the person, nor part of what they are saying.
      var voiced = info.voiced && !info.echo;
      voicedBlocks = voiced ? voicedBlocks + 1 : 0;
      if (!deps.ready()) { cancel(); lead = []; return; }
      if (voiced) { lastVoice = clock; }
      if (open && info.echo && !prompt) { dropStretch(); }
      if (open) {
        open.pending.push(samples);
        if (clock - lastVoice > STRETCH_PAUSE_SECONDS || clock - open.startedAt > STRETCH_MAX_SECONDS) { closeStretch(); } else { sendWhenDue(); }
      } else {
        lead.push(samples);
        if (lead.length > STRETCH_LEAD_BLOCKS) { lead.shift(); }
        if (voicedBlocks >= STRETCH_START_BLOCKS) { openStretch(); }
      }
      if (prompt) { endWhenSilent(); }
    }

    function openStretch() {
      var transport = deps.transport();
      if (!transport) { return; }
      var stretch = { text: '', done: false, called: 0, startedAt: clock, pending: lead, resampler: createResampler(rate, LOCAL_SAMPLE_RATE), stream: null };
      stretch.stream = createSpeechStream(scope, transport, deps.lang(), function (text) { hear(stretch, text); });
      lead = [];
      stretches.push(stretch);
      open = stretch;
    }

    /** It was the voice of somebody else coming back: nobody called the AI in it. */
    function dropStretch() {
      open.stream.drop();
      stretches.splice(stretches.indexOf(open), 1);
      open = null;
    }

    function sendWhenDue() {
      var seconds = open.pending.length * open.pending[0].length / rate;
      if (seconds >= (prompt ? LOCAL_PIECE_SECONDS : SEARCH_PIECE_SECONDS)) {
        open.stream.send(open.resampler.push(joinSamples(open.pending.splice(0)), false));
      }
    }

    function closeStretch() {
      var stretch = open;
      open = null;
      stretch.stream.finish(stretch.resampler.push(joinSamples(stretch.pending), true)).then(function (answer) {
        if (!stretches.includes(stretch)) { return; }
        stretch.done = true;
        hear(stretch, answer?.ok ? String(answer.text || '').trim() : stretch.text);
        // Nobody called the AI in it: its words are forgotten.
        if (!prompt) { while (stretches[0]?.done) { stretches.shift(); } }
      });
    }

    function hear(stretch, text) {
      if (!stretches.includes(stretch)) { return; }
      stretch.text = text;
      // The words before the prompt are counted again as the text gets better: "Code equis erre" becomes "Code XR".
      if (!prompt || stretch.called) { stretch.called = findWakePhrase(text) || stretch.called; }
      if (!prompt && stretch.called) {
        stretches = stretches.slice(stretches.indexOf(stretch));
        prompt = { heardAt: clock };
        deps.onPrompt();
      }
      if (prompt) { deps.onText(promptText()); }
    }

    function promptText() {
      return stretches.map(function (stretch) { return textAfterWords(stretch.text, stretch.called); }).filter(Boolean).join(' ');
    }

    function endWhenSilent() {
      if (open || stretches.some(function (stretch) { return !stretch.done; })) { return; }
      var text = promptText();
      var silentFrom = text ? Math.max(lastVoice, prompt.heardAt + PROMPT_SEEN_SECONDS - PROMPT_SILENCE_SECONDS) : prompt.heardAt;
      if (clock - silentFrom < (text ? PROMPT_SILENCE_SECONDS : PROMPT_WAIT_SECONDS)) { return; }
      forget();
      deps.onDone(text);
    }

    function forget() {
      stretches.forEach(function (stretch) { stretch.stream.drop(); });
      stretches = [];
      open = null;
      prompt = null;
    }

    /** The prompt in progress is dropped and nothing is sent. */
    function cancel() {
      var was = !!prompt;
      forget();
      if (was) { deps.onCancel(); }
      return was;
    }

    function stop() {
      deps.microphone.leave(listener);
      cancel();
    }

    return {
      start: function () { return deps.microphone.join(listener).then(function (sampleRate) { rate = sampleRate; }, function () { /* the room's voice says why */ }); },
      stop: stop,
      cancel: cancel,
      prompting: function () { return !!prompt; }
    };
  }
