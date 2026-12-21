'use strict';

/**
 * The risk lens (#637, docs/editor/risk-lens.md): the get_file_risk briefing
 * of core/agent-context as a CodeLens on line 1 of an analysed file. The
 * core half (titles, Markdown, agent prompt) runs over the fixture analysis
 * of the agent queries (test/ai_agents/fixtures/agent-context); the VS Code
 * half (features/ai-agents/services/riskLens.ts and its commands) runs
 * against fakeVscode.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const projectRoot = path.resolve(__dirname, '..', '..');
const out = (name) => require(path.join(projectRoot, 'out', 'core', 'agent-context', name));
const lens = out('riskLens.js');
const { fileRiskReport, fileRiskText, assessFileRisk } = out('riskReports.js');
const { pickAnalysisForFile } = out('sessionStatePicker.js');
// #1119: the risk lens is paused; its tests switch it back on around their body.
const { withFeatureUnpaused } = require(path.join(projectRoot, 'out', 'core', 'analysis', 'launch', 'pausedFeatures.js'));

const FIXTURE = path.join(__dirname, 'fixtures', 'agent-context');
const sourcesPromise = lens.readRiskSources(FIXTURE);

async function riskOf(file, change = {}) {
    const sources = { ...(await sourcesPromise), ...change };
    return lens.fileRiskOrNull(sources, file);
}

test('#637 the lens reads the SAME briefing as get_file_risk', async () => {
    const sources = await sourcesPromise;
    const risk = await riskOf('core/cart.ts');
    assert.equal(fileRiskText(risk), fileRiskReport({ ...sources, path: 'core/cart.ts' }));
    assert.deepEqual(risk.findings.map((finding) => finding.kind), ['forecast', 'cycle', 'complexity', 'anomaly', 'maintainability', 'size']);
    assert.equal(await riskOf('nope.ts'), null, 'a file the analysis does not know gets no lens');
    assert.throws(() => assessFileRisk({ ...sources, path: 'nope.ts' }), /not in this analysis/);
});

test('#637 lens titles: HIGH storm, MEDIUM rain, LOW hub, LOW calm, all with codicons and no emoji', async () => {
    const titles = {
        high: lens.riskLensTitle(await riskOf('core/cart.ts')),
        medium: lens.riskLensTitle(await riskOf('core/pricing.ts')),
        hub: lens.riskLensTitle(await riskOf('core/model.ts')),
        calm: lens.riskLensTitle(await riskOf('util/log.ts')),
    };
    assert.deepEqual(titles, {
        high: '$(zap) High risk · Storm: 41% bug-fix · in a dependency cycle · complex functions · unusual history · why?',
        medium: '$(sync) Medium risk · Rain: 48% change · in a dependency cycle · complex functions · why?',
        hub: '$(pass) Low risk · Clear: 2% bug-fix · hub · why?',
        calm: '$(pass) Low risk · Clear: 1% bug-fix · details',
    });
    for (const title of Object.values(titles)) {
        assert.doesNotMatch(title, /\p{Extended_Pictographic}/u);
    }
});

test('#637 without a forecast the lens says so and falls back to the level icon', async () => {
    const risk = await riskOf('core/cart.ts', { forecast: null });
    // #1113: with Code Forecast paused a missing forecast is not news: the title and the briefing leave it out.
    assert.equal(lens.riskLensTitle(risk), '$(warning) High risk · in a dependency cycle · complex functions · unusual history · why?');
    assert.doesNotMatch(lens.riskBriefingMarkdown(risk), /open the Forecast mode/);
    const medium = await riskOf('core/pricing.ts', { forecast: null, movie: null });
    assert.equal(lens.lensIcon(medium), '$(info)');
    assert.equal(lens.lensIcon({ forecast: { weather: 'clear' }, level: 'MEDIUM' }), '$(info)', 'a clear sky over a cycle is no "pass"');
    assert.equal(lens.riskLensTitle(await riskOf('util/log.ts', { forecast: null, graph: null, movie: null })), '$(pass) Low risk · details');
});

test('#637 tooltip, Markdown briefing and the agent prompt carry the reasons and the advice', async () => {
    const risk = await riskOf('core/cart.ts');
    const tooltip = lens.riskLensTooltip(risk);
    assert.match(tooltip, /^Code-XR risk of core\/cart\.ts: HIGH \(score 11\)/);
    assert.match(tooltip, /- Code Forecast storm: 41%/);
    const markdown = lens.riskBriefingMarkdown(risk);
    assert.match(markdown, /^# Code-XR risk: `core\/cart\.ts`/);
    assert.match(markdown, /## Be careful because\n\n- Code Forecast storm/);
    assert.match(markdown, /## Before editing\n\n- This file attracts bug fixes/);
    assert.match(markdown, /`get_file_risk`/);
    const prompt = lens.riskAgentPrompt(risk);
    assert.match(prompt, /^I am about to edit `core\/cart\.ts`\. Code-XR rates its risk HIGH/);
    assert.ok(prompt.includes(fileRiskText(risk)), 'the prompt embeds the briefing verbatim');
    assert.match(prompt, /Do not edit files yet\./);
    assert.equal(lens.findingLabel(risk.findings[0]), '$(zap) Code Forecast storm');
    assert.equal(lens.findingLabel(risk.findings.find((finding) => finding.kind === 'cycle')), '$(sync) In a dependency cycle');
});

test('#637 the analysis of a file: live folder analyses holding it, the widest first', () => {
    const root = path.resolve('/work/project');
    const session = (targetPath, extra = {}) => ({ targetPath, targetType: 'directory', status: 'monitoring', staticDir: `${targetPath}-static`, startedAt: 1, ...extra });
    const file = path.join(root, 'src', 'core', 'cart.ts');
    const picked = pickAnalysisForFile(file, [session(path.join(root, 'src')), session(root), session(path.resolve('/elsewhere'))], () => true);
    assert.deepEqual(picked, { analysisDir: `${root}-static`, targetRoot: root, relativePath: 'src/core/cart.ts' });
    assert.equal(pickAnalysisForFile(file, [session(root, { status: 'stopped' })], () => true), null, 'a closed analysis');
    assert.equal(pickAnalysisForFile(file, [session(root, { targetType: 'file' })], () => true), null, 'a file analysis');
    assert.equal(pickAnalysisForFile(file, [session(root)], () => false), null, 'no data.json yet');
    assert.equal(pickAnalysisForFile(path.resolve('/work/project-two/a.ts'), [session(root)], () => true), null, 'a sibling with the same prefix');
});

// ------------------------------------------------------------------ VS Code

function fakeEditorApi() {
    class Range { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } }
    class CodeLens { constructor(range, command) { this.range = range; this.command = command; } }
    const state = { provider: null, watchers: [], opened: [] };
    const fake = createFakeVscode({
        overrides: {
            Range, CodeLens,
            QuickPickItemKind: { Separator: -1, Default: 0 },
            RelativePattern: class { constructor(base, pattern) { Object.assign(this, { base, pattern }); } },
            languages: { registerCodeLensProvider: (_selector, value) => { state.provider = value; return { dispose() {} }; } },
            workspace: {
                createFileSystemWatcher: (pattern) => {
                    const listeners = {};
                    const on = (name) => (listener) => { listeners[name] = listener; return { dispose() {} }; };
                    const watcher = { pattern, listeners, onDidCreate: on('create'), onDidChange: on('change'), onDidDelete: on('delete'), dispose() { watcher.disposed = true; } };
                    state.watchers.push(watcher);
                    return watcher;
                },
                openTextDocument: async (options) => { state.opened.push(options); return options; },
            },
            window: { showTextDocument: async () => undefined },
        },
    });
    return { fake, state };
}

function sessionsHost(root) {
    const listeners = new Set();
    const host = {
        list: [{ targetPath: root, targetType: 'directory', status: 'monitoring', staticDir: FIXTURE, startedAt: 1 }],
        reads: 0,
        sessions: () => host.list,
        onSessionsChanged: (listener) => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
        hasData: () => true,
        readSources: (dir) => { host.reads += 1; return lens.readRiskSources(dir); },
        fire: () => listeners.forEach((listener) => listener()),
    };
    return host;
}

test('#637 in VS Code: a lens on line 1 of an analysed file, none elsewhere, none with the setting off', async () => {
    const { fake, state } = fakeEditorApi();
    await withFakeVscode(fake, async ({ requireOut }) => {
        const vscode = fake.vscode;
        const { registerRiskLens, SHOW_RISK_COMMAND } = requireOut('features/ai-agents/services/riskLens.js');
        const root = path.resolve('/work/shop');
        const host = sessionsHost(root);
        const context = fakeExtensionContext();
        registerRiskLens(context, host);
        const document = (file) => ({ uri: vscode.Uri.file(path.join(root, ...file.split('/'))), isDirty: false, lineCount: 40 });

        const lenses = await state.provider.provideCodeLenses(document('core/cart.ts'));
        assert.equal(lenses.length, 1);
        assert.deepEqual([lenses[0].range.start.line, lenses[0].command.command], [0, SHOW_RISK_COMMAND]);
        assert.match(lenses[0].command.title, /^\$\(zap\) High risk · Storm: 41% bug-fix/);
        assert.deepEqual(lenses[0].command.arguments, [document('core/cart.ts').uri.toString()]);
        assert.match(lenses[0].command.tooltip, /HIGH \(score 11\)/);
        assert.match((await state.provider.provideCodeLenses(document('core/pricing.ts')))[0].command.title, /^\$\(sync\) Medium risk/);
        assert.match((await state.provider.provideCodeLenses(document('util/log.ts')))[0].command.title, /^\$\(pass\) Low risk/);
        assert.deepEqual(await state.provider.provideCodeLenses(document('not/analysed.ts')), [], 'a file the analysis does not know');
        assert.deepEqual(await state.provider.provideCodeLenses({ uri: vscode.Uri.file(path.resolve('/elsewhere/a.ts')) }), [], 'outside the analysed folder');
        assert.equal(host.reads, 1, 'the analysis is read once for every file');
        assert.equal(state.watchers.length, 1);
        assert.equal(state.watchers[0].pattern.pattern, '{data.json,dependency-graph.json,forecast/forecast.json,evolution/*/manifest.json}');

        let fired = 0;
        state.provider.onDidChangeCodeLenses(() => { fired += 1; });
        await vscode.workspace.getConfiguration('codeXR.editor.riskLens').update('enabled', false);
        fake.fireConfigChange('codeXR.editor.riskLens.enabled');
        assert.equal(fired, 1, 'a setting change refreshes the lenses');
        assert.deepEqual(await state.provider.provideCodeLenses(document('core/cart.ts')), []);
        await vscode.workspace.getConfiguration('codeXR.editor.riskLens').update('enabled', true);
        await vscode.workspace.getConfiguration('codeXR.problems.metrics').update('showInEditor', false);
        assert.deepEqual(await state.provider.provideCodeLenses(document('core/cart.ts')), [], 'the metric lenses\' switch silences it too');
        context.subscriptions.forEach((item) => item.dispose());
    });
});

