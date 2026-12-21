// Experiment mode (packages/experiment-mode): the shared study logic both
// hosts run. Plain JavaScript with ES module syntax and hand-written
// declarations, like packages/mcp-config: Node loads it with require(), tsc
// reads the .d.ts and the bundlers take the .js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SRC = path.resolve(__dirname, '..', '..', '..', '..', 'packages', 'experiment-mode', 'src');
const load = (name) => require(path.join(SRC, `${name}.js`));
const { validateProtocol, parseProtocol, conditionAllows } = load('protocol');
const { balancedLatinSquare, studyGroups, groupForOrdinal, nextGroup, seededShuffle, participantIdProblem, suggestParticipantId } = load('counterbalance');
const { susScore, rawTlxScore, questionnaireDefinition, questionnaireComplete } = load('questionnaires');
const { scoreAnswer, listItems } = load('scoring');
const S = load('session');
const { exportBundle, csvCell, TASK_COLUMNS } = load('export');
const { exampleProtocol } = load('exampleProtocol');
const { createExperimentController } = load('controller');
const { createFileStorage } = load('fileStorage');
const { participantViewModel } = load('viewModel');
const { STRINGS } = load('strings');

const SUS_ALL_3 = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`sus${i + 1}`, 3]));
const TLX = { tlx_mental: 60, tlx_physical: 10, tlx_temporal: 40, tlx_performance: 20, tlx_effort: 50, tlx_frustration: 30 };

