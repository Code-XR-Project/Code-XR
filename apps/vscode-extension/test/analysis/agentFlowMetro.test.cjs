'use strict';

/**
 * The metro map of a turn (docs/agent-flow/metro-map.md, #1550): the plan,
 * without a scene. Stations in the order of time, a branch per sub-agent, a
 * detour after a failed test, pages for long turns.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));

const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
sandbox.window = sandbox;
installCommonRuntime(sandbox);
vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
const api = sandbox.CodeXRAgentFlowRuntime.__testing;
const plain = (value) => JSON.parse(JSON.stringify(value));

const FILES = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((name) => ({ path: `src/${name}`, loc: 10 }));

/** A session of one turn per list; a step is [kind, file or null, more]. `actors`: the sub-agents' names. */
function session(turns, actors = [], live = false) {
    const steps = [];
    const list = turns.map((own, index) => {
        const tests = [];
        for (const [kind, file, more = {}] of own) {
            const { test: result, ...rest } = more;
            const step = { seq: steps.length, turn: index, kind, title: kind, files: file === null ? [] : [file], ...rest };
            if (result) { tests.push({ seq: step.seq, command: 'npm test', result }); Object.assign(step, { status: result === 'fail' ? 'failed' : 'done' }); }
            steps.push(step);
        }
        return { index, prompt: `Turn ${index}`, endedAt: live ? null : 1, summary: { files: [], tests } };
    });
    const dataset = api.normalizeDataset({
        files: FILES, steps, turns: list, session: { live },
        actors: actors.length ? [{ id: 'main', label: 'Main' }, ...actors.map((label, i) => ({ id: `a${i}`, label, kind: 'subagent', parent: 0 }))] : undefined,
    });
    const timeline = api.buildTimeline(dataset);
    return { dataset, timeline, map: (turn, columns = 10) => api.metroModel(dataset, timeline, timeline.turns[turn], columns) };
}

const row = (model) => plain(model.stations.map((s) => [s.actor, s.verb, s.column, s.lane]));

test('steps in a row on the same file are one station, and what they did is its name', () => {
    const { map } = session([[['read', 0], ['read', 0], ['read', 1], ['write', 1, { created: [1] }], ['write', 1], ['write', 1]]]);
    const { stations } = map(0);
    assert.deepEqual(plain(stations.map((s) => [api.metroTitle(s), s.steps])), [['Read x2', [0, 1]], ['Read', [2]], ['Create', [3]], ['Edit x2', [4, 5]]]);
});

test('a permission that was given belongs to what it was asked for; one still waited for is a station', () => {
    const { map } = session([[['wait', null], ['execute', null], ['wait', null, { status: 'running' }]]]);
    const { stations } = map(0);
    assert.deepEqual(plain(stations.map((s) => [api.metroTitle(s), s.steps])), [['Run', [0, 1]], ['Waiting', [2]]]);
});

test('a long turn joins every run of the same kind; a short one keeps each file', () => {
    const steps = Array.from({ length: 8 }, (_, i) => ['read', i % 4]).concat([['write', 0], ['read', 1]]);
    assert.equal(session([steps]).map(0).stations.length, 10);
    const { stations } = session([steps]).map(0, 5);
    assert.deepEqual(plain(stations.map((s) => [s.verb, s.count, s.files.length])), [['Read', 8, 4], ['Edit', 1, 1], ['Read', 1, 1]]);
});

test('a sub-agent leaves the line where it was sent and comes back where it ended', () => {
    const { map, timeline } = session([[
        ['delegate', null, { spawns: 1 }], ['read', 0, { actor: 1 }], ['read', 1], ['read', 2, { actor: 1 }], ['read', 3],
    ]], ['Look around']);
    const model = map(0);
    const [branch] = model.branches;
    assert.equal(timeline.actors[1].label, 'Look around');
    assert.equal(branch.from.verb, 'Delegate');
    assert.deepEqual(plain(branch.to.steps), [4]);
    assert.ok(branch.to.column > branch.stations.at(-1).column, 'back after its last station');
    const line = model.lines.find((one) => one.actor === 1);
    assert.deepEqual(plain(line.points), [[0, 0], [1, -1], [2, -1], [3, 0]]);
});

test('sub-agents out at once never share a lane, and nobody goes back in time', () => {
    const steps = [['delegate', null, { spawns: 1 }], ['delegate', null, { spawns: 2 }], ['delegate', null, { spawns: 3 }]];
    for (let i = 0; i < 9; i += 1) { steps.push(['read', i % 4, { actor: 1 + (i % 3) }]); }
    const model = session([steps], ['one', 'two', 'three']).map(0);
    assert.equal(new Set(model.branches.map((branch) => branch.lane)).size, 3);
    let last = 0;
    const cells = new Set();
    for (const station of model.stations) {
        assert.ok(station.column >= last, 'time goes to the right');
        last = station.column;
        const cell = `${station.column}:${station.lane}`;
        assert.ok(!cells.has(cell), `two stations at ${cell}`);
        cells.add(cell);
    }
    // They end after the last station of the main line: it goes on to meet them.
    assert.ok(model.branches.every((branch) => branch.to && branch.to.column === model.columns - 1));
});

test('a sub-agent still at work has no way back yet', () => {
    const { map } = session([[['delegate', null, { spawns: 1 }], ['read', 0, { actor: 1, status: 'running' }]]], ['busy'], true);
    assert.equal(map(0).branches[0].to, null);
});

test('one that goes on in a later turn comes in from the edge, with no station to leave from', () => {
    const { map } = session([[['delegate', null, { spawns: 1 }], ['read', 0, { actor: 1 }]], [['read', 1], ['read', 2, { actor: 1 }], ['read', 3]]], ['long']);
    assert.equal(map(0).branches[0].to, null, 'not back in the first turn');
    assert.equal(map(1).branches[0].from, null);
    assert.ok(map(1).branches[0].to);
});

