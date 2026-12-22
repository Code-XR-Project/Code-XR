'use strict';

/**
 * Talk to the buildings (epic #994): the file dossier (#995), the local
 * answers (#996), the AI layer and its checks (#998), the room handler and
 * the get_file_story MCP query. Git runs for real in temporary repositories;
 * the analysis is the agent-context fixture (test/ai_agents/fixtures).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (...parts) => require(path.join(projectRoot, 'out', 'core', ...parts));
const history = out('agent-context', 'building-talk', 'fileHistory.js');
const dossiers = out('agent-context', 'building-talk', 'fileDossier.js');
const intents = out('agent-context', 'building-talk', 'questionIntent.js');
const local = out('agent-context', 'building-talk', 'localAnswer.js');
const ai = out('agent-context', 'building-talk', 'aiAnswer.js');
const talk = out('agent-context', 'building-talk', 'buildingTalk.js');
const bridge = out('server', 'analysis', 'buildingTalkBridge.js');
const { ALL_ANALYSIS_QUERIES, ANALYSIS_QUERIES } = out('agent-context', 'analysisQueries.js');
// #1119: Ask This File is paused; its tests switch it back on (or read the full query list).
const { withFeatureUnpaused } = out('analysis', 'launch', 'pausedFeatures.js');

const FIXTURE = path.join(__dirname, '..', 'ai_agents', 'fixtures', 'agent-context');
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);

// ------------------------------------------------------------------ a real repository

function git(cwd, args, author, when) {
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: cwd };
    if (author) {
        Object.assign(env, {
            GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
            GIT_AUTHOR_DATE: new Date(when).toISOString(), GIT_COMMITTER_DATE: new Date(when).toISOString(),
        });
    }
    return execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8' });
}

const ANA = { name: 'Ana López', email: 'ana@example.com' };
const BEN = { name: 'Ben Ito', email: 'ben@example.com' };

/** core/parser.ts: created by Ana 400 days ago as lexer.ts, renamed, fixed twice, last touched by Ben 10 days ago. */
function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-repo-'));
    git(dir, ['init', '-q', '-b', 'main']);
    fs.mkdirSync(path.join(dir, 'core'));
    const write = (file, lines) => fs.writeFileSync(path.join(dir, file), `${Array.from({ length: lines }, (_, i) => `line ${i}`).join('\n')}\n`);
    const commit = (author, daysAgo, subject) => {
        git(dir, ['add', '-A'], author, NOW - daysAgo * DAY);
        git(dir, ['commit', '-q', '-m', subject], author, NOW - daysAgo * DAY);
    };
    write('core/lexer.ts', 40);
    write('core/other.ts', 5);
    commit(ANA, 400, 'Add the lexer');
    write('core/lexer.ts', 80);
    commit(ANA, 300, 'Tokenize strings');
    git(dir, ['mv', 'core/lexer.ts', 'core/parser.ts']);
    commit(ANA, 200, 'Rename lexer to parser');
    write('core/parser.ts', 81);
    commit(BEN, 60, 'Fix crash on empty input');
    write('core/parser.ts', 120);
    commit(BEN, 30, 'Parse expressions');
    write('core/parser.ts', 119);
    commit(ANA, 10, 'fix: off-by-one in the tokenizer');
    return dir;
}

function makeAnalysis(repo) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-analysis-'));
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify([
        { fileName: 'parser.ts', filePath: path.join(repo, 'core', 'parser.ts').replace(/\\/g, '/'), relativePath: 'core/parser.ts', language: 'TypeScript',
            totalLines: 820, codeLines: 700, functionCount: 31, maxComplexity: 31, highComplexityFunctions: 3, criticalComplexityFunctions: 1,
            averageMaintainabilityIndex: 42, cyclomaticComplexityNumber: 6.1 },
        { fileName: 'other.ts', filePath: path.join(repo, 'core', 'other.ts').replace(/\\/g, '/'), relativePath: 'core/other.ts', language: 'TypeScript',
            totalLines: 5, codeLines: 5, functionCount: 1, maxComplexity: 1, highComplexityFunctions: 0, criticalComplexityFunctions: 0, averageMaintainabilityIndex: 90 },
    ]));
    return dir;
}

const repo = makeRepo();
const analysis = makeAnalysis(repo);

