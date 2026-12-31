// Refactor with your hands (epic #1015, HR2-HR4): the scene side's pure parts
// (agentFlowRuntime/handsRefactor.js). The contract and the host's preview
// are test/agent_prompts/handsRefactor.test.cjs; the full gesture on the real
// runtime is the acceptance scenario agent-flow-hands-refactor.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const runtimeSource = readAssembledRuntime('agent-flow', 'agentFlowRuntime.js');

function loadSandbox(extra = {}) {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {}, ...extra };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(runtimeSource, sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox;
}

function load(extra) {
    return loadSandbox(extra).CodeXRAgentFlowRuntime.__testing;
}

const api = load();
const plain = (value) => JSON.parse(JSON.stringify(value));
const files = [
    { index: 0, path: 'src/app/table.ts', floors: [
        { name: 'loadTable', lineStart: 1, lineEnd: 10, diedStep: -1 },
        { name: 'parseRows', lineStart: 12, lineEnd: 40, diedStep: -1 },
        { name: 'gone', lineStart: 42, lineEnd: 50, diedStep: 3 },
    ] },
    { index: 1, path: 'src/io/csv.ts', floors: [
        { name: 'loadFile', lineStart: 1, lineEnd: 5, diedStep: -1 },
        { name: 'saveFile', lineStart: 7, lineEnd: 12, diedStep: -1 },
    ] },
    { index: 2, path: 'src/old.ts', deleted: true, floors: [] },
    { index: 3, path: 'README.md', floors: [] },
];
const rects = [{ floor: 0, y0: 0, y1: 0.1 }, { floor: 1, y0: 0.1, y1: 0.2 }];

test('the insertion slot is the gap between floors nearest the pointer', () => {
    assert.deepEqual(plain(api.refactorSlotAt(rects, -0.05)), { after: -1, before: 0, y: 0 }, 'below everything: before the first function');
    assert.deepEqual(plain(api.refactorSlotAt(rects, 0.11)), { after: 0, before: 1, y: 0.1 });
    assert.deepEqual(plain(api.refactorSlotAt(rects, 0.5)), { after: 1, before: -1, y: 0.2 }, 'above the roof: after the last');
    assert.deepEqual(plain(api.refactorSlotAt([], 0.1)), { after: -1, before: -1, y: null }, 'a building without floors: the agent picks the place');
    assert.deepEqual(api.refactorSlotAt([rects[1], rects[0]], 0.11).after, 0, 'unsorted rects are sorted');
});

test('a drop becomes a proposal only for a standing function moved to another live file', () => {
    const proposal = api.buildRefactorProposal(files, 0, 1, 1, { after: 0, before: 1 });
    assert.deepEqual(JSON.parse(JSON.stringify(proposal)), {
        op: 'move-function',
        source: { path: 'src/app/table.ts', name: 'parseRows', lineStart: 12, lineEnd: 40 },
        target: { path: 'src/io/csv.ts', after: 'loadFile', before: 'saveFile' },
    });
    assert.equal(api.buildRefactorProposal(files, 0, 1, 0, null), null, 'same building');
    assert.equal(api.buildRefactorProposal(files, 0, 2, 1, null), null, 'a function the session removed');
    assert.equal(api.buildRefactorProposal(files, 0, 1, 2, null), null, 'a deleted file');
    assert.equal(api.buildRefactorProposal(files, 0, 9, 1, null), null, 'no such floor');
    const anywhere = api.buildRefactorProposal(files, 0, 1, 3, api.refactorSlotAt([], 0));
    assert.deepEqual(JSON.parse(JSON.stringify(anywhere.target)), { path: 'README.md', after: null, before: null });
});

test('a drop on a building of another language family is no target, as the host would refuse it', () => {
    assert.equal(api.refactorSameFamily('src/a.js', 'src/b.ts'), true, 'JavaScript to TypeScript');
    assert.equal(api.refactorSameFamily('src/a.c', 'src/b.hpp'), true, 'C to C++');
    assert.equal(api.refactorSameFamily('src/a.py', 'src/b.ts'), false);
    assert.equal(api.refactorSameFamily('src/a.py', 'README.md'), true, 'a file this table does not know is left to the host');
    const mixed = files.concat([{ path: 'tools/build.py', floors: [{ name: 'main', lineStart: 1, lineEnd: 4 }] }]);
    assert.equal(api.buildRefactorProposal(mixed, 0, 1, mixed.length - 1, null), null, 'TypeScript onto Python');
});

