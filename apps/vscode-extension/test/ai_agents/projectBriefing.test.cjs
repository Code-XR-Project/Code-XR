'use strict';

/**
 * The Project briefing (#646, docs/briefing/README.md): core/briefing merges
 * the Code Forecast, its Knowledge layer, the architecture smells and the
 * evolution anomalies into one ranked list. Scoring, de-duplication and
 * missing analyses run over the agent-context fixture analysis
 * (test/ai_agents/fixtures/agent-context) and small synthetic inputs; the
 * panel page, `get_project_briefing` and the VS Code command run here too.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeVscode, withFakeVscode } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const core = (folder, name) => require(path.join(projectRoot, 'out', 'core', folder, name));
const { buildProjectBriefing } = core('briefing', 'projectBriefing.js');
const { briefingLevel, singleOwnerIsNews } = core('briefing', 'briefingShared.js');
const { briefingText, briefingAgentPrompt } = core('briefing', 'briefingText.js');
const { briefingPageHtml, isBriefingAction } = core('briefing', 'briefingPage.js');
const { escapeHtml } = core('common', 'escapeHtml.js');
const { readRiskSources } = core('agent-context', 'riskLens.js');
// #1119: get_project_briefing is paused (not offered); its code is still tested from the full list.
const { ALL_ANALYSIS_QUERIES } = core('agent-context', 'analysisQueries.js');
const findQuery = (name) => ALL_ANALYSIS_QUERIES.find((query) => query.name === name);
const { BRIEFING_STRINGS, BRIEFING_LOCALES, briefingLocaleOf, briefingStrings } = core('briefing', 'briefingLocale.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'agent-context');
const sourcesPromise = readRiskSources(FIXTURE);
const clone = (value) => JSON.parse(JSON.stringify(value));

// ------------------------------------------------------------------ synthetic inputs

function forecastFile(file, weather, extra = {}) {
    return {
        path: file, loc: 100, complexity: 5, pChange: weather === 'clear' ? 0.02 : 0.3, pFix: weather === 'storm' ? 0.4 : 0.05,
        rankChange: 1, rankFix: 1, weather, recent: { changes: 1, fixes: 0, authors: 1, churn: 10, idle: 0 },
        reasons: { change: [], fix: [] }, ...extra,
    };
}

function forecastOf(files, knowledge) {
    return {
        schemaVersion: 1, status: 'ready', generatedAt: 0, rootName: 'demo', revision: 1,
        history: { commits: 100, windowedCommits: 90, windows: 9, windowSize: 10, fixCommits: 20, authors: 3, bulkCommits: 0, firstCommitAt: null, lastCommitAt: null, head: 'abcdef1234' },
        features: [], models: null, files, top: { change: [], fix: [] }, metricsSource: 'analysis',
        ...(knowledge ? { knowledge } : {}),
    };
}

const singleOwner = { owners: [{ author: 0, share: 0.9, doa: 1, significant: true }], main: 0, orphaned: false, activeOwners: 1 };
const twoOwners = { owners: [{ author: 0, share: 0.5, doa: 1, significant: true }, { author: 1, share: 0.5, doa: 1, significant: true }], main: 0, orphaned: false, activeOwners: 2 };

function knowledgeOf(files, singleOwnerCount, truck = 3) {
    return {
        model: 'doa-recency', inactiveWindows: 3, halfLifeWindows: 3, threshold: 0.75, activeSince: null,
        authors: [{ name: 'Ann Lee', initials: 'A.L.', commits: 50, lastCommitAt: 1, active: true, files: 3, owned: 3 }, { name: 'Bob Diaz', initials: 'B.D.', commits: 40, lastCommitAt: 1, active: true, files: 3, owned: 1 }],
        files, orphaned: 0, singleOwner: singleOwnerCount,
        truckFactor: { value: truck, authors: [0], orphanedShare: 0.6, classic: { value: truck, authors: [0] } },
    };
}

function cycleGraph(members, severity = 'high') {
    return {
        nodes: members.map((file) => ({ id: `n:${file}`, relativePath: file })),
        architectureSmells: {
            version: 1, relationKinds: ['import'], thresholds: { hubFanIn: 5, sdpMinimumGap: 0.2 },
            summary: { modules: members.length, dependencies: members.length, cycles: 1, modulesInCycles: members.length, hubs: 0, sdpViolations: 0, totalSmells: 1 },
            smells: [{ id: 'cycle:1', kind: 'cycle', severity, score: 1, title: 'Cycle', explanation: 'loop', nodeIds: members.map((file) => `n:${file}`), edges: [], loop: members.map((file) => `n:${file}`), metrics: {} }],
            stability: {},
        },
    };
}

// ------------------------------------------------------------------ scoring and de-duplication

test('#646 the fixture briefing: one card per file with every reason, worst first, a headline that leads with it', async () => {
    const briefing = buildProjectBriefing(await sourcesPromise);
    const cart = briefing.items.filter((item) => item.title === 'core/cart.ts');
    assert.equal(cart.length, 1, 'a file several analyses point at is ONE item');
    assert.equal(briefing.items[0].id, 'file:core/cart.ts');
    assert.equal(briefing.items[0].level, 'HIGH');
    assert.deepEqual([...briefing.items[0].sources].sort(), ['forecast', 'history', 'metrics', 'smells']);
    assert.deepEqual(briefing.items[0].reasons.map((reason) => reason.label).slice(0, 2), ['storm', 'in a cycle']);
    assert.equal(briefing.items[0].xrMode, 'forecast');
    assert.equal(briefing.items[0].path, 'core/cart.ts');
    assert.ok(briefing.items.some((item) => item.kind === 'cycle' && item.related.includes('core/pricing.ts')), 'the cycle is an item of its own');
    assert.ok(briefing.items.some((item) => item.kind === 'event' && item.xrMode === 'evolution'));
    assert.ok(briefing.items.some((item) => item.kind === 'author' && /Truck factor 2/.test(item.title)));
    assert.deepEqual(briefing.items.map((item) => item.rank), briefing.items.map((_, index) => index + 1));
    for (let index = 1; index < briefing.items.length; index++) {
        assert.ok(briefing.items[index - 1].score >= briefing.items[index].score, 'sorted by score');
    }
    assert.equal(briefing.headline.health, 'act');
    assert.match(briefing.headline.title, /^\d+ things? needs? attention today$/);
    assert.match(briefing.headline.summary, /^Start with core\/cart\.ts: storm, in a cycle/);
    assert.deepEqual(briefing.missing, []);
    assert.equal(briefing.projectName, 'shop');
    assert.equal(briefing.analyses.length, 4);
    assert.ok(briefing.analyses.every((line) => line.available));
});

test('#646 convergence: a storm in a cycle that one person knows outranks a storm alone', () => {
    const files = [
        forecastFile('a/converged.ts', 'storm', { knowledge: singleOwner }),
        forecastFile('b/alone.ts', 'storm', { knowledge: twoOwners }),
        forecastFile('c/other.ts', 'clear', { knowledge: twoOwners }),
        forecastFile('c/more.ts', 'clear', { knowledge: twoOwners }),
    ];
    const briefing = buildProjectBriefing({
        records: [], forecast: forecastOf(files, knowledgeOf(4, 1)), graph: cycleGraph(['a/converged.ts', 'c/other.ts'], 'medium'), movie: null,
    });
    const converged = briefing.items.find((item) => item.id === 'file:a/converged.ts');
    const alone = briefing.items.find((item) => item.id === 'file:b/alone.ts');
    assert.ok(converged.rank < alone.rank);
    assert.deepEqual([...converged.sources].sort(), ['forecast', 'knowledge', 'smells']);
    // storm 3 + cycle (medium) 2 + one owner 1 + 2 extra analyses = 8; the lone storm is 3.
    assert.equal(converged.score, 8);
    assert.equal(alone.score, 3);
    assert.equal(converged.level, 'HIGH');
    assert.equal(alone.level, 'MEDIUM');
    assert.match(converged.reasons.find((reason) => reason.source === 'knowledge').text, /Only one active person knows it: Ann Lee \(A\.L\.\), 90%/);
});

test('#646 on a one-person project "one owner" is not repeated on every card: the truck factor says it once', () => {
    const files = ['a.ts', 'b.ts', 'c.ts'].map((file) => forecastFile(file, 'rain', { knowledge: singleOwner }));
    const knowledge = knowledgeOf(3, 3, 1);
    assert.equal(singleOwnerIsNews(knowledge), false);
    const briefing = buildProjectBriefing({ records: [], forecast: forecastOf(files, knowledge), graph: null, movie: null });
    assert.ok(briefing.items.every((item) => item.kind !== 'file' || item.reasons.every((reason) => reason.label !== 'one owner')));
    const truck = briefing.items.find((item) => item.kind === 'author');
    assert.equal(truck.score, 5);
    assert.match(truck.reasons[0].text, /Truck factor 1: if Ann Lee \(A\.L\.\) left, 60% of the files would have no active owner/);
});

test('#646 orphaned knowledge counts half on a quiet file, a weak bug-fix model makes a storm weigh less', () => {
    const orphaned = { owners: [{ author: 1, share: 1, doa: 1, significant: true }], main: 1, orphaned: true, activeOwners: 0 };
    const forecast = forecastOf([forecastFile('busy.ts', 'rain', { knowledge: orphaned }), forecastFile('quiet.ts', 'clear', { knowledge: orphaned })], knowledgeOf(2, 0));
    const briefing = buildProjectBriefing({ records: [], forecast, graph: null, movie: null });
    const busy = briefing.items.find((item) => item.id === 'file:busy.ts');
    assert.equal(busy.reasons.find((reason) => reason.label === 'orphaned').weight, 2);
    assert.equal(busy.score, 5, 'rain 2 + orphaned 2 + one extra analysis');
    assert.equal(briefing.items.find((item) => item.id === 'file:quiet.ts'), undefined, 'a quiet orphan alone stays under the bar');
    const weak = forecastOf([forecastFile('s.ts', 'storm')]);
    weak.models = { fix: { backtest: { auc: 0.5, precisionAt10: 0.1, baseline: { name: 'recent', auc: 0.7, precisionAt10: 0.3 } } }, change: { backtest: null } };
    const storm = buildProjectBriefing({ records: [], forecast: weak, graph: null, movie: null }).analyses[0];
    assert.match(storm.text, /the bug-fix model is weak/);
});

test('#646 the metrics only amplify a file another analysis flagged', async () => {
    const sources = await sourcesPromise;
    const briefing = buildProjectBriefing({ ...sources, forecast: null, graph: null, movie: null });
    assert.deepEqual(briefing.items, [], 'complexity alone is get_hotspots, not a briefing card');
    assert.equal(briefing.headline.health, 'calm');
    assert.equal(briefing.headline.title, 'No analysis to brief from yet');
});

// ------------------------------------------------------------------ missing analyses

test('#646 every analysis is optional: each missing one is named, the rest still briefs', async () => {
    const sources = await sourcesPromise;
    const noForecast = buildProjectBriefing({ ...sources, forecast: null });
    // #1113: Code Forecast is paused, so its absence is not "missing" and its two analysis lines are left out.
    assert.deepEqual(noForecast.missing, []);
    assert.ok(noForecast.items.length > 0);
    assert.ok(noForecast.items.every((item) => !item.sources.includes('forecast') && !item.sources.includes('knowledge')));
    assert.equal(noForecast.analyses.find((line) => line.source === 'forecast'), undefined);
    const onlyHistory = buildProjectBriefing({ records: sources.records, forecast: null, graph: null, movie: sources.movie });
    assert.equal(onlyHistory.missing.length, 1); // #1113: graph only (the paused forecast is not missing)
    assert.ok(onlyHistory.items.every((item) => item.sources.every((source) => source === 'history' || source === 'metrics')));
    const old = clone(sources.forecast);
    delete old.knowledge;
    const preKnowledge = buildProjectBriefing({ ...sources, forecast: old });
    assert.match(preKnowledge.analyses.find((line) => line.source === 'knowledge').text, /predates the Knowledge layer/);
    assert.ok(!preKnowledge.items.some((item) => item.kind === 'author'));
    const insufficient = buildProjectBriefing({ ...sources, forecast: { ...clone(sources.forecast), status: 'insufficient-history', message: 'Only 3 commits.' } });
    assert.equal(insufficient.analyses[0].text, 'Only 3 commits.');
    const nothing = buildProjectBriefing({ records: [], forecast: null, graph: null, movie: null });
    assert.deepEqual(nothing.items, []);
    assert.equal(nothing.missing.length, 2); // #1113: graph and movie
});

// ------------------------------------------------------------------ determinism, limit, diversity

test('#646 deterministic, limited, and a project-level item is never crowded out by files', async () => {
    const sources = await sourcesPromise;
    assert.deepEqual(buildProjectBriefing(sources), buildProjectBriefing(clone(sources)));
    const one = buildProjectBriefing(sources, { limit: 1 });
    assert.ok(one.items.length >= 1);
    assert.equal(one.items[0].id, 'file:core/cart.ts');
    assert.equal(buildProjectBriefing(sources, { limit: 999 }).items.length, buildProjectBriefing(sources).candidates);
    const files = Array.from({ length: 12 }, (_, index) => forecastFile(`f${String(index).padStart(2, '0')}.ts`, 'storm'));
    const busy = buildProjectBriefing({ records: [], forecast: forecastOf(files), graph: cycleGraph(['x.ts', 'y.ts']), movie: null }, { limit: 5 });
    assert.equal(busy.items.length, 5);
    assert.ok(busy.items.some((item) => item.kind === 'cycle'), 'the best cycle takes the last file\'s place');
    assert.deepEqual(busy.items.filter((item) => item.kind === 'file').map((item) => item.id), ['file:f00.ts', 'file:f01.ts', 'file:f02.ts', 'file:f03.ts'], 'ties broken by id');
    assert.equal(briefingLevel(6), 'HIGH');
    assert.equal(briefingLevel(3), 'MEDIUM');
    assert.equal(briefingLevel(2.5), 'LOW');
});

// ------------------------------------------------------------------ text, page, query

test('#646 the agent text and the per-card prompt say what the panel shows', async () => {
    const briefing = buildProjectBriefing(await sourcesPromise);
    const text = briefingText(briefing);
    assert.match(text, /^Project briefing of shop at abc1234: \d+ things? needs? attention today\./);
    assert.match(text, /- Forecast: 1 storm and 1 rain among 6 files/);
    assert.match(text, /1\. \[HIGH, score \d+(\.\d)?\] core\/cart\.ts \(file; Forecast \+ /);
    assert.match(text, /Today: It attracts bug fixes/);
    assert.match(text, /call get_file_risk with its path/);
    const cycle = briefing.items.find((item) => item.kind === 'cycle');
    const prompt = briefingAgentPrompt(cycle, briefing);
    assert.match(prompt, /ranks this #\d+ \(HIGH|MEDIUM\)/);
    assert.match(prompt, /Files: core\/cart\.ts, core\/pricing\.ts\./);
    assert.match(prompt, /get_architecture_smells kind="cycle"/);
    assert.match(briefingAgentPrompt(briefing.items[0], briefing), /Call get_file_risk for it first\./);
});

test('#646 the panel page: nonce CSP, no inline styles, escaped text, one card per item, valid actions only', async () => {
    const sources = await sourcesPromise;
    const forecast = clone(sources.forecast);
    forecast.rootName = '<shop & co>';
    const briefing = buildProjectBriefing({ ...sources, forecast });
    const html = briefingPageHtml(briefing, { nonce: 'abc123', builtAt: '2026-12-10 08:00' });
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /content="default-src 'none'; style-src 'nonce-abc123'; script-src 'nonce-abc123';"/);
    assert.doesNotMatch(html, /\sstyle="/, 'the CSP refuses style attributes');
    assert.doesNotMatch(html, /<shop & co>/);
    assert.ok(html.includes(escapeHtml('<shop & co>')));
    assert.equal((html.match(/<li class="card /g) ?? []).length, briefing.items.length);
    assert.match(html, /data-action="open" data-item="file:core\/cart\.ts"/);
    assert.match(html, /data-action="xr" data-item="cycle:/);
    assert.match(html, /var\(--vscode-editor-background, var\(--bf-bg\)\)/, 'VS Code theme first, own light/dark fallbacks');
    assert.match(html, /prefers-color-scheme: dark/);
    assert.doesNotMatch(html, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u, 'no emoji (uiPolicy)');
    assert.ok(isBriefingAction({ type: 'briefing-action', action: 'open', itemId: 'file:core/cart.ts' }, briefing));
    assert.ok(isBriefingAction({ type: 'briefing-action', action: 'refresh' }, briefing));
    assert.ok(isBriefingAction({ type: 'briefing-action', action: 'tour' }, briefing), '#646: Tour in XR is about the whole briefing');
    assert.ok(!isBriefingAction({ type: 'briefing-action', action: 'open', itemId: 'file:not-there.ts' }, briefing));
    assert.ok(!isBriefingAction({ type: 'briefing-action', action: 'rm -rf' }, briefing));
    assert.ok(!isBriefingAction({ type: 'briefing-action', action: 'open' }, briefing), 'open needs an item');
    assert.ok(!isBriefingAction(null));
    const empty = briefingPageHtml(buildProjectBriefing({ records: [], forecast: null, graph: null, movie: null }), { nonce: 'n' });
    assert.match(empty, /Nothing crosses the briefing(?:'|&#39;)s bar/); // catalogue copy is escaped like every other string
    assert.match(empty, /Not available yet:/);
});

test('#646 get_project_briefing: the same briefing for agents, through the shared queries', async () => {
    const query = findQuery('get_project_briefing');
    assert.ok(query);
    assert.equal(query.parameters.properties.limit.type, 'integer');
    const text = await query.run({ limit: 3 }, FIXTURE);
    assert.equal(text, briefingText(buildProjectBriefing(await sourcesPromise, { limit: 3 })));
    assert.match(text, /Ranked items \(3 of \d+ above the bar/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-briefing-'));
    try {
        fs.copyFileSync(path.join(FIXTURE, 'data.json'), path.join(dir, 'data.json'));
        const bare = await query.run({}, dir);
        assert.match(bare, /No analysis to brief from yet/);
        assert.doesNotMatch(bare, /Code Forecast/); // #1113: paused, never pointed at
        await assert.rejects(query.run({}, path.join(dir, 'nothing')), /No Code-XR analysis is open/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ------------------------------------------------------------------ VS Code command

test('#646 the VS Code command picks the live analysis, shows the shared page and maps its actions', async () => {
    const panels = [];
    const opened = [];
    const drafts = [];
    const fake = createFakeVscode({
        overrides: {
            ViewColumn: { One: 1, Active: -1, Beside: -2 },
            window: {
                createWebviewPanel: (viewType, title) => {
                    const listeners = [];
                    const panel = {
                        viewType, title,
                        webview: { html: '', onDidReceiveMessage: (listener) => { listeners.push(listener); return { dispose() {} }; } },
                        reveal() {}, onDidDispose() { return { dispose() {} }; },
                        send: async (message) => { listeners.forEach((listener) => listener(message)); await new Promise((resolve) => setImmediate(resolve)); },
                    };
                    panels.push(panel);
                    return panel;
                },
                showTextDocument: async (uri) => { opened.push(uri.fsPath); },
            },
            workspace: { workspaceFolders: [] },
        },
    });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const { showProjectBriefing, pickBriefingTarget } = requireOut('features/ai-agents/services/briefingPanel.js');
        const root = path.resolve('/work/shop/src');
        const sessions = [{ targetPath: root, targetType: 'directory', status: 'monitoring', staticDir: FIXTURE, startedAt: 1 }];
        assert.deepEqual(pickBriefingTarget([path.resolve('/work/shop')], sessions, () => true), { analysisDir: path.resolve(FIXTURE), targetRoot: root });
        assert.equal(pickBriefingTarget([path.resolve('/elsewhere')], sessions, () => true)?.targetRoot, root, 'any live analysis when no workspace folder has one');
        assert.equal(pickBriefingTarget([path.resolve('/work/shop')], [], () => true), null);

        await showProjectBriefing({ sessions: () => [], deliverDraft: async () => undefined });
        assert.equal(panels.length, 0);
        assert.match(fake.messages.at(-1).message, /nothing to brief from/);

        await showProjectBriefing({ sessions: () => sessions, deliverDraft: async (text, what) => { drafts.push({ text, what }); } });
        assert.equal(panels.length, 1);
        assert.equal(panels[0].title, 'Project Briefing');
        assert.match(panels[0].webview.html, /data-item="file:core\/cart\.ts"/);
        await panels[0].send({ type: 'briefing-action', action: 'open', itemId: 'file:core/cart.ts' });
        assert.deepEqual(opened, [path.join(root, 'core', 'cart.ts')]);
        await panels[0].send({ type: 'briefing-action', action: 'xr', itemId: 'file:core/cart.ts' });
        const reveal = fake.executedCommands.find((call) => call.id === 'codeXR.analysis.revealInScene');
        assert.deepEqual(reveal.args[1], { mode: 'forecast' });
        // #646: a cycle item opens the dependency graph, a history event the project evolution.
        for (const [kind, mode] of [['cycle', 'dependency-graph'], ['event', 'evolution']]) {
            const itemId = panels[0].webview.html.match(new RegExp(`data-item="(${kind}:[^"]*)"`))?.[1];
            assert.ok(itemId, `the fixture briefing has a ${kind} item`);
            await panels[0].send({ type: 'briefing-action', action: 'xr', itemId });
            assert.deepEqual(fake.executedCommands.filter((call) => call.id === 'codeXR.analysis.revealInScene').at(-1).args[1], { mode });
        }
        // #646: Tour in XR goes through the same reveal command, anchored on the first item with a file.
        // #1113: the Briefing tour runs in the Code Forecast, which is paused: no Tour button.
        assert.doesNotMatch(panels[0].webview.html, /data-action="tour"/);
        await panels[0].send({ type: 'briefing-action', action: 'agent', itemId: 'file:core/cart.ts' });
        assert.match(drafts[0].text, /core\/cart\.ts/);
        assert.equal(drafts[0].what, 'briefing item #1');
        await panels[0].send({ type: 'briefing-action', action: 'copy' });
        assert.match(fake.clipboard, /^Project briefing of shop/);
        await panels[0].send({ type: 'briefing-action', action: 'unknown' });
        assert.equal(drafts.length, 1);
    });
});

test('#654 the headline carries the health timeline\'s trend, in the text and the page', () => {
    const files = [forecastFile('a.ts', 'storm')];
    const health = { model: 'replay-v1', windows: [3, 3, 2, 1].map((truckFactor, window) => ({ window, truckFactor, orphaned: 0, singleOwner: 1, storms: null })) };
    const briefing = buildProjectBriefing({ records: [], forecast: { ...forecastOf(files, knowledgeOf([], 0, 1)), health }, graph: null, movie: null });
    assert.equal(briefing.headline.trend, 'Truck factor went 3 -> 1 in the last 3 windows (worse)');
    assert.match(briefingText(briefing), /\nTrend: Truck factor went 3 -> 1 in the last 3 windows \(worse\)\.\n/);
    assert.match(briefingPageHtml(briefing, { nonce: 'n', cspSource: 'vscode-resource:' }), /<p class="trend trend-worse" data-trend="worse">Trend: Truck factor went 3 -&#62; 1 in the last 3 windows \(worse\)<\/p>/);
    const better = { model: 'replay-v1', windows: [1, 2].map((truckFactor, window) => ({ window, truckFactor, orphaned: 0, singleOwner: 1, storms: null })) };
    assert.match(briefingPageHtml(buildProjectBriefing({ records: [], forecast: { ...forecastOf(files), health: better }, graph: null, movie: null }), { nonce: 'n', cspSource: 'x' }), /data-trend="better"/);
    const without = buildProjectBriefing({ records: [], forecast: forecastOf(files), graph: null, movie: null });
    assert.equal(without.headline.trend, null, 'a forecast from before #654: no trend');
    assert.doesNotMatch(briefingText(without), /Trend:/);
});

// ------------------------------------------------------------------ N29: Spanish end to end

/** Every leaf of a catalogue: `path -> typeof` (and the arity of a function). */
function catalogueShape(value, prefix = '') {
    if (typeof value === 'function') { return { [prefix]: `function/${value.length}` }; }
    if (Array.isArray(value)) { return { [prefix]: `array/${value.length}` }; }
    if (value && typeof value === 'object') {
        return Object.assign({}, ...Object.keys(value).sort().map((key) => catalogueShape(value[key], prefix ? `${prefix}.${key}` : key)));
    }
    return { [prefix]: typeof value };
}

