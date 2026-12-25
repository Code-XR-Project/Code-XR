'use strict';

/**
 * Frames that also come inside a headset (#707 VR review, group frameloop).
 *
 * A standalone headset (Quest Browser) does not fire
 * window.requestAnimationFrame while an immersive WebXR session is
 * presenting: only the XR session's own frame loop runs. Every runtime that
 * waited on the window's frames froze in VR (dependency graph transitions,
 * historical comparison loading, evolution playback, DOM collapse, virtual
 * screen follow / face / drag, the controller corner, the forecast fly).
 *
 * 1. CodeXRCommonRuntime.requestSceneFrame / nextSceneFrame: the session's
 *    frame while presenting, the window's otherwise, a timer so it never hangs.
 * 2. A static guard: no runtime under templates/ calls
 *    requestAnimationFrame directly outside the allowlisted, session-aware
 *    places.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAssembledRuntime } = require('../helpers/runtimeAssembly.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const templatesRoot = path.join(projectRoot, 'templates');
const commonSource = readAssembledRuntime('common', 'codexrCommonRuntime.js');

function fakeTimers() {
    let now = 0;
    let nextId = 1;
    const pending = new Map();
    return {
        setTimeout(fn, ms) { const id = nextId++; pending.set(id, { at: now + (Number(ms) || 0), fn }); return id; },
        clearTimeout(id) { pending.delete(id); },
        advance(ms) {
            now += ms;
            for (const [id, entry] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
                if (entry.at <= now && pending.has(id)) { pending.delete(id); entry.fn(); }
            }
        },
        count() { return pending.size; },
    };
}

/** A frame loop whose callbacks only run when the test says so. */
function frameLoop() {
    const callbacks = new Map();
    let nextId = 1;
    return {
        requestAnimationFrame(cb) { const id = nextId++; callbacks.set(id, cb); return id; },
        cancelAnimationFrame(id) { callbacks.delete(id); },
        fire(time) { const list = [...callbacks.values()]; callbacks.clear(); list.forEach((cb) => cb(time)); },
        count() { return callbacks.size; },
    };
}

function loadCommon({ windowFrames = true } = {}) {
    const timers = fakeTimers();
    const windowLoop = frameLoop();
    const context = {
        console,
        performance: { now: () => 1234 },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        document: { querySelector: () => null },
    };
    if (windowFrames) {
        context.requestAnimationFrame = windowLoop.requestAnimationFrame;
        context.cancelAnimationFrame = windowLoop.cancelAnimationFrame;
    }
    context.window = context;
    vm.runInNewContext(commonSource, context, { filename: 'codexrCommonRuntime.js' });
    return { api: context.CodeXRCommonRuntime, timers, windowLoop };
}

function presentingScene(session) {
    return { xrSession: session, renderer: { xr: { isPresenting: true, getSession: () => session } }, is: () => true };
}

test('requestSceneFrame runs on the XR session frame while a headset presents (window frames never come)', () => {
    const { api, timers, windowLoop } = loadCommon();
    const session = frameLoop();
    const times = [];
    api.requestSceneFrame(presentingScene(session), (time) => times.push(time));
    assert.equal(session.count(), 1, 'asks the session for a frame');
    session.fire(500);
    assert.deepEqual(times, [500]);
    // The losers are cancelled: no window frame and no timer left behind.
    assert.equal(windowLoop.count(), 0);
    assert.equal(timers.count(), 0);
    timers.advance(100);
    windowLoop.fire(600);
    assert.deepEqual(times, [500], 'runs exactly once');
});

test('requestSceneFrame finds the session through renderer.xr when sceneEl.xrSession is unset', () => {
    const { api } = loadCommon();
    const session = frameLoop();
    const scene = { renderer: { xr: { isPresenting: true, getSession: () => session } } };
    let ran = false;
    api.requestSceneFrame(scene, () => { ran = true; });
    session.fire(1);
    assert.equal(ran, true);
});

test('requestSceneFrame uses the window frame on desktop', () => {
    const { api, timers, windowLoop } = loadCommon();
    const times = [];
    api.requestSceneFrame({ renderer: { xr: { isPresenting: false } } }, (time) => times.push(time));
    assert.equal(windowLoop.count(), 1, 'asks the window for a frame');
    assert.equal(timers.count(), 1, 'the never-hang timer is armed');
    windowLoop.fire(16);
    assert.deepEqual(times, [16]);
    assert.equal(timers.count(), 0, 'the timer is cleared once the frame came');
});

