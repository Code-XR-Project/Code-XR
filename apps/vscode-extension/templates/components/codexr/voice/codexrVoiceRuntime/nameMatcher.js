// == codexrVoiceRuntime.js | nameMatcher (assembled per manifest.json; see COMPONENTS.md) ==
  // Fuzzy "which file did they mean": a spoken name ("parser", "analysis mode
  // runtime", "parser dot ts") against the relative paths of the dataset on
  // the table. Pure: no DOM. Names are split into words the way people say
  // them (camelCase, snake_case, kebab-case, dots, digits), so
  // "analysisModeRuntime.js" is the words analysis / mode / runtime / js.

  var NAME_STOPWORDS = { the: 1, a: 1, an: 1, of: 1, el: 1, la: 1, los: 1, las: 1, de: 1, del: 1, file: 1, folder: 1, archivo: 1, carpeta: 1, fichero: 1, directorio: 1, directory: 1 };

  function nameWords(value) {
    return String(value || '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-zA-Z])(\d)/g, '$1 $2')
      .replace(/(\d)([a-zA-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(function (word) { return word && !NAME_STOPWORDS[word]; });
  }

  function splitExtension(baseName) {
    var dot = baseName.lastIndexOf('.');
    return dot > 0 ? { stem: baseName.slice(0, dot), ext: baseName.slice(dot + 1).toLowerCase() } : { stem: baseName, ext: '' };
  }

  /** Files plus every folder that holds one: [{ path, kind: 'file'|'folder' }]. */
  function buildNameCandidates(paths) {
    var seen = {};
    var candidates = [];
    (paths || []).forEach(function (raw) {
      var path = String(raw || '').replace(/\\/g, '/').replace(/^\.?\/+/, '').replace(/\/+$/, '');
      if (!path || seen['f:' + path]) { return; }
      seen['f:' + path] = true;
      candidates.push({ path: path, kind: 'file' });
      var parts = path.split('/');
      for (var depth = 1; depth < parts.length; depth++) {
        var folder = parts.slice(0, depth).join('/');
        if (!seen['d:' + folder]) {
          seen['d:' + folder] = true;
          candidates.push({ path: folder, kind: 'folder' });
        }
      }
    });
    return candidates;
  }

  function wordMatches(spoken, word) {
    if (spoken === word) { return 1; }
    if (spoken.length >= 4 && word.length >= 4 && (word.indexOf(spoken) === 0 || spoken.indexOf(word) === 0)) { return 0.85; }
    if (spoken.length >= 4 && word.length >= 4 && grammar.levenshtein(spoken, word) <= (Math.max(spoken.length, word.length) >= 8 ? 2 : 1)) { return 0.8; }
    return 0;
  }

  /** 0..1: how well the spoken words name this candidate. */
  function scoreCandidate(queryWords, queryJoined, candidate) {
    var segments = candidate.path.split('/');
    var base = segments[segments.length - 1];
    var parts = splitExtension(base);
    var stemWords = nameWords(candidate.kind === 'file' ? parts.stem : base);
    var allBaseWords = candidate.kind === 'file' && parts.ext ? stemWords.concat([parts.ext]) : stemWords;
    var folderWords = nameWords(segments.slice(0, -1).join(' '));
    if (!stemWords.length) { return 0; }

    // Whole-name similarity: "analysismoderuntime" vs the spoken words run together.
    var joined = Math.max(
      grammar.similarity(queryJoined, stemWords.join('')),
      grammar.similarity(queryJoined, allBaseWords.join(''))
    );

    // Word coverage both ways; words that only name a parent folder count a little.
    var matchedQuery = 0;
    var contextHits = 0;
    queryWords.forEach(function (spoken) {
      var best = 0;
      allBaseWords.forEach(function (word) { best = Math.max(best, wordMatches(spoken, word)); });
      if (best > 0) { matchedQuery += best; return; }
      var inFolder = folderWords.some(function (word) { return wordMatches(spoken, word) > 0; });
      if (inFolder) { contextHits += 1; }
    });
    var matchedName = 0;
    stemWords.forEach(function (word) {
      var best = 0;
      queryWords.forEach(function (spoken) { best = Math.max(best, wordMatches(spoken, word)); });
      matchedName += best;
    });
    var nameShare = queryWords.length - contextHits;
    var coverage = nameShare > 0
      ? (matchedQuery / nameShare) * 0.7 + (matchedName / stemWords.length) * 0.3
      : 0;
    var score = Math.max(joined, coverage);
    if (contextHits) { score = Math.min(1, score + 0.04 * contextHits); }
    if (queryWords.length - contextHits - Math.round(matchedQuery) > 0) { score *= 0.9; }
    return score;
  }

  /**
   * Best candidate for the spoken name. Returns { best, alternatives } with
   * scores, or { best: null } below `threshold` (default 0.6). `kind` limits
   * the candidates; without it a file wins a tie over its folder.
   */
  function matchName(query, candidates, options) {
    var queryWords = nameWords(String(query || '').replace(/\//g, ' '));
    if (!queryWords.length) { return { best: null, alternatives: [] }; }
    var queryJoined = queryWords.join('');
    var threshold = options?.threshold ?? 0.6;
    var scored = (candidates || [])
      .filter(function (candidate) { return !options?.kind || candidate.kind === options.kind; })
      .map(function (candidate) {
        var score = scoreCandidate(queryWords, queryJoined, candidate);
        // Ties go to files, then to the shorter (shallower) path.
        return { path: candidate.path, kind: candidate.kind, score: score + (candidate.kind === 'file' ? 0.001 : 0) - candidate.path.length * 0.00001 };
      })
      .filter(function (entry) { return entry.score >= threshold; })
      .sort(function (a, b) { return b.score - a.score; });
    return { best: scored[0] || null, alternatives: scored.slice(1, 4) };
  }

  grammar.nameWords = nameWords;
  grammar.buildNameCandidates = buildNameCandidates;
  grammar.matchName = matchName;
