const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAutomation, parseTrigger, readStoredAutomation, readStoredRun, appendRun, describeTrigger, MAX_RUNS, AutomationValidationError } = require('../../out/core/automations/automations.js');
const { nextIntervalRun, nextDailyRun, nextScheduledRun } = require('../../out/core/automations/automationSchedule.js');
const { classifyHeadChange, firesCommitTriggers, commitLabel } = require('../../out/core/automations/commitTrigger.js');
const { evaluateMetricTrigger, newCycles, countLines, measurementNeeds } = require('../../out/core/automations/metricTrigger.js');
const { fillPromptTemplate, promptValues, placeholdersIn } = require('../../out/core/automations/promptTemplate.js');
const { AutomationEngine, BUSY_DETAIL } = require('../../out/core/automations/automationEngine.js');

// #950 (M10): the trigger engine, schedule maths, commit rules, metric thresholds and templating shared by the IDE and this extension.

const MIN = 60_000;

function fakeClock(start) {
    let now = start;
    let timers = [];
    let seq = 0;
    return {
        now: () => now,
        setTimer(callback, ms) { const id = ++seq; timers.push({ id, at: now + ms, callback }); return id; },
        clearTimer(id) { timers = timers.filter((timer) => timer.id !== id); },
        advance(ms) {
            const end = now + ms;
            for (;;) {
                timers.sort((a, b) => a.at - b.at);
                const next = timers[0];
                if (!next || next.at > end) { break; }
                timers.shift();
                now = next.at;
                next.callback();
            }
            now = end;
        },
    };
}

function makeHost(overrides = {}) {
    let id = 0;
    const host = {
        blockedReason: null,
        runs: [],
        states: [],
        blocked: () => host.blockedReason,
        run: (request, onChat) => {
            host.runs.push(request);
            onChat(`chat-${host.runs.length}`);
            return overrides.run ? overrides.run(request) : Promise.resolve({ outcome: 'done' });
        },
        changed: (state) => host.states.push(state),
        newId: () => `id-${++id}`,
        ...('measure' in overrides ? { measure: overrides.measure } : {}),
    };
    return host;
}

const base = { id: 'a1', createdAt: new Date(Date.UTC(2026, 11, 12, 9, 0)).toISOString() };
function automation(trigger, extra = {}) {
    return parseAutomation({ name: 'Watch', trigger, agentRef: 'preset:claude-code', target: { kind: 'new-chat' }, prompt: 'Look at {files} for {metric} in {commit}: {functions}', ...extra }, base);
}

test('parseTrigger checks every kind and refuses bad input', () => {
    assert.deepEqual(parseTrigger({ kind: 'interval', every: '30', unit: 'minutes' }), { kind: 'interval', every: 30, unit: 'minutes' });
    assert.deepEqual(parseTrigger({ kind: 'daily', time: '07:45' }), { kind: 'daily', time: '07:45' });
    assert.deepEqual(parseTrigger({ kind: 'metric', metric: 'dependency-cycle', threshold: 'x' }), { kind: 'metric', metric: 'dependency-cycle', threshold: 0 });
    assert.throws(() => parseTrigger({ kind: 'interval', every: 2, unit: 'minutes' }), AutomationValidationError);
    assert.throws(() => parseTrigger({ kind: 'daily', time: '24:00' }), /HH:MM/);
    assert.throws(() => parseTrigger({ kind: 'metric', metric: 'complexity', threshold: 0 }), /threshold/);
    assert.throws(() => parseTrigger({ kind: 'cron' }), /Unknown trigger/);
    assert.equal(describeTrigger({ kind: 'interval', every: 1, unit: 'hours' }), 'Every 1 hour');
    assert.equal(describeTrigger({ kind: 'metric', metric: 'complexity', threshold: 10 }), 'Function cyclomatic complexity above 10');
});

test('stored automations and runs are read back defensively', () => {
    assert.equal(readStoredAutomation({ id: 'x', createdAt: 'nope', name: 'n' }), null);
    const stored = readStoredAutomation({ ...automation({ kind: 'commit' }), paused: true });
    assert.equal(stored.paused, true);
    assert.deepEqual(stored.target, { kind: 'new-chat' });
    const interrupted = readStoredRun({ id: 'r', automationId: 'a', startedAt: 't', reason: 'Run now', outcome: 'running' });
    assert.equal(interrupted.outcome, 'failed');
    assert.match(interrupted.detail, /closed/);
    assert.equal(readStoredRun({ id: 'r', automationId: 'a', startedAt: 't', reason: 'x', outcome: 'weird' }), null);
});

