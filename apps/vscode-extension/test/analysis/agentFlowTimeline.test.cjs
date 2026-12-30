'use strict';

/**
 * The Agent Flow timeline replays the session: at any step the city must show
 * the tree as it was then (docs/agent-flow/timeline.md). These tests cover the
 * lifecycle every action reduces to: which files a step creates, deletes or
 * moves (shell commands included), whether a file existed before the session,
 * floors for functions the session removed, and the runtime's state at a step.
 * The scene-level check (seek = play = step back, step by step) is section (f)
 * of the Agent Flow harness.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));
const { classifyShellCommand } = out('shellCommandClassifier.js');
const { parseApplyPatch } = out('applyPatch.js');
const { parseClaudeCodeTranscript } = out('claudeCodeTranscript.js');
const { buildAgentFlowDataset } = out('agentFlowBuilder.js');
const { buildLifecycle } = out('agentFlowLifecycle.js');
const { touchFromPatch, touchFromCreatedContent, definedFunctionName } = out('lineTouches.js');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const ROOT = '/work/demo';
const session = { id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false };

function runtime() {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox.CodeXRAgentFlowRuntime.__testing;
}

// ---- every command that changes the tree ------------------------------------

test('shell commands that remove, move, copy, create or write files say which', () => {
    const cases = [
        ['rm src/a.ts', { deleted: ['src/a.ts'] }],
        ['git rm -f src/a.ts b.js', { deleted: ['src/a.ts', 'b.js'] }],
        ['Remove-Item -Path src/a.ts', { deleted: ['src/a.ts'] }],
        ['del src\\a.ts', { deleted: ['src\\a.ts'] }],
        ['mv src/a.ts src/b.ts', { created: ['src/b.ts'], deleted: ['src/a.ts'] }],
        ['git mv src/a.ts lib/', { created: ['lib/a.ts'], deleted: ['src/a.ts'] }],
        ['mv a.ts b.ts dest', { created: ['dest/a.ts', 'dest/b.ts'], deleted: ['a.ts', 'b.ts'] }],
        ['Move-Item -Path a.ts -Destination b.ts', { created: ['b.ts'], deleted: ['a.ts'] }],
        ['cp src/a.ts src/c.ts', { created: ['src/c.ts'] }],
        ['Copy-Item a.ts b.ts', { created: ['b.ts'] }],
        ['touch src/new.ts', { created: ['src/new.ts'] }],
        ['New-Item -ItemType File -Path x.ts', { created: ['x.ts'] }],
        ['mkdir -p lib && git mv src/a.ts lib/a.ts', { created: ['lib/a.ts'], deleted: ['src/a.ts'] }],
    ];
    for (const [command, expected] of cases) {
        const result = classifyShellCommand(command);
        assert.equal(result.kind, 'write', command);
        assert.deepEqual(result.created ?? [], expected.created ?? [], `${command}: created`);
        assert.deepEqual(result.deleted ?? [], expected.deleted ?? [], `${command}: deleted`);
    }
    // Writes that keep the file: its building is written, not created.
    for (const [command, paths] of [
        ['echo hi > notes.md', ['notes.md']], ['cat a.ts >> b.ts', ['b.ts']], ['npm run build 2>&1 | tee out.log', ['out.log']],
        ['sed -i -e s/a/b/ src/x.ts src/y.ts', ['src/x.ts', 'src/y.ts']], ['Set-Content -Path a.txt -Value x', ['a.txt']],
    ]) {
        assert.deepEqual(classifyShellCommand(command), { kind: 'write', paths }, command);
    }
    // Not a change to the tree.
    for (const command of ['git rm --cached a.ts', 'echo x 2> err.log', 'ls > /dev/null', 'npm test', 'rm -rf build']) {
        assert.notEqual(classifyShellCommand(command).kind, 'write', command);
    }
});

test('an apply_patch move removes the old path and adds the new one', () => {
    const patch = ['*** Begin Patch', '*** Update File: a.ts', '*** Move to: lib/a.ts', '@@', '-x', '+y', '*** End Patch'].join('\n');
    assert.deepEqual(parseApplyPatch(patch), { updated: [], added: ['lib/a.ts'], deleted: ['a.ts'], moved: [['a.ts', 'lib/a.ts']], plus: 1, minus: 1 });
});

test('a Claude Code Bash rm / git mv becomes a write step that deletes and creates', () => {
    const line = (obj) => JSON.stringify({ sessionId: 'x', cwd: ROOT, timestamp: '2026-12-02T10:00:00.000Z', ...obj });
    const bash = (id, command) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
    const { events } = parseClaudeCodeTranscript([
        line({ type: 'user', message: { role: 'user', content: 'Tidy up' } }),
        bash('t1', 'git mv src/old.ts src/new.ts'),
        bash('t2', 'rm src/dead.ts'),
    ].join('\n'));
    const steps = events.filter((event) => event.type === 'step');
    assert.equal(steps[0].kind, 'write');
    assert.deepEqual(steps[0].created, ['src/new.ts']);
    assert.deepEqual(steps[0].deleted, ['src/old.ts']);
    assert.deepEqual(steps[1].deleted, ['src/dead.ts']);
});

// ---- the lifecycle the dataset carries ---------------------------------------

test('the lifecycle: created, deleted, moved, recreated, and what existed before the session', () => {
    const index = new Map([['a.ts', 0], ['b.ts', 1], ['c.ts', 2], ['d.ts', 3]]);
    const step = (seq, files, createdPaths = [], deletedPaths = [], movedPaths = []) => ({ seq, files, createdPaths, deletedPaths, movedPaths });
    const { steps, existed } = buildLifecycle([
        step(0, [0]), // read a: it existed
        step(1, [1], ['b.ts']), // b created
        step(2, [0, 2], ['c.ts'], ['a.ts'], [['a.ts', 'c.ts']]), // a moved to c
        step(3, [3], [], ['d.ts']), // d deleted
        step(4, [3], ['d.ts']), // d back
    ], 4, index);
    assert.deepEqual(existed, [true, false, false, true]);
    assert.deepEqual(steps.get(2), { created: [2], deleted: [0], moves: [[0, 2]] });
    assert.deepEqual(steps.get(3), { created: [], deleted: [3], moves: [] });
    assert.deepEqual(steps.get(4), { created: [3], deleted: [], moves: [] });
    assert.equal(steps.has(0), false, 'a step that changes no file has no lifecycle');
});

test('the dataset carries the lifecycle per step and per file', () => {
    const events = [
        { type: 'turn-start', at: 0, prompt: 'Rename' },
        { type: 'step', at: 1, id: 'r', kind: 'read', locations: [{ path: 'src/a.ts' }] },
        { type: 'step', at: 2, id: 'm', kind: 'write', locations: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }], created: ['src/b.ts'], deleted: ['src/a.ts'], moved: [['src/a.ts', 'src/b.ts']] },
    ];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'src/b.ts', loc: 10 }], revision: 1 });
    const a = dataset.files.find((file) => file.path === 'src/a.ts');
    const b = dataset.files.find((file) => file.path === 'src/b.ts');
    assert.equal(a.existed, true);
    assert.equal(b.existed, false);
    assert.deepEqual(dataset.steps[1].created, [b.index]);
    assert.deepEqual(dataset.steps[1].deleted, [a.index]);
    assert.deepEqual(dataset.steps[1].moves, [[a.index, b.index]]);
    assert.equal(dataset.metrics.blindWrites, 0, 'moving a file is not a blind edit');
});

// ---- floors for functions the session removed ---------------------------------

test('what a shell line wrote and removed is told against the files that were there (#1372)', () => {
    let steps = [];
    const replay = (commands, base = ['src/a.ts', 'src/b.ts'], baseMeasuredAt = 1000) => {
        const lines = [{ type: 'user', message: { role: 'user', content: 'do it' } }];
        commands.forEach((command, i) => lines.push(
            { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command } }] } },
            { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: '' }] } },
        ));
        const text = lines.map((line, i) => JSON.stringify({ cwd: ROOT, sessionId: 's', timestamp: new Date(2000 + i * 1000).toISOString(), ...line })).join('\n');
        const { events } = parseClaudeCodeTranscript(text);
        const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: base.map((file) => ({ path: file, loc: 10 })), baseMeasuredAt, revision: 1 });
        steps = dataset.steps.map((step) => `${step.kind} ${step.files.map((index) => dataset.files[index].path)}`);
        return dataset.files.map((file) => `${file.path}${file.existed ? '' : ' new'}${file.deleted ? ' deleted' : ''}`).sort();
    };
    const scratch = "cat > t.mjs <<'E'\nx\nE\nnode t.mjs; rm t.mjs";
    assert.deepEqual(replay([scratch, scratch]), ['src/a.ts', 'src/b.ts'], 'a file of the line alone');
    replay([`cat src/a.ts; ${scratch}`]);
    assert.deepEqual(steps, ['read src/a.ts'], 'what the line read is kept');
    assert.deepEqual(replay([scratch], ['t.mjs']), ['t.mjs deleted'], 'one that was there');
    assert.deepEqual(replay(["cat > t.mjs <<'E'\nx\nE", 'echo 1 >> t.mjs; rm t.mjs']).filter((file) => file.startsWith('t.')), ['t.mjs deleted'], 'one of an earlier step');
    for (const copy of ['sed s/x/y/ src/a.ts > src/t.ts && mv src/t.ts src/a.ts', 'python gen.py > new.ts && mv new.ts src/a.ts',
        '{ echo x; cat src/a.ts; } > t.ts && mv t.ts src/a.ts', 'rm -f src/a.ts && cp src/b.ts src/a.ts']) {
        assert.deepEqual(replay([copy]), ['src/a.ts', 'src/b.ts'], copy);
    }
    assert.deepEqual(replay(['mv src/b.ts src/a.ts']), ['src/a.ts', 'src/b.ts deleted']);
    assert.deepEqual(replay(['cp src/b.ts src/c.ts'], undefined, 9e6), ['src/a.ts', 'src/b.ts', 'src/c.ts new']);
    // The scene was opened between the two: the file is measured, but the session made it.
    for (const second of ['node gen.mjs > g.ts && mv g.ts src/n.ts', 'cp src/b.ts src/n.ts', 'touch src/n.ts']) {
        assert.deepEqual(replay(['cp src/a.ts src/n.ts', second], ['src/a.ts', 'src/b.ts', 'src/n.ts'], 4500).filter((file) => file.includes('n.ts')), ['src/n.ts new'], second);
    }
});

test('functions are recognised on the lines that define them, in any language', () => {
    for (const [line, name] of [
        ['function render(a) {', 'render'], ['export async function load() {', 'load'], ['def parse(self, text):', 'parse'],
        ['fn main() {', 'main'], ['func (s *Server) Start() error {', 'Start'], ['const draw = (x) => {', 'draw'],
        ['  handle = function (event) {', 'handle'], ['    public void close() {', 'close'], ['  render(props) {', 'render'],
    ]) {
        assert.equal(definedFunctionName(line), name, line);
    }
    for (const line of ['if (x) {', '} else {', 'return f(x);', 'for (const a of b) {', 'call(x);']) {
        assert.equal(definedFunctionName(line), null, line);
    }
    const touch = touchFromPatch('a.js', [{ oldStart: 10, oldLines: 4, newStart: 10, newLines: 1, lines: ['-function old() {', '-  return 1;', '-}', ' keep();', '+function fresh() {}'] }]);
    assert.deepEqual(touch.hunks[0].removedDefs, [['old', 10]]);
    assert.deepEqual(touch.hunks[0].addedDefs, [['fresh', 11]], 'after the kept line');
    assert.deepEqual(touchFromCreatedContent('b.py', 'def a():\n  pass\ndef b():\n  pass\n').hunks[0].addedDefs, [['a', 1], ['b', 3]]);
});

test('a function the agent deleted keeps a floor until the step that deletes it', () => {
    const events = [
        { type: 'turn-start', at: 0, prompt: 'Drop old' },
        { type: 'step', at: 1, id: 'r', kind: 'read', locations: [{ path: 'src/a.js' }], lines: [{ path: 'src/a.js', start: 1, end: 30 }] },
        { type: 'step', at: 2, id: 'w', kind: 'write', locations: [{ path: 'src/a.js' }], lines: [{ path: 'src/a.js', hunks: [{ oldStart: 11, oldLines: 5, newStart: 10, newLines: 0, removedAt: [11], removedDefs: [['old', 11]] }], removedIdentifiers: ['old'] }] },
    ];
    const functions = [{ path: `${ROOT}/src/a.js`, functions: [{ name: 'first', lineStart: 1, lineEnd: 10 }, { name: 'last', lineStart: 11, lineEnd: 20 }] }];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'src/a.js', loc: 20 }], revision: 1, functions });
    const floors = dataset.files[0].floors;
    assert.deepEqual(floors.map((floor) => floor.name), ['first', 'old', 'last']);
    assert.equal(floors[1].bornStep, -1);
    assert.equal(floors[1].diedStep, 1);

    const api = runtime();
    const data = api.normalizeDataset(dataset);
    const standing = (index) => data.files[0].floors.map((_, k) => api.floorStands(data.files[0], k, index));
    assert.deepEqual(standing(0), [true, true, true], 'before the delete: three floors');
    assert.deepEqual(standing(1), [true, false, true], 'from the delete on: two');
});

// ---- the runtime's state at a step ---------------------------------------------

test('stateAt shows which files exist at every step: created, deleted, moved and recreated', () => {
    const api = runtime();
    const file = (index, path, extra = {}) => ({ index, path, loc: 10, x: index, z: 0, w: 0.1, d: 0.1, h: 0.1, firstStep: -1, lastStep: -1, ...extra });
    const dataset = api.normalizeDataset({
        files: [file(0, 'a.ts', { existed: true }), file(1, 'b.ts', { existed: false, created: true }), file(2, 'c.ts', { existed: true, deleted: true })],
        steps: [
            { seq: 0, kind: 'read', files: [0] },
            { seq: 1, kind: 'write', files: [0, 1], created: [1], deleted: [0], moves: [[0, 1]] },
            { seq: 2, kind: 'write', files: [2], deleted: [2] },
            { seq: 3, kind: 'write', files: [2], created: [2] },
        ],
    });
    const exists = (index) => api.stateAt(dataset, index).files.map((fileState) => fileState.visible && !fileState.deleted);
    assert.deepEqual(exists(-1), [true, false, true], 'before the session');
    assert.deepEqual(exists(0), [true, false, true]);
    assert.deepEqual(exists(1), [false, true, true], 'the move');
    assert.deepEqual(exists(2), [false, true, false], 'the delete');
    assert.deepEqual(exists(3), [false, true, true], 'recreated');
    for (let index = -1; index <= 3; index += 1) {
        assert.deepEqual(api.stateAt(dataset, index), api.stateAt(dataset, index), 'pure: the same step gives the same state');
    }
});

test('a dataset without per-step lifecycle still replays: created at the first step, deleted at the last', () => {
    const api = runtime();
    const file = (index, extra) => ({ index, path: `f${index}.ts`, loc: 10, x: index, z: 0, w: 0.1, d: 0.1, h: 0.1, ...extra });
    const dataset = api.normalizeDataset({
        files: [file(0, { created: true, firstStep: 1, lastStep: 1 }), file(1, { deleted: true, firstStep: 0, lastStep: 2 })],
        steps: [{ seq: 0, kind: 'read', files: [1] }, { seq: 1, kind: 'write', files: [0] }, { seq: 2, kind: 'write', files: [1] }],
    });
    const exists = (index) => api.stateAt(dataset, index).files.map((fileState) => fileState.visible && !fileState.deleted);
    assert.deepEqual(exists(0), [false, true]);
    assert.deepEqual(exists(1), [true, true]);
    assert.deepEqual(exists(2), [true, false]);
});

test('the step label names a delete or a move, not the shell tool that ran it', () => {
    const events = [
        { type: 'turn-start', at: 0, prompt: 'Tidy' },
        { type: 'step', at: 1, id: 'e', kind: 'write', tool: 'Edit', locations: [{ path: 'src/a.ts' }], added: 2, removed: 1 },
        { type: 'step', at: 2, id: 'rm', kind: 'write', tool: 'Bash', locations: [{ path: 'src/old.ts' }], deleted: ['src/old.ts'] },
        { type: 'step', at: 3, id: 'mv', kind: 'write', tool: 'Bash', locations: [{ path: 'src/a.ts' }, { path: 'lib/a.ts' }], created: ['lib/a.ts'], deleted: ['src/a.ts'] },
    ];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'src/a.ts', loc: 10 }, { path: 'src/old.ts', loc: 5 }], revision: 1 });
    const api = runtime();
    const data = api.normalizeDataset(dataset);
    const line = api.buildTimeline(data);
    assert.equal(line.steps[1].kind, 'write', 'the builder classes a removal as a write');
    assert.equal(api.stepVerb(line.steps[0], data.files[line.steps[0].files[0]]), 'Edit +2 -1');
    assert.equal(api.stepVerb(line.steps[1], data.files[line.steps[1].files[0]]), 'Delete');
    assert.equal(api.stepVerb(line.steps[2], data.files[line.steps[2].files[0]]), 'Move');
});

test('a deleted file keeps its real size until the delete, then has none; a recreated one starts from its new content', () => {
    // A file gone at the end carries its base size: its delta took it to zero.
    const events = [
        { type: 'turn-start', at: 0, prompt: 'Drop it' },
        { type: 'step', at: 1, id: 'r', kind: 'read', locations: [{ path: 'src/old.ts' }] },
        { type: 'step', at: 2, id: 'e', kind: 'write', locations: [{ path: 'src/old.ts' }], added: 10, removed: 0 },
        { type: 'step', at: 3, id: 'd', kind: 'write', locations: [{ path: 'src/old.ts' }], deleted: ['src/old.ts'] },
    ];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'src/old.ts', loc: 40 }, { path: 'src/keep.ts', loc: 80 }], revision: 1 });
    const api = runtime();
    const data = api.normalizeDataset(dataset);
    const index = data.files.findIndex((file) => file.path === 'src/old.ts');
    assert.equal(data.files[index].deleted, true);
    const at = (step) => api.stateAt(data, step).files[index];
    assert.equal(at(0).loc, 40, 'before any write: the measured size, not twice it');
    assert.equal(at(0).height, data.files[index].h, 'and the building stands at its analysed height');
    assert.equal(at(1).loc, 50, 'the edit adds its own lines');
    assert.equal(at(2).loc, 0, 'the delete leaves nothing');
    assert.equal(at(2).deleted, true);

    // Deleted then written again: the new file has the new content's size.
    const file = (i, extra) => ({ index: i, path: `f${i}.ts`, loc: 25, x: i, z: 0, w: 0.1, d: 0.1, h: 0.1, existed: true, ...extra });
    const again = api.normalizeDataset({
        files: [file(0, { delta: { codeLines: -15, complexity: 0 } })],
        steps: [
            { seq: 0, kind: 'write', files: [0], deleted: [0] },
            { seq: 1, kind: 'write', files: [0], created: [0], added: 25, removed: 0 },
        ],
    });
    assert.equal(api.stateAt(again, -1).files[0].loc, 40);
    assert.equal(api.stateAt(again, 0).files[0].deleted, true);
    assert.equal(api.stateAt(again, 1).files[0].loc, 25, 'recreated with 25 lines, not an interpolation');
});

test('a file that was only looked for, or whose creation was refused, is not there before it is written (#1409)', () => {
    const at = (kind, i, extra) => ({ type: 'step', at: i, id: `s${i}`, kind, locations: [{ path: 'src/new.ts' }], ...extra });
    const created = { created: ['src/new.ts'], added: 5, removed: 0 };
    for (const first of [at('read', 1, { status: 'failed' }), at('write', 1, { ...created, status: 'failed' }), at('wait', 1, {})]) {
        const events = [{ type: 'turn-start', at: 0, prompt: 'x' }, first, at('write', 2, { ...created, status: 'done' })];
        const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'src/a.ts', loc: 9 }], revision: 1 });
        const file = dataset.files.find((entry) => entry.path === 'src/new.ts');
        assert.equal(file.existed, false, first.kind);
        const api = runtime();
        const data = api.normalizeDataset(dataset);
        const visible = [-1, 0, 1].map((step) => api.stateAt(data, step).files[file.index].visible);
        assert.deepEqual(visible, [false, false, true], first.kind);
    }
});

test('a moved file arrives with its lines, keeps them through later edits and a second move (#1409)', () => {
    const step = (i, extra) => ({ type: 'step', at: i, id: `s${i}`, kind: 'write', status: 'done', ...extra });
    const move = (i, from, to) => step(i, { locations: [{ path: from }, { path: to }], created: [to], deleted: [from], moved: [[from, to]] });
    const linesOf = (steps, currentMetrics, path) => {
        const events = [{ type: 'turn-start', at: 0, prompt: 'x' }, ...steps];
        const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'a.ts', loc: 400 }, { path: 'k.ts', loc: 9 }], currentMetrics, revision: 1 });
        const api = runtime();
        const data = api.normalizeDataset(dataset);
        const index = data.files.findIndex((file) => file.path === path);
        return steps.map((_, at) => api.stateAt(data, at).files[index].loc);
    };
    const edit = (i, path, extra) => step(i, { locations: [{ path }], ...extra });
    const measured = (path, loc) => [{ path, loc }, { path: 'k.ts', loc: 9 }];
    assert.deepEqual(linesOf([move(1, 'a.ts', 'b.ts'), edit(2, 'b.ts', { added: 10, removed: 0 })], measured('b.ts', 410), 'b.ts'), [400, 410]);
    assert.deepEqual(linesOf([move(1, 'a.ts', 'b.ts'), edit(2, 'b.ts'), edit(3, 'b.ts')], measured('b.ts', 420), 'b.ts'), [400, 410, 420], 'edits of unknown size');
    assert.deepEqual(linesOf([move(1, 'a.ts', 'b.ts'), move(2, 'b.ts', 'c.ts')], measured('c.ts', 400), 'c.ts'), [0, 400]);
    assert.deepEqual(linesOf([move(1, 'a.ts', 'b.ts'), step(2, { locations: [{ path: 'b.ts' }], deleted: ['b.ts'] })], measured('k.ts', 9).slice(1), 'b.ts'), [400, 0]);
    assert.deepEqual(linesOf([move(1, 'a.ts', 'b.ts'), move(2, 'b.ts', 'a.ts')], measured('a.ts', 400), 'a.ts').at(-1), 400, 'there and back');
});

test('waiting for a permission touches no building (#1409)', () => {
    const api = runtime();
    const data = api.normalizeDataset({
        files: [{ index: 0, path: 'a.ts', loc: 9, x: 0, z: 0, w: 0.1, d: 0.1, h: 0.1, existed: true }],
        steps: [{ seq: 0, kind: 'wait', files: [0] }, { seq: 1, kind: 'read', files: [0], turn: 1 }],
    });
    assert.equal(api.stateAt(data, 0).footprint, 0);
    assert.deepEqual([...api.stateAt(data, 1).files[0].turns], [1]);
});

test('many turns: the rings stay on their building and the names under the strip do not run into each other (#1409)', () => {
    const api = runtime();
    assert.equal(api.ringSpacing(0.16, 3), 0.017, 'a few turns look as always');
    assert.ok(api.ringSpacing(0.16, 60) * 60 <= 0.171);
    const turns = (count) => Array.from({ length: count }, (_, i) => ({ label: `T${i + 1}`, start: i, end: i }));
    assert.ok(api.turnsWithName(turns(20), 20).every(Boolean));
    for (const count of [60, 300]) {
        const named = api.turnsWithName(turns(count), count).map((has, i) => (has ? i : -1)).filter((i) => i >= 0);
        assert.ok(named.length > 10 && named.every((at, i) => i === 0 || (at - named[i - 1]) * 4.4 / count > 0.09), `${count} turns`);
    }
});

// ---- what a shell line only says next to the files of the project (#1412) -------

/** The steps of shell lines over a small project: which files each one created, deleted and moved, by path. */
function linesOver(base, ...commands) {
    return linesIn(ROOT, base, ...commands);
}

