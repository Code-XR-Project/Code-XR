'use strict';

/**
 * Team ghosts in the forecast runtime (#1010, #1011, docs/team-ghosts/README.md):
 * the team history the server writes (sample-team.json, built from the sample
 * forecast by test/manual/forecast/buildSampleTeam.cjs) is normalised over the
 * sample city, and the newcomer tour turns it into stops and caption cards.
 * The pure parts run here in a bare vm; the ghosts, the replay and the tour
 * camera run in test/runners/run-forecast-harness.cjs (--team).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const fixtures = path.join(projectRoot, 'test', 'manual', 'forecast');
const sample = require(path.join(fixtures, 'sample-dataset.json'));
const sampleTeam = require(path.join(fixtures, 'sample-team.json'));
const sampleTeamEs = require(path.join(fixtures, 'sample-team.es.json'));

const plain = (value) => JSON.parse(JSON.stringify(value));

function loadRuntime() {
    const sandbox = { console, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('forecast', 'forecastRuntime.js'), sandbox, { filename: 'forecastRuntime.js' });
    return sandbox.CodeXRForecastRuntime;
}

function withTeam(raw) {
    const runtime = loadRuntime();
    runtime.applyDataset(sample);
    runtime.__testing.setTeamData(raw);
    return runtime;
}

test('the runtime exposes the team API', () => {
    const runtime = loadRuntime();
    for (const name of ['playTeam', 'pauseTeam', 'seekTeam', 'setTeamSpeed', 'followGhost', 'getTeamState', 'startNewcomerTour']) {
        assert.equal(typeof runtime[name], 'function', name);
    }
    assert.equal(runtime.getTeamState().available, false, 'no team history before the server sends one');
});

test('the sample team history binds to the sample city', () => {
    const t = loadRuntime().__testing;
    const files = t.normalizeDataset(sample).files;
    const team = t.normalizeTeam(sampleTeam, files);
    assert.ok(team, 'the committed fixture normalises');
    assert.equal(team.bornAt.length, files.length);
    assert.ok(team.events.length > 0 && team.events.length <= sampleTeam.events.length);
    for (const event of team.events) {
        assert.ok(event.f.length > 0, 'an event touches at least one drawn building');
        assert.ok(event.f.every((index) => index >= 0 && index < files.length));
        assert.ok(event.a >= 0 && event.a < team.authors.length);
    }
    for (let i = 1; i < team.events.length; i += 1) { assert.ok(team.events[i].t >= team.events[i - 1].t, 'events in time order'); }
    assert.ok(team.start <= team.end);
    assert.equal(team.tour.stops.length, sampleTeam.tour.stops.length);
});

test('a foreign or broken team history is refused, never thrown on', () => {
    const t = loadRuntime().__testing;
    const files = t.normalizeDataset(sample).files;
    assert.equal(t.normalizeTeam(null, files), null);
    assert.equal(t.normalizeTeam({ schemaVersion: 2, files: [], events: [], authors: [] }, files), null);
    const odd = t.normalizeTeam({
        schemaVersion: 1,
        files: [files[0].path, 'not/in/the/city.ts', 42],
        born: [1000, 2000, null],
        creator: [0, 9, 0],
        authors: [{ name: 'A' }, null],
        events: [{ t: 5, a: 0, f: [0, 1, 2, 99] }, { t: 'x', a: 0, f: [0] }, { t: 3, a: 7, f: [0] }, { t: 1, a: 1, f: [1] }],
        tour: { stops: [{ id: 'x', kind: 'nope' }, { id: 'y', kind: 'intro', guide: 12, rows: [{ text: 1 }, { text: 'ok', author: 0 }] }] }
    }, files);
    assert.equal(odd.events.length, 1, 'only the well-formed event over a drawn file survives');
    assert.deepEqual(plain(odd.events[0].f), [0]);
    assert.equal(odd.creator[0], 0);
    assert.equal(odd.authors[1].name, 'Author 2');
    assert.equal(odd.tour.stops.length, 1);
    assert.equal(odd.tour.stops[0].guide, -1, 'a guide out of range is nobody');
    assert.equal(odd.tour.stops[0].rows.length, 1);
});

test('newcomer tour stops follow the core script over the drawn city', () => {
    const runtime = withTeam(sampleTeam);
    const t = runtime.__testing;
    const files = t.normalizeDataset(sample).files;
    const team = t.normalizeTeam(sampleTeam, files);
    const stops = t.teamTourStops(team, files);
    assert.equal(stops.length, sampleTeam.tour.stops.length, 'every stop of the sample has its buildings in the city');
    assert.deepEqual(plain(stops.map((stop) => stop.team.kind)), sampleTeam.tour.stops.map((stop) => stop.kind));
    assert.equal(stops[0].framing, 'wide');
    for (const stop of stops) {
        assert.ok(stop.item.id.startsWith('team:'));
        if (stop.framing !== 'wide') { assert.ok(stop.indices.length > 0, `${stop.team.id} frames buildings`); }
    }
    // A stop over files the city does not draw: a building stop is dropped, a group one widens.
    const stale = JSON.parse(JSON.stringify(sampleTeam));
    for (const stop of stale.tour.stops) { if (stop.kind === 'hotspot' || stop.kind === 'origins') { stop.paths = ['gone/file.ts']; } }
    const staleStops = t.teamTourStops(t.normalizeTeam(stale, files), files);
    assert.equal(staleStops.some((stop) => stop.team.kind === 'hotspot'), false);
    assert.equal(staleStops.find((stop) => stop.team.kind === 'origins').framing, 'wide');
});

test('cards and narration fill people from the data, names only when shown', () => {
    const runtime = withTeam(sampleTeam);
    const t = runtime.__testing;
    const files = t.normalizeDataset(sample).files;
    const stops = t.teamTourStops(t.normalizeTeam(sampleTeam, files), files);
    const area = stops.find((stop) => stop.team.kind === 'area');
    const card = t.teamTourCardModel(area, 2, stops.length);
    assert.equal(card.badge, '3');
    assert.ok(card.footer.startsWith('Stop 3 of'));
    const text = JSON.stringify(plain(card)) + t.teamNarrationText(area, 2, stops.length);
    assert.doesNotMatch(text, /\{@\d+\}/, 'no token left unfilled');
    assert.doesNotMatch(text, /Adrián Montes Linares/, 'initials by default');
    assert.match(t.teamNarrationText(area, 2, stops.length), /^Stop 3 of \d+\. This is /);
    runtime.setShowNames(true);
    assert.match(t.teamNarrationText(area, 2, stops.length), /Claude/);
});

test('a Spanish history speaks Spanish on the card and in the voice', () => {
    const runtime = withTeam(sampleTeamEs);
    const t = runtime.__testing;
    const files = t.normalizeDataset(sample).files;
    const stops = t.teamTourStops(t.normalizeTeam(sampleTeamEs, files), files);
    assert.match(t.teamNarrationText(stops[0], 0, stops.length), /^Parada 1 de \d+\. /);
    assert.ok(t.teamTourCardModel(stops[0], 0, stops.length).footer.startsWith('Parada 1 de'));
});

test('the panel ranks the ghosts by commits replayed', () => {
    const runtime = withTeam(sampleTeam);
    const model = runtime.__testing.teamPanelModel();
    assert.ok(model.rows.length >= 1);
    const counts = model.rows.map((row) => Number(row.value));
    assert.equal(counts.reduce((a, b) => a + b, 0), runtime.getTeamState().events, 'every replayed commit belongs to one ghost');
    assert.ok(model.metrics.length >= 5);
    assert.equal(runtime.getTeamState().available, true);
    assert.equal(runtime.getTeamState().tourStops, sampleTeam.tour.stops.length);
});

test('an anonymous history shows pseudonyms and no commit messages', () => {
    const anonymous = JSON.parse(JSON.stringify(sampleTeam));
    anonymous.authorNames = 'anonymous';
    anonymous.authors = anonymous.authors.map((author, i) => ({ ...author, name: `Dev ${i + 1}`, initials: `D${i + 1}` }));
    anonymous.events.forEach((event) => { delete event.s; delete event.h; });
    const runtime = withTeam(anonymous);
    runtime.setShowNames(true);
    const model = runtime.__testing.teamPanelModel();
    assert.ok(model.rows.every((row) => /^Dev \d+|^Others/.test(row.name)), JSON.stringify(plain(model.rows)));
    assert.equal(runtime.getTeamState().authorNames, 'anonymous');
});

test('TG4: the AI-narrated twin of the same history is recognised, so only its tour is swapped in', () => {
    const t = loadRuntime().__testing;
    const files = t.normalizeDataset(sample).files;
    const script = t.normalizeTeam(sampleTeam, files);
    const narrated = t.normalizeTeam({ ...sampleTeam, tour: { ...sampleTeam.tour, narrator: 'ai', model: 'fake' } }, files);
    assert.equal(narrated.tour.narrator, 'ai');
    assert.equal(t.sameHistory(script, narrated), true);
    const shorter = t.normalizeTeam({ ...sampleTeam, events: sampleTeam.events.slice(0, 10) }, files);
    assert.equal(t.sameHistory(script, shorter), false, 'a new history rebinds the replay');
    assert.equal(t.sameHistory(null, narrated), false);
});

test('ghost labels standing close together stack instead of overlapping', () => {
    const t = loadRuntime().__testing;
    const stack = (entries) => JSON.parse(JSON.stringify(t.stackGhostLabels(entries)));
    assert.deepEqual(stack([]), []);
    const far = stack([{ x: 0, z: 0, y: 1 }, { x: 2, z: 0, y: 1 }]);
    assert.deepEqual(far, [0, 0], 'far apart: both at their own height');
    const near = stack([{ x: 0, z: 0, y: 1 }, { x: 0.1, z: 0.05, y: 1 }, { x: 0.05, z: 0, y: 1.01 }]);
    assert.equal(near[0], 0);
    assert.ok(near[1] > 0.05, 'the second label goes above the first');
    assert.ok(1.01 + near[2] > 1 + near[1] + 0.05, 'the third goes above both');
});