test('N29 the catalogue: both locales have every key, with the same types and function arities, and no empty string', () => {
    assert.deepEqual([...BRIEFING_LOCALES], ['en', 'es']);
    const en = catalogueShape(BRIEFING_STRINGS.en);
    const es = catalogueShape(BRIEFING_STRINGS.es);
    assert.deepEqual(Object.keys(es), Object.keys(en), 'the same keys in both locales');
    assert.deepEqual(es, en, 'the same types and arities');
    assert.ok(Object.keys(en).length > 100, `the whole user-facing surface is in the catalogue (${Object.keys(en).length} leaves)`);
    const strings = (value) => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
    for (const locale of BRIEFING_LOCALES) {
        assert.ok(strings(BRIEFING_STRINGS[locale]).every((text) => text.trim().length > 0), `${locale}: no empty string`);
    }
    assert.equal(briefingStrings('es'), BRIEFING_STRINGS.es);
    for (const [value, locale] of [['es', 'es'], ['es-ES', 'es'], ['es_MX', 'es'], ['ES-419', 'es'], ['en', 'en'], ['en-GB', 'en'], ['et', 'en'], ['eus', 'en'], ['', 'en'], [undefined, 'en'], [42, 'en']]) {
        assert.equal(briefingLocaleOf(value), locale, String(value));
    }
});