test('appendRun keeps 20 runs and folds repeated identical skips', () => {
    let log = [];
    for (let index = 0; index < 25; index++) {
        log = appendRun(log, { id: `r${index}`, automationId: 'a', startedAt: `t${index}`, reason: 'x', outcome: 'done' });
    }
    assert.equal(log.length, MAX_RUNS);
    assert.equal(log[0].id, 'r24');
    log = appendRun(log, { id: 's1', automationId: 'a', startedAt: 'u1', reason: 'x', outcome: 'skipped', detail: 'untrusted' });
    log = appendRun(log, { id: 's2', automationId: 'a', startedAt: 'u2', reason: 'x', outcome: 'skipped', detail: 'untrusted' });
    assert.equal(log[0].id, 's1');
    assert.equal(log[0].repeats, 2);
    assert.equal(log[0].startedAt, 'u2');
});

test('interval and daily schedule maths', () => {
    assert.equal(nextIntervalRun(0, 10, 3), 10);
    assert.equal(nextIntervalRun(0, 10, 10), 10);
    assert.equal(nextIntervalRun(0, 10, 35), 40, 'missed slots are not made up');
    const anchor = new Date(2026, 11, 12, 9, 0).getTime();
    assert.equal(nextDailyRun('08:30', anchor, anchor), new Date(2026, 11, 13, 8, 30).getTime());
    assert.equal(nextDailyRun('18:15', anchor, anchor), new Date(2026, 11, 12, 18, 15).getTime());
    assert.equal(nextDailyRun('09:00', anchor, anchor), new Date(2026, 11, 13, 9, 0).getTime(), 'fired today at 09:00: tomorrow next');
    assert.equal(nextScheduledRun({ kind: 'commit' }, 0, 0), null);
});

test('only a new commit on top of HEAD counts as a commit', () => {
    assert.equal(classifyHeadChange({ previous: 'a', current: 'a', currentParents: [] }), 'none');
    assert.equal(classifyHeadChange({ previous: null, current: 'a', currentParents: [] }), 'initial');
    assert.equal(classifyHeadChange({ previous: 'a', current: 'b', currentParents: ['a'] }), 'commit');
    assert.equal(classifyHeadChange({ previous: 'a', current: 'm', currentParents: ['a', 'f'] }), 'merge');
    assert.equal(classifyHeadChange({ previous: 'a', current: 'm', currentParents: ['f', 'a'] }), 'merge');
    assert.equal(classifyHeadChange({ previous: 'b', current: 'b2', currentParents: ['a'], previousParents: ['a'] }), 'amend');
    assert.equal(classifyHeadChange({ previous: 'b', current: 'z', currentParents: ['y'], previousParents: ['a'] }), 'switch');
    assert.equal(firesCommitTriggers('switch'), false);
    assert.equal(firesCommitTriggers('amend'), true);
    assert.equal(commitLabel('0123456789abcdef', 'Add parser\n\nbody'), '0123456 Add parser');
});

const fn = (name, complexity, lineStart = 1) => ({ name, lineStart, lineEnd: lineStart + 5, lineCount: 5, complexity, parameters: 1 });

test('a complexity threshold fires on a crossing only', () => {
    const trigger = { kind: 'metric', metric: 'complexity', threshold: 10 };
    const metrics = { files: [
        { path: 'src/a.ts', before: { lines: 10, functions: [fn('grow', 9), fn('already', 14, 20)] }, after: { lines: 20, functions: [fn('grow', 13), fn('already', 15, 20), fn('fresh', 12, 40)] } },
    ] };
    const finding = evaluateMetricTrigger(trigger, metrics);
    assert.deepEqual(finding.functions.map((entry) => [entry.name, entry.before, entry.after]), [['fresh', null, 12], ['grow', 9, 13]], 'worst rise first');
    assert.deepEqual(finding.files, ['src/a.ts']);
    assert.equal(evaluateMetricTrigger({ ...trigger, threshold: 20 }, metrics), null);
    assert.equal(evaluateMetricTrigger({ kind: 'commit' }, metrics), null);
});