test('the package imports nothing outside itself (no vscode, no Node, no DOM globals at load)', () => {
    for (const file of fs.readdirSync(SRC).filter((f) => f.endsWith('.js'))) {
        const source = fs.readFileSync(path.join(SRC, file), 'utf8');
        const specifiers = [...source.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
        assert.ok(specifiers.every((s) => s.startsWith('./')), `${file}: ${specifiers.join(', ')}`);
        assert.ok(fs.existsSync(path.join(SRC, file.replace(/\.js$/, '.d.ts'))), `${file} has its declarations`);
    }
});

test('the example protocol is valid in both languages and its two task sets are the same size', () => {
    for (const language of ['en', 'es']) {
        const result = validateProtocol(exampleProtocol(language));
        assert.equal(result.ok, true, JSON.stringify(result.errors));
        const p = exampleProtocol(language);
        assert.equal(p.tasks.filter((t) => t.set === 'A').length, p.tasks.filter((t) => t.set === 'B').length);
        assert.ok(p.tasks.every((t) => t.groundTruthSource));
    }
    assert.equal(conditionAllows(exampleProtocol(), 'baseline', 'scene'), false);
    assert.equal(conditionAllows(exampleProtocol(), 'xr', 'scene'), true);
});

test('validation lists every problem at once', () => {
    const broken = { ...exampleProtocol(), schemaVersion: 2, design: 'mixed', consent: undefined, taskSets: [{ id: 'A', title: 'A' }] };
    const result = validateProtocol(broken);
    assert.equal(result.ok, false);
    const text = result.errors.join('\n');
    for (const fragment of ['schemaVersion', 'design', 'consent', 'tasks[4].set']) {
        assert.ok(text.includes(fragment), `${fragment} in\n${text}`);
    }
    assert.equal(parseProtocol('{ nope').ok, false);
    const badAnswer = { ...exampleProtocol(), tasks: [{ ...exampleProtocol().tasks[0], answer: { type: 'choice', options: ['a', 'b'], correct: 'c' } }, ...exampleProtocol().tasks.slice(1)] };
    assert.match(validateProtocol(badAnswer).errors.join(), /correct must be one of its options/);
});

test('balanced Latin squares: each item first once per row set and each ordered pair once (Williams)', () => {
    for (const n of [2, 3, 4, 5]) {
        const rows = balancedLatinSquare(n);
        assert.equal(rows.length, n % 2 === 0 ? n : 2 * n);
        for (const row of rows) {
            assert.deepEqual([...row].sort(), Array.from({ length: n }, (_, i) => i));
        }
        const pairs = new Map();
        for (const row of rows) {
            for (let i = 0; i + 1 < row.length; i += 1) {
                const key = `${row[i]}>${row[i + 1]}`;
                pairs.set(key, (pairs.get(key) ?? 0) + 1);
            }
        }
        const counts = new Set(pairs.values());
        assert.equal(counts.size, 1, `n=${n}: every ordered pair equally often`);
        assert.equal(pairs.size, n * (n - 1));
    }
});

test('the example design has four groups crossing condition order with task-set order', () => {
    const p = exampleProtocol();
    const groups = studyGroups(p);
    assert.equal(groups.length, 4);
    const sequences = groups.map((g) => g.blocks.map((b) => `${b.conditionId}/${b.taskSetIds.join('')}`).join(' '));
    assert.deepEqual(new Set(sequences).size, 4);
    // Each condition meets each task set in two groups, and comes first in two.
    for (const condition of ['xr', 'baseline']) {
        for (const set of ['A', 'B']) {
            assert.equal(groups.filter((g) => g.blocks.some((b) => b.conditionId === condition && b.taskSetIds[0] === set)).length, 2);
        }
        assert.equal(groups.filter((g) => g.blocks[0].conditionId === condition).length, 2);
    }
    assert.equal(groupForOrdinal(p, 5).index, 1);
    assert.equal(nextGroup(p, [0, 1, 1, 3]).index, 2);
    const between = studyGroups({ ...p, design: 'between' });
    assert.equal(between.length, 2);
    assert.deepEqual(between[0].blocks[0].taskSetIds, ['A', 'B']);
});

test('participant ids are pseudonyms: a digit is required, names and e-mails are refused', () => {
    assert.equal(participantIdProblem('P07'), null);
    assert.equal(participantIdProblem('Adrian'), 'needsDigit');
    assert.equal(participantIdProblem('ana@upm.es'), 'format');
    assert.equal(participantIdProblem('Ana Lopez 1'), 'format');
    assert.equal(participantIdProblem(' '), 'empty');
    assert.equal(participantIdProblem('p07', ['P07']), 'taken');
    assert.equal(suggestParticipantId(['P01', 'p02', 'P04']), 'P03');
    assert.deepEqual(seededShuffle([1, 2, 3, 4, 5], 'P01'), seededShuffle([1, 2, 3, 4, 5], 'P01'));
});

test('SUS and raw NASA-TLX scores', () => {
    assert.equal(susScore(SUS_ALL_3), 50);
    const best = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`sus${i + 1}`, i % 2 === 0 ? 5 : 1]));
    assert.equal(susScore(best), 100);
    assert.equal(susScore({ ...SUS_ALL_3, sus4: undefined }), null);
    assert.equal(rawTlxScore(TLX), 35);
    assert.equal(rawTlxScore({ ...TLX, tlx_effort: 120 }), null);
    const p = exampleProtocol('es');
    assert.equal(questionnaireDefinition('sus', p).items.length, 10);
    assert.equal(questionnaireDefinition('nasa-tlx', p).items.length, 6);
    const preference = questionnaireDefinition('preference', p);
    assert.equal(questionnaireComplete(preference, { preferred: p.conditions[1].title }), true);
    assert.equal(questionnaireComplete(preference, { preferred: 'something else' }), false);
});