test('the gesture: a hold picks up, a short press is a click, movement or another floor aborts', () => {
    const events = [];
    const make = () => api.createRefactorGesture({
        holdMs: 450,
        onPickUp: (pick, pointer) => events.push(['up', pick.floor, pointer.kind]),
        onDrop: (pick) => events.push(['drop', pick.floor]),
        onCancel: (pick) => events.push(['cancel', pick.floor]),
    });
    const g = make();
    assert.equal(g.press({ pointer: { kind: 'mouse' }, pick: { file: 0, floor: 1 }, x: 10, y: 10 }, 1000), true);
    assert.equal(g.state, 'holding');
    g.tick(1200);
    assert.equal(g.state, 'holding');
    assert.equal(g.release(), 'click', 'released before the hold time: the legend click it always was');
    assert.equal(g.state, 'idle');

    g.press({ pointer: { kind: 'mouse' }, pick: { file: 0, floor: 1 }, x: 10, y: 10 }, 1000);
    g.move({ x: 30, y: 10 });
    assert.equal(g.state, 'idle', 'the mouse moved: it was turning the camera');

    g.press({ pointer: { kind: 'controller' }, pick: { file: 0, floor: 1 } }, 1000);
    g.still({ file: 0, floor: 0 });
    assert.equal(g.state, 'idle', 'the ray left the floor');

    g.press({ pointer: { kind: 'mouse' }, pick: { file: 0, floor: 1 }, x: 10, y: 10 }, 1000);
    g.move({ x: 12, y: 11 });
    assert.equal(g.tick(1460), true);
    assert.equal(g.state, 'carrying');
    assert.equal(g.release({ file: 1 }), 'drop');
    assert.deepEqual(events.slice(-2), [['up', 1, 'mouse'], ['drop', 1]]);

    g.press({ pointer: { kind: 'hand' }, pick: { file: 0, floor: 0 }, immediate: true }, 0);
    assert.equal(g.state, 'carrying', 'a grip or a pinch picks up at once');
    assert.equal(g.cancel(), true);
    assert.deepEqual(events.at(-1), ['cancel', 0]);
    assert.equal(g.cancel(), false);

    assert.equal(g.press({ pointer: { kind: 'mouse' }, pick: { file: 0, floor: -1 } }, 0), false, 'a building block, not a floor');
    const refusing = api.createRefactorGesture({ canPick: () => false });
    assert.equal(refusing.press({ pick: { file: 0, floor: 1 } }, 0), false, 'a page that may not send never picks up');
});

test('the card follows the preview: checking, impact, refusal, sent', () => {
    const proposal = api.buildRefactorProposal(files, 0, 1, 1, { after: 0, before: -1 });
    const pending = api.refactorCardModel(proposal, null, 'pending');
    assert.equal(pending.title, 'Move parseRows()');
    assert.equal(pending.subtitle, 'to csv.ts, after loadFile()');
    assert.ok(pending.rows.some((row) => row.label === 'Callers' && row.value === 'checking...'));
    const ready = api.refactorCardModel(proposal, {
        lines: 29, sourceLanguage: 'TypeScript', callerCount: 4, callers: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'], callersCapped: false,
        sourceLinesBefore: 120, sourceLinesAfter: 91, targetLinesBefore: 12, targetLinesAfter: 42, warnings: [],
    }, 'ready');
    assert.ok(ready.rows.some((row) => row.label === 'Callers' && row.value === '4 files'));
    assert.ok(ready.rows.some((row) => row.label === 'Source' && row.value === '120 > 91 lines'));
    assert.match(ready.note, /Mentioned in a.ts, b.ts, c.ts, \.\.\./);
    const clash = api.refactorCardModel(proposal, { callerCount: 0, callers: [], warnings: [{ kind: 'name-clash', detail: 'csv.ts already mentions parseRows.' }] }, 'ready');
    assert.match(clash.note, /^Note: csv.ts already mentions/);
    const refused = api.refactorCardModel(proposal, { message: 'Only the person on this computer can send a refactor to the agent.' }, 'ready');
    assert.equal(refused.blocked, true);
    assert.match(api.refactorCardModel(proposal, null, 'sent').note, /asks before it edits/);
    assert.match(api.refactorCardModel(proposal, null, 'offline').note, /not reachable/);
});