test('#995 file history: renames followed, authors, fixes, recent activity, newest first', async () => {
    const story = await history.readFileHistory(repo, 'core/parser.ts', { now: NOW });
    assert.equal(story.status, 'ok');
    assert.equal(story.commits.length, 6);
    assert.equal(story.created.subject, 'Add the lexer');
    assert.equal(story.created.author, 'Ana López');
    assert.equal(story.lastChange.subject, 'fix: off-by-one in the tokenizer');
    assert.deepEqual(story.previousPaths, ['core/lexer.ts']);
    assert.deepEqual(story.authors.map((author) => [author.name, author.commits, author.fixes]), [['Ana López', 4, 1], ['Ben Ito', 2, 1]]);
    assert.deepEqual(story.fixes.map((fix) => fix.subject), ['fix: off-by-one in the tokenizer', 'Fix crash on empty input']);
    assert.deepEqual(story.recent, { days: 90, commits: 3, added: 40, deleted: 1, fixes: 2 });
    assert.equal(story.biggest.subject, 'Tokenize strings');
    assert.equal(story.truncated, false);
    const capped = await history.readFileHistory(repo, 'core/parser.ts', { now: NOW, maxCommits: 2 });
    assert.equal(capped.truncated, true);
    assert.equal(capped.commits.length, 2);
});

test('#995 file history: no Git, an untracked file, a failing Git', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-plain-'));
    assert.equal((await history.readFileHistory(plain, 'a.ts')).status, 'no-git');
    fs.writeFileSync(path.join(repo, 'core', 'new.ts'), 'x\n');
    try {
        assert.equal((await history.readFileHistory(repo, 'core/new.ts')).status, 'untracked');
    } finally {
        fs.rmSync(path.join(repo, 'core', 'new.ts'));
    }
    const broken = { lines: async () => { throw new Error('boom'); } };
    const failed = await history.readFileHistory(repo, 'core/parser.ts', { git: broken });
    assert.equal(failed.status, 'failed');
    assert.match(failed.detail, /boom/);
});

test('#995 dossier: numbered facts from metrics and Git, the analysed folder taken from data.json', async () => {
    const dossier = await dossiers.readFileDossier(analysis, 'core/parser.ts', { now: NOW });
    assert.equal(dossier.name, 'parser.ts');
    assert.deepEqual(dossier.facts.map((fact) => fact.id), dossier.facts.map((_, index) => `F${index + 1}`));
    assert.deepEqual(dossier.facts.map((fact) => fact.topic), ['size', 'complexity', 'maintainability', 'history', 'authors', 'fixes', 'recent', 'renames', 'risk']);
    assert.match(dossiers.dossierText(dossier), /F4 \[history\] History: 6 commits; created 2025-11-07 by Ana López; last changed 2026-12-02 by Ana López/);
    assert.match(dossiers.dossierText(dossier), /Bug fixes: 2 of 6 commits look like fixes \(33%\)/);
    assert.doesNotMatch(dossiers.dossierText(dossier), /Code Forecast \(open the Forecast mode once\)/); // #1113: paused, not missing
    // An absolute path is mapped onto the analysed folder; a file outside the analysis is refused.
    const absolute = await dossiers.readFileDossier(analysis, path.join(repo, 'core', 'parser.ts'), { now: NOW, withHistory: false });
    assert.equal(absolute.path, 'core/parser.ts');
    await assert.rejects(dossiers.readFileDossier(analysis, 'core/nope.ts'), /not in this analysis/);
});

test('#995 dossier over the full fixture: forecast, knowledge, dependencies and smells become facts', async () => {
    const dossier = await dossiers.readFileDossier(FIXTURE, 'core/cart.ts', { withHistory: false });
    const topics = dossier.facts.map((fact) => fact.topic);
    for (const topic of ['size', 'complexity', 'knowledge', 'forecast', 'dependencies', 'smell', 'anomaly', 'risk']) {
        assert.ok(topics.includes(topic), `missing ${topic} in ${topics}`);
    }
    assert.ok(dossier.missing.some((item) => /Git history \(not read\)/.test(item)));
});