test('answers are scored against the ground truth', () => {
    assert.deepEqual(scoreAnswer({ type: 'choice', options: ['a', 'b'], correct: 'b' }, 'b'), { correct: true, score: 1 });
    assert.deepEqual(scoreAnswer({ type: 'number', correct: 9, tolerance: 0 }, ' 9 '), { correct: true, score: 1 });
    assert.deepEqual(scoreAnswer({ type: 'number', correct: 2.5, tolerance: 0.1 }, '2,45'), { correct: true, score: 1 });
    assert.deepEqual(scoreAnswer({ type: 'number', correct: 0 }, ''), { correct: false, score: 0 });
    assert.deepEqual(scoreAnswer({ type: 'text', correct: ['backend/utils/validation.py'] }, '.\\Backend\\utils\\validation.py'), { correct: true, score: 1 });
    assert.deepEqual(listItems('a.py\n a.py ,b.py;\n'), ['a.py', 'b.py']);
    assert.deepEqual(scoreAnswer({ type: 'list', correct: ['a', 'b'] }, 'a\nb'), { correct: true, score: 1 });
    assert.deepEqual(scoreAnswer({ type: 'list', correct: ['a', 'b'] }, 'a\nc'), { correct: false, score: 0.5 });
    assert.deepEqual(scoreAnswer({ type: 'open' }, 'anything'), { correct: null, score: null });
});

/** Runs a whole session of the example protocol with a fake clock. */
function runSession(options = {}) {
    const p = exampleProtocol('en');
    let now = 1_700_000_000_000;
    let s = S.createSession({ id: 'study-P01-x', protocol: p, participantId: 'P01', group: groupForOrdinal(p, options.ordinal ?? 0), host: 'test', now });
    const act = (action, dt = 1000) => {
        now += dt;
        s = S.reduceSession(s, action, now);
        return s;
    };
    return { p, get state() { return s; }, act, get now() { return now; } };
}

test('nothing is recorded before consent, and a declined session never persists', () => {
    const run = runSession();
    assert.equal(S.isRecording(run.state), false);
    run.act({ type: 'env', kind: 'agent.prompt', data: { chars: 10 } });
    assert.equal(run.state.events.length, 0);
    run.act({ type: 'consent', accepted: true, statementsAccepted: 2 });
    assert.equal(run.state.phase, 'declined', 'every statement must be ticked');
    assert.equal(S.shouldPersist(run.state), false);
    assert.equal(run.act({ type: 'continue' }).phase, 'declined');
});

