// == codexrVoiceRuntime.js | interpreter (assembled per manifest.json; see COMPONENTS.md) ==
  // Free language (#682): what to do when the person does not use one of the
  // grammar's phrases. Pure: no DOM, no network. Three layers, in order:
  //   (a) the grammar, exactly as before (parseCommand);
  //   (b) a local scorer: keywords, synonyms and stems in English and
  //       Spanish, clause by clause ("y" / "and" / "then"), so one sentence
  //       can become several actions; below its confidence floor it answers
  //       nothing rather than guess;
  //   (c) the host's AI, only with the person's consent (registration.js
  //       asks it). Whatever comes back is checked here by validateActions
  //       against ACTION_CATALOGUE: an unknown intent, a missing or extra
  //       field, a value outside its range or list drops that action. The
  //       host checks the same catalogue (src/core/voice/voiceIntentCatalogue.ts,
  //       kept in step by a unit test); nothing the AI says is ever run as code.

  /**
   * The executor's vocabulary, the only actions an interpretation may produce.
   * Field specs: { type: 'enum', values }, { type: 'number', min, max },
   * { type: 'string', max }, { type: 'boolean' }; `optional: true` may be left out.
   */
  var ACTION_CATALOGUE = {
    'mode': { description: 'Switch the analysis on the table', fields: { mode: { type: 'enum', values: MODES } } },
    'play': { description: 'Play the timeline (project evolution, agent flow, or a paused briefing tour)', fields: {} },
    'pause': { description: 'Pause the timeline or the briefing tour', fields: {} },
    'speed': { description: 'Playback speed: either a value (0.25 to 8) or a change (faster/slower), never both', fields: { value: { type: 'number', min: 0.25, max: 8, optional: true }, change: { type: 'enum', values: ['faster', 'slower'], optional: true } } },
    'real-time': { description: 'Agent flow: replay at the real pace (true) or a fixed pace (false)', fields: { enabled: { type: 'boolean' } } },
    'seek': { description: 'Jump to the start or the end of the timeline', fields: { to: { type: 'enum', values: ['start', 'end'] } } },
    'step': { description: 'One frame or step forward (1) or back (-1)', fields: { direction: { type: 'enum', values: [1, -1] } } },
    'focus': { description: 'Mark a file or folder of the current view and fly the camera to it; query is its name as said', fields: { query: { type: 'string', max: 120 }, kind: { type: 'enum', values: ['file', 'folder'], optional: true } } },
    'reset-view': { description: 'Camera back to the starting view', fields: {} },
    'overlay': { description: 'Labels (legends) or an agent flow view overlay on (true), off (false) or toggled', fields: { target: { type: 'enum', values: OVERLAYS }, state: { type: 'enum', values: [true, false, 'toggle'] } } },
    'tour': { description: 'The Code forecast briefing tour', fields: { action: { type: 'enum', values: ['start', 'stop', 'next', 'previous'] } } },
    'help': { description: 'Open (true) or close (false) the help card', fields: { open: { type: 'boolean', optional: true } } },
    'director': { description: 'Agent flow Director camera on or off (desktop only)', fields: { enabled: { type: 'boolean' } } }
  };
  var MAX_ACTIONS = 4;

  function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function validField(spec, value) {
    if (spec.type === 'enum') { return spec.values.indexOf(value) >= 0; }
    if (spec.type === 'number') { return typeof value === 'number' && isFinite(value) && value >= spec.min && value <= spec.max; }
    if (spec.type === 'string') { return typeof value === 'string' && value.trim().length > 0 && value.length <= spec.max && !/[\u0000-\u001f]/.test(value); }
    if (spec.type === 'boolean') { return typeof value === 'boolean'; }
    return false;
  }

  /** One action as the executor takes it ({ intent, ...slots }), or null when it breaks the catalogue. */
  function validateAction(raw) {
    if (!isPlainObject(raw) || typeof raw.intent !== 'string' || !Object.prototype.hasOwnProperty.call(ACTION_CATALOGUE, raw.intent)) { return null; }
    var fields = ACTION_CATALOGUE[raw.intent].fields;
    var keys = Object.keys(raw);
    for (var index = 0; index < keys.length; index++) {
      if (keys[index] !== 'intent' && !Object.prototype.hasOwnProperty.call(fields, keys[index])) { return null; }
    }
    var action = { intent: raw.intent };
    var names = Object.keys(fields);
    for (var field = 0; field < names.length; field++) {
      var name = names[field];
      var present = raw[name] !== undefined && raw[name] !== null;
      if (!present) {
        if (!fields[name].optional) { return null; }
        continue;
      }
      if (!validField(fields[name], raw[name])) { return null; }
      action[name] = typeof raw[name] === 'string' ? raw[name].trim() : raw[name];
    }
    if (action.intent === 'speed' && (action.value === undefined) === (action.change === undefined)) { return null; }
    return action;
  }

  /** The valid actions of a list (at most four), each in the language given; `dropped` counts the rest. */
  function validateActions(list, lang, heard) {
    var actions = [];
    var dropped = 0;
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var action = actions.length < MAX_ACTIONS ? validateAction(raw) : null;
      if (!action) { dropped += 1; return; }
      actions.push(Object.assign(action, { lang: lang === 'es' ? 'es' : 'en', heard: heard || '' }));
    });
    return { actions: actions, dropped: dropped };
  }

  // ---- Local scorer -------------------------------------------------------
  // Regex sources over normalised text (no accents, lower case). A mode
  // needs a score of MODE_FLOOR and a lead of MODE_MARGIN over the next one;
  // the other actions each need one clear cue.

  var MODE_FLOOR = 3;
  var MODE_MARGIN = 1;

  function cue(source) { return new RegExp('\\b(?:' + source + ')\\b'); }

  var MODE_CUES = [
    ['dependency-graph', 3, cue('depend\\w*|imports?|importa\\w*|grafo|graph|acopla\\w*|coupling|coupled|conexiones|connections?|connected|relaciones|relationships?|who uses|quien usa\\w*|que usa\\w*|quien importa|who imports|ciclos?|cycles?|circular\\w*')],
    ['project-evolution', 3, cue('evolu\\w*|over time|a lo largo del tiempo|con el tiempo|through time|crecido|grown|growth|crecimiento|timeline|linea de tiempo|pelicula|movie|commits?|historia del proyecto|project history')],
    // How something changed (past or ongoing) is the movie; it outweighs the subject ("how the dependencies changed").
    ['project-evolution', 4, cue('han ido cambiando|ha ido cambiando|ido cambiando|va cambiando|van cambiando|ha cambiado|han cambiado|cambiaron|cambio con|evolved|has changed|have changed|changed over|how \\w+(?: \\w+)? changed|como ha ido|como han ido|ha evolucionado|han evolucionado')],
    ['historical-compare', 3, cue('compar\\w*|diferencias?|differences?|diff|antes y despues|before and after|versus|entre (?:dos )?versiones|between (?:two )?versions|version anterior|previous version|otra version|otra rama|another branch')],
    ['single', 3, cue('complej\\w*|complex\\w*|ciclomatic\\w*|cyclomatic|metricas?|metrics?|lineas de codigo|lines of code|loc|mas grandes?|biggest|largest|mas largos?|longest|tamano|size|funciones largas|long functions|mas pesados?|heaviest|clasic\\w*|classic')],
    ['forecast', 3, cue('predic\\w*|pronostic\\w*|forecast\\w*|futur\\w*|riesgos?|arriesgad\\w*|risk\\w*|weather|clima|hotspots?|puntos calientes|van a cambiar|va a cambiar|will change|going to change|likely to change|probab\\w*|se van a romper|van a fallar|will break|break next')],
    // #1006: "alternative futures" outweighs the forecast's "futur…".
    ['futures', 4, cue('futuros alternativos|alternative futures|alternativas|alternatives|implementaciones alternativas|alternative implementations|que futuro adopto|which future')],
    ['agent-flow', 3, cue('agentes?|agents?|claude|que ha hecho (?:el )?(?:agente|claude)|what (?:the )?agent did|sesion del agente|agent session')]
  ];

  var OFF_CUE = cue('oculta\\w*|quita\\w*|hide|remove|apaga\\w*|desactiva\\w*|turn off|switch off|disable|sin|no quiero|stop|para el|deten\\w*');

  var OVERLAY_CUES = [
    ['heat', cue('mapa de calor|heat ?map|calor|heat')],
    ['trail', cue('estela|trail|rastro')],
    ['blast', cue('radio de impacto|blast(?: radius)?|impact radius')],
    ['rings', cue('anillos|rings')],
    ['seeThrough', cue('transparen\\w*|see ?through|rayos x|x ?ray')],
    ['legends', cue('etiquetas|labels|leyendas|legends|rotulos')]
  ];

  var ACTION_CUES = [
    { intent: 'director', re: cue('director|camara automatica|automatic camera|auto camera|cinematic\\w*|cinematografic\\w*|sigue la accion|follow the action'), build: function (text) { return { enabled: !OFF_CUE.test(text) }; } },
    { intent: 'reset-view', re: cue('vista inicial|reset(?: the)? view|recentra\\w*|centra la (?:vista|camara)|starting view|initial view|donde empece|where i started'), build: function () { return {}; } },
    { intent: 'tour', re: cue('informe|briefing|recorrido guiado|guided tour|tour'), build: function (text) { return { action: OFF_CUE.test(text) ? 'stop' : 'start' }; } },
    { intent: 'help', re: cue('ayuda|help|que puedo (?:decir|hacer)|what can (?:i|you) (?:say|do)'), build: function () { return { open: true }; } },
    { intent: 'pause', re: cue('pausa\\w*|pause|paralo|parala|detenlo|detente|stop it|stop playing|freeze|congela\\w*'), build: function () { return {}; } },
    { intent: 'play', re: cue('reproduc\\w*|play|playing|dale al play|ponlo en marcha|arrancalo|start playing|run it|animad\\w*|animate|animation|animacion'), build: function () { return {}; } },
    { intent: 'speed', re: cue('doble (?:de )?velocidad|al doble|double speed|twice as fast'), build: function () { return { value: 2 }; } },
    { intent: 'speed', re: cue('media velocidad|mitad de velocidad|camara lenta|half speed|slow motion'), build: function () { return { value: 0.5 }; } },
    { intent: 'speed', re: cue('mas rapido|faster|acelera\\w*|speed (?:it )?up|mas deprisa|quicker'), build: function () { return { change: 'faster' }; } },
    { intent: 'speed', re: cue('mas lento|slower|mas despacio|despacio|slow (?:it )?down'), build: function () { return { change: 'slower' }; } },
    { intent: 'seek', re: cue('desde el (?:principio|inicio)|from the (?:start|beginning)|al principio|to the (?:start|beginning)|rebobina\\w*|rewind'), build: function () { return { to: 'start' }; } },
    { intent: 'seek', re: cue('hasta el final|al final|to the end|ultimo commit|latest commit'), build: function () { return { to: 'end' }; } }
  ];

  // "take me to the parser", "llévame al parser": the words after the verb name a file.
  var FOCUS_CUE = /\b(?:llevame (?:a|al|hasta)|lleva(?:me)? a|vuela (?:a|al|hasta)|enfoca(?:te en)?|centrate en|ve al?|ir al?|take me to|fly (?:me )?to|focus on|zoom (?:in )?(?:on|to)|go to|jump to|navigate to|show me where) (.+)$/;
  var FOCUS_STOP = /\b(?:y|and|then|luego|con|with|para|to see|para ver)\b.*$/;

  // Connectives that start a new clause ("open the evolution and play it").
  var CLAUSE_SPLIT = / (?:and then|and also|and|then|after that|y luego|y despues|y tambien|y|luego|despues|tras eso|ademas) /;

  var LEADING_CONNECTIVE = /^(?:and then|and also|and|then|after that|y luego|y despues|y tambien|y|luego|despues|tras eso|ademas) /;

  function splitClauses(text) {
    var pieces = String(text || '').split(/\s*[,;]\s*|\s*\.\s+/);
    var clauses = [];
    pieces.forEach(function (piece) {
      var normalized = grammar.stripFillers(grammar.normalizeSpeech(piece));
      if (!normalized) { return; }
      normalized.split(CLAUSE_SPLIT).forEach(function (part) {
        var trimmed = grammar.stripFillers(part.trim().replace(LEADING_CONNECTIVE, ''));
        if (trimmed) { clauses.push(trimmed); }
      });
    });
    return clauses;
  }

  function pickMode(text) {
    var scores = {};
    MODE_CUES.forEach(function (entry) { if (entry[2].test(text)) { scores[entry[0]] = (scores[entry[0]] || 0) + entry[1]; } });
    var ranked = Object.keys(scores).sort(function (a, b) { return scores[b] - scores[a]; });
    if (!ranked.length) { return null; }
    var top = scores[ranked[0]];
    var next = ranked.length > 1 ? scores[ranked[1]] : 0;
    if (top < MODE_FLOOR || top - next < MODE_MARGIN) { return { mode: null, score: top, ambiguous: ranked.length > 1 }; }
    return { mode: ranked[0], score: top };
  }

  /** A focus query from the clause when a verb names a place and the name matches a file of the view. */
  function focusFromClause(text, files) {
    var match = FOCUS_CUE.exec(text);
    if (!match) { return null; }
    var query = match[1].replace(FOCUS_STOP, '').replace(/^(?:the|a|el|la|los|las|al|del|de) /, '').trim();
    if (!query || query.split(' ').length > 5) { return null; }
    if (Array.isArray(files) && files.length) {
      var best = grammar.matchName(query, grammar.buildNameCandidates(files)).best;
      return best ? { query: query } : null;
    }
    return { query: query };
  }

  /** Scores one clause: [actions] in executor shape (without lang/heard), possibly empty. */
  function scoreClause(text, files) {
    var actions = [];
    var picked = pickMode(text);
    if (picked?.mode) { actions.push({ intent: 'mode', mode: picked.mode }); }
    var focus = focusFromClause(text, files);
    if (focus) { actions.push({ intent: 'focus', query: focus.query }); }
    OVERLAY_CUES.forEach(function (entry) {
      // "heat" only counts as an overlay with a verb or in the agent flow sense; the scorer keeps it for show/hide clauses.
      if (entry[1].test(text)) { actions.push({ intent: 'overlay', target: entry[0], state: !OFF_CUE.test(text) }); }
    });
    var seen = {};
    ACTION_CUES.forEach(function (entry) {
      if (seen[entry.intent] || !entry.re.test(text)) { return; }
      seen[entry.intent] = true;
      actions.push(Object.assign({ intent: entry.intent }, entry.build(text)));
    });
    // "para" (stop) and "play" in one clause: the more specific stop wins only when there is no play cue.
    if (seen.pause && seen.play) { actions = actions.filter(function (action) { return action.intent !== 'pause'; }); }
    return actions;
  }

  /** Whether a grammar command is a focus whose name matches nothing on show (a sentence caught by "show me ..."). */
  var ANALYSIS_WORDS = /\b(analisis|analisi|analysis|analisys|grafo|graph|evolucion|evolution|flujo|flow|comparacion|comparison|pronostico|forecast|vista|view)\b/;

  /** True when a focus query names an analysis rather than a file ("analisis de agentes", "agent flow view"). */
  function namesAnAnalysis(query) {
    return ANALYSIS_WORDS.test(String(query || ''));
  }

  function isEmptyFocus(command, files) {
    if (command.intent !== 'focus') { return false; }
    if (!Array.isArray(files) || !files.length) { return command.query.split(' ').length > 3; }
    return !grammar.matchName(command.query, grammar.buildNameCandidates(files), { kind: command.kind || undefined }).best;
  }

  /**
   * Layer (b) on one transcript: { actions, confidence } with actions in
   * executor shape (lang, heard included), or { actions: [] } when nothing
   * clears the floor. Each clause goes to the grammar first, then the cues.
   */
  function scoreUtterance(transcript, options) {
    var heard = String(transcript || '').trim();
    var whole = grammar.stripFillers(grammar.normalizeSpeech(heard));
    if (!whole) { return { actions: [], confidence: 0 }; }
    var lang = grammar.detectLanguage(whole, options?.lang);
    var files = options?.files;
    var clauses = splitClauses(heard);
    var actions = [];
    var exact = 0;
    clauses.forEach(function (clause) {
      var command = grammar.parseCommand(clause, { lang: lang });
      if (command && command.intent !== 'unknown' && command.match !== 'fuzzy' && command.intent !== 'ai' && !isEmptyFocus(command, files)) {
        var slots = Object.assign({}, command);
        ['heard', 'text', 'match', 'corrected', 'score', 'lang'].forEach(function (key) { delete slots[key]; });
        actions.push(slots);
        exact += 1;
        return;
      }
      scoreClause(clause, files).forEach(function (action) { actions.push(action); });
    });
    // A mode named across clauses ("the dependencies, how they changed"): score the whole sentence once.
    if (!actions.some(function (action) { return action.intent === 'mode'; })) {
      var overall = pickMode(whole);
      if (overall?.mode) { actions.unshift({ intent: 'mode', mode: overall.mode }); }
    }
    // One of each intent (the first), the mode first, at most four.
    var seen = {};
    var unique = [];
    actions.forEach(function (action) {
      var key = action.intent + (action.intent === 'overlay' ? ':' + action.target : '');
      if (seen[key]) { return; }
      seen[key] = true;
      unique.push(action);
    });
    unique.sort(function (a, b) { return (a.intent === 'mode' ? 0 : 1) - (b.intent === 'mode' ? 0 : 1); });
    var checked = validateActions(unique, lang, heard).actions;
    return { actions: checked, confidence: checked.length ? Math.min(1, 0.5 + 0.25 * exact + 0.15 * checked.length) : 0, lang: lang };
  }

  /**
   * Layers (a) and (b) over the recognizer's alternatives. `command` is the
   * grammar's pick (registration.pickCommand). Returns { source: 'grammar' |
   * 'local' | 'none', actions, lang }.
   */
  function interpretLocal(command, alternatives, options) {
    if (!command) { return { source: 'none', actions: [], lang: options?.lang || 'en' }; }
    var files = options?.files;
    // "muéstrame el análisis de agentes" parses as a focus on a file called
    // "analisis de agentes"; a focus whose words name an analysis goes to the
    // cues first, which know it means a mode (11-Dec manual test).
    if (command.intent === 'focus' && namesAnAnalysis(command.query)) {
      var asMode = scoreUtterance(command.heard, { lang: options?.lang || command.lang, files: files });
      var modeActions = asMode.actions.filter(function (action) { return !(action.intent === 'focus' && namesAnAnalysis(action.query)); });
      if (modeActions.length && modeActions[0].intent === 'mode') {
        return { source: 'local', actions: modeActions, lang: asMode.lang, confidence: asMode.confidence };
      }
    }
    if (command.intent !== 'unknown' && !isEmptyFocus(command, files)) {
      return { source: 'grammar', actions: [command], lang: command.lang };
    }
    var texts = (alternatives && alternatives.length ? alternatives : [command.heard]).filter(function (text) { return typeof text === 'string' && text.trim(); });
    for (var index = 0; index < texts.length; index++) {
      var scored = scoreUtterance(texts[index], { lang: options?.lang || command.lang, files: files });
      if (scored.actions.length) { return { source: 'local', actions: scored.actions, lang: scored.lang, confidence: scored.confidence }; }
    }
    // A focus on a name that is not on show still answers as before ("No file sounds like ...").
    if (command.intent === 'focus') { return { source: 'grammar', actions: [command], lang: command.lang }; }
    return { source: 'none', actions: [], lang: command.lang };
  }

  // ---- What was understood, in words --------------------------------------

  var UNDERSTOOD = {
    en: {
      prefix: 'Understood: ', mode: 'open {label}', play: 'play', pause: 'pause', faster: 'faster', slower: 'slower', speed: 'speed {value}x',
      realTimeOn: 'real time', realTimeOff: 'fixed pace', start: 'jump to the start', end: 'jump to the end', forward: 'next step', back: 'previous step',
      focus: 'focus {query}', reset: 'reset the view', show: 'show {name}', hide: 'hide {name}', toggle: 'toggle {name}',
      tourStart: 'start the briefing tour', tourStop: 'stop the briefing tour', tourNext: 'next stop', tourPrevious: 'previous stop',
      help: 'open the help', helpClose: 'close the help', directorOn: 'Director camera on', directorOff: 'Director camera off', ask: 'ask the building', askNamed: 'ask {query}'
    },
    es: {
      prefix: 'Entendido: ', mode: 'abrir {label}', play: 'reproducir', pause: 'pausar', faster: 'más rápido', slower: 'más lento', speed: 'velocidad {value}x',
      realTimeOn: 'tiempo real', realTimeOff: 'ritmo fijo', start: 'ir al principio', end: 'ir al final', forward: 'paso siguiente', back: 'paso anterior',
      focus: 'enfocar {query}', reset: 'restablecer la vista', show: 'mostrar {name}', hide: 'ocultar {name}', toggle: 'alternar {name}',
      tourStart: 'empezar el recorrido del informe', tourStop: 'terminar el recorrido', tourNext: 'siguiente parada', tourPrevious: 'parada anterior',
      help: 'abrir la ayuda', helpClose: 'cerrar la ayuda', directorOn: 'activar la cámara director', directorOff: 'desactivar la cámara director', ask: 'preguntar al edificio', askNamed: 'preguntar a {query}'
    }
  };
  var UNDERSTOOD_MODES = {
    'single': { en: 'the classic analysis', es: 'el análisis clásico' },
    'dependency-graph': { en: 'the dependency graph', es: 'el grafo de dependencias' },
    'historical-compare': { en: 'the historical comparison', es: 'la comparación histórica' },
    'project-evolution': { en: 'the project evolution', es: 'la evolución del proyecto' },
    'agent-flow': { en: 'the agent flow', es: 'el flujo de agentes' },
    'forecast': { en: 'the code forecast', es: 'el pronóstico del código' },
    'futures': { en: 'the alternative futures', es: 'los futuros alternativos' }
  };
  var UNDERSTOOD_OVERLAYS = {
    legends: { en: 'labels', es: 'etiquetas' }, trail: { en: 'trail', es: 'estela' }, heat: { en: 'heat map', es: 'mapa de calor' },
    blast: { en: 'blast radius', es: 'radio de impacto' }, rings: { en: 'turn rings', es: 'anillos de turno' }, seeThrough: { en: 'see-through', es: 'transparencia' }
  };

  function describeAction(action, lang) {
    var words = UNDERSTOOD[lang] || UNDERSTOOD.en;
    function fill(template, vars) { return template.replace(/\{(\w+)\}/g, function (all, name) { return vars[name] !== undefined ? String(vars[name]) : all; }); }
    switch (action.intent) {
      case 'mode': return fill(words.mode, { label: UNDERSTOOD_MODES[action.mode]?.[lang] || action.mode });
      case 'play': return words.play;
      case 'pause': return words.pause;
      case 'speed': return action.change ? words[action.change] : fill(words.speed, { value: action.value });
      case 'real-time': return action.enabled === false ? words.realTimeOff : words.realTimeOn;
      case 'seek': return action.to === 'start' ? words.start : words.end;
      case 'step': return action.direction < 0 ? words.back : words.forward;
      case 'focus': return fill(words.focus, { query: action.query });
      case 'reset-view': return words.reset;
      case 'overlay': return fill(action.state === 'toggle' ? words.toggle : action.state ? words.show : words.hide, { name: UNDERSTOOD_OVERLAYS[action.target]?.[lang] || action.target });
      case 'tour': return words['tour' + action.action.charAt(0).toUpperCase() + action.action.slice(1)] || action.action;
      case 'help': return action.open === false ? words.helpClose : words.help;
      case 'director': return action.enabled ? words.directorOn : words.directorOff;
      case 'ask': return fill(action.query ? words.askNamed : words.ask, { query: action.query || '' });
      default: return action.intent;
    }
  }

  /** "Entendido: abrir la evolución del proyecto + reproducir"; `bare` leaves out "Entendido: " (the caption labels it). */
  function describeActions(actions, lang, bare) {
    var words = UNDERSTOOD[lang] || UNDERSTOOD.en;
    return (bare ? '' : words.prefix) + (actions || []).map(function (action) { return describeAction(action, lang); }).join(' + ');
  }

  var interpreter = {
    ACTION_CATALOGUE: ACTION_CATALOGUE,
    MAX_ACTIONS: MAX_ACTIONS,
    validateAction: validateAction,
    validateActions: validateActions,
    splitClauses: splitClauses,
    scoreUtterance: scoreUtterance,
    interpretLocal: interpretLocal,
    describeActions: describeActions
  };