/** The same with the analysed folder inside the one the commands run in. */
function linesIn(root, base, ...commands) {
    const line = (obj) => JSON.stringify({ sessionId: 'x', cwd: ROOT, timestamp: '2026-12-02T10:00:00.000Z', ...obj });
    const { events } = parseClaudeCodeTranscript([
        line({ type: 'user', message: { role: 'user', content: 'Tidy up' } }),
        ...commands.flatMap((command, i) => [
            line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command } }] } }),
            line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: '' }] } }),
        ]),
    ].join('\n'));
    const { dataset } = buildAgentFlowDataset({ root, session, events, baseMetrics: base.map((path) => ({ path, loc: 10 })), revision: 1 });
    const name = (index) => dataset.files[index].path;
    return dataset.steps.map((step) => ({
        kind: step.kind, created: (step.created ?? []).map(name).sort(), deleted: (step.deleted ?? []).map(name).sort(),
        moves: (step.moves ?? []).map((pair) => pair.map(name).join(' > ')).sort(),
    }));
}

test('a folder or a file named without a dot or a slash goes away when it is of the project (#1412)', () => {
    const base = ['src/a.ts', 'src/u/b.ts', 'Makefile', 'keep.ts'];
    assert.deepEqual(linesOver(base, 'rm -rf src')[0], { kind: 'write', created: [], deleted: ['src/a.ts', 'src/u/b.ts'], moves: [] });
    assert.deepEqual(linesOver(base, 'git rm Makefile')[0].deleted, ['Makefile']);
    assert.deepEqual(linesOver(base, 'mv src source')[0], {
        kind: 'write', created: ['source/a.ts', 'source/u/b.ts'], deleted: ['src/a.ts', 'src/u/b.ts'], moves: ['src/a.ts > source/a.ts', 'src/u/b.ts > source/u/b.ts'],
    });
    assert.deepEqual(linesOver(base, 'rm -rf build && npm run build')[0].kind, 'execute', 'nothing of the project');
    assert.deepEqual(linesOver(base, 'rm -rf src && git checkout -- src')[0].deleted, [], 'gone and back in one line');
});