test('a whole session: timings exclude pauses, counters follow the task on screen, prompt text is never kept', () => {
    const run = runSession({ ordinal: 0 });
    run.act({ type: 'consent', accepted: true, statementsAccepted: 3 });
    assert.equal(run.state.phase, 'intro');
    assert.equal(run.state.events[0].t, 0, 'times count from consent');
    run.act({ type: 'continue' });
    assert.equal(run.state.phase, 'block-intro');
    run.act({ type: 'continue' });
    assert.equal(run.state.phase, 'task');
    assert.equal(S.currentConditionId(run.state), 'xr');
    run.act({ type: 'env', kind: 'scene.opened', data: { analysis: 'xr' } });
    run.act({ type: 'env', kind: 'scene.shown' });
    run.act({ type: 'env', kind: 'agent.prompt', data: { chars: 57, text: 'which file is the hub?' } });
    run.act({ type: 'pause' }, 2000);
    assert.equal(run.act({ type: 'answer', value: 'x' }).phase, 'task', 'no answer while paused');
    run.act({ type: 'resume' }, 10_000);
    run.act({ type: 'answer', value: 'backend/services/reports.py', confidence: 4 }, 3000);
    const first = run.state.tasks.A1;
    assert.equal(first.status, 'answered');
    assert.equal(first.correct, true);
    assert.equal(first.durationMs, 19_000);
    assert.equal(first.pausedMs, 11_000);
    assert.equal(first.activeMs, 8000);
    assert.equal(first.counters.agentPrompts, 1);
    assert.equal(first.counters.agentPromptChars, 57);
    assert.equal(first.counters.sceneOpens, 1);
    assert.equal(first.counters.sceneVisibleMs, 17_000);
    assert.equal(first.counters.violations, 0);
    assert.ok(!JSON.stringify(run.state).includes('which file is the hub'));
    // The scene stays visible into the next task: only its own share counts.
    run.act({ type: 'env', kind: 'scene.hidden' }, 4000);
    assert.equal(run.state.tasks.A2.counters.sceneVisibleMs, 4000);
    run.act({ type: 'skip' });
    assert.equal(run.state.tasks.A2.correct, false);
    assert.equal(run.state.tasks.A2.score, 0);
    run.act({ type: 'answer', value: 'utils/validation.py' });
    run.act({ type: 'timeout' });
    assert.equal(run.state.tasks.A4.status, 'active', 'a timeout before the limit is ignored');
    run.act({ type: 'timeout' }, 300_000);
    assert.equal(run.state.tasks.A4.status, 'timeout');
    assert.equal(run.state.phase, 'questionnaire');
    assert.equal(S.currentQuestionnaire(run.state), 'nasa-tlx');
    run.act({ type: 'questionnaire', id: 'sus', responses: SUS_ALL_3 });
    assert.equal(S.currentQuestionnaire(run.state), 'nasa-tlx', 'out of order is refused');
    run.act({ type: 'questionnaire', id: 'nasa-tlx', responses: { ...TLX, tlx_mental: undefined } });
    assert.equal(S.currentQuestionnaire(run.state), 'nasa-tlx', 'incomplete is refused');
    run.act({ type: 'questionnaire', id: 'nasa-tlx', responses: TLX });
    run.act({ type: 'questionnaire', id: 'sus', responses: SUS_ALL_3 });
    assert.equal(run.state.phase, 'block-intro');
    assert.equal(S.featureAllowed(run.state, 'scene'), false, 'the baseline block turns the scene off');
    run.act({ type: 'continue' });
    run.act({ type: 'env', kind: 'scene.opened' });
    assert.equal(run.state.tasks.B1.counters.violations, 1);
    assert.ok(run.state.events.some((e) => e.kind === 'condition.violation' && e.data.feature === 'scene'));
    for (const value of ['backend/services/loans.py', '9', 'backend/models/book.py', '3']) {
        run.act({ type: 'answer', value });
    }
    run.act({ type: 'questionnaire', id: 'nasa-tlx', responses: TLX });
    run.act({ type: 'questionnaire', id: 'sus', responses: SUS_ALL_3 });
    assert.equal(run.state.phase, 'final-questionnaire');
    run.act({ type: 'questionnaire', id: 'preference', responses: { preferred: run.p.conditions[0].title, comment: 'ok' } });
    assert.equal(run.state.phase, 'done');
    assert.equal(S.isRecording(run.state), false);
    assert.equal(run.state.blocks[0].questionnaires.sus.score, 50);
    assert.equal(run.state.blocks[1].questionnaires['nasa-tlx'].score, 35);
    // The view model hides the ground truth.
    assert.equal(JSON.stringify(participantViewModel(run.state, run.now)).includes('"correct"'), false);
    return run.state;
});

test('the view model never carries the ground truth and its key ignores counters', () => {
    const run = runSession();
    run.act({ type: 'consent', accepted: true, statementsAccepted: 3 });
    run.act({ type: 'continue' });
    run.act({ type: 'continue' });
    const before = participantViewModel(run.state, run.now);
    assert.equal(before.task.answer.type, 'choice');
    assert.equal('correct' in before.task.answer, false);
    assert.ok(before.task.remainingMs > 0);
    run.act({ type: 'env', kind: 'file.opened', data: { path: 'backend/app.py' } });
    assert.equal(participantViewModel(run.state, run.now).key, before.key);
    run.act({ type: 'pause' });
    const paused = participantViewModel(run.state, run.now);
    assert.notEqual(paused.key, before.key);
    // #1050: the place ignores the pause, so the view keeps a half-typed answer across pause and resume.
    assert.equal(paused.place, before.place);
    run.act({ type: 'resume' });
    assert.equal(participantViewModel(run.state, run.now).key, before.key);
    run.act({ type: 'skip' });
    assert.notEqual(participantViewModel(run.state, run.now).place, before.place);
});