test('#637 in VS Code: no analysis, no lens; the lens follows the sessions and the analysis files, without polling', async () => {
    const { fake, state } = fakeEditorApi();
    await withFakeVscode(fake, async ({ requireOut }) => {
        const vscode = fake.vscode;
        const { registerRiskLens } = requireOut('features/ai-agents/services/riskLens.js');
        const root = path.resolve('/work/shop');
        const host = sessionsHost(root);
        const analysed = host.list;
        host.list = [];
        const context = fakeExtensionContext();
        const provider = registerRiskLens(context, host);
        const cart = { uri: vscode.Uri.file(path.join(root, 'core', 'cart.ts')) };
        let fired = 0;
        provider.onDidChangeCodeLenses(() => { fired += 1; });

        assert.deepEqual(await provider.provideCodeLenses(cart), [], 'no analysis open');
        assert.equal(host.reads, 0);

        host.list = analysed;
        host.fire();
        assert.equal(fired, 1, 'an analysis session change refreshes the lenses');
        assert.equal((await provider.provideCodeLenses(cart)).length, 1);
        assert.equal(host.reads, 1);

        state.watchers[0].listeners.change();
        assert.equal(fired, 2, 'a rewritten analysis file (the forecast appearing) refreshes the lenses');
        await provider.provideCodeLenses(cart);
        assert.equal(host.reads, 2, 'and is read again');
        await provider.provideCodeLenses(cart);
        assert.equal(host.reads, 2);

        host.list = [];
        host.fire();
        assert.deepEqual(await provider.provideCodeLenses(cart), [], 'the analysis closed');
        context.subscriptions.forEach((item) => item.dispose());
        assert.ok(state.watchers[0].disposed);
    });
});

