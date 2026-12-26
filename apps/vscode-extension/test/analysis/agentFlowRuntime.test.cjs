const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const runtimeSource = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));

const clone = (value) => JSON.parse(JSON.stringify(value));

/** The runtime in a bare sandbox: no document, so nothing boots and only the pure API is used. */
function loadPure() {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox.CodeXRAgentFlowRuntime;
}

/**
 * The runtime booted against stub collaborators: a mode switcher, a room
 * client that records what it is sent and the handlers it is given, and a
 * fetch spy. No DOM entity is ever created on these paths.
 */
function loadWired({ mode = 'single', capabilities = { agentFlow: true }, preferences = null, hostname = 'localhost' } = {}) {
    const sent = [];
    const handlers = {};
    const entityRuntimes = [];
    const fetches = [];
    const modeOptions = [];
    const changes = [];
    const lifecycles = {};
    const modeState = { mode, transitioning: false, pendingTransitionMode: null };
    const connection = {
        sendMessage(type, payload) { sent.push(JSON.parse(JSON.stringify({ type, payload }))); return true; },
        onMessage(type, handler) { handlers[type] = handler; return () => { delete handlers[type]; }; },
        registerEntityRuntime(runtime) { entityRuntimes.push(runtime); },
        getSessionInfoAsync: async () => ({ capabilities }),
        isOfflineExport: () => false,
    };
    const sandbox = {
        console, Date, Math, JSON,
        location: { hostname },
        setTimeout() { return 1; },
        clearTimeout() {},
        document: {
            readyState: 'complete',
            addEventListener() {},
            getElementById(id) { return id === 'codexr-scene-preferences' && preferences !== null ? { textContent: preferences } : null; },
            querySelector() { return null; },
            querySelectorAll() { return []; },
        },
        fetch: async (url) => { fetches.push(url); return { ok: true, json: async () => clone(sample) }; },
        CodeXRCollaborationRuntime: { getClient: () => connection },
        CodeXRAnalysisModeRuntime: {
            getState: () => ({ ...modeState }),
            register(id, lifecycle) { lifecycles[id] = lifecycle; return () => { delete lifecycles[id]; }; },
            registerModeOption(option) { modeOptions.push(option); return () => {}; },
            changeAnalysis(id, context) { changes.push({ id, context }); return Promise.resolve(); },
        },
    };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    return { runtime: sandbox.CodeXRAgentFlowRuntime, sandbox, sent, handlers, entityRuntimes, fetches, modeOptions, changes, lifecycles, modeState };
}

function fakeScheduler() {
    const timers = [];
    return {
        timers,
        schedule(fn, ms) { const handle = { fn, ms, cancelled: false }; timers.push(handle); return handle; },
        cancel(handle) { handle.cancelled = true; },
        /** Fires the oldest pending timer. */
        fire() {
            const handle = timers.find((timer) => !timer.cancelled && !timer.fired);
            if (!handle) { return null; }
            handle.fired = true;
            handle.fn();
            return handle;
        },
        pending() { return timers.filter((timer) => !timer.cancelled && !timer.fired); },
    };
}

const api = loadPure().__testing;
const dataset = api.normalizeDataset(clone(sample));
const timeline = api.buildTimeline(dataset);
// The sample is regenerated from the real sources, so files are found by path.
const fileIndex = (suffix) => {
    const index = dataset.files.findIndex((file) => file.path === suffix || file.path.endsWith(`/${suffix}`));
    assert.ok(index >= 0, `${suffix} is in the sample`);
    return index;
};
const CREATED = fileIndex('test/analysis/dependencyGraphTooltip.test.cjs');
const EDITED = fileIndex('tooltipsAndSelection.js');
const MODELS = fileIndex('dependencyGraphModels.ts');
const SEARCHED_ONLY = fileIndex('templates/components/common/codexrCommonRuntime.js');
const UNTOUCHED = dataset.files.findIndex((file) => file.lastStep < 0 && file.h > 0.05);
const plain = (value) => JSON.parse(JSON.stringify(value));

test('the runtime is a manifest-assembled multi-part runtime that parses and exposes its global', () => {
    assert.doesNotThrow(() => new vm.Script(runtimeSource));
    const runtime = loadPure();
    for (const name of ['applySharedState', 'applyDataset', 'requestSources', 'openSource', 'closeSession', 'play', 'pause', 'seek', 'stepForward', 'stepBack', 'nextTurn', 'previousTurn', 'setSpeed', 'setFollowLive', 'setToggle', 'getState', 'destroy']) {
        assert.equal(typeof runtime[name], 'function', name);
    }
    assert.equal(api.MODE, 'agent-flow');
});

test('Agent Flow starts as the person\'s settings say, and follows a change of them without undoing the viewer\'s own (#1154)', () => {
    const chosen = { realTime: false, speed: 2, director: false, seeThrough: false, heat: true };
    const { runtime, handlers } = loadWired({ preferences: JSON.stringify({ version: 1, agentFlow: chosen }) });
    const now = () => { const { realTime, speed, toggles } = runtime.getState(); return { realTime, speed, seeThrough: toggles.seeThrough, heat: toggles.heat }; };
    assert.deepEqual(now(), { realTime: false, speed: 2, seeThrough: false, heat: true });
    runtime.setToggle('heat', false);
    const push = (agentFlow) => handlers['scene-preferences']({ payload: { agentFlow } });
    push({ ...chosen, speed: 4 });
    assert.deepEqual(now(), { realTime: false, speed: 4, seeThrough: false, heat: false }, 'only the speed changed');
    // The Director waits for the mode; turned off by hand, it stays off.
    push({ ...chosen, speed: 4, director: true });
    assert.equal(runtime.getState().director.enabled, false);
    push({ ...chosen, speed: 4 });
    runtime.__testing.state.active = true;
    push({ ...chosen, speed: 4, director: true });
    assert.equal(runtime.getState().director.enabled, true);
    runtime.setDirector(false);
    push({ ...chosen, speed: 1, director: true });
    assert.equal(runtime.getState().director.enabled, false);
    for (const preferences of [null, 'not json', '{}', '{"agentFlow":{"speed":"fast","heat":1}}']) {
        const { realTime, speed, toggles } = loadWired({ preferences }).runtime.getState();
        assert.deepEqual([realTime, speed, toggles.seeThrough, toggles.heat], [true, 1, true, false], String(preferences));
    }
});

test('#1446 the Director of the person\'s settings leaves the camera of a guest alone', () => {
    const { runtime, handlers } = loadWired({ hostname: 'words.trycloudflare.com' });
    runtime.__testing.state.active = true;
    handlers['scene-preferences']({ payload: { agentFlow: { director: true, heat: true } } });
    const { director, toggles } = runtime.getState();
    assert.deepEqual([director.enabled, toggles.heat], [false, true]);
    runtime.setDirector(true);
    assert.equal(runtime.getState().director.enabled, true, 'theirs to turn on');
    handlers['scene-preferences']({ payload: { agentFlow: { director: false, heat: true } } });
    assert.equal(runtime.getState().director.enabled, true, 'and theirs to turn off (#1453)');
});

test('#1452 a file whose name guests may not read is shared as they know it, and found by it', () => {
    const { sharedPinOf, floorHere } = api;
    const file = (path, more) => ({ path, floors: [], ...more });
    const files = (list) => api.normalizeDataset({ files: list, steps: [], turns: [] }).files;
    const known = file('src/a.ts', { loc: 5, language: 'TypeScript' });
    const host = files([known, file('acme-merger-letter.md', { loc: 0 })]);
    const guest = files([known, file('file-1', { loc: 0 })]);
    const pinOf = (files, index) => sharedPinOf({ files, pin: { file: index, floor: -1 } }).path;
    assert.deepEqual([pinOf(host, 0), pinOf(host, 1), pinOf(guest, 1)], ['src/a.ts', 'file-1', 'file-1']);
    const found = (files, path) => floorHere({ path, floor: -1, name: '', rank: 0 }, files)?.file ?? null;
    assert.deepEqual([found(host, 'file-1'), found(guest, 'file-1'), found(host, 'src/a.ts'), found(host, 'file-9'), found(host, 'file-0')], [1, 1, 0, null, null]);
});

test('normalizeDataset rejects non-datasets and drops step file indexes that point nowhere', () => {
    assert.equal(api.normalizeDataset(null), null);
    assert.equal(api.normalizeDataset({ files: 'x' }), null);
    const broken = api.normalizeDataset({ files: [{ path: 'a.js', loc: 3 }], steps: [{ seq: 0, kind: 'read', files: [0, 7, -1] }] });
    assert.deepEqual(plain(broken.steps[0].files), [0]);
    assert.deepEqual(plain(broken.districts), []);
    assert.deepEqual(plain(broken.blastRadius), []);
});

test('buildTimeline orders the steps, marks turn boundaries, failures and per-step targets', () => {
    assert.equal(timeline.count, 33);
    assert.equal(timeline.turns.length, 4);
    assert.deepEqual(plain(timeline.turnStarts), [0, 14, 24, 29]);
    assert.deepEqual(plain(timeline.turns.map((turn) => [turn.start, turn.end, turn.label])), [[0, 13, 'T1'], [14, 23, 'T2'], [24, 28, 'T3'], [29, 32, 'T4']]);
    assert.deepEqual(
        plain(timeline.turns[1].counts),
        { read: 3, search: 0, write: 4, execute: 2, other: 1, failed: 1 },
    );
    assert.equal(timeline.steps[20].failed, true, 'the failing test run');
    assert.equal(timeline.steps[23].failed, false);
    assert.equal(timeline.steps[0].target.type, 'files', 'a search targets every match');
    assert.equal(timeline.steps[0].target.files.length, 4);
    assert.equal(timeline.steps[20].target.type, 'console', 'commands go to the test tower');
    assert.equal(timeline.steps[15].target.type, 'file');
    assert.equal(timeline.steps[15].target.primary, EDITED);
});

test('stateAt at the end reproduces the builder\'s touch counters and session metrics', () => {
    const end = api.stateAt(dataset, timeline.count - 1, timeline);
    dataset.files.forEach((file, index) => {
        assert.deepEqual(plain(end.files[index].touches), plain(file.touches), file.path);
        assert.deepEqual(plain(end.files[index].turns).sort(), plain(file.turns).sort(), file.path);
    });
    assert.equal(end.footprint, sample.metrics.footprint);
    assert.equal(end.counts.reads, sample.metrics.reads);
    assert.equal(end.counts.writes, sample.metrics.writes);
    assert.equal(end.counts.searches, sample.metrics.searches);
    assert.equal(end.counts.executes, sample.metrics.executes);
    assert.equal(end.counts.failures, sample.metrics.failures);
});