/** What must not change with the language: which items, in which order, with which evidence. */
function structureOf(briefing) {
    return {
        candidates: briefing.candidates,
        health: briefing.headline.health,
        trendDirection: briefing.headline.trendDirection,
        hasTrend: briefing.headline.trend !== null,
        missing: briefing.missing.length, // the names of the missing analyses are prose
        analyses: briefing.analyses.map((line) => [line.source, line.available]),
        items: briefing.items.map((item) => ({
            id: item.id, kind: item.kind, rank: item.rank, score: item.score, level: item.level, sources: item.sources,
            path: item.path, related: item.related, xrMode: item.xrMode,
            reasons: item.reasons.map((reason) => [reason.source, reason.key, reason.weight]),
        })),
    };
}

function spanishFixture() {
    const files = [forecastFile('core/cart.ts', 'storm'), forecastFile('core/pay.ts', 'rain'), forecastFile('ui/view.ts', 'cloud')];
    const health = { model: 'replay-v1', windows: [3, 3, 2, 1].map((truckFactor, window) => ({ window, truckFactor, orphaned: 0, singleOwner: 1, storms: null })) };
    return { records: [], forecast: { ...forecastOf(files, knowledgeOf([], 0, 1)), health }, graph: null, movie: null };
}

test('N29 buildProjectBriefing({ locale: "es" }): the same items, scores and evidence, Spanish words, untranslated paths', async () => {
    for (const inputs of [await sourcesPromise, spanishFixture()]) {
        const en = buildProjectBriefing(inputs);
        const es = buildProjectBriefing(inputs, { locale: 'es' });
        assert.equal(en.locale, 'en');
        assert.equal(es.locale, 'es');
        assert.deepEqual(structureOf(es), structureOf(en), 'only the words change');
        assert.ok(es.items.length > 0);
        assert.notEqual(es.headline.title, en.headline.title);
        for (const [index, item] of es.items.entries()) {
            for (const [r, reason] of item.reasons.entries()) {
                assert.notEqual(reason.text, en.items[index].reasons[r].text, `${item.id}: a Spanish reason`);
            }
            if (item.path) { assert.equal(item.path, en.items[index].path, 'paths are never translated'); }
            if (item.kind === 'file') { assert.equal(item.title, en.items[index].title, 'a file item is titled by its path'); }
        }
        // No English sentence leaks through the Spanish briefing (identifiers such as "truck factor" and SDP stay).
        const prose = JSON.stringify([es.headline, es.items.map((item) => [item.reasons.map((reason) => reason.text), item.advice]), es.analyses.map((line) => line.text)]);
        const leak = prose.match(/\b(?:the|files?|today|forecast|went|windows|because|before|would|change|unusual)\b/i);
        assert.equal(leak, null, `an English word in the Spanish briefing: ${leak?.[0]} in ${prose}`);
    }
    // Unknown locales fall back to English rather than failing.
    assert.equal(buildProjectBriefing(spanishFixture(), { locale: 'fr' }).locale, 'en');
});