test('only what a line moves is a move (#1412)', () => {
    const base = ['a.ts', 'b.ts', 'tmp.py'];
    assert.deepEqual(linesOver(base, 'cp a.ts n.ts && rm tmp.py')[0], { kind: 'write', created: ['n.ts'], deleted: ['tmp.py'], moves: [] });
    assert.deepEqual(linesOver(base, 'mv a.ts c.ts && mv b.ts d.ts')[0].moves, ['a.ts > c.ts', 'b.ts > d.ts']);
    assert.deepEqual(linesOver(base, 'mv a.ts t.ts && mv t.ts c.ts')[0].moves, ['a.ts > c.ts'], 'through another name');
    assert.deepEqual(linesOver(base, 'touch n.ts && mv n.ts m.ts && rm a.ts')[0].moves, [], 'made by the line itself');
    const patch = parseApplyPatch('*** Begin Patch\n*** Delete File: old.ts\n*** Add File: new.ts\n+x\n*** End Patch');
    assert.deepEqual(patch.moved, []);
});

test('git checkout and git restore bring back what the session removed (#1412)', () => {
    const base = ['src/a.ts', 'src/b.ts', 'c.ts'];
    assert.deepEqual(linesOver(base, 'rm src/a.ts', 'git checkout -- src/a.ts')[1], { kind: 'write', created: ['src/a.ts'], deleted: [], moves: [] });
    assert.deepEqual(linesOver(base, 'rm -rf src', 'git restore .')[1].created, ['src/a.ts', 'src/b.ts']);
    assert.deepEqual(linesOver(base, 'cd src && rm a.ts', 'cd src && git checkout .')[1].created, ['src/a.ts']);
    assert.deepEqual(linesOver(base, 'git rm src/a.ts', 'git checkout -- src')[1].created, [], 'Git was told');
    assert.deepEqual(linesOver(base, 'rm c.ts', 'git commit -am x', 'git checkout .')[2].created, []);
    assert.deepEqual(linesOver(base, 'git checkout main')[0].kind, 'execute');
    assert.deepEqual(linesOver(base, 'touch n.ts', 'rm n.ts', 'git checkout .')[2].created, [], 'never in Git');
});

