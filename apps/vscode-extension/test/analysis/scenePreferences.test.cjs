/**
 * #714: the XR scene and voice defaults the host writes into every scene
 * (core/charts/scenePreferences.ts, the SCENE_PREFERENCES
 * placeholder of xr-visualization.html) and what the voice runtime makes of
 * them. The keys, defaults and validation come from packages/user-preferences.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { installCommonRuntime, readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const holder = require(path.join(projectRoot, 'out', 'core', 'charts', 'scenePreferences.js'));
const shared = require(path.join(projectRoot, '..', '..', 'packages', 'user-preferences', 'src', 'scenePreferences.js'));
const source = readAssembledRuntime('voice', 'codexrVoiceRuntime.js');

/** The runtime over a document that holds only the preferences element (no body: nothing mounts). */
function runtimeWith(preferencesJson, storage = {}) {
    const store = new Map(Object.entries(storage));
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => 0,
        clearTimeout: () => {},
        localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
        document: {
            getElementById: (id) => (id === 'codexr-scene-preferences' && preferencesJson !== null ? { textContent: preferencesJson } : null),
        },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(source, sandbox, { filename: 'codexrVoiceRuntime.js' });
    return { runtime: sandbox.CodeXRVoiceRuntime, store };
}

test('the scene template carries the preferences element, filled by the structural placeholders', () => {
    const template = fs.readFileSync(path.join(projectRoot, 'templates', 'xr', 'file', 'xr-visualization.html'), 'utf8');
    assert.match(template, /<script id="codexr-scene-preferences" type="application\/json">\$\{SCENE_PREFERENCES\}<\/script>/);
    const structure = fs.readFileSync(path.join(projectRoot, 'src', 'core', 'charts', 'processing', 'placeholders', 'createStructure.ts'), 'utf8');
    assert.match(structure, /placeholders\.set\('SCENE_PREFERENCES', scenePreferencesJson\(\)\)/);
    // The voice runtime loads after it, so the element is in the document when the runtime mounts.
    assert.ok(template.indexOf('codexr-scene-preferences') < template.indexOf('codexrVoiceRuntime.js'));
});

test('the core keeps the host payload opaque and serialises it safely inside a script element', () => {
    assert.equal(holder.scenePreferencesJson({}), '{}');
    holder.setScenePreferences({ voice: { enabled: false, note: '</script><b>' } });
    assert.deepEqual(holder.getScenePreferences(), { voice: { enabled: false, note: '</script><b>' } });
    const json = holder.scenePreferencesJson();
    assert.ok(!json.includes('<'), json);
    assert.deepEqual(JSON.parse(json), { voice: { enabled: false, note: '</script><b>' } });
    holder.setScenePreferences({});
});

test('without host preferences the voice runtime keeps its defaults', () => {
    for (const json of [null, '', '{}', 'not json', '{"voice":"x"}']) {
        const { runtime } = runtimeWith(json);
        assert.deepEqual({ ...runtime.hostPreferences() }, { enabled: true, language: 'auto', readAloud: 'all' }, String(json));
    }
});

test('the runtime reads the payload the shared package builds, and rejects values outside it', () => {
    const payload = shared.scenePreferencesPayload((key) => ({ 'voice.enabled': false, 'voice.language': 'es', 'voice.readAloud': 'answer' })[key]);
    const { runtime } = runtimeWith(JSON.stringify(payload));
    // #1175: one engine in every browser, so a host that still sends an engine choice is not read.
    assert.deepEqual({ ...runtime.hostPreferences() }, { enabled: false, language: 'es', readAloud: 'answer' });
    const odd = runtimeWith(JSON.stringify({ voice: { enabled: 'no', language: 'fr', engine: 'cloud' } })).runtime;
    assert.deepEqual({ ...odd.hostPreferences() }, { enabled: true, language: 'auto', readAloud: 'all' });
});

test('voice off in the host: nothing of the AI chat, and the people of the room still talk (#1445)', () => {
    // A document whose every element takes whatever the page asks of it.
    const element = () => new Proxy(function anything() {}, { get: (_target, key) => (key === Symbol.toPrimitive ? () => '' : element()), set: () => true, apply: () => element() });
    const mounted = (enabled) => {
        const asked = [];
        const sandbox = {
            console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
            location: { protocol: 'http:', hostname: 'localhost' }, navigator: {}, addEventListener() {},
            CodeXRAgentVoiceHost: { status: () => { asked.push('status'); return new Promise(() => {}); }, send() {} },
            document: { body: element(), head: element(), addEventListener() {}, createElement: element, querySelector: () => null, querySelectorAll: () => [],
                getElementById: (id) => (id === 'codexr-scene-preferences' ? { textContent: JSON.stringify({ voice: { enabled } }) } : null) },
        };
        sandbox.window = sandbox;
        vm.runInNewContext(source, sandbox, { filename: 'codexrVoiceRuntime.js' });
        return { state: sandbox.CodeXRVoiceRuntime.getState(), room: sandbox.CodeXRRoomVoice, asked: asked.length };
    };
    const off = mounted(false);
    assert.deepEqual([off.state.mounted, off.state.disabledByHost, off.state.available, off.asked], [true, true, false, 0]);
    assert.equal(typeof off.room.setMuted, 'function', 'the voice between people is there');
    assert.ok(mounted(true).asked > 0, 'with it on, the scene asks for the chats');
});

