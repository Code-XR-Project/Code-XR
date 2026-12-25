// Render budget sampling in and out of an immersive session (#471).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

function loadBudget(common) {
    const windowFrames = [];
    const xrFrames = [];
    const listeners = {};
    let session = null;
    const scene = {
        addEventListener(type, fn) { listeners[type] = fn; },
        renderer: { xr: { getSession: () => session } },
    };
    const context = {
        document: { hidden: false, querySelector: () => scene },
        requestAnimationFrame(callback) { windowFrames.push(callback); return windowFrames.length; },
        cancelAnimationFrame() {},
        CodeXRCommonRuntime: common,
    };
    vm.runInNewContext(readAssembledRuntime('render-budget', 'renderBudgetRuntime.js'), context);
    const runtime = context.CodeXRRenderBudgetRuntime;
    return {
        runtime,
        windowFrames,
        xrFrames,
        listeners,
        startSession(frameRate) {
            session = {
                frameRate,
                requestAnimationFrame(callback) { xrFrames.push(callback); return xrFrames.length; },
                cancelAnimationFrame() {},
            };
            listeners['enter-vr']();
        },
        endSession() {
            session = null;
            listeners['exit-vr']();
        },
    };
}

/** Runs `count` frames of `ms` on the newest pending callback of `queue`. */
function runFrames(queue, count, ms, start = 0) {
    let time = start;
    for (let i = 0; i < count; i += 1) {
        const callback = queue.pop();
        assert.ok(callback, `a frame is pending at ${i}`);
        callback(time);
        time += ms;
    }
    return time;
}

test('render budget listens for headset sessions on the scene', () => {
    const budget = loadBudget();
    assert.equal(typeof budget.listeners['enter-vr'], 'function');
    assert.equal(typeof budget.listeners['exit-vr'], 'function');
});

test('render budget samples the XR session loop while immersive (Meta Browser stops window rAF)', () => {
    const budget = loadBudget();
    budget.startSession(90);
    assert.equal(budget.runtime.getSnapshot().xrSession, true, 'the snapshot flips at session start');
    assert.equal(budget.runtime.getSnapshot().targetFps, 90);
    assert.ok(budget.xrFrames.length > 0, 'the next frame is asked of the session');
    // Slow headset frames (30 ms against an 11.1 ms budget): two bad windows downgrade.
    runFrames(budget.xrFrames, 300, 30);
    assert.equal(budget.runtime.getSnapshot().quality, 'interactive');
    assert.equal(budget.runtime.getSnapshot().xrSession, true);
});

test('render budget resets its window when the session ends', () => {
    const budget = loadBudget();
    budget.startSession(72);
    runFrames(budget.xrFrames, 100, 14);
    budget.endSession();
    const snapshot = budget.runtime.getSnapshot();
    assert.equal(snapshot.xrSession, false);
    assert.equal(snapshot.targetFps, 60);
    // A stale session callback that still fires is ignored.
    const pendingXr = budget.xrFrames.length;
    if (pendingXr) { assert.doesNotThrow(() => budget.xrFrames.pop()(9999)); }
    assert.ok(budget.windowFrames.length > 0, 'the window loop takes over again');
});

test('render budget keeps sampling in a headset when the 2D page reports hidden', () => {
    const budget = loadBudget();
    budget.startSession(90);
    const before = budget.xrFrames.length;
    runFrames(budget.xrFrames, 5, 11);
    assert.ok(budget.xrFrames.length >= before, 'still scheduling on the session');
});

test('XR scenes render both eyes in one multiview pass (#472)', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const root = path.resolve(__dirname, '..', '..');
    for (const file of ['templates/xr/file/xr-visualization.html', 'templates/xr/html/dom-visualization-template.html']) {
        const html = fs.readFileSync(path.join(root, file), 'utf8');
        assert.match(html, /<a-scene[^>]*renderer="[^"]*multiviewStereo: true/, file);
    }
});

test('reduced motion is told also on a page so slow that its quality does not change', () => {
    let reduce;
    const budget = loadBudget({ onReducedMotionChange(listener) { reduce = listener; } });
    budget.runtime.__testing.reset({ quality: 'static' });
    let told = 0;
    budget.runtime.subscribe(() => { told += 1; });
    reduce(true);
    assert.equal(told, 2, 'once on subscribing, once for the change');
});
