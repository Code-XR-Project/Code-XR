// == codexrVoiceRuntime.js | sameRoom (assembled per manifest.json; see COMPONENTS.md) ==
  // #1248: two devices of the session in one real room: what is said to one sounds in
  // the loudspeakers of the other, comes back into the microphone and goes out
  // again, a little louder each time, until it howls. No browser cancels it,
  // because each one knows only what its own page plays, and muting the other
  // device closes its microphone, not its loudspeakers.
  //
  // So whoever speaks looks for their own voice coming back. Once found, that
  // device and this one stop sounding in each other: in one room people hear
  // each other without Code-XR. Pure: no I/O.

  var RETURN_RATE = 8000;
  /** The last two seconds of the microphone; its newest part is looked for in the rest. A power of two. */
  var RETURN_HISTORY = 16384;
  var RETURN_RECENT = 6144;
  /** Looked for four times a second, while somebody speaks. */
  var RETURN_EVERY = 2000;
  /** What a voice takes to travel to another page and back, in samples: less is the room itself. */
  var RETURN_DELAYS = [0.12 * RETURN_RATE, 1.2 * RETURN_RATE];
  /** The band of a voice that any loudspeaker and microphone keep, as positions in the spectrum. */
  var RETURN_BAND = [Math.round(250 * RETURN_HISTORY / RETURN_RATE), Math.round(3600 * RETURN_HISTORY / RETURN_RATE)];
  /** Levels the spectrum, so a returning voice is one sharp peak and a repeated vowel is not. */
  var RETURN_LEVELLING = 0.7;
  var RETURN_MEMORY = 0.8;
  // How far the peak stands over chance. Measured with recordings of 60 people, alone and over somebody else: see docs/voice/room-voice.md.
  // It has to stay there: a word that repeats itself passes, a voice that returns does not.
  var RETURN_PEAK = 9;
  var RETURN_TIMES = 2;
  /** The same delay, to 5 ms. */
  var RETURN_SAME = 40;

  var RETURN_TURNS = { cos: new Float64Array(RETURN_HISTORY / 2), sin: new Float64Array(RETURN_HISTORY / 2) };
  for (var turn = 0; turn < RETURN_HISTORY / 2; turn++) {
    RETURN_TURNS.cos[turn] = Math.cos(2 * Math.PI * turn / RETURN_HISTORY);
    RETURN_TURNS.sin[turn] = -Math.sin(2 * Math.PI * turn / RETURN_HISTORY);
  }

  /** The Fourier transform, in place, of RETURN_HISTORY numbers. */
  function fourier(re, im) {
    var size = re.length;
    for (var from = 1, to = 0; from < size; from++) {
      var bit = size >> 1;
      for (; to & bit; bit >>= 1) { to ^= bit; }
      to ^= bit;
      if (from < to) {
        var held = re[from]; re[from] = re[to]; re[to] = held;
        held = im[from]; im[from] = im[to]; im[to] = held;
      }
    }
    var cos = RETURN_TURNS.cos;
    var sin = RETURN_TURNS.sin;
    for (var span = 2; span <= size; span <<= 1) {
      var half = span >> 1;
      var skip = size / span;
      for (var start = 0; start < size; start += span) {
        for (var turn = 0; turn < half; turn++) {
          var a = start + turn;
          var b = a + half;
          var real = re[b] * cos[turn * skip] - im[b] * sin[turn * skip];
          var imaginary = re[b] * sin[turn * skip] + im[b] * cos[turn * skip];
          re[b] = re[a] - real; im[b] = im[a] - imaginary;
          re[a] += real; im[a] += imaginary;
        }
      }
    }
  }

  /** push(samples at 8 kHz, voiced) → whether what is said now was already said a moment ago: this voice, back from another loudspeaker. */
  function createReturnFinder() {
    var history = new Float32Array(RETURN_HISTORY);
    var kept = { re: new Float64Array(RETURN_BAND[1]), im: new Float64Array(RETURN_BAND[1]) };
    var pending = 0;
    var spoken = false;
    var delay = 0;
    var times = 0;

    /** Adds how the newest part resembles the rest, frequency by frequency, to what the last moments said. */
    function compare() {
      var re = Float64Array.from(history);
      var im = new Float64Array(RETURN_HISTORY);
      var recent = RETURN_HISTORY - RETURN_RECENT;
      for (var at = recent; at < RETURN_HISTORY; at++) {
        im[at] = re[at] * (0.5 - 0.5 * Math.cos(2 * Math.PI * (at - recent) / RETURN_RECENT));
      }
      // Both are real, so one transform does for the two.
      fourier(re, im);
      var now = { re: new Float64Array(RETURN_BAND[1]), im: new Float64Array(RETURN_BAND[1]) };
      var total = 1e-12;
      for (var low = RETURN_BAND[0]; low < RETURN_BAND[1]; low++) {
        var high = RETURN_HISTORY - low;
        var allRe = (re[low] + re[high]) / 2;
        var allIm = (im[low] - im[high]) / 2;
        var newRe = (im[low] + im[high]) / 2;
        var newIm = (re[high] - re[low]) / 2;
        var real = newRe * allRe + newIm * allIm;
        var imaginary = newIm * allRe - newRe * allIm;
        var levelling = Math.pow(real * real + imaginary * imaginary, RETURN_LEVELLING / 2) + 1e-9;
        now.re[low] = real / levelling;
        now.im[low] = imaginary / levelling;
        total += now.re[low] * now.re[low] + now.im[low] * now.im[low];
      }
      var scale = 1 / Math.sqrt(total);
      for (low = RETURN_BAND[0]; low < RETURN_BAND[1]; low++) {
        kept.re[low] = kept.re[low] * RETURN_MEMORY + now.re[low] * scale;
        kept.im[low] = kept.im[low] * RETURN_MEMORY + now.im[low] * scale;
      }
    }

    /** The best delay, and how far it stands over what chance gives: the strength of the whole, spread evenly. */
    function peak() {
      var re = new Float64Array(RETURN_HISTORY);
      var im = new Float64Array(RETURN_HISTORY);
      var strength = 1e-12;
      for (var low = RETURN_BAND[0]; low < RETURN_BAND[1]; low++) {
        re[low] = re[RETURN_HISTORY - low] = kept.re[low];
        im[low] = kept.im[low];
        im[RETURN_HISTORY - low] = -kept.im[low];
        strength += 2 * (kept.re[low] * kept.re[low] + kept.im[low] * kept.im[low]);
      }
      fourier(re, im);
      var best = { delay: 0, height: 0 };
      for (var at = RETURN_DELAYS[0]; at < RETURN_DELAYS[1]; at++) {
        var height = Math.abs(re[RETURN_HISTORY - at]) / Math.sqrt(strength);
        if (height > best.height) { best = { delay: at, height: height }; }
      }
      return best;
    }

    return {
      push: function (samples, voiced) {
        history.copyWithin(0, samples.length);
        history.set(samples, RETURN_HISTORY - samples.length);
        pending += samples.length;
        spoken = spoken || voiced;
        if (pending < RETURN_EVERY) { return false; }
        pending = 0;
        if (!spoken) { return false; }
        spoken = false;
        compare();
        var best = peak();
        if (best.height < RETURN_PEAK) { times = 0; return false; }
        times = Math.abs(best.delay - delay) <= RETURN_SAME ? times + 1 : 1;
        delay = best.delay;
        return times >= RETURN_TIMES;
      },
      reset: function () { times = 0; [history, kept.re, kept.im].forEach(function (values) { values.fill(0); }); }
    };
  }

  // In samples of the microphone, which is the clock here.
  /** What was already on its way still sounds for this long. */
  var APART_SETTLE = 1.2 * RETURN_RATE;
  /** With this much said and nothing back, there is no loudspeaker near. */
  var APART_VOICE = 2.5 * RETURN_RATE;
  /** The least said to believe that a voice stopped coming back: in silence nothing does. */
  var APART_SOME = 0.5 * RETURN_RATE;
  var APART_WAIT = 8 * RETURN_RATE;
  /** It was not a device of the session (music that repeats itself): not looked for again in this time. */
  var APART_CALM = 60 * RETURN_RATE;
  /** Whoever was in the same room may have left it: with the microphone opened after this long, it is looked for again. */
  var APART_FORGET_MS = 10 * 60 * 1000;

  /**
   * Which devices are in this real room. At the first return everybody is put
   * apart, so the howl never grows; that the voice then stops coming back proves
   * that it was one of them, and with several, each sounds again in turn until
   * the one that brings it back is found.
   *
   * deps: others() → the ids of who may be sounding, setApart(ids) as it
   * changes, onFound(id), now().
   */
  function createSameRoom(deps) {
    var finder = createReturnFinder();
    var found = [];
    var foundAt = 0;
    var trial = null;
    var calm = 0;

    /** `sounding`: which of the suspects sounds again; before the first, nobody does. */
    function step(sounding) {
      Object.assign(trial, { sounding: sounding, waited: 0, voiced: 0 });
      finder.reset();
      deps.setApart(found.concat(trial.suspects.slice(sounding + 1)));
    }

    function start() {
      var suspects = deps.others().filter(function (id) { return !found.includes(id); });
      if (!suspects.length) { return; }
      trial = { suspects: suspects };
      step(-1);
    }

    function end() {
      trial = null;
      finder.reset();
      deps.setApart(found.slice());
    }

    function keep(id) {
      found.push(id);
      foundAt = deps.now();
      deps.onFound(id);
    }

    /** Nobody of the session sounds here: `returned`, it was something else. */
    function judgeNobody(returned, silent) {
      if (returned) { calm = APART_CALM; end(); return; }
      if (trial.voiced < APART_SOME) { end(); return; }
      if (trial.suspects.length === 1) { keep(trial.suspects[0]); end(); return; }
      if (silent) { end(); return; }
      step(0);
    }

    function judge(returned, silent) {
      if (trial.sounding < 0) { judgeNobody(returned, silent); return; }
      if (returned) { keep(trial.suspects[trial.sounding]); }
      if (trial.sounding + 1 < trial.suspects.length) { step(trial.sounding + 1); } else { end(); }
    }

    function listen(samples, voiced) {
      trial.waited += samples.length;
      if (trial.waited < APART_SETTLE) { return; }
      var returned = finder.push(samples, voiced);
      trial.voiced += voiced ? samples.length : 0;
      var silent = trial.waited > APART_WAIT;
      if (returned || silent || trial.voiced > APART_VOICE) { judge(returned, silent); }
    }

    return {
      /** What the microphone hears, at 8 kHz. */
      hear: function (samples, voiced) {
        if (trial) { listen(samples, voiced); return; }
        if (calm > 0) { calm -= samples.length; return; }
        if (finder.push(samples, voiced)) { start(); }
      },
      opened: function () {
        finder.reset();
        if (found.length && deps.now() - foundAt > APART_FORGET_MS) { found = []; end(); }
      },
      /** Muted in the middle of a trial: a short sentence is enough when it can only be one device. */
      closed: function () { if (trial) { judge(false, true); if (trial) { end(); } } },
      /** Who is in the session now. */
      present: function (ids) {
        var here = function (id) { return ids.includes(id); };
        var gone = !found.every(here) || (trial && !trial.suspects.every(here));
        found = found.filter(here);
        if (gone) { end(); }
      },
      apart: function () { return trial ? found.concat(trial.suspects.slice(trial.sounding + 1)) : found.slice(); }
    };
  }