test('#637 clicking the lens: reasons, precautions and the actions (Show in XR, Ask agent, briefing)', async () => {
    const { fake, state } = fakeEditorApi();
    await withFeatureUnpaused('fileRisk', () => withFakeVscode(fake, async ({ requireOut }) => {
        const vscode = fake.vscode;
        const { registerRiskLens } = requireOut('features/ai-agents/services/riskLens.js');
        const { getRiskLensCommandRegistrations, SHOW_RISK_IN_XR_COMMAND, ASK_ABOUT_FILE_RISK_COMMAND, NO_RISK_MESSAGE } = requireOut('features/ai-agents/commands/riskLensCommands.js');
        const commands = Object.fromEntries(getRiskLensCommandRegistrations().map((registration) => [registration.id, registration.handler]));
        assert.deepEqual(Object.keys(commands), ['codeXR.editor.riskLens.show', SHOW_RISK_IN_XR_COMMAND, ASK_ABOUT_FILE_RISK_COMMAND]);

        // Before activation, or for a file no analysis covers: a message, nothing else.
        await commands['codeXR.editor.riskLens.show'](vscode.Uri.file('/x.ts').toString());
        assert.deepEqual(fake.messages.map((message) => message.message), [NO_RISK_MESSAGE]);

        const root = path.resolve('/work/shop');
        const context = fakeExtensionContext();
        registerRiskLens(context, sessionsHost(root));
        const uri = vscode.Uri.file(path.join(root, 'core', 'cart.ts'));

        fake.queueAnswer(undefined);
        await commands['codeXR.editor.riskLens.show'](uri.toString());
        const pick = fake.dialogs.at(-1).options;
        assert.match(pick.options.title, /^Code-XR risk of core\/cart\.ts: HIGH · Storm: 41% bug-fix$/);
        const labels = pick.items.map((item) => item.label);
        assert.deepEqual(labels.slice(0, 2), ['Be careful because', '$(zap) Code Forecast storm']);
        assert.ok(labels.includes('Before editing'));
        assert.deepEqual(labels.slice(-4), ['Actions', '$(eye) Show in XR', '$(sparkle) Ask agent about this risk', '$(book) Open the full briefing']);
        assert.match(pick.items[1].detail, /41% chance of needing a bug fix/);

        // Show in XR: the Reveal in XR command, asked for the Code Forecast.
        fake.queueAnswer(pick.items.find((item) => item.action === 'xr'));
        await commands['codeXR.editor.riskLens.show'](uri.toString());
        const reveal = fake.executedCommands.at(-1);
        assert.equal(reveal.id, 'codeXR.analysis.revealInScene');
        assert.equal(reveal.args[0].fsPath, uri.fsPath);
        // #1113: Code Forecast is paused, so the file is shown in the analysis that is open.
        assert.deepEqual(reveal.args[1], {});

        // Ask agent: the prompt with the briefing, in a new editor and the clipboard.
        fake.queueAnswer(pick.items.find((item) => item.action === 'agent'));
        await commands['codeXR.editor.riskLens.show'](uri.toString());
        assert.match(fake.clipboard, /^I am about to edit `core\/cart\.ts`/);
        assert.deepEqual(state.opened.at(-1), { language: 'markdown', content: fake.clipboard });

        // The full briefing as Markdown.
        fake.queueAnswer(pick.items.find((item) => item.action === 'briefing'));
        await commands['codeXR.editor.riskLens.show'](uri.toString());
        assert.match(state.opened.at(-1).content, /^# Code-XR risk: `core\/cart\.ts`/);

        // The direct commands (palette, other callers) do the same without the list.
        fake.clipboard = '';
        await commands[ASK_ABOUT_FILE_RISK_COMMAND](uri);
        assert.match(fake.clipboard, /Code-XR rates its risk HIGH/);
        await commands[SHOW_RISK_IN_XR_COMMAND](uri);
        assert.deepEqual(fake.executedCommands.at(-1).args[1], {}); // #1113: forecast paused
        context.subscriptions.forEach((item) => item.dispose());
    }));
});

test('#637 the manifest contributes the setting and the three commands', () => {
    const manifest = JSON.parse(require('node:fs').readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    const setting = manifest.contributes.configuration.properties['codeXR.editor.riskLens.enabled'];
    assert.equal(setting.type, 'boolean');
    assert.equal(setting.default, true);
    assert.match(setting.markdownDescription, /get_file_risk/);
    const commands = new Map(manifest.contributes.commands.map((command) => [command.command, command]));
    for (const id of ['codeXR.editor.riskLens.show', 'codeXR.editor.riskLens.showInXR', 'codeXR.agents.askAboutFileRisk']) {
        assert.match(commands.get(id)?.title ?? '', /^Code-XR: /, id);
    }
    assert.equal(commands.get('codeXR.editor.riskLens.showInXR').enablement, 'codeXR.analysis.sceneRunning');
});
