// == codexrVoiceRuntime.js | grammar (assembled per manifest.json; see COMPONENTS.md) ==
// Voice commands in the XR scene (#619). This part is the command grammar:
// pure functions, no DOM, no A-Frame. A transcript (spoken or typed) goes in,
// an intent comes out: { intent, lang, heard, text, match, ...slots }.
// English and Spanish phrases; accents, punctuation and case are ignored,
// numbers may be words ("speed two", "velocidad dos"), and a transcript that
// matches nothing exactly gets two fuzzy passes (per-word spelling correction,
// then whole-phrase similarity) before it is reported as `unknown`.
// The executor part maps the intents onto the calls the controller panel
// already makes; nothing here knows how a command is carried out.
(function registerCodeXRVoiceRuntime(root) {
  'use strict';

  var MODES = ['single', 'dependency-graph', 'historical-compare', 'project-evolution', 'agent-flow', 'forecast', 'futures'];
  var OVERLAYS = ['legends', 'trail', 'heat', 'blast', 'rings', 'seeThrough'];

  // ---- Normalisation ------------------------------------------------------

  /** Lower case, no accents, no punctuation (dots kept inside words: "parser.ts"), single spaces. */
  function normalizeSpeech(value) {
    return String(value || '')
      .toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/(\d),(\d)/g, '$1.$2')
      .replace(/[^a-z0-9./ ]+/g, ' ')
      .replace(/(^|[^a-z0-9])[./]+/g, '$1 ')
      .replace(/[./]+($|[^a-z0-9])/g, ' $1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Politeness and wake words, dropped wherever they stand.
  var FILLER_WORDS = /\b(?:please|por favor|porfa|ok|okay|hey|vale|code ?xr|now|ahora|thanks|gracias)\b/g;
  // Openers dropped at the start only ("can you play" is "play").
  var LEADING_OPENERS = /^(?:(?:can|could|would) you |i want to |i d like to |let s |let us |puedes |podrias |quiero |vamos a |and |y )+/;

  function stripFillers(text) {
    return text.replace(FILLER_WORDS, ' ').replace(/\s+/g, ' ').trim().replace(LEADING_OPENERS, '').trim();
  }

  var NUMBER_WORDS = {
    zero: 0, cero: 0, one: 1, uno: 1, una: 1, un: 1, two: 2, dos: 2, three: 3, tres: 3, four: 4, cuatro: 4,
    five: 5, cinco: 5, six: 6, seis: 6, seven: 7, siete: 7, eight: 8, ocho: 8, nine: 9, nueve: 9,
    ten: 10, diez: 10
  };

  /** "one point five" -> "1.5", "uno y medio" -> "1.5", "two x" -> "2 x". */
  function numbersToDigits(text) {
    return text
      .replace(/\b(one|uno|un) (?:and a half|y medio)\b/g, '1.5')
      .replace(/\b[a-z]+\b/g, function (word) {
        return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, word) ? String(NUMBER_WORDS[word]) : word;
      })
      .replace(/(\d+) (?:point|punto|coma) (\d+)/g, '$1.$2')
      .replace(/(\d)x\b/g, '$1 x');
  }

  // ---- Phrase tables ------------------------------------------------------
  // Regex sources over normalised text. Each mode lists what people call it.

  var MODE_PHRASES = {
    'single': {
      en: '(?:the )?(?:classic|normal|basic|default|single(?: file)?|standard)(?: analysis| view| mode| chart)?|(?:the )?metrics(?: view)?|(?:the )?chart',
      es: '(?:el |la )?(?:analisis|vista|modo) (?:clasic[oa]|normal|basic[oa])|(?:el |la )?(?:clasic[oa]|normal)'
    },
    'dependency-graph': {
      en: '(?:the )?(?:dependency|dependencies|dependence|deps)(?: graph| view| analysis| map)?|(?:the )?graph(?: view)?',
      es: '(?:el )?grafo(?: de dependencias)?|(?:el )?grafico de dependencias|(?:las )?dependencias|(?:la )?(?:vista|analisis) de dependencias'
    },
    'historical-compare': {
      en: '(?:the )?(?:historical|history)(?: comparison| compare| analysis| view)?|(?:the )?comparison(?: view| mode)?|compare(?: versions| revisions| commits)?',
      es: '(?:la )?comparacion(?: historica| de versiones)?|(?:el |la )?historic[oa]|(?:el )?historial|(?:la )?historia|comparar(?: versiones)?'
    },
    'project-evolution': {
      en: '(?:the )?(?:project )?evolution(?: movie| mode| view| of the project)?|(?:the )?(?:evolution )?movie',
      es: '(?:la )?evolucion(?: del proyecto)?|(?:la )?pelicula(?: de la evolucion)?'
    },
    'agent-flow': {
      // #692: and how Whisper spells "agent flow" said with a Spanish accent.
      en: '(?:the )?agents?(?: ?flow| city| view| session| replay)?|(?:the )?(?:agente|ajen|ajent|eigen|eijen|aygen|ayen) ?(?:flow|flou|flo|fluo)',
      es: '(?:el )?flujo de(?:l| los)? agentes?|(?:los )?agentes|(?:la )?ciudad de(?: los)? agentes|(?:el )?(?:agent|agente|ajen|ajent|eigen|eijen|aygen|ayen) ?(?:flow|flou|flo|fluo)'
    },
    'forecast': {
      en: '(?:the )?(?:code )?(?:forecast|weather|prediction|predictions)(?: view| map)?|(?:the )?risk(?: map| forecast)?',
      es: '(?:el )?pronostico(?: del codigo)?|(?:el )?tiempo del codigo|(?:la |las )?predicci(?:on|ones)|(?:el )?mapa de riesgo|(?:el )?riesgo'
    },
    'futures': {
      // #1006: the cities of the alternative futures of one change.
      en: '(?:the )?alternative futures|(?:the )?futures(?: cities| board)?|(?:the )?alternatives',
      es: '(?:los )?futuros(?: alternativos)?|(?:las )?alternativas|(?:las )?ciudades de los futuros'
    }
  };

  var MODE_TRIGGER = {
    en: '(?:(?:show|open|switch|switch to|switch over to|go to|go back to|back to|change to|enter|display|view|load|start|take me to|bring up|i want|use)(?: me)? )?',
    es: '(?:(?:vuelve al|volver al|ve al|ir al|pasa al|pasar al|cambia al|cambiar al|muestra|muestrame|mostrar|abre|abrir|cambia a|cambiar a|pasa a|pasar a|ve a|vete a|ir a|vuelve a|volver a|ensena|ensename|pon|ponme|carga|cargar|quiero ver|quiero|llevame a|entra en|usa) )?'
  };
  var MODE_SUFFIX = '(?: mode| view| analysis| modo| vista)?';

  var OVERLAY_PHRASES = {
    legends: { en: 'legends?|labels?|tooltips?|cards?|names', es: 'leyendas?|etiquetas?|rotulos?|nombres|tarjetas?' },
    trail: { en: 'trail|path|trace', es: 'estela|rastro|camino|recorrido' },
    heat: { en: 'heat(?: ?map)?', es: '(?:el )?mapa de calor|calor' },
    blast: { en: 'blast(?: radius)?|impact(?: radius)?', es: 'radio de (?:impacto|explosion)|explosion|impacto' },
    rings: { en: '(?:turn )?rings', es: 'anillos(?: de turno)?' },
    seeThrough: { en: 'see ?through|x ?ray|transparency', es: 'transparencia|rayos x|vista transparente' }
  };
  var OVERLAY_ON = 'show|display|turn on|enable|activate|muestra|mostrar|activa|activar|enciende|encender|pon';
  var OVERLAY_OFF = 'hide|turn off|disable|deactivate|remove|clear|dismiss|oculta|ocultar|esconde|quita|quitar|desactiva|desactivar|apaga|apagar|borra|limpia';
  var OVERLAY_TOGGLE = 'toggle|switch|alterna|cambia';
  var ARTICLE = '(?:the |el |la |los |las |all |all the |todas las |todos los )?';

  var ES_OVERLAY_WORDS = /\b(?:muestra|mostrar|activa|activar|enciende|encender|pon|oculta|ocultar|esconde|quita|quitar|desactiva|desactivar|apaga|apagar|borra|limpia|alterna|cambia|leyendas?|etiquetas?|rotulos?|nombres|tarjetas?|estela|rastro|camino|recorrido|calor|impacto|explosion|anillos|transparencia|rayos)\b/;

  // ---- Rules ---------------------------------------------------------------
  // Tried in order on the cleaned text; the first that matches wins. Short
  // commands are anchored to the whole utterance so "back" never fires out of
  // "go back to the classic view".

  function rule(intent, lang, source, build) {
    return { intent: intent, lang: lang, re: new RegExp(source), build: build || function () { return {}; } };
  }

  function modeAlternation(lang) {
    return MODES.map(function (mode) { return '(' + MODE_PHRASES[mode][lang] + ')'; }).join('|');
  }

  function modeFromGroups(match) {
    for (var index = 0; index < MODES.length; index++) {
      if (match[index + 1] !== undefined) { return MODES[index]; }
    }
    return null;
  }

  function overlayFromText(text) {
    for (var index = 0; index < OVERLAYS.length; index++) {
      var key = OVERLAYS[index];
      var phrases = OVERLAY_PHRASES[key];
      if (new RegExp('^(?:' + phrases.en + '|' + phrases.es + ')$').test(text)) { return key; }
    }
    return null;
  }

  var OVERLAY_TARGET = OVERLAYS.map(function (key) { return OVERLAY_PHRASES[key].en + '|' + OVERLAY_PHRASES[key].es; }).join('|');

  var RULES = [
    // Help.
    rule('help', 'en', '^(?:close|hide|dismiss|exit) (?:the )?(?:help|commands)$', function () { return { open: false }; }),
    rule('help', 'es', '^(?:cierra|cerrar|oculta|ocultar|quita|quitar) (?:la )?(?:ayuda|lista de comandos)$', function () { return { open: false }; }),
    rule('help', 'en', '^(?:help|help me|what can i say|what can you do|what do you understand|(?:show |list )?(?:the )?(?:voice )?commands|how does this work)$', function () { return { open: true }; }),
    rule('help', 'es', '^(?:ayuda|ayudame|que puedo decir|que puedes hacer|que entiendes|(?:muestra |lista )?(?:los )?comandos(?: de voz)?|como funciona)$', function () { return { open: true }; }),

    // Team ghosts (#1013): the forecast's Team layer, its replay and the newcomer tour; before the briefing and playback rules.
    rule('team', 'en', '^(?:(?:start|begin|run|give me|take me on|show me) (?:the |a )?(?:newcomer|onboarding|welcome|new joiner)(?: tour)?|newcomer tour|onboarding tour|onboard me|show me around)$', function () { return { action: 'tour' }; }),
    rule('team', 'es', '^(?:(?:empieza|empezar|inicia|iniciar|arranca|arrancar|dame|hazme) (?:la |una )?visita(?: guiada)?(?: para (?:nuevos|recien llegados))?|visita guiada|ensename el proyecto)$', function () { return { action: 'tour' }; }),
    rule('team', 'en', '^(?:replay|play) (?:the )?(?:team |git |project )?history$|^replay (?:the )?team$', function () { return { action: 'replay' }; }),
    rule('team', 'es', '^(?:reproduce|repite) (?:la )?historia(?: del (?:equipo|proyecto|git))?$', function () { return { action: 'replay' }; }),
    rule('team', 'en', '^(?:(?:show|open|switch to|go to) (?:me )?(?:the )?team(?: layer| ghosts)?|team (?:layer|ghosts)|(?:show )?who touched what)$', function () { return { action: 'show' }; }),
    rule('team', 'es', '^(?:(?:muestra|muestrame|ensena|ensename|abre|pon) (?:la capa (?:del )?equipo|el equipo|los fantasmas(?: del equipo)?)|capa (?:del )?equipo|quien toco que)$', function () { return { action: 'show' }; }),
    rule('team', 'en', '^(?:stop following|unfollow|follow (?:everyone|everybody|nobody))$', function () { return { action: 'follow', who: null }; }),
    rule('team', 'es', '^(?:deja de seguir(?: a nadie)?|no sigas a nadie|sigue a todos)$', function () { return { action: 'follow', who: null }; }),
    rule('team', 'en', '^follow (.+)$', function (match) { return { action: 'follow', who: match[1] }; }),
    rule('team', 'es', '^(?:sigue|seguir) a (.+)$', function (match) { return { action: 'follow', who: match[1] }; }),

    // Briefing tour (#646): before playback, so "stop the tour" is not a pause.
    rule('tour', 'en', '^(?:(?:start|begin|run|play|open|launch|give me|show me|take me (?:on|through)|walk me through) (?:the |a |my |today s )?(?:(?:morning |project )?briefing(?: tour)?|tour)|brief me|briefing tour)$', function () { return { action: 'start' }; }),
    rule('tour', 'es', '^(?:(?:empieza|empezar|comienza|comenzar|inicia|iniciar|arranca|arrancar|abre|dame|muestrame|haz|hazme|cuentame) (?:el |un |mi )?(?:informe|recorrido|briefing|resumen)(?: del (?:dia|proyecto|informe))?|informe del dia|recorrido del informe)$', function () { return { action: 'start' }; }),
    rule('tour', 'en', '^(?:stop|end|exit|quit|cancel|close|leave|finish) (?:the )?(?:briefing(?: tour)?|tour)$', function () { return { action: 'stop' }; }),
    rule('tour', 'es', '^(?:para|parar|deten|detener|detente|termina|terminar|acaba|acabar|cancela|cancelar|cierra|cerrar|sal del|salir del) (?:el )?(?:informe|recorrido|briefing)$', function () { return { action: 'stop' }; }),
    rule('tour', 'en', '^(?:next (?:stop|item|point)|skip (?:this )?(?:stop|item))$', function () { return { action: 'next' }; }),
    rule('tour', 'es', '^(?:siguiente (?:parada|punto|elemento)|(?:la )?proxima parada|salta esta parada)$', function () { return { action: 'next' }; }),
    rule('tour', 'en', '^previous (?:stop|item|point)$', function () { return { action: 'previous' }; }),
    rule('tour', 'es', '^(?:parada|punto|elemento) anterior$', function () { return { action: 'previous' }; }),

    // Jump to start / end.
    rule('seek', 'en', '^(?:(?:jump|go|skip|go back|move|return|rewind) )?(?:to )?(?:the )?(?:very )?(?:start|beginning|first frame|first step)$|^(?:rewind|restart|start over|from the (?:start|beginning))$', function () { return { to: 'start' }; }),
    rule('seek', 'es', '^(?:(?:ve|ir|salta|saltar|vuelve|volver|rebobina|regresa) )?(?:al |a la |hasta el |hasta la )?(?:principio|inicio|comienzo|primer fotograma|primer paso)$|^(?:rebobina|rebobinar|desde el principio|empieza de nuevo|otra vez)$', function () { return { to: 'start' }; }),
    rule('seek', 'en', '^(?:(?:jump|go|skip|move|fast forward) )?(?:to )?(?:the )?(?:very )?(?:end|last frame|last step|latest|finish)$', function () { return { to: 'end' }; }),
    rule('seek', 'es', '^(?:(?:ve|ir|salta|saltar|avanza|pasa) )?(?:al |a la |hasta el |hasta la )?(?:final|fin|ultimo fotograma|ultimo paso)$', function () { return { to: 'end' }; }),

    // Step one frame / step.
    rule('step', 'en', '^(?:(?:step|go|move|skip) )?(?:forward|ahead|next)(?: (?:frame|step|one))?$|^one (?:frame|step) (?:forward|ahead)$', function () { return { direction: 1 }; }),
    rule('step', 'es', '^(?:siguiente|adelante|avanza|avanzar|avanza uno|paso siguiente|siguiente (?:fotograma|paso)|un paso adelante)$', function () { return { direction: 1 }; }),
    rule('step', 'en', '^(?:(?:step|go|move) )?(?:back|backward|backwards|previous)(?: (?:frame|step|one))?$|^one (?:frame|step) back$', function () { return { direction: -1 }; }),
    rule('step', 'es', '^(?:anterior|atras|retrocede|retroceder|retrocede uno|paso anterior|(?:fotograma|paso) anterior|un paso atras)$', function () { return { direction: -1 }; }),

    // Speed: relative, named, numeric.
    rule('speed', 'en', '^(?:go |play )?(?:faster|quicker|speed (?:it )?up|more speed|increase (?:the )?speed|accelerate|hurry(?: up)?)$', function () { return { change: 'faster' }; }),
    rule('speed', 'es', '^(?:mas rapido|mas deprisa|acelera|acelerar|aumenta (?:la )?velocidad|sube (?:la )?velocidad|rapido)$', function () { return { change: 'faster' }; }),
    rule('speed', 'en', '^(?:go |play )?(?:slower|slow (?:it )?down|less speed|decrease (?:the )?speed|reduce (?:the )?speed)$', function () { return { change: 'slower' }; }),
    rule('speed', 'es', '^(?:mas lento|mas despacio|despacio|frena|frenar|reduce (?:la )?velocidad|baja (?:la )?velocidad|lento)$', function () { return { change: 'slower' }; }),
    rule('speed', 'en', '^(?:half|half the) speed$|^(?:play )?at half speed$|^slow motion$', function () { return { value: 0.5 }; }),
    rule('speed', 'es', '^(?:a )?(?:media velocidad|velocidad media|la mitad(?: de velocidad)?|mitad de velocidad|camara lenta)$', function () { return { value: 0.5 }; }),
    rule('speed', 'en', '^(?:normal|regular|default|original) speed$', function () { return { value: 1 }; }),
    rule('speed', 'es', '^(?:a )?velocidad normal$', function () { return { value: 1 }; }),
    rule('speed', 'en', '^(?:double|twice the) speed$|^twice as fast$', function () { return { value: 2 }; }),
    rule('speed', 'es', '^(?:al |el )?doble(?: de velocidad)?$|^velocidad doble$', function () { return { value: 2 }; }),
    rule('speed', 'en', '^(?:(?:set |change )?(?:the )?(?:playback )?speed(?: to| at)? |play at |go )?(\\d+(?:\\.\\d+)?) ?(?:x|times)(?: speed)?$|^(?:(?:set |change )?(?:the )?(?:playback )?speed(?: to| at)? )(\\d+(?:\\.\\d+)?)(?: x| times)?$', function (match) { return { value: Number(match[1] || match[2]) }; }),
    rule('speed', 'es', '^(?:(?:pon |cambia )?(?:la )?velocidad(?: a| en)? |a )?(\\d+(?:\\.\\d+)?) ?(?:x|por|veces)(?: velocidad)?$|^(?:(?:pon |cambia )?(?:la )?velocidad(?: a| en)? )(\\d+(?:\\.\\d+)?)(?: x| por| veces)?$', function (match) { return { value: Number(match[1] || match[2]) }; }),

    // Real time (agent flow): off before on, since "real time" alone means on.
    rule('real-time', 'en', '^(?:turn off|disable|stop|exit|no|leave) (?:the )?real ?time(?: mode| playback| pace)?$|^real ?time off$|^fixed (?:pace|speed|steps?)$', function () { return { enabled: false }; }),
    rule('real-time', 'es', '^(?:desactiva|desactivar|quita|quitar|apaga|apagar|sin) (?:el )?tiempo real$|^tiempo real (?:desactivado|no|off)$|^ritmo fijo$', function () { return { enabled: false }; }),
    rule('real-time', 'en', '^(?:(?:turn on|enable|use|switch to|activate|go) )?(?:the )?real ?time(?: on| mode| playback| pace)?$', function () { return { enabled: true }; }),
    rule('real-time', 'es', '^(?:(?:activa|activar|pon|usa|usar) )?(?:el )?tiempo real(?: activado| on)?$', function () { return { enabled: true }; }),

    // Play / pause.
    rule('play', 'en', '^(?:play|resume|continue|start|unpause|go on|keep (?:going|playing)|play (?:it|the movie|the timeline|the session|again)|start (?:playback|playing|the movie|the timeline))$', null),
    rule('play', 'es', '^(?:reproduce|reproducir|dale|dale al play|empieza|empezar|comienza|continua|continuar|sigue|seguir|reanuda|reanudar|arranca|reproduce (?:la pelicula|la sesion|la linea de tiempo))$', null),
    rule('pause', 'en', '^(?:pause|stop|hold(?: on)?|wait|freeze|halt|pause (?:it|the movie|playback|the timeline)|stop (?:it|playing|playback|the movie))$', null),
    rule('pause', 'es', '^(?:pausa|pausar|para|parar|detente|detener|deten|espera|alto|quieto|pausa (?:la pelicula|la reproduccion)|para (?:la pelicula|la reproduccion))$', null),

    // #682: the Director camera of the agent flow (off before on, like real time).
    rule('director', 'en', '^(?:(?:turn off|disable|deactivate|stop|exit|leave) (?:the )?director(?: mode| camera| cam)?|(?:the )?director(?: mode| camera)? off)$', function () { return { enabled: false }; }),
    rule('director', 'es', '^(?:(?:desactiva|desactivar|apaga|apagar|quita|quitar|para|parar|sal del|salir del) (?:el |la )?(?:modo |camara )?director|(?:el )?(?:modo |camara )?director (?:desactivado|off|no))$', function () { return { enabled: false }; }),
    rule('director', 'en', '^(?:(?:turn on|enable|activate|start|use|switch to) )?(?:the )?director(?: mode| camera| cam)?(?: on)?$', function () { return { enabled: true }; }),
    rule('director', 'es', '^(?:(?:activa|activar|enciende|encender|pon|poner|usa|usar|arranca) )?(?:el |la )?(?:modo |camara )?director(?: activado| on)?$', function () { return { enabled: true }; }),

    // #682: AI interpretation of free language, revocable at any time.
    rule('ai', 'en', '^(?:turn off|disable|deactivate|stop|stop using|no) (?:the )?(?:ai|a i|a\\.i)(?: interpretation| interpreter| help| mode)?$|^(?:ai|a i|a\\.i) (?:interpretation )?off$|^do not use (?:the )?(?:ai|a i|a\\.i)$', function () { return { enabled: false }; }),
    rule('ai', 'es', '^(?:desactiva|desactivar|apaga|apagar|quita|quitar|no uses|deja de usar|sin) (?:la )?(?:ia|i a|i\\.a|inteligencia artificial)$|^(?:ia|i a|i\\.a) (?:desactivada|off|no)$', function () { return { enabled: false }; }),
    rule('ai', 'en', '^(?:turn on|enable|activate|use) (?:the )?(?:ai|a i|a\\.i)(?: interpretation| interpreter| help| mode)?$|^(?:ai|a i|a\\.i) (?:interpretation )?on$', function () { return { enabled: true }; }),
    rule('ai', 'es', '^(?:activa|activar|enciende|encender|usa|usar) (?:la )?(?:ia|i a|i\\.a|inteligencia artificial)$|^(?:ia|i a|i\\.a) (?:activada|on|si)$', function () { return { enabled: true }; }),

    // Reset the view.
    rule('reset-view', 'en', '^(?:reset|restore|recenter|re center|recentre|center|centre)(?: the)?(?: view| camera| position| scene| me)?$|^(?:home|initial|default|starting) (?:view|position)$|^go home$|^take me (?:home|back)$', null),
    rule('reset-view', 'es', '^(?:restablece|restablecer|resetea|resetear|reinicia|reiniciar|centra|centrar|recentra|recentrar|restaura|restaurar)(?: la)?(?: vista| camara| posicion| escena)?$|^vista (?:inicial|por defecto|original)$|^(?:vuelve|volver) al inicio de la sala$', null),

    // Overlays: legends/labels and the agent flow view toggles.
    rule('overlay', 'en', '^(' + OVERLAY_ON + '|' + OVERLAY_OFF + '|' + OVERLAY_TOGGLE + ') ' + ARTICLE + '(' + OVERLAY_TARGET + ')$', function (match) {
      return overlaySlots(match[1], match[2]);
    }),
    rule('overlay', 'en', '^' + ARTICLE + '(' + OVERLAY_TARGET + ') (on|off|activado|desactivado|si|no)$', function (match) {
      return overlaySlots(/^(?:on|activado|si)$/.test(match[2]) ? 'show' : 'hide', match[1]);
    }),
    rule('overlay', 'en', '^(?:turn|switch) ' + ARTICLE + '(' + OVERLAY_TARGET + ') (on|off)$', function (match) {
      return overlaySlots(match[2] === 'on' ? 'show' : 'hide', match[1]);
    }),

    // Switch analysis mode (trigger optional: "dependency graph" alone works).
    rule('mode', 'en', '^' + MODE_TRIGGER.en + '(?:' + modeAlternation('en') + ')' + MODE_SUFFIX + '$', function (match) { return { mode: modeFromGroups(match) }; }),
    rule('mode', 'es', '^' + MODE_TRIGGER.es + '(?:' + modeAlternation('es') + ')' + MODE_SUFFIX + '$', function (match) { return { mode: modeFromGroups(match) }; }),

    // #1002: talk to the buildings. A question addressed to a building by
    // name ("ask parser why it is so complex", "parser, why are you so
    // complex?", "pregúntale a server quién lo conoce") or to "you" (the
    // building pinned or asked last: "why are you so complex?", "¿quién te
    // conoce?") goes to that building (drill-down runtime, buildingTalk.js).
    // After every command rule above, so "what can you do" stays help.
    rule('ask', 'en', '^(?:ask|question) (.+?) (?:(?:why|who|whom|what|when|where|how|which|whether|if|about) .+)$', function (match) { return askSlots(match[1], match[0].slice(match[0].indexOf(match[1]) + match[1].length + 1)); }),
    rule('ask', 'es', '^(?:preguntale|pregunta|preguntemos|preguntar|preguntarle)(?: a| al)? (.+?) (?:(?:por que|porque|quien|quienes|que|cuando|como|cuantos|cuantas|cuanto|donde|si|sobre) .+)$', function (match) { return askSlots(match[1], match[0].slice(match[0].indexOf(match[1]) + match[1].length + 1)); }),
    rule('ask', 'en', '^(?:why|who|whom|what|when|how|do|does|did|are|have|has|tell me|is it)\\b.*\\b(?:you|your|yours|yourself)\\b.*$', function (match) { return { query: null, question: match[0] }; }),
    rule('ask', 'es', '^(?:por que|porque|quien|quienes|que|cuando|como|cuantos|cuantas|cuanto|hablame|cuentame|dime|tienes|eres|estas|has|es)\\b.*\\b(?:eres|estas|tienes|has|te|ti|tu|tus|contigo|cambiarte|tocarte|refactorizarte)\\b.*$', function (match) { return { query: null, question: match[0] }; }),
    rule('ask', 'en', '^((?:[a-z0-9_.\\-/]+ ){0,3}?[a-z0-9_.\\-/]+?) ((?:why|who|whom|what|when|how|do|does|did|are|have|has|tell me|is it)\\b.*\\b(?:you|your|yours|yourself)\\b.*)$', function (match) { return askSlots(match[1], match[2]); }),
    rule('ask', 'es', '^((?:[a-z0-9_.\\-/]+ ){0,3}?[a-z0-9_.\\-/]+?) ((?:por que|porque|quien|quienes|que|cuando|como|cuantos|cuantas|cuanto|hablame|cuentame|dime|tienes|eres|estas|has)\\b.*\\b(?:eres|estas|tienes|has|te|ti|tu|tus|contigo|cambiarte|tocarte|refactorizarte)\\b.*)$', function (match) { return askSlots(match[1], match[2]); }),

    // Focus / fly to a file or folder by name: the rest is the name.
    rule('focus', 'en', '^(?:focus(?: on)?|fly (?:to|over)|go to|take me to|show me|show|find|locate|where is|where s|look at|zoom (?:in )?(?:on|to|into)|reveal|highlight|select|point (?:at|to)|jump to|navigate to) (.+)$', function (match) { return focusSlots(match[1]); }),
    rule('focus', 'es', '^(?:enfoca|enfocar|enfocate en|centra en|centrate en|vuela a|vuela hasta|llevame a|ve a|ir a|vete a|busca|buscar|localiza|localizar|donde esta|donde estan|mira|mirar|resalta|resaltar|selecciona|seleccionar|ensename|muestrame|muestra|senala|salta a) (.+)$', function (match) { return focusSlots(match[1]); })
  ];

  function overlaySlots(action, target) {
    var state = new RegExp('^(?:' + OVERLAY_ON + ')$').test(action) ? true
      : new RegExp('^(?:' + OVERLAY_OFF + ')$').test(action) ? false
        : 'toggle';
    return { target: overlayFromText(target), state: state };
  }

  var FOCUS_LEADING = /^(?:(?:on|to|the|a|an|el|la|los|las|al|del|de|en|un|una|file|folder|directory|module|class|archivo|fichero|carpeta|directorio|modulo|clase|called|named|llamad[oa]) )+/;

  /** The name part of a focus command: spoken separators become characters ("parser dot ts" -> "parser.ts"). */
  function cleanFocusQuery(raw) {
    return String(raw || '')
      .replace(/ (?:dot|punto) /g, '.')
      .replace(/ (?:slash|barra) /g, '/')
      .replace(/ (?:underscore|guion bajo) /g, '_')
      .replace(/ (?:dash|hyphen|guion) /g, '-')
      .replace(FOCUS_LEADING, '')
      .replace(/ (?:file|folder|directory|archivo|fichero|carpeta|directorio)$/, '')
      .trim();
  }

  /** A question to a named building: the name cleaned like a focus name, the question as said. */
  function askSlots(rawName, question) {
    if (ASK_NOT_A_NAME.test(rawName)) { return null; }
    var query = cleanFocusQuery(rawName);
    return query && question ? { query: query, question: String(question).trim() } : null;
  }

  // Words that start a command, never a building's name: "show me why..." is no question to a file called "show me".
  var ASK_NOT_A_NAME = /^(?:show|go|take|fly|focus|find|open|switch|play|pause|start|stop|turn|reset|hide|muestra|muestrame|ensename|ve|vuela|llevame|enfoca|busca|abre|pon|quita|activa|desactiva|para|y|and|so|pero|but)\b/;

  function focusSlots(raw) {
    var kind = /\b(?:folder|directory|carpeta|directorio)\b/.test(raw) ? 'folder'
      : /\b(?:file|archivo|fichero)\b/.test(raw) ? 'file' : null;
    var query = cleanFocusQuery(raw);
    return query ? { query: query, kind: kind } : null;
  }

  // ---- Fuzzy passes -------------------------------------------------------

  function levenshtein(a, b) {
    if (a === b) { return 0; }
    if (!a.length) { return b.length; }
    if (!b.length) { return a.length; }
    var previous = new Array(b.length + 1);
    var current = new Array(b.length + 1);
    for (var j = 0; j <= b.length; j++) { previous[j] = j; }
    for (var i = 1; i <= a.length; i++) {
      current[0] = i;
      for (var k = 1; k <= b.length; k++) {
        var cost = a.charCodeAt(i - 1) === b.charCodeAt(k - 1) ? 0 : 1;
        current[k] = Math.min(previous[k] + 1, current[k - 1] + 1, previous[k - 1] + cost);
      }
      var swap = previous; previous = current; current = swap;
    }
    return previous[b.length];
  }

  function similarity(a, b) {
    var longest = Math.max(a.length, b.length);
    return longest ? 1 - (levenshtein(a, b) / longest) : 1;
  }

  // Canonical utterances: the vocabulary for per-word correction and the
  // targets of the whole-phrase pass.
  var CANONICAL = [
    ['show dependency graph', 'en'], ['dependency graph', 'en'], ['classic analysis', 'en'], ['normal analysis', 'en'],
    ['historical comparison', 'en'], ['project evolution', 'en'], ['agent flow', 'en'], ['code forecast', 'en'],
    ['play', 'en'], ['pause', 'en'], ['faster', 'en'], ['slower', 'en'], ['real time', 'en'], ['jump to start', 'en'],
    ['jump to end', 'en'], ['next frame', 'en'], ['previous frame', 'en'], ['reset view', 'en'], ['hide labels', 'en'],
    ['show labels', 'en'], ['what can i say', 'en'], ['help', 'en'], ['show heat map', 'en'], ['hide trail', 'en'],
    ['start the briefing', 'en'], ['stop the tour', 'en'], ['next stop', 'en'],
    ['newcomer tour', 'en'], ['replay the history', 'en'], ['show the team', 'en'],
    ['muestra el grafo de dependencias', 'es'], ['grafo de dependencias', 'es'], ['analisis clasico', 'es'],
    ['comparacion historica', 'es'], ['evolucion del proyecto', 'es'], ['flujo de agentes', 'es'], ['pronostico', 'es'], ['reproduce', 'es'],
    ['pausa', 'es'], ['mas rapido', 'es'], ['mas lento', 'es'], ['tiempo real', 'es'], ['al principio', 'es'], ['al final', 'es'],
    ['siguiente', 'es'], ['anterior', 'es'], ['restablece la vista', 'es'], ['oculta las etiquetas', 'es'],
    ['muestra las etiquetas', 'es'], ['que puedo decir', 'es'], ['ayuda', 'es'],
    ['empieza el informe', 'es'], ['termina el recorrido', 'es'], ['siguiente parada', 'es'],
    ['visita guiada', 'es'], ['reproduce la historia', 'es'], ['muestra el equipo', 'es']
  ];
  var VOCABULARY = (function () {
    var words = {};
    CANONICAL.forEach(function (entry) { entry[0].split(' ').forEach(function (word) { words[word] = true; }); });
    ['dependencies', 'evolution', 'historical', 'comparison', 'classic', 'normal', 'agents', 'graph', 'movie', 'legends',
      'labels', 'recenter', 'resume', 'continue', 'dependencias', 'evolucion', 'historico', 'comparacion', 'clasico',
      'agentes', 'pelicula', 'leyendas', 'etiquetas', 'reproducir', 'detente', 'principio', 'velocidad', 'speed',
      'switch', 'open', 'show', 'muestra', 'abre', 'cambia', 'focus', 'enfoca'].forEach(function (word) { words[word] = true; });
    return Object.keys(words);
  })();

  /** Replaces each unknown word of 5+ letters by the one vocabulary word within edit distance 1 (2 from 8 letters). */
  function correctWords(text) {
    return text.split(' ').map(function (word) {
      if (word.length < 5 || VOCABULARY.indexOf(word) >= 0 || /\d/.test(word)) { return word; }
      var budget = word.length >= 8 ? 2 : 1;
      var best = null;
      var bestDistance = budget + 1;
      var tie = false;
      VOCABULARY.forEach(function (candidate) {
        if (Math.abs(candidate.length - word.length) > budget) { return; }
        var distance = levenshtein(word, candidate);
        if (distance < bestDistance) { best = candidate; bestDistance = distance; tie = false; } else if (distance === bestDistance) { tie = true; }
      });
      return best && !tie ? best : word;
    }).join(' ');
  }

  function detectLanguage(text, fallback) {
    if (/\b(?:el|la|los|las|de|del|que|al|y|es|esta|hace|hoy|muy|con|para|una|muestra|abre|pon|mas|ve|velocidad|vista|grafo|archivo|carpeta|ayuda|por)\b/.test(text)) { return 'es'; }
    return fallback || 'en';
  }

  function matchRules(text, options) {
    for (var index = 0; index < RULES.length; index++) {
      var candidate = RULES[index];
      if (options?.skipFocus && candidate.intent === 'focus') { continue; }
      var match = candidate.re.exec(text);
      if (!match) { continue; }
      var slots = candidate.build(match);
      if (slots === null) { continue; }
      // A focus on a mode name is a mode switch ("go to evolution" matched above; "show me the graph" lands here).
      if (candidate.intent === 'focus' && slots.query) {
        var asMode = matchRules(slots.query, { skipFocus: true });
        var inexact = matchRules(correctWords(slots.query), { skipFocus: true }) || fuzzyPhrase(slots.query)?.command;
        if (asMode && asMode.intent === 'mode') { return asMode; }
        if (!asMode && inexact && inexact.intent === 'mode') { return Object.assign(inexact, { inexact: true }); }
      }
      var lang = candidate.intent === 'overlay' && ES_OVERLAY_WORDS.test(text) ? 'es' : candidate.lang;
      return Object.assign({ intent: candidate.intent, lang: lang }, slots);
    }
    return null;
  }

  /** The canonical utterance closest to the text (similarity 0.75 or more), parsed; null otherwise. */
  function fuzzyPhrase(text) {
    var best = null;
    var bestScore = 0;
    CANONICAL.forEach(function (entry) {
      var score = similarity(text, entry[0]);
      if (score > bestScore) { bestScore = score; best = entry; }
    });
    if (!best || bestScore < 0.75) { return null; }
    var command = matchRules(best[0], { skipFocus: true });
    return command ? { command: command, phrase: best[0], score: Number(bestScore.toFixed(2)) } : null;
  }

  /**
   * Parses one transcript. Returns { intent, lang, heard, text, match } plus
   * the intent's slots; `intent: 'unknown'` when nothing fits and `null` for
   * an empty transcript. `options.lang` ('en'|'es') breaks language ties.
   */
  function parseCommand(transcript, options) {
    var heard = String(transcript || '').trim();
    var text = stripFillers(normalizeSpeech(heard));
    if (!text) { return null; }
    var base = { heard: heard, text: text };
    var digits = numbersToDigits(text);

    var exact = matchRules(text) || (digits !== text ? matchRules(digits, { skipFocus: true }) : null);
    if (exact) {
      var inexact = exact.inexact === true;
      delete exact.inexact;
      return Object.assign(base, exact, { match: inexact ? 'corrected' : 'exact' });
    }

    var corrected = correctWords(text);
    if (corrected !== text) {
      var fixed = matchRules(corrected, { skipFocus: true }) || matchRules(numbersToDigits(corrected), { skipFocus: true });
      if (fixed) { return Object.assign(base, fixed, { match: 'corrected', corrected: corrected }); }
    }

    var fuzzy = fuzzyPhrase(text);
    if (fuzzy) { return Object.assign(base, fuzzy.command, { match: 'fuzzy', corrected: fuzzy.phrase, score: fuzzy.score }); }
    return Object.assign(base, { intent: 'unknown', lang: detectLanguage(text, options?.lang) , match: 'none' });
  }

  /** Example phrases for the help overlay, per intent, in both languages. */
  var ALL_HELP_SECTIONS = [
    { title: { en: 'Switch analysis', es: 'Cambiar de análisis' }, en: ['show dependency graph', 'classic analysis', 'historical comparison', 'project evolution', 'agent flow', 'code forecast'], es: ['muestra el grafo de dependencias', 'análisis clásico', 'comparación histórica', 'evolución del proyecto', 'flujo de agentes', 'pronóstico'] },
    { title: { en: 'Playback', es: 'Reproducción' }, en: ['play', 'pause', 'faster', 'slower', 'speed two', 'real time', 'jump to start', 'jump to end', 'next'], es: ['reproduce', 'pausa', 'más rápido', 'más lento', 'velocidad dos', 'tiempo real', 'al principio', 'al final', 'siguiente'] },
    { title: { en: 'Find things', es: 'Encontrar' }, en: ['focus on parser', 'fly to analysis mode runtime', 'find the src folder'], es: ['enfoca parser', 'vuela a analysis mode runtime', 'busca la carpeta src'] },
    { feature: 'forecast', title: { en: 'Briefing tour', es: 'Recorrido del informe' }, en: ['start the briefing', 'next', 'pause', 'stop tour'], es: ['empieza el informe', 'siguiente', 'pausa', 'termina el recorrido'] },
    { feature: 'forecast', title: { en: 'Team ghosts', es: 'Fantasmas del equipo' }, en: ['show the team', 'replay the history', 'follow A.M.', 'newcomer tour'], es: ['muestra el equipo', 'reproduce la historia', 'sigue a A.M.', 'visita guiada'] },
    { title: { en: 'View', es: 'Vista' }, en: ['reset view', 'hide labels', 'show heat map', 'hide trail'], es: ['restablece la vista', 'oculta las etiquetas', 'muestra el mapa de calor', 'quita la estela'] },
    { title: { en: 'Agent flow camera', es: 'Cámara del flujo de agentes' }, en: ['director on', 'turn off the director'], es: ['activa el director', 'desactiva el director'] },
    { title: { en: 'AI interpretation', es: 'Interpretación con IA' }, en: ['turn on AI interpretation', 'turn off AI interpretation'], es: ['activa la IA', 'desactiva la IA'] },
    { title: { en: 'Help', es: 'Ayuda' }, en: ['what can I say', 'close help'], es: ['qué puedo decir', 'cierra la ayuda'] }
  ];
  // #1113: no examples for a paused analysis (its mode phrase, its tours).
  var PAUSED_PHRASES = { forecast: { en: ['code forecast'], es: ['pronóstico'] } };
  function isPaused(feature) {
    return root.CodeXRAnalysisModeRuntime?.isModePaused?.(feature) === true;
  }
  var HELP_SECTIONS = ALL_HELP_SECTIONS
    .filter(function (section) { return !section.feature || !isPaused(section.feature); })
    .map(function (section) {
      var out = Object.assign({}, section);
      Object.keys(PAUSED_PHRASES).filter(isPaused).forEach(function (feature) {
        ['en', 'es'].forEach(function (lang) {
          out[lang] = out[lang].filter(function (phrase) { return PAUSED_PHRASES[feature][lang].indexOf(phrase) < 0; });
        });
      });
      return out;
    });

  var grammar = {
    MODES: MODES,
    OVERLAYS: OVERLAYS,
    HELP_SECTIONS: HELP_SECTIONS,
    normalizeSpeech: normalizeSpeech,
    numbersToDigits: numbersToDigits,
    correctWords: correctWords,
    levenshtein: levenshtein,
    similarity: similarity,
    detectLanguage: detectLanguage,
    stripFillers: stripFillers,
    parseCommand: parseCommand
  };
