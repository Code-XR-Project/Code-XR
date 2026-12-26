'use strict';

/**
 * The Agent Flow Director camera (#620, docs/agent-flow/director.md): the
 * pure shot planner (step -> shot, minimum hold, hysteresis, interrupts, the
 * idle wide shot) and the pose math. The scene-level checks (the camera moves
 * towards the action, stops on manual input, never runs in VR) are the
 * director section of the Agent Flow harness.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..', '..');
const { readAssembledRuntime, installCommonRuntime } = require(path.join(projectRoot, 'test', 'helpers', 'runtimeAssembly.cjs'));
const sample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'sample-dataset.json'));
const mcpSample = require(path.join(projectRoot, 'test', 'manual', 'agent-flow', 'mcp-dataset.json'));

function runtime() {
    const sandbox = { console, Date, Math, JSON, setTimeout() { return 1; }, clearTimeout() {} };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    vm.runInNewContext(readAssembledRuntime('agent-flow', 'agentFlowRuntime.js'), sandbox, { filename: 'agentFlowRuntime.js' });
    return sandbox.CodeXRAgentFlowRuntime.__testing;
}

const t = runtime();
const clone = (value) => JSON.parse(JSON.stringify(value));

function shotsOf(raw) {
    const data = t.normalizeDataset(clone(raw));
    const timeline = t.buildTimeline(data);
    return { data, timeline, shot: (i) => t.directorShotForStep(timeline, i, data.files, data.mcpServers) };
}

const fake = (key, priority = 1, kind = 'follow') => ({ key, kind, priority, label: key, subject: { type: 'worker', index: 0 } });

// ---- step -> shot -----------------------------------------------------------

test('every kind of step gets the shot that shows its action', () => {
    const { timeline, shot } = shotsOf(sample);
    const at = (predicate) => timeline.steps.findIndex(predicate);
    assert.equal(shot(-1).kind, 'establishing', 'before the first step: the wide shot');
    assert.equal(shot(-1).key, 'city');

    const delegate = at((s) => s.spawns !== null);
    assert.equal(shot(delegate).kind, 'hangar');
    assert.match(shot(delegate).label, /^Hangar → main agent sends /);

    const subLane = timeline.actors.find((lane) => lane.kind !== 'main');
    assert.equal(shot(subLane.firstIndex).kind, 'hangar', 'a sub-agent taking off is a hangar shot');
    assert.match(shot(subLane.firstIndex).label, /takes off/);

    const read = at((s, i) => s.kind === 'read' && s.actor === 0 && i > 5);
    assert.equal(shot(read).kind, 'follow');
    assert.equal(shot(read).key, 'worker:0');
    assert.match(shot(read).label, /^Following main agent → reading \S+$/);

    const write = at((s) => s.kind === 'write');
    assert.equal(shot(write).kind, 'closeup');
    assert.equal(shot(write).key, 'building:' + timeline.steps[write].files[0]);
    assert.match(shot(write).label, /^Close-up → main agent (writing|creating) \S+$/);

    const failed = at((s) => s.kind === 'execute' && s.failed);
    assert.equal(shot(failed).kind, 'tower');
    assert.equal(shot(failed).priority, 3, 'a failed run is urgent');
    assert.match(shot(failed).label, /\(failed\)$/);
    const passed = at((s) => s.kind === 'execute' && !s.failed);
    assert.equal(shot(passed).priority, 1);
});

test('an MCP call tilts up to its planet; a deleted file gets its demolition', () => {
    const { timeline, shot, data } = shotsOf(mcpSample);
    const call = timeline.steps.findIndex((s) => s.kind === 'mcp' && s.mcp !== null);
    const s = shot(call);
    assert.equal(s.kind, 'planet');
    assert.equal(s.key, 'planet:' + timeline.steps[call].mcp);
    assert.equal(s.priority, 3);
    assert.ok(s.label.includes(data.mcpServers[timeline.steps[call].mcp].label));

    const raw = clone(sample);
    const victim = raw.files.findIndex((f) => /\.js$/.test(f.path));
    raw.steps.push({ seq: raw.steps.length, kind: 'write', tool: 'Bash', title: 'rm', files: [victim], deleted: [victim], turn: 2 });
    const demo = shotsOf(raw);
    const last = demo.timeline.count - 1;
    if (demo.timeline.steps[last].deletes.length) {
        assert.equal(demo.shot(last).kind, 'demolition');
        assert.equal(demo.shot(last).priority, 3);
        assert.match(demo.shot(last).label, /^Demolition →/);
    }
});

// ---- the planner: hold, hysteresis, interrupts, idle --------------------------

test('the planner opens on the wide shot and holds it', () => {
    const planner = t.createDirectorPlanner();
    let decision = planner.update(0);
    assert.equal(decision.shot.kind, 'establishing');
    assert.equal(decision.changed, true);
    planner.observe(100, fake('worker:0'));
    assert.equal(planner.update(1000).changed, false, 'the opening shot is held');
    decision = planner.update(t.DIRECTOR.establishMs + 1);
    assert.equal(decision.changed, true);
    assert.equal(decision.shot.key, 'worker:0');
});

test('a shot is held its minimum time, then cuts to the latest wanted shot', () => {
    const planner = t.createDirectorPlanner({ establishMs: 0 });
    planner.update(0);
    planner.observe(0, fake('worker:0'));
    assert.equal(planner.update(t.DIRECTOR.confirmMs).shot.key, 'worker:0');
    const start = t.DIRECTOR.confirmMs;
    // Many steps while the shot is held: no cut before holdMs.
    for (let ms = 0; ms < t.DIRECTOR.holdMs - 50; ms += 200) {
        planner.observe(start + ms, fake('building:' + (ms % 3)));
        assert.equal(planner.update(start + ms).changed, false, `no cut at ${ms} ms`);
    }
    planner.observe(start + t.DIRECTOR.holdMs, fake('building:7'));
    // Just observed: not confirmed yet.
    assert.equal(planner.update(start + t.DIRECTOR.holdMs + 10).changed, false);
    const decision = planner.update(start + t.DIRECTOR.holdMs + t.DIRECTOR.confirmMs + 10);
    assert.equal(decision.changed, true);
    assert.equal(decision.shot.key, 'building:7');
});

test('hysteresis: A, B, A stays on A; the same subject only relabels', () => {
    const planner = t.createDirectorPlanner({ establishMs: 0 });
    planner.update(0);
    planner.observe(0, fake('worker:0'));
    planner.update(1000);
    const cuts = planner.snapshot().cuts;
    planner.observe(5000, fake('building:2'));
    planner.observe(5100, { ...fake('worker:0'), label: 'Following main agent → reading b.ts' });
    const decision = planner.update(9000);
    assert.equal(decision.changed, false, 'the blip to B never cut');
    assert.equal(decision.shot.label, 'Following main agent → reading b.ts', 'the caption follows the step');
    assert.equal(planner.snapshot().cuts, cuts);
});

test('an urgent shot interrupts after the short hold; a less important one waits its turn', () => {
    const planner = t.createDirectorPlanner({ establishMs: 0 });
    planner.update(0);
    planner.observe(0, fake('worker:0'));
    planner.update(t.DIRECTOR.confirmMs);
    const since = t.DIRECTOR.confirmMs;
    planner.observe(since + 200, fake('planet:1', 3, 'planet'));
    assert.equal(planner.update(since + 300).changed, false, 'not before interruptMs');
    // A routine step right after does not push the urgent shot out of the queue.
    planner.observe(since + 400, fake('worker:1', 1));
    const decision = planner.update(since + t.DIRECTOR.interruptMs + 1);
    assert.equal(decision.changed, true);
    assert.equal(decision.shot.key, 'planet:1');
});

test('nothing new for a while: back to the wide shot', () => {
    const planner = t.createDirectorPlanner({ establishMs: 0 });
    planner.update(0);
    planner.observe(0, fake('worker:0'));
    planner.update(t.DIRECTOR.confirmMs);
    assert.equal(planner.update(t.DIRECTOR.idleMs - 10).shot.key, 'worker:0');
    const decision = planner.update(t.DIRECTOR.idleMs + 10);
    assert.equal(decision.changed, true);
    assert.equal(decision.shot.kind, 'establishing');
    assert.equal(decision.shot.reason, 'idle');
});

test('a fast replay never cuts more often than the hold allows', () => {
    const { timeline, shot } = shotsOf(sample);
    const planner = t.createDirectorPlanner();
    let lastCut = 0;
    let gaps = [];
    planner.update(0);
    // 4x with realTime off: one step every 225 ms, frames every 16 ms.
    for (let ms = 0, i = 0; ms < 40000; ms += 16) {
        if (ms >= (i + 1) * 225 && i < timeline.count - 1) { i += 1; planner.observe(ms, shot(i)); }
        if (planner.update(ms).changed) { gaps.push(ms - lastCut); lastCut = ms; }
    }
    gaps = gaps.slice(1);
    assert.ok(gaps.length >= 2, 'it does cut');
    for (const gap of gaps) {
        assert.ok(gap >= t.DIRECTOR.interruptMs, `a cut ${gap} ms after the previous one`);
    }
});

// ---- poses -------------------------------------------------------------------

test('poses look at their subject from the viewer side, never below the table', () => {
    const out = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 };
    for (const kind of ['establishing', 'follow', 'closeup', 'demolition', 'hangar', 'tower']) {
        t.directorPose(kind, 0.8, 0.3, -0.2, 0, out);
        assert.ok(out.pz > -0.2, `${kind}: the camera is in front of its subject`);
        assert.ok(out.py >= 0.25, `${kind}: above the table`);
        assert.equal(out.tx, 0.8);
    }
    t.directorPose('planet', 0.5, 1.4, -1.6, 0, out);
    assert.ok(out.py < 1.4 && out.pz > 1, 'the planet shot looks up from the front of the city');
    // Wide shot drift swings around the centre at the same distance.
    const a = { ...t.directorPose('establishing', 0, 0.2, 0, 0, { ...out }) };
    const b = { ...t.directorPose('establishing', 0, 0.2, 0, 0.3, { ...out }) };
    assert.ok(Math.abs(Math.hypot(a.px, a.pz) - Math.hypot(b.px, b.pz)) < 1e-9);
    assert.notEqual(a.px, b.px);
});

test('easing and flight times are bounded', () => {
    assert.equal(t.directorEase(0), 0);
    assert.equal(t.directorEase(1), 1);
    assert.equal(t.directorEase(0.5), 0.5);
    assert.ok(t.directorEase(0.25) < 0.25 && t.directorEase(0.75) > 0.75);
    assert.equal(t.directorFlightMs(0), 900);
    assert.equal(t.directorFlightMs(100), 2400);
});

test('the director is off by default and reports through getState', () => {
    const snap = t.directorSnapshot();
    assert.equal(snap.enabled, false);
    assert.equal(snap.shot, null);
});

test('a moved file is told as moved, not deleted (#1409)', () => {
    const files = [{ path: 'src/a.ts' }, { path: 'src/core.ts' }, { path: 'lib/a.ts' }];
    const label = (to) => t.directorShotForStep({ steps: [{ index: 0, kind: 'write', actor: 0, files: [0, to], deletes: [0], creates: [to], moves: [[0, to]] }], actors: [] }, 0, files, []).label;
    assert.match(label(1), /^Move → .* moves a\.ts to core\.ts$/);
    assert.match(label(2), /^Move → .* moves a\.ts to lib\/$/);
});
