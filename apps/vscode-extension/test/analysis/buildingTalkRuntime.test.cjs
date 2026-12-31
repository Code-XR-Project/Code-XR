/**
 * #1000 / #1002 (epic #994): talk to the buildings in the scene
 * (templates/components/codexr/drill-down/drillDownRuntime/buildingTalk.js):
 * who is offered Ask, the desktop box and the headset path, the question
 * sent over the room, the bubble with the answer, its facts and chips, the
 * AI consent, and speech with local voices only. The host side is
 * test/building_talk/buildingTalk.test.cjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const source = readAssembledRuntime('drill-down', 'drillDownRuntime.js');
const ROOT = '/home/ana/proj';

function element(tag) {
    return {
        tagName: tag.toUpperCase(), nodeType: 1, attributes: {}, children: [], parentNode: null, listeners: {}, style: {},
        classList: { add() {}, remove() {} },
        setAttribute(name, value) { this.attributes[name] = value; if (name === 'id') { this.id = value; } },
        getAttribute(name) { return this.attributes[name]; },
        hasAttribute(name) { return name in this.attributes; },
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        append(...nodes) { nodes.forEach((node) => this.appendChild(node)); },
        removeChild(child) { this.children = this.children.filter((node) => node !== child); child.parentNode = null; return child; },
        contains(node) { for (let at = node; at; at = at.parentNode) { if (at === this) { return true; } } return false; },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        removeEventListener() {},
        querySelectorAll() { return []; },
        focus() {},
        is(state) { return (this.states || []).includes(state); },
    };
}

function fakePage() {
    const scene = element('a-scene');
    const body = element('body');
    const all = () => [scene, body].flatMap(function walk(node) { return [node, ...node.children.flatMap(walk)]; });
    const chart = element('a-entity');
    chart.id = 'chart';
    const building = element('a-box');
    building.babiaRawData = { filePath: `${ROOT}/src/parser.ts`, fileName: 'parser.ts' };
    building.object3D = {};
    chart.appendChild(building);
    chart.querySelectorAll = () => [building];
    scene.appendChild(chart);
    return {
        scene, body, building,
        document: {
            body,
            createElement: element,
            querySelector: (selector) => (selector === 'a-scene' ? scene : null),
            getElementById: (id) => all().find((node) => node.id === id) || null,
        },
        find: (role) => all().filter((node) => node.attributes['data-codexr-role'] === role),
        texts: (role) => all().filter((node) => node.attributes['data-codexr-role'] === role).map((node) => node.attributes.value),
    };
}

function Box3() { this.min = { x: 0, y: 0, z: 0 }; this.max = { x: 2, y: 3, z: 4 }; }
Box3.prototype.setFromObject = function () { return this; };
Box3.prototype.isEmpty = () => false;

function fakeRoom() {
    const sent = [];
    const handlers = {};
    return {
        sent,
        sendMessage: (type, payload) => { sent.push([type, payload]); return true; },
        onMessage: (type, fn) => { handlers[type] = fn; return () => {}; },
        deliver: (type, payload) => handlers[type]({ type, payload }),
    };
}

function fakeSpeech(voices) {
    const spoken = [];
    return {
        spoken,
        synth: { getVoices: () => voices, speak: (utterance) => spoken.push(utterance), cancel() {} },
        Utterance: function (text) { this.text = text; },
    };
}

function loadRuntime({ client, hostname = '127.0.0.1', page, speech, storage = {}, lang = 'en' } = {}) {
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
        location: { hostname },
        navigator: { platform: 'Linux x86_64', language: 'en-GB' },
        localStorage: { getItem: (key) => storage[key] ?? null, setItem: (key, value) => { storage[key] = String(value); } },
        CodeXRAnalysisModeRuntime: { getState: () => ({ mode: 'single' }) },
        CodeXRCollaborationRuntime: client ? { getClient: () => client } : undefined,
        CodeXRVoiceRuntime: { getState: () => ({ lang }) },
        AFRAME: { THREE: { Box3 } },
        speechSynthesis: speech?.synth,
        SpeechSynthesisUtterance: speech?.Utterance,
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(source, sandbox, { filename: 'drillDownRuntime.js' });
    if (page) { sandbox.document = page.document; }
    const runtime = sandbox.CodeXRDrillDownRuntime;
    runtime.applySharedState({ status: 'ready', revision: 1, rootLabel: 'proj', rootPath: ROOT, atHome: true, target: { kind: 'directory', relativePath: '' } });
    if (client?.onMessage) {
        // The room's handlers, as registerCollaboration would bind them.
        client.onMessage('building-answer', runtime.__testing.handleTalkAnswer);
    }
    return runtime;
}

const target = (t, file = 'src/parser.ts') => t.targetFromRaw({ filePath: `${ROOT}/${file}` }, { viewKind: 'directory', rootPath: ROOT });
const plain = (value) => JSON.parse(JSON.stringify(value));

const ANSWER = {
    ok: true, stage: 'final', path: 'src/parser.ts', name: 'parser.ts', pendingAi: false, missing: [],
    facts: [{ id: 'F1', topic: 'size', text: 'Size: 820 lines.' }, { id: 'F2', topic: 'complexity', text: 'Complexity: max 31.' }, { id: 'F3', topic: 'authors', text: 'Authors: Ana.' }],
    answer: { text: 'I am complex because my most complex function reaches 31.', cites: ['F2'], intent: 'complexity', lang: 'en', source: 'local', suggestions: ['Who knows you?', 'How have you changed?'] },
};

test('Ask is offered on files to a scene on this computer with a live room, never to guests, exports, folders or functions', () => {
    const room = { sendMessage: () => true };
    const labels = (runtime, made) => runtime.__testing.cardActions(made || target(runtime.__testing), [], null).actions.map((action) => action.label);
    assert.ok(labels(loadRuntime({ client: room })).includes('Ask'));
    assert.ok(!labels(loadRuntime({ client: room, hostname: 'abc.trycloudflare.com' })).includes('Ask'), 'a guest cannot ask');
    assert.ok(!labels(loadRuntime({ client: { sendMessage: () => true, isOfflineExport: () => true } })).includes('Ask'), 'nor an exported copy');
    assert.ok(!labels(loadRuntime({})).includes('Ask'), 'nor a page with no room');
    const runtime = loadRuntime({ client: room });
    const folder = runtime.__testing.targetFromRaw({ uid: 'home/ana/proj/src', name: 'src', children: [] }, { viewKind: 'directory', rootPath: ROOT });
    assert.ok(!labels(runtime, folder).includes('Ask'), 'folders are not buildings');
});

test('desktop: Ask opens the box; a suggested question goes over the room and the bubble thinks, then answers with its facts', () => {
    const page = fakePage();
    const room = fakeRoom();
    const runtime = loadRuntime({ client: room, page });
    const t = runtime.__testing;
    t.cardActions(target(t), [], null).actions.find((action) => action.label === 'Ask').run();
    const box = page.document.getElementById('codexr-building-talk-box');
    assert.ok(box, 'the box is open');
    assert.equal(runtime.talk.isArmed(), true, 'the building waits for a question (the microphone goes to it)');
    const chip = box.children[2].children.find((node) => node.textContent === 'Who knows you?');
    chip.listeners.click[0]();
    assert.equal(page.document.getElementById('codexr-building-talk-box'), null, 'the box closes');
    assert.equal(room.sent.length, 1);
    const [type, payload] = room.sent[0];
    assert.equal(type, 'building-ask');
    assert.deepEqual(plain({ ...payload, requestId: undefined }), { path: `${ROOT}/src/parser.ts`, question: 'Who knows you?', lang: 'en', ai: false, turns: [] });
    assert.equal(page.find('building-talk bubble').length, 1);
    assert.deepEqual(page.texts('building-talk answer'), ['Thinking...']);

    room.deliver('building-answer', { requestId: payload.requestId, ...ANSWER });
    assert.deepEqual(page.texts('building-talk answer'), ['I am complex because my most complex function reaches 31.']);
    assert.deepEqual(page.texts('building-talk fact'), ['F2  Complexity: max 31.'], 'only the cited facts are listed');
    assert.deepEqual(page.texts('building-talk source'), ['Local answer from the facts (no network)']);
    const chips = page.find('building-talk chip').map((node) => node.attributes['data-codexr-talk-label']);
    assert.deepEqual(chips, ['Who knows you?', 'How have you changed?', 'Ask...', 'My AI: off', 'Read aloud: off']);
    const state = runtime.talk.getState();
    assert.equal(state.bubbles[0].turns, 1, 'the turn is remembered for follow-ups');

    // A follow-up chip sends the earlier turn along.
    page.find('building-talk chip')[0].listeners.click[0]();
    assert.deepEqual(plain(room.sent[1][1].turns), [{ question: 'Who knows you?', answer: ANSWER.answer.text }]);
});

test('AI: the toggle asks for consent in the bubble first; Allow sends the next question with ai: true; a local stage shows while the AI works', () => {
    const page = fakePage();
    const room = fakeRoom();
    const storage = {};
    const runtime = loadRuntime({ client: room, page, storage });
    const asked = runtime.askBuilding({ path: 'src/parser.ts', question: 'Why are you so complex?', source: 'typed' });
    assert.equal(asked.ok, true);
    room.deliver('building-answer', { requestId: room.sent[0][1].requestId, ...ANSWER });
    const aiChip = () => page.find('building-talk chip').find((node) => /^My AI/.test(node.attributes['data-codexr-talk-label']));
    aiChip().listeners.click[0]();
    assert.equal(storage['codexr:talk:ai'], undefined, 'nothing is granted by opening the card');
    assert.ok(page.texts('building-talk answer').length === 0 && runtime.talk.getState().bubbles[0].consent);
    page.find('building-talk chip').find((node) => node.attributes['data-codexr-talk-label'] === 'Allow').listeners.click[0]();
    assert.equal(storage['codexr:talk:ai'], 'granted');
    runtime.askBuilding({ question: 'And who knows you?' });
    const second = room.sent[1][1];
    assert.equal(second.ai, true);
    assert.equal(second.path, `${ROOT}/src/parser.ts`, 'without a name the last building asked answers');
    room.deliver('building-answer', { requestId: second.requestId, ...ANSWER, stage: 'local', pendingAi: true });
    assert.deepEqual(page.texts('building-talk source'), ['Refining the answer with your AI...']);
    room.deliver('building-answer', { requestId: second.requestId, ...ANSWER, answer: { ...ANSWER.answer, source: 'ai', provider: 'Claude Code', text: 'Ana knows me.', cites: ['F3'], unsupported: ['F9'] } });
    assert.deepEqual(page.texts('building-talk answer'), ['Ana knows me.']);
    assert.deepEqual(page.texts('building-talk source'), ['AI answer (Claude Code), checked against the facts']);
    aiChip().listeners.click[0]();
    assert.equal(storage['codexr:talk:ai'], 'revoked', 'the same toggle revokes it');
});

test('speech: a question asked by voice is read aloud with a local voice only; online voices are never used', () => {
    const page = fakePage();
    const room = fakeRoom();
    const speech = fakeSpeech([{ lang: 'es-ES', localService: false, name: 'Google español' }, { lang: 'es-ES', localService: true, name: 'Helena' }]);
    const runtime = loadRuntime({ client: room, page, speech, lang: 'es' });
    runtime.askBuilding({ path: 'parser.ts', question: '¿Por qué eres tan complejo?', source: 'voice' });
    assert.equal(room.sent[0][1].lang, 'es');
    room.deliver('building-answer', { requestId: room.sent[0][1].requestId, ...ANSWER, answer: { ...ANSWER.answer, lang: 'es', text: 'Soy complejo.' } });
    assert.equal(speech.spoken.length, 1);
    assert.equal(speech.spoken[0].text, 'Soy complejo.');
    assert.equal(speech.spoken[0].voice.name, 'Helena');

    const onlineOnly = fakeSpeech([{ lang: 'en-US', localService: false, name: 'Google US English' }]);
    const page2 = fakePage();
    const room2 = fakeRoom();
    const quiet = loadRuntime({ client: room2, page: page2, speech: onlineOnly });
    quiet.askBuilding({ path: 'src/parser.ts', question: 'Why?', source: 'voice' });
    room2.deliver('building-answer', { requestId: room2.sent[0][1].requestId, ...ANSWER });
    assert.equal(onlineOnly.spoken.length, 0);
    assert.match(quiet.__testing.state.notice, /No voice for this language is installed on this device/);

    // Typed questions stay silent unless Read aloud is on.
    const typedSpeech = fakeSpeech([{ lang: 'en-GB', localService: true, name: 'Daniel' }]);
    const page3 = fakePage();
    const room3 = fakeRoom();
    const storage = {};
    const typed = loadRuntime({ client: room3, page: page3, speech: typedSpeech, storage });
    typed.askBuilding({ path: 'src/parser.ts', question: 'Why?', source: 'typed' });
    room3.deliver('building-answer', { requestId: room3.sent[0][1].requestId, ...ANSWER });
    assert.equal(typedSpeech.spoken.length, 0);
    typed.talk.setSpeak(true);
    typed.askBuilding({ question: 'Why again?', source: 'typed' });
    room3.deliver('building-answer', { requestId: room3.sent[1][1].requestId, ...ANSWER });
    assert.equal(typedSpeech.spoken.length, 1);
});

test('headset: Ask opens no box; the bubble offers the questions and the building is armed for the next voice question', () => {
    const page = fakePage();
    page.scene.states = ['vr-mode'];
    const room = fakeRoom();
    const runtime = loadRuntime({ client: room, page });
    const t = runtime.__testing;
    t.cardActions(target(t), [], null).actions.find((action) => action.label === 'Ask').run();
    assert.equal(page.document.getElementById('codexr-building-talk-box'), null);
    assert.deepEqual(page.texts('building-talk answer'), ['Hold Y, B or the mic to ask, or pick a question.']);
    const labels = page.find('building-talk chip').map((node) => node.attributes['data-codexr-talk-label']);
    assert.deepEqual(labels, ['Why are you so complex?', 'Who knows you?', 'How have you changed?', 'My AI: off', 'Read aloud: off'], 'no typed box in a headset');
    assert.equal(runtime.talk.isArmed(), true);
    assert.equal(runtime.talk.currentTarget(), 'src/parser.ts');
    runtime.askBuilding({ question: 'how old are you', source: 'voice' });
    assert.equal(room.sent[0][1].question, 'how old are you');
    page.find('building-talk close')[0].listeners.click[0]();
    assert.equal(runtime.talk.isArmed(), false, 'closing the bubble disarms it');
    assert.equal(page.find('building-talk bubble').length, 0);
});

test('errors: no building pinned, an unknown name, a refused or failed answer', () => {
    const page = fakePage();
    const room = fakeRoom();
    const runtime = loadRuntime({ client: room, page });
    assert.deepEqual(plain(runtime.askBuilding({ question: 'why?' })), { ok: false, message: 'Pin a building first (click it), then ask it.' });
    assert.equal(runtime.askBuilding({ path: 'nope.ts', question: 'why?' }).message, 'No building here is called "nope.ts".');
    runtime.askBuilding({ path: 'src/parser.ts', question: 'why?' });
    room.deliver('building-answer', { requestId: room.sent[0][1].requestId, ok: false, reason: 'refused' });
    assert.deepEqual(page.texts('building-talk answer'), ['Only a scene on this computer can talk to the buildings.']);
    runtime.askBuilding({ path: 'src/parser.ts', question: 'why?' });
    room.deliver('building-answer', { requestId: room.sent[1][1].requestId, ok: false, reason: 'unknown-file', detail: '"x" is not in this analysis.' });
    assert.equal(page.texts('building-talk answer').join(' '), 'The building could not answer: "x" is not in this analysis.');
    room.deliver('building-answer', { requestId: 'stale', ...ANSWER });
    assert.equal(page.find('building-talk bubble').length, 1, 'an answer nobody waits for is ignored');
});

test('wrapLines keeps words whole and cuts only words longer than a line', () => {
    const { __testing: t } = loadRuntime();
    assert.deepEqual(plain(t.wrapLines('one two three four', 9)), ['one two', 'three', 'four']);
    assert.deepEqual(plain(t.wrapLines('abcdefghijkl', 5)), ['abcd-', 'efgh-', 'ijkl']);
    assert.deepEqual(plain(t.wrapLines('', 5)), []);
});
