// == codexrVoiceRuntime.js | wakePhrase (assembled per manifest.json; see COMPONENTS.md) ==
  // #1227: "Code XR" in what the speech model wrote. The model has never heard
  // the name, so it writes what it sounds like: "Codex R", "Cod XR", "QTXR",
  // "Codexar"... The spellings below are the ones it gave for the name said in
  // Spanish ("code equis erre") and in English by different voices. Pure.

  // The words glued together and without accents must be exactly one of these: "codex" or "código" alone, or "the code exports", are not a call.
  var WAKE_WORDS = /^(?:(?:h?a?ke|cod|code|codes|codi|codigo|codec|kod|kode|kot|cot|cote|coat|cold|could|good|cud|cute|coud|kud|kut|q|qt|qte|qde|cu|cude)(?:xr|xar|xer|xere|xerre|x?eri|exr|exar|equisr|equisere|equiserre|ekisere|ekiserre|kisere|kiserre)|codesr|codsr|codigosr)$/;
  var WAKE_MOST_WORDS = 5;
  // "In Code XR", "de Code XR", "the Code XR extension": talking about it, not to it.
  var WAKE_MENTIONS = /^(?:a|al|con|de|del|desde|el|en|este|la|llama|llamado|para|por|sobre|un|usa|usando|usar|about|by|called|for|from|in|into|like|of|on|the|to|use|uses|using|with)$/;

  function wordsOf(text) {
    var words = [];
    var pattern = /[\p{L}\p{N}]+/gu;
    var found = pattern.exec(text);
    while (found) {
      words.push({ plain: found[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), end: found.index + found[0].length });
      found = pattern.exec(text);
    }
    return words;
  }

  /** The number of the word after "Code XR" said from word `from` on, or 0 when it is not there. */
  function wakeFrom(words, from) {
    var glued = '';
    for (var at = from; at < Math.min(words.length, from + WAKE_MOST_WORDS); at++) {
      glued += words[at].plain;
      if (WAKE_WORDS.test(glued)) { return at + 1; }
    }
    return 0;
  }

  /** How many words of `text` go up to and with the call to the AI ("Code XR"), or 0 when nobody calls it. */
  function findWakePhrase(text) {
    var words = wordsOf(text);
    for (var at = 0; at < words.length; at++) {
      var after = wakeFrom(words, at);
      if (after && !(at && WAKE_MENTIONS.test(words[at - 1].plain))) { return after; }
    }
    return 0;
  }

  /** `text` without its first `count` words, nor the call said again right after them. */
  function textAfterWords(text, count) {
    var words = wordsOf(text);
    var after = Math.min(count, words.length);
    for (var again = wakeFrom(words, after); again; again = wakeFrom(words, after)) { after = again; }
    var rest = after ? text.slice(words[after - 1].end) : text;
    return rest.replace(/^[\s.,;:!?\u2026)\]"'\u201d-]+/, '').trim();
  }