test('N29 the Spanish headline trend (#654), text and page', () => {
    const es = buildProjectBriefing(spanishFixture(), { locale: 'es' });
    assert.equal(es.headline.trend, 'Truck factor: de 3 a 1 en las últimas 3 ventanas (peor)');
    assert.equal(es.headline.trendDirection, 'worse');
    const text = briefingText(es);
    assert.match(text, /\nTendencia: Truck factor: de 3 a 1 en las últimas 3 ventanas \(peor\)\.\n/);
    assert.match(text, /^Informe del proyecto demo en abcdef1: /);
    assert.match(text, /core\/cart\.ts/);
    const html = briefingPageHtml(es, { nonce: 'n', cspSource: 'x' });
    assert.match(html, /<html lang="es">/);
    assert.match(html, /<p class="trend trend-worse" data-trend="worse">Tendencia: Truck factor: de 3 a 1/);
    for (const label of ['Actualizar', 'Copiar para un agente', 'Abrir archivo', 'Ver en XR', 'Preguntar al agente', 'Hoy:']) {
        assert.ok(html.includes(escapeHtml(label)), `the Spanish page says "${label}"`);
    }
    assert.doesNotMatch(html, />(?:Refresh|Open file|Show in XR|Ask agent|Today:|Tour in XR)</, 'no English button or label left');
    assert.match(html, /data-path="core\/cart\.ts"|<code>core\/cart\.ts<\/code>|core\/cart\.ts/);
    const steady = { model: 'replay-v1', windows: [2, 2, 2].map((truckFactor, window) => ({ window, truckFactor, orphaned: 4, singleOwner: 1, storms: null })) };
    const same = buildProjectBriefing({ ...spanishFixture(), forecast: { ...spanishFixture().forecast, health: steady } }, { locale: 'es' });
    assert.ok(same.headline.trend === null || /se mantiene en/.test(same.headline.trend), same.headline.trend);
});