test('a file-lines threshold and new dependency cycles', () => {
    const metrics = { files: [
        { path: 'big.py', before: { lines: 300, functions: null }, after: { lines: 420, functions: null } },
        { path: 'was-big.py', before: { lines: 500, functions: null }, after: { lines: 520, functions: null } },
        { path: 'gone.py', before: { lines: 900, functions: null }, after: null },
    ] };
    const finding = evaluateMetricTrigger({ kind: 'metric', metric: 'file-lines', threshold: 400 }, metrics);
    assert.deepEqual(finding.fileLines, [{ path: 'big.py', before: 300, after: 420 }]);
    const cycles = { files: [], cyclesBefore: [['a', 'b']], cyclesAfter: [['b', 'a'], ['c', 'd']] };
    const cycleFinding = evaluateMetricTrigger({ kind: 'metric', metric: 'dependency-cycle', threshold: 0 }, cycles);
    assert.deepEqual(cycleFinding.cycles, [['c', 'd']]);
    assert.equal(evaluateMetricTrigger({ kind: 'metric', metric: 'dependency-cycle', threshold: 0 }, { files: [], cyclesBefore: null, cyclesAfter: [['a', 'b']] }), null, 'no baseline, no finding');
    assert.deepEqual(newCycles([['a', 'b', 'c']], [['a', 'b']]), [], 'a shrunken cycle is not new');
    assert.deepEqual(newCycles([['a', 'b']], [['a', 'b', 'c']]), [['a', 'b', 'c']], 'a grown cycle is new');
    assert.equal(countLines(''), 0);
    assert.equal(countLines('a\nb\n'), 2);
    assert.equal(countLines('a\r\nb'), 2);
    assert.deepEqual(measurementNeeds([{ kind: 'metric', metric: 'file-lines', threshold: 1 }, { kind: 'commit' }]), { functions: false, lines: true, cycles: false });
});

test('prompt templates fill the four placeholders and leave other braces alone', () => {
    const finding = evaluateMetricTrigger({ kind: 'metric', metric: 'complexity', threshold: 10 }, { files: [{ path: 'src/a.ts', before: { lines: 1, functions: [fn('grow', 9)] }, after: { lines: 1, functions: [fn('grow', 13)] } }] });
    const text = fillPromptTemplate('{metric} in {commit}\n{files}\n{functions}\nkeep {other} and {}', promptValues({ commit: 'abc1234 Fix', finding }));
    assert.match(text, /^Function cyclomatic complexity above 10 in abc1234 Fix\n- `src\/a\.ts`\n- `grow\(\)` in `src\/a\.ts` \(line 1\): cyclomatic complexity 9 -> 13 \(\+4\)\nkeep \{other\} and \{\}$/);
    assert.equal(fillPromptTemplate('Check {files} at {commit}', {}), 'Check (none) at (none)');
    assert.deepEqual(placeholdersIn('{commit} {files} {commit}'), ['commit', 'files']);
});

test('the engine fires an interval automation on the fake clock, one run at a time', async () => {
    const clock = fakeClock(Date.parse(base.createdAt));
    let finish;
    const host = makeHost({ run: () => new Promise((resolve) => { finish = resolve; }) });
    const engine = new AutomationEngine(host, clock);
    engine.save(automation({ kind: 'interval', every: 10, unit: 'minutes' }));
    assert.equal(engine.list()[0].nextRunAt, clock.now() + 10 * MIN);
    clock.advance(9 * MIN);
    assert.equal(host.runs.length, 0);
    clock.advance(1 * MIN);
    assert.equal(host.runs.length, 1);
    assert.equal(host.runs[0].reason, 'Every 10 minutes');
    assert.equal(host.runs[0].prompt, 'Look at (none) for (none) in (none): (none)');
    assert.equal(engine.list()[0].running, true);
    assert.equal(engine.list()[0].lastRun.chatId, 'chat-1');
    clock.advance(10 * MIN);
    assert.equal(host.runs.length, 1, 'never two runs of one automation');
    assert.equal(engine.list()[0].lastRun.outcome, 'skipped');
    assert.equal(engine.list()[0].lastRun.detail, BUSY_DETAIL);
    finish({ outcome: 'done' });
    await engine.settled();
    const runs = engine.list()[0].runs;
    assert.deepEqual(runs.map((run) => run.outcome), ['skipped', 'done']);
    assert.equal(runs[1].chatId, 'chat-1');
    engine.setPaused('a1', true);
    clock.advance(60 * MIN);
    assert.equal(host.runs.length, 1, 'paused: nothing fires');
    assert.equal(engine.list()[0].nextRunAt, null);
    engine.runNow('a1');
    assert.equal(host.runs.length, 2, 'Run now works while paused');
    finish({ outcome: 'cancelled' });
    await engine.settled();
    assert.equal(engine.list()[0].lastRun.outcome, 'cancelled');
    assert.equal(engine.list()[0].lastRun.reason, 'Run now');
    engine.dispose();
});