test('failed tests are a detour until they pass', () => {
    const model = session([[['write', 0], ['execute', null, { test: 'fail' }], ['read', 0], ['write', 0], ['execute', null, { test: 'pass' }], ['read', 1]]]).map(0);
    assert.deepEqual(row(model), [[0, 'Edit', 0, 0], [0, 'Tests fail', 1, 0], [0, 'Read', 2, 1], [0, 'Edit', 3, 1], [0, 'Tests pass', 4, 0], [0, 'Read', 5, 0]]);
    assert.equal(model.detours[0].open, false);
    assert.deepEqual(plain(model.lines.map((line) => line.red)), [false, true, false], 'red between the two runs');
});

test('tests that fail and pass at once need no detour, and those never fixed end the turn on it', () => {
    const quick = session([[['execute', null, { test: 'fail' }], ['execute', null, { test: 'pass' }]]]).map(0);
    assert.deepEqual([quick.detours.length, quick.lanes[1]], [0, 0]);
    const open = session([[['execute', null, { test: 'fail' }], ['write', 0], ['execute', null, { test: 'fail' }], ['write', 1]]]).map(0);
    assert.equal(open.detours.length, 1);
    assert.equal(open.detours[0].open, true);
    assert.deepEqual(row(open).map((station) => station[3]), [0, 1, 1, 1]);
});

test('another command that fails is a red station, not a detour', () => {
    const model = session([[['execute', null, { status: 'failed', exitCode: 1 }], ['read', 0]]]).map(0);
    assert.equal(model.stations[0].failed, true);
    assert.equal(model.detours.length, 0);
});

test('a turn read from an older dataset, with no summary, still has its map', () => {
    const { dataset, timeline } = session([[['read', 0], ['write', 0]]]);
    dataset.turns = [];
    assert.equal(api.metroModel(dataset, timeline, timeline.turns[0], 10).stations.length, 2);
});

test('every agent is at its latest station up to the playhead', () => {
    const { map } = session([[['delegate', null, { spawns: 1 }], ['read', 0, { actor: 1 }], ['read', 1], ['read', 2, { actor: 1 }]]], ['one']);
    const places = (index) => plain(Object.values(api.metroPlaces(map(0), index)).map((s) => s.steps[0]));
    assert.deepEqual([places(-1), places(0), places(1), places(2), places(3)], [[], [0], [0, 1], [2, 1], [2, 3]]);
});

test('pages: every column is on one, and two in a row share a station', () => {
    assert.deepEqual(plain(api.metroPage(7, 3, 10)), { from: 0, to: 6, page: 0, pages: 1 });
    for (const columns of [11, 19, 20, 47]) {
        let before = null;
        for (let column = 0; column < columns; column += 1) {
            const page = api.metroPage(columns, column, 10);
            assert.ok(column >= page.from && column <= page.to, `${column} of ${columns}`);
            assert.ok(page.to < columns && page.to - page.from === 9);
            if (before && before.page !== page.page) { assert.ok(page.from <= before.to, 'no gap between pages'); }
            before = page;
        }
        assert.equal(before.page, before.pages - 1);
    }
});

test('lines go left to right, bend at 45 degrees or gentler, and the train stays on them', () => {
    const points = api.metroBends([[0, 0], [1, 1], [2, 1], [3, 0]], (column, lane) => [column * 0.4, lane * 0.3]);
    for (let i = 1; i < points.length; i += 1) { assert.ok(points[i][0] >= points[i - 1][0]); }
    assert.equal(api.metroHeightAt([points], 0), 0);
    assert.ok(Math.abs(api.metroHeightAt([points], 0.6) - 0.3) < 1e-9);
    assert.ok(Math.abs(api.metroHeightAt([points], 0.2) - 0.15) < 1e-9, 'half way up between two lanes');
    assert.equal(api.metroHeightAt([points], 9), null);
    const cut = api.metroClip(points, 0.2, 0.6);
    assert.deepEqual([cut[0][0], cut.at(-1)[0]], [0.2, 0.6]);
    assert.equal(api.metroClip(points, 5, 6).length, 0);
});

test('names break where a file name does and keep to their rows', () => {
    assert.deepEqual(plain(api.metroWrap('tooltipsAndSelection.js', 13, 2)), ['tooltipsAnd', 'Selection.js']);
    assert.deepEqual(plain(api.metroWrap('createChart.ts', 13, 2)), ['createChart.ts']);
    for (const name of ['averyveryverylongnamewithoutbreaks.ts', 'npm run test:unit -- dependencyGraphTooltip', '', 'x']) {
        const rows = api.metroWrap(name, 13, 2);
        assert.ok(rows.length <= 2 && rows.every((line) => line.length <= 17), JSON.stringify(rows));
    }
});

test('the sample session: two branches in the first turn and one repaired test in the second', () => {
    const dataset = api.normalizeDataset(plain(sample));
    const timeline = api.buildTimeline(dataset);
    const maps = timeline.turns.map((turn) => api.metroModel(dataset, timeline, turn, 10));
    assert.deepEqual(plain(maps.map((map) => [map.branches.length, map.detours.length])), [[2, 0], [0, 1], [0, 0], [0, 0]]);
    assert.ok(maps[0].branches.every((branch) => branch.from && branch.to));
    // Every step of a turn is at some station of its map.
    maps.forEach((map, order) => {
        const steps = map.stations.flatMap((s) => plain(s.steps)).sort((a, b) => a - b);
        assert.deepEqual(plain(steps), plain(timeline.steps.filter((step) => step.turn === timeline.turns[order].index).map((step) => step.index)));
    });
});