test('a line is followed command by command on the files there are (#1412)', () => {
    const base = ['src/a.ts', 'src/b.ts', 'lib/x.ts', 'lib/y.ts', 'docs/m.md'];
    const of = (...commands) => linesOver(base, ...commands).at(-1);
    assert.deepEqual(of('rm -rf docs && mkdir docs && cat > docs/m.md').deleted, [], 'written again');
    assert.deepEqual(of('rm -rf lib && mv src lib').moves, ['src/a.ts > lib/a.ts', 'src/b.ts > lib/b.ts'], 'not into a folder that is gone');
    assert.deepEqual(of('mv lib bak && mv src lib').moves, ['lib/x.ts > bak/x.ts', 'lib/y.ts > bak/y.ts', 'src/a.ts > lib/a.ts', 'src/b.ts > lib/b.ts']);
    assert.deepEqual(of('mv src lib').created, ['lib/src/a.ts', 'lib/src/b.ts'], 'into the one that stands');
    assert.deepEqual(of('git mv src src2 && git mv src2 Src').moves, ['src/a.ts > Src/a.ts', 'src/b.ts > Src/b.ts']);
    assert.deepEqual(of('git mv lib core && touch core/z.ts').created, ['core/x.ts', 'core/y.ts', 'core/z.ts']);
    assert.deepEqual(of('mv -t lib src/a.ts'), { kind: 'write', created: ['lib/a.ts'], deleted: ['src/a.ts'], moves: ['src/a.ts > lib/a.ts'] });
    assert.deepEqual(of('mv lib /tmp/lib').deleted, ['lib/x.ts', 'lib/y.ts']);
    assert.deepEqual(of('mv lib /tmp/lib', 'mv /tmp/lib lib').created, ['lib/x.ts', 'lib/y.ts'], 'away and back');
    assert.deepEqual(of('Rename-Item src\\a.ts c.ts').moves, ['src/a.ts > src/c.ts']);
    assert.deepEqual(of('rmdir -Recurse -Force src').deleted, ['src/a.ts', 'src/b.ts']);
    assert.deepEqual(of('rmdir src').deleted, [], 'it refuses a folder with files');
    assert.deepEqual(linesOver(['Makefile', 'src/a.ts'], 'mv Makefile GNUmakefile')[0].moves, ['Makefile > GNUmakefile']);
    assert.deepEqual(linesOver(['src/old/index.ts', 'src/old/b.ts'], 'rm src/old/index.ts && mv src/old src/core')[0],
        { kind: 'write', created: ['src/core/b.ts'], deleted: ['src/old/b.ts', 'src/old/index.ts'], moves: ['src/old/b.ts > src/core/b.ts'] });
});