test('stateAt is idempotent: a seek is a recomputation, not an undo log', () => {
    const direct = api.stateAt(dataset, 8, timeline);
    api.stateAt(dataset, 28, timeline);
    api.stateAt(dataset, -1, timeline);
    assert.deepEqual(JSON.parse(JSON.stringify(api.stateAt(dataset, 8, timeline))), JSON.parse(JSON.stringify(direct)));
    // The timeline is optional: stateAt builds it when absent.
    assert.deepEqual(JSON.parse(JSON.stringify(api.stateAt(clone(sample), 8))), JSON.parse(JSON.stringify(direct)));
    const clamped = api.stateAt(dataset, 999, timeline);
    assert.equal(clamped.stepIndex, 32);
    assert.equal(api.stateAt(dataset, -5, timeline).stepIndex, -1);
});

test('history: lines of code and touches at the playhead, not the end state (legends)', () => {
    const edited = dataset.files[EDITED];
    const created = dataset.files[CREATED];
    const before = api.stateAt(dataset, -1, timeline);
    assert.equal(before.files[EDITED].loc, before.files[EDITED].baseLoc);
    assert.equal(before.files[EDITED].loc, edited.loc - edited.delta.codeLines, 'the pre-session size');
    assert.equal(before.files[EDITED].touches.writes, 0);
    assert.equal(before.files[CREATED].loc, 0, 'a created file has no lines before it is written');
    const end = api.stateAt(dataset, 999, timeline);
    assert.equal(end.files[EDITED].loc, edited.loc, 'the analysed size at the end');
    // The sample writes the created file at step 18 (+58) and moves it away at step 30:
    // it has its whole content once written, and no lines once it is gone.
    assert.equal(api.stateAt(dataset, 18, timeline).files[CREATED].loc, created.delta.codeLines, 'lines once written');
    assert.equal(api.stateAt(dataset, 30, timeline).files[CREATED].loc, 0, 'moved away: nothing left at the old path');
    const midway = api.stateAt(dataset, 10, timeline).files[EDITED];
    assert.ok(midway.touches.reads <= end.files[EDITED].touches.reads && midway.touches.writes < end.files[EDITED].touches.writes, 'fewer actions earlier in the chat');
});

test('heights: created files rise from nothing, edited files grow from their pre-session size', () => {
    const created = dataset.files[CREATED];
    const edited = dataset.files[EDITED];
    const before = api.stateAt(dataset, -1, timeline);
    assert.equal(before.files[CREATED].visible, false);
    assert.equal(before.files[CREATED].height, 0);
    assert.ok(before.files[EDITED].height < edited.h, 'tooltipsAndSelection.js was shorter before the edits');
    assert.ok(Math.abs(api.stateAt(dataset, 17, timeline).files[CREATED].height) < 1e-9, 'not yet written at step 17');
    const afterWrite = api.stateAt(dataset, 18, timeline);
    assert.equal(afterWrite.files[CREATED].visible, true);
    assert.ok(Math.abs(afterWrite.files[CREATED].height - created.h) < 1e-6);
    // Step 15 is +14/-3, step 22 is +2/-2: the whole delta lands on step 15.
    assert.ok(Math.abs(api.stateAt(dataset, 15, timeline).files[EDITED].height - edited.h) < 1e-6);
    assert.ok(Math.abs(api.heightForLoc(edited, edited.loc) - edited.h) < 1e-9);
    assert.ok(api.heightForLoc(edited, 1) >= 0.04);
    // An untouched file never moves.
    assert.equal(before.files[UNTOUCHED].height, dataset.files[UNTOUCHED].h);
});

test('heat categories and colours follow what happened so far', () => {
    const end = api.stateAt(dataset, 28, timeline);
    assert.equal(end.files[CREATED].heat, 'created');
    assert.equal(end.files[EDITED].heat, 'written');
    assert.equal(end.files[MODELS].heat, 'read');
    assert.equal(end.files[SEARCHED_ONLY].heat, 'searched');
    assert.equal(end.files[UNTOUCHED].heat, 'untouched');
    assert.equal(api.heatColor(end.files[CREATED], false), api.COLORS.created);
    assert.equal(api.heatColor(end.files[EDITED], false), api.COLORS.write);
    assert.notEqual(api.heatColor(end.files[UNTOUCHED], false), api.heatColor(end.files[UNTOUCHED], true), 'outside files are a different slate');
    assert.equal(api.replayColor(end.files[UNTOUCHED], false, null), api.COLORS.base, 'untouched stays neutral');
    assert.equal(api.replayColor(end.files[MODELS], false, 'read'), api.COLORS.read, 'the focused file glows in its verb colour');
    assert.equal(api.replayColor(end.files[CREATED], false, 'write'), api.COLORS.created);
});

test('actors: workers get lanes, spawn at their delegate step and work in parallel', () => {
    assert.equal(timeline.actors.length, 3);
    assert.deepEqual(plain(timeline.actors.map((lane) => [lane.kind, lane.spawnIndex, lane.firstIndex, lane.lastIndex])),
        [['main', -1, 0, 32], ['subagent', 1, 3, 8], ['subagent', 2, 4, 10]]);
    assert.equal(api.actorColor(0), '#10b981');
    assert.equal(api.actorColor(1), api.ACTOR_PALETTE[0]);
    assert.equal(api.actorColor(6), api.ACTOR_PALETTE[0], 'the palette cycles');
    // A step links to the same actor's neighbours, not the global ones.
    assert.equal(timeline.steps[3].actorNext, 5);
    assert.equal(timeline.steps[5].actorPrev, 3);
    // Mid-session three workers are busy at once.
    const mid = api.workersAt(timeline, 7);
    assert.deepEqual(plain(mid.map((worker) => [worker.present, worker.active, worker.stepIndex])), [[true, true, 6], [true, true, 5], [true, true, 7]]);
    // A spawned worker appears with its first step, not with the delegate: until then only the main UFO flies.
    assert.deepEqual(plain(api.workersAt(timeline, 2).map((worker) => [worker.present, worker.active])), [[true, true], [false, false], [false, false]]);
    assert.equal(api.workersAt(timeline, 0)[1].present, false);
    // Each subagent pops out on its own first step: one at step 3, the second at step 4.
    assert.deepEqual(plain(api.workersAt(timeline, 3).map((worker) => worker.present)), [true, true, false]);
    assert.deepEqual(plain(api.workersAt(timeline, 4).map((worker) => worker.present)), [true, true, true]);
    // A finished subagent leaves the table.
    assert.deepEqual(plain(api.workersAt(timeline, 11).map((worker) => worker.present)), [true, false, false]);
    // The hangar (#453): a sub-agent waits docked in its bay from its delegate to its first step,
    // and the main agent controls them from the tower while its latest step is that delegate.
    assert.deepEqual(plain(timeline.actors.map((lane) => lane.parentActor)), [null, 0, 0]);
    assert.deepEqual(plain(timeline.hangar), { bays: 2, slots: { 1: { bay: 0, row: 0 }, 2: { bay: 1, row: 0 } } });
    assert.deepEqual(plain(api.workersAt(timeline, 2).map((worker) => [worker.docked, worker.controlling])), [[false, true], [true, false], [true, false]]);
    assert.deepEqual(plain(api.workersAt(timeline, 3).map((worker) => [worker.docked, worker.controlling])), [[false, true], [false, false], [true, false]]);
    assert.equal(api.workersAt(timeline, 6)[0].controlling, false, 'working on its own again: no longer at the tower');
    // Monitoring on the fly (Adrian, 6-dic): working on while its sub-agents are out, the main agent still watches them.
    assert.deepEqual(plain(api.workersAt(timeline, 6).map((worker) => worker.monitoring)), [true, false, false], 'the main UFO works and monitors');
    assert.deepEqual(plain(api.workersAt(timeline, 2).map((worker) => worker.monitoring)), [false, false, false], 'controlling from the tower is not monitoring on the fly');
    assert.equal(api.workersAt(timeline, 11)[0].monitoring, false, 'nobody out: nothing to monitor');
    const field = (index) => plain(api.airfieldAt(timeline, api.workersAt(timeline, index)));
    assert.deepEqual(field(0), { doorsOpen: false, bays: [{ state: 'idle', actor: -1 }, { state: 'idle', actor: -1 }], controller: -1 });
    assert.deepEqual(field(1).bays.map((bay) => bay.state), ['ready', 'idle']);
    assert.deepEqual(field(3), { doorsOpen: true, bays: [{ state: 'out', actor: 1 }, { state: 'ready', actor: 2 }], controller: 0 });
    assert.deepEqual(field(9).bays.map((bay) => bay.state), ['idle', 'out'], 'a sub-agent back in its bay');
    assert.equal(field(11).doorsOpen, false, 'doors close when nobody is out');
    // Bays: the most sub-agents out at once, a bay reused once free, queues past four.
    const lanes = (spans) => spans.map(([from, to], i) => ({ index: i + 1, kind: 'subagent', spawnIndex: from, firstIndex: from, lastIndex: to }));
    assert.deepEqual(plain(api.hangarPlan(lanes([[0, 3], [4, 6]]))), { bays: 1, slots: { 1: { bay: 0, row: 0 }, 2: { bay: 0, row: 0 } } });
    const crowd = plain(api.hangarPlan(lanes([[0, 9], [0, 9], [0, 9], [0, 9], [0, 9]])));
    assert.equal(crowd.bays, 4);
    assert.deepEqual(crowd.slots[5], { bay: 0, row: 1 });
    assert.deepEqual(plain(api.hangarPlan([{ index: 0, kind: 'main', firstIndex: 0, lastIndex: 3 }])), { bays: 0, slots: {} });
    // A failed last step leaves its bay light red until the bay is used again.
    const failing = clone(sample);
    const lastOfB = failing.steps.filter((step) => step.actor === 2).at(-1);
    lastOfB.status = 'failed';
    const failingTimeline = api.buildTimeline(failing);
    assert.equal(plain(api.airfieldAt(failingTimeline, api.workersAt(failingTimeline, 11))).bays[1].state, 'failed');
    // A dataset from before multi-agent tracing gets one synthesized main actor.
    const legacy = api.normalizeDataset({ session: { agent: 'Codex' }, files: [{ path: 'a.js', loc: 3 }], steps: [{ seq: 0, kind: 'read', files: [0], actor: 4 }] });
    assert.deepEqual(plain(legacy.actors.map((actor) => [actor.label, actor.kind])), [['Codex', 'main']]);
    assert.equal(legacy.steps[0].actor, 0, 'an actor index that points nowhere falls back to the main agent');
});

test('site marks: blind writes, deletions by step and plate height', () => {
    // The created test file is not blind; nothing else in the sample is written unread except what the builder counted.
    const blind = timeline.steps.flatMap((step) => step.blind);
    assert.equal(new Set(blind).size, sample.metrics.blindWrites);
    assert.ok(!blind.includes(CREATED), 'creating a file is not a blind write');
    const end = api.stateAt(dataset, timeline.count - 1, timeline);
    blind.forEach((fileIndex) => assert.equal(end.files[fileIndex].blind, true));
    const removal = api.normalizeDataset({
        files: [{ path: 'a.js', loc: 3 }, { path: 'src/b.js', loc: 9 }],
        steps: [{ seq: 0, kind: 'read', files: [0] }, { seq: 1, kind: 'execute', files: [], deleted: ['src/b.js'] }],
    });
    const removalLine = api.buildTimeline(removal);
    assert.deepEqual(plain(removalLine.steps[1].deletes), [1]);
    assert.equal(api.stateAt(removal, 0, removalLine).files[1].deleted, false);
    assert.equal(api.stateAt(removal, 1, removalLine).files[1].deleted, true);
    assert.equal(api.stepVerb(removalLine.steps[1]), 'Delete');
    assert.ok(Math.abs(api.plateHeightOf(dataset.districts) - 0.014) < 1e-9, 'the babia layout plate height is read from the districts');
    assert.equal(api.plateHeightOf([], undefined), 0.006, 'older datasets keep the thin terraces');
});

