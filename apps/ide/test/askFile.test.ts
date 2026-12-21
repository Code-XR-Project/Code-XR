import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearBuildingTalkCache } from '@codexr/core/agent-context/building-talk/buildingTalk';
import { askFile, toAskFileResult } from '../src/main/analysis/askFileService.ts';
import { RiskLensService } from '../src/main/analysis/riskLensService.ts';
import { toAskFileRequest, type AskFileResult } from '../src/shared/askFile.ts';
import { AskFileConversation, askFileLang, askFileSuggestions, askFileTabId, pathOfAskFileTab } from '../src/renderer/askFileModel.ts';

/** #1005: "Ask This File" in the IDE: the shared core's answer from the window's analysis, the tab's model. */

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-ask-file-'));
const project = path.join(base, 'project');
const analysis = path.join(base, 'analysis');

function git(args: string[], when: string): void {
    execFileSync('git', args, {
        cwd: project,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: base, GIT_AUTHOR_NAME: 'Ana López', GIT_AUTHOR_EMAIL: 'ana@example.com', GIT_COMMITTER_NAME: 'Ana López', GIT_COMMITTER_EMAIL: 'ana@example.com', GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
        stdio: 'ignore',
    });
}

fs.mkdirSync(path.join(project, 'src'), { recursive: true });
fs.mkdirSync(analysis, { recursive: true });
fs.writeFileSync(path.join(project, 'src', 'cart.ts'), 'export const a = 1;\n');
git(['init', '-q'], '2026-11-01T10:00:00Z');
git(['add', '.'], '2026-11-01T10:00:00Z');
git(['commit', '-q', '-m', 'Add the cart'], '2026-11-01T10:00:00Z');
fs.appendFileSync(path.join(project, 'src', 'cart.ts'), 'export const b = 2;\n');
git(['commit', '-q', '-am', 'Fix the cart total bug'], '2026-11-20T10:00:00Z');
fs.writeFileSync(path.join(analysis, 'data.json'), JSON.stringify([
    { filePath: path.join(project, 'src', 'cart.ts'), relativePath: 'src/cart.ts', fileName: 'cart.ts', language: 'TypeScript', totalLines: 120, codeLines: 100, functionCount: 6, maxComplexity: 14, highComplexityFunctions: 2, criticalComplexityFunctions: 0, averageMaintainabilityIndex: 60, cyclomaticComplexityNumber: 4 },
]));

const service = new RiskLensService({ analysisDir: () => analysis, workspaceRoot: () => project, notify: () => undefined });
// Its folder watcher keeps the process alive: closed (before the folder goes) even when an assertion fails first.
after(() => {
    service.dispose();
    fs.rmSync(base, { recursive: true, force: true });
});