test('what a line does wherever it runs, with patterns and when it fails (#1412)', () => {
    const base = ['src/a.ts', 'src/b.ts', 'src/ui/c.ts', 'lib/x.ts'];
    const of = (...commands) => linesOver(base, ...commands).at(-1);
    assert.deepEqual(of('cd src && mv a.ts ..').moves, ['src/a.ts > a.ts']);
    assert.deepEqual(of('cd src && rm -rf ui && git checkout -- ..').deleted, []);
    assert.deepEqual(of('mv src/a.ts ..'), { kind: 'write', created: [], deleted: ['src/a.ts'], moves: [] }, 'out of the project');
    assert.deepEqual(of('rm src/*.ts').deleted, ['src/a.ts', 'src/b.ts']);
    assert.deepEqual(of('mkdir -p core && mv src/* core').moves, ['src/a.ts > core/a.ts', 'src/b.ts > core/b.ts', 'src/ui/c.ts > core/ui/c.ts']);
    assert.equal(of('rm -rf dist/*').kind, 'execute');
    assert.deepEqual(of('rm -rf lib && mv src/ui lib/').moves, ['src/ui/c.ts > lib/c.ts']);
    assert.deepEqual(of('mkdir -p core && cp -r src/. core/').created, ['core/a.ts', 'core/b.ts', 'core/ui/c.ts']);
    assert.deepEqual(of('mkdir -p pkg/ui && mv lib pkg').moves, ['lib/x.ts > pkg/lib/x.ts']);
    assert.deepEqual(of('cp lib/x.ts src/b.ts && rm src/b.ts').deleted, ['src/b.ts']);
    const failed = (command) => buildAgentFlowDataset({
        root: ROOT, session, baseMetrics: base.map((path) => ({ path, loc: 10 })), revision: 1,
        events: [{ type: 'turn-start', at: 0, prompt: 'x' }, { type: 'step', at: 1, id: 'f', kind: 'write', status: 'failed', command }],
    }).dataset.steps[0];
    assert.equal(failed('npm test && git mv src core').deleted, undefined, 'the tests failed: nothing moved');
    assert.equal(failed('cd . && rm -rf src && npm test').deleted.length, 3, 'removed before they failed');
});

