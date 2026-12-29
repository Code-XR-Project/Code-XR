'use strict';

/** When the table warns, and in what words (docs/agent-flow/table-alert.md, #1130). */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));

const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
sandbox.window = sandbox;
installCommonRuntime(sandbox);
vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
const api = sandbox.CodeXRAgentFlowRuntime.__testing;

/** One turn; the entity is what the server says of the session. */
function words(steps, tests, entity, at = steps.length - 1) {
    const dataset = api.normalizeDataset({
        files: [{ path: 'a.ts', loc: 10 }], session: { live: true, agent: 'Claude Code' },
        steps: steps.map((step, seq) => ({ seq, turn: 0, title: step.kind, files: [], ...step })),
        turns: [{ index: 0, prompt: 'Go', summary: { files: [], tests } }],
    });
    const timeline = api.buildTimeline(dataset);
    return api.tableAlertText(dataset, timeline, entity, timeline.steps[at]);
}

const read = [{ kind: 'read' }];

test('a live session that waits for the person is told, with what it waits for', () => {
    const say = (entity) => words(read, [], entity);
    assert.equal(say({ live: true, waiting: 'permission' }), 'Claude Code is waiting for your permission');
    assert.equal(say({ live: true, waiting: 'answer' }), 'Claude Code is waiting for your answer');
    assert.equal(say({ live: true, waiting: 'person' }), 'Claude Code is waiting for you');
    assert.equal(say({ live: true, waiting: '' }), '');
    assert.equal(say({ live: false, waiting: 'permission' }), '', 'a session that is over waits for nobody');
    assert.equal(say(null), '');
});

test('a chat of the IDE says it with a step that is still running, wherever the playhead is', () => {
    const steps = [{ kind: 'read' }, { kind: 'wait', status: 'running' }];
    assert.equal(words(steps, [], { live: true, waiting: '' }, 0), 'Claude Code is waiting for your permission');
    assert.equal(words([steps[0], { kind: 'wait', status: 'done' }], [], { live: true, waiting: '' }, 0), '');
});

test('a failed test warns while the playhead is on it, also in a replay, and a person who is waited for comes first', () => {
    const steps = [{ kind: 'execute', status: 'failed' }, { kind: 'execute', status: 'done' }, { kind: 'execute', status: 'failed' }];
    const tests = [{ seq: 0, command: 'npm test', result: 'fail' }, { seq: 1, command: 'npm test', result: 'pass' }];
    assert.deepEqual([0, 1, 2].map((at) => words(steps, tests, null, at)), ['A test failed', '', ''], 'the third is a command, not a test');
    assert.equal(words(steps, tests, { live: true, waiting: 'answer' }, 0), 'Claude Code is waiting for your answer');
});