test('#995 get_file_story: the MCP query returns the dossier as text', async () => {
    assert.equal(ANALYSIS_QUERIES.some((candidate) => candidate.name === 'get_file_story'), false, '#1119: paused, not offered');
    const query = ALL_ANALYSIS_QUERIES.find((candidate) => candidate.name === 'get_file_story');
    assert.ok(query);
    assert.deepEqual(query.parameters.required, ['path']);
    const text = await query.run({ path: 'core/parser.ts' }, analysis);
    assert.match(text, /^File story of core\/parser.ts \(TypeScript\)/);
    assert.match(text, /\[authors\] Authors: 2 in total; Ana López 4 commits/);
});

// ------------------------------------------------------------------ questions

test('#996 every suggested question is recognised as its own intent, in both languages', () => {
    for (const lang of ['en', 'es']) {
        for (const [intent, question] of Object.entries(intents.SUGGESTED_QUESTIONS[lang])) {
            const classified = intents.classifyQuestion(question, lang === 'en' ? 'es' : 'en');
            assert.equal(classified.intent, intent, `${lang}: ${question}`);
            assert.equal(classified.lang, lang, `${lang}: ${question}`);
            assert.equal(classified.confident, true, question);
        }
    }
});

test('#996 free phrasings', () => {
    const cases = [
        ['why are you so complicated?', 'complexity'], ['¿por qué eres tan enrevesado?', 'complexity'],
        ['who wrote you', 'authors'], ['quién te escribió', 'authors'], ['¿quién te usa?', 'dependencies'],
        ['when were you last changed?', 'history'], ['cuéntame tu historia', 'history'],
        ['why do you break so often', 'bugs'], ['¿por qué fallas tanto?', 'bugs'],
        ['is it safe to touch you', 'risk'], ['what should I do with you', 'refactor'],
        ['hello there', 'summary'],
    ];
    for (const [question, intent] of cases) {
        assert.equal(intents.classifyQuestion(question).intent, intent, question);
    }
    assert.equal(intents.classifyQuestion('hello there').confident, false);
    assert.equal(intents.questionLang('ok'), 'en');
    assert.equal(intents.questionLang('ok', 'es'), 'es');
});

// ------------------------------------------------------------------ local answers

