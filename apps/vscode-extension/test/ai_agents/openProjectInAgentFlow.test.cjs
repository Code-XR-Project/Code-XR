'use strict';

/**
 * #1218: "Open Project in Agent Flow" does what `/code-xr` does: the whole
 * project, Agent Flow on the newest live chat, and the running scene reopened
 * the second time. Compiled commands under the fake vscode, with a Claude Code
 * history of our own.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFakeVscode, withFakeVscode, fakeExtensionContext } = require('../helpers/fakeVscode.cjs');

async function withProject(body) {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-open-project-')));
    const root = path.join(base, 'project');
    fs.mkdirSync(root);
    const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME, CODEXR_HOME: process.env.CODEXR_HOME };
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: path.join(base, 'claude'), CODEX_HOME: path.join(base, 'codex'), CODEXR_HOME: path.join(base, 'codexr') });
    const context = fakeExtensionContext();
    const fake = createFakeVscode({ overrides: { workspace: { workspaceFolders: [{ uri: { fsPath: root } }] } } });
    try {
        await withFakeVscode(fake, async ({ requireOut }) => body({ base, root, fake, context, requireOut }));
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) { delete process.env[key]; } else { process.env[key] = value; }
        }
        context.cleanup();
        fs.rmSync(base, { recursive: true, force: true });
    }
}

function writeChat(base, root, id) {
    const folder = path.join(base, 'claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(folder, { recursive: true });
    const line = { type: 'user', cwd: root, sessionId: id, uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello there' } };
    fs.writeFileSync(path.join(folder, `${id}.jsonl`), `${JSON.stringify(line)}\n`);
}

const CHAT = '11111111-2222-4333-8444-555555555555';

test('with nothing running it analyses every folder, and only that launch starts in Agent Flow', async () => {
    await withProject(async ({ root, fake, requireOut }) => {
        const { openProjectInAgentFlow } = requireOut('features/ai-agents/commands/agentFlowCommands.js');
        await openProjectInAgentFlow();
        assert.deepEqual(fake.executedCommands.map(({ id }) => id), ['codeXR.analysis.analyzeProjectXRDeep']);
        assert.ok(root);
    });
});

test('with the scene running it follows the newest chat there, makes it the scene\'s and opens the page again', async () => {
    await withProject(async ({ base, root, fake, context, requireOut }) => {
        writeChat(base, root, CHAT);
        const opened = [];
        const { registerAgentFlowController } = requireOut('core/agent-flow/agentFlowScenes.js');
        registerAgentFlowController({ service: { root, open: (id) => opened.push(id) }, activate: () => opened.push('activate') });
        const { UnifiedSessionRegistry } = requireOut('core/analysis/session/sessionRegistry.js');
        const registry = UnifiedSessionRegistry.getInstance(context);
        const shallow = await registry.createSession({ targetPath: root, analysisMode: 'XR', targetType: 'directory', isDeep: false, context });
        const deep = await registry.createSession({ targetPath: root, analysisMode: 'XR', targetType: 'directory', isDeep: true, context });
        const { getActiveServerRegistry } = requireOut('core/server/registry/activeServerRegistry.js');
        const serve = (session, port) => getActiveServerRegistry().registerServer({ port, url: `http://localhost:${port}`, launchMode: 'browser', certMode: 'http', timestamp: 1, metadata: { sessionId: session.id } });
        serve(shallow.session, 3000);
        const server = serve(deep.session, 3001);

        // Lowest first: each fresh copy binds to the ones before it.
        requireOut('core/analysis/session/activeAnalyses.js');
        requireOut('core/server/analysis/followNewestAgent.js');
        const { openProjectInAgentFlow } = requireOut('features/ai-agents/commands/agentFlowCommands.js');
        await openProjectInAgentFlow();

        assert.deepEqual(opened, [`claude-code:${CHAT}`, 'activate']);
        assert.deepEqual(fake.executedCommands, [{ id: 'codeXR.activeServers.open', args: [server.id] }]);
        const { AgentVoiceMailbox } = requireOut('core/voice/agentVoiceMailbox.js');
        assert.equal(await new AgentVoiceMailbox().owner(root), CHAT);
    });
});

test('without a chat the scene opens as it is and the person is told', async () => {
    await withProject(async ({ root, requireOut }) => {
        const { followNewestAgent } = requireOut('core/server/analysis/followNewestAgent.js');
        const answer = await followNewestAgent(root, { timeoutMs: 10 });
        assert.equal(answer.source, null);
        assert.match(answer.note, /no Claude Code or Codex session was found for this folder/);
    });
});