test('environment data keeps only allowed fields', () => {
    const run = runSession();
    run.act({ type: 'consent', accepted: true, statementsAccepted: 3 });
    run.act({ type: 'env', kind: 'file.opened', data: { path: 'web/src/board.ts', content: 'secret', user: 'adrian' } });
    run.act({ type: 'env', kind: 'not.a.kind', data: {} });
    const event = run.state.events.at(-1);
    assert.deepEqual(event.data, { path: 'web/src/board.ts' });
});

test('withdrawing ends the session as withdrawn; aborting keeps it as incomplete', () => {
    const run = runSession();
    run.act({ type: 'consent', accepted: true, statementsAccepted: 3 });
    assert.equal(run.act({ type: 'withdraw' }).phase, 'withdrawn');
    assert.equal(S.shouldPersist(run.state), false);
    const other = runSession();
    other.act({ type: 'consent', accepted: true, statementsAccepted: 3 });
    other.act({ type: 'abort' });
    assert.equal(other.state.phase, 'done');
    assert.equal(other.state.aborted, true);
    assert.equal(S.shouldPersist(other.state), true);
});

test('the export: columns, CSV escaping, formula guard and only consented sessions', () => {
    assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell(-3), '-3');
    assert.equal(csvCell(true), '1');
    const run = runSession();
    run.act({ type: 'consent', accepted: true, statementsAccepted: 3 });
    run.act({ type: 'continue' });
    run.act({ type: 'continue' });
    run.act({ type: 'answer', value: '+cmd' });
    const declined = runSession();
    declined.act({ type: 'consent', accepted: false, statementsAccepted: 0 });
    const bundle = exportBundle([run.state, declined.state]);
    assert.deepEqual(Object.keys(bundle).sort(), ['blocks.csv', 'codebook.md', 'events.csv', 'questionnaires.csv', 'sessions.json', 'summary.md', 'tasks.csv']);
    const lines = bundle['tasks.csv'].trim().split('\n');
    assert.equal(lines[0], TASK_COLUMNS.join(','));
    assert.equal(lines.length, 2, 'one answered task of one consented session');
    assert.ok(lines[1].includes("'+cmd"));
    assert.equal(JSON.parse(bundle['sessions.json']).sessions.length, 1);
    for (const column of TASK_COLUMNS.filter((c) => !['study_id', 'protocol_version'].includes(c))) {
        assert.ok(bundle['codebook.md'].includes(column), `codebook defines ${column}`);
    }
    assert.match(bundle['summary.md'], /Sessions exported: 1/);
});

test('both languages define every string', () => {
    assert.deepEqual(Object.keys(STRINGS.es).sort(), Object.keys(STRINGS.en).sort());
});