test('a deleted file turns into a ghost after its last step', () => {
    const deleted = api.normalizeDataset({
        files: [{ path: 'old.js', loc: 40, h: 0.3, deleted: true, lastStep: 1, firstStep: 0 }],
        steps: [{ seq: 0, kind: 'read', files: [0] }, { seq: 1, kind: 'write', files: [0] }],
    });
    const line = api.buildTimeline(deleted);
    assert.equal(api.stateAt(deleted, 0, line).files[0].deleted, false);
    const after = api.stateAt(deleted, 1, line);
    assert.equal(after.files[0].deleted, true);
    assert.equal(after.files[MODELS].heat, 'deleted');
});

test('files outside the analysis are detected from the district chain', () => {
    const outside = dataset.files.filter((file) => api.isOutsideFile(file, dataset.districts)).map((file) => file.path);
    assert.deepEqual(outside.sort(), ['CHANGELOG.md', 'test/analysis/dependencyGraphFanTooltip.test.cjs', 'test/analysis/dependencyGraphTooltip.test.cjs']);
});

test('colour encodings: verb hues, turn ramp, delta caps, district tones', () => {
    assert.equal(api.kindColor('read'), '#22d3ee');
    assert.equal(api.kindColor('search'), '#a78bfa');
    assert.equal(api.kindColor('write'), '#fb923c');
    assert.equal(api.kindColor('execute'), '#34d399');
    assert.equal(api.kindColor('execute', true), '#f43f5e');
    assert.equal(api.turnColor(0, 3), '#38bdf8');
    assert.equal(api.turnColor(2, 3), '#facc15');
    assert.notEqual(api.turnColor(1, 3), api.turnColor(0, 3));
    assert.equal(api.mixHex('#000000', '#ffffff', 0.5), '#808080');
    const small = api.deltaCapStyle(5, 50);
    const big = api.deltaCapStyle(50, 50);
    const shrink = api.deltaCapStyle(-20, 50);
    assert.ok(big.thickness > small.thickness);
    assert.equal(big.color, api.COLORS.deltaUp);
    assert.equal(shrink.color, api.COLORS.deltaDown);
    assert.equal(shrink.sign, -1);
    assert.notEqual(api.districtTone(1), api.districtTone(3));
});

test('playback: play advances one step per interval, waits for the hop, stops at the end', () => {
    const clock = fakeScheduler();
    const positions = [];
    let count = 3;
    const playback = api.createPlayback({
        schedule: clock.schedule, cancel: clock.cancel,
        getCount: () => count, getTurnStarts: () => [0, 2],
        onPosition: (index, info) => positions.push([index, info.animate, info.reason]),
    });
    playback.reset(-1);
    assert.equal(playback.play(), true);
    clock.fire();
    assert.deepEqual(plain(positions.at(-1)), [0, true, 'play']);
    assert.equal(clock.pending()[0].ms, 900, 'base 900 ms at 1x');
    playback.hopStarted();
    clock.fire();
    assert.equal(positions.length, 1, 'a busy hop holds the next step');
    playback.hopFinished();
    assert.deepEqual(positions.at(-1), [1, true, 'play']);
    playback.setSpeed(2);
    assert.equal(clock.pending()[0].ms, 450, 'speed rescales the interval');
    clock.fire();
    assert.deepEqual(positions.at(-1), [2, true, 'play']);
    clock.fire();
    assert.equal(playback.getState().playing, false, 'a finished replay stops at the last step');
    // Play at the end starts over from before the first step.
    playback.play();
    assert.deepEqual(positions.at(-1), [-1, false, 'restart']);
    count = 0;
    playback.reset(-1);
    assert.equal(playback.play(), false, 'nothing to play without steps');
});

test('#1150 playback: an asked replay caps the real waits until it ends or the playhead is moved', () => {
    const clock = fakeScheduler();
    const steps = [{ at: 1000, turn: 0 }, { at: 2000, turn: 0 }, { at: 42_000, turn: 0 }, { at: 82_000, turn: 0 }];
    const playback = api.createPlayback({
        schedule: clock.schedule, cancel: clock.cancel, getCount: () => steps.length, getStepTiming: (index) => steps[index],
    });
    playback.reset(-1);
    playback.play(2500);
    clock.fire();
    assert.equal(clock.pending()[0].ms, 1000, 'a short wait is the real one');
    clock.fire();
    assert.equal(clock.pending()[0].ms, 2500, 'not the 40 s Claude was thinking');
    playback.pause();
    playback.play();
    assert.equal(playback.interval(), 2500, 'a pause keeps the cap');
    clock.fire();
    clock.fire();
    assert.equal(playback.getState().index, 3);
    clock.fire();
    assert.equal(playback.getState().playing, false);
    assert.equal(playback.interval(3), 40_000, 'the replay ended: real time again');
    playback.seek(0);
    playback.play(2500);
    playback.seek(1);
    assert.equal(playback.interval(), 40_000, 'the person moved the playhead');
});

test('#1469 playback: a page the room sends to a step in the middle of a long wait goes on with that wait', () => {
    const steps = [{ at: 1000, turn: 0 }, { at: 2000, turn: 0 }, { at: 382_000, turn: 0 }, { at: 383_000, turn: 0 }];
    let now = 0;
    const page = () => {
        const clock = fakeScheduler();
        const playback = api.createPlayback({ ...clock, now: () => now, getCount: () => steps.length, getStepTiming: (index) => steps[index] });
        playback.reset(-1);
        return { playback, waits: () => clock.pending().map((timer) => timer.ms), fire: clock.fire };
    };
    const [host, guest, late] = [page(), page(), page()];
    for (const each of [host, guest]) {
        each.playback.play();
        each.fire();
        each.fire();
        assert.deepEqual([each.playback.getState().index, each.waits()], [1, [380_000]]);
    }
    now = 180_000;
    host.playback.setSpeed(2);
    const told = plain(host.playback.getState());
    assert.equal(told.nextInMs, 100_000);
    api.followPlayback(guest.playback, told, {});
    assert.deepEqual([guest.playback.getState().index, guest.waits()], [1, [100_000]], 'the one who was there');
    api.followPlayback(late.playback, told, {});
    assert.deepEqual([late.playback.getState().index, late.waits()], [1, [100_000]], 'who has just entered');
    // A page of an older version says nothing of the wait: who plays there already goes on.
    delete told.nextInMs;
    api.followPlayback(guest.playback, told, {});
    assert.deepEqual(guest.waits(), [100_000]);
});

test('#1474 a replay asked from the chat keeps its short waits when one person pauses it and another plays it', () => {
    const steps = [{ at: 1000, turn: 0 }, { at: 2000, turn: 0 }, { at: 3000, turn: 0 }, { at: 383_000, turn: 0 }, { at: 384_000, turn: 0 }];
    const page = () => {
        const clock = fakeScheduler();
        const playback = api.createPlayback({ ...clock, getCount: () => steps.length, getStepTiming: (index) => steps[index] });
        playback.reset(-1);
        return { playback, clock, follow: (other) => api.followPlayback(playback, plain(other.playback.getState()), {}) };
    };
    const [host, guest] = [page(), page()];
    host.playback.play(2500);
    guest.follow(host);
    [host, guest].forEach((each) => { each.clock.fire(); each.clock.fire(); });
    guest.playback.pause();
    host.follow(guest);
    host.playback.play();
    guest.follow(host);
    for (const each of [host, guest]) {
        each.clock.fire();
        assert.deepEqual([each.playback.getState().index, each.clock.pending()[0].ms], [2, 2500], 'not the 380 s of the session');
    }
    host.playback.seek(2);
    host.playback.play();
    guest.follow(host);
    assert.equal(guest.playback.getState().maxGapMs, null, 'the room has no limit any more');
});

test('playback: seeking, stepping and turn jumps never animate backwards', () => {
    const clock = fakeScheduler();
    const positions = [];
    const playback = api.createPlayback({
        schedule: clock.schedule, cancel: clock.cancel,
        getCount: () => timeline.count, getTurnStarts: () => timeline.turnStarts,
        onPosition: (index, info) => positions.push([index, info.animate]),
    });
    playback.reset(-1);
    playback.play();
    playback.seek(20);
    assert.equal(playback.getState().playing, false, 'a seek pauses');
    assert.deepEqual(positions.at(-1), [20, false]);
    playback.stepForward();
    assert.deepEqual(positions.at(-1), [21, true], 'only a forward single step animates');
    playback.stepBack();
    assert.deepEqual(positions.at(-1), [20, false]);
    playback.nextTurn();
    assert.equal(playback.getState().index, 24);
    playback.nextTurn();
    assert.equal(playback.getState().index, 29);
    playback.nextTurn();
    assert.equal(playback.getState().index, 32, 'past the last turn: the end');
    playback.previousTurn();
    assert.equal(playback.getState().index, 29);
    playback.previousTurn();
    assert.equal(playback.getState().index, 24);
    playback.previousTurn();
    assert.equal(playback.getState().index, 14);
    playback.seek(0);
    playback.previousTurn();
    assert.equal(playback.getState().index, -1);
    assert.equal(playback.seek(500), 32, 'clamped');
    assert.equal(playback.setSpeed(-3), 1, 'an invalid speed falls back to 1x');
});