test('#996 local answers: first person, cite only existing facts, both languages', async () => {
    const dossier = await dossiers.readFileDossier(analysis, 'core/parser.ts', { now: NOW });
    const ids = new Set(dossier.facts.map((fact) => fact.id));
    for (const lang of ['en', 'es']) {
        for (const [intent, question] of Object.entries(intents.SUGGESTED_QUESTIONS[lang])) {
            const answer = local.answerLocally(dossier, question, lang);
            assert.equal(answer.intent, intent);
            assert.equal(answer.lang, lang);
            assert.equal(answer.source, 'local');
            assert.ok(answer.text.length > 20, `${lang} ${intent}: ${answer.text}`);
            assert.doesNotMatch(answer.text, /\bF\d+\b|undefined|NaN|\[object/, `${lang} ${intent}: ${answer.text}`);
            assert.ok(answer.cites.every((id) => ids.has(id)), `${lang} ${intent}`);
            assert.ok(answer.suggestions.length > 0);
        }
    }
    const why = local.answerLocally(dossier, 'Why are you so complex?');
    assert.equal(why.text, 'I am complex because my most complex function reaches a cyclomatic complexity of 31, and 4 of my functions are above the high-complexity threshold. My maintainability index is 42 of 100. That has a cost: 33% of my commits were bug fixes.');
    assert.deepEqual(why.cites, ['F2', 'F3', 'F6']);
    const quien = local.answerLocally(dossier, '¿Quién te conoce?', 'es');
    assert.match(quien.text, /^Ana López es quien más me ha escrito: 4 commits, el 67% de mi historia\. También me han trabajado Ben Ito \(2\); 2 personas en total\.$/);
    const historia = local.answerLocally(dossier, '¿Cómo has cambiado?', 'es');
    assert.match(historia.text, /Ana López me creó el 7 de noviembre de 2025/);
    assert.match(historia.text, /Antes me llamaba core\/lexer\.ts\./);
});

test('#996 a building without Git says so instead of inventing a story', async () => {
    const dossier = await dossiers.readFileDossier(analysis, 'core/parser.ts', { withHistory: false });
    assert.match(local.answerLocally(dossier, 'How have you changed?').text, /^I have no Git history here/);
    assert.match(local.answerLocally(dossier, '¿Quién te conoce?', 'es').text, /^Aquí no tengo historial de Git/);
    assert.match(local.answerLocally(dossier, 'Who depends on you?').text, /dependency graph is not ready/);
    assert.match(local.answerLocally(dossier, 'hello').text, /^I am parser\.ts, a TypeScript file of 820 lines and 31 functions\..*Ask me why I am complex/);
});

test('spoken dates and ages', () => {
    assert.equal(local.spokenDate(Date.UTC(2025, 2, 12), 'en'), '12 March 2025');
    assert.equal(local.spokenDate(Date.UTC(2025, 2, 12), 'es'), '12 de marzo de 2025');
    assert.equal(local.spokenAgo(0, 'es'), 'hoy');
    assert.equal(local.spokenAgo(1, 'es'), 'hace 1 día');
    assert.equal(local.spokenAgo(90, 'es'), 'hace 3 meses');
    assert.equal(local.spokenAgo(800, 'en'), '2 years ago');
});

// ------------------------------------------------------------------ AI answers

test('#998 AI answers are checked against the dossier', async () => {
    const dossier = await dossiers.readFileDossier(analysis, 'core/parser.ts', { now: NOW });
    const ok = ai.parseBuildingAiAnswer('Sure: {"answer": "I grew complex in **March** [F2, F4] because Ben added expressions (F7).", "cites": ["F2", "F99"], "followUps": ["Who is Ben?"]}', dossier, 'why so complex', 'en', 'Claude Code');
    assert.equal(ok.text, 'I grew complex in March because Ben added expressions.');
    assert.deepEqual(ok.cites, ['F2', 'F4', 'F7']);
    assert.deepEqual(ok.unsupported, ['F99']);
    assert.deepEqual(ok.suggestions, ['Who is Ben?']);
    assert.equal(ok.provider, 'Claude Code');
    assert.equal(ai.parseBuildingAiAnswer('no json here', dossier, 'q', 'en'), null);
    assert.equal(ai.parseBuildingAiAnswer('{"answer": "Trust me.", "cites": ["F42"]}', dossier, 'q', 'en'), null, 'an answer citing no real fact is refused');
    const prompt = ai.buildBuildingAskPrompt(dossier, '¿Por qué?', 'es', [{ question: 'hola', answer: 'Soy parser.ts.' }]);
    assert.match(prompt, /^Answer language: Spanish\.\nYou are the file core\/parser\.ts\./);
    assert.match(prompt, /F1 \[size\]/);
    assert.match(prompt, /Q: hola\nA \(you\): Soy parser\.ts\./);
    assert.doesNotMatch(prompt, /line 0/, 'file contents are never sent');
});

test('#998 askBuilding: local only, local then AI, and every AI failure falls back to the local answer', async () => {
    talk.clearBuildingTalkCache();
    const request = { path: 'core/parser.ts', question: 'Why are you so complex?', lang: 'en', ai: false, turns: [] };
    let calls = 0;
    const never = async () => { calls += 1; return { ok: true, text: '{}', provider: 'x' }; };
    const plain = await talk.askBuilding({ analysisRoot: analysis, request, interpretWithAi: never, now: NOW });
    assert.equal(plain.stage, 'final');
    assert.equal(plain.answer.source, 'local');
    assert.equal(calls, 0, 'no AI without consent');

    const stages = [];
    let seenPrompt = null;
    const good = async (req) => { seenPrompt = req; return { ok: true, text: '{"answer": "Ben made me complex.", "cites": ["F5"]}', provider: 'Claude Code' }; };
    const answered = await talk.askBuilding({ analysisRoot: analysis, request: { ...request, ai: true }, interpretWithAi: good, now: NOW, onLocal: (result) => stages.push(result) });
    assert.equal(stages.length, 1);
    assert.equal(stages[0].stage, 'local');
    assert.equal(stages[0].pendingAi, true);
    assert.equal(answered.answer.source, 'ai');
    assert.equal(answered.answer.text, 'Ben made me complex.');
    assert.match(seenPrompt.system, /first person/);
    assert.equal(seenPrompt.schema.required[0], 'answer');

    const cases = [
        [undefined, /No AI is available/],
        [async () => ({ ok: false, reason: 'timeout', detail: 'slow' }), /did not answer in time: slow/],
        [async () => { throw new Error('crash'); }, /The AI failed: crash/],
        [async () => ({ ok: true, text: '{"answer":"x","cites":[]}', provider: 'p' }), /cited no fact/],
    ];
    for (const [interpretWithAi, reason] of cases) {
        const result = await talk.askBuilding({ analysisRoot: analysis, request: { ...request, ai: true }, interpretWithAi, now: NOW });
        assert.equal(result.answer.source, 'local');
        assert.match(result.answer.fallbackReason, reason);
    }
    const missing = await talk.askBuilding({ analysisRoot: analysis, request: { ...request, path: 'nope.ts' } });
    assert.deepEqual([missing.ok, missing.reason], [false, 'unknown-file']);
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-empty-'));
    const none = await talk.askBuilding({ analysisRoot: empty, request });
    assert.deepEqual([none.ok, none.reason], [false, 'no-analysis']);
    const markdown = talk.buildingTalkMarkdown(answered, 'Why?');
    assert.match(markdown, /^# parser\.ts\n\n> Why\?\n\nBen made me complex\./);
    assert.match(markdown, /## Based on\n- \*\*F5\*\* Authors/);
});

test('#998 request parsing: truncated, path traversal refused, turns kept to three', () => {
    assert.equal(talk.parseBuildingAskRequest({ requestId: 'r', path: '../etc/passwd', question: 'q' }), null);
    assert.equal(talk.parseBuildingAskRequest({ requestId: 'r', path: 'a.ts', question: '' }), null);
    const parsed = talk.parseBuildingAskRequest({
        requestId: 'r1', path: 'a.ts', question: 'x'.repeat(500), lang: 'es', ai: 'yes',
        turns: [1, 2, 3, 4].map((n) => ({ question: `q${n}`, answer: `a${n}` })),
    });
    assert.equal(parsed.question.length, 300);
    assert.equal(parsed.lang, 'es');
    assert.equal(parsed.ai, false, 'only a literal true consents');
    assert.deepEqual(parsed.turns.map((turn) => turn.question), ['q2', 'q3', 'q4']);
});

// ------------------------------------------------------------------ room handler

function sender(local = true, peerId = 'p1') {
    const sent = [];
    return { sent, peerId, local, send: (message) => sent.push(message) };
}

test('#1119 building-ask while paused: refused with reason "paused", nothing asked', async () => {
    talk.clearBuildingTalkCache();
    const me = sender();
    await bridge.handleBuildingAskMessage(me, { requestId: 'p', path: 'core/parser.ts', question: 'hi' }, { analysisRoot: analysis, folder: repo }, {});
    assert.deepEqual(me.sent.map((m) => [m.payload.requestId, m.payload.ok, m.payload.reason]), [['p', false, 'paused']]);
    assert.match(me.sent[0].payload.detail, /Ask This File is paused/);
});

test('#1000 building-ask: local peers only, answers that peer, local stage before the AI', () => withFeatureUnpaused('buildingTalk', async () => {
    talk.clearBuildingTalkCache();
    const roots = { analysisRoot: analysis, folder: repo };
    const guest = sender(false);
    // No host given, and none initialized: the refusal comes before anything is asked of it (#1166).
    await bridge.handleBuildingAskMessage(guest, { requestId: 'g', path: 'core/parser.ts', question: 'hi' }, roots);
    assert.deepEqual(guest.sent.map((m) => [m.type, m.payload.requestId, m.payload.ok, m.payload.reason]), [['building-answer', 'g', false, 'refused']]);

    const me = sender();
    const host = { interpretWithAi: async () => ({ ok: true, text: '{"answer":"I am fine.","cites":["F1"]}', provider: 'Claude Code' }) };
    await bridge.handleBuildingAskMessage(me, { requestId: 'r1', path: 'core/parser.ts', question: 'Who knows you?', lang: 'en', ai: true }, roots, host);
    assert.deepEqual(me.sent.map((m) => [m.payload.stage, m.payload.answer.source]), [['local', 'local'], ['final', 'ai']]);
    assert.ok(me.sent[1].payload.facts.length > 5);

    const bad = sender();
    await bridge.handleBuildingAskMessage(bad, { requestId: 'x' }, roots, host);
    assert.equal(bad.sent[0].payload.reason, 'failed');
    const nothing = sender();
    await bridge.handleBuildingAskMessage(nothing, { requestId: 'n', path: 'a.ts', question: 'q' }, { analysisRoot: null, folder: null }, host);
    assert.equal(nothing.sent[0].payload.reason, 'no-analysis');

    // One question at a time per peer.
    const busy = sender(true, 'p2');
    let release;
    const slow = { interpretWithAi: () => new Promise((resolve) => { release = () => resolve({ ok: false, reason: 'timeout', detail: '' }); }) };
    const first = bridge.handleBuildingAskMessage(busy, { requestId: 'a', path: 'core/parser.ts', question: 'hi', ai: true }, roots, slow);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await bridge.handleBuildingAskMessage(busy, { requestId: 'b', path: 'core/parser.ts', question: 'hi' }, roots, slow);
    release();
    await first;
    assert.ok(busy.sent.some((m) => m.payload.requestId === 'b' && m.payload.reason === 'busy'));
}));

// ------------------------------------------------------------------ performance and edge cases

const inputs = out('agent-context', 'building-talk', 'analysisInputs.js');

test('analysis inputs: parsed once per version of the artefacts, re-read when one changes', async () => {
    inputs.clearAnalysisInputsCache();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-inputs-'));
    const write = (records) => fs.writeFileSync(path.join(root, 'data.json'), JSON.stringify(records));
    write([{ relativePath: 'a.ts', filePath: '/p/a.ts', codeLines: 10 }]);
    const first = await inputs.readAnalysisInputs(root);
    assert.equal(first.records.length, 1);
    assert.equal(await inputs.readAnalysisInputs(root), first, 'unchanged artefacts are not parsed again');
    // A re-analysis (another size) is read again.
    write([{ relativePath: 'a.ts', filePath: '/p/a.ts', codeLines: 10 }, { relativePath: 'b.ts', filePath: '/p/b.ts', codeLines: 5 }]);
    const second = await inputs.readAnalysisInputs(root);
    assert.notEqual(second, first);
    assert.equal(second.records.length, 2);
    // So is a forecast written later, and a new evolution movie.
    fs.mkdirSync(path.join(root, 'forecast'));
    fs.writeFileSync(path.join(root, 'forecast', 'forecast.json'), JSON.stringify({ schemaVersion: 1, files: [] }));
    const third = await inputs.readAnalysisInputs(root);
    assert.notEqual(third, second);
    assert.ok(third.forecast);
    fs.mkdirSync(path.join(root, 'evolution', 'revision-2'), { recursive: true });
    fs.writeFileSync(path.join(root, 'evolution', 'revision-2', 'manifest.json'), JSON.stringify({ frames: [{ label: 'x' }], anomalies: [] }));
    const fourth = await inputs.readAnalysisInputs(root);
    assert.equal(fourth.movie.revision, 2);
    assert.equal(await inputs.readAnalysisInputs(root), fourth);
});

test('analysis inputs: a folder without an analysis is refused and not remembered', async () => {
    inputs.clearAnalysisInputsCache();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-noanalysis-'));
    await assert.rejects(inputs.readAnalysisInputs(root), /No Code-XR analysis/);
    fs.writeFileSync(path.join(root, 'data.json'), JSON.stringify([{ relativePath: 'a.ts' }]));
    assert.equal((await inputs.readAnalysisInputs(root)).records.length, 1);
});

test('analysis inputs: only the last few analysis folders stay parsed', async () => {
    inputs.clearAnalysisInputsCache();
    const roots = Array.from({ length: inputs.ANALYSIS_INPUTS_KEPT + 1 }, () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-many-'));
        fs.writeFileSync(path.join(root, 'data.json'), JSON.stringify([{ relativePath: 'a.ts' }]));
        return root;
    });
    const firstRead = await inputs.readAnalysisInputs(roots[0]);
    for (const root of roots.slice(1)) {
        await inputs.readAnalysisInputs(root);
    }
    assert.notEqual(await inputs.readAnalysisInputs(roots[0]), firstRead, 'the oldest folder was dropped and read again');
});

test('file history: paths with spaces and accents, binary files and an analysed sub-folder of the repository', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-talk-edge-'));
    const folder = path.join(dir, 'sub dir', 'ñandú');
    fs.mkdirSync(folder, { recursive: true });
    git(dir, ['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(folder, 'café módulo.ts'), 'a\n');
    fs.writeFileSync(path.join(folder, 'logo.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
    git(dir, ['add', '-A'], ANA, NOW - 20 * DAY);
    git(dir, ['commit', '-q', '-m', 'Add the module'], ANA, NOW - 20 * DAY);
    fs.appendFileSync(path.join(folder, 'café módulo.ts'), 'b\nc\n');
    fs.writeFileSync(path.join(folder, 'logo.bin'), Buffer.from([0, 9, 9, 9, 0, 255, 7]));
    git(dir, ['commit', '-q', '-am', 'fix: the module'], BEN, NOW - 2 * DAY);

    const accented = await history.readFileHistory(dir, 'sub dir/ñandú/café módulo.ts', { now: NOW });
    assert.equal(accented.status, 'ok');
    assert.deepEqual(accented.commits.map((commit) => [commit.subject, commit.added, commit.fix]), [['fix: the module', 2, true], ['Add the module', 1, false]]);
    assert.equal(accented.recent.fixes, 1);
    // The analysed folder is a sub-folder of the repository: Git runs there with a path relative to it.
    const nested = await history.readFileHistory(folder, 'café módulo.ts', { now: NOW });
    assert.equal(nested.commits.length, 2);
    // Git reports no line counts for a binary file: zero lines, never NaN.
    const binary = await history.readFileHistory(dir, 'sub dir/ñandú/logo.bin', { now: NOW });
    assert.equal(binary.commits.length, 2);
    for (const commit of binary.commits) {
        assert.ok(Number.isFinite(commit.added) && Number.isFinite(commit.deleted));
    }
});

test('function names: measured on demand beside Git when the host has no snapshot of the file', async () => {
    const calls = [];
    const measure = async (absolutePath, folder) => {
        calls.push([absolutePath, folder]);
        return [{ relativePath: 'core/parser.ts', functions: [
            { functionName: 'parseExpression', lineStart: 10, lineEnd: 80, lineCount: 70, complexity: 21, parameters: 2 },
            { functionName: 'peek', lineStart: 2, lineEnd: 4, lineCount: 3, complexity: 1, parameters: 0 },
        ] }];
    };
    const dossier = await dossiers.readFileDossier(analysis, 'core/parser.ts', { now: NOW, measureFunctions: measure });
    // data.json spells the analysed folder with forward slashes on every platform.
    assert.deepEqual(calls.map((call) => call.map((value) => path.resolve(value))), [[path.join(repo, 'core', 'parser.ts'), path.resolve(repo)]]);
    assert.match(dossiers.dossierText(dossier), /\[functions\] Most complex functions: parseExpression \(CCN 21, 70 lines, lines 10-80\); peek/);
    const answer = local.answerLocally(dossier, 'why are you so complex?', 'en');
    assert.match(answer.text, /parseExpression/);

    // A snapshot that already covers the file is used as is: nothing is measured.
    calls.length = 0;
    const snapshot = { files: [{ path: 'core/parser.ts', functions: [{ name: 'fromSnapshot', lineStart: 1, lineEnd: 9, lineCount: 9, complexity: 5, parameters: 1 }] }] };
    const covered = await dossiers.readFileDossier(analysis, 'core/parser.ts', { now: NOW, functions: async () => snapshot, measureFunctions: measure });
    assert.equal(calls.length, 0);
    assert.match(dossiers.dossierText(covered), /fromSnapshot/);
});

test('function names: a failing or slow measurement only leaves the names out', async () => {
    const failing = await dossiers.readFileDossier(analysis, 'core/parser.ts', { now: NOW, measureFunctions: async () => { throw new Error('no python'); } });
    assert.ok(!failing.facts.some((fact) => fact.topic === 'functions'));
    assert.ok(failing.facts.some((fact) => fact.topic === 'history'), 'the rest of the dossier is still there');
    const slow = await dossiers.measureFileFunctions(() => new Promise(() => {}), repo, 'core/parser.ts', 30);
    assert.equal(slow, null);
    const garbage = await dossiers.measureFileFunctions(async () => ({ success: false }), repo, 'core/parser.ts');
    assert.equal(garbage, null);
});
