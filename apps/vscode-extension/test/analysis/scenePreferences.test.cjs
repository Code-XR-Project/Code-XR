/**
 * #714: the XR scene and voice defaults the host writes into every scene
 * (core/analysis/scene-assets/scenePreferences.ts, the SCENE_PREFERENCES
 * placeholder of xr-visualization.html) and what the voice runtime makes of
 * them. The keys, defaults and validation come from packages/user-preferences.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const holder = require(path.join(projectRoot, 'out', 'core', 'analysis', 'scene-assets', 'scenePreferences.js'));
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
        assert.deepEqual({ ...runtime.hostPreferences() }, { enabled: true, language: 'auto', engine: 'auto', aiInterpretation: 'ask' }, String(json));
    }
});

test('the runtime reads the payload the shared package builds, and rejects values outside it', () => {
    const payload = shared.scenePreferencesPayload((key) => ({ 'voice.enabled': false, 'voice.language': 'es', 'voice.engine': 'local', 'voice.aiInterpretation': 'off' })[key]);
    const { runtime } = runtimeWith(JSON.stringify(payload));
    assert.deepEqual({ ...runtime.hostPreferences() }, { enabled: false, language: 'es', engine: 'local', aiInterpretation: 'off' });
    const odd = runtimeWith(JSON.stringify({ voice: { enabled: 'no', language: 'fr', engine: 'cloud', aiInterpretation: 'always' } })).runtime;
    assert.deepEqual({ ...odd.hostPreferences() }, { enabled: true, language: 'auto', engine: 'auto', aiInterpretation: 'ask' });
});

test('AI interpretation off in the host: never asked, and the voice command cannot turn it on', () => {
    const { runtime } = runtimeWith(JSON.stringify({ voice: { aiInterpretation: 'off' } }), { 'codexr:voice:ai-consent': 'granted' });
    assert.equal(runtime.getState().aiConsent, 'revoked', 'the host wins over a consent stored by an earlier scene');
    assert.equal(runtime.setAiInterpretation(true), 'revoked');
    const asking = runtimeWith(JSON.stringify({ voice: { aiInterpretation: 'ask' } }), { 'codexr:voice:ai-consent': 'granted' }).runtime;
    assert.equal(asking.getState().aiConsent, 'granted');
});

test('voice commands off in the host: the runtime does not mount', () => {
    const { runtime } = runtimeWith(JSON.stringify({ voice: { enabled: false } }));
    const sandboxDocument = { body: {}, getElementById: (id) => (id === 'codexr-scene-preferences' ? { textContent: '{"voice":{"enabled":false}}' } : null) };
    // Mount reads the document of its root; swap in one with a body.
    const loaded = (() => {
        const sandbox = { console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout: () => {}, document: sandboxDocument };
        sandbox.window = sandbox;
        vm.runInNewContext(source, sandbox, { filename: 'codexrVoiceRuntime.js' });
        return sandbox.CodeXRVoiceRuntime;
    })();
    assert.equal(loaded.getState().mounted, false);
    assert.equal(loaded.getState().disabledByHost, true);
    assert.equal(loaded.mount(), false);
    assert.equal(runtime.getState().mounted, false);
});