test('playback: real time x1 is the default and waits the real gaps between steps', () => {
    const clock = fakeScheduler();
    const positions = [];
    // Steps 0-2 in turn 0, 3-4 in turn 1 (an hour later: the user's time), 5 has no timestamp.
    const steps = [
        { at: 1_000_000, turn: 0 }, { at: 1_003_000, turn: 0 }, { at: 1_003_050, turn: 0 },
        { at: 4_603_050, turn: 1 }, { at: 4_610_050, turn: 1 }, { at: 0, turn: 1 },
    ];
    const playback = api.createPlayback({
        schedule: clock.schedule, cancel: clock.cancel,
        getCount: () => steps.length, getStepTiming: (index) => steps[index],
        onPosition: (index) => positions.push(index),
    });
    assert.equal(playback.getState().realTime, true, 'real time is on by default');
    assert.equal(playback.getState().speed, 1, 'at the 1x multiplier');
    assert.deepEqual(plain(api.SPEED_PRESETS), [0.5, 1, 2, 4]);
    playback.reset(-1);
    playback.play();
    clock.fire();
    assert.equal(positions.at(-1), 0);
    assert.equal(clock.pending()[0].ms, 3000, 'the real 3 s gap before step 1');
    assert.equal(playback.hopMs(0), 400, 'a long gap keeps the full hop');
    clock.fire();
    assert.equal(clock.pending()[0].ms, 50, 'a 50 ms burst stays a burst');
    assert.equal(playback.hopMs(1), 120, 'the hop shrinks to fit a short gap, down to a floor');
    clock.fire();
    assert.equal(clock.pending()[0].ms, 2500, 'the gap between turns is capped');
    clock.fire();
    assert.equal(clock.pending()[0].ms, 7000, 'a 7 s pause inside a turn is real');
    clock.fire();
    assert.equal(clock.pending()[0].ms, 900, 'a step without a timestamp takes the fixed step');
    clock.fire();
    assert.deepEqual(positions, [0, 1, 2, 3, 4, 5]);

    // The multiplier scales the real gaps: 2x is twice as fast as the session ran.
    playback.seek(0);
    playback.setSpeed(2);
    playback.play();
    assert.equal(playback.interval(1), 1500, 'real 3 s at 2x');
    assert.equal(playback.interval(4), 3500, 'real 7 s at 2x');
    assert.equal(playback.interval(5), 450, 'the fallback step scales too');
    assert.equal(playback.hopMs(0), 200, 'the full hop scales with the multiplier');
    playback.setSpeed(0.5);
    assert.equal(playback.interval(1), 6000, 'real 3 s at 0.5x');
    assert.equal(playback.hopMs(1), 120, 'a short gap still floors the hop');

    // Real time off: the fixed step, ignoring the timestamps.
    assert.equal(playback.setRealTime(false), false);
    playback.setSpeed(2);
    assert.equal(playback.interval(1), 450);
    assert.equal(playback.interval(4), 450);
    assert.equal(playback.hopMs(0), 200);
    assert.equal(playback.setRealTime(true), true);
    // Without timing at all (older hosts), real time falls back to the fixed step.
    const bare = api.createPlayback({ schedule: clock.schedule, cancel: clock.cancel, getCount: () => 3 });
    bare.reset(0);
    assert.equal(bare.interval(), 900);
});

test('playback: a step shown late does not push the later ones back (#1132)', () => {
    const clock = fakeScheduler();
    let now = 0;
    let drawing = 0;
    const steps = Array.from({ length: 8 }, (_, i) => ({ at: 1000 + i * 2000, turn: 0 }));
    const playback = api.createPlayback({
        schedule: clock.schedule, cancel: clock.cancel, now: () => now,
        getCount: () => steps.length, getStepTiming: (index) => steps[index],
        onPosition: () => { now += drawing; },
    });
    // The timer fires `late` ms after it was due; drawing the step takes `drawing` ms.
    const fire = (late) => { now += clock.pending()[0].ms + late; clock.fire(); };
    playback.reset(0);
    playback.play();
    fire(0);
    assert.equal(clock.pending()[0].ms, 2000, 'on time: the whole gap');
    drawing = 40;
    fire(300);
    assert.equal(clock.pending()[0].ms, 1660, 'the delay and the drawing time are made up');
    drawing = 0;
    fire(0);
    assert.equal(clock.pending()[0].ms, 2000, 'back on the pace of the session');
    fire(60_000);
    assert.equal(clock.pending()[0].ms, 1000, 'after a sleep: never less than half the gap');
    fire(0);
    assert.equal(clock.pending()[0].ms, 2000);
});

test('playback: real time catches up on live steps at no more than the fixed step', () => {
    const clock = fakeScheduler();
    let count = 2;
    const steps = [{ at: 1000, turn: 0 }, { at: 2000, turn: 0 }, { at: 62_000, turn: 0 }, { at: 62_100, turn: 0 }];
    const playback = api.createPlayback({
        schedule: clock.schedule, cancel: clock.cancel,
        getCount: () => count, getStepTiming: (index) => steps[index],
    });
    playback.setLive(true);
    playback.reset(1);
    count = 4;
    playback.datasetGrew(2);
    clock.fire();
    assert.equal(playback.getState().index, 2);
    assert.equal(clock.pending()[0].ms, 100, 'short real gaps are kept');
    assert.equal(playback.interval(2), 900, 'a minute already gone is not waited again');
});

test('playback: follow live waits at the end and animates appended steps', () => {
    const clock = fakeScheduler();
    const positions = [];
    let count = 2;
    const playback = api.createPlayback({
        schedule: clock.schedule, cancel: clock.cancel,
        getCount: () => count, onPosition: (index, info) => positions.push([index, info.animate]),
    });
    playback.setLive(true);
    playback.reset(1);
    playback.play();
    clock.fire();
    assert.equal(playback.getState().playing, true, 'a live session keeps playing at the end');
    count = 4;
    assert.equal(playback.datasetGrew(2), true);
    clock.fire();
    clock.fire();
    assert.deepEqual(positions.slice(-2), [[2, true], [3, true]]);
    playback.setFollowLive(false);
    assert.equal(playback.datasetGrew(4), false, 'follow off: the playhead stays put');
});

test('planLiveUpdate: rebuild on a new layout, animate new steps only when following at the end', () => {
    const first = api.planLiveUpdate(null, dataset, -1, { followLive: true });
    assert.deepEqual(plain(first), { rebuild: true, index: 32, animateFrom: null });
    const grown = clone(sample);
    grown.session.live = true;
    grown.steps.push({ ...grown.steps[3], seq: 33 }, { ...grown.steps[5], seq: 34 });
    const next = api.normalizeDataset(grown);
    assert.deepEqual(plain(api.planLiveUpdate(dataset, next, 32, { followLive: true })), { rebuild: false, index: 32, animateFrom: 33 });
    assert.deepEqual(plain(api.planLiveUpdate(dataset, next, 7, { followLive: true })), { rebuild: false, index: 7, animateFrom: null });
    assert.equal(api.planLiveUpdate(dataset, next, 32, { followLive: false }).animateFrom, null);
    const moved = clone(grown);
    moved.files.push({ ...moved.files[0], path: 'src/new.ts', index: moved.files.length });
    assert.equal(api.planLiveUpdate(dataset, api.normalizeDataset(moved), 32, { followLive: true }).rebuild, true);
    assert.equal(api.layoutSignature(dataset), api.layoutSignature(api.normalizeDataset(clone(sample))));
    const empty = api.normalizeDataset({ ...clone(sample), steps: [] });
    assert.equal(api.planLiveUpdate(null, empty, -1, {}).index, -1);
});

/** A session of `count` thinking steps, `apart` ms from each other. */
function steppedSession(count, live, apart = 1000) {
    return api.normalizeDataset({
        session: { id: 'a', live }, files: [],
        steps: Array.from({ length: count }, (_, i) => ({ seq: i, kind: 'think', files: [], at: 1e12 + i * apart })),
    });
}

test('planLiveUpdate: the last steps are played although the session ends with them', () => {
    const before = steppedSession(3, true);
    assert.deepEqual(plain(api.planLiveUpdate(before, steppedSession(5, false), 2, { followLive: true })), { rebuild: false, index: 2, animateFrom: 3 });
    assert.equal(api.planLiveUpdate(steppedSession(3, false), steppedSession(5, false), 2, { followLive: true }).animateFrom, null, 'a finished session stays put');
    let count = 3;
    const clock = fakeScheduler();
    const playback = api.createPlayback({ schedule: clock.schedule, cancel: clock.cancel, getCount: () => count });
    playback.setLive(false);
    playback.reset(2);
    count = 5;
    assert.equal(playback.datasetGrew(3), false);
    assert.equal(playback.datasetGrew(3, true), true, 'the steps the session ended with');
    for (let i = 0; i < 3; i++) { clock.fire(); }
    assert.equal(playback.getState().index, 4);
    assert.equal(playback.getState().playing, false, 'and it stops at the end');
});

test('planLiveUpdate: steps of a sub-agent that arrive late do not move the playhead to another step', () => {
    const before = steppedSession(10, true);
    const late = clone(before);
    late.steps.splice(2, 0, { ...late.steps[2], at: 1e12 + 1500 }, { ...late.steps[2], at: 1e12 + 1600 });
    const next = api.normalizeDataset(late);
    assert.equal(api.planLiveUpdate(before, next, 5, { followLive: false }).index, 7);
    assert.equal(api.planLiveUpdate(before, next, 1, { followLive: false }).index, 1);
    // Following at the end: only what is new after its step is animated.
    assert.deepEqual(plain(api.planLiveUpdate(before, next, 9, { followLive: true })), { rebuild: false, index: 11, animateFrom: null });
    // Several steps of the same instant keep their order.
    const together = steppedSession(6, true, 0);
    assert.equal(api.planLiveUpdate(together, steppedSession(8, true, 0), 4, { followLive: false }).index, 4);
});

test('playback: Follow live switched off at the live end stops there, and on again goes to the present', () => {
    const clock = fakeScheduler();
    let count = 3;
    const playback = api.createPlayback({ schedule: clock.schedule, cancel: clock.cancel, getCount: () => count });
    playback.setLive(true);
    playback.reset(1);
    playback.play();
    clock.fire();
    clock.fire();
    assert.equal(playback.getState().playing, true, 'waiting for the agent');
    playback.setFollowLive(false);
    assert.equal(playback.getState().playing, false, 'nothing to wait for: the button reads Play');
    count = 6;
    playback.setFollowLive(true);
    for (let i = 0; i < 3; i++) { clock.fire(); }
    assert.equal(playback.getState().index, 5);
});

test('playback: the hurry to the present is in the state, so a rebuilt city can keep it', () => {
    const clock = fakeScheduler();
    const playback = api.createPlayback({ schedule: clock.schedule, cancel: clock.cancel, getCount: () => 9 });
    playback.setLive(true);
    playback.reset(2);
    playback.datasetGrew(3);
    assert.equal(playback.getState().catchingUp, true);
    playback.reset(4);
    assert.equal(playback.getState().catchingUp, false);
});

test('step line: a long title stays in one row of the lectern, with its result', () => {
    const title = 'x'.repeat(300);
    const timeline = { count: 1, steps: { 0: { turn: 11, title, failed: true } } };
    const line = api.stepLine(timeline, 0);
    assert.ok(line.length <= 68, `${line.length} characters`);
    assert.match(line, /^Turn 12: x+.*\(failed\)$/);
});

