'use strict';

/**
 * #1221: the commands on the open scene. Compiled commands under the fake
 * vscode, over a Claude Code history and a scene of our own; and the lists
 * they show, which are pure.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

const CHAT = '11111111-2222-4333-8444-555555555555';
const record = (relativePath, maxComplexity, recentCommits) => ({ relativePath, maxComplexity, recentCommits, codeLines: 10, commentLines: 1, totalLines: 12, cyclomaticComplexityNumber: 2, averageMaintainabilityIndex: 70, minMaintainabilityIndex: 60 });

async function withScene(body, { answers = [] } = {}) {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-scene-commands-')));
    const root = path.join(base, 'project');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME };
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex') });
    const context = fakeExtensionContext();
    const picks = [];
    const documents = [];
    const tools = {};
    const fake = createFakeVscode({
        overrides: {
            Position: class { constructor(line) { this.line = line; } },
            Range: class { constructor(start) { this.start = start; } },
            lm: { registerTool: (name, tool) => { tools[name] = tool; return { dispose() {} }; } },
            LanguageModelTextPart: class { constructor(value) { this.value = value; } },
            LanguageModelToolResult: class { constructor(parts) { this.parts = parts; } },
            workspace: { workspaceFolders: [{ uri: { fsPath: root } }] },
            window: {
                showQuickPick: async (rows, options) => { picks.push({ rows, options }); return rows.find((row) => row.label === answers[0]); },
                showTextDocument: async (uri, options) => { documents.push([path.relative(root, uri.fsPath), options.selection.start.line]); },
                withProgress: async (_options, task) => task(),
            },
        },
    });
    fake.tools = tools;
    try {
        await withFakeVscode(fake, async ({ requireOut }) => {
            const { registerAgentFlowController } = requireOut('core/agent-flow/agentFlowScenes.js');
            const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
            const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
            for (const file of ['core/analysis/session/activeAnalyses.js', 'core/server/analysis/sceneReveal.js', 'core/server/analysis/followNewestAgent.js', 'core/server/analysis/openScene.js', 'features/ai-agents/commands/agentFlowCommands.js']) {
                requireOut(file);
            }
            const commands = requireOut('features/ai-agents/commands/sceneCommands.js');
            const scene = async ({ viewers = 1, sourceId = null } = {}) => {
                const { session } = await UnifiedSessionRegistry.getInstance(context).createSession({ targetPath: root, analysisMode: 'XR', targetType: 'directory', isDeep: true, context });
                const seen = [];
                const serverInstance = {
                    revealInScene: (...args) => { seen.push(args); return true; },
                    getConnectedParticipants: () => Array.from({ length: viewers }, () => ({})),
                };
                const server = getActiveServerRegistry().registerServer({ port: 3000, url: 'http://localhost:3000', launchMode: 'browser', certMode: 'http', timestamp: 1, metadata: { sessionId: session.id }, serverInstance });
                const entity = { sourceId };
                const service = { root, getEntity: () => entity, open: (id) => { entity.sourceId = id; seen.push(['open', id]); }, requestReplay: (turns) => seen.push(['replay', turns]) };
                registerAgentFlowController({ service, activate: () => {} });
                return { seen, server, session };
            };
            await body({ requireOut, base, root, fake, context, commands, picks, documents, scene });
        });
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; }
        }
        context.cleanup();
        fs.rmSync(base, { recursive: true, force: true });
    }
}

function writeChat(base, root, lines) {
    const folder = path.join(base, 'claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${CHAT}.jsonl`), lines.map((line, index) => JSON.stringify({ cwd: root, sessionId: CHAT, uuid: `u${index}`, timestamp: new Date().toISOString(), ...line })).join('\n'));
}

const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } });

test('go to a file: the camera of the scene that has it; its page opens when nobody is looking', async () => {
    await withScene(async ({ root, fake, commands, scene }) => {
        const file = path.join(root, 'src', 'a.py');
        const uri = fake.vscode.Uri.file(file);
        await commands.goToFile(uri);
        assert.match(fake.messages[0]?.message, /No running Code-XR scene has a\.py/);
        const { seen, server } = await scene({ viewers: 0 });
        await commands.goToFile(uri);
        assert.deepEqual(seen[0], [file, { moveCamera: true }]);
        assert.deepEqual(fake.executedCommands, [{ id: 'codeXR.activeServers.open', args: [server.id] }]);
    });
});

test('#1223 the AI chat points at a file and a function, without the camera, and is told nothing about the code', async () => {
    await withScene(async ({ root, fake, context, scene, requireOut }) => {
        const { registerPointingTool } = requireOut('features/ai-agents/services/pointingTool.js');
        registerPointingTool(context);
        const point = async (input) => (await fake.tools.codexr_point_at_file.invoke({ input })).parts[0].value;
        fs.writeFileSync(path.join(root, 'src', 'a.py'), 'def pay(): pass');
        assert.match(await point({ path: 'src/a.py' }), /No Code-XR scene with this file is open/);
        const { seen } = await scene();
        assert.equal(await point({ path: 'src/a.py', function: 'pay' }), 'Pointing at pay in src/a.py in the scene.');
        assert.deepEqual(seen, [[path.join(root, 'src', 'a.py'), { by: 'The AI', function: 'pay' }]]);
        assert.match(await point({ path: 'src/missing.py' }), /There is no file/);
        fake.setConfig('codeXR.agents.pointing', false);
        assert.match(await point({ path: 'src/a.py' }), /turned pointing off/);
        assert.equal(seen.length, 1);
    });
});

test('replay plays the chat on the table, or the newest one when there is none', async () => {
    await withScene(async ({ base, root, commands, scene, picks }) => {
        writeChat(base, root, [prompt('hello')]);
        const { seen } = await scene();
        await commands.replayTurns();
        assert.deepEqual(seen, [['open', `claude-code:${CHAT}`], ['replay', 3]]);
        assert.deepEqual(picks[0].rows.map((row) => row.turns), [1, 2, 3, 5, 10]);
    }, { answers: ['The last 3 turns'] });
});

test('hotspots: ranked as /code-xr ranks them, and the row opens the file', async () => {
    await withScene(async ({ root, commands, scene, picks, documents, fake }) => {
        const { session } = await scene();
        fs.mkdirSync(session.outputPath, { recursive: true });
        fs.writeFileSync(path.join(session.outputPath, 'data.json'), JSON.stringify([record('src/a.py', 9, 1), record('src/b.py', 4, 6)]));
        await commands.showHotspots();
        assert.deepEqual(picks[0].rows.map((row) => row.label), ['1. src/b.py', '2. src/a.py'], JSON.stringify(fake.messages));
        assert.deepEqual(documents, [[path.join('src', 'b.py'), 0]]);
        assert.ok(root);
    }, { answers: ['1. src/b.py'] });
});

test('the last prompt: nothing recorded is said, with what may be missing', async () => {
    await withScene(async ({ base, root, commands, context, fake }) => {
        await commands.showLastTurn(context);
        assert.match(fake.messages[0].message, /No Claude Code chat of this folder has a prompt yet/);
        writeChat(base, root, [prompt('run the tests')]);
        await commands.showLastTurn(context);
        assert.match(fake.messages[1].message, /only through shell commands/);
    });
});

test('the lists: a file with its functions, and what a prompt changed', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { fileMetricRows, hotspotRows, lastTurnRows } = requireOut('features/ai-agents/services/sceneReports.js');
        assert.match(hotspotRows([record('a.py', 3, 0)]).title, /none has recent commits/);
        const file = fileMetricRows(record('src/a.py', 9, 1), [{ name: 'low', lineStart: 1, lineCount: 1, complexity: 1, parameters: 0 }, { name: 'high', lineStart: 7, lineCount: 9, complexity: 9, parameters: 2 }]);
        assert.deepEqual(file.rows.filter((row) => row.line).map((row) => [row.label, row.description, row.line]), [['high()', 'complexity 9 · 9 lines · 2 parameters', 7], ['low()', 'complexity 1 · 1 line · 0 parameters', 1]]);
        const side = (complexity) => ({ complexity, codeLines: 10, functions: 1 });
        const turn = lastTurnRows({ prompt: 'fix\nit', files: [], unmeasured: ['notes.txt'], complete: false }, [
            { path: 'a.py', measured: true, before: side(4), after: side(9), delta: side(5), functions: [{ path: 'a.py', name: 'pay', lineStart: 3, status: 'changed', before: { complexity: 4, lineCount: 5, parameters: 0 }, after: { complexity: 9, lineCount: 6, parameters: 0 } }] },
            { path: 'gone.py', measured: true, before: side(1), after: null, delta: side(-1), functions: [] },
        ]);
        assert.equal(turn.title, 'Last prompt ("fix it"): 3 files changed');
        assert.match(turn.placeHolder, /shell command may be missing/);
        assert.deepEqual(turn.rows.map(({ label, description, file: opens, line }) => [label, description, opens, line]), [
            ['a.py', 'complexity 4 -> 9 (+5) · lines 10', 'a.py', undefined],
            ['gone.py', 'deleted · complexity 1 -> 0 (-1) · lines 10 -> 0 (-10)', undefined, undefined],
            ['notes.txt', 'changed, not measured', 'notes.txt', undefined],
            ['Functions, the ones that got more complex first', undefined, undefined, undefined],
            ['pay()', 'a.py: CCN 4 -> 9 (+5)', 'a.py', 3],
        ]);
    });
});
