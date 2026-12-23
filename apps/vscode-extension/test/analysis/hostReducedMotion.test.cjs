/**
 * #934: the host's Reduce motion (the Code-XR IDE's Settings > Appearance)
 * reaches the scene: written into the scene's preferences (`motion.reduce`)
 * and sent live as `scene-preferences` to the room. The common runtime adds
 * it to the OS query; the render budget, the dependency graph and the voice
 * HUD ask it. VS Code's scenes carry no `motion`, so they follow the OS alone.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAssembledRuntime, installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');

/** A scene page: the preferences element (or none), an OS query, a collaboration client that records its handlers. */
function scenePage({ preferences = null, osReduced = false } = {}) {
    const attributes = new Map();
    const queryListeners = [];
    const handlers = new Map();
    const query = { matches: osReduced, addEventListener: (type, fn) => { if (type === 'change') { queryListeners.push(fn); } } };
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: () => ({ unref() {} }),
        matchMedia: (text) => (text === '(prefers-reduced-motion: reduce)' ? query : { matches: false }),
        document: {
            documentElement: {
                setAttribute: (name, value) => attributes.set(name, value),
                removeAttribute: (name) => attributes.delete(name),
            },
            getElementById: (id) => (id === 'codexr-scene-preferences' && preferences !== null ? { textContent: JSON.stringify(preferences) } : null),
            querySelector: () => null,
        },
        CodeXRCollaborationRuntime: { getClient: () => ({ onMessage: (type, fn) => handlers.set(type, fn) }) },
    };
    sandbox.window = sandbox;
    const common = installCommonRuntime(sandbox);
    return {
        sandbox, common, attributes, handlers,
        setOs(reduced) { query.matches = reduced; queryListeners.forEach((fn) => fn()); },
        roomSays(payload) { handlers.get('scene-preferences')({ type: 'scene-preferences', payload }); },
    };
}

test('#934 without the host\'s preference the scene follows the OS, as before (VS Code)', () => {
    const voiceOnly = scenePage({ preferences: { version: 1, voice: { enabled: true } } });
    assert.equal(voiceOnly.common.prefersReducedMotion(), false);
    assert.equal(voiceOnly.attributes.has('data-codexr-reduce-motion'), false);
    assert.equal(scenePage({ preferences: null, osReduced: true }).common.prefersReducedMotion(), true);
    assert.equal(scenePage({ preferences: { motion: { reduce: false } }, osReduced: true }).common.prefersReducedMotion(), true, 'Auto in the IDE leaves the OS in charge');
});

test('#934 the host\'s Reduce motion in the page turns it on and marks <html> for the CSS', () => {
    const page = scenePage({ preferences: { motion: { reduce: true } } });
    assert.equal(page.common.prefersReducedMotion(), true);
    assert.equal(page.attributes.has('data-codexr-reduce-motion'), true);
    assert.equal(scenePage({ preferences: { motion: { reduce: 'yes' } } }).common.prefersReducedMotion(), false, 'only true counts');
});

test('#934 the room\'s scene-preferences changes it live, and the listeners hear each change once', () => {
    const page = scenePage({ preferences: { motion: { reduce: false } } });
    const heard = [];
    page.common.onReducedMotionChange((reduced) => heard.push(reduced));
    assert.equal(typeof page.handlers.get('scene-preferences'), 'function', 'listens to the room from the start');
    page.roomSays({ voice: {}, motion: { reduce: true } });
    assert.equal(page.common.prefersReducedMotion(), true);
    assert.equal(page.attributes.has('data-codexr-reduce-motion'), true);
    page.roomSays({ voice: {}, motion: { reduce: true } });
    page.roomSays({ voice: {}, motion: { reduce: false } });
    assert.equal(page.attributes.has('data-codexr-reduce-motion'), false);
    assert.deepEqual(heard, [true, false]);
    // The OS still counts on its own, and its changes are heard too.
    page.setOs(true);
    page.roomSays({ motion: { reduce: true } });
    page.setOs(false);
    assert.deepEqual(heard, [true, false, true]);
    assert.equal(page.common.prefersReducedMotion(), true);
});

test('#1168 any runtime can follow the host\'s preferences', () => {
    const page = scenePage({ preferences: { voice: { enabled: true } } });
    assert.deepEqual({ ...page.common.embeddedScenePreferences().voice }, { enabled: true });
    assert.equal(scenePage().common.embeddedScenePreferences(), null);
    const heard = [];
    page.common.onScenePreferencesChange(() => { throw new Error('a broken listener stops nobody'); });
    const stop = page.common.onScenePreferencesChange((payload) => heard.push(payload.voice.enabled));
    page.roomSays({ voice: { enabled: false } });
    stop();
    page.roomSays({ voice: { enabled: true } });
    assert.deepEqual(heard, [false]);
});

test('#934 the render budget pins static under the host\'s preference and follows it live', () => {
    const page = scenePage({ preferences: { motion: { reduce: true } } });
    const frames = [];
    Object.assign(page.sandbox, { requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; }, cancelAnimationFrame() {} });
    vm.runInNewContext(readAssembledRuntime('render-budget', 'renderBudgetRuntime.js'), page.sandbox);
    const budget = page.sandbox.CodeXRRenderBudgetRuntime;
    const seen = [];
    budget.subscribe((snapshot) => seen.push(snapshot.quality));
    assert.equal(budget.getSnapshot().quality, 'static');
    page.roomSays({ motion: { reduce: false } });
    assert.equal(budget.getSnapshot().quality, 'full');
    page.roomSays({ motion: { reduce: true } });
    assert.equal(budget.getSnapshot().quality, 'static');
    assert.deepEqual(seen, ['static', 'full', 'static']);
});

test('#934 the dependency graph, its smell overlay and the voice HUD ask the common runtime', () => {
    const graph = readAssembledRuntime('dependency-graph', 'dependencyGraphRuntime.js');
    assert.match(graph, /transitionDuration: function \(\) \{[\s\S]*?common\.prefersReducedMotion\(\)[\s\S]*?return reduced \? 0 : 600;/);
    assert.match(graph, /duration: this\.transitionDuration\(\)/);
    assert.match(graph, /function prefersReducedMotion\(\) \{\s*\/\/ #934[^\n]*\n\s*var common = root\.CodeXRCommonRuntime;/);
    const voice = readAssembledRuntime('voice', 'codexrVoiceRuntime.js');
    assert.match(voice, /html\[data-codexr-reduce-motion\] \.cxv-mic\[data-state="listening"\] \.cxv-ring\{animation:none/);
});