test('panel text: metric rows, step line and verbs are plain ASCII', () => {
    const rows = api.metricsModel(dataset);
    assert.equal(rows.length, 10);
    const byLabel = Object.fromEntries(rows.map((row) => [row.label, row.value]));
    assert.equal(byLabel.Footprint, '15 files');
    assert.equal(byLabel['Read / write / search / run'], '13 / 9 / 4 / 4');
    assert.equal(byLabel['Read/write ratio'], '1.44');
    assert.equal(byLabel['Revisit rate'], '23%');
    assert.equal(byLabel['Unread dependents'], '1');
    assert.equal(byLabel['Delta code lines'], '-227', 'the tidy-up turn deletes livepanel/charts.js');
    assert.equal(byLabel['Delta complexity'], '-44');
    rows.forEach((row) => assert.match(row.label + row.value, /^[\x20-\x7e]*$/));
    assert.equal(api.stepLine(timeline, 15), 'Turn 2: Edit tooltipsAndSelection.js');
    assert.equal(api.stepLine(timeline, 20), 'Turn 2: npm run test:unit -- dependencyGraphTooltip (failed)');
    assert.equal(api.stepLine(timeline, -1), 'Before the first step');
    assert.equal(api.stepVerb(timeline.steps[15], dataset.files[EDITED]), 'Edit +14 -3');
    assert.equal(api.stepVerb(timeline.steps[18], dataset.files[CREATED]), 'Create +58 -0');
    assert.equal(api.stepVerb(timeline.steps[0]), 'Grep: 4 matches');
    assert.equal(api.stepVerb(timeline.steps[20]), 'Run (exit 1)');
    assert.equal(api.stepVerb(timeline.steps[19]), 'Permission granted');
    assert.equal(api.stepVerb(timeline.steps[1]), 'Delegate');
});

test('source picker: live first, newest first, paged; relative times', () => {
    const sources = [
        { id: 'a', updatedAt: 1000, live: false },
        { id: 'b', updatedAt: 3000, live: false },
        { id: 'c', updatedAt: 2000, live: true },
        { id: 'd', updatedAt: 500, live: false },
        { id: 'e', updatedAt: 100, live: false },
    ];
    const first = api.sourcesPage(sources, 0, 4);
    assert.deepEqual(plain(first.items.map((source) => source.id)), ['c', 'b', 'a', 'd']);
    assert.equal(first.pages, 2);
    assert.deepEqual(plain(api.sourcesPage(sources, 9, 4).items.map((source) => source.id)), ['e'], 'page clamped');
    assert.equal(api.relativeTime(1000, 1000 + 10 * 1000), 'just now');
    assert.equal(api.relativeTime(1000, 1000 + 5 * 60 * 1000), '5 min ago');
    assert.equal(api.relativeTime(1000, 1000 + 3 * 3600 * 1000), '3 h ago');
});

test('edge cases: a session with no steps, and a 900-file city stays cheap to seek', () => {
    const empty = api.normalizeDataset({ ...clone(sample), steps: [], turns: [] });
    const emptyLine = api.buildTimeline(empty);
    assert.equal(emptyLine.count, 0);
    assert.equal(api.stateAt(empty, 0, emptyLine).stepIndex, -1);
    assert.equal(api.stepLine(emptyLine, -1), 'No steps yet');

    const files = [];
    for (let index = 0; index < 900; index += 1) {
        files.push({ index, path: `pkg${index % 30}/file${index}.ts`, dir: `pkg${index % 30}`, loc: 10 + index, x: (index % 30) * 0.15 - 2.2, z: Math.floor(index / 30) * 0.07 - 1.1, w: 0.1, d: 0.05, h: 0.3 });
    }
    const steps = [];
    for (let seq = 0; seq < 1500; seq += 1) {
        steps.push({ seq, turn: Math.floor(seq / 100), kind: ['read', 'search', 'write', 'execute'][seq % 4], status: 'done', files: seq % 4 === 3 ? [] : [seq % 900, (seq * 7) % 900] });
    }
    const big = api.normalizeDataset({ files, steps, districts: [] });
    const started = Date.now();
    const line = api.buildTimeline(big);
    for (let index = 0; index < 20; index += 1) { api.stateAt(big, (index * 97) % 1500, line); }
    assert.ok(Date.now() - started < 1500, 'twenty seeks over 900 files x 1500 steps');
    assert.equal(line.turns.length, 15);
});

test('only buildings, the timeline strip and panel buttons carry the raycaster class', () => {
    const classes = runtimeSource.match(/class: RAYCAST_CLASS[^,\n]*/g) || [];
    assert.deepEqual(classes, [
        'class: RAYCAST_CLASS',
        "class: RAYCAST_CLASS + ' codexr-agent-flow-timeline'",
    ]);
    assert.match(runtimeSource, /var BUTTON_CLASS = 'codexr-agent-flow-button'/, 'buttons get it from common.pressable');
    assert.match(runtimeSource, /raycastClass: ''/, 'the hover tooltip never swallows the pointer');
});

test('registration: mode option gated on capabilities.agentFlow, lifecycle and entity runtime registered', async () => {
    const disabled = loadWired({ capabilities: { agentFlow: false, agentFlowReason: 'Agent flow needs a folder or project analysis.' } });
    await new Promise((resolve) => setImmediate(resolve));
    const option = disabled.modeOptions.at(-1);
    assert.equal(option.id, 'agent-flow');
    assert.equal(option.color, '#10b981');
    assert.equal(option.disabled, true);
    assert.equal(option.disabledReason, 'Agent flow needs a folder or project analysis.');
    option.onSelect();
    assert.equal(disabled.sent.length, 0, 'a disabled mode sends nothing');

    const wired = loadWired();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof wired.lifecycles['agent-flow'].activate, 'function');
    assert.equal(typeof wired.lifecycles['agent-flow'].deactivate, 'function');
    const kinds = wired.entityRuntimes.map(({ entityKind, entityId }) => `${entityKind}:${entityId}`);
    assert.ok(kinds.includes('agent-flow:main') && kinds.includes('scene-refactor-markers:main'), kinds.join());
    assert.equal(typeof wired.handlers['agent-flow-sources'], 'function');
    assert.equal(typeof wired.handlers['agent-flow-error'], 'function');
    wired.modeOptions.at(-1).onSelect();
    assert.deepEqual(wired.sent.at(-1), { type: 'analysis-mode-activate', payload: { mode: 'agent-flow' } });
    assert.equal(wired.changes.at(-1).id, 'agent-flow');
});

test('room protocol: sources request, open, close and the sources answer', async () => {
    const wired = loadWired();
    const runtime = wired.runtime;
    runtime.requestSources();
    assert.deepEqual(wired.sent.at(-1), { type: 'agent-flow-sources-request', payload: {} });
    runtime.openSource('claude-code:abc');
    assert.deepEqual(wired.sent.at(-1), { type: 'agent-flow-open', payload: { sourceId: 'claude-code:abc' } });
    runtime.closeSession();
    assert.deepEqual(wired.sent.at(-1), { type: 'agent-flow-close', payload: {} });
    wired.handlers['agent-flow-sources']({ type: 'agent-flow-sources', payload: { sources: [{ id: 'x', agent: 'Codex', label: 'Fix', updatedAt: 1, live: true }, { id: 'y' }], activeSourceId: 'y' } });
    assert.equal(runtime.getState().sources, 2);
    assert.equal(runtime.__testing.state.activeSourceId, 'y');
    wired.handlers['agent-flow-error']({ payload: { message: 'Only the host can open agent sessions.' } });
    assert.equal(runtime.getState().status, 'Only the host can open agent sessions.');
});

test('deleting a Claude Code chat from the picker (#1139): ended Claude Code rows only, on this machine, after a confirm', async () => {
    const wired = loadWired();
    const t = wired.runtime.__testing;
    const sources = [
        { id: 'claude-code:old', kind: 'claude-code', agent: 'Claude Code', label: 'Old', updatedAt: 1, live: false },
        { id: 'claude-code:run', kind: 'claude-code', agent: 'Claude Code', label: 'Running', updatedAt: 2, live: true },
        { id: 'codex:r', kind: 'codex', agent: 'Codex', label: 'Codex', updatedAt: 3, live: false },
    ];
    wired.handlers['agent-flow-sources']({ payload: { sources, activeSourceId: 'claude-code:old' } });
    // A room guest (another machine's page) is never offered Delete.
    wired.sandbox.location = { hostname: 'abc.trycloudflare.com' };
    assert.equal(t.canDeleteSource(sources[0]), false);
    wired.sandbox.location = { hostname: '127.0.0.1' };
    assert.deepEqual(sources.map((source) => t.canDeleteSource(source)), [true, false, false], 'never a LIVE chat, never another agent');
    t.refs.pageSources = sources;
    assert.equal(t.askDeleteSourceAt(1), false);
    assert.equal(t.state.confirmDeleteId, null);
    const before = wired.sent.length;
    assert.equal(t.askDeleteSourceAt(0), true);
    assert.equal(t.state.confirmDeleteId, 'claude-code:old');
    assert.equal(wired.sent.length, before, 'the first click only asks');
    t.cancelDeleteSource();
    assert.equal(t.state.confirmDeleteId, null);
    t.askDeleteSourceAt(0);
    t.deleteSource('claude-code:old');
    assert.deepEqual(wired.sent.at(-1), { type: 'agent-flow-delete', payload: { sourceId: 'claude-code:old' } });
    assert.equal(t.state.confirmDeleteId, null);
    wired.handlers['agent-flow-deleted']({ payload: { sourceId: 'claude-code:old' } });
    assert.deepEqual(t.state.sources.map((source) => source.id), ['claude-code:run', 'codex:r']);
    assert.equal(t.state.activeSourceId, null);
    assert.equal(wired.runtime.getState().status, 'Chat deleted.');
});

test('#1479 an empty list of sessions is a folder without them only when none is on the table', async () => {
    const wired = loadWired({ mode: 'dependency-graph' });
    wired.handlers['agent-flow-sources']({ payload: { sources: [] } });
    assert.equal(wired.runtime.getState().status, 'No agent sessions found for this folder yet.');
    await wired.entityRuntimes.find((entry) => entry.entityKind === 'agent-flow').applySharedState({ entityKind: 'agent-flow', entityId: 'main', status: 'ready', revision: 1, datasetUrl: '/agent-flow/agent-flow-1.json', sourceId: 'shared-session', live: true });
    wired.handlers['agent-flow-sources']({ payload: { sources: [] } });
    assert.equal(wired.runtime.getState().status, '');
});

test('passive entity contract: a ready entity never fetches nor changes the mode while another mode is showing', async () => {
    const wired = loadWired({ mode: 'dependency-graph' });
    const sentBefore = wired.sent.length;
    const applied = await wired.entityRuntimes.find((entry) => entry.entityKind === 'agent-flow').applySharedState({
        entityKind: 'agent-flow', entityId: 'main', status: 'ready', revision: 3,
        datasetUrl: '/agent-flow/agent-flow-3.json', sourceId: 'claude-code:abc', live: true,
    });
    assert.equal(applied, false);
    assert.deepEqual(wired.fetches, []);
    assert.equal(wired.changes.length, 0);
    assert.equal(wired.sent.slice(sentBefore).some((message) => message.type === 'analysis-mode-activate'), false);
    const stored = wired.runtime.getState().entity;
    assert.equal(stored.status, 'ready');
    assert.equal(stored.revision, 3);
    assert.equal(stored.datasetUrl, '/agent-flow/agent-flow-3.json');
    assert.deepEqual(plain(wired.runtime.__testing.normalizeEntity({ status: 'weird' })), {
        status: 'idle', revision: 0, datasetUrl: null, sourceId: null, live: false, message: '', sourcesRevision: 0, replay: null,
    });
    assert.deepEqual(plain(wired.runtime.__testing.normalizeEntity({ replay: { turns: '2', at: 7 } }).replay), { turns: 2, at: 7 });
    assert.equal(wired.runtime.__testing.normalizeEntity({ replay: { turns: 0, at: 7 } }).replay, null);
});