test('a folder that was removed and made again before the analysis stands (#1412)', () => {
    const events = [{ type: 'turn-start', at: 0, prompt: 'x' }, { type: 'step', at: 1, id: 'g', kind: 'write', status: 'done', command: 'rm -rf src && npm run gen' }];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'src/a.ts', loc: 9 }], baseMeasuredAt: 5, revision: 1 });
    assert.deepEqual([dataset.files[0].deleted, dataset.metrics.delta], [false, null]);
});

test('the real path of a root behind a link is the root for a command too (#1412)', () => {
    const events = [{ type: 'turn-start', at: 0, prompt: 'x' }, { type: 'step', at: 1, id: 'm', kind: 'write', status: 'done', command: 'mv src/ui .', cwd: '/real/demo' }];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, realRoot: '/real/demo', session, events, baseMetrics: [{ path: 'src/ui/a.ts', loc: 9 }], revision: 1 });
    assert.deepEqual(dataset.steps[0].moves.map((pair) => pair.map((i) => dataset.files[i].path)), [['src/ui/a.ts', 'ui/a.ts']]);
});

test('git restores what it knows, wherever the command runs (#1412)', () => {
    const base = ['src/a.ts', 'src/b.ts', 'lib/x.ts'];
    const of = (...commands) => linesOver(base, ...commands).at(-1).created;
    assert.deepEqual(of('git rm src/a.ts', 'git checkout HEAD -- .'), ['src/a.ts']);
    assert.deepEqual(of('git rm src/a.ts', 'git restore --staged --worktree .'), ['src/a.ts']);
    assert.deepEqual(of('rm src/a.ts', 'git restore --staged .'), [], 'only what Git was told');
    assert.deepEqual(of('rm src/a.ts', 'git add lib/x.ts', 'git restore .'), ['src/a.ts'], 'Git was told of another file');
    assert.deepEqual(of('rm src/a.ts', 'git add -A', 'git restore .'), []);
    assert.deepEqual(of('git rm src/a.ts', 'git restore --staged src/a.ts && git restore src/a.ts'), ['src/a.ts'], 'as git status says');
    assert.deepEqual(of('git rm src/a.ts', 'git reset HEAD src/a.ts && git checkout -- src/a.ts'), ['src/a.ts']);
    assert.deepEqual(of('rm src/a.ts', 'git add -A && git commit -m x', 'git checkout HEAD -- .'), [], 'the commit has it no more');
    assert.deepEqual(of('rm src/a.ts', 'git commit -am x', 'git checkout HEAD~1 -- src/a.ts'), ['src/a.ts']);
    assert.deepEqual(of('touch src/n.ts', 'git add . && git commit -m x', 'rm src/n.ts', 'git checkout .'), ['src/n.ts']);
    assert.deepEqual(linesIn(`${ROOT}/app`, ['src/a.ts'], 'rm app/src/a.ts', 'git restore .').at(-1).created, ['src/a.ts'], 'the analysis is of a subfolder');
});

