/**
 * #619 voice commands, the scene runtime (templates/components/codexr/voice):
 * the grammar (English and Spanish, fuzzy), the name matcher, the executor
 * (every intent lands on the call the controller panel makes) and the
 * Web Speech listener. Loaded without a document, so nothing mounts.
 * The browser path is test/runners/run-voice-harness.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('voice', 'codexrVoiceRuntime.js');

function loadRuntime(globals = {}) {
    const sandbox = Object.assign({
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0,
        clearTimeout: () => {},
    }, globals);
    sandbox.window = sandbox;
    vm.runInNewContext(source, sandbox, { filename: 'codexrVoiceRuntime.js' });
    return sandbox.CodeXRVoiceRuntime;
}

const runtime = loadRuntime();
const { grammar } = runtime;

function parse(text) {
    const result = grammar.parseCommand(text);
    if (!result) { return result; }
    const rest = { ...result };
    for (const key of ['heard', 'text', 'match', 'corrected', 'score']) { delete rest[key]; }
    return JSON.parse(JSON.stringify(rest));
}

test('normalisation drops case, accents and punctuation but keeps dots inside names', () => {
    assert.equal(grammar.normalizeSpeech('¿Qué PUEDO decir?'), 'que puedo decir');
    assert.equal(grammar.normalizeSpeech('Focus on parser.ts.'), 'focus on parser.ts');
    assert.equal(grammar.normalizeSpeech('  Show   dependency-graph!  '), 'show dependency graph');
    assert.equal(grammar.numbersToDigits('speed one point five'), 'speed 1.5');
    assert.equal(grammar.numbersToDigits('velocidad uno y medio'), 'velocidad 1.5');
    assert.equal(grammar.parseCommand('   '), null);
});

test('mode switches, English and Spanish, with and without a trigger', () => {
    const cases = [
        ['show dependency graph', 'dependency-graph', 'en'],
        ['Dependency graph.', 'dependency-graph', 'en'],
        ['switch to the project evolution', 'project-evolution', 'en'],
        ['open historical comparison', 'historical-compare', 'en'],
        ['go back to the classic view', 'single', 'en'],
        ['normal analysis', 'single', 'en'],
        ['show me the graph', 'dependency-graph', 'en'],
        ['agent flow', 'agent-flow', 'en'],
        ['show the movie', 'project-evolution', 'en'],
        ['please open the dependencies', 'dependency-graph', 'en'],
        ['Muestra el grafo de dependencias', 'dependency-graph', 'es'],
        ['cambia a la evolución del proyecto', 'project-evolution', 'es'],
        ['comparación histórica', 'historical-compare', 'es'],
        ['vuelve al análisis clásico', 'single', 'es'],
        ['flujo de agentes', 'agent-flow', 'es'],
        ['abre la película', 'project-evolution', 'es'],
        ['show the code forecast', 'forecast', 'en'],
        ['open the risk map', 'forecast', 'en'],
        ['muestra el pronóstico', 'forecast', 'es'],
        ['show the alternative futures', 'futures', 'en'],
        ['muestra los futuros alternativos', 'futures', 'es'],
    ];
    for (const [text, mode, lang] of cases) {
        assert.deepEqual(parse(text), { intent: 'mode', lang, mode }, text);
    }
});

test('playback: play, pause, step and seek in both languages', () => {
    assert.deepEqual(parse('play'), { intent: 'play', lang: 'en' });
    assert.deepEqual(parse('Play the movie'), { intent: 'play', lang: 'en' });
    assert.deepEqual(parse('resume'), { intent: 'play', lang: 'en' });
    assert.deepEqual(parse('Reproduce'), { intent: 'play', lang: 'es' });
    assert.deepEqual(parse('dale'), { intent: 'play', lang: 'es' });
    assert.deepEqual(parse('pause'), { intent: 'pause', lang: 'en' });
    assert.deepEqual(parse('stop'), { intent: 'pause', lang: 'en' });
    assert.deepEqual(parse('Pausa.'), { intent: 'pause', lang: 'es' });
    assert.deepEqual(parse('detente'), { intent: 'pause', lang: 'es' });
    assert.deepEqual(parse('jump to start'), { intent: 'seek', lang: 'en', to: 'start' });
    assert.deepEqual(parse('rewind'), { intent: 'seek', lang: 'en', to: 'start' });
    assert.deepEqual(parse('go to the end'), { intent: 'seek', lang: 'en', to: 'end' });
    assert.deepEqual(parse('al principio'), { intent: 'seek', lang: 'es', to: 'start' });
    assert.deepEqual(parse('salta al final'), { intent: 'seek', lang: 'es', to: 'end' });
    assert.deepEqual(parse('next frame'), { intent: 'step', lang: 'en', direction: 1 });
    assert.deepEqual(parse('step back'), { intent: 'step', lang: 'en', direction: -1 });
    assert.deepEqual(parse('siguiente'), { intent: 'step', lang: 'es', direction: 1 });
    assert.deepEqual(parse('anterior'), { intent: 'step', lang: 'es', direction: -1 });
});

test('speed: relative, named and numeric (digits or words), real time on and off', () => {
    assert.deepEqual(parse('faster'), { intent: 'speed', lang: 'en', change: 'faster' });
    assert.deepEqual(parse('slow down'), { intent: 'speed', lang: 'en', change: 'slower' });
    assert.deepEqual(parse('más rápido'), { intent: 'speed', lang: 'es', change: 'faster' });
    assert.deepEqual(parse('mas lento'), { intent: 'speed', lang: 'es', change: 'slower' });
    assert.deepEqual(parse('speed two'), { intent: 'speed', lang: 'en', value: 2 });
    assert.deepEqual(parse('set speed to 4'), { intent: 'speed', lang: 'en', value: 4 });
    assert.deepEqual(parse('2x'), { intent: 'speed', lang: 'en', value: 2 });
    assert.deepEqual(parse('one point five x'), { intent: 'speed', lang: 'en', value: 1.5 });
    assert.deepEqual(parse('half speed'), { intent: 'speed', lang: 'en', value: 0.5 });
    assert.deepEqual(parse('normal speed'), { intent: 'speed', lang: 'en', value: 1 });
    assert.deepEqual(parse('velocidad dos'), { intent: 'speed', lang: 'es', value: 2 });
    assert.deepEqual(parse('velocidad uno y medio'), { intent: 'speed', lang: 'es', value: 1.5 });
    assert.deepEqual(parse('a media velocidad'), { intent: 'speed', lang: 'es', value: 0.5 });
    assert.deepEqual(parse('real time'), { intent: 'real-time', lang: 'en', enabled: true });
    assert.deepEqual(parse('turn off real time'), { intent: 'real-time', lang: 'en', enabled: false });
    assert.deepEqual(parse('tiempo real'), { intent: 'real-time', lang: 'es', enabled: true });
    assert.deepEqual(parse('desactiva el tiempo real'), { intent: 'real-time', lang: 'es', enabled: false });
});

test('focus by name: the rest of the utterance is the name, spoken separators become characters', () => {
    assert.deepEqual(parse('focus on parser'), { intent: 'focus', lang: 'en', query: 'parser', kind: null });
    assert.deepEqual(parse('fly to analysis mode runtime'), { intent: 'focus', lang: 'en', query: 'analysis mode runtime', kind: null });
    assert.deepEqual(parse('go to parser dot ts'), { intent: 'focus', lang: 'en', query: 'parser.ts', kind: null });
    assert.deepEqual(parse('find the src folder'), { intent: 'focus', lang: 'en', query: 'src', kind: 'folder' });
    assert.deepEqual(parse('Enfoca el archivo parser punto ts'), { intent: 'focus', lang: 'es', query: 'parser.ts', kind: 'file' });
    assert.deepEqual(parse('busca la carpeta core'), { intent: 'focus', lang: 'es', query: 'core', kind: 'folder' });
    assert.deepEqual(parse('llévame a main'), { intent: 'focus', lang: 'es', query: 'main', kind: null });
});

test('view: reset, labels/legends and the agent flow overlays; help', () => {
    assert.deepEqual(parse('reset view'), { intent: 'reset-view', lang: 'en' });
    assert.deepEqual(parse('recenter'), { intent: 'reset-view', lang: 'en' });
    assert.deepEqual(parse('restablece la vista'), { intent: 'reset-view', lang: 'es' });
    assert.deepEqual(parse('centra la cámara'), { intent: 'reset-view', lang: 'es' });
    assert.deepEqual(parse('hide labels'), { intent: 'overlay', lang: 'en', target: 'legends', state: false });
    assert.deepEqual(parse('oculta las etiquetas'), { intent: 'overlay', lang: 'es', target: 'legends', state: false });
    assert.deepEqual(parse('show heat map'), { intent: 'overlay', lang: 'en', target: 'heat', state: true });
    assert.deepEqual(parse('heat on'), { intent: 'overlay', lang: 'en', target: 'heat', state: true });
    assert.deepEqual(parse('toggle trail'), { intent: 'overlay', lang: 'en', target: 'trail', state: 'toggle' });
    assert.deepEqual(parse('quita la estela'), { intent: 'overlay', lang: 'es', target: 'trail', state: false });
    assert.deepEqual(parse('see through off'), { intent: 'overlay', lang: 'en', target: 'seeThrough', state: false });
    assert.deepEqual(parse('what can I say?'), { intent: 'help', lang: 'en', open: true });
    assert.deepEqual(parse('¿Qué puedo decir?'), { intent: 'help', lang: 'es', open: true });
    assert.deepEqual(parse('close help'), { intent: 'help', lang: 'en', open: false });
    assert.deepEqual(parse('cierra la ayuda'), { intent: 'help', lang: 'es', open: false });
});

test('fuzzy: misspelt words are corrected, near phrases snap, nonsense stays unknown', () => {
    const misheard = grammar.parseCommand('show dependancy graf');
    assert.equal(misheard.intent, 'mode');
    assert.equal(misheard.mode, 'dependency-graph');
    assert.notEqual(misheard.match, 'exact');
    const pase = grammar.parseCommand('pase');
    assert.equal(pase.intent, 'pause');
    assert.equal(pase.match, 'fuzzy');
    assert.equal(grammar.parseCommand('evolucion del projecto').mode, 'project-evolution');
    const nonsense = grammar.parseCommand('the weather is nice today');
    assert.equal(nonsense.intent, 'unknown');
    assert.equal(nonsense.heard, 'the weather is nice today');
    assert.equal(grammar.parseCommand('hace buen tiempo hoy').lang, 'es');
});

test('help sections hold only phrases the grammar understands', () => {
    for (const section of grammar.HELP_SECTIONS) {
        for (const lang of ['en', 'es']) {
            for (const phrase of section[lang]) {
                const parsed = grammar.parseCommand(phrase);
                assert.notEqual(parsed.intent, 'unknown', `${lang}: "${phrase}"`);
                assert.equal(parsed.match, 'exact', `${lang}: "${phrase}" must parse exactly`);
            }
        }
    }
});

test('name matcher: words of camelCase, extensions, folders, typos and parent-folder context', () => {
    const candidates = grammar.buildNameCandidates([
        'src/core/parser.ts', 'src/core/parserUtils.ts', 'test/parser.test.cjs',
        'templates/components/codexr/analysis-mode/analysisModeRuntime.js', 'src/app/main.ts', 'src/ui/main.ts',
    ]);
    assert.ok(candidates.some((c) => c.kind === 'folder' && c.path === 'src/core'));
    const best = (query, options) => grammar.matchName(query, candidates, options).best?.path || null;
    assert.equal(best('parser'), 'src/core/parser.ts');
    assert.equal(best('parser.ts'), 'src/core/parser.ts');
    assert.equal(best('parser utils'), 'src/core/parserUtils.ts');
    assert.equal(best('parcer'), 'src/core/parser.ts');
    assert.equal(best('analysis mode runtime'), 'templates/components/codexr/analysis-mode/analysisModeRuntime.js');
    assert.equal(best('ui main'), 'src/ui/main.ts');
    assert.equal(best('core', { kind: 'folder' }), 'src/core');
    assert.equal(best('src'), 'src');
    assert.equal(best('completely unrelated'), null);
    assert.deepEqual([...grammar.nameWords('analysisModeRuntime.test.cjs')], ['analysis', 'mode', 'runtime', 'test', 'cjs']);
});

// ---- Executor -----------------------------------------------------------------

function fakeScene({ mode = 'single', options = [], evolution, agent, reveal, chartNames = [] } = {}) {
    const calls = [];
    const record = (name) => (...args) => { calls.push([name, ...args]); return true; };
    const chartElements = chartNames.map((name) => ({ babiaRawData: { relativePath: name }, getAttribute: () => null }));
    const document = {
        getElementById: (id) => (id === 'chart' ? { querySelectorAll: () => chartElements } : null),
        querySelector: () => null,
        querySelectorAll: () => [],
    };
    const globals = {
        document: undefined, // set after load: nothing mounts
        CodeXRAnalysisModeRuntime: {
            getState: () => ({ mode, transitioning: false }),
            selectModeOption: (id) => {
                calls.push(['selectModeOption', id]);
                const option = options.find((o) => o.id === id);
                if (!option) { return { ok: false, reason: 'missing' }; }
                if (option.disabled) { return { ok: false, reason: 'disabled', detail: option.reason }; }
                return { ok: true, id };
            },
        },
        CodeXRSceneReveal: { reveal: reveal || ((p) => { calls.push(['reveal', p]); return true; }), clear: record('revealClear') },
    };
    if (evolution) {
        globals.CodeXRProjectEvolutionRuntime = {
            getState: () => evolution,
            togglePlay: record('evo.togglePlay'), setSpeed: record('evo.setSpeed'), pause: record('evo.pause'),
            seek: record('evo.seek'), nextFrame: record('evo.nextFrame'), previousFrame: record('evo.previousFrame'),
        };
    }
    if (agent) {
        globals.CodeXRAgentFlowRuntime = {
            getState: () => agent,
            play: record('agent.play'), pause: record('agent.pause'), setSpeed: record('agent.setSpeed'),
            setRealTime: record('agent.setRealTime'), seek: record('agent.seek'), stepForward: record('agent.stepForward'),
            stepBack: record('agent.stepBack'), setToggle: record('agent.setToggle'),
        };
    }
    const loaded = loadRuntime(globals);
    return { runtime: loaded, calls, document, globals };
}

function executorFor(scene, hooks) {
    // The executor reads root.document lazily: hand it a window whose document is the fake one.
    const root = Object.assign({}, scene.globals, { document: scene.document, console: { warn() {} } });
    return scene.runtime.__testing.createVoiceExecutor(root, hooks || {});
}

function run(executor, text) {
    return executor.execute(grammar.parseCommand(text));
}

test('mode commands go through the selector option, with its disabled reason', () => {
    const scene = fakeScene({ options: [{ id: 'dependency-graph' }, { id: 'project-evolution', disabled: true, reason: 'Needs a Git repository.' }] });
    const executor = executorFor(scene);
    const opened = run(executor, 'show dependency graph');
    assert.equal(opened.ok, true);
    assert.equal(opened.message, 'Opening Dependency graph');
    assert.deepEqual(scene.calls.at(-1), ['selectModeOption', 'dependency-graph']);
    const refused = run(executor, 'evolución del proyecto');
    assert.equal(refused.ok, false);
    assert.equal(refused.message, 'la evolución del proyecto no está disponible: Needs a Git repository.');
    assert.equal(run(executor, 'agent flow').message, 'Agent flow is not available in this scene');
    assert.equal(run(executor, 'classic analysis').message, 'Already showing Normal analysis');
});

test('project evolution playback uses the panel transport and its speed presets', () => {
    const scene = fakeScene({ mode: 'project-evolution', evolution: { playing: false, speed: 1, result: { frames: [{}, {}, {}] } } });
    const executor = executorFor(scene);
    assert.equal(run(executor, 'play').message, 'Playing');
    assert.deepEqual(scene.calls.at(-1), ['evo.togglePlay']);
    assert.equal(run(executor, 'faster').message, 'Speed 2x');
    assert.deepEqual(scene.calls.at(-1), ['evo.setSpeed', 2]);
    assert.equal(run(executor, 'mas lento').message, 'Velocidad 0.5x');
    run(executor, 'jump to end');
    assert.deepEqual(scene.calls.slice(-2), [['evo.pause'], ['evo.seek', 2]]);
    run(executor, 'next');
    assert.deepEqual(scene.calls.at(-1), ['evo.nextFrame']);
    assert.equal(run(executor, 'real time').ok, false, 'real time is an agent flow setting');
    assert.equal(run(executor, 'pause').message, 'Already paused');
});

test('agent flow playback uses the playback machine; overlays use setToggle', () => {
    const scene = fakeScene({ mode: 'agent-flow', agent: { steps: 12, playing: true, speed: 4, toggles: { trail: true, heat: false } } });
    const executor = executorFor(scene);
    assert.equal(run(executor, 'pausa').message, 'En pausa');
    assert.deepEqual(scene.calls.at(-1), ['agent.pause']);
    assert.equal(run(executor, 'faster').message, 'Already at 4x');
    assert.equal(run(executor, 'speed 2').message, 'Speed 2x');
    run(executor, 'turn off real time');
    assert.deepEqual(scene.calls.at(-1), ['agent.setRealTime', false]);
    run(executor, 'jump to start');
    assert.deepEqual(scene.calls.at(-1), ['agent.seek', -1]);
    run(executor, 'go to the end');
    assert.deepEqual(scene.calls.at(-1), ['agent.seek', 11]);
    run(executor, 'step back');
    assert.deepEqual(scene.calls.at(-1), ['agent.stepBack']);
    assert.equal(run(executor, 'show heat map').message, 'Heat on');
    assert.deepEqual(scene.calls.at(-1), ['agent.setToggle', 'heat', true]);
    run(executor, 'toggle trail');
    assert.deepEqual(scene.calls.at(-1), ['agent.setToggle', 'trail', false]);
});

test('playback outside a timeline mode, or before data exists, explains itself', () => {
    assert.equal(run(executorFor(fakeScene({ mode: 'single' })), 'play').message, 'Playback works in project evolution, agent flow and the Team layer of the Code forecast');
    assert.equal(run(executorFor(fakeScene({ mode: 'project-evolution', evolution: { result: null } })), 'play').message, 'Generate a project evolution movie first');
    assert.equal(run(executorFor(fakeScene({ mode: 'agent-flow', agent: { steps: 0 } })), 'reproduce').message, 'Abre primero una sesión de agente');
    assert.equal(run(executorFor(fakeScene({ mode: 'agent-flow', agent: { steps: 3 } })), 'hide trail').ok, true);
    assert.equal(run(executorFor(fakeScene({ mode: 'single' })), 'show heat map').ok, false);
});

test('focus finds the file among the chart names and reveals it like the editor does', () => {
    const scene = fakeScene({ chartNames: ['src/core/parser.ts', 'src/core/lexer.ts', 'src/app/main.ts'] });
    const executor = executorFor(scene);
    const result = run(executor, 'focus on parser');
    assert.equal(result.ok, true);
    assert.equal(result.message, 'Focused on src/core/parser.ts');
    assert.deepEqual(scene.calls.at(-1), ['reveal', 'src/core/parser.ts']);
    const folder = run(executor, 'busca la carpeta app');
    assert.equal(folder.ok, true);
    assert.equal(folder.message, 'Carpeta src/app: se muestra main.ts');
    assert.equal(run(executor, 'focus on banana').message, 'No file or folder sounds like "banana"');
    const hidden = executorFor(fakeScene({ chartNames: ['a.ts'], reveal: () => false }));
    assert.equal(run(hidden, 'focus on a.ts').ok, false);
    assert.equal(run(executorFor(fakeScene({ mode: 'project-evolution' })), 'focus on parser').ok, false);
});

test('focus flies the camera where the runtime can (#635): reveal + flight, forecast city, evolution movie', () => {
    const scene = fakeScene({ chartNames: ['src/core/parser.ts', 'src/app/main.ts'] });
    scene.globals.CodeXRSceneReveal.focus = (p) => { scene.calls.push(['focus', p]); return { shown: true, flight: { flown: true, reason: 'flying' } }; };
    const flying = run(executorFor(scene), 'fly to parser');
    assert.equal(flying.message, 'Flying to src/core/parser.ts');
    assert.equal(flying.flown, true);
    assert.deepEqual(scene.calls.at(-1), ['focus', 'src/core/parser.ts']);
    // In a headset the flight declines: the marker alone, the old message.
    scene.globals.CodeXRSceneReveal.focus = () => ({ shown: true, flight: { flown: false, reason: 'immersive' } });
    assert.equal(run(executorFor(scene), 'vuela a la carpeta app').message, 'Carpeta src/app: se muestra main.ts');

    const forecast = fakeScene({ mode: 'forecast' });
    forecast.globals.CodeXRForecastRuntime = {
        listFiles: () => ['src/risky/engine.ts', 'src/ok.ts'],
        flyToFile: (p) => { forecast.calls.push(['forecast.flyToFile', p]); return { shown: true, flight: { flown: true } }; },
    };
    assert.equal(run(executorFor(forecast), 'focus on engine').message, 'Flying to src/risky/engine.ts');
    assert.deepEqual(forecast.calls.at(-1), ['forecast.flyToFile', 'src/risky/engine.ts']);

    const evolution = fakeScene({ mode: 'project-evolution', evolution: { result: { frames: [{}] } } });
    evolution.globals.CodeXRProjectEvolutionRuntime.listFiles = () => ['lib/core/store.js'];
    evolution.globals.CodeXRProjectEvolutionRuntime.flyToFiles = (files) => { evolution.calls.push(['evo.flyToFiles', files]); return { flown: true, files: 1 }; };
    assert.equal(run(executorFor(evolution), 'llévame a store').message, 'Volando a lib/core/store.js');
    assert.equal(JSON.stringify(evolution.calls.at(-1)), JSON.stringify(['evo.flyToFiles', ['lib/core/store.js']]));
    assert.equal(run(executorFor(fakeScene({ mode: 'agent-flow', agent: { steps: 1 } })), 'focus on parser').message,
        'Focus works in the classic analysis, the dependency graph, the forecast and project evolution');
});

test('help and unknown commands', () => {
    let shown = null;
    const executor = executorFor(fakeScene(), { showHelp: (lang) => { shown = lang; }, hideHelp: () => { shown = 'closed'; } });
    assert.equal(run(executor, 'ayuda').ok, true);
    assert.equal(shown, 'es');
    run(executor, 'close help');
    assert.equal(shown, 'closed');
    const unknown = run(executor, 'the weather is nice');
    assert.equal(unknown.ok, false);
    assert.match(unknown.message, /^No command in "the weather is nice"/);
});

test('the first alternative that is a command wins', () => {
    const picked = runtime.__testing.pickCommand(['show the pendency craft', 'show dependency graph']);
    assert.equal(picked.mode, 'dependency-graph');
    assert.equal(runtime.__testing.pickCommand(['nothing here']).intent, 'unknown');
});

// ---- Listener -------------------------------------------------------------------

function fakeRecognitionClass(log) {
    return class FakeRecognition {
        constructor() { log.instances.push(this); }
        start() { log.started += 1; this.onstart?.(); }
        stop() { this.onend?.(); }
        abort() { this.onend?.(); }
        emit(transcripts, isFinal) {
            const result = transcripts.map((transcript) => ({ transcript }));
            result.isFinal = isFinal;
            this.onresult?.({ resultIndex: 0, results: [result] });
        }
    };
}

test('the listener streams interim text, delivers the final alternatives once and reports errors', () => {
    const log = { instances: [], started: 0 };
    const events = [];
    const listener = runtime.__testing.createSpeechListener({ webkitSpeechRecognition: fakeRecognitionClass(log) }, {
        onStart: () => events.push('start'),
        onInterim: (text) => events.push(`interim:${text}`),
        onFinal: (alternatives) => events.push(`final:${alternatives.join('|')}`),
        onError: (code) => events.push(`error:${code}`),
        onEnd: () => events.push('end'),
    });
    assert.equal(listener.supported, true);
    assert.equal(listener.start('es'), true);
    const recognition = log.instances[0];
    assert.equal(recognition.lang, 'es-ES');
    assert.equal(recognition.interimResults, true);
    assert.equal(listener.isListening(), true);
    recognition.emit(['show dep'], false);
    recognition.emit(['show dependency graph', 'show dependency graphs'], true);
    recognition.emit(['show dependency graph'], true);
    recognition.onerror({ error: 'aborted' });
    recognition.onerror({ error: 'no-speech' });
    listener.stop();
    assert.deepEqual(events, ['start', 'interim:show dep', 'final:show dependency graph|show dependency graphs', 'error:no-speech', 'end']);
    assert.equal(listener.isListening(), false);
    assert.equal(runtime.__testing.createSpeechListener({}, {}).supported, false, 'no recognizer: unsupported, typed box only');
    assert.equal(runtime.__testing.describeRecognitionError('not-allowed', 'es'), 'Se ha denegado el permiso del micrófono');
});

// ---- Briefing tour (#646) -----------------------------------------------------

test('briefing tour phrases, English and Spanish, before playback', () => {
    const cases = [
        ['start the briefing', 'start', 'en'], ['brief me', 'start', 'en'], ['begin the briefing tour', 'start', 'en'],
        ['take me through the briefing', 'start', 'en'], ['briefing tour', 'start', 'en'],
        ['empieza el informe', 'start', 'es'], ['Dame el informe del día', 'start', 'es'], ['inicia el recorrido', 'start', 'es'],
        ['stop tour', 'stop', 'en'], ['stop the briefing', 'stop', 'en'], ['end the tour', 'stop', 'en'],
        ['termina el recorrido', 'stop', 'es'], ['Detén el informe', 'stop', 'es'],
        ['next stop', 'next', 'en'], ['siguiente parada', 'next', 'es'], ['próxima parada', 'next', 'es'],
        ['previous stop', 'previous', 'en'], ['parada anterior', 'previous', 'es'],
    ];
    for (const [text, action, lang] of cases) {
        assert.deepEqual(parse(text), { intent: 'tour', lang, action }, text);
    }
    // The playback words keep their meaning; the executor routes them while a tour runs.
    assert.equal(parse('next').intent, 'step');
    assert.equal(parse('siguiente').intent, 'step');
    assert.equal(parse('stop').intent, 'pause');
});

function tourScene(mode = 'forecast') {
    const scene = fakeScene({ mode });
    const tour = { active: false, paused: false, index: -1, total: 0, title: '' };
    const calls = scene.calls;
    scene.globals.CodeXRForecastRuntime = {
        startTour: () => {
            calls.push(['startTour']);
            if (mode !== 'forecast') { return { started: false, reason: 'opening', pending: true }; }
            Object.assign(tour, { active: true, index: 0, total: 4, title: '3 things need attention today' });
            return { started: true, stops: 4 };
        },
        stopTour: () => { calls.push(['stopTour']); tour.active = false; return true; },
        nextStop: () => { calls.push(['nextStop']); tour.index += 1; if (tour.index >= tour.total) { tour.active = false; } tour.title = '#' + tour.index + ' a.ts'; return true; },
        previousStop: () => { calls.push(['previousStop']); tour.index = Math.max(0, tour.index - 1); return true; },
        pauseTour: () => { calls.push(['pauseTour']); tour.paused = true; return true; },
        resumeTour: () => { calls.push(['resumeTour']); tour.paused = false; return true; },
        getTourState: () => ({ ...tour }),
    };
    return { scene, tour };
}

test('the tour commands drive the forecast runtime; next / pause / play follow the tour while it runs', () => {
    const { scene, tour } = tourScene();
    const executor = executorFor(scene);
    assert.equal(run(executor, 'next stop').message, 'No briefing tour is running. Say "start the briefing"');
    const started = run(executor, 'start the briefing');
    assert.equal(started.ok, true);
    assert.equal(started.message, 'Briefing tour: 4 stops', 'the count the HUD shows ("1 / 4"), the opening included (#911)');
    assert.equal(tour.active, true);
    const next = run(executor, 'next');
    assert.equal(next.intent, 'step');
    assert.equal(next.message, 'Stop 2 of 4: #1 a.ts');
    assert.deepEqual(scene.calls.at(-1), ['nextStop']);
    assert.equal(run(executor, 'siguiente').message, 'Parada 3 de 4: #2 a.ts');
    assert.equal(run(executor, 'pause').message, 'Briefing tour paused');
    assert.equal(tour.paused, true);
    assert.equal(run(executor, 'continua').message, 'Recorrido reanudado');
    run(executor, 'back');
    assert.deepEqual(scene.calls.at(-1), ['previousStop']);
    const stopped = run(executor, 'termina el recorrido');
    assert.equal(stopped.message, 'Recorrido del informe detenido');
    assert.equal(tour.active, false);
    // With the tour over, "next" is playback again (nothing to play in the forecast).
    assert.equal(run(executor, 'next').message, 'Playback works in project evolution, agent flow and the Team layer of the Code forecast');
});

test('starting the tour from another mode opens the forecast; reset view ends a running tour', () => {
    const { scene } = tourScene('single');
    const executor = executorFor(scene);
    const opening = run(executor, 'empieza el informe');
    assert.equal(opening.ok, true, 'pending: the tour starts once the city is up');
    assert.equal(opening.message, 'Abriendo el pronóstico del código para el recorrido del informe');
    const running = tourScene();
    const second = executorFor(running.scene);
    run(second, 'start the briefing');
    run(second, 'reset view');
    assert.ok(running.scene.calls.some((call) => call[0] === 'stopTour'), 'reset view hands the camera back first');
    assert.equal(running.tour.active, false);
});

// ---- #682: free language -----------------------------------------------------

function local(text, files) {
    const command = grammar.parseCommand(text);
    const plan = runtime.interpreter.interpretLocal(command, [text], { lang: 'en', files });
    return JSON.parse(JSON.stringify({ source: plan.source, lang: plan.lang, actions: plan.actions.map(({ heard, lang, text: t, match, corrected, score, ...rest }) => rest) }));
}

const FILES = ['src/parser.ts', 'src/server.ts', 'src/core/analysisModeRuntime.js', 'README.md'];

test('free language, Spanish: the local scorer maps sentences onto the executor vocabulary', () => {
    const cases = [
        ['enséñame cómo han ido cambiando las dependencias', [{ intent: 'mode', mode: 'project-evolution' }]],
        ['quiero ver qué ficheros son más complejos', [{ intent: 'mode', mode: 'single' }]],
        ['enséñame qué ficheros van a cambiar más', [{ intent: 'mode', mode: 'forecast' }]],
        ['muéstrame las relaciones entre módulos', [{ intent: 'mode', mode: 'dependency-graph' }]],
        ['compara esta versión con la anterior', [{ intent: 'mode', mode: 'historical-compare' }]],
        ['qué ha hecho claude', [{ intent: 'mode', mode: 'agent-flow' }]],
        ['pon la cámara automática', [{ intent: 'director', enabled: true }]],
        ['hazlo más rápido', [{ intent: 'speed', change: 'faster' }]],
    ];
    for (const [text, actions] of cases) {
        const plan = local(text, FILES);
        assert.equal(plan.source, 'local', text);
        assert.equal(plan.lang, 'es', text);
        assert.deepEqual(plan.actions, actions, text);
    }
});

test('free language, English, and several clauses joined by and / then / y', () => {
    assert.deepEqual(local('I want to see how dependencies evolved').actions, [{ intent: 'mode', mode: 'project-evolution' }]);
    assert.deepEqual(local('show me which files are the riskiest').actions, [{ intent: 'mode', mode: 'forecast' }]);
    assert.deepEqual(local('open the evolution and play it').actions, [{ intent: 'mode', mode: 'project-evolution' }, { intent: 'play' }]);
    assert.deepEqual(local('play the movie in slow motion').actions, [{ intent: 'mode', mode: 'project-evolution' }, { intent: 'play' }, { intent: 'speed', value: 0.5 }]);
    assert.deepEqual(local('llévame al parser y pon el mapa de calor', FILES).actions, [{ intent: 'focus', query: 'parser' }, { intent: 'overlay', target: 'heat', state: true }]);
    assert.deepEqual(local('abre la evolución del proyecto y dale al play').actions, [{ intent: 'mode', mode: 'project-evolution' }, { intent: 'play' }]);
    assert.deepEqual(local('quita la estela y activa el director').actions, [{ intent: 'overlay', target: 'trail', state: false }, { intent: 'director', enabled: true }]);
    assert.deepEqual([...runtime.interpreter.splitClauses('open the graph, then focus on parser and play')], ['open the graph', 'focus on parser', 'play']);
});

test('free language: the grammar still wins, nonsense stays unknown, and an empty focus falls through', () => {
    assert.deepEqual(local('show dependency graph'), { source: 'grammar', lang: 'en', actions: [{ intent: 'mode', mode: 'dependency-graph' }] });
    assert.equal(local('focus on parser', FILES).source, 'grammar');
    assert.equal(local('banana split').source, 'none');
    assert.equal(local('llévame al banana', FILES).source, 'none', 'no file sounds like it, so it goes on to the AI');
    // "show me ..." is a focus in the grammar; with no such file the sentence is scored instead.
    assert.deepEqual(local('show me which files are the most complex', FILES).actions, [{ intent: 'mode', mode: 'single' }]);
    // Below the confidence floor nothing is guessed: two modes named equally.
    assert.equal(local('dependencies or metrics').source, 'none');
});

test('what was understood is said in the language of the command', () => {
    const plan = runtime.interpreter.interpretLocal(grammar.parseCommand('abre la evolución y dale al play'), ['abre la evolución y dale al play'], { lang: 'es' });
    assert.equal(runtime.interpreter.describeActions(plan.actions, 'es'), 'Entendido: abrir la evolución del proyecto + reproducir');
    assert.equal(runtime.interpreter.describeActions([{ intent: 'focus', query: 'parser' }, { intent: 'overlay', target: 'heat', state: true }], 'en'), 'Understood: focus parser + show heat map');
});

test('the browser validates every action against the catalogue before it runs', () => {
    const { validateAction, validateActions } = runtime.interpreter;
    assert.deepEqual(JSON.parse(JSON.stringify(validateAction({ intent: 'overlay', target: 'heat', state: 'toggle' }))), { intent: 'overlay', target: 'heat', state: 'toggle' });
    for (const bad of [{ intent: 'run', code: 'x' }, { intent: 'mode', mode: 'all' }, { intent: 'speed', value: 2, change: 'faster' }, { intent: 'focus', query: 7 }, { intent: 'play', now: true }, { intent: 'ai', enabled: true }]) {
        assert.equal(validateAction(bad), null, JSON.stringify(bad));
    }
    const checked = validateActions([{ intent: 'play' }, { intent: 'x' }], 'es', 'dale');
    assert.equal(checked.dropped, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(checked.actions)), [{ intent: 'play', lang: 'es', heard: 'dale' }]);
});

test('director and AI interpretation phrases', () => {
    assert.deepEqual(parse('director on'), { intent: 'director', lang: 'en', enabled: true });
    assert.deepEqual(parse('turn off the director'), { intent: 'director', lang: 'en', enabled: false });
    assert.deepEqual(parse('activa el modo director'), { intent: 'director', lang: 'es', enabled: true });
    assert.deepEqual(parse('desactiva el director'), { intent: 'director', lang: 'es', enabled: false });
    assert.deepEqual(parse('turn off AI interpretation'), { intent: 'ai', lang: 'en', enabled: false });
    assert.deepEqual(parse('Desactiva la IA'), { intent: 'ai', lang: 'es', enabled: false });
    assert.deepEqual(parse('activa la IA'), { intent: 'ai', lang: 'es', enabled: true });
});

test('the director command uses the agent flow API and explains itself elsewhere', () => {
    const calls = [];
    const scene = fakeScene({ mode: 'agent-flow', agent: { steps: 3, toggles: {} } });
    scene.globals.CodeXRAgentFlowRuntime.setDirector = (enabled) => { calls.push(enabled); return enabled; };
    const executor = executorFor(scene);
    assert.equal(run(executor, 'activa el director').message, 'Cámara director activada');
    assert.equal(run(executor, 'director off').message, 'Director camera off');
    assert.deepEqual(calls, [true, false]);
    scene.globals.CodeXRAgentFlowRuntime.setDirector = () => false;
    assert.equal(executorFor(scene).execute(grammar.parseCommand('director on')).ok, false, 'a headset refuses it');
    assert.equal(run(executorFor(fakeScene({ mode: 'single' })), 'director on').message, 'The Director camera is an agent flow option');
});

/** A runtime with real timers, a storage and a fake AI host, for the registration path. */
function aiScene({ consent, answer, delayMs = 0 } = {}) {
    const store = new Map(consent ? [['codexr:voice:ai-consent', consent]] : []);
    const requests = [];
    const calls = [];
    let mode = 'single';
    const globals = {
        setTimeout, clearTimeout,
        localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
        CodeXRAnalysisModeRuntime: {
            getState: () => ({ mode, transitioning: false }),
            selectModeOption: (id) => { calls.push(['mode', id]); mode = id; return { ok: true, id }; },
        },
        CodeXRProjectEvolutionRuntime: {
            getState: () => ({ playing: false, speed: 1, result: { frames: [{}, {}] } }),
            togglePlay: () => calls.push(['evo.togglePlay']),
            listFiles: () => ['src/a.ts'],
        },
        CodeXRVoiceAiHost: {
            interpret: (request) => {
                requests.push(request);
                return new Promise((resolve) => setTimeout(() => resolve(typeof answer === 'function' ? answer(request) : answer), delayMs));
            },
        },
    };
    return { runtime: loadRuntime(globals), store, requests, calls };
}