test('#1148 a replay starts at the first step of the last turns that have steps', () => {
    const { replayStart } = loadPure().__testing;
    const timeline = { turnStarts: [0, 4, 9] };
    assert.deepEqual([1, 2, 3, 50].map((turns) => replayStart(timeline, turns)), [9, 4, 0, 0]);
    assert.equal(replayStart({ turnStarts: [] }, 1), -1);
});

test('accordion: only a read/write/search on one file with two or more floors opens it, with the step\'s floors as active', () => {
    const t = loadPure().__testing;
    const files = [{ floors: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }, { floors: [{ name: 'only' }] }, {}];
    const step = (kind, primary, floors) => ({ kind, target: { type: 'file', primary }, floors });
    assert.deepEqual(plain(t.accordionTargetAt(files, step('write', 0, [{ file: 0, floors: [2, 9] }]))), { file: 0, active: [2], count: 3 });
    assert.deepEqual(plain(t.accordionTargetAt(files, step('read', 0, undefined))), { file: 0, active: [], count: 3 });
    assert.equal(t.accordionTargetAt(files, step('write', 1, [])), null, 'one floor: nothing to unfold');
    assert.equal(t.accordionTargetAt(files, step('write', 2, [])), null, 'no function data');
    assert.equal(t.accordionTargetAt(files, step('execute', 0, [])), null);
    assert.equal(t.accordionTargetAt(files, { kind: 'read', target: { type: 'files', files: [0, 1] } }), null);
    assert.equal(t.accordionTargetAt(files, null), null);
});

test('accordion layout lifts the stack over the skyline, spreads it, and caps a long file\'s span', () => {
    const t = loadPure().__testing;
    const A = t.ACCORDION;
    // 4 floors of a 0.30 m building standing at 0.04, neighbours up to 0.20.
    const open = t.accordionLayout(4, 0.3, 0.04, 0.2);
    assert.ok(Math.abs(open.lift - (0.2 + A.clearance - 0.04)) < 1e-9, 'bottom floor clears the roof line');
    assert.equal(t.accordionLayout(6, 0.53, 0.04, 2).lift, A.maxLift, 'the lift is capped');
    assert.equal(open.offsets.length, 4);
    assert.equal(open.offsets[0], open.lift);
    assert.ok(Math.abs(open.gap - (0.3 / 4) * A.gapRatio) < 1e-9, 'even gaps when they fit');
    assert.ok(Math.abs(open.top - (0.04 + 0.3 + open.lift + open.gap * 3)) < 1e-9);
    // Nothing around it (or only lower plates): no lift.
    assert.equal(t.accordionLayout(4, 0.8, 0.04, 0).lift, 0);
    assert.equal(t.accordionLayout(4, 0.8, 0.2, 0.1).lift, 0);
    // 60 functions: the opened span stays within maxSpan, and the gaps
    // round the worked floor (rank 30) open wider than the rest.
    const long = t.accordionLayout(60, 0.5, 0.04, 0, [30]);
    assert.ok(0.5 + long.spread <= A.maxSpan + 1e-9);
    const gapAt = (layout, j) => layout.offsets[j + 1] - layout.offsets[j];
    assert.ok(gapAt(long, 30) > gapAt(long, 5) * (A.focusWeight - 0.01));
    // A tiny building still gets label room between its floors.
    assert.ok(t.accordionLayout(3, 0.05, 0, 0).gap >= A.minGap);
    assert.deepEqual(plain(t.accordionLayout(0, 0.5, 0.1, 0).offsets), []);
});

test('accordion labels: every floor when the pitch is roomy, else the worked floors and their neighbours', () => {
    const t = loadPure().__testing;
    assert.deepEqual(plain(t.accordionLabelSet(5, [2], 0.08)), [0, 1, 2, 3, 4]);
    assert.deepEqual(plain(t.accordionLabelSet(20, [10], 0.02)), [8, 9, 10, 11, 12]);
    assert.deepEqual(plain(t.accordionLabelSet(20, [], 0.02)), []);
});

test('accordion: legend leaders end on each floor as it stands, opening, open and folding (#1137)', () => {
    const t = loadPure().__testing;
    // The city's own floor state: three folded floors of a 0.30 m building at 0.04.
    const c = { floorRects: { 0: [{ floor: 0, y0: 0.04, y1: 0.14 }, { floor: 1, y0: 0.14, y1: 0.24 }, { floor: 2, y0: 0.24, y1: 0.34 }] }, floorOffsets: {} };
    const folded = (k) => (c.floorRects[0][k].y0 + c.floorRects[0][k].y1) / 2;
    assert.equal(t.cityFloorMidY(c, 0, 1), folded(1), 'no offsets: the folded middle');
    assert.equal(t.cityFloorMidY(c, 0, 7), null, 'a floor that does not stand');
    const city = {
        getFloorRects: (i) => (c.floorRects[i] || []).map((rect) => ({ ...rect })),
        setFloorOffsets: (i, offsets) => { if (offsets) { c.floorOffsets[i] = offsets.slice(); } else { delete c.floorOffsets[i]; } },
        getFloorMidY: (i, floor) => t.cityFloorMidY(c, i, floor),
        getBuildingTop: () => ({ x: 0.5, y: 0.34, z: -0.2 }),
        getFootprint: () => ({ w: 0.1, d: 0.1 }),
    };
    const v = { files: [{ x: 0.5, z: -0.2, h: 0.3 }, { x: 0.8, z: -0.2, h: 0.2 }], heights: [0.3, 0.16], heightAnims: [], baseY: [0.04, 0.04], city };
    const layout = t.accordionLayout(3, 0.3, 0.04, 0.2);
    const open = { file: 0, t: 0, target: 1, labels: [], active: [1], layout: { ...layout, byFloor: layout.offsets } };
    v.accordion = open;
    let previous = -Infinity;
    for (const at of [0, 0.25, 0.6, 1]) {
        open.t = at;
        v.overlaysDirty = false;
        t.writeAccordionOffsets(v, open);
        assert.equal(v.overlaysDirty, true, 'an offset change asks for the legends to be laid out again');
        for (let k = 0; k < 3; k += 1) {
            const end = t.legendTarget(v, 0, k);
            const standing = folded(k) + (Number(c.floorOffsets[0]?.[k]) || 0);
            assert.ok(Math.abs(end.y - standing) < 1e-9, `t=${at}: floor ${k}'s leader ends on the floor as drawn`);
            assert.equal(end.x, 0.5);
        }
        const mid = t.legendTarget(v, 0, 1).y;
        assert.ok(mid >= previous, 'the end climbs with the opening stack');
        previous = mid;
    }
    for (let k = 0; k < 3; k += 1) {
        assert.ok(Math.abs(t.legendTarget(v, 0, k).y - (folded(k) + layout.offsets[k])) < 1e-9, 'open: on the unfolded floor, not the folded building');
    }
    assert.ok(Math.abs(t.leaderEndY(v, 0, -1) - layout.top) < 1e-9, 'a roof leader ends on the opened stack\'s top');
    assert.equal(t.leaderEndY(v, 1, -1), 0.34, 'another building keeps its roof');
    // Folding back: half way, then closed.
    open.t = 0.5;
    t.writeAccordionOffsets(v, open);
    assert.ok(t.legendTarget(v, 0, 2).y < folded(2) + layout.offsets[2] && t.legendTarget(v, 0, 2).y > folded(2));
    t.closeAccordionNow(v);
    assert.equal(v.accordion, null);
    assert.equal(t.legendTarget(v, 0, 2).y, folded(2), 'closed: back on the folded floor');
    assert.equal(t.leaderEndY(v, 0, -1), 0.34, 'closed: back on the roof');
});

test('turn chips (#1127): the T labels answer across their turn, light up on hover and show the open card as selected', () => {
    const t = loadPure().__testing;
    const C = t.TURN_CHIP;
    const chips = [{ turn: 0, x0: -2.2, x1: -1 }, { turn: 1, x0: -1, x1: 0.5 }, { turn: 3, x0: 0.5, x1: 2.2 }];
    // y is from the strip's centre: the chip row sits at TURN_CHIP.y on the lectern.
    const rowY = C.y - (-0.07);
    assert.equal(t.turnChipAt(chips, -1.5, rowY), 0);
    assert.equal(t.turnChipAt(chips, 1, rowY), 3, 'the turn index, not the chip\'s order');
    assert.equal(t.turnChipAt(chips, 0, rowY + 0.1), -1, 'the strip above the row seeks, it is no chip');
    assert.equal(t.turnChipAt(chips, 3, rowY), -1);
    const colors = [];
    const mesh = (name) => ({ instanceColor: { needsUpdate: false }, setColorAt(i, c) { colors.push([name, i, c.value]); } });
    const labels = chips.map((chip) => ({ codexrTextValue: 'T' + (chip.turn + 1), attrs: {}, setAttribute(k, val) { this.attrs[k] = val; } }));
    const v = {
        color: { value: null, set(c) { this.value = c; return this; } },
        lectern: { chips: chips.map((chip, i) => ({ ...chip, label: labels[i], look: 'idle' })), chipFill: mesh('fill'), chipEdge: mesh('edge'), hoverTurn: -1 },
        turnSummary: null,
    };
    t.paintTurnChips(v);
    assert.equal(colors.length, 0, 'nothing changed: nothing repainted');
    t.setTurnChipHover(v, 1);
    assert.deepEqual(colors, [['fill', 1, C.fill.hover], ['edge', 1, C.edge.hover]]);
    assert.equal(v.lectern.chipFill.instanceColor.needsUpdate, true);
    assert.equal(labels[1].attrs.color, undefined, 'the label keeps its colour (the text batch): the chip carries the state');
    colors.length = 0;
    v.turnSummary = { turn: 3 };
    t.paintTurnChips(v);
    assert.deepEqual(colors, [['fill', 2, C.fill.selected], ['edge', 2, C.edge.selected]], 'the open card\'s turn is selected');
    colors.length = 0;
    t.setTurnChipHover(v, -1);
    assert.deepEqual(colors, [['fill', 1, C.fill.idle], ['edge', 1, C.edge.idle]], 'leaving the chip puts it back');
    assert.notEqual(C.fill.idle, C.fill.selected);
    assert.notEqual(C.edge.hover, C.edge.idle);
});

test('turn hint (#1127): shown until the first click on a turn, remembered on this computer', () => {
    const t = loadPure().__testing;
    const node = { attrs: {}, object3D: { visible: true }, setAttribute(k, val) { this.attrs[k] = val; } };
    const v = { lectern: { turnHint: node, turnHintSeen: false } };
    t.dismissTurnHint(v);
    assert.equal(v.lectern.turnHintSeen, true);
    t.dismissTurnHint(v);
    assert.equal(v.lectern.turnHintSeen, true, 'a second click changes nothing');
});