test('a line of any length is read in a moment (#1412)', () => {
    const base = Array.from({ length: 5000 }, (_, i) => `src/f${i}.ts`);
    const started = Date.now();
    linesOver(base, `echo ${'git x '.repeat(30000)}`, `rm -rf ${Array.from({ length: 5000 }, (_, i) => `w${i}`).join(' ')}`);
    assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
});

test('an exit code 1 is "nothing found" only when the grep gave it (#1412)', () => {
    const { foundNothing } = out('shellCommandClassifier.js');
    for (const line of ['grep foo a.ts', 'cd src && grep foo a.ts', 'cat a.ts | grep foo', 'grep a x.ts; grep b y.ts']) { assert.equal(foundNothing(line, 1), true, line); }
    for (const line of ['npm run build && grep foo a.log', 'grep foo a.ts | npx tsc', 'npm test']) { assert.equal(foundNothing(line, 1), false, line); }
    assert.equal(foundNothing('grep foo a.ts', 2), false);
});

test('a file in the root folder is of the analysis, one that only the session names is not (#1419)', () => {
    const events = [{ type: 'turn-start', at: 0, prompt: 'x' }, { type: 'step', at: 1, id: 'w', kind: 'write', status: 'done', locations: [{ path: 'new.md' }], created: ['new.md'] }];
    const { dataset } = buildAgentFlowDataset({ root: ROOT, session, events, baseMetrics: [{ path: 'main.py', loc: 9 }, { path: 'src/a.py', loc: 9 }], revision: 1 });
    const api = runtime();
    const data = api.normalizeDataset(dataset);
    assert.deepEqual(data.files.map((file) => [file.path, api.isOutsideFile(file, data.districts)]), [['main.py', false], ['src/a.py', false], ['new.md', true]]);
});

