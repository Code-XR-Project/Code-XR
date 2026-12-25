'use strict';

/**
 * Agent Flow core with the sessions people really have (holiday audit of
 * December 2026, docs/audit/2026-12-holidays/agent-flow.md): projects over the
 * file budget, calls that never ran, long shell lines, interrupted turns.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', 'agent-flow', ...parts));

const { buildAgentFlowDataset } = out('agentFlowBuilder.js');

const ROOT = '/work/demo';
const session = (extra = {}) => ({ id: 's', source: 'fixture', agent: 'Test', label: 'Test', startedAt: 0, updatedAt: 0, live: false, ...extra });
const metric = (file, loc = 10) => ({ path: file, loc, functions: 1, complexity: 1, language: 'TypeScript' });
const build = (events, base, layout) => buildAgentFlowDataset({ session: session(), root: ROOT, events, baseMetrics: base, layout });
const step = (id, at, kind, file, extra = {}) => ({ type: 'step', id: String(id), at, kind, status: 'done', locations: file ? [{ path: file }] : [], ...extra });

// ---- the city stays put ------------------------------------------------------

/** Path -> its index and place, for every file of the first dataset. */
function moved(before, after) {
    const place = (file) => [file.index, file.x, file.z, file.w, file.d].join(' ');
    const now = new Map(after.files.map((file) => [file.path, place(file)]));
    return before.files.filter((file) => now.get(file.path) !== place(file)).map((file) => file.path);
}

test('a project over the file budget keeps its city while the session goes on', () => {
    const base = Array.from({ length: 2000 }, (_, i) => metric(`src/d${i % 40}/f${i}.ts`, 2000 - i));
    const events = [step(1, 1, 'read', 'src/d0/f0.ts')];
    const first = build(events, base);
    // A small file the first city had no room for: it goes beside it.
    events.push(step(2, 2, 'write', 'src/d39/f1999.ts'));
    const second = build(events, base, first.layout);
    assert.deepEqual(moved(first.dataset, second.dataset), []);
    assert.ok(second.dataset.files.some((file) => file.path === 'src/d39/f1999.ts'), 'the touched file is drawn');
});

test('files that arrive beside the city do not move those already there', () => {
    const base = [metric('src/a.ts'), metric('src/b.ts')];
    const events = [];
    let previous = null;
    let layout;
    for (let i = 0; i < 24; i += 1) {
        // Each one is older than the last: a sub-agent's file read late.
        events.push(step(i, 100 - i, 'read', `notes/n${i}.md`));
        const result = build(events, base, layout);
        if (previous) { assert.deepEqual(moved(previous, result.dataset), [], `arrival ${i}`); }
        previous = result.dataset;
        layout = result.layout;
    }
});