test('see-through: the focus is the active workers\' files, minus broad searches, commands and deleted files', () => {
    const { focusFilesOf } = loadPure().__testing;
    const cityState = { files: [{}, {}, { deleted: true }, {}, {}, {}], current: { kind: 'read', files: [5] } };
    const worker = (kind, files, active = true) => ({ active, step: { kind, files } });
    assert.deepEqual([...focusFilesOf(cityState, [worker('write', [1]), worker('read', [3]), worker('read', [4], false)])], [1, 3]);
    assert.deepEqual([...focusFilesOf(cityState, [worker('search', [0, 1, 3, 4])])], [5], 'a broad search reveals nothing; the current step is the fallback');
    assert.deepEqual([...focusFilesOf(cityState, [worker('search', [0, 1])])], [0, 1], 'a narrow search does');
    assert.deepEqual([...focusFilesOf(cityState, [worker('write', [2, 1])])], [1], 'a deleted file is no focus');
    assert.deepEqual([...focusFilesOf({ files: [], current: { kind: 'execute', files: [] } }, [])], []);
});

test('see-through: a pinned or hovered legend\'s building joins the focus ahead of the agent\'s', () => {
    const { legendFocusFiles, mergeFocus } = loadPure().__testing;
    const cityState = { files: [{}, {}, { deleted: true }, {}] };
    assert.deepEqual([...legendFocusFiles({ pin: { file: 3, floor: -1 }, hoverFile: 1, cityState })], [3, 1]);
    assert.deepEqual([...legendFocusFiles({ pin: { file: 1, floor: 0 }, hoverFile: 1, cityState })], [1], 'no repeats');
    assert.deepEqual([...legendFocusFiles({ pin: null, hoverFile: -1, cityState })], []);
    assert.deepEqual([...legendFocusFiles({ pin: { file: 2, floor: -1 }, hoverFile: -1, cityState })], [], 'a deleted building has nothing to show');
    assert.deepEqual([...mergeFocus([3, 1], [1, 0, 4, 5, 6, 7])], [3, 1, 0, 4, 5, 6], 'legend first, agent after, within the cap');
});

test('see-through: only the buildings on a sight line to the focus fade', () => {
    const { occludersOf, segmentHitsBox } = loadPure().__testing;
    const box = { min: { x: -1, y: 0, z: -1 }, max: { x: 1, y: 1, z: 1 } };
    assert.equal(segmentHitsBox({ x: -3, y: 0.5, z: 0 }, { x: 3, y: 0.5, z: 0 }, box), true);
    assert.equal(segmentHitsBox({ x: -3, y: 2, z: 0 }, { x: 3, y: 2, z: 0 }, box), false, 'passes over the roof');
    assert.equal(segmentHitsBox({ x: -3, y: 0.5, z: 0 }, { x: -2, y: 0.5, z: 0 }, box), false, 'stops short');

    const b = (x, z, h) => ({ x, z, w: 0.2, d: 0.2, y0: 0, h });
    // A row along +z: the focus at the back (0), then a tall block (1), a low
    // stump (2), a block off to the side (3), and one behind the focus (4).
    const buildings = [b(0, -1, 0.5), b(0, 0, 0.6), b(0, 0.5, 0.02), b(1.2, 0, 0.6), b(0, -1.6, 0.9)];
    const eye = { x: 0, y: 0.4, z: 2 };
    assert.deepEqual([...occludersOf(buildings, [0], eye)], [1], 'only the block in the way fades');
    assert.deepEqual([...occludersOf(buildings, [0], { x: 0, y: 3, z: 2 })], [], 'from above nothing hides it');
    assert.deepEqual([...occludersOf(buildings, [], eye)], [], 'no focus, no ghosts');
    assert.deepEqual([...occludersOf(buildings, [0], null)], [], 'no eye yet, no ghosts');
    assert.deepEqual([...occludersOf(buildings, [0], { x: 0, y: 0.3, z: 0 })], [], 'the building the eye stands in never fades');
    assert.deepEqual([...occludersOf(buildings, [0, 1], eye)], [], 'a focus building never fades for another');
});

test('see-through: transparent is the default look and the toggle starts on', () => {
    const runtime = loadPure();
    const { SEE_THROUGH_STYLES, state } = runtime.__testing;
    assert.equal(state.toggles.seeThrough, true);
    assert.ok(SEE_THROUGH_STYLES.transparent.alpha < SEE_THROUGH_STYLES.translucent.alpha);
});

// ---- MCP planets (#601, docs/agent-flow/mcp-planets.md) ----------------------

test('MCP planets: eight bodies (no Earth, the Moon included), servers past eight repaint them', () => {
    const { __testing: t } = loadPure();
    assert.deepEqual([...t.PLANET_BODIES].sort(), ['jupiter', 'mars', 'mercury', 'moon', 'neptune', 'saturn', 'uranus', 'venus']);
    assert.ok(!t.PLANET_BODIES.includes('earth'));
    assert.deepEqual(clone(t.planetForIndex(0)), { body: 'jupiter', variant: 0 });
    assert.deepEqual(clone(t.planetForIndex(7)), { body: 'moon', variant: 0 });
    assert.deepEqual(clone(t.planetForIndex(9)), { body: 'saturn', variant: 1 });
    assert.ok(t.PLANET_SPECS.saturn.ring && t.PLANET_SPECS.uranus.ring && !t.PLANET_SPECS.jupiter.ring);
});

test('MCP planets: the dataset keeps its servers and each MCP step its server and tool', () => {
    const { __testing: t } = loadPure();
    const dataset = clone(sample);
    dataset.mcpServers = [
        { index: 0, name: 'github', label: 'github', since: 0, calls: 1, tools: ['get_issue'] },
        { index: 1, name: 'figma', label: 'figma', since: 5, calls: 0, tools: [] },
    ];
    dataset.steps[1] = { ...dataset.steps[1], kind: 'mcp', mcp: 0, mcpTool: 'get_issue', files: [], spawns: undefined };
    dataset.steps[2] = { ...dataset.steps[2], kind: 'mcp', mcp: 9, mcpTool: 'x', files: [], spawns: undefined };
    const data = t.normalizeDataset(dataset);
    assert.deepEqual(data.mcpServers.map((server) => [server.name, server.since, server.tools.length]), [['github', 0, 1], ['figma', 5, 0]]);
    assert.equal(data.steps[1].mcp, 0);
    assert.equal(data.steps[1].mcpTool, 'get_issue');
    assert.equal(data.steps[2].mcp, null, 'a step pointing at no listed server loses its planet');
    assert.equal(data.steps[3].mcp, null, 'other steps carry none');
    assert.equal(t.normalizeDataset(clone(sample)).mcpServers.length, 0, 'a dataset from before #601 has no planets');
    const timeline = t.buildTimeline(data);
    assert.equal(t.stepVerb(timeline.steps[1]), 'MCP call: get_issue');
    assert.equal(t.kindColor('mcp'), t.COLORS.mcp);
});

test('MCP planets: the mcp skin, and planets above the legends, behind the city', () => {
    const { __testing: t } = loadPure();
    assert.ok(t.SKIN_KINDS.includes('mcp'));
    const skin = t.skinFor({ files: [] }, { color: '#10b981' }, { kind: 'mcp', mcp: 0, files: [] });
    assert.deepEqual(clone(skin), { kind: 'mcp', color: t.COLORS.mcp });
    assert.equal(t.skinFor({ files: [] }, { color: '#10b981' }, { kind: 'mcp', failed: true, files: [] }).color, t.COLORS.failed);
    const v = { files: [{ h: 0.4 }], baseY: [0.05], heights: [0.4], dataset: { mcpServers: [{}, {}, {}] }, timeline: { actors: [] } };
    assert.ok(t.planetAltitude(v) > t.legendAltitude(v), 'planets float above the legend band');
    const spots = [0, 1, 2].map((i) => t.planetSpot(v, i, 3));
    assert.ok(spots.every((spot) => spot.z < -1.175), 'behind the city\'s back edge');
    assert.ok(spots[0].x < spots[1].x && spots[1].x < spots[2].x, 'left to right in server order');
    assert.equal(t.mcpRelaySpot(v, 7, 0), null, 'no relay for a server that is not there');
});

test('MCP planet card (#604): live counts, never "5 of 2", readable subtitle, leader from the top', () => {
    const { __testing: t } = loadPure();
    const stale = { index: 0, name: 'code-xr', label: 'code-xr', since: 0, calls: 2, tools: ['get_metrics'] };
    const fresh = { ...stale, calls: 5 };
    const steps = [0, 1, 2, 3, 4].map((seq) => ({ seq, kind: 'mcp', mcp: 0, mcpTool: 'get_metrics', actor: 0, title: 'x' }));
    const v = {
        dataset: { mcpServers: [fresh] },
        timeline: { count: 5, steps },
        cityState: { stepIndex: 4 },
        mcpSky: { signature: 'same', planets: [{ server: stale, serverIndex: 0, model: { body: 'jupiter' }, linked: true }] },
    };
    v.mcpSky.byServer = { 0: v.mcpSky.planets[0] };
    // Same servers as the sky was built with: the records are swapped, nothing is rebuilt.
    v.mcpSky.signature = '1:code-xr#' + Math.round(t.planetAltitude(v) * 1000);
    t.refreshMcpSky(v);
    assert.equal(v.mcpSky.planets[0].server, fresh);
    const card = t.planetCardModel(v, 'planet:0', true);
    assert.equal(card.rows.find((row) => row.label === 'Calls').value, '5 of 5');
    assert.equal(card.subtitle, 'Pinned - MCP server on Jupiter - calling now');
    v.mcpSky.planets[0].server = stale;
    assert.equal(t.planetCardModel(v, 'planet:0', false).rows[0].value, '5 of 5', 'the total is never below the calls shown');
    assert.deepEqual(clone(t.leaderStart({ x: 0, y: 1, z: 0 }, 0.3, { x: 0, y: 2, z: -1 })), { x: 0, y: 1.3, z: 0 });
    assert.deepEqual(clone(t.leaderStart({ x: 0, y: 1, z: 0 }, 0.3, { x: 0, y: 0.2, z: 0 })), { x: 0, y: 1, z: 0 });
});

