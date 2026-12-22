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

  /** { speak(text, lang) → boolean, stop(), enabled(), setEnabled(on) }: local voices only. */
  function createAgentSpeaker(scope) {
    var synth = scope.speechSynthesis || null;
    var Utterance = scope.SpeechSynthesisUtterance || null;

    function localVoices(lang) {
      if (!synth || typeof synth.getVoices !== 'function') { return []; }
      var prefix = lang === 'es' ? 'es' : 'en';
      return (synth.getVoices() || []).filter(function (voice) {
        return voice && voice.localService === true && String(voice.lang || '').toLowerCase().indexOf(prefix) === 0;
      });
    }

    return {
      enabled: function () { return readAloudOn(scope); },
      setEnabled: function (on) {
        try { scope.localStorage?.setItem(READ_ALOUD_KEY, on ? 'on' : 'off'); } catch (error) { /* private mode: this page only */ }
        if (!on) { this.stop(); }
      },
      /** True when it started speaking: on, a synthesizer, and a local voice for `lang`. */
      speak: function (text, lang) {
        if (!readAloudOn(scope) || !synth || !Utterance || !text) { return false; }
        var voice = localVoices(lang)[0];
        if (!voice) { return false; }
        try { synth.cancel(); } catch (error) { /* nothing was speaking */ }
        var utterance = new Utterance(String(text));
        utterance.voice = voice;
        utterance.lang = voice.lang;
        try { synth.speak(utterance); } catch (error) { return false; }
        return true;
      },
      stop: function () { try { synth?.cancel(); } catch (error) { /* nothing was speaking */ } }
    };
  }