describe('#1005 Ask This File in the IDE', () => {
    it('locates the file in the window analysis like the risk lens, and nothing outside it', async () => {
        const found = await service.fileOf(1, path.join(project, 'src', 'cart.ts'));
        // data.json spells the analysed folder with forward slashes on every platform.
        assert.deepEqual(found && { ...found, folder: path.resolve(found.folder) }, { analysisDir: analysis, folder: path.resolve(project), relativePath: 'src/cart.ts' });
        assert.equal(await service.fileOf(1, path.join(base, 'elsewhere.ts')), null);
    });

    it('answers locally from the analysis and Git, in the IDE language, with the cited facts first', async () => {
        const location = { analysisDir: analysis, folder: project, relativePath: 'src/cart.ts' };
        const result = await askFile(location, { question: '¿Por qué eres tan complejo?', lang: 'es', ai: false, turns: [] });
        assert.equal(result.ok, true);
        if (!result.ok) { return; }
        assert.equal(result.path, 'src/cart.ts');
        assert.equal(result.source, 'local');
        assert.match(result.answer, /complejidad ciclomática de 14/);
        assert.match(result.sourceLine, /sin red/);
        assert.ok(result.cited.length > 0);
        assert.ok(result.cited.every((fact) => !result.otherFacts.some((other) => other.id === fact.id)));
        const bugs = await askFile(location, { question: 'how many bugs have you had?', lang: 'en', ai: false, turns: [] });
        assert.ok(bugs.ok && /1 of my 2 commits look like bug fixes/.test(bugs.answer), bugs.ok ? bugs.answer : bugs.detail);
    });

    it('uses the AI only when the tab asked for it, and keeps the check of its citations', async () => {
        const location = { analysisDir: analysis, folder: project, relativePath: 'src/cart.ts' };
        let calls = 0;
        const interpret = async () => { calls += 1; return { ok: true as const, provider: 'Claude Code', text: JSON.stringify({ answer: 'My checkout grew complex [F2].', cites: ['F2', 'F99'] }) }; };
        await askFile(location, { question: 'why are you complex?', lang: 'en', ai: false, turns: [] }, interpret);
        assert.equal(calls, 0, 'off: no AI call');
        const result = await askFile(location, { question: 'why are you complex?', lang: 'en', ai: true, turns: [{ question: 'who are you?', answer: 'I am cart.ts.' }] }, interpret);
        assert.equal(calls, 1);
        assert.ok(result.ok && result.source === 'ai' && result.answer === 'My checkout grew complex.');
        assert.match(result.ok ? result.sourceLine : '', /AI answer \(Claude Code\), checked against the facts\. Citations with no fact, dropped: F99\./);
    });

    it('names the most complex functions when the window measured them', async () => {
        clearBuildingTalkCache();
        const location = { analysisDir: analysis, folder: project, relativePath: 'src/cart.ts' };
        const functions = async () => ({ files: [{ path: 'src/cart.ts', functions: [
            { name: 'applyCoupons', lineStart: 12, lineEnd: 60, lineCount: 49, complexity: 14, parameters: 3 },
            { name: 'total', lineStart: 61, lineEnd: 70, lineCount: 10, complexity: 2, parameters: 1 },
        ] }] });
        const result = await askFile(location, { question: 'why are you complex?', lang: 'en', ai: false, turns: [] }, undefined, functions);
        assert.ok(result.ok, result.ok ? '' : result.detail);
        assert.match(result.ok ? result.answer : '', /applyCoupons/);
        clearBuildingTalkCache();
    });

    it('says why when no analysis holds the file, and passes failures through', async () => {
        const none = await askFile(null, { question: 'hi', lang: 'en', ai: false, turns: [] });
        assert.deepEqual([none.ok, none.ok ? '' : none.reason], [false, 'no-analysis']);
        const failed: AskFileResult = toAskFileResult({ ok: false, reason: 'unknown-file', detail: 'x is not in this analysis' });
        assert.deepEqual(failed, { ok: false, reason: 'unknown-file', detail: 'x is not in this analysis' });
    });

    it('validates what crosses the IPC boundary', () => {
        assert.equal(toAskFileRequest(null), null);
        assert.equal(toAskFileRequest({ question: '   ' }), null);
        const request = toAskFileRequest({ question: `  why?${'x'.repeat(400)}`, lang: 'fr', ai: 'yes', turns: [1, { question: 'a', answer: 'b' }, { question: 'c', answer: 'd' }, { question: 'e', answer: 'f' }, { question: 'g', answer: 'h' }] });
        assert.ok(request);
        assert.equal(request.question.length, 300);
        assert.equal(request.lang, 'en');
        assert.equal(request.ai, false, 'only a literal true turns the AI on');
        assert.deepEqual(request.turns.map((turn) => turn.question), ['c', 'e', 'g']);
    });

    it('the tab model: ids, language, suggestions and follow-up turns', () => {
        assert.equal(pathOfAskFileTab(askFileTabId('src/cart.ts')), 'src/cart.ts');
        assert.equal(pathOfAskFileTab('briefing'), null);
        assert.equal(askFileLang('es'), 'es');
        assert.equal(askFileLang('en'), 'en');
        assert.equal(askFileSuggestions('es').length, 8);
        const conversation = new AskFileConversation();
        assert.deepEqual(conversation.suggestions('en'), askFileSuggestions('en').slice(0, 4));
        const first = conversation.ask('why are you complex?');
        assert.ok(conversation.pending());
        conversation.answer(first, { ok: true, path: 'a', name: 'a', answer: 'Because.', source: 'local', sourceLine: '', cited: [], otherFacts: [], missing: [], suggestions: ['who knows you?'] });
        const second = conversation.ask('and your bugs?');
        conversation.answer(second, { ok: false, reason: 'failed', detail: 'no' });
        assert.equal(conversation.pending(), false);
        assert.deepEqual(conversation.turns(), [{ question: 'why are you complex?', answer: 'Because.' }]);
        assert.deepEqual(conversation.suggestions('en'), ['who knows you?']);
    });
});