test('MCP sky (#1112): planets only for called servers, by first call; the rest fold into the idle cluster', () => {
    const { __testing: t } = loadPure();
    const servers = Array.from({ length: 30 }, (_, index) => ({ index, name: `s${index}`, label: `server ${index}`, since: index === 29 ? 3 : 0, calls: 0, tools: [] }));
    const step = (seq, mcp) => ({ seq, kind: mcp === undefined ? 'read' : 'mcp', mcp: mcp === undefined ? null : mcp, actor: 0, files: [] });
    const steps = [step(0), step(1, 7), step(2), step(3, 2), step(4, 7), step(5, 12)];
    const v = { files: [{ h: 0.4 }], baseY: [0.05], heights: [0.4], dataset: { mcpServers: servers }, timeline: { count: steps.length, steps, actors: [] } };
    const first = t.mcpFirstCalls(v);
    assert.equal(first[7], 1);
    assert.equal(first[2], 3);
    assert.equal(first[12], 5);
    assert.equal(first[0], -1, 'a server never called has no first call');
    assert.deepEqual(clone(t.calledServerOrder(v)), [7, 2, 12], 'slots in order of first call, not of loading');
    assert.equal(t.mcpRelaySpot(v, 0, 0), null, 'no relay under a server that is never called');
    assert.ok(t.mcpRelaySpot(v, 2, 0), 'a called server has its relay spot');
    // Idle at a step: loaded and not called yet.
    v.cityState = { stepIndex: 0 };
    assert.equal(t.idleServersAt(v, 0).length, 29, 'thirty servers, one loaded later: 29 idle at the start');
    assert.equal(t.idleServersAt(v, 3).length, 28, 'at step 3: all 30 loaded, 7 and 2 called');
    assert.equal(t.idleServersAt(v, 5).length, 27);
    const card = t.planetCardModel(v, 'planet:idle', false);
    assert.equal(card.rows.find((row) => row.label === 'Idle').value, '29');
    assert.ok(card.rows.some((row) => /more$/.test(row.value)), 'the card lists a few idle names and counts the rest');
    // More called servers than one row holds: they wrap into a higher row behind.
    const per = t.MCP_ROW.perRow;
    const a = t.planetSpot(v, 0, per + 2);
    const b = t.planetSpot(v, per, per + 2);
    assert.ok(b.y > a.y + 0.2 && b.z < a.z, 'the second row stands higher and further back');
    const row = Array.from({ length: per }, (_, i) => t.planetSpot(v, i, per + 2));
    for (let i = 1; i < row.length; i += 1) { assert.ok(row[i].x - row[i - 1].x >= 0.6, 'a full row keeps the planets apart'); }
});

test('UFOs at one place share it side by side, never stacked (#609)', () => {
    const { __testing: t } = loadPure();
    const ground = { x: 0.2, y: 0.3, z: 0.1, radius: 0.05, file: 3 };
    const spots = {
        0: { x: 0.2, y: 0.9, z: 0.1, ground },
        1: { x: 0.21, y: 0.87, z: 0.1, ground },
        2: { x: 0.24, y: 0.84, z: 0.12, ground },
        3: { x: 0.9, y: 0.9, z: -0.4, ground: null },
    };
    const groups = t.crowdGroups(spots, [0, 1, 2, 3]);
    assert.deepEqual(clone(groups), [[0, 1, 2]], 'the lone UFO far away is left alone');
    t.spreadGroup(spots, groups[0], { x: 1, z: 0 });
    for (const a of [0, 1, 2]) {
        for (const b of [0, 1, 2]) {
            if (a < b) { assert.ok(Math.hypot(spots[a].x - spots[b].x, spots[a].z - spots[b].z) >= t.CROWD_GAP - 1e-9, `${a} and ${b} apart`); }
        }
        assert.equal(spots[a].ground, ground, 'each keeps its beam target');
    }
    assert.deepEqual([spots[0].y, spots[1].y, spots[2].y], [0.9, 0.9, 0.9], 'one altitude: side by side, not stacked');
    const pair = { 0: { x: 0, y: 1, z: 0 }, 1: { x: 0, y: 0.97, z: 0 } };
    t.spreadGroup(pair, [0, 1], { x: 0, z: 1 });
    assert.ok(Math.abs(pair[1].z - pair[0].z - t.CROWD_GAP) < 1e-9 && Math.abs(pair[0].x - pair[1].x) < 1e-9, 'side by side across the viewer\'s line of sight');
    assert.ok(t.CROWD_GAP >= 0.036 * 2.3 * 2, 'two main saucers never touch rims');
    const tags = clone(t.crowdTagLayout([0.6, 0.4, 0.5]));
    assert.deepEqual(tags.map((tag) => tag.below), [false, true, false], 'name tags alternate above and below');
    assert.ok(Math.abs(tags[1].along) < 1e-9, 'a lone tag in its row sits at the centre');
    assert.ok(tags[2].along - tags[0].along >= (0.6 + 0.5) / 2, 'tags in one row never overlap');
});

test('3D labels go through the scene text font, so names outside its glyphs are folded, not dropped (#664)', () => {
    // Without the text font: the A-Frame default is ASCII only.
    const bare = loadPure().__testing;
    assert.equal(bare.sceneText('resumen_año.py · «Añadir»'), 'resumen_ano.py ? "Anadir"');
    assert.equal(bare.sceneText(null), '');
    // With it: its displayText decides (Latin-1 kept, other scripts replaced).
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    sandbox.CodeXRTextFont = { isInstalled: () => true, displayText: (value) => `[${value}]` };
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    assert.equal(sandbox.CodeXRAgentFlowRuntime.__testing.sceneText('数据.ts'), '[数据.ts]');
    // Every label path uses it: new texts, updated texts and the accordion's floor names.
    // (what a text made with `fold: true` ends up holding is pinned in sceneUiAtoms.test.cjs).
    assert.match(runtimeSource, /var TEXT = \{[^}]*\bfold: true \};/);
    assert.match(runtimeSource, /createText\(TEXT, value, position/);
    assert.match(runtimeSource, /node\.setAttribute\('value', sceneText\(next\)\)/);
    assert.match(runtimeSource, /value: sceneText\(name \+ '\(\)'\)/);
});

test('Export metrics (#1129): asks the server once a session is open, then saves the ZIP through the IDE bridge or a download', async () => {
    const wired = loadWired();
    const runtime = wired.runtime;
    assert.equal(runtime.exportMetrics(), false, 'nothing open: no request');
    assert.match(runtime.getState().status, /Open an agent session first/);
    runtime.__testing.state.dataset = dataset;
    runtime.__testing.state.localReplay = { name: 'old.json' };
    assert.equal(runtime.exportMetrics(), false, 'the server would export the session that is shared, not the file (#1434)');
    runtime.__testing.state.localReplay = null;
    assert.equal(runtime.exportMetrics(), true);
    assert.deepEqual(wired.sent.at(-1), { type: 'agent-flow-metrics-request', payload: {} });
    assert.equal(typeof wired.handlers['agent-flow-metrics'], 'function', 'the answer is listened for');
    const saved = [];
    // The IDE's scene pane: CodeXRHostBridge.saveFile gets the file.
    const handle = wired.handlers['agent-flow-metrics'];
    const zip = { fileName: 'agent-flow-metrics-2026-12-21-1a2b3c4d.zip', base64: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', steps: 33, turns: 4 };
    wired.sandbox.CodeXRHostBridge = { saveFile: (file) => saved.push(file) };
    assert.equal(handle({ type: 'agent-flow-metrics', payload: zip }), true);
    assert.deepEqual(plain(saved), [{ name: zip.fileName, data: zip.base64 }]);
    assert.match(runtime.getState().status, /Exported agent-flow-metrics-2026-12-21-1a2b3c4d\.zip \(33 steps, 4 turns\)/);
    assert.equal(handle({ payload: { fileName: '../x.zip', base64: 'AA==' } }), false, 'a strange name is refused');
    // No bridge and no DOM: the status says it could not save.
    delete wired.sandbox.CodeXRHostBridge;
    assert.equal(handle({ payload: zip }), false);
    assert.match(runtime.getState().status, /cannot save files/);
});

test('#1141 pointing finds the building by path (exact, then another case) and the function\'s standing floor', () => {
    const { pointerFileIndex, pointerFloorIndex } = loadPure().__testing;
    const files = [{ path: 'src/App.ts' }, { path: 'src/app.ts' }, { path: 'lib/x.py' }];
    assert.equal(pointerFileIndex(files, './src/app.ts'), 1);
    assert.equal(pointerFileIndex(files, 'LIB\\X.py'), 2);
    assert.equal(pointerFileIndex(files, 'app.ts'), -1, 'a bare name could be any of them');
    assert.equal(pointerFileIndex(files, ''), -1);
    const file = { floors: [{ name: 'parse', diedStep: 4 }, { name: 'Foo.bar', diedStep: -1 }, { name: 'parse', diedStep: -1 }] };
    assert.equal(pointerFloorIndex(file, 'parse()'), 2, 'a removed function is not pointed at');
    assert.equal(pointerFloorIndex(file, 'Foo::bar'), 1);
    assert.equal(pointerFloorIndex(file, 'missing'), -1);
    assert.equal(pointerFloorIndex({}, 'parse'), -1);
});

test('crewAt lists the sub-agents out at the playhead, in their scene colour, for the video call (#1165)', () => {
    const { __testing: t } = loadPure();
    const crewAt = (raw, at, live = false) => {
        const dataset = t.normalizeDataset(raw);
        const timeline = t.buildTimeline(dataset);
        return clone(t.crewAt({ timeline, files: dataset.files, workerInfo: t.workersAt(timeline, at), cityState: { stepIndex: at } }, live));
    };
    assert.deepEqual(crewAt(sample, 0), []);
    assert.deepEqual(crewAt(sample, 2).map((member) => member.docked), [true, true]);
    const out = crewAt(sample, 4);
    assert.deepEqual(out.map((member) => [member.label, member.kind, member.color]), [
        ['Map the tooltip code', 'read', t.actorColor(1)], ['Find the dependency tests', 'search', t.actorColor(2)],
    ]);
    assert.ok(out[0].file && !out[0].file.includes('/'));
    assert.deepEqual(crewAt(sample, 32), []);

    // Live: its last known step is over but the main agent still waits for it, so it is thinking, not back.
    const live = clone(sample);
    live.steps = live.steps.slice(0, 10);
    live.steps[1].status = 'running';
    assert.deepEqual(crewAt(live, 9, true).filter((member) => member.actor === 1).map((member) => member.kind), ['']);
    assert.equal(crewAt(live, 9, false).some((member) => member.actor === 1), false);
});

test('a change of speed or of rhythm in a pause keeps what was already waited (#1419)', () => {
    let at = 0;
    let wait = null;
    const steps = [{ at: 1000, turn: 0 }, { at: 61_000, turn: 0 }, { at: 62_000, turn: 0 }];
    const played = [];
    let run = null;
    const real = api.createPlayback({
        schedule: (next, ms) => { run = next; wait = ms; return 1; }, cancel() {}, now: () => at,
        getCount: () => steps.length, getStepTiming: (index) => steps[index], onPosition: (index) => played.push(index),
    });
    real.reset(-1);
    real.play();
    run();
    assert.equal(wait, 60_000);
    at = 50_000;
    real.setSpeed(1);
    assert.equal(wait, 10_000, 'the same speed changes nothing');
    real.setSpeed(2);
    assert.equal(wait, 5000);
    real.setRealTime(false);
    assert.ok(Math.abs(wait - 75) < 1, 'a sixth of the fixed step is left');
});