test('moving a file changes no line of the session (#1412)', () => {
    const step = (id, more) => ({ type: 'step', id, status: 'done', ...more });
    const move = (id, at, from, to) => step(id, { at, kind: 'write', command: `mv ${from} ${to}`, locations: [{ path: from }, { path: to }], created: [to], deleted: [from] });
    const events = [
        { type: 'turn-start', at: 0, prompt: 'x' }, move('a', 1, 'src/a.ts', 'src/c.ts'),
        step('b', { at: 2, kind: 'write', locations: [{ path: 'src/c.ts' }], added: 30, removed: 0 }), move('c', 3, 'src/c.ts', 'src/d.ts'),
    ];
    const lines = (some, currentMetrics) => buildAgentFlowDataset({ root: ROOT, session, events: some, baseMetrics: [{ path: 'src/a.ts', loc: 100 }], currentMetrics, revision: 1 }).dataset.metrics.delta.codeLines;
    assert.equal(lines(events.slice(0, 2)), 0);
    assert.equal(lines(events), 30);
    assert.equal(lines(events, [{ path: 'src/d.ts', loc: 130 }]), 30, 'measured again');
    const gone = step('d', { at: 4, kind: 'write', command: 'rm src/d.ts', locations: [{ path: 'src/d.ts' }], deleted: ['src/d.ts'] });
    assert.equal(lines([...events, gone]), -100, 'moved and then removed');
});