test('only a page that may send offers the gesture: the IDE bridge, a page on this machine, never a guest', () => {
    const connection = { sendMessage() { return true; }, onMessage() { return () => {}; }, registerEntityRuntime() {}, isOfflineExport: () => false };
    const route = (extra) => loadSandbox(extra).CodeXRCommonRuntime.hostRoute('proposeRefactor');
    assert.equal(route(), null, 'no room, no bridge');
    assert.equal(route({ CodeXRHostBridge: { proposeRefactor() {} } }), 'bridge');
    assert.equal(route({ location: { hostname: '127.0.0.1' }, CodeXRCollaborationRuntime: { getClient: () => connection } }), 'room');
    assert.equal(route({ location: { hostname: '192.168.1.20' }, CodeXRCollaborationRuntime: { getClient: () => connection } }), null, 'a headset over the LAN is a guest');
    const offline = { ...connection, isOfflineExport: () => true };
    assert.equal(route({ location: { hostname: 'localhost' }, CodeXRCollaborationRuntime: { getClient: () => offline } }), null, 'an offline export');
});

test('the markers of the room keep only well-formed entries', () => {
    const fresh = load();
    fresh.applyRefactorMarkers({ items: [{ source: 'a.ts', name: 'f', target: 'b.ts' }, { source: 1 }, null] });
    assert.deepEqual(JSON.parse(JSON.stringify(fresh.refactorSnapshot().markers)), [{ source: 'a.ts', name: 'f', target: 'b.ts' }]);
    fresh.applyRefactorMarkers({});
    assert.equal(fresh.refactorSnapshot().markers.length, 0);
});

test('a carried floor always has a place: on the table, or in the air where the ray passes over it (#1590)', () => {
    const near = (point, want) => ['x', 'y', 'z'].forEach((axis, i) => assert.ok(Math.abs(point[axis] - want[i]) < 1e-9, `${axis}: ${point[axis]}`));
    const from = { x: 0, y: 0.4, z: 5 };
    const towards = (y, z) => { const length = Math.hypot(y - from.y, z - from.z); return { origin: from, direction: { x: 0, y: (y - from.y) / length, z: (z - from.z) / length } }; };
    near(api.carriedPoint(towards(0, 1), 3, 0), [0, 0, 1]);
    // Level, up, and down but past the table: as far along the ray as it was.
    near(api.carriedPoint(towards(0.4, 0), 3, 0), [0, 0.4, 2]);
    near(api.carriedPoint(towards(3.4, 1), 5, 0), [0, 3.4, 1]);
    const past = api.carriedPoint(towards(0, -20), 5, 0);
    assert.ok(past.y > 0 && past.z > -0.01, JSON.stringify(past));
});

test('where a carried floor is counts as told once the room took it (#1590)', () => {
    const end = runtimeSource.lastIndexOf('})(typeof window');
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(`${runtimeSource.slice(0, end)}\nroot.__inside = { tellCarry, shared };\n${runtimeSource.slice(end)}`, sandbox);
    const { tellCarry, shared } = sandbox.__inside;
    const answers = [false, true, true];
    let asked = 0;
    shared.carry = { tick() { asked += 1; return answers.shift(); } };
    const view = { files, refactor: { carry: { file: 0, floor: 1, target: -1, at: { x: 0, y: 0, z: 0 } } } };
    tellCarry(view);
    tellCarry(view);
    tellCarry(view);
    assert.equal(asked, 2, 'refused, said again at once, and then nothing new to say');
});