test('N29 the agent text: English by default, Spanish on request, the per-card prompt in the briefing\'s language', async () => {
    const sources = await sourcesPromise;
    const es = buildProjectBriefing(sources, { locale: 'es' });
    const item = es.items[0];
    const prompt = briefingAgentPrompt(item, es);
    assert.ok(prompt.includes(item.path ?? item.title), 'the prompt names the item untranslated');
    assert.notEqual(prompt, briefingAgentPrompt(buildProjectBriefing(sources).items[0], buildProjectBriefing(sources)));
    const query = findQuery('get_project_briefing');
    assert.deepEqual(query.parameters.properties.locale.enum, ['en', 'es']);
    assert.equal(await query.run({ limit: 3 }, FIXTURE), briefingText(buildProjectBriefing(sources, { limit: 3 })), 'English unless asked');
    const spanish = await query.run({ limit: 3, locale: 'es' }, FIXTURE);
    assert.equal(spanish, briefingText(buildProjectBriefing(sources, { limit: 3, locale: 'es' })));
    assert.match(spanish, /^Informe del proyecto/);
    assert.equal(await query.run({ limit: 3, locale: 'de' }, FIXTURE), briefingText(buildProjectBriefing(sources, { limit: 3 })), 'an unknown locale is English');
});

test('N29 the VS Code panel follows vscode.env.language; "Copy for an agent" stays English', async () => {
    const panels = [];
    const drafts = [];
    const fake = createFakeVscode({
        overrides: {
            ViewColumn: { One: 1, Active: -1, Beside: -2 },
            env: { language: 'es-ES' },
            window: {
                createWebviewPanel: (viewType, title) => {
                    const listeners = [];
                    const panel = {
                        viewType, title,
                        webview: { html: '', onDidReceiveMessage: (listener) => { listeners.push(listener); return { dispose() {} }; } },
                        reveal() {}, onDidDispose() { return { dispose() {} }; },
                        send: async (message) => { listeners.forEach((listener) => listener(message)); await new Promise((resolve) => setImmediate(resolve)); },
                    };
                    panels.push(panel);
                    return panel;
                },
            },
            workspace: { workspaceFolders: [] },
        },
    });
    await withFakeVscode(fake, async ({ requireOut }) => {
        const { showProjectBriefing, NO_BRIEFING_ANALYSIS } = requireOut('features/ai-agents/services/briefingPanel.js');
        assert.equal(NO_BRIEFING_ANALYSIS, BRIEFING_STRINGS.en.panel.noAnalysis);
        await showProjectBriefing({ sessions: () => [], deliverDraft: async () => undefined });
        assert.equal(fake.messages.at(-1).message, BRIEFING_STRINGS.es.panel.noAnalysis);
        const root = path.resolve('/work/shop/src');
        const sessions = [{ targetPath: root, targetType: 'directory', status: 'monitoring', staticDir: FIXTURE, startedAt: 1 }];
        await showProjectBriefing({ sessions: () => sessions, deliverDraft: async (text, what) => { drafts.push({ text, what }); } });
        assert.equal(panels[0].title, 'Informe del proyecto');
        assert.match(panels[0].webview.html, /<html lang="es">/);
        assert.match(panels[0].webview.html, /Copiar para un agente/);
        assert.match(panels[0].webview.html, /data-item="file:core\/cart\.ts"/, 'item ids are the same in every language');
        await panels[0].send({ type: 'briefing-action', action: 'agent' });
        assert.match(drafts[0].text, /^Informe del proyecto shop en /);
        assert.match(drafts[0].text, /Repasa conmigo este informe/);
        await panels[0].send({ type: 'briefing-action', action: 'copy' });
        assert.match(fake.clipboard, /^Project briefing of shop/, 'agents get the English text, as get_project_briefing returns it');
        assert.equal(fake.clipboard, briefingText({ ...buildProjectBriefing(await sourcesPromise), projectName: buildProjectBriefing(await sourcesPromise).projectName || 'shop' }));
    });
});