test('requestSceneFrame never hangs: a timer resolves it when no frame comes', async () => {
    const { api, timers } = loadCommon({ windowFrames: false });
    const session = frameLoop();
    const times = [];
    api.requestSceneFrame(presentingScene(session), (time) => times.push(time));
    timers.advance(49);
    assert.deepEqual(times, []);
    timers.advance(1);
    assert.deepEqual(times, [1234], 'the timer fires with performance.now()');
    assert.equal(session.count(), 0, 'the pending session frame is cancelled');
    session.fire(9);
    assert.deepEqual(times, [1234]);
});

test('requestSceneFrame can be cancelled before it fires', () => {
    const { api, timers, windowLoop } = loadCommon();
    let ran = false;
    const cancel = api.requestSceneFrame(null, () => { ran = true; });
    cancel();
    windowLoop.fire(1);
    timers.advance(100);
    assert.equal(ran, false);
    assert.equal(timers.count(), 0);
});

test('nextSceneFrame resolves on the session frame', async () => {
    const { api } = loadCommon();
    const session = frameLoop();
    const promise = api.nextSceneFrame(presentingScene(session));
    session.fire(42);
    assert.equal(await promise, 42);
});

// ---- static guard -------------------------------------------------------------

// Each entry is session-aware (or desktop-only by contract) and says why.
const ALLOWED = new Map([
    // The helper itself, and the camera flight (desktop only: it refuses to
    // start in a headset and ends on enter-vr).
    ['components/common/codexrCommonRuntime/sceneFrames.js', 'requestSceneFrame'],
    ['components/common/codexrCommonRuntime/cameraFlight.js', 'desktop camera flight'],
    // Samples the XR session's own frames while presenting (#471).
    ['components/codexr/render-budget/renderBudgetRuntime.js', 'session-aware sampler'],
    // Local copy of requestSceneFrame: the DOM scene does not load common/.
    ['components/codexr/virtual-screen/virtualScreenRuntime/followAndTransform.js', 'local requestSceneFrame'],
    ['xr/html/dom-visualization-template.html', 'local afterSceneFrame'],
]);

function walk(dir, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(full, out); continue; }
        if (/\.(js|html)$/.test(entry.name) && !/\.min\.js$/.test(entry.name)) { out.push(full); }
    }
    return out;
}

function codeLines(source) {
    return source.split(/\r?\n/).filter((line) => {
        const trimmed = line.trim();
        return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'));
    });
}

test('no scene runtime waits on window.requestAnimationFrame outside the session-aware places', () => {
    const scanned = ['components', 'xr'].flatMap((sub) => walk(path.join(templatesRoot, sub), []));
    // LivePanel webviews are 2D pages, never inside a headset session.
    const files = scanned.filter((file) => !file.includes(`${path.sep}livepanel${path.sep}`));
    assert.ok(files.length > 50, `scanned ${files.length} files`);
    const offenders = [];
    for (const file of files) {
        const rel = path.relative(templatesRoot, file).split(path.sep).join('/');
        if (ALLOWED.has(rel)) { continue; }
        codeLines(fs.readFileSync(file, 'utf8')).forEach((line) => {
            if (/requestAnimationFrame/.test(line)) { offenders.push(`${rel}: ${line.trim()}`); }
        });
    }
    assert.deepEqual(offenders, [], 'use CodeXRCommonRuntime.requestSceneFrame / nextSceneFrame instead');
});

