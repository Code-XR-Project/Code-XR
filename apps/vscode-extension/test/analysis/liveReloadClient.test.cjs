const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// XR epic, story S2 (audit CHARTS-10, CHARTS-11, LIFECYCLE-10): the live
// reload clients injected into every generated XR and DOM scene.

const projectRoot = path.resolve(__dirname, '..', '..');
const { LIVE_CHANNEL_RUNTIME, createFakeWebSocketClass, createTimers, mathWithoutJitter } = require('../helpers/fakeLiveChannel.cjs');
const { installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');
// What the generated main.js holds: the shared runtime, then the page script (liveReloadScripts.ts).
const xrSource = `${LIVE_CHANNEL_RUNTIME}\n\n${fs.readFileSync(path.join(projectRoot, 'templates', 'xr', 'live', 'liveReloadXR.js'), 'utf8')}`;
const domSource = `${LIVE_CHANNEL_RUNTIME}\n\n${fs.readFileSync(path.join(projectRoot, 'templates', 'xr', 'live', 'liveReloadDOM.js'), 'utf8')}`;
// The page's own script around babia-html, which runs before main.js.
const domPageScript = [...fs.readFileSync(path.join(projectRoot, 'templates', 'xr', 'html', 'dom-visualization-template.html'), 'utf8')
    .matchAll(/<script>\r?\n([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .find((body) => body.includes('function applyBabiaHtml'));
const WATCHDOG_MS = 45000;

function createDataEntity(id, value) {
    const entity = {
        id,
        value,
        emitted: [],
        getAttribute(name) {
            return name === 'babia-queryjson' ? entity.value : null;
        },
        setAttribute(name, next) {
            if (name === 'babia-queryjson') {
                entity.value = next;
            }
        },
        emit(name) {
            entity.emitted.push(name);
        },
    };
    return entity;
}

function loadXrClient({ dataEntities = [], offlineExport = false } = {}) {
    const sources = [];
    const timers = createTimers();
    const statuses = [];
    const context = {
        console: { log() {}, warn() {}, error() {} },
        URLSearchParams,
        Math: mathWithoutJitter(),
        location: { protocol: 'http:', host: 'localhost:3000' },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        fetch: () => Promise.resolve({ ok: false }),
        CustomEvent: class CustomEvent {
            constructor(type, init) {
                this.type = type;
                this.detail = init && init.detail;
            }
        },
        document: {
            getElementById(id) {
                if (id === 'codexr-tooling-config-virtual-screen') {
                    return { textContent: JSON.stringify({ offlineExport }) };
                }
                return null;
            },
            querySelector() {
                return { tagName: 'A-SCENE' };
            },
            querySelectorAll(selector) {
                return selector.split(', ').includes('[babia-queryjson]') ? dataEntities : [];
            },
            addEventListener() {},
            dispatchEvent(event) {
                if (event.type === 'codexr-live-reload-status') {
                    statuses.push(event.detail.status);
                }
            },
        },
    };
    context.WebSocket = createFakeWebSocketClass(sources);
    context.window = context;
    installCommonRuntime(context);
    vm.runInNewContext(xrSource, context, { filename: 'main.js' });
    return { context, sources, timers, statuses };
}

test('XR live reload: one WebSocket to /codexr-live on the page origin; a dropped one is reopened with every handler bound', () => {
    const data = createDataEntity('data', { url: './data.json' });
    const { sources, timers, statuses } = loadXrClient({ dataEntities: [data] });
    assert.equal(sources.length, 1);
    assert.equal(sources[0].url, 'ws://localhost:3000/codexr-live');
    sources[0].greet(0);

    sources[0].drop();
    assert.equal(sources.length, 1, 'no reconnect before the back-off delay');
    assert.equal(timers.live(1000).length, 1);
    timers.fire(1000);

    assert.equal(sources.length, 2);
    sources[1].greet(0);
    sources[1].receive({ type: 'dataRefresh' });
    assert.match(data.value.url, /^\.\/data\.json\?t=\d+$/, 'the reconnected socket still refreshes the data');
    assert.deepEqual(statuses.slice(0, 4), ['connecting', 'open', 'reconnecting', 'open']);
});

test('XR live reload: back-off doubles up to its cap and a greeting resets it', () => {
    const { sources, timers } = loadXrClient();
    const delays = [];
    for (let attempt = 0; attempt < 7; attempt += 1) {
        sources.at(-1).drop();
        const [timer] = timers.live().filter((candidate) => candidate.ms !== WATCHDOG_MS);
        delays.push(timer.ms);
        timers.fire(timer.ms);
    }
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    sources.at(-1).greet(0);
    sources.at(-1).drop();
    assert.equal(timers.live(1000).length, 1, 'a successful connection resets the back-off');
});

test('XR live reload: events from a replaced connection are ignored', () => {
    const { sources, timers } = loadXrClient();
    const first = sources[0];
    first.drop();
    timers.fire(1000);
    first.drop();
    assert.equal(timers.live().filter((timer) => timer.ms !== WATCHDOG_MS).length, 0);
});

test('XR live reload: a reconnect that missed an update refreshes the data once (resync)', () => {
    const data = createDataEntity('data', { url: './data.json' });
    const { sources, timers } = loadXrClient({ dataEntities: [data] });
    sources[0].greet(4);
    sources[0].drop();
    timers.fire(1000);
    sources[1].greet(4);
    assert.equal(data.value.url, './data.json', 'nothing missed: no refresh');
    sources[1].drop();
    timers.fire(1000);
    sources[2].greet(5);
    assert.match(data.value.url, /^\.\/data\.json\?t=\d+$/, 'one update was published while offline');
});

test('XR live reload: cache busting keeps query parameters and skips sources without a url', () => {
    const plain = createDataEntity('data', { url: './data.json', from: '' });
    const revision = createDataEntity('compareRight', { url: './comparison/revision-2/data.json?revision=abc' });
    const slice = createDataEntity('codexrChartDataSlice__data', { url: '', data: '[]' });
    const inline = createDataEntity('inline', { url: '', data: '[1]' });
    const raw = createDataEntity('raw', 'url: ./tree.json; path: x');
    const poisoned = createDataEntity('poisoned', { url: 'url: url: ./data.json?codexrModeRevision=1' });
    const { sources, timers } = loadXrClient({ dataEntities: [plain, revision, slice, inline, raw, poisoned] });
    sources[0].greet(0);
    sources[0].receive({ type: 'analysis-updated' });
    timers.runAll([WATCHDOG_MS]);

    assert.match(plain.value.url, /^\.\/data\.json\?t=\d+$/);
    assert.equal(plain.value.from, '');
    assert.match(revision.value.url, /^\.\/comparison\/revision-2\/data\.json\?revision=abc&t=\d+$/);
    assert.deepEqual(slice.value, { url: '', data: '[]' });
    assert.deepEqual(inline.value, { url: '', data: '[1]' });
    assert.match(raw.value, /^url: \.\/tree\.json\?t=\d+; path: x$/);
    assert.match(poisoned.value.url, /^\.\/data\.json\?codexrModeRevision=1&t=\d+$/);
    assert.deepEqual(plain.emitted, ['data-loaded']);
    assert.deepEqual(slice.emitted, []);
});

test('XR live reload: a remap made after the update arrived is not reverted (CHARTS-12)', () => {
    const data = createDataEntity('data', { url: './data.json' });
    const { context, sources, timers } = loadXrClient({ dataEntities: [data] });
    const restored = [];
    let current = { chartId: 'bars', lastKnownGoodMapping: { x_axis: 'fileName', height: 'totalLines' } };
    let pending = false;
    context.CodeXRMappingUiRuntime = {
        getState: () => JSON.parse(JSON.stringify(current)),
        hasPendingMapping: () => pending,
        restoreState: (snapshot) => restored.push(snapshot),
    };
    sources[0].greet(0);
    sources[0].receive({ type: 'analysis-updated' });
    // The visitor remaps while the charts rebuild.
    current = { chartId: 'bars', lastKnownGoodMapping: { x_axis: 'fileName', height: 'functionCount' } };
    timers.runAll([WATCHDOG_MS]);
    assert.ok(restored.length >= 1);
    for (const snapshot of restored) {
        assert.equal(snapshot.lastKnownGoodMapping.height, 'functionCount', 'the mapping on screen now is the one kept');
    }

    // A remap still being validated is left alone entirely.
    restored.length = 0;
    pending = true;
    sources[0].receive({ type: 'analysis-updated' });
    timers.runAll([WATCHDOG_MS]);
    assert.deepEqual(restored, []);
});

test('XR live reload: an offline export never opens a connection', () => {
    const { sources, statuses } = loadXrClient({ offlineExport: true });
    assert.equal(sources.length, 0);
    assert.deepEqual(statuses, ['disabled']);
});

// Characterization (XR-8): everything a data update does, in order and with the
// delay it was asked for, for the two messages that refresh an XR scene.
function traceXrUpdate(type, { boats = false, data = true } = {}) {
    const trace = [];
    const entity = createDataEntity('data', { url: './data.json' });
    const emit = entity.emit;
    entity.emit = (name) => { trace.push(`emit ${name}`); emit(name); };
    const chart = { id: 'chart', hasAttribute: (name) => boats && name === 'babia-boats' };
    const { context, sources, timers } = loadXrClient({ dataEntities: data ? [entity] : [] });
    const selected = context.document.querySelectorAll;
    context.document.querySelectorAll = (selector) => (selector === (boats ? '[babia-boats]' : '[babia-bars]') ? [chart]
        : selected(selector === '#data' ? '[babia-queryjson]' : selector));
    context.document.dispatchEvent = (event) => trace.push(`event ${event.type} ${event.detail.generation} ${event.detail.reason}`);
    context.console.warn = (message) => trace.push(`warn${message}`);
    context.CodeXRNormalAnalysisRefreshRuntime = {
        begin: (reason) => { trace.push(`begin ${reason}`); return 7; },
        complete: (generation) => trace.push(`complete ${generation}`),
    };
    context.CodeXRMappingUiRuntime = {
        getState: () => 'mapping',
        restoreState: (value) => trace.push(`restore ${value}`),
        refreshAdaptivePlacement: () => trace.push('place'),
    };
    context.CodeXRChartDebug = { getState: () => 'debug', restoreState: (value) => trace.push(`restore ${value}`) };
    context.CodeXRAnalysisTableRuntime = { renormalizeAll: (reason) => { trace.push(`renormalize ${reason}`); return 1; } };
    sources[0].receive({ type });
    if (data) { assert.match(entity.value.url, /^\.\/data\.json\?t=\d+$/); }
    timers.live().filter((timer) => timer.ms !== WATCHDOG_MS).forEach((timer) => { trace.push(`@${timer.ms}`); timer.fn(); });
    return trace;
}

test('XR live reload: what analysis-updated does, step by step (characterization)', () => {
    const settle = ['restore mapping', 'restore debug'];
    assert.deepEqual(traceXrUpdate('analysis-updated'), [
        'begin analysis-updated',
        '@100', 'emit data-loaded',
        '@260', ...settle, 'renormalize analysis-updated', 'place',
        '@300', 'complete 7', 'event codexr-normal-analysis-refreshed 7 analysis-updated',
    ]);
    assert.deepEqual(traceXrUpdate('analysis-updated', { boats: true }), [
        'begin analysis-updated',
        '@100', 'emit data-loaded',
        '@260', ...settle, 'renormalize analysis-updated', 'place',
        '@900', ...settle, 'renormalize analysis-updated-boats-settled', 'place',
        'complete 7', 'event codexr-normal-analysis-refreshed 7 analysis-updated-boats-settled',
    ]);
    assert.deepEqual(traceXrUpdate('analysis-updated', { data: false }), [
        'begin analysis-updated', 'warn No data entities found for refresh',
        'complete 7', 'event codexr-normal-analysis-refreshed 7 analysis-updated-no-data',
    ]);
});

test('XR live reload: what dataRefresh does, step by step (characterization)', () => {
    assert.deepEqual(traceXrUpdate('dataRefresh'), [
        'begin dataRefresh',
        '@240', 'renormalize dataRefresh', 'place',
        '@300', 'complete 7', 'event codexr-normal-analysis-refreshed 7 dataRefresh',
    ]);
    assert.deepEqual(traceXrUpdate('dataRefresh', { boats: true }), [
        'begin dataRefresh',
        '@240', 'renormalize dataRefresh', 'place',
        '@900', 'renormalize dataRefresh-boats-settled', 'place',
        'complete 7', 'event codexr-normal-analysis-refreshed 7 dataRefresh-boats-settled',
    ]);
    assert.deepEqual(traceXrUpdate('dataRefresh', { data: false }), [
        'begin dataRefresh', 'warn No babia-queryjson data entities found for refresh',
        'complete 7', 'event codexr-normal-analysis-refreshed 7 dataRefresh-no-data',
    ]);
});

function loadDomClient({ htmlEntity = null, pageCopies = [] } = {}) {
    const sources = [];
    const timers = createTimers();
    const reloads = [];
    const context = {
        console: { log() {}, warn() {}, error() {} },
        Math: mathWithoutJitter(),
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        requestAnimationFrame: (fn) => fn(),
        location: { protocol: 'https:', host: 'abc.trycloudflare.com', reload: () => reloads.push(Date.now()) },
        document: {
            getElementById: () => null,
            querySelector(selector) { return selector === '#htmlDOM' ? htmlEntity : null; },
            querySelectorAll(selector) { return selector === '#babiaHtmlDiv' ? [...pageCopies] : []; },
            addEventListener() {},
        },
    };
    context.WebSocket = createFakeWebSocketClass(sources);
    context.window = context;
    vm.createContext(context);
    vm.runInContext(domPageScript, context, { filename: 'dom-visualization-template.html' });
    vm.runInContext(domSource, context, { filename: 'main.js' });
    return { sources, timers, reloads, context };
}

test('DOM live reload: wss behind HTTPS; drops never reload in a loop; one reload when a reconnect missed an update', () => {
    const { sources, timers, reloads } = loadDomClient();
    assert.equal(sources[0].url, 'wss://abc.trycloudflare.com/codexr-live');
    sources[0].greet(2);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        sources.at(-1).drop();
        timers.runAll([WATCHDOG_MS]);
    }
    assert.equal(reloads.length, 0, 'no reload while the server is unreachable');
    assert.equal(sources.length, 6);
    sources.at(-1).greet(3);
    assert.equal(reloads.length, 1, 'reload once to pick up the update missed while disconnected');
});

test('DOM live reload: a reconnect that missed nothing does not reload; HTML updates still apply', () => {
    const attributes = [];
    const htmlEntity = {
        getAttribute: () => ({ distanceLevels: 0.5 }),
        removeAttribute() {},
        setAttribute: (name, value) => attributes.push([name, value]),
    };
    const { sources, timers, reloads, context } = loadDomClient({ htmlEntity });
    sources[0].greet(1);
    sources[0].drop();
    timers.fire(1000);
    sources[1].greet(1);
    assert.equal(reloads.length, 0);
    sources[1].receive({ type: 'htmlUpdated', action: 'reload-html', htmlContent: '<p>new</p>' });
    timers.runAll([WATCHDOG_MS]);
    assert.deepEqual(JSON.parse(JSON.stringify(attributes)), [['babia-html', { renderHTML: true, renderHTMLOnlyLeafs: true, html: '<p>new</p>', distanceLevels: 0.5 }]]);
    assert.equal(context.__CODEXR_DOM_HTML_PAYLOAD__, '<p>new</p>');
});

test('DOM live reload: a save removes the page copy BabiaXR measured for the previous model (XR-B2)', () => {
    const pageCopies = [];
    const htmlEntity = {
        getAttribute: () => ({ distanceLevels: 0.5 }),
        removeAttribute() {},
        // babia-html appends one hidden copy of the page every time it starts.
        setAttribute() {
            const copy = { remove: () => pageCopies.splice(pageCopies.indexOf(copy), 1) };
            pageCopies.push(copy);
        },
    };
    const { sources, timers } = loadDomClient({ htmlEntity, pageCopies });
    sources[0].greet(1);
    for (let save = 1; save <= 3; save += 1) {
        sources[0].receive({ type: 'htmlUpdated', action: 'reload-html', htmlContent: `<p>${save}</p>` });
        timers.runAll([WATCHDOG_MS]);
    }
    assert.equal(pageCopies.length, 1, 'only the copy of the model on screen is left');
});