test('the controller: consent gates storage, every change is saved, withdrawal deletes the file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-experiment-'));
    try {
        const storage = createFileStorage({ dir, fs: fs.promises, join: path.join });
        const models = [];
        const statuses = [];
        let clock = 1_700_000_000_000;
        const controller = createExperimentController({
            host: 'test',
            language: 'en',
            storage,
            pickers: { openProtocol: async () => ({ text: JSON.stringify(exampleProtocol('es')), source: 'file.json' }), saveProtocol: async () => {}, saveExport: async () => 'out' },
            onModel: (m) => models.push(m),
            onStatus: (s) => statuses.push(s),
            now: () => (clock += 1000),
            random: () => 0.5,
        });
        await controller.init();
        assert.equal(controller.model().mode, 'setup');
        await controller.handle({ type: 'loadProtocol' });
        assert.equal(controller.model().protocol.language, 'es');
        await controller.handle({ type: 'start', participantId: 'Adrian', groupIndex: null });
        assert.equal(controller.model().mode, 'setup', 'a name is refused as an id');
        await controller.handle({ type: 'start', participantId: 'P01', groupIndex: null });
        assert.equal(controller.model().phase, 'consent');
        await controller.flush();
        assert.equal(fs.readdirSync(dir).length, 0, 'nothing on disk before consent');
        await controller.handle({ type: 'action', action: { type: 'consent', accepted: true, statementsAccepted: 3 } });
        await controller.flush();
        assert.equal(fs.readdirSync(dir).length, 1);
        assert.equal(controller.status().recording, true);
        assert.equal(statuses.at(-1).recording, true);
        await controller.handle({ type: 'action', action: { type: 'continue' } });
        await controller.handle({ type: 'action', action: { type: 'continue' } });
        await controller.record('agent.prompt', { chars: 12 });
        await controller.flush();
        const saved = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'));
        assert.equal(Object.values(saved.tasks)[0].counters.agentPrompts, 1);
        await controller.handle({ type: 'action', action: { type: 'withdraw' } });
        await controller.flush();
        assert.deepEqual(fs.readdirSync(dir), [], 'withdrawal deletes the session file');
        assert.equal(controller.status().recording, false);
        await controller.handle({ type: 'close' });
        assert.equal(controller.model().mode, 'setup');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
});