test('the engine refuses every run while blocked (untrusted folder)', async () => {
    const clock = fakeClock(Date.parse(base.createdAt));
    const host = makeHost();
    host.blockedReason = 'The folder is not trusted.';
    const engine = new AutomationEngine(host, clock);
    engine.save(automation({ kind: 'interval', every: 5, unit: 'minutes' }));
    clock.advance(15 * MIN);
    assert.equal(host.runs.length, 0);
    const log = engine.list()[0].runs;
    assert.equal(log.length, 1);
    assert.equal(log[0].repeats, 3);
    engine.dispose();
});

test('the engine fires commit and metric automations on a commit only', async () => {
    const clock = fakeClock(Date.parse(base.createdAt));
    let measured = 0;
    const host = makeHost({ measure: async (commit, triggers) => {
        measured++;
        assert.equal(triggers.length, 2);
        assert.equal(commit.sha, 'b');
        return { files: [{ path: 'src/a.ts', before: { lines: 5, functions: [fn('grow', 9)] }, after: { lines: 5, functions: [fn('grow', 13)] } }] };
    } });
    const engine = new AutomationEngine(host, clock);
    engine.save({ ...automation({ kind: 'commit' }), id: 'c' });
    engine.save({ ...automation({ kind: 'metric', metric: 'complexity', threshold: 10 }), id: 'm10' });
    engine.save({ ...automation({ kind: 'metric', metric: 'complexity', threshold: 50 }), id: 'm50' });
    const commit = { sha: 'b', base: 'a', label: 'b000000 Grow', files: ['src/a.ts'] };
    await engine.headMoved({ previous: 'x', current: 'b', currentParents: ['y'], previousParents: ['w'] }, commit);
    assert.equal(host.runs.length, 0, 'a branch switch is not a commit');
    await engine.headMoved({ previous: 'a', current: 'b', currentParents: ['a'] }, commit);
    await engine.settled();
    assert.equal(measured, 1, 'measured once for every metric automation');
    assert.deepEqual(host.runs.map((run) => run.automation.id), ['c', 'm10']);
    assert.match(host.runs[0].prompt, /^Look at - `src\/a\.ts` for \(none\) in b000000 Grow/);
    assert.match(host.runs[1].prompt, /complexity above 10 in b000000 Grow: - `grow\(\)`/);
    assert.equal(host.runs[1].reason, 'Commit b000000 Grow: Function cyclomatic complexity above 10');
    engine.dispose();
});

test('a failed measurement is logged as skipped; a failed run as failed', async () => {
    const clock = fakeClock(0);
    const host = makeHost({ measure: async () => { throw new Error('Python is not ready'); }, run: async () => { throw new Error('agent crashed'); } });
    const engine = new AutomationEngine(host, clock);
    engine.save({ ...automation({ kind: 'metric', metric: 'file-lines', threshold: 10 }), id: 'm' });
    engine.save({ ...automation({ kind: 'commit' }), id: 'c' });
    await engine.headMoved({ previous: 'a', current: 'b', currentParents: ['a'] }, { sha: 'b', base: 'a', label: 'b', files: [] });
    await engine.settled();
    const byId = Object.fromEntries(engine.list().map((view) => [view.automation.id, view.lastRun]));
    assert.equal(byId.m.outcome, 'skipped');
    assert.match(byId.m.detail, /Python is not ready/);
    assert.equal(byId.c.outcome, 'failed');
    assert.equal(byId.c.detail, 'agent crashed');
    engine.dispose();
});

test('two automations due at the same moment both run, and a change just before a late timer loses no run', async () => {
    const start = new Date(2026, 11, 14, 8, 59, 0).getTime();
    const real = fakeClock(start);
    // As in real life: a timer never runs at the exact millisecond.
    const clock = { ...real, setTimer: (callback, ms) => real.setTimer(callback, ms + 5) };
    const host = makeHost();
    const engine = new AutomationEngine(host, clock);
    const daily = { kind: 'daily', time: '09:00' };
    engine.save({ ...automation(daily), id: 'a' });
    engine.save({ ...automation(daily), id: 'b' });
    real.advance(MIN + 1);
    assert.equal(host.runs.length, 0, 'the timer has not run yet');
    engine.save({ ...automation({ kind: 'commit' }), id: 'c' });
    real.advance(100);
    await engine.settled();
    assert.deepEqual(host.runs.map((run) => run.automation.id), ['a', 'b']);
    real.advance(24 * 60 * MIN);
    await engine.settled();
    assert.equal(host.runs.length, 4, 'and once more the next day');
    engine.dispose();
});
