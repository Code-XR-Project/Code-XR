// == codexrVoiceRuntime.js | agentSpeech (assembled per manifest.json; see COMPONENTS.md) ==
  // #1159: the chat's answer, read aloud. Only the prose the agent wrote to the
  // person is spoken (and shown): code blocks, diffs, tables, commands and
  // links are left in the chat. `speakableText` is pure; the speaker uses the
  // browser's speech synthesis with voices of this computer only
  // (localService === true, as the buildings' answers and the Briefing tour
  // do), so the answer's text never goes to an online voice service. With no
  // local voice for the language the answer is only shown. On by default,
  // because the person spoke; the HUD's speaker chip turns it off
  // (localStorage `codexr:voice:read-aloud`).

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

  function readAloudOn(scope) {
    try { return scope.localStorage?.getItem(READ_ALOUD_KEY) !== 'off'; } catch (error) { return true; }
  }

  var SPANISH_HINTS = /[ñ¿¡áéíóú]|\b(el|la|los|las|que|de|del|en|un|una|es|por|para|con|ya|he|está|también|archivo)\b/gi;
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

  var VOICES_WAIT_MS = 2000;

  /**
   * { speak(text, lang) → Promise<{ spoken, reason?, lang, voices, local }>,
   * stop(), enabled(), setEnabled(on) }: local voices only. `reason` is one of
   * off | empty | no-synth | no-voice. `handlers.onError(code)` hears an
   * utterance the browser refused or broke off once it had started.
   */
  function createAgentSpeaker(scope, handlers) {
    var synth = scope.speechSynthesis || null;
    var Utterance = scope.SpeechSynthesisUtterance || null;

    function allVoices() {
      if (!synth || typeof synth.getVoices !== 'function') { return []; }
      try { return synth.getVoices() || []; } catch (error) { return []; }
    }

    function localVoices(lang) {
      var prefix = lang === 'es' ? 'es' : 'en';
      return allVoices().filter(function (voice) {
        return voice && voice.localService === true && String(voice.lang || '').toLowerCase().indexOf(prefix) === 0;
      });
    }

    /** Some browsers (Chromium, Firefox at first) list no voices until `voiceschanged`. */
    function voicesReady() {
      if (allVoices().length || !synth || typeof synth.addEventListener !== 'function') { return Promise.resolve(); }
      return new Promise(function (resolve) {
        var done = false;
        function finish() {
          if (done) { return; }
          done = true;
          try { synth.removeEventListener('voiceschanged', finish); } catch (error) { /* gone */ }
          resolve();
        }
        synth.addEventListener('voiceschanged', finish);
        scope.setTimeout(finish, VOICES_WAIT_MS);
      });
    }

    function say(text, voice) {
      var busy = false;
      try { busy = !!(synth.speaking || synth.pending); } catch (error) { busy = false; }
      // Cancelling an idle synthesizer right before speak() drops the new utterance in some engines.
      if (busy) { try { synth.cancel(); } catch (error) { /* nothing was speaking */ } }
      var reported = false;
      speechChunks(text).forEach(function (chunk) {
        var utterance = new Utterance(chunk);
        utterance.voice = voice;
        utterance.lang = voice.lang;
        utterance.onerror = function (event) {
          var code = String(event?.error || 'failed');
          // Our own cancel (talking again, Esc, the speaker chip) is not a failure.
          if (reported || code === 'interrupted' || code === 'canceled') { return; }
          reported = true;
          handlers?.onError?.(code);
        };
        synth.speak(utterance);
      });
      // Chromium can leave the queue paused after a tab was hidden.
      try { if (synth.paused) { synth.resume(); } } catch (error) { /* not supported */ }
    }

    return {
      enabled: function () { return readAloudOn(scope); },
      setEnabled: function (on) {
        try { scope.localStorage?.setItem(READ_ALOUD_KEY, on ? 'on' : 'off'); } catch (error) { /* private mode: this page only */ }
        if (!on) { this.stop(); }
      },
      speak: function (text, lang) {
        var language = answerLanguage(text, lang);
        if (!readAloudOn(scope)) { return Promise.resolve({ spoken: false, reason: 'off', lang: language }); }
        if (!text) { return Promise.resolve({ spoken: false, reason: 'empty', lang: language }); }
        if (!synth || !Utterance) { return Promise.resolve({ spoken: false, reason: 'no-synth', lang: language }); }
        return voicesReady().then(function () {
          var voice = localVoices(language)[0];
          var counts = { voices: allVoices().length, local: allVoices().filter(function (entry) { return entry && entry.localService === true; }).length };
          if (!voice) { return { spoken: false, reason: 'no-voice', lang: language, voices: counts.voices, local: counts.local }; }
          try { say(String(text), voice); } catch (error) { return { spoken: false, reason: 'no-synth', lang: language, voices: counts.voices, local: counts.local }; }
          return { spoken: true, lang: language, voice: String(voice.name || ''), voices: counts.voices, local: counts.local };
        });
      },
      stop: function () { try { synth?.cancel(); } catch (error) { /* nothing was speaking */ } }
    };
  }