test('the controller resumes a session left mid-way, paused', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-experiment-'));
    try {
        const storage = createFileStorage({ dir, fs: fs.promises, join: path.join });
        const run = runSession();
        run.act({ type: 'consent', accepted: true, statementsAccepted: 3 });
        run.act({ type: 'continue' });
        run.act({ type: 'continue' });
        await storage.save(run.state);
        const controller = createExperimentController({ host: 'test', language: 'en', storage, pickers: { openProtocol: async () => null, saveProtocol: async () => {}, saveExport: async () => null }, onModel: () => {}, onStatus: () => {}, now: () => run.now + 5000 });
        await controller.init();
        const model = controller.model();
        assert.equal(model.mode, 'session');
        assert.equal(model.phase, 'task');
        assert.equal(model.paused, true);
        assert.equal(controller.status().recording, true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
});

// --- Edge cases (night round 2) ---

const toTask = (run) => {
    run.act({ type: 'consent', accepted: true, statementsAccepted: run.p.consent.statements.length });
    run.act({ type: 'continue' });
    run.act({ type: 'continue' });
    assert.equal(run.state.phase, 'task');
    return S.currentTask(run.state);
};

test('ending the session mid-task keeps that task as aborted, unscored, with its pause closed', () => {
    const run = runSession();
    const first = toTask(run);
    run.act({ type: 'pause' }, 2000);
    run.act({ type: 'abort' }, 5000);
    const record = run.state.tasks[first.taskId];
    assert.equal(run.state.phase, 'done');
    assert.equal(record.status, 'aborted');
    assert.equal(record.correct, null, 'not counted as wrong: nobody gave up');
    assert.equal(record.score, null);
    assert.equal(record.durationMs, 7000);
    assert.equal(record.pausedMs, 5000);
    assert.equal(record.activeMs, 2000);
    assert.equal(run.state.paused, null);
    assert.equal(run.state.pausedTotalMs, 5000);
    assert.notEqual(run.state.blocks[0].endedAt, null, 'the block in progress gets an end time');
    const files = exportBundle([run.state]);
    const tasks = files['tasks.csv'].trim().split('\n');
    assert.equal(tasks.length, 2, 'the aborted task is exported');
    assert.match(tasks[1], /,aborted,/);
    const blocks = files['blocks.csv'];
    assert.match(blocks.split('\n')[0], /complete/);
});

test('a timeout only fires when the clock has run out, and never while paused', () => {
    const run = runSession();
    toTask(run);
    const limit = run.p.tasks.find((t) => t.id === S.currentTask(run.state).taskId).timeLimitSec * 1000;
    run.act({ type: 'timeout' }, 1000);
    assert.equal(run.state.phase, 'task', 'an early timeout from the page is ignored');
    run.act({ type: 'pause' }, 1000);
    run.act({ type: 'timeout' }, limit);
    assert.equal(S.currentTask(run.state).status, 'active', 'paused: the clock is stopped');
    run.act({ type: 'resume' }, 0);
    const id = S.currentTask(run.state).taskId;
    run.act({ type: 'timeout' }, limit);
    assert.equal(run.state.tasks[id].status, 'timeout');
    assert.equal(run.state.tasks[id].correct, false, 'a task with ground truth that ran out counts as wrong');
    assert.equal(run.state.tasks[id].score, 0);
});

test('skipping during a pause closes the pause on that task, not the next one', () => {
    const run = runSession();
    const first = toTask(run);
    run.act({ type: 'pause' }, 1000);
    run.act({ type: 'skip' }, 4000);
    assert.equal(run.state.tasks[first.taskId].status, 'skipped');
    assert.equal(run.state.tasks[first.taskId].pausedMs, 4000);
    assert.equal(run.state.paused, null);
    const second = S.currentTask(run.state);
    run.act({ type: 'answer', value: 'x' }, 1000);
    assert.equal(run.state.tasks[second.taskId].pausedMs, 0);
});

test('a between-subjects protocol gives one group per condition with every task set', () => {
    const p = { ...exampleProtocol('en'), design: 'between' };
    assert.equal(validateProtocol(p).ok, true);
    const groups = studyGroups(p);
    assert.equal(groups.length, 2);
    for (const g of groups) {
        assert.equal(g.blocks.length, 1);
        assert.deepEqual(g.blocks[0].taskSetIds, ['A', 'B']);
    }
    let s = S.createSession({ id: 'b-P01-x', protocol: p, participantId: 'P01', group: groups[1], host: 'test', now: 0 });
    s = S.reduceSession(s, { type: 'consent', accepted: true, statementsAccepted: p.consent.statements.length }, 1);
    s = S.reduceSession(s, { type: 'continue' }, 2);
    s = S.reduceSession(s, { type: 'continue' }, 3);
    assert.equal(S.currentConditionId(s), groups[1].blocks[0].conditionId);
    assert.equal(s.blocks[0].taskIds.length, 8);
});

test('group assignment fills the least used group, and three conditions get a 6-row Williams design', () => {
    const p = exampleProtocol('en');
    assert.equal(nextGroup(p, []).index, 0);
    assert.equal(nextGroup(p, [0, 1, 2]).index, 3);
    assert.equal(nextGroup(p, [0, 0, 1, 1, 2, 3]).index, 2);
    const square = balancedLatinSquare(3);
    assert.equal(square.length, 6);
    const pairs = new Map();
    for (const row of square) {
        for (let i = 0; i + 1 < row.length; i++) {
            const key = `${row[i]}>${row[i + 1]}`;
            pairs.set(key, (pairs.get(key) ?? 0) + 1);
        }
    }
    assert.equal(pairs.size, 6);
    assert.ok([...pairs.values()].every((n) => n === 2), 'every ordered pair twice');
});

test('the seeded task order is stable per participant and differs between participants', () => {
    const items = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'];
    assert.deepEqual(seededShuffle(items, 'P01'), seededShuffle(items, 'P01'));
    assert.deepEqual([...seededShuffle(items, 'P01')].sort(), items);
    const orders = new Set(['P01', 'P02', 'P03', 'P04', 'P05'].map((id) => seededShuffle(items, id).join()));
    assert.ok(orders.size > 1);
});

test('the export of several participants keeps one row per task and quotes multi-line answers', () => {
    const runs = [0, 1].map((ordinal) => {
        const run = runSession({ ordinal });
        toTask(run);
        run.act({ type: 'answer', value: 'line one\nline two, with comma' });
        run.act({ type: 'abort' });
        return run.state;
    });
    const second = { ...runs[1], id: 'study-P02-y', participantId: 'P02' };
    const files = exportBundle([runs[0], second]);
    const tasks = files['tasks.csv'];
    assert.match(tasks, /"line one\nline two, with comma"/);
    const sessions = JSON.parse(files['sessions.json']);
    assert.equal(sessions.sessions ? sessions.sessions.length : sessions.length, 2);
    const summary = files['summary.md'];
    assert.match(summary, /Sessions exported: 2 \(0 complete\)/);
});

test('saves are coalesced to the newest state, and a withdrawal is never lost to the next participant', async () => {
    const writes = [];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const files = new Map();
    const storage = {
        list: async () => [...files.values()],
        save: async (state) => { await gate; writes.push(`save:${state.participantId}:${state.events.length}`); files.set(state.id, state); },
        remove: async (id) => { writes.push(`remove:${id}`); files.delete(id); },
    };
    let ids = 0;
    const controller = createExperimentController({
        host: 'test', language: 'en', storage, random: () => (ids += 0.1),
        pickers: { openProtocol: async () => null, saveProtocol: async () => {}, saveExport: async () => null },
        onModel() {}, onStatus() {},
    });
    await controller.init();
    await controller.handle({ type: 'useExample', language: 'en' });
    await controller.handle({ type: 'start', participantId: 'P01', groupIndex: 0 });
    const consent = controller.handle({ type: 'action', action: { type: 'consent', accepted: true, statementsAccepted: 3 } });
    const burst = [1, 2, 3, 4, 5].map((n) => controller.record('file.opened', { path: `f${n}.py` }));
    release();
    await Promise.all([consent, ...burst]);
    await controller.flush();
    assert.ok(writes.length < 7, `fewer writes than actions (${writes.join(', ')})`);
    const last = [...files.values()][0];
    assert.equal(last.events.filter((e) => e.kind === 'file.opened').length, 5, 'the stored state is the newest one');
    await controller.handle({ type: 'action', action: { type: 'withdraw' } });
    await controller.handle({ type: 'close' });
    await controller.handle({ type: 'start', participantId: 'P02', groupIndex: 1 });
    await controller.flush();
    assert.ok(writes.some((w) => w.startsWith('remove:')), 'the withdrawal reached storage');
    assert.equal(files.size, 0);
});

test('the export carries the host\'s attachments (#1129: Agent Flow metrics), checked, and never fails because of them', async () => {
    const run = async (exportAttachments) => {
        let saved = null;
        const errors = [];
        const controller = createExperimentController({
            host: 'test', language: 'en', exportAttachments,
            storage: { list: async () => [], save: async () => {}, remove: async () => {} },
            pickers: { openProtocol: async () => null, saveProtocol: async () => {}, saveExport: async (bundle) => { saved = bundle; return 'out'; } },
            onModel() {}, onStatus() {}, onError: (error) => errors.push(error),
        });
        await controller.init();
        await controller.handle({ type: 'export' });
        return { saved, errors };
    };
    const ok = await run(async () => ({ 'agent-flow-1a2b3c4d-steps.csv': 'session_key,step\n', '../escape.csv': 'x', 'tasks.csv': 'overridden?', 'bad.json': 42 }));
    assert.equal(ok.saved['agent-flow-1a2b3c4d-steps.csv'], 'session_key,step\n');
    assert.equal(ok.saved['../escape.csv'], undefined, 'a name with a folder is dropped');
    assert.equal(ok.saved['bad.json'], undefined, 'only text content');
    assert.ok(ok.saved['tasks.csv'].startsWith('study_id,'), 'the study\'s own files win');
    const failing = await run(() => { throw new Error('no scene'); });
    assert.ok(failing.saved['sessions.json'], 'the study is exported anyway');
    assert.equal(failing.errors.length, 1);
    const none = await run(undefined);
    assert.deepEqual(Object.keys(none.saved).sort(), Object.keys(exportBundle([])).sort());
});
