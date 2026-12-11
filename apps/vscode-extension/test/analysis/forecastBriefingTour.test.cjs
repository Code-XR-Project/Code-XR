'use strict';

/**
 * The Briefing tour (#646, docs/briefing/tour.md): the server attaches the
 * Project briefing to the forecast entity (core/server/analysis/
 * forecastBriefing.ts, ForecastService.attachBriefing, wireForecast), and
 * the forecast runtime's briefingTour part turns it into stops and caption
 * cards. The pure parts run here in a bare vm; the camera, the card and the
 * hand-back run in test/runners/run-forecast-harness.cjs (--tour).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-dataset.json'));
const sampleBriefingPath = path.join(projectRoot, 'test', 'manual', 'forecast', 'sample-briefing.json');
const { buildSampleBriefing } = require(path.join(projectRoot, 'test', 'manual', 'forecast', 'buildSampleBriefing.cjs'));
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', ...parts));
const { writeForecastBriefing, buildForecastBriefing, TOUR_BRIEFING_LIMIT } = out('server', 'analysis', 'forecastBriefing.js');
const { wireForecast } = out('server', 'analysis', 'forecastHostWiring.js');
const { ForecastService } = out('forecast', 'forecastService.js');

const plain = (value) => JSON.parse(JSON.stringify(value));

function loadTesting() {
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    vm.runInNewContext(readAssembledRuntime('forecast', 'forecastRuntime.js'), sandbox, { filename: 'forecastRuntime.js' });
    return sandbox.CodeXRForecastRuntime;
}

const runtime = loadTesting();
const t = runtime.__testing;
const briefing = t.normalizeBriefing(JSON.parse(fs.readFileSync(sampleBriefingPath, 'utf8')));
const files = t.normalizeDataset(sample).files;

// ---- Server side -----------------------------------------------------------------

test('the committed harness briefing is exactly what the core builds from the sample', () => {
    assert.deepEqual(JSON.parse(fs.readFileSync(sampleBriefingPath, 'utf8')), plain(buildSampleBriefing()),
        'regenerate it: node test/manual/forecast/buildSampleBriefing.cjs');
});

test('writeForecastBriefing writes the briefing next to the datasets and returns its URL', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-tour-'));
    try {
        // No data.json: the reader rejects, and the briefing still comes from the forecast just computed.
        const url = await writeForecastBriefing(root, 3, sample);
        assert.equal(url, '/forecast/briefing-3.json');
        const written = JSON.parse(fs.readFileSync(path.join(root, 'forecast', 'briefing-3.json'), 'utf8'));
        assert.ok(written.items.length > 0 && written.items.length <= TOUR_BRIEFING_LIMIT);
        assert.equal(written.projectName, 'Code-XR');
        assert.ok(written.items.some((item) => item.kind === 'file'));
        // Nothing at all: an empty briefing, never a throw.
        const empty = await buildForecastBriefing(root, null);
        assert.equal(empty.items.length, 0);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('writeForecastBriefing reads the analysis under the static root when there is one', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-tour-'));
    try {
        fs.cpSync(path.join(projectRoot, 'test', 'ai_agents', 'fixtures', 'agent-context'), root, { recursive: true });
        const url = await writeForecastBriefing(root, 1, null);
        const written = JSON.parse(fs.readFileSync(path.join(root, url), 'utf8'));
        assert.ok(written.items.length > 0, 'the fixture analysis has items');
        assert.ok(written.analyses.some((line) => line.available), 'it read the analysis files');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('attachBriefing lands only on the revision it was built for', () => {
    const service = new ForecastService({ root: '/p', staticRoot: '/tmp/none' });
    const seen = [];
    service.onEntity((entity) => seen.push(entity));
    service.attachBriefing(1, '/forecast/briefing-1.json');
    assert.equal(seen.length, 0, 'nothing ready yet');
    service.entity = { ...service.entity, status: 'ready', revision: 2, datasetUrl: '/forecast/forecast-2.json', briefingUrl: null };
    service.attachBriefing(1, '/forecast/briefing-1.json');
    assert.equal(seen.length, 0, 'a stale revision is ignored');
    service.attachBriefing(2, '/forecast/briefing-2.json');
    assert.equal(seen.at(-1).briefingUrl, '/forecast/briefing-2.json');
    service.dispose();
});

test('the host wiring builds the briefing once per ready forecast and publishes it', async () => {
    const published = [];
    const asked = [];
    const disposables = [];
    const slot = wireForecast({
        enabled: true, sessionId: 's-tour', staticRoot: '/tmp/x', target: { targetType: 'directory', targetPath: '/p' },
        publish: (entity) => published.push(entity), disposables,
        writeBriefing: async (staticRoot, revision) => { asked.push([staticRoot, revision]); return `/forecast/briefing-${revision}.json`; },
    });
    assert.equal(disposables.length, 2);
    const service = slot.service;
    service.setEntity({ status: 'loading' });
    assert.equal(asked.length, 0, 'nothing to brief while loading');
    service.setEntity({ status: 'ready', revision: 1, datasetUrl: '/forecast/forecast-1.json', briefingUrl: null });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(asked, [['/tmp/x', 1]], 'one briefing for the revision');
    assert.equal(published.at(-1).briefingUrl, '/forecast/briefing-1.json', 'the entity is published again with it');
    assert.equal(published.at(-1).datasetUrl, '/forecast/forecast-1.json');
    disposables.forEach((dispose) => dispose());
    service.dispose();
});

// ---- Runtime: stops and cards ---------------------------------------------------------

test('the entity keeps the briefing URL; a malformed briefing is refused', () => {
    assert.equal(t.normalizeEntity({ status: 'ready', revision: 2, datasetUrl: '/f.json', briefingUrl: '/b.json' }).briefingUrl, '/b.json');
    assert.equal(t.normalizeEntity({ status: 'ready', revision: 2, datasetUrl: '/f.json' }).briefingUrl, null);
    assert.equal(t.normalizeBriefing(null), null);
    assert.equal(t.normalizeBriefing({ items: 'no' }), null);
    const odd = t.normalizeBriefing({ headline: { health: 'panic' }, items: [{ id: 'x', kind: 'weird', title: 't' }, { id: 'f', kind: 'file', title: 'a.ts', level: 'NOPE', reasons: [{ text: 1 }, { source: 'forecast', label: 'storm', text: 'ok' }] }] });
    assert.equal(odd.headline.health, 'watch');
    assert.equal(odd.items.length, 1);
    assert.equal(odd.items[0].level, 'LOW');
    assert.equal(odd.items[0].reasons.length, 1);
});

test('stops: the intro, then the items in rank order with the framing each kind gets', () => {
    const stops = plain(t.tourStops(briefing, files));
    assert.deepEqual(stops.map((stop) => [stop.kind, stop.framing]), [
        ['intro', 'wide'], ['cycle', 'group'], ['file', 'building'], ['file', 'building'], ['file', 'building'],
        ['file', 'building'], ['file', 'building'], ['author', 'wide'], ['event', 'wide'],
    ]);
    assert.deepEqual(stops.slice(1).map((stop) => stop.item.rank), [1, 2, 3, 4, 5, 6, 7, 8]);
    const cycle = stops[1];
    assert.deepEqual(cycle.indices.map((index) => files[index].path).sort(), briefing.items[0].related.slice().sort(), 'the cycle frames its files');
    assert.equal(files[stops[2].indices[0]].path, briefing.items[1].path, 'a file stop is its building');
    assert.ok(stops[7].highlight.length > 0 && stops[7].indices.length === 0, 'the truck factor is a wide shot with its files lit');
});

test('stops: a file the city does not draw is skipped, a cycle outside it is a wide shot, no items no tour', () => {
    const odd = t.normalizeBriefing({
        headline: { health: 'act', title: 'x', summary: '' },
        items: [
            { id: 'file:gone', kind: 'file', rank: 1, title: 'gone/nowhere.ts', path: 'gone/nowhere.ts', level: 'HIGH' },
            { id: 'cycle:1', kind: 'cycle', rank: 2, title: 'Cycle', related: ['gone/a.ts', 'gone/b.ts'], level: 'HIGH' },
            // A path relative to another root still finds its building by suffix.
            { id: 'file:short', kind: 'file', rank: 3, title: 'riskReports.ts', path: 'src/core/agent-context/riskReports.ts', level: 'HIGH' },
        ],
    });
    const stops = plain(t.tourStops(odd, files));
    assert.deepEqual(stops.map((stop) => [stop.kind, stop.framing]), [['intro', 'wide'], ['cycle', 'wide'], ['file', 'building']]);
    assert.match(files[stops[2].indices[0]].path, /agent-context\/riskReports\.ts$/);
    assert.deepEqual(plain(t.tourStops(t.normalizeBriefing({ items: [] }), files)), []);
    assert.deepEqual(plain(t.tourStops(null, files)), []);
});

test('caption cards: rank badge, level and sources, reasons with short names, the advice, the stop count', () => {
    const stops = t.tourStops(briefing, files);
    const intro = plain(t.tourCardModel(stops[0], 0, stops.length, briefing));
    assert.equal(intro.title, briefing.headline.title);
    assert.equal(intro.badge, '8');
    assert.equal(intro.footer, 'Stop 1 of 9  -  the whole city');
    assert.match(intro.rows[1].lines.join(' '), /^8 stops: 5 files, 1 cycle, 1 knowledge risk, 1 history event/);
    const file = plain(t.tourCardModel(stops[2], 2, stops.length, briefing));
    assert.equal(file.badge, '#2');
    assert.equal(file.title, 'agent-context/riskReports.ts');
    assert.equal(file.chips[0].text, 'HIGH  6.0');
    assert.deepEqual(file.chips.slice(1).map((chip) => chip.text), briefing.items[1].sources);
    assert.equal(file.rows.at(-1).label, 'Today');
    for (const row of file.rows) {
        assert.ok(row.lines.length >= 1 && row.lines.length <= 2);
        assert.ok(row.lines.every((line) => line.length <= 60), 'every line fits the card');
        assert.ok(row.lines.every((line) => !/\w\/\w+\/\w/.test(line)), 'long paths are shortened to names');
    }
    assert.equal(file.footer, 'Stop 3 of 9  -  its building');
});

test('wrapText and shortenPaths', () => {
    assert.deepEqual(plain(t.wrapText('one two three four', 9, 3)), ['one two', 'three', 'four']);
    assert.deepEqual(plain(t.wrapText('one two three four five six', 9, 2)), ['one two', 'three...']);
    assert.deepEqual(plain(t.wrapText('', 9, 2)), []);
    assert.equal(t.shortenPaths('a/b/c.ts (rain), d/e.ts -> f.ts'), 'c.ts (rain), e.ts -> f.ts');
});

test('the API is there without a document, and nothing runs', () => {
    for (const name of ['startTour', 'stopTour', 'nextStop', 'previousStop', 'pauseTour', 'resumeTour', 'getTourState']) {
        assert.equal(typeof runtime[name], 'function', name);
    }
    assert.equal(runtime.getTourState().active, false);
    assert.equal(runtime.nextStop(), false, 'no tour, nothing to advance');
    assert.equal(runtime.stopTour(), false);
    assert.deepEqual(plain(runtime.startTour()), { started: false, reason: 'unavailable' }, 'the forecast is not available');
});

// ---- Narration (N24): local voices only, the page language, title + first reason ----

test('narration picks only a local voice, in the page language when there is one', () => {
    const remoteEs = { name: 'Cloud ES', lang: 'es-ES', localService: false };
    const localEn = { name: 'Local EN', lang: 'en-US', localService: true };
    const localEs = { name: 'Local ES', lang: 'es-ES', localService: true };
    const unknown = { name: 'Unknown', lang: 'es-ES' };
    assert.equal(t.pickNarrationVoice([remoteEs, localEn, localEs], 'es'), localEs);
    assert.equal(t.pickNarrationVoice([remoteEs, localEn], 'es'), localEn, 'never a network voice, even in the right language');
    assert.equal(t.pickNarrationVoice([localEs], 'en'), localEs, 'any local voice beats none');
    assert.equal(t.pickNarrationVoice([remoteEs, unknown], 'es'), null, 'no voice that says it is local: no narration');
    assert.equal(t.pickNarrationVoice([], 'en'), null);
    assert.equal(t.pickNarrationVoice(undefined, 'en'), null);
});

test('narration says the stop, its title and its first reason, in English or Spanish', () => {
    const stops = t.tourStops(briefing, files);
    const intro = t.narrationText(stops[0], 0, stops.length, briefing, 'en');
    assert.ok(intro.startsWith('Stop 1 of 9. ' + briefing.headline.title.replace(/\.$/, '') + '.'), intro);
    const file = t.narrationText(stops[2], 2, stops.length, briefing, 'en');
    assert.ok(file.startsWith('Stop 3 of 9. Number 2: riskReports.ts. '), file);
    assert.ok(file.includes(t.shortenPaths(briefing.items[1].reasons[0].text).replace(/\.$/, '')), 'the first reason');
    assert.ok(!file.includes('..'), 'no doubled full stops');
    assert.ok(!/\w\/\w+\/\w/.test(file), 'paths are read as names');
    const es = t.narrationText(stops[2], 2, stops.length, briefing, 'es');
    assert.ok(es.startsWith('Parada 3 de 9. Número 2: riskReports.ts. '), es);
});

test('narration is off by default and needs a local voice', () => {
    const state = runtime.getTourState();
    assert.equal(state.narrate, false);
    assert.equal(state.narrationAvailable, false, 'no speechSynthesis in a bare vm');
});
