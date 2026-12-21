// == codexrVoiceRuntime.js | executor (assembled per manifest.json; see COMPONENTS.md) ==
  // Carries out a parsed command through the SAME calls the controller makes:
  // the analysis selector's option (CodeXRAnalysisModeRuntime.selectModeOption),
  // the project evolution transport (togglePlay / setSpeed / nextFrame ...),
  // the agent flow playback machine (play / pause / setSpeed / seek ...) and
  // view toggles (setToggle), the editor's "Reveal in XR scene" marker
  // (CodeXRSceneReveal.reveal) and the dependency graph's own reset. No
  // command has logic of its own beyond choosing the call. Every result is
  // { ok, message, intent } with the message in the language the command
  // was spoken in.

  var MESSAGES = {
    en: {
      modeOpening: 'Opening {label}',
      modeAlready: 'Already showing {label}',
      modeMissing: '{label} is not available in this scene',
      modeDisabled: '{label} is not available: {detail}',
      modePaused: '{label} is paused for now: Code-XR is focusing on Agent flow',
      modeNoRuntime: 'The analysis selector is not ready yet',
      noPlayback: 'Playback works in project evolution, agent flow and the Team layer of the Code forecast',
      noMovie: 'Generate a project evolution movie first',
      noSession: 'Open an agent session first',
      playing: 'Playing',
      alreadyPlaying: 'Already playing',
      paused: 'Paused',
      alreadyPaused: 'Already paused',
      speed: 'Speed {value}x',
      speedLimit: 'Already at {value}x',
      realTimeOn: 'Real time on',
      realTimeOff: 'Real time off: fixed pace',
      realTimeMissing: 'Real time is an agent flow setting',
      toStart: 'Back to the start',
      toEnd: 'Jumped to the end',
      stepForward: 'Next step',
      stepBack: 'Previous step',
      focusMode: 'Focus works in the classic analysis, the dependency graph, the forecast and project evolution',
      focusNoData: 'There are no file names on the table yet',
      focusNotFound: 'No file or folder sounds like "{query}"',
      focused: 'Focused on {path}',
      flying: 'Flying to {path}',
      focusedFolder: 'Folder {path}: showing {file}',
      flyingFolder: 'Folder {path}: flying to {file}',
      focusHidden: 'Found {path}, but it is not drawn in this view',
      askMode: 'You can talk to the buildings in the classic analysis and in a drilled folder',
      askUnavailable: 'Talking to the buildings is not available in this scene',
      askPaused: 'Talking to the buildings is paused for now: Code-XR is focusing on Agent flow',
      askNoData: 'There are no buildings on the table yet',
      resetView: 'View reset',
      legendsHidden: 'Labels hidden',
      legendsHint: 'Point at an element to see its label',
      overlayMode: '{name} is an agent flow view option',
      overlayOn: '{name} on',
      overlayOff: '{name} off',
      helpOpen: 'Here is what you can say',
      helpClosed: 'Help closed',
      tourStarted: 'Briefing tour: {count} stops',
      tourOpening: 'Opening the Code forecast for the briefing tour',
      tourWaiting: 'The briefing tour starts as soon as the briefing is ready',
      tourUnavailable: 'The briefing tour needs the Code forecast, which is not available in this scene',
      tourImmersive: 'The briefing tour is a desktop view: leave the headset first',
      tourEmpty: 'The briefing has nothing to show in this city',
      tourNoCamera: 'There is no camera to move',
      tourStopped: 'Briefing tour stopped',
      tourNotRunning: 'No briefing tour is running. Say "start the briefing"',
      tourStop: 'Stop {n} of {count}: {title}',
      teamUnavailable: 'The team ghosts need the Code forecast, which is not available in this scene',
      teamOpening: 'Opening the Code forecast for the team ghosts',
      teamMissing: 'There is no team history yet: run the forecast first',
      teamShown: 'Team: who touched what, and when',
      teamReplay: 'Replaying the team history',
      teamFollow: 'Following {who}',
      teamFollowNobody: 'Following everyone',
      teamFollowUnknown: 'No ghost called {who}. Say "show the team" to see who is there',
      newcomerStarted: 'Newcomer tour: {count} stops',
      newcomerOpening: 'Opening the Code forecast for the newcomer tour',
      newcomerWaiting: 'The newcomer tour starts as soon as the team history is ready',
      tourStoppedTeam: 'Newcomer tour stopped',
      tourPausedTeam: 'Newcomer tour paused',
      tourResumedTeam: 'Newcomer tour resumed',
      tourPaused: 'Briefing tour paused',
      tourResumed: 'Briefing tour resumed',
      directorOn: 'Director camera on',
      directorOff: 'Director camera off',
      directorMode: 'The Director camera is an agent flow option',
      directorImmersive: 'The Director camera is for desktop screens: not available in VR / AR',
      aiOn: 'AI interpretation on: when no phrase matches, your words go to the AI of your editor',
      aiAsk: 'AI interpretation needs your consent first',
      aiOff: 'AI interpretation off: only the built-in phrases and keywords are used',
      unknown: 'No command in "{heard}". Say "help" for examples',
      failed: 'That did not work: {detail}'
    },
    es: {
      modeOpening: 'Abriendo {label}',
      modeAlready: 'Ya se muestra {label}',
      modeMissing: '{label} no está disponible en esta escena',
      modeDisabled: '{label} no está disponible: {detail}',
      modePaused: '{label} está en pausa por ahora: Code-XR se centra en el flujo de agentes',
      modeNoRuntime: 'El selector de análisis aún no está listo',
      noPlayback: 'La reproducción funciona en la evolución del proyecto, el flujo de agentes y la capa Equipo del pronóstico',
      noMovie: 'Genera primero la película de la evolución',
      noSession: 'Abre primero una sesión de agente',
      playing: 'Reproduciendo',
      alreadyPlaying: 'Ya se está reproduciendo',
      paused: 'En pausa',
      alreadyPaused: 'Ya está en pausa',
      speed: 'Velocidad {value}x',
      speedLimit: 'Ya está a {value}x',
      realTimeOn: 'Tiempo real activado',
      realTimeOff: 'Tiempo real desactivado: ritmo fijo',
      realTimeMissing: 'El tiempo real es una opción del flujo de agentes',
      toStart: 'Vuelta al principio',
      toEnd: 'Salto al final',
      stepForward: 'Paso siguiente',
      stepBack: 'Paso anterior',
      focusMode: 'Enfocar funciona en el análisis clásico, el grafo de dependencias, el pronóstico y la evolución del proyecto',
      focusNoData: 'Aún no hay nombres de archivo en la mesa',
      focusNotFound: 'Ningún archivo ni carpeta se parece a "{query}"',
      focused: 'Enfocado {path}',
      flying: 'Volando a {path}',
      focusedFolder: 'Carpeta {path}: se muestra {file}',
      flyingFolder: 'Carpeta {path}: volando a {file}',
      focusHidden: 'Encontrado {path}, pero no se dibuja en esta vista',
      askMode: 'Puedes hablar con los edificios en el análisis clásico y en una carpeta explorada',
      askUnavailable: 'Hablar con los edificios no está disponible en esta escena',
      askPaused: 'Hablar con los edificios está en pausa por ahora: Code-XR se centra en el flujo de agentes',
      askNoData: 'Aún no hay edificios en la mesa',
      resetView: 'Vista restablecida',
      legendsHidden: 'Etiquetas ocultas',
      legendsHint: 'Apunta a un elemento para ver su etiqueta',
      overlayMode: '{name} es una opción de vista del flujo de agentes',
      overlayOn: '{name} activado',
      overlayOff: '{name} desactivado',
      helpOpen: 'Esto es lo que puedes decir',
      helpClosed: 'Ayuda cerrada',
      tourStarted: 'Recorrido del informe: {count} paradas',
      tourOpening: 'Abriendo el pronóstico del código para el recorrido del informe',
      tourWaiting: 'El recorrido empezará en cuanto el informe esté listo',
      tourUnavailable: 'El recorrido del informe necesita el pronóstico del código, que no está disponible en esta escena',
      tourImmersive: 'El recorrido del informe es una vista de escritorio: sal antes del casco',
      tourEmpty: 'El informe no tiene nada que mostrar en esta ciudad',
      tourNoCamera: 'No hay ninguna cámara que mover',
      tourStopped: 'Recorrido del informe detenido',
      tourNotRunning: 'No hay ningún recorrido en marcha. Di "empieza el informe"',
      tourStop: 'Parada {n} de {count}: {title}',
      teamUnavailable: 'Los fantasmas del equipo necesitan el pronóstico del código, que no está disponible en esta escena',
      teamOpening: 'Abriendo el pronóstico del código para los fantasmas del equipo',
      teamMissing: 'Todavía no hay historia del equipo: calcula antes el pronóstico',
      teamShown: 'Equipo: quién tocó qué, y cuándo',
      teamReplay: 'Reproduciendo la historia del equipo',
      teamFollow: 'Siguiendo a {who}',
      teamFollowNobody: 'Siguiendo a todos',
      teamFollowUnknown: 'No hay ningún fantasma llamado {who}. Di "muestra el equipo" para ver quién está',
      newcomerStarted: 'Visita guiada: {count} paradas',
      newcomerOpening: 'Abriendo el pronóstico del código para la visita guiada',
      newcomerWaiting: 'La visita guiada empieza en cuanto esté lista la historia del equipo',
      tourStoppedTeam: 'Visita guiada detenida',
      tourPausedTeam: 'Visita guiada en pausa',
      tourResumedTeam: 'Visita guiada reanudada',
      tourPaused: 'Recorrido en pausa',
      tourResumed: 'Recorrido reanudado',
      directorOn: 'Cámara director activada',
      directorOff: 'Cámara director desactivada',
      directorMode: 'La cámara director es una opción del flujo de agentes',
      directorImmersive: 'La cámara director es para pantallas de escritorio: no está disponible en RV / RA',
      aiOn: 'Interpretación con IA activada: si ninguna frase encaja, tus palabras van a la IA de tu editor',
      aiAsk: 'La interpretación con IA necesita antes tu consentimiento',
      aiOff: 'Interpretación con IA desactivada: solo se usan las frases y palabras clave integradas',
      unknown: 'No hay ninguna orden en "{heard}". Di "ayuda" para ver ejemplos',
      failed: 'No ha funcionado: {detail}'
    }
  };

  var MODE_LABELS = {
    'single': { en: 'Normal analysis', es: 'el análisis normal' },
    'dependency-graph': { en: 'Dependency graph', es: 'el grafo de dependencias' },
    'historical-compare': { en: 'Historical comparison', es: 'la comparación histórica' },
    'project-evolution': { en: 'Project evolution', es: 'la evolución del proyecto' },
    'agent-flow': { en: 'Agent flow', es: 'el flujo de agentes' },
    'forecast': { en: 'Code forecast', es: 'el pronóstico del código' },
    'futures': { en: 'Alternative futures', es: 'los futuros alternativos' }
  };
  var OVERLAY_LABELS = {
    trail: { en: 'Trail', es: 'Estela' },
    heat: { en: 'Heat', es: 'Calor' },
    blast: { en: 'Blast radius', es: 'Radio de impacto' },
    rings: { en: 'Turn rings', es: 'Anillos de turno' },
    seeThrough: { en: 'See-through', es: 'Transparencia' }
  };
  // The presets each panel offers; "faster"/"slower" walk them like the buttons.
  var EVOLUTION_SPEEDS = [0.5, 1, 2];
  var AGENT_FLOW_SPEEDS = [0.5, 1, 2, 4];

  function say(lang, key, vars) {
    var table = MESSAGES[lang] || MESSAGES.en;
    var template = table[key] || MESSAGES.en[key] || key;
    return template.replace(/\{(\w+)\}/g, function (all, name) { return vars && vars[name] !== undefined ? String(vars[name]) : all; });
  }

  function stepSpeed(presets, current, change) {
    var value = Number(current) || 1;
    if (change === 'faster') {
      var up = presets.find(function (speed) { return speed > value + 1e-9; });
      return up === undefined ? null : up;
    }
    var lower = presets.filter(function (speed) { return speed < value - 1e-9; });
    return lower.length ? lower[lower.length - 1] : null;
  }

  function createVoiceExecutor(root, hooks) {
    var helpHooks = hooks || {};
    var initialPose = null;

    function doc() { return root.document || null; }
    var FOCUS_MODES = ['single', 'dependency-graph', 'forecast', 'project-evolution'];
    function activeMode() { return root.CodeXRAnalysisModeRuntime?.getState?.()?.mode || 'single'; }
    function done(intent, ok, message, extra) { return Object.assign({ ok: ok, intent: intent, message: message }, extra || {}); }

    function captureInitialPose() {
      var rig = doc()?.getElementById?.('rig');
      if (!rig || initialPose) { return; }
      var position = rig.getAttribute?.('position');
      var rotation = rig.getAttribute?.('rotation');
      if (position && typeof position === 'object') {
        initialPose = {
          position: { x: position.x, y: position.y, z: position.z },
          rotation: rotation && typeof rotation === 'object' ? { x: rotation.x, y: rotation.y, z: rotation.z } : { x: 0, y: 0, z: 0 }
        };
      }
    }

    // ---- Modes --------------------------------------------------------------
    function runMode(command) {
      var lang = command.lang;
      var label = MODE_LABELS[command.mode]?.[lang] || command.mode;
      var runtime = root.CodeXRAnalysisModeRuntime;
      if (typeof runtime?.selectModeOption !== 'function') { return done('mode', false, say(lang, 'modeNoRuntime')); }
      if (runtime.isModePaused?.(command.mode) === true) { return pausedResult('mode', lang, command.mode); }
      var state = runtime.getState?.() || {};
      if (state.mode === command.mode && !state.transitioning) {
        return done('mode', true, say(lang, 'modeAlready', { label: label }), { mode: command.mode });
      }
      var result = runtime.selectModeOption(command.mode) || {};
      if (result.ok) { return done('mode', true, say(lang, 'modeOpening', { label: label }), { mode: command.mode }); }
      if (result.reason === 'disabled') { return done('mode', false, say(lang, 'modeDisabled', { label: label, detail: result.detail }), { mode: command.mode }); }
      return done('mode', false, say(lang, 'modeMissing', { label: label }), { mode: command.mode });
    }

    // ---- Playback -----------------------------------------------------------
    function playbackTarget(lang, intent) {
      var mode = activeMode();
      if (mode === 'project-evolution' && root.CodeXRProjectEvolutionRuntime) {
        var evolution = root.CodeXRProjectEvolutionRuntime;
        var evoState = evolution.getState?.() || {};
        if (!(evoState.result?.frames || []).length) { return { error: done(intent, false, say(lang, 'noMovie')) }; }
        return { kind: 'evolution', runtime: evolution, state: evoState, frames: evoState.result.frames.length };
      }
      if (mode === 'agent-flow' && root.CodeXRAgentFlowRuntime) {
        var agent = root.CodeXRAgentFlowRuntime;
        var agentState = agent.getState?.() || {};
        if (!agentState.steps) { return { error: done(intent, false, say(lang, 'noSession')) }; }
        return { kind: 'agent', runtime: agent, state: agentState };
      }
      if (mode === 'forecast' && teamRuntime()?.getTeamState?.().layer) {
        var teamState = teamRuntime().getTeamState();
        return { kind: 'team', runtime: teamRuntime(), state: teamState };
      }
      return { error: done(intent, false, say(lang, 'noPlayback')) };
    }

    var TEAM_SPEEDS = [0.25, 0.5, 1, 2, 4];

    /** The Team layer's replay (#1010): play, pause, speed and the two ends; no real time, no single steps. */
    function runTeamPlayback(command, runtime, state) {
      var lang = command.lang;
      var intent = command.intent;
      if (intent === 'play' || intent === 'pause') {
        var wantPlaying = intent === 'play';
        if (!!state.playing === wantPlaying) { return done(intent, true, say(lang, wantPlaying ? 'alreadyPlaying' : 'alreadyPaused')); }
        if (wantPlaying) { runtime.playTeam(); } else { runtime.pauseTeam(); }
        return done(intent, true, say(lang, wantPlaying ? 'playing' : 'paused'));
      }
      if (intent === 'speed') {
        var next = command.change ? stepSpeed(TEAM_SPEEDS, state.speed, command.change) : Number(command.value);
        if (next === null) { return done(intent, true, say(lang, 'speedLimit', { value: state.speed })); }
        next = TEAM_SPEEDS.reduce(function (best, speed) { return Math.abs(speed - next) < Math.abs(best - next) ? speed : best; }, 1);
        runtime.setTeamSpeed(next);
        return done(intent, true, say(lang, 'speed', { value: next }), { speed: next });
      }
      if (intent === 'seek') {
        var toStart = command.to === 'start';
        runtime.pauseTeam();
        runtime.seekTeam(toStart ? 0 : 1, true);
        return done(intent, true, say(lang, toStart ? 'toStart' : 'toEnd'));
      }
      return done(intent, false, say(lang, intent === 'real-time' ? 'realTimeMissing' : 'noPlayback'));
    }

    function runPlayback(command) {
      var lang = command.lang;
      var intent = command.intent;
      var target = playbackTarget(lang, intent);
      if (target.error) { return target.error; }
      if (target.kind === 'team') { return runTeamPlayback(command, target.runtime, target.state); }
      var runtime = target.runtime;
      var state = target.state;
      var evolution = target.kind === 'evolution';

      if (intent === 'play' || intent === 'pause') {
        var wantPlaying = intent === 'play';
        if (!!state.playing === wantPlaying) { return done(intent, true, say(lang, wantPlaying ? 'alreadyPlaying' : 'alreadyPaused')); }
        if (evolution) { runtime.togglePlay(); } else if (wantPlaying) { runtime.play(); } else { runtime.pause(); }
        return done(intent, true, say(lang, wantPlaying ? 'playing' : 'paused'));
      }
      if (intent === 'speed') {
        var presets = evolution ? EVOLUTION_SPEEDS : AGENT_FLOW_SPEEDS;
        var next = command.change ? stepSpeed(presets, state.speed, command.change) : Number(command.value);
        if (next === null) { return done(intent, true, say(lang, 'speedLimit', { value: state.speed })); }
        next = Math.max(0.25, Math.min(evolution ? 4 : 8, next));
        runtime.setSpeed(next);
        return done(intent, true, say(lang, 'speed', { value: next }), { speed: next });
      }
      if (intent === 'real-time') {
        if (evolution) { return done(intent, false, say(lang, 'realTimeMissing')); }
        runtime.setRealTime(command.enabled !== false);
        return done(intent, true, say(lang, command.enabled !== false ? 'realTimeOn' : 'realTimeOff'));
      }
      if (intent === 'seek') {
        var toStart = command.to === 'start';
        if (evolution) {
          runtime.pause();
          void runtime.seek(toStart ? 0 : target.frames - 1);
        } else {
          runtime.seek(toStart ? -1 : state.steps - 1);
        }
        return done(intent, true, say(lang, toStart ? 'toStart' : 'toEnd'));
      }
      if (intent === 'step') {
        var forward = command.direction > 0;
        if (evolution) { void (forward ? runtime.nextFrame() : runtime.previousFrame()); } else if (forward) { runtime.stepForward(); } else { runtime.stepBack(); }
        return done(intent, true, say(lang, forward ? 'stepForward' : 'stepBack'));
      }
      return done(intent, false, say(lang, 'noPlayback'));
    }

    // ---- Focus by name ------------------------------------------------------
    function dependencyComponent() {
      var graph = doc()?.querySelector?.('[codexr-dependency-graph]');
      return graph?.components?.['codexr-dependency-graph'] || null;
    }

    /** Relative paths of the files the current view draws. */
    function currentFileNames(mode) {
      var names = [];
      if (mode === 'forecast' || mode === 'project-evolution') {
        var listed = (mode === 'forecast' ? root.CodeXRForecastRuntime : root.CodeXRProjectEvolutionRuntime)?.listFiles?.();
        return Array.isArray(listed) ? listed.filter(function (name) { return typeof name === 'string' && name; }) : [];
      }
      if (mode === 'dependency-graph') {
        // The loaded dataset, not the drawn (projected) nodes: a folder
        // collapsed into one card still holds its files, and revealFile()
        // marks that card for them.
        var component = dependencyComponent();
        var graphState = root.CodeXRDependencyGraphRuntime?.getState?.() || {};
        var datasetNodes = graphState.dataset?.nodes || graphState.projectDataset?.nodes;
        var records = Array.isArray(datasetNodes) ? datasetNodes
          : Object.keys(component?.nodes || {}).map(function (key) { return component.nodes[key]?.data; });
        records.forEach(function (data) {
          if (data && !data.external && data.kind === 'file' && data.relativePath) { names.push(data.relativePath); }
        });
        return names;
      }
      var chart = doc()?.getElementById?.('chart');
      var elements = chart?.querySelectorAll ? chart.querySelectorAll('*') : [];
      for (var index = 0; index < elements.length; index++) {
        var raw = elements[index].babiaRawData;
        var label = elements[index].getAttribute?.('babia-name');
        var name = raw && !Array.isArray(raw.children) ? (raw.relativePath || raw.fileName || raw.name) : label;
        if (name && typeof name === 'string') { names.push(name); }
      }
      return names;
    }

    // Marks the file and, on a desktop screen, flies the camera to it (#635,
    // docs/xr/fly-to.md): the table runtime's reveal in the classic analysis
    // and the dependency graph, the runtime's own pin + flight in the
    // forecast city and the evolution movie. In a headset the flight
    // declines and the mark alone stays. { shown, flown }.
    function showFile(mode, file) {
      if (mode === 'forecast') {
        var forecast = root.CodeXRForecastRuntime?.flyToFile?.(file);
        return { shown: !!forecast?.shown, flown: !!forecast?.flight?.flown };
      }
      if (mode === 'project-evolution') {
        var evolution = root.CodeXRProjectEvolutionRuntime?.flyToFiles?.([file], file);
        // The building is there whether or not the camera may fly (a headset).
        return { shown: !!evolution && evolution.files > 0, flown: !!evolution?.flown };
      }
      var sceneReveal = root.CodeXRSceneReveal;
      if (typeof sceneReveal?.focus === 'function') {
        var focused = sceneReveal.focus(file);
        return { shown: focused?.shown === true, flown: !!focused?.flight?.flown };
      }
      return { shown: typeof sceneReveal?.reveal === 'function' && sceneReveal.reveal(file) === true, flown: false };
    }

    function runFocus(command) {
      var lang = command.lang;
      var mode = activeMode();
      if (FOCUS_MODES.indexOf(mode) === -1) { return done('focus', false, say(lang, 'focusMode')); }
      var files = currentFileNames(mode);
      if (!files.length) { return done('focus', false, say(lang, 'focusNoData')); }
      var candidates = grammar.buildNameCandidates(files);
      var match = grammar.matchName(command.query, candidates, { kind: command.kind || undefined }).best;
      if (!match) { return done('focus', false, say(lang, 'focusNotFound', { query: command.query })); }
      var file = match.kind === 'file' ? match.path
        : candidates.find(function (candidate) { return candidate.kind === 'file' && candidate.path.indexOf(match.path + '/') === 0; })?.path;
      var outcome = file ? showFile(mode, file) : { shown: false, flown: false };
      if (!outcome.shown) { return done('focus', false, say(lang, 'focusHidden', { path: match.path }), { path: match.path }); }
      var message = match.kind === 'file'
        ? say(lang, outcome.flown ? 'flying' : 'focused', { path: match.path })
        : say(lang, outcome.flown ? 'flyingFolder' : 'focusedFolder', { path: match.path, file: file.split('/').pop() });
      return done('focus', true, message, { path: match.path, kind: match.kind, revealed: file, flown: outcome.flown });
    }

    // #1002: a question to a building (drill-down runtime, buildingTalk.js).
    // A name is matched against the buildings on show like a focus; without
    // one the building pinned or asked last answers.
    var ASK_MODES = ['single', 'drill-down'];

    function runAsk(command) {
      var lang = command.lang;
      var drill = root.CodeXRDrillDownRuntime;
      // #1119: paused to focus on Agent Flow.
      if (root.CodeXRAnalysisModeRuntime?.isModePaused?.('buildingTalk') === true) { return done('ask', false, say(lang, 'askPaused'), { paused: true }); }
      if (typeof drill?.askBuilding !== 'function') { return done('ask', false, say(lang, 'askUnavailable')); }
      if (ASK_MODES.indexOf(activeMode()) === -1) { return done('ask', false, say(lang, 'askMode')); }
      var target = null;
      if (command.query) {
        var files = drill.talk?.files?.() || [];
        if (!files.length) { return done('ask', false, say(lang, 'askNoData')); }
        var match = grammar.matchName(command.query, grammar.buildNameCandidates(files), { kind: 'file' }).best;
        if (!match || match.kind !== 'file') { return done('ask', false, say(lang, 'focusNotFound', { query: command.query })); }
        target = match.path;
      }
      // Without a name the question is the whole sentence: keep it as said (accents, question marks).
      var question = command.query ? command.question : (command.heard || command.question);
      var result = drill.askBuilding({ path: target, question: question, lang: lang, source: 'voice' }) || {};
      return done('ask', result.ok === true, result.message || '', { path: result.path || target });
    }

    // ---- View ---------------------------------------------------------------
    function resetLook() {
      var look = doc()?.getElementById?.('head')?.components?.['look-controls'];
      if (look?.pitchObject && look?.yawObject) {
        look.pitchObject.rotation.x = 0;
        look.yawObject.rotation.y = 0;
      }
    }

    function runResetView(command) {
      // A running Briefing tour hands the camera back first (#646).
      if (tourActive()) { forecastTour().stopTour(); }
      root.CodeXRCommonRuntime?.cancelCameraFlight?.();
      root.CodeXRSceneReveal?.clear?.();
      resetLook();
      if (activeMode() === 'dependency-graph' && typeof root.CodeXRDependencyGraphRuntime?.resetView === 'function') {
        root.CodeXRDependencyGraphRuntime.resetView();
      } else if (initialPose) {
        var rig = doc()?.getElementById?.('rig');
        var scene = doc()?.querySelector?.('a-scene');
        var immersive = !!(scene?.is?.('vr-mode') || scene?.is?.('ar-mode'));
        var current = rig?.getAttribute?.('position') || {};
        // In a headset the device's floor pose owns the height: only x/z and heading return.
        var y = immersive && typeof current.y === 'number' ? current.y : initialPose.position.y;
        // In AR the spot is the rig's AR recenter spot, facing ahead (codexr-immersive-rig), never the desktop spawn (#707).
        var adapter = rig?.components?.['codexr-immersive-rig']?.data;
        var arSpot = scene?.is?.('ar-mode') && adapter && adapter.arRecenter !== false
          && Number.isFinite(adapter.arX) && Number.isFinite(adapter.arZ);
        rig?.setAttribute?.('position', (arSpot ? adapter.arX : initialPose.position.x) + ' ' + y + ' ' + (arSpot ? adapter.arZ : initialPose.position.z));
        rig?.setAttribute?.('rotation', arSpot ? '0 0 0' : initialPose.rotation.x + ' ' + initialPose.rotation.y + ' ' + initialPose.rotation.z);
      }
      return done('reset-view', true, say(command.lang, 'resetView'));
    }

    function runOverlay(command) {
      var lang = command.lang;
      if (command.target === 'legends') {
        if (command.state === true) { return done('overlay', true, say(lang, 'legendsHint')); }
        root.CodeXRSceneReveal?.clear?.();
        dependencyComponent()?.hideAllLegends?.();
        var legends = doc()?.querySelectorAll?.('.babiaxrLegend') || [];
        Array.prototype.forEach.call(legends, function (legend) { legend.parentNode?.removeChild?.(legend); });
        return done('overlay', true, say(lang, 'legendsHidden'));
      }
      var name = OVERLAY_LABELS[command.target]?.[lang] || command.target;
      var agent = root.CodeXRAgentFlowRuntime;
      if (activeMode() !== 'agent-flow' || typeof agent?.setToggle !== 'function') {
        return done('overlay', false, say(lang, 'overlayMode', { name: name }));
      }
      var toggles = agent.getState?.()?.toggles || {};
      var enabled = command.state === 'toggle' ? !toggles[command.target] : command.state === true;
      agent.setToggle(command.target, enabled);
      return done('overlay', true, say(lang, enabled ? 'overlayOn' : 'overlayOff', { name: name }), { target: command.target, enabled: enabled });
    }

    // ---- Briefing tour (#646) ------------------------------------------------
    /** #1113: an analysis paused to focus on Agent Flow says so instead of "not available". */
    function pausedResult(intent, lang, mode) {
      var label = MODE_LABELS[mode]?.[lang] || mode;
      return done(intent, false, say(lang, 'modePaused', { label: label }), { mode: mode, paused: true });
    }

    function forecastPaused() {
      return root.CodeXRAnalysisModeRuntime?.isModePaused?.('forecast') === true;
    }

    function forecastTour() {
      var forecast = root.CodeXRForecastRuntime;
      return typeof forecast?.startTour === 'function' ? forecast : null;
    }

    function tourActive() {
      return forecastTour()?.getTourState?.()?.active === true;
    }

    /** The newcomer tour (#1011) runs on the same engine: its own name in the messages. */
    function tourWord(key) {
      return forecastTour()?.getTourState?.()?.source === 'team' ? key + 'Team' : key;
    }

    function tourStopMessage(lang) {
      var tourState = forecastTour().getTourState();
      return say(lang, 'tourStop', { n: tourState.index + 1, count: tourState.total, title: tourState.title });
    }

    var TOUR_REASONS = { opening: 'tourOpening', loading: 'tourWaiting', 'no-briefing': 'tourWaiting', unavailable: 'tourUnavailable', immersive: 'tourImmersive', empty: 'tourEmpty', 'no-camera': 'tourNoCamera' };

    function runTour(command) {
      var lang = command.lang;
      if (forecastPaused()) { return pausedResult('tour', lang, 'forecast'); }
      var forecast = forecastTour();
      if (!forecast) { return done('tour', false, say(lang, 'tourUnavailable')); }
      if (command.action === 'start') {
        var result = forecast.startTour() || {};
        if (result.started) { return done('tour', true, say(lang, 'tourStarted', { count: result.stops }), { action: 'start' }); }
        return done('tour', !!result.pending, say(lang, TOUR_REASONS[result.reason] || 'tourUnavailable'), { action: 'start', reason: result.reason });
      }
      if (!tourActive()) { return done('tour', false, say(lang, 'tourNotRunning'), { action: command.action }); }
      if (command.action === 'stop') {
        var stoppedKey = tourWord('tourStopped');
        forecast.stopTour();
        return done('tour', true, say(lang, stoppedKey), { action: 'stop' });
      }
      if (command.action === 'previous') { forecast.previousStop(); } else { forecast.nextStop(); }
      if (!tourActive()) { return done('tour', true, say(lang, 'tourStopped'), { action: command.action }); }
      return done('tour', true, tourStopMessage(lang), { action: command.action });
    }

    /** While a tour runs, "next", "back", "pause" and "play" drive it instead of a timeline. */
    function routeToTour(command) {
      if (['step', 'play', 'pause'].indexOf(command.intent) === -1 || !tourActive()) { return null; }
      var forecast = forecastTour();
      if (command.intent === 'pause') { forecast.pauseTour(); return done('pause', true, say(command.lang, tourWord('tourPaused')), { tour: true }); }
      if (command.intent === 'play') { forecast.resumeTour(); return done('play', true, say(command.lang, tourWord('tourResumed')), { tour: true }); }
      if (command.direction < 0) { forecast.previousStop(); } else { forecast.nextStop(); }
      if (!tourActive()) { return done('step', true, say(command.lang, 'tourStopped'), { tour: true }); }
      return done('step', true, tourStopMessage(command.lang), { tour: true });
    }

    // ---- Team ghosts (#1013) -------------------------------------------------
    var NEWCOMER_REASONS = { opening: 'newcomerOpening', loading: 'newcomerWaiting', 'no-team': 'newcomerWaiting', unavailable: 'teamUnavailable', immersive: 'tourImmersive', empty: 'tourEmpty', 'no-camera': 'tourNoCamera' };

    function teamRuntime() {
      var forecast = root.CodeXRForecastRuntime;
      return typeof forecast?.playTeam === 'function' ? forecast : null;
    }

    var TEAM_REASONS = { opening: 'teamOpening', loading: 'teamOpening', 'no-team': 'teamMissing', unavailable: 'teamUnavailable' };

    function runTeam(command) {
      var lang = command.lang;
      if (forecastPaused()) { return pausedResult('team', lang, 'forecast'); }
      var forecast = teamRuntime();
      if (!forecast) { return done('team', false, say(lang, 'teamUnavailable')); }
      if (command.action === 'tour') {
        var result = forecast.startNewcomerTour() || {};
        if (result.started) { return done('team', true, say(lang, 'newcomerStarted', { count: result.stops }), { action: 'tour' }); }
        return done('team', !!result.pending, say(lang, NEWCOMER_REASONS[result.reason] || 'teamUnavailable'), { action: 'tour', reason: result.reason });
      }
      if (command.action === 'follow') {
        if (activeMode() !== 'forecast' || !forecast.getTeamState?.().available) { return done('team', false, say(lang, 'teamMissing'), { action: 'follow' }); }
        forecast.setLayer('team');
        if (command.who === null || command.who === undefined) {
          forecast.followGhost(null);
          return done('team', true, say(lang, 'teamFollowNobody'), { action: 'follow' });
        }
        if (!forecast.followGhost(String(command.who))) { return done('team', false, say(lang, 'teamFollowUnknown', { who: command.who }), { action: 'follow' }); }
        return done('team', true, say(lang, 'teamFollow', { who: command.who }), { action: 'follow' });
      }
      // show / replay: the runtime opens the forecast and waits for what is missing.
      var replay = command.action === 'replay';
      var shown = forecast.showTeam({ replay: replay }) || {};
      if (shown.shown) { return done('team', true, say(lang, replay ? 'teamReplay' : 'teamShown'), { action: command.action }); }
      var key = TEAM_REASONS[shown.reason] || 'teamUnavailable';
      return done('team', key === 'teamOpening', say(lang, key), { action: command.action, reason: shown.reason });
    }

    function runHelp(command) {
      if (command.open === false) { helpHooks.hideHelp?.(); return done('help', true, say(command.lang, 'helpClosed')); }
      helpHooks.showHelp?.(command.lang);
      return done('help', true, say(command.lang, 'helpOpen'));
    }

    // #682: the Director camera, the panel's own "Director (C)" button.
    function runDirector(command) {
      var lang = command.lang;
      var agent = root.CodeXRAgentFlowRuntime;
      if (activeMode() !== 'agent-flow' || typeof agent?.setDirector !== 'function') { return done('director', false, say(lang, 'directorMode')); }
      var enabled = command.enabled !== false;
      var now = agent.setDirector(enabled);
      if (enabled && now !== true) { return done('director', false, say(lang, 'directorImmersive'), { enabled: false }); }
      return done('director', true, say(lang, enabled ? 'directorOn' : 'directorOff'), { enabled: enabled });
    }

    // #682: AI interpretation on/off; the consent lives in registration.js.
    function runAi(command) {
      var enabled = command.enabled !== false;
      var state = helpHooks.setAiInterpretation?.(enabled);
      if (enabled && state === 'asking') { return done('ai', true, say(command.lang, 'aiAsk'), { enabled: false, asking: true }); }
      return done('ai', true, say(command.lang, enabled ? 'aiOn' : 'aiOff'), { enabled: enabled });
    }

    var HANDLERS = {
      'mode': runMode,
      'play': runPlayback,
      'pause': runPlayback,
      'speed': runPlayback,
      'real-time': runPlayback,
      'seek': runPlayback,
      'step': runPlayback,
      'focus': runFocus,
      'ask': runAsk,
      'reset-view': runResetView,
      'overlay': runOverlay,
      'help': runHelp,
      'tour': runTour,
      'team': runTeam,
      'director': runDirector,
      'ai': runAi
    };

    /** Runs one parsed command; never throws. */
    function execute(command) {
      if (!command) { return null; }
      captureInitialPose();
      var handler = HANDLERS[command.intent];
      if (!handler) { return done('unknown', false, say(command.lang, 'unknown', { heard: command.heard })); }
      try {
        return routeToTour(command) || handler(command);
      } catch (error) {
        root.console?.warn?.('[CodeXR][Voice] Command failed', command, error);
        return done(command.intent, false, say(command.lang, 'failed', { detail: error?.message || String(error) }));
      }
    }

    return { execute: execute, captureInitialPose: captureInitialPose, currentFileNames: currentFileNames };
  }