test('the allowlisted files are still the session-aware ones', () => {
    const vs = fs.readFileSync(path.join(templatesRoot, 'components/codexr/virtual-screen/virtualScreenRuntime/followAndTransform.js'), 'utf8');
    assert.match(vs, /getScene\(\)\?\.xrSession/);
    assert.match(vs, /session\.requestAnimationFrame\(run\)/);
    const dom = fs.readFileSync(path.join(templatesRoot, 'xr/html/dom-visualization-template.html'), 'utf8');
    assert.match(dom, /session\.requestAnimationFrame\(run\)/);
    assert.match(dom, /afterSceneFrame\(\(\) => \{\r?\n\s*entity\.setAttribute\('babia-html'/);
});

// ---- DOM visualization: Collapse / Expand inside a headset ---------------------

/** The DOM template's inline babia-html script, run against a fake page. */
function loadDomTemplateScript({ xrSession, copies = [], onModel = () => {} }) {
    const html = fs.readFileSync(path.join(templatesRoot, 'xr/html/dom-visualization-template.html'), 'utf8');
    const script = [...html.matchAll(/<script>\r?\n([\s\S]*?)<\/script>/g)]
        .map((match) => match[1])
        .find((body) => body.includes('function applyBabiaHtml'));
    assert.ok(script, 'the DOM template carries the babia-html script');
    const timers = fakeTimers();
    const writes = [];
    const entity = {
        attributes: { 'babia-html': { html: '<p>model</p>', distanceLevels: 0.7 } },
        getAttribute(name) { return this.attributes[name] || null; },
        removeAttribute(name) { delete this.attributes[name]; writes.push(['remove', name]); },
        setAttribute(name, value) { this.attributes[name] = value; writes.push(['set', name, value.distanceLevels]); onModel(value); },
    };
    const scene = { xrSession };
    const windowFrames = [];
    const context = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        // A headset: window frames are requested and never answered.
        requestAnimationFrame: (callback) => { windowFrames.push(callback); return windowFrames.length; },
        document: {
            getElementById: () => null,
            querySelector: (selector) => (selector === '#htmlDOM' ? entity : selector === 'a-scene' ? scene : null),
            querySelectorAll: () => [...copies],
            addEventListener() {},
        },
    };
    context.window = context;
    vm.runInNewContext(script, context, { filename: 'dom-visualization-template.html' });
    return { helpers: context.CodeXRDomCollaborationHelpers, entity, writes, timers };
}

test('DOM scene: Collapse inside a headset re-adds the model on the next session frame', () => {
    const session = frameLoop();
    const { helpers, entity, writes } = loadDomTemplateScript({ xrSession: session });
    helpers.applyBabiaHtml(0.01, '<p>model</p>');
    assert.deepEqual(writes, [['remove', 'babia-html']]);
    session.fire(16);
    assert.deepEqual(writes, [['remove', 'babia-html'], ['set', 'babia-html', 0.01]], 'the model comes back collapsed');
    assert.equal(entity.attributes['babia-html'].html, '<p>model</p>');
});

test('DOM scene: the model never stays removed, even with no frame at all', () => {
    const { helpers, writes, timers } = loadDomTemplateScript({ xrSession: null });
    helpers.applyBabiaHtml(0.7, '<p>model</p>');
    timers.advance(50);
    assert.deepEqual(writes.at(-1), ['set', 'babia-html', 0.7]);
});

test('DOM scene: of two updates before the same frame, only the page of the last one stays to be drawn', () => {
    const copies = [];
    // BabiaXR adds a copy of the page when the model is set, and another one when it updates it.
    const onModel = ({ html }) => {
        for (let added = 0; added < 2; added += 1) {
            const copy = { html, remove() { copies.splice(copies.indexOf(copy), 1); } };
            copies.push(copy);
        }
    };
    const { helpers, timers } = loadDomTemplateScript({ xrSession: null, copies, onModel });
    helpers.applyBabiaHtml(0.7, '<p>first</p>');
    helpers.applyBabiaHtml(0.7, '<p>second</p>');
    timers.advance(50);
    assert.deepEqual(copies.map((copy) => copy.html), ['<p>second</p>']);
});

/** The page's html2canvas, with `draw` in place of the library's. */
function loadPictureQueue(draw) {
    const html = fs.readFileSync(path.join(templatesRoot, 'xr/html/dom-visualization-template.html'), 'utf8');
    const script = [...html.matchAll(/<script>\r?\n([\s\S]*?)<\/script>/g)].map((match) => match[1]).find((body) => body.includes('previousOldData'));
    const context = { AFRAME: { components: { 'babia-html': { Component: class {} } } }, document: { body: {} }, setTimeout, html2canvas: draw };
    context.window = context;
    vm.runInNewContext(script, context, { filename: 'dom-visualization-template.html' });
    return context.html2canvas;
}

test('DOM scene: pictures that wait for an image that never arrives do not hold those of the next save', async () => {
    const draw = loadPictureQueue((element) => (element.stuck ? new Promise(() => {}) : Promise.resolve('picture')));
    const page = Array.from({ length: 20 }, () => ({ localName: 'p', isConnected: true, stuck: true }));
    page.forEach((leaf) => { void draw(leaf); });
    await new Promise((resolve) => setTimeout(resolve, 50));
    page.forEach((leaf) => { leaf.isConnected = false; }); // saved without the image
    const next = draw({ localName: 'p', isConnected: true });
    assert.equal(await Promise.race([next, new Promise((resolve) => setTimeout(resolve, 5000, 'nothing'))]), 'picture');
});

test('DOM scene: a save that arrives before the collapsed model is drawn keeps it collapsed', () => {
    const { helpers, timers, writes } = loadDomTemplateScript({ xrSession: null });
    helpers.applyBabiaHtml(0.01);
    helpers.applyBabiaHtml(helpers.getCurrentBabiaHtmlState().distanceLevels, '<p>saved</p>'); // liveReloadDOM.js
    timers.advance(50);
    assert.deepEqual(writes.at(-1), ['set', 'babia-html', 0.01]);
});

test('DOM scene: a fixed header is placed in the page, not in the window of the scene', () => {
    // Without it, in Chromium, a header with position: fixed was 10.9 units above a page that starts at 0.
    const html = fs.readFileSync(path.join(templatesRoot, 'xr/html/dom-visualization-template.html'), 'utf8');
    assert.match(html, /#babiaHtmlDiv \{ contain: layout; \}/);
});

test('DOM scene: the pictures of a page are drawn a few at a time, without the scene in each', async () => {
    const html = fs.readFileSync(path.join(templatesRoot, 'xr/html/dom-visualization-template.html'), 'utf8');
    const script = [...html.matchAll(/<script>\r?\n([\s\S]*?)<\/script>/g)]
        .map((match) => match[1])
        .find((body) => body.includes('previousOldData'));
    const body = {};
    const inBody = (localName, holds = []) => ({ localName, parentElement: body, contains: (node) => holds.includes(node) });
    const leaves = Array.from({ length: 60 }, (_, index) => ({ localName: 'p', isConnected: true, index }));
    leaves[7].isConnected = false; // the page was saved again meanwhile
    leaves[8].ownerSVGElement = {};
    let running = 0;
    let most = 0;
    const ignored = [];
    const context = {
        AFRAME: { components: { 'babia-html': { Component: class {} } } },
        document: { body },
        setTimeout,
        html2canvas: async (element, options) => {
            running += 1;
            most = Math.max(most, running);
            ignored.push([inBody('a-scene'), inBody('style'), inBody('div', leaves)].map((node) => Boolean(options?.ignoreElements(node))));
            await new Promise((resolve) => setTimeout(resolve));
            running -= 1;
            if (element.index === 9) { throw new Error('Unable to find element in cloned iframe'); }
            return `picture ${element.index}`;
        },
    };
    context.window = context;
    vm.runInNewContext(script, context, { filename: 'dom-visualization-template.html' });

    const drawn = [];
    let failed = 0;
    for (const leaf of leaves) {
        context.html2canvas(leaf).then((picture) => drawn.push(picture), () => { failed += 1; });
    }
    for (let wait = 0; wait < 200 && drawn.length < 57; wait += 1) { await new Promise((resolve) => setTimeout(resolve, 10)); }
    assert.equal(drawn.length, 57, 'every leaf but the gone one, the part of a drawing and the failed one');
    assert.equal(failed, 1);
    assert.ok(most <= 4, `${most} copies of the document at once`);
    assert.ok(ignored.every((flags) => flags.join() === 'true,false,false'), 'the scene stays out of the copy, the page and its styles stay in');
});

test('DOM scene: the parts of a page are drawn one below another, not all from the same corner', () => {
    const html = fs.readFileSync(path.join(templatesRoot, 'xr/html/dom-visualization-template.html'), 'utf8');
    const script = [...html.matchAll(/<script>\r?\n([\s\S]*?)<\/script>/g)]
        .map((match) => match[1])
        .find((body) => body.includes('previousOldData'));
    const drawn = [];
    // As in BabiaXR 1.5.0: without an offset an element is measured from its own corner.
    class Component {
        processNodeNoOffset(node, offset, level) {
            const { left, top } = node.getBoundingClientRect();
            const from = offset || { x: left * 0.01, y: top * 0.01 };
            drawn.push([node.name, level, Math.round(left - from.x * 100), Math.round(top - from.y * 100)]);
            node.children.forEach((child) => this.processNodeNoOffset(child, from, level + 1));
        }
    }
    const context = { AFRAME: { components: { 'babia-html': { Component } } }, document: { body: {} }, setTimeout };
    context.window = context;
    vm.runInNewContext(script, context, { filename: 'dom-visualization-template.html' });

    const node = (name, left, top, width, height, children = []) => {
        const made = { name, children, getBoundingClientRect: () => ({ left, top, width, height }) };
        children.forEach((child) => { child.parentElement = made; });
        return made;
    };
    const page = node('page', 8, 750, 600, 300, [
        node('title', 0, 0, 0, 0),
        node('header', 8, 750, 600, 80, [node('h1', 28, 770, 560, 40)]),
        node('main', 8, 830, 600, 200, [node('h2', 8, 840, 600, 30)]),
        node('footer', 8, 1030, 600, 20),
    ]);
    const component = new Component();
    page.children.forEach((child) => component.processNodeNoOffset(child, null, 0));
    assert.deepEqual(drawn, [
        ['title', 0, 0, 0],
        ['header', 0, 0, 0], ['h1', 1, 20, 20],
        ['main', 0, 0, 80], ['h2', 1, 0, 90],
        ['footer', 0, 0, 280],
    ]);
});