async function settle(scene, count = 1) {
    for (let index = 0; index < 100; index++) {
        const history = scene.runtime.getState().history;
        if (history.filter((entry) => entry.done).length >= count) { return history.at(-1); }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the command never finished');
}

test('AI interpretation: asked only after the grammar and the scorer fail, and only with consent', async () => {
    const scene = aiScene({ consent: 'granted', answer: { ok: true, actions: [{ intent: 'mode', mode: 'project-evolution' }, { intent: 'play' }, { intent: 'format_disk' }], reply: 'Abro la película' } });
    // Local words never reach the AI.
    scene.runtime.run('show dependency graph');
    scene.runtime.run('quiero ver qué ficheros son más complejos');
    assert.equal(scene.requests.length, 0);
    const pending = scene.runtime.run('lo de las cositas esas que se mueven, porfa');
    assert.equal(pending.pending, true);
    assert.equal(scene.runtime.getState().aiPending, true);
    const entry = await settle(scene, 3);
    assert.equal(scene.requests.length, 1);
    const request = scene.requests[0];
    assert.deepEqual([...Object.keys(request)].sort(), ['files', 'lang', 'mode', 'requestId', 'utterance']);
    assert.equal(request.utterance, 'lo de las cositas esas que se mueven, porfa');
    assert.equal(request.mode, 'single');
    assert.equal(entry.source, 'ai');
    assert.equal(entry.reply, 'Abro la película');
    assert.deepEqual([...entry.actions.map((action) => action.intent)], ['mode', 'play'], 'the unknown action is dropped');
    assert.deepEqual(JSON.parse(JSON.stringify(scene.calls.slice(-2))), [['mode', 'project-evolution'], ['evo.togglePlay']], 'play waits for the new mode');
    assert.equal(entry.result.ok, true);
    assert.match(entry.result.understood, /^Entendido: abrir la evolución del proyecto \+ reproducir$/);
});

test('AI interpretation: revoked consent, no AI in the host, an empty answer and a timeout all say so', async () => {
    let scene = aiScene({ consent: 'revoked', answer: { ok: true, actions: [] } });
    let result = scene.runtime.run('blorp the zibble');
    assert.equal(scene.requests.length, 0, 'revoked means never asked');
    assert.match(result.message, /AI interpretation is off/);

    scene = aiScene({ answer: { ok: true, actions: [] } });
    result = scene.runtime.run('blorp the zibble');
    assert.equal(scene.requests.length, 0, 'no consent yet and no card to ask on (no document): nothing is sent');
    assert.match(result.message, /No command in "blorp the zibble"/);

    scene = aiScene({ consent: 'granted', answer: { ok: false, reason: 'unavailable', detail: 'install Claude Code' } });
    scene.runtime.run('blorp the zibble');
    let entry = await settle(scene);
    assert.equal(entry.result.message, 'No AI is available in this editor: install Claude Code. Only the built-in phrases and keywords work.');

    scene = aiScene({ consent: 'granted', answer: { ok: true, actions: [{ intent: 'eval', code: 'x' }], reply: 'hm' } });
    scene.runtime.run('blorp the zibble');
    entry = await settle(scene);
    assert.equal(entry.result.ok, false);
    assert.match(entry.result.message, /did not find an action/);

    // Typed punctuation only (#912): the same answer as any sentence with no command, and no AI request.
    scene = aiScene({ consent: 'granted', answer: { ok: true, actions: [] } });
    result = scene.runtime.run('???');
    assert.equal(scene.requests.length, 0, 'nothing to interpret: the AI is not asked');
    assert.equal(result?.message, 'No command in "???". Say "help" for examples');
    assert.equal(scene.runtime.getState().history.at(-1).heard, '???', 'and it is in the history like any other typed line');

    // "turn off AI interpretation" revokes it.
    scene = aiScene({ consent: 'granted', answer: { ok: true, actions: [] } });
    result = scene.runtime.run('turn off AI interpretation');
    assert.equal(result.intent, 'ai');
    assert.equal(scene.store.get('codexr:voice:ai-consent'), 'revoked');
    assert.equal(scene.runtime.getState().aiConsent, 'revoked');
    assert.equal(runtime.__testing.aiFailure('timeout', 'es', 'x'), 'La IA no ha respondido en 15 segundos. Inténtalo de nuevo o usa una orden más corta.');
});

// 11-Dec manual test: Adrián's own phrasings, typos and missing accents included.
test('free language: "Abreme el analisi de agente" and "muéstrame el análisis de agentes" open Agent Flow', () => {
    const files = ['src/agents/agentRunner.ts', 'src/analysis/analysisMode.ts', 'src/parser.ts'];
    for (const text of ['Abreme el analisi de agente', 'muéstrame el análisis de agentes', 'enséñame el análisis de agentes']) {
        const plan = runtime.interpreter.interpretLocal(grammar.parseCommand(text), [text], { lang: 'es', files });
        assert.deepEqual([...plan.actions].map((action) => action.intent + ':' + (action.mode || action.query || '')), ['mode:agent-flow'], text);
    }
    // A focus on a real file still focuses.
    const focus = runtime.interpreter.interpretLocal(grammar.parseCommand('muéstrame parser'), ['muéstrame parser'], { lang: 'es', files });
    assert.equal(focus.actions[0].intent, 'focus');
});

// #692: how local Whisper writes these phrases (capitals, final dot, "agent flow" spelt by ear).
test('free language: Whisper spellings of "agent flow" and "hazme un resumen" are understood', () => {
    const files = ['src/parser.ts'];
    const intentOf = (text, lang) => [...runtime.interpreter.interpretLocal(grammar.parseCommand(text), [text], { lang, files }).actions]
        .map((action) => action.intent + ':' + (action.mode || action.action || ''));
    for (const text of ['Abre el ajen flow.', 'Pon el eigen flow.', 'Abre el agente flou.', 'Open the eigen flow.']) {
        assert.deepEqual(intentOf(text, /open/i.test(text) ? 'en' : 'es'), ['mode:agent-flow'], text);
    }
    assert.deepEqual(intentOf('Hazme un resumen del proyecto.', 'es'), ['tour:start']);
});

// ---- Team ghosts (#1013) -------------------------------------------------------

test('team phrases, English and Spanish: show, replay, follow and the newcomer tour', () => {
    const cases = [
        ['show the team', { action: 'show' }, 'en'], ['team layer', { action: 'show' }, 'en'], ['who touched what', { action: 'show' }, 'en'],
        ['muestra el equipo', { action: 'show' }, 'es'], ['enséñame los fantasmas del equipo', { action: 'show' }, 'es'],
        ['replay the history', { action: 'replay' }, 'en'], ['replay the team history', { action: 'replay' }, 'en'],
        ['reproduce la historia del equipo', { action: 'replay' }, 'es'],
        ['follow A.M.', { action: 'follow', who: 'a.m' }, 'en'], ['sigue a Claude', { action: 'follow', who: 'claude' }, 'es'],
        ['stop following', { action: 'follow', who: null }, 'en'], ['deja de seguir', { action: 'follow', who: null }, 'es'],
        ['start the newcomer tour', { action: 'tour' }, 'en'], ['show me around', { action: 'tour' }, 'en'], ['onboard me', { action: 'tour' }, 'en'],
        ['empieza la visita guiada', { action: 'tour' }, 'es'], ['visita guiada', { action: 'tour' }, 'es'],
    ];
    for (const [text, slots, lang] of cases) {
        assert.deepEqual(parse(text), { intent: 'team', lang, ...slots }, text);
    }
    // The words they sit next to keep their meaning.
    assert.equal(parse('start the briefing').intent, 'tour');
    assert.equal(parse('muestra la historia').intent, 'mode', 'still the historical comparison');
    assert.equal(parse('play').intent, 'play');
    assert.equal(parse('sigue').intent, 'play');
});

function teamScene({ mode = 'forecast', available = true, layer = false } = {}) {
    const scene = fakeScene({ mode, options: [{ id: 'forecast' }] });
    const team = { available, layer, playing: false, speed: 1, follow: null };
    const calls = scene.calls;
    const tour = { active: false, source: null, index: -1, total: 0, title: '' };
    scene.globals.CodeXRForecastRuntime = {
        setLayer: (value) => { calls.push(['setLayer', value]); team.layer = value === 'team'; return true; },
        playTeam: () => { calls.push(['playTeam']); team.playing = true; return true; },
        pauseTeam: () => { calls.push(['pauseTeam']); team.playing = false; return true; },
        seekTeam: (value, fraction) => { calls.push(['seekTeam', value, fraction]); return true; },
        setTeamSpeed: (value) => { calls.push(['setTeamSpeed', value]); team.speed = value; return true; },
        followGhost: (who) => { calls.push(['followGhost', who]); if (who === 'zz') { return false; } team.follow = who; return true; },
        getTeamState: () => ({ ...team }),
        showTeam: ({ replay }) => {
            calls.push(['showTeam', replay]);
            if (mode !== 'forecast') { calls.push(['selectModeOption', 'forecast']); return { shown: false, pending: true, reason: 'opening' }; }
            if (!available) { return { shown: false, pending: true, reason: 'no-team' }; }
            team.layer = true;
            if (replay) { calls.push(['seekTeam', 0, true], ['playTeam']); team.playing = true; }
            return { shown: true };
        },
        startNewcomerTour: () => {
            calls.push(['startNewcomerTour']);
            if (!available) { return { started: false, reason: 'no-team', pending: true }; }
            Object.assign(tour, { active: true, source: 'team', index: 0, total: 9, title: 'Welcome to Code-XR' });
            return { started: true, stops: 9 };
        },
        startTour: () => ({ started: false }),
        stopTour: () => { calls.push(['stopTour']); tour.active = false; return true; },
        pauseTour: () => { calls.push(['pauseTour']); return true; },
        resumeTour: () => true,
        nextStop: () => { tour.index += 1; return true; },
        previousStop: () => true,
        getTourState: () => ({ ...tour }),
    };
    return { scene, team, tour };
}

test('team commands drive the forecast runtime; play and pause follow the replay in the Team layer', () => {
    const { scene, team } = teamScene();
    const executor = executorFor(scene);
    assert.equal(run(executor, 'play').message, 'Playback works in project evolution, agent flow and the Team layer of the Code forecast');
    assert.equal(run(executor, 'show the team').message, 'Team: who touched what, and when');
    assert.equal(team.layer, true);
    assert.equal(run(executor, 'replay the history').message, 'Replaying the team history');
    assert.deepEqual(scene.calls.slice(-2), [['seekTeam', 0, true], ['playTeam']]);
    assert.equal(run(executor, 'pause').message, 'Paused');
    assert.equal(team.playing, false);
    run(executor, 'faster');
    assert.deepEqual(scene.calls.at(-1), ['setTeamSpeed', 2]);
    run(executor, 'al principio');
    assert.deepEqual(scene.calls.at(-1), ['seekTeam', 0, true]);
    assert.equal(run(executor, 'real time').ok, false);
    assert.equal(run(executor, 'follow A.M.').message, 'Following a.m');
    assert.equal(run(executor, 'follow zz').ok, false);
    assert.equal(run(executor, 'deja de seguir').message, 'Siguiendo a todos');
    assert.deepEqual(scene.calls.at(-1), ['followGhost', null]);
});

test('the newcomer tour starts by voice and speaks its own name; another mode opens the forecast first', () => {
    const { scene, tour } = teamScene();
    const executor = executorFor(scene);
    assert.equal(run(executor, 'visita guiada').message, 'Visita guiada: 9 paradas');
    assert.equal(tour.active, true);
    assert.equal(run(executor, 'pause').message, 'Newcomer tour paused');
    assert.equal(run(executor, 'stop the tour').message, 'Newcomer tour stopped');
    const away = teamScene({ mode: 'single' });
    const second = executorFor(away.scene);
    const opened = run(second, 'show the team');
    assert.equal(opened.ok, true);
    assert.equal(opened.message, 'Opening the Code forecast for the team ghosts');
    assert.ok(away.scene.calls.some((call) => call[0] === 'selectModeOption' && call[1] === 'forecast'));
    const missing = teamScene({ available: false });
    assert.equal(run(executorFor(missing.scene), 'replay the history').message, 'There is no team history yet: run the forecast first');
    assert.equal(run(executorFor(missing.scene), 'start the newcomer tour').message, 'The newcomer tour starts as soon as the team history is ready');
});

test('#1006: the alternative futures by free language, the forecast keeps "the future"', () => {
    const mode = (text) => local(text).actions.find((action) => action.intent === 'mode')?.mode ?? null;
    assert.equal(mode('I want to compare the alternative futures of this change'), 'futures');
    assert.equal(mode('enséñame las implementaciones alternativas del cambio'), 'futures');
    assert.equal(mode('what will break in the future'), 'forecast');
});
