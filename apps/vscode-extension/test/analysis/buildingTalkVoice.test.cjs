/**
 * #1002 (epic #994): asking a building by voice. The grammar's `ask` intent
 * (templates/components/codexr/voice/codexrVoiceRuntime/grammar.js), the
 * executor handing it to the drill-down runtime's askBuilding, and a building
 * armed by "Ask" taking any sentence that is not a command.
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

function parse(runtime, text) {
    const result = runtime.grammar.parseCommand(text);
    return result ? { intent: result.intent, lang: result.lang, query: result.query, question: result.question } : null;
}

/** A drill-down runtime stand-in: which buildings are on show, whether one is armed, what was asked. */
function fakeDrill({ files = ['src/core/parser.ts', 'src/server/httpServer.ts'], armed = false } = {}) {
    const asked = [];
    return {
        asked,
        askBuilding: (options) => {
            asked.push(options);
            return options.path || armed ? { ok: true, message: `Asking ${options.path || 'it'}...`, path: options.path } : { ok: false, message: 'Pin a building first (click it), then ask it.' };
        },
        talk: { files: () => files, isArmed: () => armed },
    };
}

function scene({ mode = 'single', drill } = {}) {
    return loadRuntime({ CodeXRAnalysisModeRuntime: { getState: () => ({ mode }) }, CodeXRDrillDownRuntime: drill });
}

test('#1002 the grammar hears questions to a named building and to "you", in English and Spanish', () => {
    const runtime = scene();
    const cases = [
        ['ask parser why it is so complex', { intent: 'ask', lang: 'en', query: 'parser', question: 'why it is so complex' }],
        ['Parser, why are you so complex?', { intent: 'ask', lang: 'en', query: 'parser', question: 'why are you so complex' }],
        ['http server who knows you', { intent: 'ask', lang: 'en', query: 'http server', question: 'who knows you' }],
        ['Why are you so complex?', { intent: 'ask', lang: 'en', query: null, question: 'why are you so complex' }],
        ['tell me about yourself', { intent: 'ask', lang: 'en', query: null, question: 'tell me about yourself' }],
        ['Pregúntale a parser por qué es tan complejo', { intent: 'ask', lang: 'es', query: 'parser', question: 'por que es tan complejo' }],
        ['pregunta al servidor quién lo conoce', { intent: 'ask', lang: 'es', query: 'servidor', question: 'quien lo conoce' }],
        ['¿Por qué eres tan complejo?', { intent: 'ask', lang: 'es', query: null, question: 'por que eres tan complejo' }],
        ['¿Quién te conoce?', { intent: 'ask', lang: 'es', query: null, question: 'quien te conoce' }],
        ['parser, ¿por qué fallas tanto? ¿Tienes muchos fallos?', { intent: 'ask', lang: 'es', query: 'parser', question: 'por que fallas tanto tienes muchos fallos' }],
    ];
    for (const [said, expected] of cases) {
        assert.deepEqual(parse(runtime, said), expected, said);
    }
});

test('#1002 commands keep their meaning: help, focus, modes and playback are not questions', () => {
    const runtime = scene();
    assert.equal(parse(runtime, 'what can you do').intent, 'help');
    assert.equal(parse(runtime, 'what can I say').intent, 'help');
    assert.equal(parse(runtime, 'show me the parser').intent, 'focus');
    assert.equal(parse(runtime, 'show dependency graph').intent, 'mode');
    assert.equal(parse(runtime, 'muestra el grafo de dependencias').intent, 'mode');
    assert.equal(parse(runtime, 'play').intent, 'play');
    assert.equal(parse(runtime, 'show me why you are slow').intent !== 'ask' || parse(runtime, 'show me why you are slow').query === null, true, 'a command verb is never taken for a name');
});

test('#1002 the executor matches the name among the buildings on show and asks it, as said', () => {
    const drill = fakeDrill();
    const runtime = scene({ drill });
    const named = runtime.run('parser, why are you so complex?');
    assert.equal(named.ok, true);
    assert.equal(named.message, 'Asking src/core/parser.ts...');
    assert.deepEqual(JSON.parse(JSON.stringify(drill.asked[0])), { path: 'src/core/parser.ts', question: 'why are you so complex', lang: 'en', source: 'voice' });
    runtime.run('¿Quién te conoce?');
    assert.deepEqual(JSON.parse(JSON.stringify(drill.asked[1])), { path: null, question: '¿Quién te conoce?', lang: 'es', source: 'voice' }, 'without a name the sentence goes as said');
    assert.equal(runtime.run('banana why are you yellow').message, 'No file or folder sounds like "banana"');
    assert.equal(drill.asked.length, 2);
});

test('#1002 the executor explains where talking works', () => {
    assert.equal(scene({ mode: 'dependency-graph', drill: fakeDrill() }).run('why are you so complex').message, 'You can talk to the buildings in the classic analysis and in a drilled folder');
    assert.equal(scene({}).run('why are you so complex').message, 'Talking to the buildings is not available in this scene');
    assert.equal(scene({ drill: fakeDrill({ files: [] }) }).run('parser why are you so complex').message, 'There are no buildings on the table yet');
    assert.equal(scene({ drill: fakeDrill() }).run('why are you so complex').message, 'Pin a building first (click it), then ask it.');
});

test('#1002 an armed building takes a sentence that is not a command, before the AI is asked', () => {
    const drill = fakeDrill({ armed: true });
    const runtime = scene({ drill });
    const result = runtime.run('cuéntame algo interesante');
    assert.equal(result.ok, true);
    assert.equal(drill.asked.length, 1);
    assert.equal(drill.asked[0].question, 'cuéntame algo interesante');
    assert.equal(drill.asked[0].path, null);
    // A real command still runs as a command.
    runtime.run('play');
    assert.equal(drill.asked.length, 1);
});