/** A voice runtime with stand-ins for its parts, told of changes as the room tells it. */
function liveRuntime(initial = {}, storage = {}, handlers = {}) {
    const { runtime, store } = runtimeWith(JSON.stringify({ voice: initial }), storage);
    const seen = [];
    const speaker = runtime.__testing.createAgentSpeaker({ localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) } }, { setting: () => runtime.hostPreferences().readAloud, ...handlers });
    runtime.__testing.setSpeakerForTests(speaker);
    runtime.__testing.setHudForTests({ setLang() {}, isCommandBoxOpen: () => false, announce: (_kind, text) => seen.push(text), setAgent() {} });
    return { runtime, store, seen, speaker, change: (voice) => runtime.__testing.onHostPreferences({ voice: { ...initial, ...voice } }) };
}

test('#1168 a change of the settings reaches an open scene, and only what changed', () => {
    const { runtime, change } = liveRuntime();
    runtime.setLang('es');
    change({ readAloud: 'answer' });
    assert.equal(runtime.getState().lang, 'es', 'the language picked in the scene stays');
    assert.equal(runtime.hostPreferences().readAloud, 'answer');
    change({ readAloud: 'answer', language: 'en' });
    assert.equal(runtime.getState().lang, 'en');
    change({ enabled: false });
    assert.equal(runtime.getState().disabledByHost, true);
    change({ enabled: true });
    assert.equal(runtime.getState().disabledByHost, false);
});

test('#1168 what is read aloud: the setting decides, the sound button wins until it changes', () => {
    const { store, speaker, change } = liveRuntime();
    assert.equal(speaker.enabled(), true);
    speaker.setEnabled(false);
    assert.equal(store.get('codexr:voice:read-aloud'), 'off');
    change({ language: 'en' });
    assert.equal(speaker.enabled(), false, 'another setting does not touch the button');
    change({ readAloud: 'answer' });
    assert.equal(speaker.enabled(), true, 'just chosen: heard');
    change({ readAloud: 'off' });
    assert.equal(speaker.enabled(), false);
    speaker.setEnabled(true);
    assert.equal(speaker.enabled(), true, 'the button still turns it on here');
    // Changed with no scene open: what the button said under the other value is forgotten.
    assert.equal(liveRuntime({ readAloud: 'off' }, { 'codexr:voice:read-aloud': 'on' }).speaker.enabled(), false);
    assert.equal(liveRuntime({ readAloud: 'answer' }, { 'codexr:voice:read-aloud': 'off' }).speaker.enabled(), true);
});

test('#1471 a guest who muted the AI keeps it muted, whatever the host has read aloud', () => {
    const { store, speaker, change } = liveRuntime({}, {}, { guest: () => true });
    speaker.setEnabled(false);
    change({ readAloud: 'answer' });
    assert.equal(speaker.enabled(), false);
    change({ readAloud: 'off' });
    change({ readAloud: 'all' });
    assert.equal(speaker.enabled(), false);
    assert.equal(liveRuntime({ readAloud: 'answer' }, Object.fromEntries(store), { guest: () => true }).speaker.enabled(), false, 'the page loaded again');
    speaker.setEnabled(true);
    assert.equal(speaker.enabled(), true);
    change({ readAloud: 'off' });
    assert.equal(speaker.enabled(), false, 'the host has nothing read');
});

test('#1168 only the final answer: the messages before it are shown, not read', async () => {
    const { runtime, seen } = liveRuntime({ readAloud: 'answer' });
    const spoken = [];
    runtime.__testing.setSpeakerForTests({ enabled: () => true, reads: () => true, speak: async (text) => { spoken.push(text); return { spoken: true }; } });
    await runtime.__testing.onProgress({ text: 'I will read the parser.' });
    await runtime.__testing.onProgress({ text: 'Done.' });
    await runtime.__testing.onReply({ text: 'Done.' });
    assert.deepEqual(seen, ['I will read the parser.', 'Done.', 'Done.']);
    assert.deepEqual(spoken, ['Done.'], 'the answer is read even when it was also its last message');
});

test('every click reaches the host, the same one again too: another page may have chosen something else since (#1402)', () => {
    const seen = [];
    const sandbox = { console, setTimeout: () => 0, clearTimeout() {}, document: { getElementById: () => null, querySelector: () => null }, CodeXRHostBridge: { reportSceneSelection: (target) => seen.push(target.path) } };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    for (const path of ['a.js', 'a.js']) { sandbox.CodeXRCommonRuntime.reportSceneSelection({ path }); }
    assert.deepEqual(seen, ['a.js', 'a.js']);
});
